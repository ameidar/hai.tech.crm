import { AttendanceStatus, MeetingStatus } from '@prisma/client';
import { prisma } from '../utils/prisma.js';
import { sendWhatsApp, MessageResult } from './messaging.js';

const TZ = 'Asia/Jerusalem';
const APP_URL = process.env.FRONTEND_URL || 'https://crm.orma-ai.com';

type AbsenceAlertRecipient = {
  name: string;
  phone: string;
};

const DEFAULT_RECIPIENTS: AbsenceAlertRecipient[] = [
  { name: 'קים', phone: '0543354550' },
];

function parseRecipients(raw: string | undefined): AbsenceAlertRecipient[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => entry.split('|').map((part) => part.trim()))
    .filter(([name, phone]) => Boolean(name && phone))
    .map(([name, phone]) => ({ name, phone }));
}

function getRecipients(): AbsenceAlertRecipient[] {
  const configured = parseRecipients(process.env.INSTITUTIONAL_ABSENCE_ALERT_RECIPIENTS);
  return configured.length ? configured : DEFAULT_RECIPIENTS;
}

function formatDate(date: Date): string {
  return date.toLocaleDateString('he-IL', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: TZ,
  });
}

function formatTime(time: Date | string | null): string {
  if (!time) return '';
  const d = typeof time === 'string' ? new Date(time) : time;
  return `${d.getUTCHours().toString().padStart(2, '0')}:${d.getUTCMinutes().toString().padStart(2, '0')}`;
}

function compactLine(label: string, value?: string | null): string | null {
  const trimmed = (value || '').trim();
  return trimmed ? `${label}: ${trimmed}` : null;
}

type MeetingForAbsenceAlert = NonNullable<Awaited<ReturnType<typeof loadMeetingForAbsenceAlert>>>;
type AbsentAttendance = MeetingForAbsenceAlert['attendance'][number];
type MeetingForMissingAttendanceAlert = NonNullable<Awaited<ReturnType<typeof loadMeetingForMissingAttendanceAlert>>>;

// Absences are grouped per meeting: one WhatsApp listing every child marked absent,
// sent once the lesson has ended (plus a short grace period), so an instructor marking
// a whole class produces a single message instead of one per child. Marks made after
// the lesson still wait a short quiet period so they are grouped together too.
const LESSON_END_GRACE_MS = Number(process.env.INSTITUTIONAL_ABSENCE_ALERT_GRACE_MS || 5 * 60 * 1000);
const QUIET_PERIOD_MS = Number(process.env.INSTITUTIONAL_ABSENCE_ALERT_QUIET_MS || 2 * 60 * 1000);
const pendingMeetingTimers = new Map<string, NodeJS.Timeout>();

/** Lesson end as an absolute instant: scheduledDate (calendar day) + endTime (Israel wall clock). */
export function lessonEndInstant(scheduledDate: Date, endTime: Date | string | null): Date {
  const day = scheduledDate.toISOString().slice(0, 10);
  const t = endTime ? (typeof endTime === 'string' ? new Date(endTime) : endTime) : null;
  const hh = t ? t.getUTCHours() : 23;
  const mm = t ? t.getUTCMinutes() : 59;
  const asUtc = new Date(`${day}T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00Z`);
  // Israel offset at that moment (handles DST): wall-clock minus UTC.
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).formatToParts(asUtc);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const wall = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'));
  return new Date(asUtc.getTime() - (wall - asUtc.getTime()));
}

function alertDueAt(meeting: { scheduledDate: Date; endTime: Date | string | null }): number {
  return lessonEndInstant(meeting.scheduledDate, meeting.endTime).getTime() + LESSON_END_GRACE_MS;
}

const customerSelect = { select: { name: true, phone: true, email: true } } as const;

async function loadMeetingForAbsenceAlert(meetingId: string) {
  return prisma.meeting.findUnique({
    where: { id: meetingId },
    include: {
      instructor: { select: { name: true } },
      cycle: {
        include: {
          course: { select: { name: true } },
          branch: { select: { name: true } },
          institutionalOrder: { select: { orderName: true, orderNumber: true } },
        },
      },
      attendance: {
        where: { status: AttendanceStatus.absent, institutionalAbsenceAlertSentAt: null },
        include: {
          registration: { include: { student: { include: { customer: customerSelect } } } },
          student: { include: { customer: customerSelect } },
        },
      },
    },
  });
}

