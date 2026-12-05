import { prisma } from '../utils/prisma.js';
import { billingUnitsMeetingRevenue, fixedMeetingRevenue, roundMoney, usesBillingUnits } from '../utils/revenue.js';

/** Cycle fields that configure billing units. */
export const BILLING_UNIT_FIELDS = ['billingUnitLabel', 'billingUnitMinutes', 'billingUnitPrice', 'billingUnitsPerMeeting'] as const;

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
 * re-price its meetings (scheduled, tentative and already-held — retro corrections are allowed)
 * as units × unit price, honoring each meeting's own billingUnits. Cancelled/postponed and
 * no_revenue meetings are left at 0. No-op for cycles that don't bill by units.
 */
export async function applyBillingUnitsToCycle(cycleId: string): Promise<number> {
  const cycle = await prisma.cycle.findUnique({ where: { id: cycleId } });
  if (!cycle || !usesBillingUnits(cycle)) return 0;

  const perMeeting = billingUnitsMeetingRevenue(cycle);
  if (Number(cycle.meetingRevenue ?? 0) !== perMeeting) {
    await prisma.cycle.update({ where: { id: cycleId }, data: { meetingRevenue: perMeeting } });
  }

  const meetings = await prisma.meeting.findMany({
    where: {
      cycleId,
      deletedAt: null,
      status: { in: ['scheduled', 'completed', 'tentative'] },
      nature: { not: 'no_revenue' },
    },
    select: { id: true, revenue: true, profit: true, billingUnits: true },
  });

  let updated = 0;
  for (const m of meetings) {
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
