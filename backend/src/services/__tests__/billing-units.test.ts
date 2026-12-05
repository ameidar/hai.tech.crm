import { describe, it, expect, vi, beforeEach } from 'vitest';

const prismaMock = vi.hoisted(() => ({
  billingPeriod: { findUnique: vi.fn(), findFirst: vi.fn(), create: vi.fn(), findMany: vi.fn() },
  billingPeriodLine: { deleteMany: vi.fn() },
  cycle: { findMany: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
  institutionalOrder: { findUnique: vi.fn() },
  institutionalOrderLine: { findMany: vi.fn() },
  billingPeriodMeeting: { findMany: vi.fn() },
  meeting: { findMany: vi.fn(), update: vi.fn() },
}));

vi.mock('../../utils/prisma.js', () => ({ prisma: prismaMock }));

import { generateBillingPeriod } from '../billing.js';
import { applyBillingUnitsToCycle, syncedMeetingRevenue, touchesBillingUnits } from '../billing-units.js';
import {
  fixedMeetingRevenue,
  meetingBillingUnits,
  meetingRevenueForCycle,
  meetingRevenueForMeeting,
  usesBillingUnits,
} from '../../utils/revenue.js';

const tiberias = {
  type: 'institutional_fixed',
  meetingRevenue: 750,
  billingUnitLabel: 'שעות אקדמיות',
  billingUnitMinutes: 45,
  billingUnitPrice: 250,
  billingUnitsPerMeeting: 3,
};

describe('billing units — revenue', () => {
  it('only institutional_fixed cycles with a unit price bill by units', () => {
    expect(usesBillingUnits(tiberias)).toBe(true);
    expect(usesBillingUnits({ ...tiberias, billingUnitPrice: null })).toBe(false);
    expect(usesBillingUnits({ ...tiberias, type: 'institutional_per_child' })).toBe(false);
  });

  it('meeting units: own override, else cycle default, else 1', () => {
    expect(meetingBillingUnits(tiberias, { billingUnits: 4 })).toBe(4);
    expect(meetingBillingUnits(tiberias, { billingUnits: null })).toBe(3);
    expect(meetingBillingUnits({ ...tiberias, billingUnitsPerMeeting: null }, null)).toBe(1);
    expect(meetingBillingUnits(tiberias, { billingUnits: 0 })).toBe(0);
  });

  it('revenue = units × unit price, independent of duration (Tiberias: 3 × 250)', () => {
    expect(fixedMeetingRevenue(tiberias, null)).toBe(750);
    expect(fixedMeetingRevenue(tiberias, { billingUnits: 4 })).toBe(1000);
    expect(meetingRevenueForMeeting(tiberias, { billingUnits: 2.5 })).toBe(625);
    expect(meetingRevenueForMeeting(tiberias, { nature: 'no_revenue', billingUnits: 4 })).toBe(0);
    expect(meetingRevenueForCycle(tiberias)).toBe(750);
  });

  it('cycles without units keep meetingRevenue per meeting', () => {
    const plain = { type: 'institutional_fixed', meetingRevenue: 350 };
    expect(fixedMeetingRevenue(plain, { billingUnits: 4 })).toBe(350);
    expect(meetingRevenueForCycle(plain)).toBe(350);
  });

  it('cycle meetingRevenue is kept = units per meeting × unit price', () => {
    expect(syncedMeetingRevenue({ ...tiberias, meetingRevenue: 1 })).toBe(750);
    expect(syncedMeetingRevenue({ type: 'institutional_fixed', meetingRevenue: 350 })).toBe(350);
    expect(touchesBillingUnits({ billingUnitPrice: 250 })).toBe(true);
    expect(touchesBillingUnits({ name: 'x' })).toBe(false);
  });
});

describe('applyBillingUnitsToCycle', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.billingPeriodMeeting.findMany.mockResolvedValue([]);
  });

  it('skips meetings already billed (no silent change after billing)', async () => {
    prismaMock.cycle.findUnique.mockResolvedValue({ id: 'c1', ...tiberias, meetingRevenue: 750 });
    prismaMock.meeting.findMany.mockResolvedValueOnce([
      { id: 'm1', revenue: 900, profit: 510, billingUnits: null },
      { id: 'm2', revenue: 900, profit: 510, billingUnits: null },
    ]);
    prismaMock.billingPeriodMeeting.findMany.mockResolvedValue([{ meetingId: 'm1' }]);
    prismaMock.meeting.findMany.mockResolvedValueOnce([]); // month lookup for m2
    expect(await applyBillingUnitsToCycle('c1')).toBe(1);
    expect(prismaMock.meeting.update).toHaveBeenCalledTimes(1);
    expect(prismaMock.meeting.update).toHaveBeenCalledWith({ where: { id: 'm2' }, data: { revenue: 750, profit: 360 } });
  });

  it('re-prices meetings by their units and keeps profit consistent', async () => {
    prismaMock.cycle.findUnique.mockResolvedValue({ id: 'c1', ...tiberias, meetingRevenue: 900 });
    prismaMock.meeting.findMany.mockResolvedValue([
      { id: 'm1', revenue: 900, profit: 510, billingUnits: null },
      { id: 'm2', revenue: 900, profit: 510, billingUnits: 4 },
      { id: 'm3', revenue: 750, profit: 400, billingUnits: null },
    ]);
    const updated = await applyBillingUnitsToCycle('c1');
    expect(updated).toBe(2);
    expect(prismaMock.cycle.update).toHaveBeenCalledWith({ where: { id: 'c1' }, data: { meetingRevenue: 750 } });
    expect(prismaMock.meeting.update).toHaveBeenCalledWith({ where: { id: 'm1' }, data: { revenue: 750, profit: 360 } });
    expect(prismaMock.meeting.update).toHaveBeenCalledWith({ where: { id: 'm2' }, data: { revenue: 1000, profit: 610 } });
  });

  it('is a no-op for cycles that do not bill by units', async () => {
    prismaMock.cycle.findUnique.mockResolvedValue({ id: 'c1', type: 'institutional_fixed', meetingRevenue: 350 });
    prismaMock.meeting.findMany.mockResolvedValueOnce([]);
    expect(await applyBillingUnitsToCycle('c1')).toBe(0);
    // Only meetings priced by their own order line are considered.
    expect(prismaMock.meeting.findMany.mock.calls[0][0].where).toMatchObject({ billingUnitPrice: { not: null } });
    expect(prismaMock.cycle.update).not.toHaveBeenCalled();
  });
});

