/**
 * Revenue helpers — central place to compute meeting revenue from a cycle's
 * registrations, applying the right VAT treatment.
 *
 * B2C cycles (`private` / `trial_private` / `group`) are billed gross (the price the
 * parent pays includes 18% VAT). Our actual revenue is the net amount, so
 * we strip VAT before dividing by totalMeetings. Institutional cycles are
 * already net.
 */

import { isPaidPaymentStatus } from './payment-status.js';

export const VAT_RATE = 0.18;

/**
 * Round a money amount to 2 decimal places (agorot). Money must never be
 * rounded to whole shekels — customers can be charged non-round amounts.
 */
export function roundMoney(amount: number): number {
  return Math.round((Number(amount) + Number.EPSILON) * 100) / 100;
}

const PRIVATE_TYPES = new Set(['private', 'trial_private', 'group']);
const REVENUE_REGISTRATION_STATUSES = new Set(['registered', 'active', 'completed']);

export function isVatInclusive(cycleType: string | null | undefined): boolean {
  return PRIVATE_TYPES.has(String(cycleType));
}

/**
 * Convert a customer-facing (gross) amount to the net amount we recognize as
 * revenue. For private cycles we divide out the 18% VAT; otherwise the input
 * is already net.
 */
export function netAmount(
  grossAmount: number,
  cycleType: string | null | undefined
): number {
  if (!grossAmount || grossAmount <= 0) return 0;
  return isVatInclusive(cycleType) ? grossAmount / (1 + VAT_RATE) : grossAmount;
}

// Accept Prisma's Decimal alongside number/string — anything we can pass to Number().
type RegistrationLike = {
  amount?: number | string | { toString(): string } | null;
  status?: string | null;
  paymentStatus?: string | null;
  deletedAt?: Date | string | null;
};

type Num = number | string | { toString(): string } | null | undefined;

type CycleRevenueLike = {
  type?: string | null;
  meetingRevenue?: number | string | { toString(): string } | null;
  billingUnitPrice?: Num;
  billingUnitsPerMeeting?: Num;
  pricePerStudent?: number | string | { toString(): string } | null;
  studentCount?: number | null;
  totalMeetings?: number | null;
  registrations?: RegistrationLike[] | null;
};

type MeetingRevenueLike = {
  nature?: string | null;
  billingUnits?: Num;
  // Unit price of the meeting's own order line (set when the meeting overrides the cycle's line).
  billingUnitPrice?: Num;
};

// ─── Billing units ───────────────────────────────────────────────────────────
// Institutional clients are billed per unit (academic hour, full hour, 75 min, a 3-hour fair…),
// not per meeting and not per minute. A cycle opts in by setting billingUnitPrice; each meeting
// then bills `billingUnits` (or the cycle's billingUnitsPerMeeting) × billingUnitPrice.
// The meeting's duration stays separate — it only drives instructor pay.

const positive = (v: Num): number | null => {
  if (v == null || v === '') return null;
  const n = Number(typeof v === 'object' ? v.toString() : v);
  return Number.isFinite(n) && n > 0 ? n : null;
};
const nonNegative = (v: Num): number | null => {
  if (v == null || v === '') return null;
  const n = Number(typeof v === 'object' ? v.toString() : v);
  return Number.isFinite(n) && n >= 0 ? n : null;
};

/** Whether the cycle bills by units (institutional_fixed with a unit price). */
export function usesBillingUnits(cycle: CycleRevenueLike | null | undefined): boolean {
  return !!cycle && String(cycle.type || '') === 'institutional_fixed' && positive(cycle.billingUnitPrice) != null;
}

/** Units a meeting bills: its own override, else the cycle default, else 1. */
export function meetingBillingUnits(
  cycle: CycleRevenueLike,
  meeting: MeetingRevenueLike | null | undefined,
): number {
  return nonNegative(meeting?.billingUnits) ?? positive(cycle.billingUnitsPerMeeting) ?? 1;
}

/** Default per-meeting revenue of a units cycle (billingUnitsPerMeeting × billingUnitPrice). */
export function billingUnitsMeetingRevenue(cycle: CycleRevenueLike): number {
  return roundMoney((positive(cycle.billingUnitsPerMeeting) ?? 1) * (positive(cycle.billingUnitPrice) ?? 0));
}

/** Unit price for a meeting: its own order-line price, else the cycle's; null = not unit-billed. */
export function meetingUnitPrice(
  cycle: CycleRevenueLike,
  meeting: MeetingRevenueLike | null | undefined,
): number | null {
  if (String(cycle.type || '') !== 'institutional_fixed') return null;
  return nonNegative(meeting?.billingUnitPrice) ?? positive(cycle.billingUnitPrice);
}

/**
 * Revenue of one institutional_fixed meeting: units × unit price for unit-billed meetings
 * (cycle unit price, or the meeting's own order-line price), otherwise cycle.meetingRevenue.
 */
