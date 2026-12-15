import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../utils/prisma.js', () => ({
  prisma: {
    registration: { findUnique: vi.fn(), update: vi.fn() },
    payment: { findMany: vi.fn() },
  },
}));
vi.mock('../../utils/audit.js', () => ({ logAudit: vi.fn() }));
vi.mock('../morning/client.js', () => ({ isMorningConfigured: vi.fn(() => true) }));
vi.mock('../morning-receipt-sync.js', () => ({
  morningInvoiceUrl: (id: string) => `https://app.greeninvoice.co.il/incomes/documents/${id}`,
}));
vi.mock('../morning/documents.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../morning/documents.js')>();
  return {
    ...actual,
    createDocument: vi.fn(),
    getMorningDocument: vi.fn(),
    previewDocument: vi.fn(),
    searchMorningDocuments: vi.fn(),
  };
});

import { prisma } from '../../utils/prisma.js';
import { logAudit } from '../../utils/audit.js';
import {
  createDocument,
  getMorningDocument,
  previewDocument,
  searchMorningDocuments,
} from '../morning/documents.js';
import {
  __resetRefundGuard,
  buildRefundDocumentPayload,
  computeRefundSuggestion,
  issueRegistrationRefund,
} from '../registration-refund.js';

const mockPrisma = vi.mocked(prisma, true);
const REG_ID = '391578a5-0000-4000-8000-000000000001';
const ORIG_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const NOW = new Date('2026-12-15T10:00:00Z');

function meetings(completed: number, scheduled: number) {
  return [
    ...Array.from({ length: completed }, () => ({ status: 'completed', deletedAt: null })),
    ...Array.from({ length: scheduled }, () => ({ status: 'scheduled', deletedAt: null })),
  ];
}

function registration(overrides: Record<string, any> = {}) {
  return {
    id: REG_ID,
    status: 'active',
    amount: 2656,
    refundAmount: null,
    refundDate: null,
    paymentStatus: 'paid',
    paymentMethod: 'credit',
    invoiceLink: `https://app.greeninvoice.co.il/incomes/documents/${ORIG_ID}`,
    cancellationDate: null,
    cancellationReason: null,
    creditInvoiceLink: null,
    notes: null,
    deletedAt: null,
    student: { name: 'דני', customer: { id: 'cust-1', name: 'קרן', phone: '0501234567', email: null } },
    cycle: { id: 'cyc-1', name: 'פרטי דני', totalMeetings: 16, course: { name: 'פייתון' }, meetings: meetings(13, 3) },
    ...overrides,
  };
}

function receipt400(overrides: Record<string, any> = {}) {
  return {
    id: ORIG_ID,
    number: 83041,
    type: 400,
    status: 1,
    documentDate: '2026-09-01',
    amount: 2656,
    client: { id: 'morning-client-1', name: 'קרן' },
    payment: [{ date: '2026-09-01', type: 3, price: 2656, currency: 'ILS', cardType: 2, cardNum: '1234', dealType: 1, numPayments: 1 }],
    ...overrides,
  };
}

