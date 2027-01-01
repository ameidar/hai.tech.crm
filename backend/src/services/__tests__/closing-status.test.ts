import { describe, it, expect, vi, beforeEach } from 'vitest';

const prismaMock = vi.hoisted(() => ({
  billingPeriod: {
    findUnique: vi.fn(),
    findMany: vi.fn(),
  },
  cycle: { findMany: vi.fn() },
  meeting: { findMany: vi.fn() },
  bankTransaction: { findMany: vi.fn(), count: vi.fn() },
  institutionalOrder: { findMany: vi.fn() },
}));

vi.mock('../../utils/prisma.js', () => ({ prisma: prismaMock }));
vi.mock('../billing.js', () => ({
  billingPeriodChargedGross: vi.fn((p: any) => {
    const net = Number(p.totalAmount ?? 0);
    return Math.round(net * 1.18 * 100) / 100;
  }),
  billingPeriodOutstandingGross: vi.fn((p: any) => {
    const gross = Math.round(Number(p.totalAmount ?? 0) * 1.18 * 100) / 100;
    return Math.max(0, Math.round((gross - Number(p.paidAmount ?? 0)) * 100) / 100);
  }),
}));

import { computeClosingStatus, getClosingDashboard } from '../closing-status.js';

function makePeriod(overrides: Record<string, any> = {}) {
  return {
    id: 'period-1',
    monthStart: new Date('2026-11-01'),
    institutionalOrderId: 'order-1',
    totalAmount: 3559.32,
    paidAmount: 4200,
    status: 'issued',
    morningDocId: 'doc-abc',
    morningDocNumber: 40946,
    taxInvoiceId: 'inv-xyz',
    taxInvoiceNumber: 65302,
    taxInvoiceType: 320,
    paymentStatus: 'paid',
    proformaSnapshot: null,
    institutionalOrder: { id: 'order-1', orderName: 'קדם ערד', pricePerMeeting: 350, billingMode: 'per_meeting' },
    lines: [{ total: 3559.32, sortOrder: 1 }],
    payments: [{ id: 'pay-1', amount: 4200, morningReceiptId: null, morningReceiptNumber: null }],
    ...overrides,
  };
}

function setupMeetings(completed: number, postponed: number, unresolved = 0) {
  const meetings: any[] = [];
  for (let i = 0; i < completed; i++) meetings.push({ id: `m-c-${i}`, status: 'completed', cycleId: 'c1' });
  for (let i = 0; i < postponed; i++) meetings.push({ id: `m-p-${i}`, status: 'postponed', cycleId: 'c1' });
  for (let i = 0; i < unresolved; i++) meetings.push({ id: `m-u-${i}`, status: 'scheduled', cycleId: 'c1' });
  return meetings;
}

function setupDefaults(period: any, meetings: any[] = setupMeetings(12, 3), bankTxs: any[] = []) {
  prismaMock.billingPeriod.findUnique.mockResolvedValue(period);
  prismaMock.cycle.findMany.mockResolvedValue([{ id: 'c1', name: 'Cycle 1' }]);
  prismaMock.meeting.findMany.mockResolvedValue(meetings);
  prismaMock.bankTransaction.findMany.mockResolvedValue(bankTxs);
}

beforeEach(() => vi.clearAllMocks());

