import { prisma } from '../utils/prisma.js';
import { effectiveExpenseInstructorId } from '../utils/meetingExpenseInstructor.js';
import { AUTO_TRAVEL_DESCRIPTION, computeAutoTravel, hasManualTravel } from './auto-travel.js';
import { calculateInstructorPayment, usesDailyInstructorPayment } from './instructor-payment.js';
import {
  activeFixedAdditionsWhere,
  toFixedAdditionReportItem,
  type FixedAdditionReportItem,
} from './instructor-fixed-additions.js';

export type { FixedAdditionReportItem } from './instructor-fixed-additions.js';

// ─── Types ────────────────────────────────────────────────────────────────────

export interface MeetingExpenseDetail {
  /**
   * Instructor the expense belongs to: the expense's own instructorId, falling back to the
   * meeting's instructor (travel/taxi/materials rows are often stored with instructor_id NULL).
   */
  instructorId: string | null;
  type: string;
  amount: number;
  hours: number | null;
  rateType: string | null;
  description: string | null;
}

export interface MeetingDetail {
  id: string;
  date: Date;
  startTime: string; // "HH:MM"
  endTime: string;   // "HH:MM"
  durationHours: number;
  cycleName: string;
  courseName: string;
  locationName: string | null;
  activityType: string | null;
  activityTypeRaw: string | null; // raw enum value: frontal/online/private
  topic: string | null;
  hourlyRate: number | null; // instructor's rate for this activity type (effective rate for manual overrides)
  paymentNote: string | null;
  manualPaymentOverride: boolean; // stored instructorPayment was manually corrected — report uses it
  instructorPayment: number;
  expenses: MeetingExpenseDetail[];
  totalExpenses: number;
  total: number;
  revenue: number;   // meeting revenue (from students)
  profit: number;    // revenue - instructorPayment - totalExpenses
}

export interface CycleExpenseDetail {
  id: string;
  type: string;        // raw enum value
  typeLabel: string;   // Hebrew label
  description: string | null;
  amount: number;
  hours: number | null;
  rateType: string | null;
  paymentDate: Date | null;
  status: 'pending' | 'approved' | 'rejected' | string;
  cycleName: string;
}

export interface ActivityTypeSummary {
  activityType: string;    // translated label: פרונטלי / אונליין / פרטי
  activityTypeRaw: string; // raw: frontal / online / private
  hours: number;
  hourlyRate: number | null;
  subtotal: number; // sum of instructorPayment for meetings of this type
  manualOverrides: number; // meetings in this bucket paid by a manually corrected amount (not hours × rate)
}

export interface InstructorReportData {
  instructorId: string;
  instructorName: string;
  instructorEmail: string | null;
  employmentType: 'employee' | 'freelancer' | string | null;
  meetings: MeetingDetail[];
  byActivityType: ActivityTypeSummary[]; // breakdown by type
  cycleExpenses: CycleExpenseDetail[]; // approved cycle expenses paid this month
  pendingCycleExpenses: CycleExpenseDetail[]; // awaiting manager approval — shown but not paid yet
  totalMeetings: number;
  totalHours: number;
  totalPayment: number;
  totalExpenses: number; // meeting expenses + approved cycle expenses
  totalCycleExpenses: number; // approved cycle expenses only
  pendingCycleExpensesTotal: number; // pending cycle expenses (not included in grandTotal)
  fixedAdditions: FixedAdditionReportItem[]; // recurring fixed monthly additions active this month (e.g. ריכוז)
  fixedAdditionsTotal: number; // sum of fixedAdditions amounts (as entered — net and gross mixed, no ×1.3)
  grandTotal: number; // totalPayment + totalExpenses + fixedAdditionsTotal
  workDays: number;       // distinct activity days this month (one per day, online + frontal combined)
  frontalHours: number;   // hours billed at the frontal rate
  frontalPayment: number; // base payment for frontal-rate activity
  onlineHours: number;    // hours billed at the online rate — private lessons counted as online
  onlinePayment: number;  // base payment for online-rate activity — private lessons counted as online
  travelTotal: number;    // all travel-related expenses (travel + taxi + fixed travel)
  otherExpenses: number;  // all non-travel expenses (materials, extra instructor, etc.)
}

export interface FixedManagementSalary {
  name: string;
  role: string;
  amount: number;
}

export interface OperationsHourEntry {
  id: string;
  date: Date;
  hours: number;
  description: string | null;
  status: 'pending' | 'approved' | 'rejected' | string;
}

