/**
 * Institutional order lines + usage tracking (Inna/Hila, 2026-12-05).
 *
 * Two layers:
 *  1. Money (every order): ordered amount (totalAmount ?? estimatedTotal) vs. meeting revenue.
 *  2. Units (optional): order lines — unit type × ordered quantity × unit price. A cycle is linked
 *     to one line (default for its meetings); a single meeting may override the line.
 *
 * Counting rules (agreed with Inna):
 *  - used      = completed meetings
 *  - reserved  = scheduled meetings (a postponed meeting counts only via its new, rescheduled meeting)
 *  - cancelled / postponed / tentative / no_revenue meetings are not counted
 *  - available = ordered − used − reserved
 * Over-ordering only warns — it never blocks.
 */
import { prisma } from '../utils/prisma.js';
import { AppError } from '../middleware/errorHandler.js';
import { logAudit } from '../utils/audit.js';
import { fixedMeetingRevenue, meetingBillingUnits } from '../utils/revenue.js';
import { applyBillingUnitsToCycle } from './billing-units.js';
import { billedMeetingIds } from './billed-meetings.js';

export { billedMeetingIds };
import type { Request } from 'express';

const LOW_SHARE = 0.1; // "running low" when ≤ 10% of the ordered amount is left

const num = (v: unknown): number => {
  if (v == null || v === '') return 0;
  const n = Number(typeof v === 'object' ? (v as { toString(): string }).toString() : v);
  return Number.isFinite(n) ? n : 0;
};
const round2 = (n: number) => Math.round(n * 100) / 100;

export type UsageStatus = 'ok' | 'low' | 'over' | 'untracked';

export interface UsageBucket {
  ordered: number | null; // null = nothing ordered to compare against
  used: number;
  reserved: number;
  available: number | null;
  status: UsageStatus;
}

export interface LineUsage extends UsageBucket {
  lineId: string;
  label: string;
  unitMinutes: number | null;
  unitPrice: number;
  cycles: number;
}

export interface OrderUsage {
  orderId: string;
  money: UsageBucket;
  lines: LineUsage[];
  unassignedUnits: number; // units of unit-billed meetings not linked to any line
  warnings: string[];
}

function bucket(ordered: number | null, used: number, reserved: number): UsageBucket {
  used = round2(used);
  reserved = round2(reserved);
  if (ordered == null || ordered <= 0) {
    return { ordered: null, used, reserved, available: null, status: 'untracked' };
  }
  const available = round2(ordered - used - reserved);
  const status: UsageStatus = available < 0 ? 'over' : available <= ordered * LOW_SHARE ? 'low' : 'ok';
  return { ordered: round2(ordered), used, reserved, available, status };
}

/** Which bucket a meeting counts in, or null when it doesn't count. */
export function usageKind(meeting: { status: string; nature?: string | null }): 'used' | 'reserved' | null {
  if (meeting.nature === 'no_revenue') return null;
  if (meeting.status === 'completed') return 'used';
  if (meeting.status === 'scheduled') return 'reserved';
  return null; // cancelled, postponed (counted via its rescheduled meeting), tentative
}

const fmt = (n: number) => n.toLocaleString('he-IL', { maximumFractionDigits: 2 });