describe('computeClosingStatus', () => {
  it('green record — Kedem Ered November: 12 completed + 3 postponed, ₪4,200 paid, 320, bank credit verified', async () => {
    const period = makePeriod();
    const bankTxs = [{ id: 'bt-1', amount: 4200, counterpartyName: 'קדם ערד', valueDate: new Date('2026-11-15'), bookingStatus: 'booked', type: 'credit' }];
    setupDefaults(period, setupMeetings(12, 3), bankTxs);

    const result = await computeClosingStatus('period-1');

    expect(result.closingStatus).toBe('closed');
    expect(result.stations).toHaveLength(5);
    expect(result.stations.every((s) => s.status === 'ok')).toBe(true);
    expect(result.summary.completedMeetings).toBe(12);
    expect(result.summary.postponedOrCancelled).toBe(3);
    expect(result.summary.paidAmount).toBe(4200);
    expect(result.summary.grossAmount).toBeCloseTo(3559.32 * 1.18, 0);
  });

  it('station 3: issued without morningDocId → pending (not ok)', async () => {
    const period = makePeriod({ morningDocId: null, morningDocNumber: null });
    const bankTxs = [{ id: 'bt-1', amount: 4200, counterpartyName: 'test', valueDate: new Date(), bookingStatus: 'booked', type: 'credit' }];
    setupDefaults(period, setupMeetings(12, 3), bankTxs);

    const result = await computeClosingStatus('period-1');
    const docStation = result.stations.find((s) => s.key === 'document');

    expect(docStation!.status).toBe('pending');
    expect(result.closingStatus).not.toBe('closed');
  });

  it('station 4: paidAmount matches gross but no bank transactions → pending', async () => {
    const period = makePeriod();
    setupDefaults(period, setupMeetings(12, 3), []);

    const result = await computeClosingStatus('period-1');
    const payStation = result.stations.find((s) => s.key === 'payment');

    expect(payStation!.status).toBe('pending');
    expect(payStation!.explanation).toContain('אין תנועות בנק');
  });

  it('station 4: bank debit transaction is not counted as payment evidence', async () => {
    const period = makePeriod();
    const bankTxs = [{ id: 'bt-1', amount: 4200, counterpartyName: 'test', valueDate: new Date(), bookingStatus: 'booked', type: 'debt' }];
    setupDefaults(period, setupMeetings(12, 3), bankTxs);

    const result = await computeClosingStatus('period-1');
    const payStation = result.stations.find((s) => s.key === 'payment');

    expect(payStation!.status).not.toBe('ok');
  });

  it('station 4: paidAmount matches but bank credit total differs → pending (candidate for review)', async () => {
    const period = makePeriod();
    const bankTxs = [{ id: 'bt-1', amount: 3840, counterpartyName: 'test', valueDate: new Date(), bookingStatus: 'booked', type: 'credit' }];
    setupDefaults(period, setupMeetings(12, 3), bankTxs);

    const result = await computeClosingStatus('period-1');
    const payStation = result.stations.find((s) => s.key === 'payment');

    expect(payStation!.status).toBe('pending');
    expect(payStation!.explanation).toContain('מועמד לבדיקה');
  });

  it('station 4: payment sum ≠ paidAmount → anomaly (double counting)', async () => {
    const period = makePeriod({
      paidAmount: 4200,
      payments: [
        { id: 'pay-1', amount: 4200, morningReceiptId: null, morningReceiptNumber: null },
        { id: 'pay-2', amount: 4200, morningReceiptId: null, morningReceiptNumber: null },
      ],
    });
    setupDefaults(period, setupMeetings(12, 3), []);

    const result = await computeClosingStatus('period-1');
    const payStation = result.stations.find((s) => s.key === 'payment');

    expect(payStation!.status).toBe('anomaly');
    expect(payStation!.explanation).toContain('ספירה כפולה');
  });

  it('station 5: 305 without receipt → pending', async () => {
    const period = makePeriod({
      taxInvoiceType: 305,
      payments: [{ id: 'pay-1', amount: 4200, morningReceiptId: null, morningReceiptNumber: null }],
    });
    const bankTxs = [{ id: 'bt-1', amount: 4200, counterpartyName: 'test', valueDate: new Date(), bookingStatus: 'booked', type: 'credit' }];
    setupDefaults(period, setupMeetings(12, 3), bankTxs);

    const result = await computeClosingStatus('period-1');
    const finalDoc = result.stations.find((s) => s.key === 'final_document');

    expect(finalDoc!.status).toBe('pending');
    expect(finalDoc!.explanation).toContain('305');
    expect(finalDoc!.explanation).toContain('קבלה');
  });

  it('station 5: 305 with receipt → ok', async () => {
    const period = makePeriod({
      taxInvoiceType: 305,
      payments: [{ id: 'pay-1', amount: 4200, morningReceiptId: 'rcpt-1', morningReceiptNumber: 70001 }],
    });
    const bankTxs = [{ id: 'bt-1', amount: 4200, counterpartyName: 'test', valueDate: new Date(), bookingStatus: 'booked', type: 'credit' }];
    setupDefaults(period, setupMeetings(12, 3), bankTxs);

    const result = await computeClosingStatus('period-1');
    const finalDoc = result.stations.find((s) => s.key === 'final_document');

    expect(finalDoc!.status).toBe('ok');
    expect(finalDoc!.evidence).toContain('חשבונית מס');
    expect(finalDoc!.evidence).toContain('קבלה');
    expect(finalDoc!.evidence).toContain('70001');
  });

  it('station 4: partial payment → pending', async () => {
    const period = makePeriod({
      paidAmount: 2000,
      payments: [{ id: 'pay-1', amount: 2000, morningReceiptId: null, morningReceiptNumber: null }],
    });
    setupDefaults(period, setupMeetings(12, 3), []);

    const result = await computeClosingStatus('period-1');
    const payStation = result.stations.find((s) => s.key === 'payment');

    expect(payStation!.status).toBe('pending');
    expect(payStation!.explanation).toContain('חלקי');
  });

  it('station 2: draft period → pending (not ok)', async () => {
    const period = makePeriod({ status: 'draft' });
    setupDefaults(period, setupMeetings(12, 3), []);

    const result = await computeClosingStatus('period-1');
    const billingStation = result.stations.find((s) => s.key === 'billing');

    expect(billingStation!.status).toBe('pending');
    expect(billingStation!.explanation).toContain('טיוטה');
  });

  it('station 2: billing with zero completed meetings → pending (severe mismatch)', async () => {
    const period = makePeriod({
      totalAmount: 5000,
      lines: [{ total: 5000, sortOrder: 1 }],
    });
    setupDefaults(period, setupMeetings(0, 0), []);

    const result = await computeClosingStatus('period-1');
    const billingStation = result.stations.find((s) => s.key === 'billing');

    expect(billingStation!.status).toBe('pending');
    expect(billingStation!.explanation).toContain('פער חמור');
  });

  it('station 2: moderate activity gap shown in evidence but still ok', async () => {
    const period = makePeriod();
    setupDefaults(period, setupMeetings(12, 3), []);

    const result = await computeClosingStatus('period-1');
    const billingStation = result.stations.find((s) => s.key === 'billing');

    expect(billingStation!.status).toBe('ok');
    expect(billingStation!.evidence).toContain('פעילות');
  });
});