describe('computeRefundSuggestion', () => {
  it('after 3 lessons: remaining × price − ₪100 (16 lessons ₪2,656, 13 used → 398)', () => {
    const s = computeRefundSuggestion({ amount: 2656 }, { totalMeetings: 16 }, meetings(13, 3));
    expect(s).toMatchObject({
      amountPaid: 2656,
      totalLessons: 16,
      usedLessons: 13,
      remainingLessons: 3,
      pricePerLesson: 166,
      policyRule: 'late',
      policyFee: 100,
      suggestedRefund: 398,
      refundable: 2656,
    });
  });

  it('within the first 3 lessons: amount − ₪175 × used', () => {
    const s = computeRefundSuggestion({ amount: 2656 }, { totalMeetings: 16 }, meetings(2, 14));
    expect(s.policyRule).toBe('early');
    expect(s.policyFee).toBe(350);
    expect(s.suggestedRefund).toBe(2306);
  });

  it('no lessons taken → full refund; cancelled/deleted meetings ignored', () => {
    const s = computeRefundSuggestion({ amount: 1200 }, { totalMeetings: 0 }, [
      ...meetings(0, 8),
      { status: 'cancelled', deletedAt: null },
      { status: 'completed', deletedAt: new Date() },
    ]);
    expect(s.totalLessons).toBe(8);
    expect(s.usedLessons).toBe(0);
    expect(s.suggestedRefund).toBe(1200);
  });

  it('subtracts prior refunds and never goes negative', () => {
    expect(computeRefundSuggestion({ amount: 2656, refundAmount: 100 }, { totalMeetings: 16 }, meetings(13, 3)).suggestedRefund).toBe(298);
    expect(computeRefundSuggestion({ amount: 2656 }, { totalMeetings: 16 }, meetings(16, 0)).suggestedRefund).toBe(0);
  });
});

describe('buildRefundDocumentPayload', () => {
  it('400 original → negative 400 receipt "ביטול קבלה 83041" with the same card details', () => {
    const payload = buildRefundDocumentPayload(receipt400() as any, {
      amount: 166, reason: 'ביטול', itemDescription: 'פייתון – דני', date: '2026-12-15',
    });
    expect(payload).toMatchObject({
      type: 400,
      date: '2026-12-15',
      description: 'ביטול קבלה 83041',
      client: { id: 'morning-client-1' },
      income: [],
    });
    expect(payload.payment).toEqual([
      { date: '2026-12-15', type: 3, price: -166, currency: 'ILS', cardType: 2, cardNum: '1234', dealType: 1 },
    ]);
    expect(payload.linkedDocumentIds).toBeUndefined();
  });

  it('320 original → 330 credit note linked to the original, VAT-inclusive line (vatType 1)', () => {
    const payload = buildRefundDocumentPayload(receipt400({ type: 320, number: 65297 }) as any, {
      amount: 398, reason: 'ביטול', feeDescription: '₪100', itemDescription: 'פייתון – דני', date: '2026-12-15',
    });
    expect(payload).toMatchObject({
      type: 330,
      vatType: 0,
      linkedDocumentIds: [ORIG_ID],
      client: { id: 'morning-client-1' },
      income: [{ description: 'זיכוי – פייתון – דני', quantity: 1, price: 398, currency: 'ILS', vatType: 1 }],
    });
    expect(payload.payment).toBeUndefined();
    expect(payload.remarks).toContain('₪100');
  });

  it('305 original → 330 too', () => {
    expect(buildRefundDocumentPayload(receipt400({ type: 305 }) as any, { amount: 1, reason: 'x', itemDescription: 'y' }).type).toBe(330);
  });
});

