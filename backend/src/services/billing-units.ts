import { prisma } from '../utils/prisma.js';
import { billedMeetingIds } from './billed-meetings.js';
import { billingUnitsMeetingRevenue, fixedMeetingRevenue, roundMoney, usesBillingUnits } from '../utils/revenue.js';

/** Cycle fields that configure billing units. */
export const BILLING_UNIT_FIELDS = ['billingUnitLabel', 'billingUnitMinutes', 'billingUnitPrice', 'billingUnitsPerMeeting', 'orderLineId'] as const;

export const touchesBillingUnits = (data: Record<string, unknown> | null | undefined): boolean =>
  !!data && BILLING_UNIT_FIELDS.some((k) => data[k] !== undefined);

/**
 * meetingRevenue to store for a cycle being created/updated: for unit-billed cycles it is kept
 * equal to billingUnitsPerMeeting × billingUnitPrice, so every path that still reads
 * cycle.meetingRevenue (meeting generation, forecast, order checks) gets the right default.
 */
export function syncedMeetingRevenue<T extends { type?: string | null; meetingRevenue?: any; billingUnitPrice?: any; billingUnitsPerMeeting?: any }>(
  cycle: T,
): number | null | undefined {
  return usesBillingUnits(cycle) ? billingUnitsMeetingRevenue(cycle) : cycle.meetingRevenue;
}

/**
 * After a cycle's billing-unit configuration changed: keep cycle.meetingRevenue in sync and
 * re-price its meetings (scheduled, tentative and already-held) as units × unit price, honoring
 * each meeting's own billingUnits / order-line price. Meetings already billed (issued period)
 * are NOT changed silently — they are skipped and must be fixed per meeting with confirmation.
 * Cancelled/postponed and no_revenue meetings are left at 0.
 */
export async function applyBillingUnitsToCycle(cycleId: string): Promise<number> {
  const cycle = await prisma.cycle.findUnique({ where: { id: cycleId } });
  if (!cycle || cycle.type !== 'institutional_fixed') return 0;
  const cycleUnitBilled = usesBillingUnits(cycle);

  if (cycleUnitBilled) {
    const perMeeting = billingUnitsMeetingRevenue(cycle);
    if (Number(cycle.meetingRevenue ?? 0) !== perMeeting) {
      await prisma.cycle.update({ where: { id: cycleId }, data: { meetingRevenue: perMeeting } });
    }
  }

  const meetings = await prisma.meeting.findMany({
    where: {
      cycleId,
      deletedAt: null,
      status: { in: ['scheduled', 'completed', 'tentative'] },
      nature: { not: 'no_revenue' },
      // Without a cycle unit price only meetings priced by their own order line are unit-billed.
      ...(cycleUnitBilled ? {} : { billingUnitPrice: { not: null } }),
    },
    select: { id: true, revenue: true, profit: true, billingUnits: true, billingUnitPrice: true },
  });
  const billed = await billedMeetingIds(meetings.map((m) => m.id));

  let updated = 0;
  for (const m of meetings) {
    if (billed.has(m.id)) continue;
    const revenue = fixedMeetingRevenue(cycle, m);
    const oldRevenue = Number(m.revenue ?? 0);
    if (revenue === oldRevenue) continue;
    await prisma.meeting.update({
      where: { id: m.id },
      data: { revenue, profit: roundMoney(Number(m.profit ?? 0) + (revenue - oldRevenue)) },
    });
    updated++;
  }
  return updated;
}