export async function getOrderUsage(orderId: string): Promise<OrderUsage> {
  const order = await prisma.institutionalOrder.findUnique({
    where: { id: orderId },
    select: {
      id: true,
      totalAmount: true,
      estimatedTotal: true,
      lines: { where: { deletedAt: null }, orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }] },
      cycles: {
        where: { deletedAt: null },
        select: {
          id: true,
          type: true,
          orderLineId: true,
          billingUnitPrice: true,
          billingUnitsPerMeeting: true,
          meetings: {
            where: { deletedAt: null },
            select: { status: true, nature: true, revenue: true, billingUnits: true, billingUnitPrice: true, orderLineId: true },
          },
        },
      },
    },
  });
  if (!order) throw new AppError(404, 'Institutional order not found');

  const lineAgg = new Map<string, { used: number; reserved: number; cycles: Set<string> }>();
  for (const l of order.lines) lineAgg.set(l.id, { used: 0, reserved: 0, cycles: new Set() });

  let moneyUsed = 0;
  let moneyReserved = 0;
  let unassignedUnits = 0;

  for (const cycle of order.cycles) {
    if (cycle.orderLineId && lineAgg.has(cycle.orderLineId)) lineAgg.get(cycle.orderLineId)!.cycles.add(cycle.id);
    for (const m of cycle.meetings) {
      const kind = usageKind(m);
      if (!kind) continue;
      // Unit-billed fixed cycles use the same effective units and unit price for both
      // the money bucket and the order-line bucket. A newly added replacement meeting
      // may still have stale/zero stored revenue; that must not make the two summaries
      // disagree. Non-unit cycles continue to use their stored meeting revenue.
      const meetingRevenue = cycle.type === 'institutional_fixed'
        && (num(m.billingUnitPrice) > 0 || num(cycle.billingUnitPrice) > 0)
        ? fixedMeetingRevenue(cycle, m)
        : num(m.revenue);
      if (kind === 'used') moneyUsed += meetingRevenue;
      else moneyReserved += meetingRevenue;

      if (cycle.type !== 'institutional_fixed') continue;
      const lineId = m.orderLineId ?? cycle.orderLineId;
      const unitBilled = lineId != null || num(m.billingUnitPrice) > 0 || num(cycle.billingUnitPrice) > 0;
      if (!unitBilled) continue;
      const units = meetingBillingUnits(cycle, m);
      const agg = lineId ? lineAgg.get(lineId) : undefined;
      if (!agg) {
        unassignedUnits += units;
        continue;
      }
      agg[kind] += units;
    }
  }

  const orderedMoney = num(order.totalAmount) || num(order.estimatedTotal) || null;
  const money = bucket(orderedMoney, moneyUsed, moneyReserved);

  const lines: LineUsage[] = order.lines.map((l) => {
    const agg = lineAgg.get(l.id)!;
    return {
      lineId: l.id,
      label: l.label,
      unitMinutes: l.unitMinutes,
      unitPrice: num(l.unitPrice),
      cycles: agg.cycles.size,
      ...bucket(num(l.quantity), agg.used, agg.reserved),
    };
  });

  const warnings: string[] = [];
  if (money.status === 'over') {
    warnings.push(`חריגה מסכום ההזמנה: הוזמנו ₪${fmt(money.ordered!)}, התקיימו ₪${fmt(money.used)} ומתוכננות ₪${fmt(money.reserved)} (חריגה של ₪${fmt(-money.available!)})`);
  } else if (money.status === 'low') {
    warnings.push(`נשארו ₪${fmt(money.available!)} בלבד מסכום ההזמנה (₪${fmt(money.ordered!)})`);
  }
  for (const l of lines) {
    if (l.status === 'over') {
      warnings.push(`חריגה ב"${l.label}": הוזמנו ${fmt(l.ordered!)}, התקיימו ${fmt(l.used)} ומתוכננות ${fmt(l.reserved)} (חריגה של ${fmt(-l.available!)})`);
    } else if (l.status === 'low') {
      warnings.push(`נשארו ${fmt(l.available!)} ${l.label} בלבד מתוך ${fmt(l.ordered!)}`);
    }
  }

  return { orderId, money, lines, unassignedUnits: round2(unassignedUnits), warnings };
}

/** Over-order warning (null when fine) for the order a cycle belongs to — never throws. */
export async function orderUsageWarningForCycle(cycleId: string): Promise<string | null> {
  try {
    const cycle = await prisma.cycle.findUnique({ where: { id: cycleId }, select: { institutionalOrderId: true } });
    if (!cycle?.institutionalOrderId) return null;
    const usage = await getOrderUsage(cycle.institutionalOrderId);
    const over = usage.warnings.filter((w) => w.startsWith('חריגה'));
    return over.length ? over.join(' · ') : null;
  } catch (err) {
    console.error('[order-usage] warning check failed:', err);
    return null;
  }
}

// ─── Lines CRUD ──────────────────────────────────────────────────────────────

export interface OrderLineInput {
  label: string;
  unitMinutes?: number | null;
  unitPrice: number;
  quantity: number;
  notes?: string | null;
  sortOrder?: number;
}

export async function listOrderLines(orderId: string) {
  return prisma.institutionalOrderLine.findMany({
    where: { institutionalOrderId: orderId, deletedAt: null },
    orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
  });
}

export async function createOrderLine(orderId: string, input: OrderLineInput) {
  const order = await prisma.institutionalOrder.findUnique({ where: { id: orderId }, select: { id: true } });
  if (!order) throw new AppError(404, 'Institutional order not found');
  return prisma.institutionalOrderLine.create({
    data: {
      institutionalOrderId: orderId,
      label: input.label.trim(),
      unitMinutes: input.unitMinutes ?? null,
      unitPrice: input.unitPrice,
      quantity: input.quantity,
      notes: input.notes ?? null,
      sortOrder: input.sortOrder ?? 0,
    },
  });
}

async function getLineOrThrow(orderId: string, lineId: string) {
  const line = await prisma.institutionalOrderLine.findFirst({
    where: { id: lineId, institutionalOrderId: orderId, deletedAt: null },
  });
  if (!line) throw new AppError(404, 'שורת ההזמנה לא נמצאה');
  return line;
}

/**
 * Update a line. Label/minutes/price changes flow to its cycles (copied onto them and their
 * meetings re-priced) and to meetings that override onto this line — billed meetings are skipped.
 */