function absentLine(attendance: AbsentAttendance): string {
  const student = attendance.registration?.student || attendance.student;
  const customer = student?.customer;
  const parts = [student?.name || attendance.guestName || 'לא ידוע'];
  if (customer?.name) parts.push(`הורה: ${customer.name}`);
  if (customer?.phone) parts.push(customer.phone);
  const line = `• ${parts.join(' | ')}`;
  return attendance.notes ? `${line}\n   הערה: ${attendance.notes}` : line;
}

function buildMeetingAbsenceMessage(meeting: MeetingForAbsenceAlert, absent: AbsentAttendance[], isUpdate: boolean): string {
  const cycle = meeting.cycle;
  const meetingUrl = `${APP_URL}/meetings/${meeting.id}`;
  const sorted = [...absent].sort((x, y) => absentLine(x).localeCompare(absentLine(y), 'he'));
  const listed = sorted.slice(0, 30).map(absentLine);
  const more = sorted.length > listed.length ? [`ועוד ${sorted.length - listed.length} ילדים שלא מוצגים בהודעה.`] : [];

  const lines = [
    isUpdate
      ? `⚠️ עדכון: עוד ${absent.length} ילדים סומנו כלא נוכחים בשיעור מוסדי`
      : `⚠️ ${absent.length === 1 ? 'ילד אחד סומן' : `${absent.length} ילדים סומנו`} כלא נוכחים בשיעור מוסדי`,
    '',
    compactLine('מחזור', cycle.name),
    compactLine('קורס', cycle.course?.name),
    compactLine('סניף', cycle.branch?.name),
    compactLine('הזמנה מוסדית', cycle.institutionalOrder?.orderName || cycle.institutionalOrder?.orderNumber),
    compactLine('מדריך', meeting.instructor?.name),
    compactLine('תאריך', formatDate(meeting.scheduledDate)),
    compactLine('שעה', formatTime(meeting.startTime)),
    '',
    'לא נוכחים:',
    ...listed,
    ...more,
    '',
    `לבדיקה ב-CRM: ${meetingUrl}`,
  ];

  return lines.filter((line) => line !== null).join('\n');
}

async function loadMeetingForMissingAttendanceAlert(meetingId: string) {
  return prisma.meeting.findUnique({
    where: { id: meetingId },
    include: {
      instructor: { select: { name: true } },
      attendance: { select: { registrationId: true } },
      cycle: {
        include: {
          course: { select: { name: true } },
          branch: { select: { name: true } },
          institutionalOrder: { select: { orderName: true, orderNumber: true } },
          registrations: {
            where: { status: { in: ['registered', 'active', 'completed'] } },
            include: {
              student: {
                include: {
                  customer: { select: { name: true, phone: true, email: true } },
                },
              },
            },
            orderBy: { student: { name: 'asc' } },
          },
        },
      },
    },
  });
}

function getMissingAttendanceRegistrations(meeting: MeetingForMissingAttendanceAlert) {
  const markedRegistrationIds = new Set(
    meeting.attendance
      .map((attendance) => attendance.registrationId)
      .filter((registrationId): registrationId is string => Boolean(registrationId)),
  );

  return meeting.cycle.registrations.filter((registration) => !markedRegistrationIds.has(registration.id));
}

function buildMissingAttendanceMessage(meeting: MeetingForMissingAttendanceAlert): string {
  const cycle = meeting.cycle;
  const missing = getMissingAttendanceRegistrations(meeting);
  const meetingUrl = `${APP_URL}/meetings/${meeting.id}`;
  const listed = missing.slice(0, 20).map((registration) => {
    const customer = registration.student.customer;
    const parent = customer?.name ? ` | הורה: ${customer.name}` : '';
    const phone = customer?.phone ? ` | ${customer.phone}` : '';
    return `• ${registration.student.name}${parent}${phone}`;
  });

  const more = missing.length > listed.length
    ? [`ועוד ${missing.length - listed.length} ילדים שלא מוצגים בהודעה.`]
    : [];

  const lines = [
    '⚠️ פגישה מוסדית סומנה כהתקיימה אבל הנוכחות לא מלאה',
    '',
    compactLine('מחזור', cycle.name),
    compactLine('קורס', cycle.course?.name),
    compactLine('סניף', cycle.branch?.name),
    compactLine('הזמנה מוסדית', cycle.institutionalOrder?.orderName || cycle.institutionalOrder?.orderNumber),
    compactLine('מדריך', meeting.instructor?.name),
    compactLine('תאריך', formatDate(meeting.scheduledDate)),
    compactLine('שעה', formatTime(meeting.startTime)),
    compactLine('חסרים סימוני נוכחות', String(missing.length)),
    '',
    ...listed,
    ...more,
    '',
    `נא לבדוק מול המדריך/ה למה הנוכחות לא מולאה.`,
    `לבדיקה ב-CRM: ${meetingUrl}`,
  ];

  return lines.filter((line) => line !== null).join('\n');
}

