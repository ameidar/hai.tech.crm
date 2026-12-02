/**
 * Automatic daily travel (נסיעות יומיות) for instructors.
 *
 * Rule (Ami, 2026-12-02): an instructor with `dailyTravel` set gets ONE travel payment per
 * frontal work day — not per meeting. Online days get none. The amount is never stored on
 * meetings; it is computed when reports/forecasts are built, from the meeting's CURRENT
 * instructor and date. So moving, cancelling or re-assigning a meeting needs no clean-up:
 * the travel follows the day and the instructor who actually works it.
 *
 * A manually entered travel/taxi expense (meeting_expenses) for the same instructor on the
 * same day replaces the automatic amount for that day — never both.
 */

export const AUTO_TRAVEL_DESCRIPTION = 'נסיעות יומיות (אוטומטי)';

/** Meeting expense types that count as travel for de-duplication. */
export const MANUAL_TRAVEL_EXPENSE_TYPES = new Set(['travel', 'taxi']);

export interface AutoTravelMeeting {
  id: string;
  instructorId: string | null;
  scheduledDate: Date;
  startTime?: unknown;
  /** Resolved activity type of the meeting (meeting.activityType ?? cycle.activityType). */
  activityType: string | null | undefined;
  /** Cycle marked online — overrides a missing/frontal activity type. */
  isOnline?: boolean | null;
  /** The meeting instructor's daily travel amount (instructor.dailyTravel). */
  dailyTravel: unknown;
  /** True when an approved manual travel/taxi expense is attached to this meeting. */
  hasManualTravel?: boolean;
}

const toAmount = (v: unknown): number => {
  if (v == null) return 0;
  const n = typeof v === 'number' ? v : Number((v as { toString(): string }).toString());
  return Number.isFinite(n) && n > 0 ? n : 0;
};

const dayKey = (d: Date) => new Date(d).toISOString().slice(0, 10);

const timeValue = (t: unknown): number => {
  if (t instanceof Date) return t.getTime();
  if (typeof t === 'string') return Number(t.replace(/\D/g, '').padEnd(6, '0')) || 0;
  return 0;
};

/** Only frontal activity gets travel — online and private lessons do not. */
export const isTravelEligibleActivity = (activityType: string | null | undefined, isOnline?: boolean | null) =>
  !isOnline && (activityType ?? 'frontal') === 'frontal';

/**
 * Returns meetingId → automatic travel amount. Per (instructor, calendar day) the amount is
 * attached to the earliest eligible meeting of that day; days that already carry a manual
 * travel/taxi expense for the instructor get nothing.
 */
export function computeAutoTravel(meetings: AutoTravelMeeting[]): Map<string, number> {
  const groups = new Map<string, AutoTravelMeeting[]>();
  for (const m of meetings) {
    if (!m.instructorId) continue;
    const key = `${m.instructorId}|${dayKey(m.scheduledDate)}`;
    const list = groups.get(key) ?? [];
    list.push(m);
    groups.set(key, list);
  }

  const result = new Map<string, number>();
  for (const list of groups.values()) {
    if (list.some((m) => m.hasManualTravel)) continue;
    const eligible = list
      .filter((m) => isTravelEligibleActivity(m.activityType, m.isOnline))
      .sort((a, b) => timeValue(a.startTime) - timeValue(b.startTime));
    if (eligible.length === 0) continue;
    const amount = toAmount(eligible[0].dailyTravel);
    if (amount > 0) result.set(eligible[0].id, amount);
  }
  return result;
}

/**
 * Whether a meeting already carries an approved manual travel/taxi expense. Reports count every
 * expense on a meeting toward that meeting's instructor, so any such row — whoever it was
 * entered for — replaces the automatic amount for the day (prevents paying travel twice).
 */
export function hasManualTravel(
  expenses: { type: string; status?: string | null }[] | null | undefined,
): boolean {
  return (expenses ?? []).some(
    (e) => MANUAL_TRAVEL_EXPENSE_TYPES.has(e.type) && (e.status == null || e.status === 'approved'),
  );
}