export async function updateOrderLine(orderId: string, lineId: string, input: Partial<OrderLineInput>) {
  await getLineOrThrow(orderId, lineId);
  const line = await prisma.institutionalOrderLine.update({
    where: { id: lineId },
    data: {
      ...(input.label !== undefined && { label: input.label.trim() }),
      ...(input.unitMinutes !== undefined && { unitMinutes: input.unitMinutes }),
      ...(input.unitPrice !== undefined && { unitPrice: input.unitPrice }),
      ...(input.quantity !== undefined && { quantity: input.quantity }),
      ...(input.notes !== undefined && { notes: input.notes }),
      ...(input.sortOrder !== undefined && { sortOrder: input.sortOrder }),
    },
  });
  if (input.label !== undefined || input.unitMinutes !== undefined || input.unitPrice !== undefined) {
    await syncLineToCyclesAndMeetings(line.id);
  }
  return line;
}

export async function deleteOrderLine(orderId: string, lineId: string) {
  await getLineOrThrow(orderId, lineId);
  const [cycles, meetings] = await Promise.all([
    prisma.cycle.count({ where: { orderLineId: lineId, deletedAt: null } }),
    prisma.meeting.count({ where: { orderLineId: lineId, deletedAt: null } }),
  ]);
  if (cycles + meetings > 0) {
    throw new AppError(400, `לא ניתן למחוק שורה שמשויכים אליה ${cycles} מחזורים ו-${meetings} פגישות. יש לשייך אותם לשורה אחרת קודם.`);
  }
  await prisma.institutionalOrderLine.update({ where: { id: lineId }, data: { deletedAt: new Date() } });
}

/** Cycle billing fields that mirror its order line. */
export function lineToCycleFields(line: { label: string; unitMinutes: number | null; unitPrice: unknown }) {
  return {
    billingUnitLabel: line.label,
    billingUnitMinutes: line.unitMinutes,
    billingUnitPrice: num(line.unitPrice),
  };
}

/**
 * Resolve an orderLineId sent with a cycle create/update: must belong to the cycle's order.
 * Returns the billing fields to copy onto the cycle (null = unlinking).
 */
export async function resolveCycleOrderLine(orderLineId: string | null, institutionalOrderId: string | null | undefined) {
  if (!orderLineId) return null;
  const line = await prisma.institutionalOrderLine.findFirst({ where: { id: orderLineId, deletedAt: null } });
  if (!line) throw new AppError(400, 'שורת ההזמנה לא נמצאה');
  if (!institutionalOrderId || line.institutionalOrderId !== institutionalOrderId) {
    throw new AppError(400, 'שורת ההזמנה שייכת להזמנה אחרת מזו של המחזור');
  }
  return lineToCycleFields(line);
}

async function syncLineToCyclesAndMeetings(lineId: string) {
  const line = await prisma.institutionalOrderLine.findUnique({ where: { id: lineId } });
  if (!line) return;
  const cycles = await prisma.cycle.findMany({ where: { orderLineId: lineId, deletedAt: null }, select: { id: true } });
  for (const c of cycles) {
    await prisma.cycle.update({ where: { id: c.id }, data: lineToCycleFields(line) });
    await applyBillingUnitsToCycle(c.id);
  }
  // Meetings that override onto this line (inside other cycles): refresh their price snapshot.
  const meetings = await prisma.meeting.findMany({
    where: { orderLineId: lineId, deletedAt: null },
    select: { id: true, cycleId: true },
  });
  const billed = await billedMeetingIds(meetings.map((m) => m.id));
  for (const m of meetings) {
    if (billed.has(m.id)) continue;
    await prisma.meeting.update({ where: { id: m.id }, data: { billingUnitPrice: num(line.unitPrice) } });
  }
  const touchedCycles = new Set(meetings.filter((m) => !billed.has(m.id)).map((m) => m.cycleId));
  for (const cycleId of touchedCycles) await applyBillingUnitsToCycle(cycleId);
}

// ─── Billed meetings (rule 4: no silent changes after billing) ───────────────

export const BILLED_CHANGE_CODE = 'BILLED_CHANGE_CONFIRM_REQUIRED';

/**
 * Guard for editing a meeting's billing data (units / order line) after it was billed:
 * requires an explicit confirmation flag; the confirmed change is audit-logged by the caller
 * through logBilledMeetingChange.
 */
export async function assertBilledChangeConfirmed(meetingId: string, confirmed: boolean | undefined): Promise<boolean> {
  const billed = (await billedMeetingIds([meetingId])).has(meetingId);
  if (billed && !confirmed) {
    throw new AppError(
      409,
      'הפגישה כבר נכללה בחיוב שהופק. שינוי יחידות/שורת הזמנה ישנה את ההכנסה בדיעבד – יש לאשר את השינוי במפורש.',
      { code: BILLED_CHANGE_CODE },
    );
  }
  return billed;
}

export async function logBilledMeetingChange(
  meetingId: string,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  req?: Request,
) {
  await logAudit({
    action: 'UPDATE',
    entity: 'meeting_billing_after_issue',
    entityId: meetingId,
    oldValue: before,
    newValue: after,
    req,
  });
}
