/**
 * Automatic travel (נסיעות) per cycle.
 *
 * Rule (Ami, 2026-12-02): travel depends on where the instructor works, so the amount is set on
 * the CYCLE (`instructorTravelPerDay`) — e.g. a Beer Sheva cycle pays more than one next to the
 * instructor's home, which pays nothing. The cycle's instructor gets travel ONCE per frontal work
 * day — not per meeting, and not per cycle (Inna/Ami, 2026-12-07): on a day with several cycles
 * the instructor gets the highest of those cycles' amounts. Online meetings get none.
 *
 * The amount is never stored on meetings; it is computed when reports/forecasts are built from
 * the meeting's current date and instructor. Moving or cancelling a meeting needs no clean-up.
 * A substitute (meeting instructor ≠ cycle instructor) gets no automatic travel — their travel to
 * that location differs, so it is entered manually on the meeting when due.
 *
 * A manually entered travel/taxi expense on any of the instructor's meetings that day replaces
 * the automatic amount for that day — never both.
 */

export const AUTO_TRAVEL_DESCRIPTION = 'נסיעות (אוטומטי לפי המחזור)';

/** Meeting expense types that count as travel for de-duplication. */
export const MANUAL_TRAVEL_EXPENSE_TYPES = new Set(['travel', 'taxi']);

export interface AutoTravelMeeting {
  id: string;
  cycleId: string;
  instructorId: string | null;
  scheduledDate: Date;
  startTime?: unknown;
  /** Resolved activity type of the meeting (meeting.activityType ?? cycle.activityType). */
  activityType: string | null | undefined;
  /** Cycle marked online — overrides a missing/frontal activity type. */
  isOnline?: boolean | null;
  /** The cycle's (primary) instructor. */
  cycleInstructorId: string | null | undefined;
  /** cycle.instructorTravelPerDay */
  travelPerDay: unknown;
  /** True when an approved manual travel/taxi expense is attached to this meeting. */
  hasManualTravel?: boolean;
}

export const toTravelAmount = (v: unknown): number => {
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

/** Whether the cycle's automatic travel applies to this meeting (its own instructor, frontal). */
export const autoTravelApplies = (m: Pick<AutoTravelMeeting, 'instructorId' | 'cycleInstructorId' | 'activityType' | 'isOnline' | 'travelPerDay'>) =>
  toTravelAmount(m.travelPerDay) > 0 &&
  !!m.instructorId &&
  m.instructorId === m.cycleInstructorId &&
  isTravelEligibleActivity(m.activityType, m.isOnline);

/**
 * Returns meetingId → automatic travel amount. Per (instructor, calendar day) the highest cycle
 * travel amount among the day's eligible meetings is attached to the earliest eligible meeting;
 * days with a manual travel/taxi row for that instructor get nothing.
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
      .filter(autoTravelApplies)
      .sort((a, b) => timeValue(a.startTime) - timeValue(b.startTime));
    if (eligible.length === 0) continue;
    const amount = Math.max(...eligible.map((m) => toTravelAmount(m.travelPerDay)));
    result.set(eligible[0].id, amount);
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
