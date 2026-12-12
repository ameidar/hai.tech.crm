import type { Prisma } from '@prisma/client';

export const REMINDER_MEETING_STATUS = 'scheduled' as const;
export const REMINDER_CYCLE_STATUS = 'active' as const;

// Registrations whose parents get lesson reminders. Trial registrations are
// included so trial kids get reminders, while staying out of revenue
// (revenue counts only registered/active/completed — see utils/revenue.ts).
export const REMINDER_REGISTRATION_STATUSES = ['active', 'trial'] as const;

export function reminderEligibleRegistrationWhere(): Prisma.RegistrationWhereInput {
  return { status: { in: [...REMINDER_REGISTRATION_STATUSES] }, deletedAt: null };
}

export function reminderEligibleCycleWhereForDate(
  _meetingDate: Date,
  extra?: Prisma.CycleWhereInput,
): Prisma.CycleWhereInput {
  // The meeting's own scheduledDate is the source of truth. Cycle start/end dates are not
  // reliable bounds: they can be computed for a weekly cadence while meetings are bi-weekly,
  // or go stale when meetings are moved. Bounding by them silently dropped real reminders
  // (30.11.2026: 60 active cycles' scheduled meetings got no instructor reminders).
  const base: Prisma.CycleWhereInput = {
    status: REMINDER_CYCLE_STATUS,
    deletedAt: null,
    remainingMeetings: { gt: 0 },
  };

  return extra ? { AND: [base, extra] } : base;
}

export function reminderEligibleMeetingWhereForDate(
  meetingDate: Date,
  extra?: Prisma.MeetingWhereInput,
): Prisma.MeetingWhereInput {
  const base: Prisma.MeetingWhereInput = {
    scheduledDate: meetingDate,
    status: REMINDER_MEETING_STATUS,
    deletedAt: null,
    cycle: reminderEligibleCycleWhereForDate(meetingDate),
  };

  return extra ? { AND: [base, extra] } : base;
}

// Institutional cycles billed per meeting (schools etc.) usually have no paying parent — the kids
// come through the institution — so parent reminders default to OFF for them. Staff can still turn
// them on explicitly per cycle. Cycles billed per child (institutional_per_child, private, group)
// have a parent customer and default to ON.
export function defaultSendParentReminders(type?: string | null): boolean {
  return type !== 'institutional_fixed';
}

/** sendParentReminders for a new cycle: an explicit choice wins, otherwise the type default. */
export function resolveSendParentReminders(type: string | null | undefined, requested?: boolean | null): boolean {
  return requested ?? defaultSendParentReminders(type);
}