async function sendAlert(message: string): Promise<MessageResult[]> {
  const recipients = getRecipients();
  return Promise.all(recipients.map((recipient) => sendWhatsApp({ phone: recipient.phone, message })));
}

/**
 * Sends one grouped WhatsApp for all not-yet-alerted absences of a meeting.
 * Attendance rows are stamped only after at least one recipient received the message.
 */
export async function sendMeetingAbsenceAlert(meetingId: string): Promise<void> {
  const meeting = await loadMeetingForAbsenceAlert(meetingId);
  if (!meeting) return;
  if (meeting.deletedAt || meeting.status !== MeetingStatus.completed) return;
  if (Date.now() < alertDueAt(meeting)) {
    scheduleMeetingAbsenceAlert(meeting.id, meeting);
    return;
  }
  if (!meeting.cycle.institutionalOrderId || meeting.cycle.deletedAt) return;

  const absent = meeting.attendance;
  if (absent.length === 0) return;

  const alreadyAlerted = await prisma.attendance.count({
    where: { meetingId: meeting.id, institutionalAbsenceAlertSentAt: { not: null } },
  });

  const message = buildMeetingAbsenceMessage(meeting, absent, alreadyAlerted > 0);
  const results = await sendAlert(message);
  const successCount = results.filter((result) => result.success).length;

  if (successCount === 0) {
    console.error(`[InstitutionalAbsenceAlert] failed for meeting ${meeting.id}: ${results.map((result) => result.error).join('; ')}`);
    return;
  }

  await prisma.attendance.updateMany({
    where: { id: { in: absent.map((attendance) => attendance.id) } },
    data: { institutionalAbsenceAlertSentAt: new Date() },
  });
  console.log(`[InstitutionalAbsenceAlert] grouped alert sent for meeting ${meeting.id} (${absent.length} absent)`);
}

function scheduleMeetingAbsenceAlert(
  meetingId: string,
  meeting: { scheduledDate: Date; endTime: Date | string | null },
): void {
  const existing = pendingMeetingTimers.get(meetingId);
  if (existing) clearTimeout(existing);
  // Wait until the lesson is over; for marks made after that, wait a short quiet period.
  const delay = Math.max(alertDueAt(meeting) - Date.now(), QUIET_PERIOD_MS);
  const timer = setTimeout(() => {
    pendingMeetingTimers.delete(meetingId);
    sendMeetingAbsenceAlert(meetingId).catch((error) => {
      console.error(`[InstitutionalAbsenceAlert] grouped send failed for meeting ${meetingId}:`, error);
    });
  }, delay);
  timer.unref?.();
  pendingMeetingTimers.set(meetingId, timer);
}

/**
 * Called after every attendance save. Clears the alert stamp when a child is no longer
 * absent; otherwise schedules the per-meeting alert for after the lesson ends, so all
 * absences of the meeting go out together in one message.
 */
export async function handleInstitutionalAbsenceAlert(attendanceId: string): Promise<void> {
  const attendance = await prisma.attendance.findUnique({
    where: { id: attendanceId },
    select: {
      id: true,
      status: true,
      meetingId: true,
      institutionalAbsenceAlertSentAt: true,
      meeting: {
        select: {
          status: true,
          deletedAt: true,
          scheduledDate: true,
          endTime: true,
          cycle: { select: { institutionalOrderId: true } },
        },
      },
    },
  });
  if (!attendance) return;

  if (attendance.status !== AttendanceStatus.absent) {
    if (attendance.institutionalAbsenceAlertSentAt) {
      await prisma.attendance.update({
        where: { id: attendance.id },
        data: { institutionalAbsenceAlertSentAt: null },
      });
    }
    return;
  }

  if (attendance.institutionalAbsenceAlertSentAt) return;
  if (!attendance.meeting.cycle.institutionalOrderId) return;
  if (attendance.meeting.deletedAt) return;
  if (attendance.meeting.status !== MeetingStatus.completed) return;

  scheduleMeetingAbsenceAlert(attendance.meetingId, attendance.meeting);
}

