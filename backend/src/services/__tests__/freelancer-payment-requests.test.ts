import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../utils/prisma.js', () => ({
  prisma: {
    instructor: { findMany: vi.fn() },
    meeting: { findMany: vi.fn(), groupBy: vi.fn() },
    instructorExpenseSupplier: { findMany: vi.fn() },
    companyExpense: { findMany: vi.fn() },
    freelancerPaymentRequest: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
  },
}));
vi.mock('../morning/client.js', () => ({ isMorningConfigured: vi.fn(() => true), morningRequest: vi.fn() }));
vi.mock('../instructorReport.service.js', () => ({ buildInstructorMonthlyReport: vi.fn() }));
vi.mock('../messaging.js', () => ({ sendWhatsApp: vi.fn(async () => ({ success: true })) }));
vi.mock('../email/sender.js', () => ({ sendEmail: vi.fn(async () => ({ success: true })) }));
vi.mock('../instructor-reminder.service.js', () => ({
  generateMeetingMagicLink: vi.fn((i: string, m: string, base: string) => `${base}/i/${m}/tok-${i}`),
}));

import { prisma } from '../../utils/prisma.js';
import { buildInstructorMonthlyReport } from '../instructorReport.service.js';
import { sendWhatsApp } from '../messaging.js';
import { sendEmail } from '../email/sender.js';
import {
  buildGapMessage,
  buildRequestMessage,
  decideStep,
  evaluateInvoiceMatch,
  findFreelancerInvoice,
  formatIls,
  isInvoiceForMonth,
  makeFreelancerMatcher,
  paymentDateLabel,
  runFreelancerPaymentCycle,
  type InvoiceLookup,
  type InvoiceRow,
  type RequestState,
} from '../freelancer-payment-requests.js';

const mockPrisma = vi.mocked(prisma, true);
const mockReport = vi.mocked(buildInstructorMonthlyReport);
const day = (s: string) => new Date(`${s}T00:00:00.000Z`);

const expense = (over: Partial<InvoiceRow>): InvoiceRow => ({
  id: 'e1', status: 10, date: day('2026-12-02'), reportingDate: null, amount: 1000, amountExcludeVat: null, vat: null,
  supplierId: null, supplierName: 'דנה כהן', categoryTitle: null, active: true, isDraft: true, activityMonth: null, ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  delete process.env.FREELANCER_PAY_DRY_RUN;
});

describe('evaluateInvoiceMatch', () => {
  it('VAT-inclusive invoice at the CRM amount is matched (CRM 2937, invoice 2934.66)', () => {
    const r = evaluateInvoiceMatch(2937, 2934.66, 2487.0);
    expect(r).toEqual({ matched: true, underBilled: false, diff: -2.34 });
  });
  it('asking for more than CRM + 10 is a gap (CRM 1800, invoice 2250)', () => {
    expect(evaluateInvoiceMatch(1800, 2250, 2250).matched).toBe(false);
  });
  it('8 below CRM is matched and not flagged under-billed (CRM 2208, invoice 2200)', () => {
    expect(evaluateInvoiceMatch(2208, 2200)).toEqual({ matched: true, underBilled: false, diff: -8 });
  });
  it('VAT on top of the CRM amount matches on the excl.-VAT amount', () => {
    expect(evaluateInvoiceMatch(1000, 1180, 1000).matched).toBe(true);
    expect(evaluateInvoiceMatch(1000, 1180, null).matched).toBe(false);
  });
  it('tolerance boundary is ₪10 above CRM', () => {
    expect(evaluateInvoiceMatch(1000, 1010).matched).toBe(true);
    expect(evaluateInvoiceMatch(1000, 1010.01).matched).toBe(false);
  });
  it('flags under-billing beyond ₪10', () => {
    expect(evaluateInvoiceMatch(1000, 900)).toMatchObject({ matched: true, underBilled: true });
  });
});

