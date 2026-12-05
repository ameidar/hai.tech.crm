import { prisma } from '../utils/prisma.js';

const monthStart = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));

/**
 * Meetings already billed: linked to an issued billing period, or falling in a month covered by
 * an issued period of their cycle's order.
 */
export async function billedMeetingIds(meetingIds: string[]): Promise<Set<string>> {
  const billed = new Set<string>();
  if (meetingIds.length === 0) return billed;
  const links = await prisma.billingPeriodMeeting.findMany({
    where: { meetingId: { in: meetingIds }, billingPeriod: { status: 'issued' } },
    select: { meetingId: true },
  });
  for (const l of links) billed.add(l.meetingId);

  const rest = meetingIds.filter((id) => !billed.has(id));
  if (rest.length === 0) return billed;
  const meetings = await prisma.meeting.findMany({
    where: { id: { in: rest } },
    select: { id: true, scheduledDate: true, cycle: { select: { institutionalOrderId: true } } },
  });
  const orderIds = [...new Set(meetings.map((m) => m.cycle?.institutionalOrderId).filter(Boolean))] as string[];
  if (orderIds.length === 0) return billed;
  const periods = await prisma.billingPeriod.findMany({
    where: { institutionalOrderId: { in: orderIds }, status: 'issued' },
    select: { institutionalOrderId: true, monthStart: true, monthEnd: true },
  });
  for (const m of meetings) {
    const orderId = m.cycle?.institutionalOrderId;
    if (!orderId) continue;
    const ms = monthStart(m.scheduledDate).getTime();
    if (periods.some((p) => p.institutionalOrderId === orderId && p.monthStart.getTime() <= ms && p.monthEnd.getTime() >= ms)) {
      billed.add(m.id);
    }
  }
  return billed;
}