export async function handleInstitutionalMissingAttendanceAlert(meetingId: string): Promise<void> {
  const meeting = await loadMeetingForMissingAttendanceAlert(meetingId);
  if (!meeting) return;
  if (meeting.institutionalAttendanceMissingAlertSentAt) return;
  if (meeting.status !== MeetingStatus.completed) return;
  if (meeting.deletedAt) return;
  if (!meeting.cycle.institutionalOrderId || meeting.cycle.deletedAt) return;

  const missing = getMissingAttendanceRegistrations(meeting);
  if (missing.length === 0) {
    await prisma.meeting.update({
      where: { id: meeting.id },
      data: { institutionalAttendanceMissingAlertSentAt: new Date() },
    });
    return;
  }

  const message = buildMissingAttendanceMessage(meeting);
  const results = await sendAlert(message);
  const successCount = results.filter((result) => result.success).length;

  if (successCount === 0) {
    console.error(`[InstitutionalAbsenceAlert] missing attendance send failed for meeting ${meeting.id}: ${results.map((result) => result.error).join('; ')}`);
    return;
  }

  await prisma.meeting.update({
    where: { id: meeting.id },
    data: { institutionalAttendanceMissingAlertSentAt: new Date() },
  });
  console.log(`[InstitutionalAbsenceAlert] missing attendance alert sent for meeting ${meeting.id}`);
}

export async function sendPendingInstitutionalAbsenceAlerts(limit = 50): Promise<number> {
  const quietBefore = new Date(Date.now() - QUIET_PERIOD_MS);
  const pending = await prisma.attendance.findMany({
    where: {
      status: AttendanceStatus.absent,
      institutionalAbsenceAlertSentAt: null,
      meeting: {
        status: MeetingStatus.completed,
        deletedAt: null,
        cycle: {
          institutionalOrderId: { not: null },
          deletedAt: null,
        },
      },
    },
    select: { meetingId: true, recordedAt: true, meeting: { select: { scheduledDate: true, endTime: true } } },
    orderBy: { recordedAt: 'asc' },
    take: limit * 20,
  });

  // Newest absence per meeting; meetings not yet due stay with the in-process timer.
  const latestByMeeting = new Map<string, { latest: Date; dueAt: number }>();
  for (const row of pending) {
    const prev = latestByMeeting.get(row.meetingId);
    if (!prev || row.recordedAt > prev.latest) {
      latestByMeeting.set(row.meetingId, { latest: row.recordedAt, dueAt: alertDueAt(row.meeting) });
    }
  }

  let processed = 0;
  for (const [meetingId, { latest, dueAt }] of latestByMeeting) {
    if (processed >= limit) break;
    // Skip lessons that haven't ended yet and meetings still being marked.
    if (Date.now() < dueAt || latest > quietBefore || pendingMeetingTimers.has(meetingId)) continue;
    await sendMeetingAbsenceAlert(meetingId);
    processed += 1;
  }
  return processed;
}

export async function sendPendingInstitutionalMissingAttendanceAlerts(limit = 50): Promise<number> {
  const pending = await prisma.meeting.findMany({
    where: {
      status: MeetingStatus.completed,
      institutionalAttendanceMissingAlertSentAt: null,
      deletedAt: null,
      cycle: {
        institutionalOrderId: { not: null },
        deletedAt: null,
      },
    },
    select: { id: true },
    orderBy: [{ scheduledDate: 'asc' }, { startTime: 'asc' }],
    take: limit,
  });

  let processed = 0;
  for (const meeting of pending) {
    await handleInstitutionalMissingAttendanceAlert(meeting.id);
    processed += 1;
  }
  return processed;
}

export async function sendPendingInstitutionalAttendanceAlerts(limit = 50): Promise<number> {
  const [absenceCount, missingAttendanceCount] = await Promise.all([
    sendPendingInstitutionalAbsenceAlerts(limit),
    sendPendingInstitutionalMissingAttendanceAlerts(limit),
  ]);
  return absenceCount + missingAttendanceCount;
}