describe('invoice lookup', () => {
  const links = [
    { instructorId: 'dana', supplierId: 'sup-dana', supplierName: 'דנה כהן הדרכות' },
    { instructorId: 'other', supplierId: 'sup-other', supplierName: 'אחר בעמ' },
  ];
  const matcher = makeFreelancerMatcher(links);
  const dana = { id: 'dana', name: 'דנה כהן' };

  it('matches by supplier id, linked name, and name prefix; rejects suppliers linked to someone else', () => {
    expect(matcher({ supplierId: 'sup-dana', supplierName: 'whatever' }, dana)).toBe(true);
    expect(matcher({ supplierId: null, supplierName: 'דנה כהן הדרכות' }, dana)).toBe(true);
    expect(matcher({ supplierId: 'new', supplierName: 'דנה כהן הדרכות ופיתוח' }, dana)).toBe(true);
    expect(matcher({ supplierId: 'new2', supplierName: 'דנה כהן' }, dana)).toBe(true);
    expect(matcher({ supplierId: 'sup-other', supplierName: 'דנה כהן' }, dana)).toBe(false);
    expect(matcher({ supplierId: null, supplierName: 'יוסי לוי' }, dana)).toBe(false);
  });

  it('activity month: dated 25th..24th of next month, CRM override, undated drafts', () => {
    expect(isInvoiceForMonth(expense({ date: day('2026-12-03') }), '2026-11')).toBe(true);
    expect(isInvoiceForMonth(expense({ date: day('2026-11-28') }), '2026-11')).toBe(true);
    expect(isInvoiceForMonth(expense({ date: day('2026-11-10') }), '2026-11')).toBe(false);
    expect(isInvoiceForMonth(expense({ date: day('2026-12-26') }), '2026-11')).toBe(false);
    expect(isInvoiceForMonth(expense({ date: day('2026-12-03'), activityMonth: '2026-10' }), '2026-11')).toBe(false);
    expect(isInvoiceForMonth(expense({ date: null, isDraft: true }), '2026-11')).toBe(true);
    expect(isInvoiceForMonth(expense({ active: false }), '2026-11')).toBe(false);
  });

  it('amount 0 = OCR not done yet; consumed rows are skipped; multiple invoices sum', () => {
    const opts = { instructor: dana, month: '2026-11', matcher, consumedIds: new Set<string>() };
    expect(findFreelancerInvoice([expense({ amount: 0 })], opts).state).toBe('pending_parse');
    expect(findFreelancerInvoice([expense({})], { ...opts, consumedIds: new Set(['e1']) }).state).toBe('none');
    const r = findFreelancerInvoice([expense({ id: 'a', amount: 1000, vat: 152.54 }), expense({ id: 'b', amount: 500 })], opts);
    expect(r).toMatchObject({ state: 'found', ids: ['a', 'b'], primaryId: 'a', total: 1500, excludeVat: 1347.46 });
  });
});

describe('decideStep', () => {
  const base: RequestState = { status: 'requested', gapNotifiedAt: null, missingRemindedAt: null, matchedAt: null, deferredAt: null };
  const now = new Date('2026-12-03T07:30:00Z');
  const found = (total: number, excludeVat = total): InvoiceLookup => ({ state: 'found', ids: ['x'], primaryId: 'x', total, excludeVat });

  it('final statuses never act again', () => {
    expect(decideStep({ ...base, status: 'matched' }, { now, israelDay: 3, crmAmount: 1, invoice: found(9999) }).kind).toBe('noop');
    expect(decideStep({ ...base, status: 'deferred' }, { now, israelDay: 3, crmAmount: 1, invoice: found(9999) }).kind).toBe('noop');
  });
  it('missing invoice: reminder only from the 5th and only once', () => {
    expect(decideStep(base, { now, israelDay: 4, crmAmount: 100, invoice: { state: 'none' } }).kind).toBe('noop');
    expect(decideStep(base, { now, israelDay: 5, crmAmount: 100, invoice: { state: 'none' } }).kind).toBe('missing_reminder');
    expect(decideStep({ ...base, status: 'missing_reminded', missingRemindedAt: now }, { now, israelDay: 8, crmAmount: 100, invoice: { state: 'none' } }).kind).toBe('noop');
  });
  it('pending OCR waits', () => {
    expect(decideStep(base, { now, israelDay: 3, crmAmount: 100, invoice: { state: 'pending_parse', ids: ['x'] } })).toEqual({ kind: 'noop', reason: 'pending_parse' });
  });
  it('match → matched without confirmation; gap → gap notice (also after a missing reminder)', () => {
    expect(decideStep(base, { now, israelDay: 3, crmAmount: 2937, invoice: found(2934.66) })).toMatchObject({ kind: 'matched', confirm: false });
    expect(decideStep(base, { now, israelDay: 3, crmAmount: 1800, invoice: found(2250) }).kind).toBe('gap');
    expect(decideStep({ ...base, status: 'missing_reminded', missingRemindedAt: now }, { now, israelDay: 6, crmAmount: 1800, invoice: found(2250) }).kind).toBe('gap');
  });
  it('after a gap notice: wait < 20h, then matched (with confirmation) or deferred', () => {
    const gap = { ...base, status: 'gap_notified', gapNotifiedAt: new Date(now.getTime() - 19 * 3_600_000) };
    expect(decideStep(gap, { now, israelDay: 3, crmAmount: 1800, invoice: found(2250) })).toEqual({ kind: 'noop', reason: 'gap_waiting' });
    expect(decideStep(gap, { now, israelDay: 3, crmAmount: 2250, invoice: found(2250) })).toMatchObject({ kind: 'matched', confirm: true });
    const later = { ...gap, gapNotifiedAt: new Date(now.getTime() - 20 * 3_600_000) };
    expect(decideStep(later, { now, israelDay: 4, crmAmount: 1800, invoice: found(2250) }).kind).toBe('deferred');
  });
});