export function fixedMeetingRevenue(
  cycle: CycleRevenueLike,
  meeting: MeetingRevenueLike | null | undefined,
): number {
  const price = meetingUnitPrice(cycle, meeting);
  if (price != null) {
    return roundMoney(meetingBillingUnits(cycle, meeting) * price);
  }
  return Number(cycle.meetingRevenue || 0);
}

export function isRevenueRegistration(registration: RegistrationLike): boolean {
  if (registration.deletedAt) return false;
  return REVENUE_REGISTRATION_STATUSES.has(String(registration.status || 'registered'));
}

export function revenueRegistrations<T extends RegistrationLike>(registrations: T[]): T[] {
  return registrations.filter(isRevenueRegistration);
}

export function revenueRegistrationCount(registrations: RegistrationLike[]): number {
  return revenueRegistrations(registrations).length;
}


/**
 * Group cycles recognize revenue only from registrations that were actually paid:
 * a registration form stores the full course price as `amount` before the parent pays,
 * which inflated meeting revenue. When paymentStatus wasn't loaded (undefined) the
 * registration is kept, so callers that don't select it keep their old behavior.
 * A `refunded` registration is excluded for every cycle type (the money was returned).
 */
export function isPaidForGroupRevenue(
  registration: RegistrationLike,
  cycleType: string | null | undefined
): boolean {
  // `refunded` (זוכה — credit note issued) is never revenue, for any cycle type.
  if (registration.paymentStatus === 'refunded') return false;
  if (String(cycleType) !== 'group') return true;
  if (registration.paymentStatus === undefined) return true;
  return isPaidPaymentStatus(registration.paymentStatus as string | null);
}

/**
 * Sum revenue-bearing registration amounts and return the net per-meeting revenue.
 * Completed registrations still count because cycle completion marks paid/active
 * children as completed before the last replacement lesson may be recalculated.
 * `totalMeetings` of 0 (or missing) yields 0.
 */
export function meetingRevenueFromRegistrations(
  registrations: RegistrationLike[],
  totalMeetings: number,
  cycleType: string | null | undefined
): number {
  if (!totalMeetings || totalMeetings <= 0) return 0;
  const gross = revenueRegistrations(registrations)
    .filter((r) => isPaidForGroupRevenue(r, cycleType))
    .reduce(
    (sum, r) => sum + (r.amount ? Number(r.amount) : 0),
    0
  );
  const net = netAmount(gross, cycleType);
  return roundMoney(net / totalMeetings);
}

export function meetingRevenueForCycle(cycle: CycleRevenueLike): number {
  const type = String(cycle.type || '');
  const hasRegistrationList = Array.isArray(cycle.registrations);
  const registrations = revenueRegistrations(cycle.registrations ?? []);

  if (type === 'institutional_fixed') {
    return usesBillingUnits(cycle) ? billingUnitsMeetingRevenue(cycle) : Number(cycle.meetingRevenue || 0);
  }

  if (type === 'institutional_per_child') {
    const pricePerStudent = Number(cycle.pricePerStudent || 0);
    const studentCount = hasRegistrationList
      ? registrations.length
      : Number(cycle.studentCount || 0);
    return roundMoney(pricePerStudent * studentCount);
  }

  if (PRIVATE_TYPES.has(type)) {
    if (cycle.meetingRevenue && Number(cycle.meetingRevenue) > 0) {
      return Number(cycle.meetingRevenue);
    }

    return meetingRevenueFromRegistrations(
      registrations,
      Number(cycle.totalMeetings) || 0,
      type,
    );
  }

  return 0;
}

export function meetingRevenueForMeeting(
  cycle: CycleRevenueLike,
  meeting: MeetingRevenueLike | null | undefined,
): number {
  if (meeting?.nature === 'no_revenue') return 0;
  if (String(cycle.type || '') === 'institutional_fixed') return fixedMeetingRevenue(cycle, meeting);
  return meetingRevenueForCycle(cycle);
}

/**
 * Whether a registration update changes the cycle's meeting revenue: a status change
 * (cancellation alters the student count) or a new amount / payment status (a parent
 * who pays after registering). Previously only cancellations triggered a recalc, so
 * late payments left group meetings priced by the old number of payers.
 */
export function registrationAffectsRevenue(
  old: { status?: string | null; amount?: unknown; paymentStatus?: string | null } | null,
  data: { status?: string | null; amount?: unknown; paymentStatus?: string | null }
): boolean {
  if (data.status === 'cancelled' || data.status === 'pending_cancellation') return true;
  if (!old) return false;
  if (data.status !== undefined && data.status !== old.status) return true;
  if (data.amount !== undefined && Number(data.amount ?? 0) !== Number(old.amount ?? 0)) return true;
  if (data.paymentStatus !== undefined && data.paymentStatus !== old.paymentStatus) return true;
  return false;
}