describe('issueRegistrationRefund', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    __resetRefundGuard();
    mockPrisma.registration.findUnique.mockResolvedValue(registration() as any);
    mockPrisma.registration.update.mockResolvedValue({} as any);
    mockPrisma.payment.findMany.mockResolvedValue([] as any);
    vi.mocked(getMorningDocument).mockResolvedValue(receipt400() as any);
    vi.mocked(createDocument).mockResolvedValue({
      id: 'new-doc-id', number: 83070, type: 400, status: 1, documentDate: '2026-12-15',
      url: { he: 'https://morning/doc/83070' },
    } as any);
  });

  const base = { registrationId: REG_ID, reason: 'ביטול לבקשת ההורה', feeDescription: 'דמי ביטול 2 שיעורים', userId: 'u1', now: NOW };

  it('allows an admin override (₪166 instead of the suggested 398) and issues a negative receipt', async () => {
    const result = await issueRegistrationRefund({ ...base, amount: 166 });

    expect(createDocument).toHaveBeenCalledTimes(1);
    const payload = vi.mocked(createDocument).mock.calls[0][0];
    expect(payload.type).toBe(400);
    expect(payload.description).toBe('ביטול קבלה 83041');
    expect(payload.payment?.[0].price).toBe(-166);

    expect(result.dbUpdated).toBe(true);
    expect(result.document).toMatchObject({ number: 83070, url: 'https://morning/doc/83070' });
    expect(result.registration).toMatchObject({ refundAmount: 166, fullyRefunded: false, paymentStatus: 'paid' });

    const update = mockPrisma.registration.update.mock.calls[0][0] as any;
    expect(update.where).toEqual({ id: REG_ID });
    expect(update.data).toMatchObject({
      status: 'cancelled',
      cancellationReason: 'ביטול לבקשת ההורה',
      refundAmount: 166,
      creditInvoiceLink: 'https://morning/doc/83070',
    });
    expect(update.data.paymentStatus).toBeUndefined(); // partial refund keeps 'paid'
    expect(update.data.cancellationDate).toEqual(new Date('2026-12-15T00:00:00.000Z'));
    expect(update.data.refundDate).toEqual(new Date('2026-12-15T00:00:00.000Z'));
    expect(update.data.notes).toContain('83070');
    expect(update.data.notes).toContain('זיכוי מורנינג 83070]');
    expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({ entity: 'Registration', entityId: REG_ID, action: 'UPDATE' }));
  });

  it('full refund (incl. prior refunds) sets paymentStatus refunded; keeps existing cancellation data', async () => {
    mockPrisma.registration.findUnique.mockResolvedValue(registration({
      refundAmount: 2000,
      status: 'cancelled',
      cancellationDate: new Date('2026-12-01'),
      cancellationReason: 'מעבר דירה',
      notes: 'הערה קודמת',
    }) as any);
    const result = await issueRegistrationRefund({ ...base, amount: 656 });
    const update = mockPrisma.registration.update.mock.calls[0][0] as any;
    expect(update.data).toMatchObject({
      paymentStatus: 'refunded',
      refundAmount: 2656,
      cancellationReason: 'מעבר דירה',
      cancellationDate: new Date('2026-12-01'),
    });
    expect(update.data.notes.startsWith('הערה קודמת\n')).toBe(true);
    expect(result.registration?.fullyRefunded).toBe(true);
  });

  it('rejects over-refund (more than paid minus prior refunds) without touching Morning', async () => {
    mockPrisma.registration.findUnique.mockResolvedValue(registration({ refundAmount: 2500 }) as any);
    await expect(issueRegistrationRefund({ ...base, amount: 200 })).rejects.toThrow(/גבוה מהיתרה/);
    expect(getMorningDocument).not.toHaveBeenCalled();
    expect(createDocument).not.toHaveBeenCalled();
    expect(mockPrisma.registration.update).not.toHaveBeenCalled();
  });

  it('rejects unpaid registrations and non-positive amounts', async () => {
    mockPrisma.registration.findUnique.mockResolvedValue(registration({ paymentStatus: 'unpaid' }) as any);
    await expect(issueRegistrationRefund({ ...base, amount: 100 })).rejects.toThrow(/ששולמה/);
    await expect(issueRegistrationRefund({ ...base, amount: 0 })).rejects.toThrow(/גדול מ-0/);
    expect(createDocument).not.toHaveBeenCalled();
  });

  it('320 original → 330 credit note linked to it', async () => {
    vi.mocked(getMorningDocument).mockResolvedValue(receipt400({ type: 320, number: 65297 }) as any);
    await issueRegistrationRefund({ ...base, amount: 398 });
    const payload = vi.mocked(createDocument).mock.calls[0][0];
    expect(payload.type).toBe(330);
    expect(payload.linkedDocumentIds).toEqual([ORIG_ID]);
    expect(payload.income[0]).toMatchObject({ price: 398, vatType: 1 });
  });

  it('fails with a Hebrew error and creates nothing when the original document cannot be found', async () => {
    mockPrisma.registration.findUnique.mockResolvedValue(registration({ invoiceLink: null }) as any);
    await expect(issueRegistrationRefund({ ...base, amount: 166 })).rejects.toThrow(/לא נמצא מסמך התשלום המקורי/);
    expect(createDocument).not.toHaveBeenCalled();
  });

  it('finds the original by an admin-supplied document number', async () => {
    mockPrisma.registration.findUnique.mockResolvedValue(registration({ invoiceLink: null }) as any);
    vi.mocked(searchMorningDocuments).mockResolvedValue({ items: [receipt400()], total: 1 } as any);
    const result = await issueRegistrationRefund({ ...base, amount: 166, originalDocumentNumber: 83041 });
    expect(searchMorningDocuments).toHaveBeenCalledWith(expect.objectContaining({ number: 83041, type: [305, 320, 400] }));
    expect(result.original).toMatchObject({ number: 83041, source: 'override' });
  });

  it('finds the original via a single matching paid payment row with a Morning marker', async () => {
    mockPrisma.registration.findUnique.mockResolvedValue(registration({ invoiceLink: 'https://share.link/xyz' }) as any);
    mockPrisma.payment.findMany.mockResolvedValue([
      { id: 'p1', description: `מסלול פרטי #83041 [morning-doc:${ORIG_ID}]`, invoiceNumber: '83041' },
    ] as any);
    const result = await issueRegistrationRefund({ ...base, amount: 166 });
    expect(getMorningDocument).toHaveBeenCalledWith(ORIG_ID);
    expect(result.original.source).toBe('payment');
  });

  it('blocks an identical second request within 2 minutes (double click)', async () => {
    await issueRegistrationRefund({ ...base, amount: 166 });
    mockPrisma.registration.findUnique.mockResolvedValue(registration({ refundAmount: 166 }) as any);
    await expect(issueRegistrationRefund({ ...base, amount: 166, now: new Date(NOW.getTime() + 60_000) }))
      .rejects.toThrow(/בדקתיים/);
    expect(createDocument).toHaveBeenCalledTimes(1);
    // after the window it is allowed again
    await issueRegistrationRefund({ ...base, amount: 166, now: new Date(NOW.getTime() + 3 * 60_000) });
    expect(createDocument).toHaveBeenCalledTimes(2);
  });

  it('returns the Morning doc number when the DB update fails after the document was created', async () => {
    mockPrisma.registration.update.mockRejectedValue(new Error('db down'));
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const result = await issueRegistrationRefund({ ...base, amount: 166 });
    expect(result.dbUpdated).toBe(false);
    expect(result.document.number).toBe(83070);
    expect(result.warning).toContain('83070');
    expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('RECONCILE MANUALLY'), expect.anything());
    expect(logAudit).not.toHaveBeenCalled();
    errSpy.mockRestore();
  });

  it('dryRun resolves + previews but creates nothing and updates nothing', async () => {
    vi.mocked(previewDocument).mockResolvedValue({ file: 'PDFBASE64' });
    const result = await issueRegistrationRefund({ ...base, amount: 166, dryRun: true });
    expect(result).toMatchObject({ dryRun: true, previewPdf: 'PDFBASE64', document: { type: 400, amount: -166, description: 'ביטול קבלה 83041' } });
    expect(createDocument).not.toHaveBeenCalled();
    expect(mockPrisma.registration.update).not.toHaveBeenCalled();
  });

  it('refuses when the original document is already cancelled in Morning', async () => {
    vi.mocked(getMorningDocument).mockResolvedValue(receipt400({ status: 4 }) as any);
    await expect(issueRegistrationRefund({ ...base, amount: 166 })).rejects.toThrow(/כבר מבוטל/);
    expect(createDocument).not.toHaveBeenCalled();
  });
});