describe('getClosingDashboard', () => {
  function setupDashboard(count: number) {
    const periods: any[] = [];
    for (let i = 0; i < count; i++) {
      periods.push({
        id: `period-${i}`,
        monthStart: new Date('2026-11-01'),
        institutionalOrderId: `order-${i}`,
        totalAmount: 1000,
        paidAmount: 1180,
        status: 'issued',
        morningDocId: `doc-${i}`,
        morningDocNumber: 40000 + i,
        taxInvoiceId: `inv-${i}`,
        taxInvoiceNumber: 65000 + i,
        taxInvoiceType: 320,
        paymentStatus: 'paid',
        proformaSnapshot: null,
        institutionalOrder: { orderName: `Order ${i}`, branch: { name: `Branch ${i}` } },
        lines: [{ total: 1000, sortOrder: 1 }],
        payments: [{ id: `pay-${i}`, amount: 1180, morningReceiptId: null, morningReceiptNumber: null }],
      });
    }
    prismaMock.billingPeriod.findMany.mockResolvedValue(periods);
    prismaMock.billingPeriod.findUnique.mockImplementation(async ({ where }: any) => {
      return periods.find((p) => p.id === where.id) ?? null;
    });
    prismaMock.cycle.findMany.mockResolvedValue([{ id: 'c1', name: 'Cycle 1' }]);
    prismaMock.meeting.findMany.mockResolvedValue(setupMeetings(5, 0));
    prismaMock.bankTransaction.findMany.mockResolvedValue([
      { id: 'bt-1', amount: 1180, counterpartyName: 'test', valueDate: new Date(), bookingStatus: 'booked', type: 'credit' },
    ]);
    prismaMock.bankTransaction.count.mockResolvedValue(0);
    prismaMock.institutionalOrder.findMany.mockResolvedValue([]);
  }

  it('summary computed on ALL periods, not just first page', async () => {
    setupDashboard(60);

    const result = await getClosingDashboard({ month: '2026-11', pageSize: 10 });

    expect(result.summary.totalCount).toBe(60);
    expect(result.rows).toHaveLength(10);
    expect(result.total).toBe(60);
    expect(result.totalFiltered).toBe(60);
    expect(result.page).toBe(1);
    expect(result.pageSize).toBe(10);
  });

  it('outstanding per-period: overpayment does not offset other debts', async () => {
    const periods = [
      {
        id: 'period-a', monthStart: new Date('2026-11-01'), institutionalOrderId: 'order-a',
        totalAmount: 1000, paidAmount: 1400, status: 'issued',
        morningDocId: 'doc-a', morningDocNumber: 1001,
        taxInvoiceId: 'inv-a', taxInvoiceNumber: 2001, taxInvoiceType: 320,
        paymentStatus: 'paid', proformaSnapshot: null,
        institutionalOrder: { id: 'order-a', orderName: 'A', pricePerMeeting: 200, billingMode: 'per_meeting', branch: { name: 'B' } },
        lines: [{ total: 1000, sortOrder: 1 }],
        payments: [{ id: 'pay-a', amount: 1400, morningReceiptId: null, morningReceiptNumber: null }],
      },
      {
        id: 'period-b', monthStart: new Date('2026-11-01'), institutionalOrderId: 'order-b',
        totalAmount: 1000, paidAmount: 800, status: 'issued',
        morningDocId: 'doc-b', morningDocNumber: 1002,
        taxInvoiceId: 'inv-b', taxInvoiceNumber: 2002, taxInvoiceType: 320,
        paymentStatus: 'partial', proformaSnapshot: null,
        institutionalOrder: { id: 'order-b', orderName: 'B', pricePerMeeting: 200, billingMode: 'per_meeting', branch: { name: 'B' } },
        lines: [{ total: 1000, sortOrder: 1 }],
        payments: [{ id: 'pay-b', amount: 800, morningReceiptId: null, morningReceiptNumber: null }],
      },
    ];
    prismaMock.billingPeriod.findMany.mockResolvedValue(periods);
    prismaMock.billingPeriod.findUnique.mockImplementation(async ({ where }: any) => {
      return periods.find((p) => p.id === where.id) ?? null;
    });
    prismaMock.cycle.findMany.mockResolvedValue([{ id: 'c1', name: 'Cycle 1' }]);
    prismaMock.meeting.findMany.mockResolvedValue(setupMeetings(5, 0));
    prismaMock.bankTransaction.findMany.mockResolvedValue([]);
    prismaMock.bankTransaction.count.mockResolvedValue(0);
    prismaMock.institutionalOrder.findMany.mockResolvedValue([]);

    const result = await getClosingDashboard({ month: '2026-11' });

    expect(result.summary.totalOutstanding).toBeGreaterThan(0);
    expect(result.summary.totalOverpayment).toBeGreaterThan(0);
    expect(result.summary.totalOutstanding).not.toBe(
      result.summary.totalGross - result.summary.totalPaid,
    );
  });

  it('missing billing period: order with activity but no period appears as anomaly', async () => {
    prismaMock.billingPeriod.findMany.mockResolvedValue([]);
    prismaMock.institutionalOrder.findMany.mockResolvedValue([
      {
        id: 'order-orphan',
        orderName: 'Orphan Order',
        branch: { name: 'Orphan Branch' },
        cycles: [{
          id: 'c-orphan',
          meetings: [
            { id: 'm-1', status: 'completed' },
            { id: 'm-2', status: 'completed' },
          ],
        }],
      },
    ]);
    prismaMock.bankTransaction.count.mockResolvedValue(0);

    const result = await getClosingDashboard({ month: '2026-11' });

    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].closingStatus).toBe('anomaly');
    expect(result.rows[0].billingPeriodId).toContain('missing:');
    expect(result.rows[0].orderName).toBe('Orphan Order');
    expect(result.summary.anomalyCount).toBe(1);
  });

  it('status filter applied before pagination — correct totalFiltered', async () => {
    const periods: any[] = [];
    for (let i = 0; i < 5; i++) {
      periods.push({
        id: `period-${i}`,
        monthStart: new Date('2026-11-01'),
        institutionalOrderId: `order-${i}`,
        totalAmount: 1000,
        paidAmount: i < 2 ? 1180 : 0,
        status: 'issued',
        morningDocId: i < 2 ? `doc-${i}` : null,
        morningDocNumber: i < 2 ? 40000 + i : null,
        taxInvoiceId: i < 2 ? `inv-${i}` : null,
        taxInvoiceNumber: i < 2 ? 65000 + i : null,
        taxInvoiceType: i < 2 ? 320 : null,
        paymentStatus: i < 2 ? 'paid' : 'unpaid',
        proformaSnapshot: null,
        institutionalOrder: { orderName: `Order ${i}`, branch: { name: `Branch ${i}` } },
        lines: i < 2 ? [{ total: 1000, sortOrder: 1 }] : [],
        payments: i < 2
          ? [{ id: `pay-${i}`, amount: 1180, morningReceiptId: null, morningReceiptNumber: null }]
          : [],
      });
    }
    prismaMock.billingPeriod.findMany.mockResolvedValue(periods);
    prismaMock.billingPeriod.findUnique.mockImplementation(async ({ where }: any) => {
      return periods.find((p) => p.id === where.id) ?? null;
    });
    prismaMock.cycle.findMany.mockResolvedValue([{ id: 'c1', name: 'Cycle 1' }]);
    prismaMock.meeting.findMany.mockResolvedValue(setupMeetings(5, 0));
    prismaMock.bankTransaction.findMany.mockResolvedValue([
      { id: 'bt-1', amount: 1180, counterpartyName: 'test', valueDate: new Date(), bookingStatus: 'booked', type: 'credit' },
    ]);
    prismaMock.bankTransaction.count.mockResolvedValue(0);
    prismaMock.institutionalOrder.findMany.mockResolvedValue([]);

    const result = await getClosingDashboard({ month: '2026-11', status: 'pending' });

    expect(result.summary.totalCount).toBe(5);
    expect(result.totalFiltered).toBeLessThan(5);
    expect(result.rows.length).toBe(result.totalFiltered);
  });

  it('no duplicate BillingPayment: each period counted once', async () => {
    setupDashboard(3);

    const result = await getClosingDashboard({ month: '2026-11' });

    const ids = result.rows.map((r) => r.billingPeriodId);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('pagination: page 2 returns next batch', async () => {
    setupDashboard(60);

    const p1 = await getClosingDashboard({ month: '2026-11', page: 1, pageSize: 10 });
    const p2 = await getClosingDashboard({ month: '2026-11', page: 2, pageSize: 10 });

    expect(p1.rows).toHaveLength(10);
    expect(p2.rows).toHaveLength(10);
    expect(p2.page).toBe(2);
    const ids1 = new Set(p1.rows.map((r) => r.billingPeriodId));
    const ids2 = new Set(p2.rows.map((r) => r.billingPeriodId));
    expect([...ids2].some((id) => ids1.has(id))).toBe(false);
  });
});
