import { describe, it, expect, vi, beforeEach } from 'vitest';

const prismaMock = vi.hoisted(() => ({
  institutionalOrder: { findUnique: vi.fn() },
  billingPeriodMeeting: { findMany: vi.fn() },
  billingPeriod: { findMany: vi.fn() },
  meeting: { findMany: vi.fn() },
  cycle: { findUnique: vi.fn(), update: vi.fn() },
  auditLog: { create: vi.fn() },
}));
vi.mock('../../utils/prisma.js', () => ({ prisma: prismaMock }));

import { assertBilledChangeConfirmed, BILLED_CHANGE_CODE, getOrderUsage, usageKind } from '../order-usage.js';
import { billedMeetingIds } from '../billed-meetings.js';

const m = (status: string, revenue: number, extra: Record<string, unknown> = {}) =>
  ({ status, nature: 'regular', revenue, billingUnits: null, billingUnitPrice: null, orderLineId: null, ...extra });

describe('usageKind (Inna rule 2)', () => {
  it('completed = used, scheduled = reserved, cancelled/postponed/tentative/no_revenue not counted', () => {
    expect(usageKind({ status: 'completed' })).toBe('used');
    expect(usageKind({ status: 'scheduled' })).toBe('reserved');
    expect(usageKind({ status: 'cancelled' })).toBeNull();
    expect(usageKind({ status: 'postponed' })).toBeNull();
    expect(usageKind({ status: 'tentative' })).toBeNull();
    expect(usageKind({ status: 'completed', nature: 'no_revenue' })).toBeNull();
  });
});

describe('getOrderUsage', () => {
  beforeEach(() => vi.clearAllMocks());

  it('tracks money and units per line, with meeting-level line overrides', async () => {
    prismaMock.institutionalOrder.findUnique.mockResolvedValue({
      id: 'o1', totalAmount: 10000, estimatedTotal: null,
      lines: [
        { id: 'L1', label: 'שעות אקדמיות', unitMinutes: 45, unitPrice: 250, quantity: 30 },
        { id: 'L2', label: 'יום יריד', unitMinutes: 180, unitPrice: 1500, quantity: 1 },
      ],
      cycles: [{
        id: 'c1', type: 'institutional_fixed', orderLineId: 'L1', billingUnitPrice: 250, billingUnitsPerMeeting: 3,
        meetings: [
          m('completed', 750),
          m('completed', 1000, { billingUnits: 4 }),
          m('scheduled', 750),
          m('cancelled', 0),
          m('postponed', 0),
          m('scheduled', 3000, { orderLineId: 'L2', billingUnitPrice: 1500, billingUnits: 2 }),
        ],
      }],
    });

    const u = await getOrderUsage('o1');
    expect(u.money).toEqual({ ordered: 10000, used: 1750, reserved: 3750, available: 4500, status: 'ok' });
    expect(u.lines[0]).toMatchObject({ lineId: 'L1', ordered: 30, used: 7, reserved: 3, available: 20, status: 'ok', cycles: 1 });
    expect(u.lines[1]).toMatchObject({ lineId: 'L2', ordered: 1, used: 0, reserved: 2, available: -1, status: 'over' });
    expect(u.warnings).toEqual([expect.stringContaining('חריגה ב"יום יריד"')]);
  });

  it('derives reserved money from the same billing units as the line when stored revenue is stale', async () => {
    prismaMock.institutionalOrder.findUnique.mockResolvedValue({
      id: 'o1', totalAmount: 3000, estimatedTotal: null,
      lines: [
        { id: 'L1', label: 'שעה אקדמית', unitMinutes: 45, unitPrice: 250, quantity: 12 },
      ],
      cycles: [{
        id: 'c1', type: 'institutional_fixed', orderLineId: 'L1', billingUnitPrice: 250, billingUnitsPerMeeting: 3,
        meetings: [
          m('postponed', 0),
          m('scheduled', 750),
          m('scheduled', 750),
          m('scheduled', 750),
          // Replacement meeting was added with stale stored revenue, but still reserves 3 units.
          m('scheduled', 0),
        ],
      }],
    });

    const u = await getOrderUsage('o1');
    expect(u.money).toEqual({ ordered: 3000, used: 0, reserved: 3000, available: 0, status: 'low' });
    expect(u.lines[0]).toMatchObject({ ordered: 12, used: 0, reserved: 12, available: 0, status: 'low' });
  });

  it('orders without lines are tracked by money only; low = ≤10% left', async () => {
    prismaMock.institutionalOrder.findUnique.mockResolvedValue({
      id: 'o1', totalAmount: null, estimatedTotal: 1000, lines: [],
      cycles: [{ id: 'c1', type: 'institutional_fixed', orderLineId: null, billingUnitPrice: null, billingUnitsPerMeeting: null,
        meetings: [m('completed', 500), m('scheduled', 450)] }],
    });
    const u = await getOrderUsage('o1');
    expect(u.lines).toEqual([]);
    expect(u.money).toMatchObject({ ordered: 1000, available: 50, status: 'low' });
    expect(u.warnings[0]).toContain('נשארו');
  });

  it('no ordered amount = untracked, no warnings', async () => {
    prismaMock.institutionalOrder.findUnique.mockResolvedValue({
      id: 'o1', totalAmount: null, estimatedTotal: null, lines: [], cycles: [],
    });
    const u = await getOrderUsage('o1');
    expect(u.money.status).toBe('untracked');
    expect(u.warnings).toEqual([]);
  });
});

describe('billed meetings (Inna rule 4)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('detects meetings linked to an issued period or in an issued month', async () => {
    prismaMock.billingPeriodMeeting.findMany.mockResolvedValue([{ meetingId: 'a' }]);
    prismaMock.meeting.findMany.mockResolvedValue([
      { id: 'b', scheduledDate: new Date('2026-11-10T00:00:00Z'), cycle: { institutionalOrderId: 'o1' } },
      { id: 'c', scheduledDate: new Date('2026-12-10T00:00:00Z'), cycle: { institutionalOrderId: 'o1' } },
    ]);
    prismaMock.billingPeriod.findMany.mockResolvedValue([
      { institutionalOrderId: 'o1', monthStart: new Date('2026-11-01T00:00:00Z'), monthEnd: new Date('2026-11-01T00:00:00Z') },
    ]);
    expect([...(await billedMeetingIds(['a', 'b', 'c']))].sort()).toEqual(['a', 'b']);
  });

  it('requires explicit confirmation to change a billed meeting', async () => {
    prismaMock.billingPeriodMeeting.findMany.mockResolvedValue([{ meetingId: 'a' }]);
    await expect(assertBilledChangeConfirmed('a', undefined)).rejects.toMatchObject({
      statusCode: 409, data: { code: BILLED_CHANGE_CODE },
    });
    await expect(assertBilledChangeConfirmed('a', true)).resolves.toBe(true);
  });

  it('unbilled meetings change freely', async () => {
    prismaMock.billingPeriodMeeting.findMany.mockResolvedValue([]);
    prismaMock.meeting.findMany.mockResolvedValue([]);
    await expect(assertBilledChangeConfirmed('x', undefined)).resolves.toBe(false);
  });
});