describe('message builders', () => {
  it('formats amounts and dates', () => {
    expect(formatIls(2934.66)).toBe('₪2,934.66');
    expect(formatIls(1800)).toBe('₪1,800');
    expect(paymentDateLabel('2026-11', 15)).toBe('15/12/2026');
    expect(paymentDateLabel('2027-01', 30)).toBe('28/02/2027');
  });
  it('request mentions the month, info@hai.tech and the 15th', () => {
    const m = buildRequestMessage({ name: 'דנה כהן', month: '2026-11' });
    expect(m.whatsapp).toContain('נובמבר 2026');
    expect(m.whatsapp).toContain('info@hai.tech');
    expect(m.whatsapp).toContain('15/12/2026');
    expect(m.html).toContain('dir="rtl"');
  });
  it('gap message lists the unreported meetings with links and both amounts', () => {
    const m = buildGapMessage({
      name: 'דנה כהן', month: '2026-11', invoiceAmount: 2250, crmAmount: 1800,
      meetings: [
        { id: 'm1', date: '10/11/2026', time: '16:00', cycleName: 'פייתון א', link: 'https://crm/i/m1/t' },
        { id: 'm2', date: '17/11/2026', time: '16:00', cycleName: 'פייתון <ב>', link: 'https://crm/i/m2/t' },
      ],
    });
    for (const s of ['₪2,250', '₪1,800', '10/11/2026 16:00 — פייתון א', 'https://crm/i/m1/t', 'https://crm/i/m2/t', 'עד מחר', 'הסבר']) {
      expect(m.whatsapp).toContain(s);
    }
    expect(m.html).toContain('href="https://crm/i/m2/t"');
    expect(m.html).toContain('פייתון &lt;ב&gt;');
  });
});