export interface OperationsStaffReport {
  instructorId: string;
  name: string;
  email: string | null;
  hourlyRate: number;
  entries: OperationsHourEntry[];
  approvedHours: number;
  pendingHours: number;
  approvedPayment: number;       // approvedHours × hourlyRate — counted in the grand total
  pendingPayment: number;        // pendingHours × hourlyRate — shown but not yet payable
}

export interface UnresolvedMeeting {
  id: string;
  date: Date;
  startTime: string;
  endTime: string;
  instructorName: string;
  cycleName: string;
  status: string;
}

export interface InstructorMonthlyReport {
  month: string; // "YYYY-MM"
  monthLabel: string; // "פברואר 2026"
  generatedAt: Date;
  instructors: InstructorReportData[];
  operationsStaff: OperationsStaffReport[];
  summaryTotalOperationsPayment: number;
  fixedManagementSalaries: FixedManagementSalary[];
  summaryTotalFixedSalaries: number;
  summaryTotalPayment: number;
  summaryTotalExpenses: number;
  summaryTotalFixedAdditions: number; // per-instructor fixed monthly additions (תוספות קבועות)
  summaryGrandTotal: number;
  unresolvedMeetings: UnresolvedMeeting[]; // meetings still "scheduled" after the month ended
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

const HEBREW_MONTHS = [
  'ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני',
  'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר',
];

export const getMonthLabel = (month: string): string => {
  const [year, m] = month.split('-').map(Number);
  return `${HEBREW_MONTHS[m - 1]} ${year}`;
};

/** Convert Prisma time value (Date object from epoch) to "HH:MM" string */
const formatTime = (t: unknown): string => {
  if (!t) return '';
  const d = t instanceof Date ? t : new Date(t as string);
  const h = String(d.getUTCHours()).padStart(2, '0');
  const m = String(d.getUTCMinutes()).padStart(2, '0');
  return `${h}:${m}`;
};

const dateKey = (d: Date): string => d.toISOString().split('T')[0];

/** Duration between two Prisma time fields in decimal hours */
const calcDuration = (start: unknown, end: unknown): number => {
  if (!start || !end) return 0;
  const s = start instanceof Date ? start : new Date(start as string);
  const e = end instanceof Date ? end : new Date(end as string);
  const diffMs = e.getTime() - s.getTime();
  return Math.max(0, diffMs / 3_600_000);
};

const ACTIVITY_TYPE_LABELS: Record<string, string> = {
  frontal:       'פרונטלי',
  online:        'אונליין',
  private:       'פרטי',        // DB value
  private_lesson:'פרטי',        // Prisma TS enum key
  preparation:   'הכנה',
};

// Map raw activityType → instructor rate field name
const ACTIVITY_RATE_FIELD: Record<string, keyof typeof RATE_FIELDS> = {
  frontal:       'rateFrontal',
  online:        'rateOnline',
  private:       'ratePrivate',       // DB value
  private_lesson:'ratePrivate',       // Prisma TS enum key
  preparation:   'ratePreparation',
};

// Dummy type for rate fields (used for type-safe lookup)
const RATE_FIELDS = {
  rateFrontal: 0,
  rateOnline: 0,
  ratePrivate: 0,
  ratePreparation: 0,
};

type InstructorWithRates = {
  id: string;
  name: string;
  email: string | null;
  employmentType: 'employee' | 'freelancer' | string | null;
  rateFrontal: { toString(): string } | null;
  rateOnline: { toString(): string } | null;
  ratePrivate: { toString(): string } | null;
  ratePreparation: { toString(): string } | null;
};

const getHourlyRate = (instr: InstructorWithRates, actType: string | null): number | null => {
  if (!actType) return null;
  const field = ACTIVITY_RATE_FIELD[actType];
  if (!field) return null;
  const val = (instr as unknown as Record<string, { toString(): string } | null>)[field];
  return val ? Number(val.toString()) : null;
};

const EXPENSE_TYPE_LABELS: Record<string, string> = {
  extra_instructor: 'מדריך נוסף',
  travel:           'נסיעות',
  taxi:             'מונית',
  materials:        'חומרים',
  other:            'אחר',
};

// All expense types that count as "travel" — consolidated into a single travel column.
const TRAVEL_MEETING_EXPENSE_TYPES = new Set(['travel', 'taxi']);
const TRAVEL_CYCLE_EXPENSE_TYPES = new Set(['travel_fixed']);

const CYCLE_EXPENSE_TYPE_LABELS: Record<string, string> = {
  materials:             'הכנת חומרים',
  wraparound_hours:      'שעות מעטפת',
  equipment:             'ציוד',
  travel_fixed:          'נסיעות קבועות',
  additional_instructor: 'מדריך נוסף',
  other:                 'אחר',
};

export const activityLabel = (t: string | null) =>
  t ? (ACTIVITY_TYPE_LABELS[t] ?? t) : '—';

export const expenseTypeLabel = (t: string) =>
  EXPENSE_TYPE_LABELS[t] ?? t;

export const cycleExpenseTypeLabel = (t: string) =>
  CYCLE_EXPENSE_TYPE_LABELS[t] ?? t;

const FIXED_MANAGEMENT_SALARIES: FixedManagementSalary[] = [
  { name: 'אור יוסף אשטמקר', role: 'הנהלה / מדריך קבוע', amount: 10_000 },
  { name: 'הילה', role: 'הנהלה', amount: 11_100 },
];

const FIXED_MANAGEMENT_INSTRUCTOR_MATCHERS = [
  'אור יוסף',
  'אור המדריך',
];

const isFixedManagementInstructor = (name: string) =>
  FIXED_MANAGEMENT_INSTRUCTOR_MATCHERS.some((matcher) => name.includes(matcher));

export const MANUAL_PAYMENT_NOTE = 'סכום מתוקן ידנית';
const MANUAL_OVERRIDE_TOLERANCE = 1; // ₪ — absorbs rounding differences

/**
 * A meeting's stored instructorPayment is treated as a manual correction when it differs
 * from what calculateInstructorPayment() would store today by more than ₪1.
 */
export const isManualPaymentOverride = (stored: number, expected: number): boolean =>
  Math.abs(stored - expected) > MANUAL_OVERRIDE_TOLERANCE;

// ─── Main service ─────────────────────────────────────────────────────────────

/**
 * Build a full instructor activity report for a given month.
 * @param month "YYYY-MM" — e.g. "2026-02"
 */
export async function buildInstructorMonthlyReport(
  month: string,
  options?: { toDate?: string },
): Promise<InstructorMonthlyReport> {
  const [year, m] = month.split('-').map(Number);
  const from = new Date(Date.UTC(year, m - 1, 1));
  let to: Date;
  if (options?.toDate) {
    const [ty, tm, td] = options.toDate.split('-').map(Number);
    to = new Date(Date.UTC(ty, tm - 1, td + 1)); // exclusive: day after toDate
  } else {
    to = new Date(Date.UTC(year, m, 1)); // exclusive: first of next month
  }

  // 1. Fetch completed meetings for the month
  const meetings = await prisma.meeting.findMany({
    where: {
      scheduledDate: { gte: from, lt: to },
      status: 'completed',
      deletedAt: null,
    },
    include: {
      instructor: true,
      cycle: { include: { course: true, branch: true } },
      expenses: {
        where: { status: 'approved' },
      },
    },
    orderBy: [
      { instructor: { name: 'asc' } },
      { scheduledDate: 'asc' },
      { startTime: 'asc' },
    ],
  });

  // 1b. Fetch instructor-linked cycle expenses whose payment date falls in this month.
  // These are amounts paid to the instructor (wraparound hours, materials, etc.) and are
  // attributed to the month of paymentDate — not the months of the cycle's meetings.
  const cycleExpensesRaw = await prisma.cycleExpense.findMany({
    where: {
      paymentDate: { gte: from, lt: to },
    },
    include: {
      instructor: true,
      cycle: { select: { name: true, instructorId: true, instructor: true } },
    },
    orderBy: { paymentDate: 'asc' },
  });

  // A cycle expense without an explicit instructor is attributed to the cycle's
  // primary instructor — that is who the cycle (and its costs) is paid to.
  const effectiveInstructorId = (e: typeof cycleExpensesRaw[number]) =>
    e.instructorId ?? e.cycle.instructorId;
  const effectiveInstructor = (e: typeof cycleExpensesRaw[number]) =>
    e.instructor ?? e.cycle.instructor;

  const toCycleExpenseDetail = (e: typeof cycleExpensesRaw[number]): CycleExpenseDetail => ({
    id:          e.id,
    type:        e.type,
    typeLabel:   cycleExpenseTypeLabel(e.type),
    description: e.description,
    amount:      Number(e.amount ?? 0),
    hours:       e.hours ? Number(e.hours) : null,
    rateType:    e.rateType,
    paymentDate: e.paymentDate,
    status:      e.status,
    cycleName:   e.cycle?.name ?? '',
  });

  // Group cycle expenses by instructor, keeping instructor info for entries with no meetings.
  const cycleExpensesByInstructor = new Map<string, { instructor: typeof cycleExpensesRaw[number]['instructor']; expenses: typeof cycleExpensesRaw }>();
  for (const e of cycleExpensesRaw) {
    const insId = effectiveInstructorId(e);
    if (!insId) continue;
    const entry = cycleExpensesByInstructor.get(insId) ?? { instructor: effectiveInstructor(e), expenses: [] as typeof cycleExpensesRaw };
    entry.expenses.push(e);
    cycleExpensesByInstructor.set(insId, entry);
  }

  // 1c. Fixed monthly additions (תוספות קבועות) active in this month:
  // startMonth <= M and (endMonth is null or endMonth >= M), not soft-deleted.
  const fixedAdditionsRaw = await prisma.instructorFixedAddition.findMany({
    where: activeFixedAdditionsWhere(from),
    include: { instructor: true },
    orderBy: [{ startMonth: 'asc' }, { createdAt: 'asc' }],
  });
  const fixedAdditionsByInstructor = new Map<string, { instructor: typeof fixedAdditionsRaw[number]['instructor']; items: FixedAdditionReportItem[] }>();
  for (const a of fixedAdditionsRaw) {
    const entry = fixedAdditionsByInstructor.get(a.instructorId) ?? { instructor: a.instructor, items: [] };
    entry.items.push(toFixedAdditionReportItem(a));
    fixedAdditionsByInstructor.set(a.instructorId, entry);
  }
  const takeFixedAdditions = (instructorId: string) => {
    const items = fixedAdditionsByInstructor.get(instructorId)?.items ?? [];
    fixedAdditionsByInstructor.delete(instructorId); // mark as handled
    return { fixedAdditions: items, fixedAdditionsTotal: items.reduce((s, a) => s + a.amount, 0) };
  };

  // 2. Group by instructor
  const byInstructor = new Map<string, typeof meetings>();
  for (const mtg of meetings) {
    const list = byInstructor.get(mtg.instructorId) ?? [];
    list.push(mtg);
    byInstructor.set(mtg.instructorId, list);
  }

  // 3. Build report per instructor
  const instructors: InstructorReportData[] = [];

  // Normalize: treat 'private_lesson' (Prisma TS enum) same as 'private' (DB value)
  const normalizeActKey = (k: string | null) => k === 'private_lesson' ? 'private' : (k ?? 'unknown');

  for (const [instructorId, mtgs] of byInstructor) {
    const instr = mtgs[0].instructor as InstructorWithRates;
    if (isFixedManagementInstructor(instr.name)) {
      continue;
    }
    const isEmployee = instr.employmentType === 'employee';

    // Pass 1 — aggregate hours and per-meeting unrounded share by activityType.
    // Payment column reports BASE pay (hours × hourlyRate), without the 1.3 employer-cost
    // multiplier that the stored instructorPayment carries for employees. We sum *unrounded*
    // values across all activity types and floor once at the end (matches accounting convention).
    type ActAgg = { hours: number; rate: number | null; label: string; rawType: string | null; unroundedSubtotal: number; manualOverrides: number };
    const actAgg = new Map<string, ActAgg>();
    const perMeetingUnrounded = new Map<string, number>(); // meetingId -> unrounded base share
    const perMeetingNote = new Map<string, string | null>();
    const perMeetingRate = new Map<string, number | null>();
    const perMeetingOverride = new Set<string>();
    const dailyPaymentKeys = new Set<string>();

    for (const mtg of mtgs) {
      const rawType = (mtg.activityType ?? (mtg.cycle as { activityType?: string | null }).activityType ?? null) as string | null;
      const key = normalizeActKey(rawType);
      const hourlyRate = getHourlyRate(instr, rawType);
      const durationHours = calcDuration(mtg.startTime as unknown, mtg.endTime as unknown);
      const stored = Number(mtg.instructorPayment);
      const cycle = mtg.cycle as typeof mtg.cycle & {
        instructorId: string;
        instructorPaymentMode?: string | null;
        instructorDailyRate?: { toString(): string } | number | string | null;
      };

      if (usesDailyInstructorPayment(cycle, mtg.instructorId)) {
        const dailyKey = `${mtg.cycleId}|${dateKey(mtg.scheduledDate)}`;
        const isFirstDailyMeeting = !dailyPaymentKeys.has(dailyKey);
        dailyPaymentKeys.add(dailyKey);
        const dailyRate = Number(cycle.instructorDailyRate?.toString() ?? 0) || stored || 0;
        const unroundedShare = isFirstDailyMeeting ? dailyRate : 0;
        perMeetingUnrounded.set(mtg.id, unroundedShare);
        perMeetingNote.set(mtg.id, isFirstDailyMeeting ? 'תשלום יומי' : 'כלול בתשלום יומי');
        perMeetingRate.set(mtg.id, null);

        const dailyAggKey = 'daily_global';
        const existing = actAgg.get(dailyAggKey) ?? {
          hours: 0,
          rate: null,
          label: 'יומי גלובלי',
          rawType: dailyAggKey,
          unroundedSubtotal: 0,
          manualOverrides: 0,
        };
        existing.hours += durationHours;
        existing.unroundedSubtotal += unroundedShare;
        actAgg.set(dailyAggKey, existing);
        continue;
      }

      // Per-meeting unrounded base: hours × rate when rate known; otherwise fallback (stored ÷ 1.3 for employees, stored as-is for freelancers).
      // Manual corrections win: when the stored instructorPayment differs from what the system
      // would calculate for this meeting today, someone corrected it by hand — use the stored
      // amount (as base pay) instead of hours × rate.
      const storedBase = isEmployee ? stored / 1.3 : stored;
      let unroundedShare = storedBase;
      let note: string | null = null;
      let rate: number | null = hourlyRate;
      let isOverride = false;
      if (hourlyRate != null && durationHours > 0) {
        const expectedStored = calculateInstructorPayment(cycle, instr, {
          instructorId: mtg.instructorId,
          startTime: mtg.startTime,
          endTime: mtg.endTime,
          activityType: mtg.activityType,
        });
        if (isManualPaymentOverride(stored, expectedStored)) {
          isOverride = true;
          note = MANUAL_PAYMENT_NOTE;
          rate = Math.round((storedBase / durationHours) * 100) / 100; // effective rate
        } else {
          unroundedShare = hourlyRate * durationHours;
        }
      }
      perMeetingUnrounded.set(mtg.id, unroundedShare);
      perMeetingNote.set(mtg.id, note);
      perMeetingRate.set(mtg.id, rate);
      if (isOverride) perMeetingOverride.add(mtg.id);

      const existing = actAgg.get(key) ?? { hours: 0, rate: hourlyRate, label: activityLabel(rawType), rawType, unroundedSubtotal: 0, manualOverrides: 0 };
      existing.hours += durationHours;
      existing.unroundedSubtotal += unroundedShare;
      if (isOverride) existing.manualOverrides += 1;
      actAgg.set(key, existing);
    }

    // Total base = floor(sum of all unrounded shares) — single rounding at the end.
    const totalUnrounded = Array.from(actAgg.values()).reduce((s, v) => s + v.unroundedSubtotal, 0);
    const totalPayment = Math.floor(totalUnrounded);

    // Pass 2 — distribute the (now-rounded) total back to individual meetings fairly.
    // Previously the last meeting absorbed the whole monthly rounding remainder, which made
    // a normal 45-minute row jump from ₪63 to ₪94. Use largest-remainder allocation instead:
    // every row gets floor(unrounded), then +₪1 is assigned to the rows with the largest
    // fractional parts until the instructor's monthly total is reached.
    const sortedRemainders = mtgs
      .map((mtg, index) => {
        const unrounded = perMeetingUnrounded.get(mtg.id) ?? 0;
        return { id: mtg.id, index, remainder: unrounded - Math.floor(unrounded) };
      })
      .sort((a, b) => (b.remainder - a.remainder) || (a.index - b.index));

    const baseFloorsTotal = mtgs.reduce((sum, mtg) => sum + Math.floor(perMeetingUnrounded.get(mtg.id) ?? 0), 0);
    const wholeShekelRemainder = Math.max(0, Math.min(mtgs.length, totalPayment - baseFloorsTotal));
    const remainderRecipients = new Set(sortedRemainders.slice(0, wholeShekelRemainder).map((r) => r.id));

    // Automatic cycle travel: once per frontal work day of each cycle that has travel set,
    // unless that day already has a manual travel/taxi expense.
    const autoTravel = computeAutoTravel(mtgs.map((mtg) => ({
      id:              mtg.id,
      cycleId:         mtg.cycleId,
      instructorId:    mtg.instructorId,
      scheduledDate:   mtg.scheduledDate,
      startTime:       mtg.startTime,
      activityType:    (mtg.activityType ?? (mtg.cycle as { activityType?: string | null }).activityType ?? null) as string | null,
      isOnline:        (mtg.cycle as { isOnline?: boolean | null }).isOnline,
      cycleInstructorId: (mtg.cycle as { instructorId?: string | null }).instructorId,
      travelPerDay:    (mtg.cycle as { instructorTravelPerDay?: unknown }).instructorTravelPerDay,
      hasManualTravel: hasManualTravel(mtg.expenses),
    })));

    const meetingDetails: MeetingDetail[] = [];
    for (let i = 0; i < mtgs.length; i++) {
      const mtg = mtgs[i];
      // Meeting expenses are listed under the meeting they belong to. NOTE: attribution here is
      // by meeting (the meeting's instructor row), so expenses stored with instructor_id NULL are
      // always counted — never filter meeting expenses by `expense.instructorId` alone.
      const expenses: MeetingExpenseDetail[] = mtg.expenses.map((e: { type: string; amount: unknown; hours: unknown; rateType: string | null; description: string | null; instructorId?: string | null }) => ({
        instructorId: effectiveExpenseInstructorId(e, mtg),
        type:        expenseTypeLabel(e.type),
        amount:      Number(e.amount),
        hours:       e.hours ? Number(e.hours) : null,
        rateType:    e.rateType,
        description: e.description,
      }));
      const autoTravelAmount = autoTravel.get(mtg.id);
      if (autoTravelAmount) {
        expenses.push({
          instructorId: mtg.instructorId,
          type:        expenseTypeLabel('travel'),
          amount:      autoTravelAmount,
          hours:       null,
          rateType:    null,
          description: AUTO_TRAVEL_DESCRIPTION,
        });
      }
      const totalExpenses = expenses.reduce((s, e) => s + e.amount, 0);

      const rawType = (mtg.activityType ?? (mtg.cycle as { activityType?: string | null }).activityType ?? null) as string | null;
      const unrounded = perMeetingUnrounded.get(mtg.id) ?? 0;
      const basePayment = Math.floor(unrounded) + (remainderRecipients.has(mtg.id) ? 1 : 0);

      const revenue = Number(mtg.revenue ?? 0);
      meetingDetails.push({
        id:                mtg.id,
        date:              mtg.scheduledDate,
        startTime:         formatTime(mtg.startTime as unknown),
        endTime:           formatTime(mtg.endTime as unknown),
        durationHours:     calcDuration(mtg.startTime as unknown, mtg.endTime as unknown),
        cycleName:         (mtg.cycle as { name: string; course: { name: string } }).name,
        courseName:        (mtg.cycle as { name: string; course: { name: string } }).course.name,
        locationName:      (mtg.cycle as { location?: string | null; branch?: { city?: string | null } | null }).location?.trim() || (mtg.cycle as { branch?: { city?: string | null } | null }).branch?.city || null,
        activityType:      activityLabel(rawType),
        activityTypeRaw:   rawType,
        topic:             mtg.topic ?? null,
        hourlyRate:        perMeetingRate.has(mtg.id) ? (perMeetingRate.get(mtg.id) ?? null) : getHourlyRate(instr, rawType),
        paymentNote:       perMeetingNote.get(mtg.id) ?? null,
        manualPaymentOverride: perMeetingOverride.has(mtg.id),
        instructorPayment: basePayment,
        expenses,
        totalExpenses,
        total:             basePayment + totalExpenses,
        revenue,
        profit:            revenue - basePayment - totalExpenses,
      });
    }

    const totalExpenses = meetingDetails.reduce((s, r) => s + r.totalExpenses, 0);

    const byActivityType: ActivityTypeSummary[] = Array.from(actAgg.entries())
      .map(([raw, val]) => ({
        activityType:    ACTIVITY_TYPE_LABELS[raw] ?? val.label,
        activityTypeRaw: raw,
        hours:           parseFloat(val.hours.toFixed(2)),
        hourlyRate:      val.rate,
        subtotal:        Math.floor(val.unroundedSubtotal),
        manualOverrides: val.manualOverrides,
      }))
      .sort((a, b) => b.subtotal - a.subtotal);

    // Attach instructor-linked cycle expenses paid this month (approved counted, pending flagged).
    const cycleEntry = cycleExpensesByInstructor.get(instructorId);
    cycleExpensesByInstructor.delete(instructorId); // mark as handled
    const cycleExpenseDetails = (cycleEntry?.expenses ?? []).map(toCycleExpenseDetail);
    const approvedCycle = cycleExpenseDetails.filter(e => e.status === 'approved');
    const pendingCycle  = cycleExpenseDetails.filter(e => e.status === 'pending');
    const totalCycleExpenses = approvedCycle.reduce((s, e) => s + e.amount, 0);
    const pendingCycleExpensesTotal = pendingCycle.reduce((s, e) => s + e.amount, 0);
    const combinedExpenses = totalExpenses + totalCycleExpenses;
    const { fixedAdditions, fixedAdditionsTotal } = takeFixedAdditions(instructorId);

    // Distinct activity days (one per calendar day with at least one completed meeting).
    const workDays = new Set(mtgs.map(mtg => dateKey(mtg.scheduledDate))).size;

    // Frontal / online breakdown — straight from the per-activity aggregation.
    // Private lessons are billed like online, so they are folded into the online bucket.
    const frontalAgg = byActivityType.find(a => a.activityTypeRaw === 'frontal');
    const onlineAgg  = byActivityType.find(a => a.activityTypeRaw === 'online');
    const privateAgg = byActivityType.find(a => a.activityTypeRaw === 'private');
    const onlineHours   = (onlineAgg?.hours ?? 0) + (privateAgg?.hours ?? 0);
    const onlinePayment = (onlineAgg?.subtotal ?? 0) + (privateAgg?.subtotal ?? 0);

    // All travel-related money in one bucket: meeting travel + taxi, plus fixed-travel cycle expenses.
    const meetingTravel = mtgs.reduce(
      (s, mtg) => s + mtg.expenses
        .filter((e: { type: string }) => TRAVEL_MEETING_EXPENSE_TYPES.has(e.type))
        .reduce((es: number, e: { amount: unknown }) => es + Number(e.amount), 0),
      0,
    ) + Array.from(autoTravel.values()).reduce((s, a) => s + a, 0);
    const cycleTravel = approvedCycle
      .filter(e => TRAVEL_CYCLE_EXPENSE_TYPES.has(e.type))
      .reduce((s, e) => s + e.amount, 0);
    const travelTotal = meetingTravel + cycleTravel;

    instructors.push({
      instructorId,
      instructorName:  instr.name,
      instructorEmail: instr.email ?? null,
      employmentType:  instr.employmentType ?? null,
      meetings:        meetingDetails,
      byActivityType,
      cycleExpenses:        approvedCycle,
      pendingCycleExpenses: pendingCycle,
      totalMeetings:   meetingDetails.length,
      totalHours:      parseFloat(meetingDetails.reduce((s, r) => s + r.durationHours, 0).toFixed(2)),
      totalPayment,
      totalExpenses:   combinedExpenses,
      totalCycleExpenses,
      pendingCycleExpensesTotal,
      fixedAdditions,
      fixedAdditionsTotal,
      grandTotal:      totalPayment + combinedExpenses + fixedAdditionsTotal,
      workDays,
      frontalHours:    frontalAgg?.hours ?? 0,
      frontalPayment:  frontalAgg?.subtotal ?? 0,
      onlineHours,
      onlinePayment,
      travelTotal,
      otherExpenses:   combinedExpenses - travelTotal,
    });
  }

  // 3b. Instructors with cycle expenses and/or fixed monthly additions this month but no
  // completed meetings — add minimal entries so their payable amount still appears in the report.
  const remainingIds = new Set<string>([...cycleExpensesByInstructor.keys(), ...fixedAdditionsByInstructor.keys()]);
  for (const instructorId of remainingIds) {
    const entry = cycleExpensesByInstructor.get(instructorId);
    const instr = entry?.instructor ?? fixedAdditionsByInstructor.get(instructorId)?.instructor;
    if (!instr) continue;
    if (isFixedManagementInstructor(instr.name)) continue;

    const cycleExpenseDetails = (entry?.expenses ?? []).map(toCycleExpenseDetail);
    const approvedCycle = cycleExpenseDetails.filter(e => e.status === 'approved');
    const pendingCycle  = cycleExpenseDetails.filter(e => e.status === 'pending');
    const totalCycleExpenses = approvedCycle.reduce((s, e) => s + e.amount, 0);
    const pendingCycleExpensesTotal = pendingCycle.reduce((s, e) => s + e.amount, 0);
    const travelTotal = approvedCycle
      .filter(e => TRAVEL_CYCLE_EXPENSE_TYPES.has(e.type))
      .reduce((s, e) => s + e.amount, 0);
    const { fixedAdditions, fixedAdditionsTotal } = takeFixedAdditions(instructorId);

    instructors.push({
      instructorId,
      instructorName:  instr.name,
      instructorEmail: instr.email ?? null,
      employmentType:  instr.employmentType ?? null,
      meetings:        [],
      byActivityType:  [],
      cycleExpenses:        approvedCycle,
      pendingCycleExpenses: pendingCycle,
      totalMeetings:   0,
      totalHours:      0,
      totalPayment:    0,
      totalExpenses:   totalCycleExpenses,
      totalCycleExpenses,
      pendingCycleExpensesTotal,
      fixedAdditions,
      fixedAdditionsTotal,
      grandTotal:      totalCycleExpenses + fixedAdditionsTotal,
      workDays:        0,
      frontalHours:    0,
      frontalPayment:  0,
      onlineHours:     0,
      onlinePayment:   0,
      travelTotal,
      otherExpenses:   totalCycleExpenses - travelTotal,
    });
  }

  // 3c. Operations staff — self-reported hours paid at a single hourly rate.
  // Only approved hours count toward the payable total; pending hours are shown separately.
  const opsStaff = await prisma.instructor.findMany({
    where: { kind: 'operations' },
    include: {
      workHourEntries: {
        where: { workDate: { gte: from, lt: to } },
        orderBy: { workDate: 'asc' },
      },
    },
    orderBy: { name: 'asc' },
  });

  const operationsStaff: OperationsStaffReport[] = opsStaff
    .filter((s) => s.workHourEntries.length > 0)
    .map((s) => {
      const rate = Number(s.hourlyRate ?? 0);
      const entries: OperationsHourEntry[] = s.workHourEntries.map((e) => ({
        id: e.id,
        date: e.workDate,
        hours: Number(e.hours),
        description: e.description,
        status: e.status,
      }));
      const approvedHours = entries.filter((e) => e.status === 'approved').reduce((sum, e) => sum + e.hours, 0);
      const pendingHours = entries.filter((e) => e.status === 'pending').reduce((sum, e) => sum + e.hours, 0);
      return {
        instructorId: s.id,
        name: s.name,
        email: s.email ?? null,
        hourlyRate: rate,
        entries,
        approvedHours: parseFloat(approvedHours.toFixed(2)),
        pendingHours: parseFloat(pendingHours.toFixed(2)),
        approvedPayment: Math.round(approvedHours * rate),
        pendingPayment: Math.round(pendingHours * rate),
      };
    });

  const summaryTotalOperationsPayment = operationsStaff.reduce((s, o) => s + o.approvedPayment, 0);

  // Drop people with nothing to pay or reimburse (e.g. partner-school teachers like Kugel's, who are set up as
  // ₪0 instructors only so their classes appear in the system) — they are noise in the payroll report.
  for (let i = instructors.length - 1; i >= 0; i--) {
    const r = instructors[i];
    if (r.grandTotal === 0 && r.pendingCycleExpensesTotal === 0) instructors.splice(i, 1);
  }

  // 4. Grand totals
  const fixedManagementSalaries = FIXED_MANAGEMENT_SALARIES;
  const summaryTotalFixedSalaries = fixedManagementSalaries.reduce((s, i) => s + i.amount, 0);
  const summaryTotalPayment  = instructors.reduce((s, i) => s + i.totalPayment, 0);
  const summaryTotalExpenses = instructors.reduce((s, i) => s + i.totalExpenses, 0);
  const summaryTotalFixedAdditions = instructors.reduce((s, i) => s + i.fixedAdditionsTotal, 0);

  // 5. Unresolved meetings — scheduled but date has passed (still in the report month)
  const unresolvedRaw = await prisma.meeting.findMany({
    where: {
      scheduledDate: { gte: from, lt: to },
      status: 'scheduled',
      deletedAt: null,
    },
    include: {
      instructor: true,
      cycle: { include: { course: true } },
    },
    orderBy: [{ scheduledDate: 'asc' }, { startTime: 'asc' }],
  });

  const unresolvedMeetings: UnresolvedMeeting[] = unresolvedRaw.map(m => ({
    id:             m.id,
    date:           m.scheduledDate,
    startTime:      formatTime(m.startTime as unknown),
    endTime:        formatTime(m.endTime as unknown),
    instructorName: (m.instructor as { name: string }).name,
    cycleName:      (m.cycle as { name: string; course: { name: string } }).name,
    status:         m.status,
  }));

  return {
    month,
    monthLabel: getMonthLabel(month),
    generatedAt: new Date(),
    instructors,
    operationsStaff,
    summaryTotalOperationsPayment,
    fixedManagementSalaries,
    summaryTotalFixedSalaries,
    summaryTotalPayment,
    summaryTotalExpenses,
    summaryTotalFixedAdditions,
    summaryGrandTotal: summaryTotalPayment + summaryTotalExpenses + summaryTotalFixedAdditions + summaryTotalFixedSalaries + summaryTotalOperationsPayment,
    unresolvedMeetings,
  };
}

/** Returns the "previous month" in "YYYY-MM" format (in Israel time) */
export function getPreviousMonth(): string {
  const now = new Date(
    new Date().toLocaleString('en-US', { timeZone: 'Asia/Jerusalem' }),
  );
  const d = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}