describe('generateBillingPeriod — unit-billed cycles', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.billingPeriod.findUnique.mockResolvedValue(null);
    prismaMock.billingPeriod.findFirst.mockResolvedValue(null);
    prismaMock.billingPeriod.create.mockImplementation(async ({ data }: any) => ({ id: 'p1', ...data }));
    prismaMock.institutionalOrder.findUnique.mockResolvedValue({ billingMode: 'per_meeting' });
    prismaMock.institutionalOrderLine.findMany.mockResolvedValue([{ id: 'L2', label: 'יום יריד' }]);
  });

  it('splits a cycle with meetings on another order line by unit type', async () => {
    prismaMock.cycle.findMany.mockResolvedValue([{
      id: 'c1', name: 'טבריה', ...tiberias, studentCount: 0, revenueIncludesVat: false, registrations: [],
      meetings: [
        { id: 'm1', scheduledDate: new Date('2027-01-31T00:00:00Z'), billingUnits: null, billingUnitPrice: null, orderLineId: null },
        { id: 'm2', scheduledDate: new Date('2027-01-10T00:00:00Z'), billingUnits: 1, billingUnitPrice: 1500, orderLineId: 'L2' },
      ],
    }]);
    await generateBillingPeriod('order-1', '2027-01', '2027-01');
    const line = prismaMock.billingPeriod.create.mock.calls[0][0].data.lines.create[0];
    expect(line).toMatchObject({ quantity: 1, unitPrice: 2250, total: 2250 });
    expect(line.description).toContain('3 שעות אקדמיות × 250 ₪ + 1 יום יריד × 1,500 ₪');
  });

  it('bills Σ units × unit price with the unit label', async () => {
    prismaMock.cycle.findMany.mockResolvedValue([{
      id: 'c1', name: 'טבריה', ...tiberias, studentCount: 0, revenueIncludesVat: false, registrations: [],
      meetings: [
        { id: 'm1', scheduledDate: new Date('2027-01-31T00:00:00Z'), billingUnits: null },
        { id: 'm2', scheduledDate: new Date('2027-01-10T00:00:00Z'), billingUnits: 4 },
      ],
    }]);

    await generateBillingPeriod('order-1', '2027-01', '2027-01');

    const line = prismaMock.billingPeriod.create.mock.calls[0][0].data.lines.create[0];
    expect(line).toMatchObject({ quantity: 7, unitPrice: 250, total: 1750 });
    expect(line.description).toContain('7 שעות אקדמיות × 250 ₪ (2 פגישות)');
  });
});