describe('runFreelancerPaymentCycle', () => {
  const now = new Date('2026-12-01T07:00:00Z'); // 1 Dec 09:00 IL → month 2026-11
  const dana = { id: 'dana', name: 'דנה כהן', phone: '0501234567', email: 'dana@example.com' };

  function setup(opts: { existing?: any[]; expenses?: any[]; grandTotal?: number; updateManyCount?: number } = {}) {
    mockPrisma.instructor.findMany.mockResolvedValue([dana] as any);
    mockReport.mockResolvedValue({
      instructors: [{ instructorId: 'dana', totalMeetings: 4, totalHours: 6, totalPayment: opts.grandTotal ?? 1800, totalExpenses: 0, fixedAdditionsTotal: 0, grandTotal: opts.grandTotal ?? 1800 }],
      operationsStaff: [],
    } as any);
    mockPrisma.meeting.groupBy.mockResolvedValue([{ instructorId: 'dana', _count: { _all: 5 } }] as any);
    mockPrisma.instructorExpenseSupplier.findMany.mockResolvedValue([{ instructorId: 'dana', supplierId: 'sup-dana', supplierName: 'דנה כהן' }] as any);
    mockPrisma.companyExpense.findMany.mockResolvedValue((opts.expenses ?? []) as any);
    mockPrisma.freelancerPaymentRequest.findMany.mockImplementation((async (args: any) =>
      (args?.where?.month === '2026-11' ? opts.existing ?? [] : [])) as any);
    mockPrisma.freelancerPaymentRequest.create.mockImplementation((async ({ data }: any) => ({ id: 'r1', gapNotifiedAt: null, missingRemindedAt: null, matchedAt: null, deferredAt: null, ...data })) as any);
    mockPrisma.freelancerPaymentRequest.update.mockResolvedValue({} as any);
    mockPrisma.freelancerPaymentRequest.findUnique.mockResolvedValue({ notes: null } as any);
    mockPrisma.freelancerPaymentRequest.updateMany.mockResolvedValue({ count: opts.updateManyCount ?? 1 } as any);
    mockPrisma.meeting.findMany.mockResolvedValue([
      { id: 'm1', scheduledDate: day('2026-11-10'), startTime: new Date('1970-01-01T16:00:00Z'), cycle: { name: 'פייתון א' } },
    ] as any);
  }

  afterEach(() => { delete process.env.FREELANCER_PAY_DRY_RUN; });

  it('day 1: creates the request and sends the ask once (WhatsApp + email)', async () => {
    setup();
    const s = await runFreelancerPaymentCycle(now);
    expect(s.month).toBe('2026-11');
    expect(s.requested).toBe(1);
    expect(mockPrisma.freelancerPaymentRequest.create).toHaveBeenCalledTimes(1);
    expect(sendWhatsApp).toHaveBeenCalledTimes(1);
    expect(vi.mocked(sendWhatsApp).mock.calls[0][0].message).toContain('info@hai.tech');
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });

  it('existing request is not asked again', async () => {
    setup({ existing: [{ id: 'r1', instructorId: 'dana', status: 'requested', gapNotifiedAt: null, missingRemindedAt: null, matchedAt: null, deferredAt: null, notes: null }] });
    await runFreelancerPaymentCycle(now);
    expect(mockPrisma.freelancerPaymentRequest.create).not.toHaveBeenCalled();
    expect(sendWhatsApp).not.toHaveBeenCalled();
  });

  it('gap: claims the stage then sends the unreported-meetings list', async () => {
    setup({
      existing: [{ id: 'r1', instructorId: 'dana', status: 'requested', gapNotifiedAt: null, missingRemindedAt: null, matchedAt: null, deferredAt: null, notes: null }],
      expenses: [expense({ id: 'inv1', supplierId: 'sup-dana', amount: 2250 })],
    });
    await runFreelancerPaymentCycle(new Date('2026-12-03T07:30:00Z'));
    expect(mockPrisma.freelancerPaymentRequest.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'r1', status: 'requested', gapNotifiedAt: null },
      data: expect.objectContaining({ status: 'gap_notified', invoiceAmount: 2250, invoiceExpenseId: 'inv1' }),
    }));
    const msg = vi.mocked(sendWhatsApp).mock.calls[0][0].message;
    expect(msg).toContain('10/11/2026 16:00 — פייתון א');
    expect(msg).toContain('/i/m1/tok-dana');
  });

  it('lost claim (another run already moved the stage) sends nothing', async () => {
    setup({
      existing: [{ id: 'r1', instructorId: 'dana', status: 'requested', gapNotifiedAt: null, missingRemindedAt: null, matchedAt: null, deferredAt: null, notes: null }],
      expenses: [expense({ id: 'inv1', supplierId: 'sup-dana', amount: 2250 })],
      updateManyCount: 0,
    });
    await runFreelancerPaymentCycle(new Date('2026-12-03T07:30:00Z'));
    expect(sendWhatsApp).not.toHaveBeenCalled();
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('deferred after 20h: freelancer + HR are notified', async () => {
    setup({
      existing: [{ id: 'r1', instructorId: 'dana', status: 'gap_notified', gapNotifiedAt: new Date('2026-12-02T07:30:00Z'), missingRemindedAt: null, matchedAt: null, deferredAt: null, notes: null }],
      expenses: [expense({ id: 'inv1', supplierId: 'sup-dana', amount: 2250 })],
    });
    await runFreelancerPaymentCycle(new Date('2026-12-03T07:30:00Z'));
    expect(mockPrisma.freelancerPaymentRequest.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'r1', status: 'gap_notified', deferredAt: null },
    }));
    const phones = vi.mocked(sendWhatsApp).mock.calls.map((c) => c[0].phone);
    expect(phones).toEqual(['0501234567', '0547107697']);
    expect(vi.mocked(sendEmail).mock.calls.map((c) => c[0].to)).toEqual(['dana@example.com', 'hila@hai.tech']);
  });

  it('dry run: no writes, no sends', async () => {
    process.env.FREELANCER_PAY_DRY_RUN = 'true';
    setup({ expenses: [expense({ id: 'inv1', supplierId: 'sup-dana', amount: 2250 })] });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const s = await runFreelancerPaymentCycle(now);
    log.mockRestore();
    expect(s.dryRun).toBe(true);
    expect(s.steps.gap).toBe(1);
    expect(mockPrisma.freelancerPaymentRequest.create).not.toHaveBeenCalled();
    expect(mockPrisma.freelancerPaymentRequest.updateMany).not.toHaveBeenCalled();
    expect(mockPrisma.freelancerPaymentRequest.update).not.toHaveBeenCalled();
    expect(sendWhatsApp).not.toHaveBeenCalled();
    expect(sendEmail).not.toHaveBeenCalled();
  });
});
