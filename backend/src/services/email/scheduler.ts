import cron, { ScheduledTask } from 'node-cron';
import { prisma } from '../../utils/prisma.js';
import { queueEmail, EmailPriority } from './queue.js';
import {
  sendMorningWhatsAppReminders,
  sendMorningUnresolvedAlert,
  sendPreMeetingReminders,
  sendEveningStatusCheck,
} from '../whatsapp-reminder.service.js';
import { 
  getTemplate, 
  InstructorReminderData, 
  ParentReminderData, 
  ManagementSummaryData 
} from './templates.js';
import { buildInstructorMonthlyReport, getPreviousMonth } from '../instructorReport.service.js';
import { generateInstructorReportExcel } from '../../utils/excelReportGenerator.js';
import { sendInstructorMonthlyReportEmail } from './instructorReportEmail.js';
import { reminderEligibleMeetingWhereForDate, reminderEligibleRegistrationWhere } from '../reminder-eligibility.js';
import {
  findZoomHostConflictsForDate,
  formatZoomHostConflictAlert,
} from '../zoom-conflicts.js';
import { sendTomorrowMeetingCheckReport } from '../meeting-check-report.js';
import {
  getParentReminderVideoLink,
  isParentReminderOnline,
  sendParentWhatsAppReminder,
} from '../parent-whatsapp-reminders.js';
import { sendWhatsAppCloudTemplate, templateText } from '../whatsapp-cloud-templates.js';
import { getOperationsEmailRecipients } from '../operations-notifications.js';
import { sendPendingInstitutionalAttendanceAlerts } from '../institutional-absence-alerts.js';

// Management email list (configure via env or database)
const MANAGEMENT_EMAILS = getOperationsEmailRecipients(process.env.MANAGEMENT_EMAILS);
// The 23:00 daily management summary also goes to Inna (requested by Ami 2026-10-07).
// Kept separate from operations recipients so she doesn't get the WhatsApp ops alerts.
const MANAGEMENT_SUMMARY_EMAILS = Array.from(new Set([...MANAGEMENT_EMAILS, 'inna@hai.tech']));

const TZ = 'Asia/Jerusalem';

// Format date for Hebrew display (always in Israel timezone)
const formatDateHebrew = (date: Date): string => {
  return date.toLocaleDateString('he-IL', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: TZ,
  });
};


// Format a @db.Time field (time without time zone) correctly.
// Prisma returns these as UTC-epoch Dates; use UTC getters to read the stored time as-is.
const formatDbTime = (date: Date | null | undefined): string => {
  if (!date) return '';
  const h = date.getUTCHours().toString().padStart(2, '0');
  const m = date.getUTCMinutes().toString().padStart(2, '0');
  return `${h}:${m}`;
};


// Get bounds for Prisma @db.Date columns (scheduledDate etc.)
// Prisma converts JS Date → UTC date string for DATE columns.
// So we must pass midnight-UTC of the Israel date string.
// e.g. Israel date "2026-03-19" → new Date("2026-03-19T00:00:00Z") → Prisma sends '2026-03-19' ✓
const getIsraelDateBoundsForDB = (offsetDays = 0): { start: Date; end: Date } => {
  const base = new Date(Date.now() + offsetDays * 86_400_000);
  const dateStr = new Intl.DateTimeFormat('sv', { timeZone: TZ }).format(base);
  // Compute next day by formatting noon UTC + 1 day (safe from DST edge cases)
  const noon = new Date(`${dateStr}T12:00:00.000Z`);
  const nextStr = new Intl.DateTimeFormat('sv', { timeZone: TZ }).format(new Date(noon.getTime() + 86_400_000));
  return {
    start: new Date(`${dateStr}T00:00:00.000Z`),   // → Prisma DATE = 'YYYY-MM-DD'
    end:   new Date(`${nextStr}T00:00:00.000Z`),    // → Prisma DATE = 'YYYY-MM-DD' of next day
  };
};

// Send instructor reminders (08:00 - for today's classes)
const sendInstructorReminders = async () => {
  console.log('📧 Running instructor reminder job...');

  try {
    const { start: today } = getIsraelDateBoundsForDB();

    // Get today's meetings with instructors
    const meetings = await prisma.meeting.findMany({
      where: reminderEligibleMeetingWhereForDate(today),
      include: {
        instructor: true,
        cycle: {
          include: {
            course: true,
            branch: true,
            registrations: {
              where: reminderEligibleRegistrationWhere(),
            },
          },
        },
      },
    });

    console.log(`Found ${meetings.length} meetings for today`);

    // Instructors who asked to stop the 08:00 reminder email (WhatsApp reminders continue).
    // Comma-separated instructor emails, e.g. INSTRUCTOR_REMINDER_EMAIL_OPTOUT=a@x.com,b@y.com
    const emailOptOut = new Set(
      (process.env.INSTRUCTOR_REMINDER_EMAIL_OPTOUT || '')
        .split(',')
        .map((e) => e.trim().toLowerCase())
        .filter(Boolean),
    );

    for (const meeting of meetings) {
      // Use the meeting-level instructor (may differ from the cycle default,
      // e.g. a substitute assigned to this specific meeting).
      const instructor = meeting.instructor;
      if (!instructor?.email) continue;
      if (emailOptOut.has(instructor.email.trim().toLowerCase())) continue;

      const data: InstructorReminderData = {
        instructorName: instructor.name,
        className: meeting.cycle.course.name,
        date: formatDateHebrew(meeting.scheduledDate),
        time: meeting.startTime ? formatDbTime(meeting.startTime as unknown as Date) : '',
        location: meeting.cycle.branch?.name || 'אונליין',
        studentCount: meeting.cycle.registrations.length,
        zoomLink: meeting.zoomJoinUrl || undefined,
        zoomHostKey: meeting.zoomHostKey || undefined,
      };

      await queueEmail({
        to: instructor.email,
        subject: `🎓 תזכורת: שיעור ${data.className} היום ב-${data.time}`,
        html: getTemplate('instructor-reminder', data),
        priority: EmailPriority.HIGH,
        templateId: 'instructor-reminder',
        metadata: { meetingId: meeting.id, instructorId: instructor.id },
      });
    }

    console.log(`✅ Queued ${meetings.length} instructor reminders`);
  } catch (error) {
    console.error('❌ Error sending instructor reminders:', error);
  }
};

// Send parent reminders (18:00 - for tomorrow's classes)
const sendParentReminders = async () => {
  console.log('📧 Running parent reminder job...');

  try {
    const { start: tomorrow } = getIsraelDateBoundsForDB(1);

    // Get tomorrow's meetings with students
    const meetings = await prisma.meeting.findMany({
      where: reminderEligibleMeetingWhereForDate(tomorrow, {
        cycle: { sendParentReminders: true },
      }),
      include: {
        cycle: {
          include: {
            course: true,
            instructor: true,
            branch: true,
            registrations: {
              where: reminderEligibleRegistrationWhere(),
              include: {
                student: {
                  include: {
                    customer: true,
                  },
                },
              },
            },
          },
        },
      },
    });

    console.log(`Found ${meetings.length} meetings for tomorrow`);

    let emailCount = 0;
    let whatsAppCount = 0;
    let whatsAppSkipped = 0;
    for (const meeting of meetings) {
      for (const registration of meeting.cycle.registrations) {
        const student = registration.student;
        const parent = student.customer;
        if (!parent) continue;

        const videoLink = getParentReminderVideoLink(meeting);
        const isOnline = isParentReminderOnline(meeting);
        
        const data: ParentReminderData = {
          parentName: parent.name,
          studentName: student.name,
          className: meeting.cycle.course.name,
          date: formatDateHebrew(meeting.scheduledDate),
          time: meeting.startTime ? formatDbTime(meeting.startTime as unknown as Date) : '',
          location: meeting.cycle.branch?.name || 'אונליין',
          instructorName: meeting.cycle.instructor?.name || 'צוות HaiTech',
          isOnline,
          zoomLink: videoLink,
        };

        if (parent.email) {
          await queueEmail({
            to: parent.email,
            subject: `📚 תזכורת: ל-${data.studentName} יש שיעור ${data.className} מחר`,
            html: getTemplate('parent-reminder', data),
            priority: EmailPriority.NORMAL,
            templateId: 'parent-reminder',
            metadata: { meetingId: meeting.id, studentId: student.id },
          });
          emailCount++;
        }

        try {
          const result = await sendParentWhatsAppReminder({
            phone: parent.phone,
            contactName: parent.name,
            data,
          });
          if (result.sent) {
            whatsAppCount++;
          } else if (result.skipped && result.skipped !== 'disabled') {
            whatsAppSkipped++;
            console.log(`[ParentReminderWA] skipped ${parent.name || parent.id}/${student.name}: ${result.skipped}`);
          }
        } catch (error: any) {
          whatsAppSkipped++;
          console.error(`[ParentReminderWA] failed for ${parent.name || parent.id}/${student.name}:`, error.response?.data || error.message);
        }
      }
    }

    console.log(`✅ Queued ${emailCount} parent email reminders; sent ${whatsAppCount} parent WhatsApp reminders; skipped/failed ${whatsAppSkipped}`);
  } catch (error) {
    console.error('❌ Error sending parent reminders:', error);
  }
};

// Meeting start/end times are stored as 1970-01-01T<HH:MM>Z holding Israel-local wall time.
const formatUtcTime = (value: Date | null | undefined): string => {
  if (!value) return '';
  const d = new Date(value);
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
};

// Send management daily summary (23:00)
const sendManagementSummary = async () => {
  console.log('📧 Running management summary job...');

  try {
    // Use getIsraelDateBoundsForDB() for @db.Date columns (scheduledDate)
    const { start: today, end: tomorrow } = getIsraelDateBoundsForDB();

    // Get today's stats
    const [todayMeetings, completedMeetings, cancelledMeetings, attendanceRecords] = await Promise.all([
      prisma.meeting.count({
        where: {
          scheduledDate: { gte: today, lt: tomorrow },
          status: { not: 'tentative' }, // unconfirmed cycles are not part of today's operations
        },
      }),
      prisma.meeting.count({
        where: {
          scheduledDate: { gte: today, lt: tomorrow },
          status: 'completed',
        },
      }),
      prisma.meeting.count({
        where: {
          scheduledDate: { gte: today, lt: tomorrow },
          status: 'cancelled',
        },
      }),
      prisma.attendance.count({
        where: {
          meeting: {
            scheduledDate: { gte: today, lt: tomorrow },
            status: { not: 'tentative' },
          },
          status: 'present',
        },
      }),
    ]);

    // Get ALL of tomorrow's scheduled meetings (no cap), ordered by start time
    const { start: day2, end: day3 } = getIsraelDateBoundsForDB(1);

    const upcomingMeetings = await prisma.meeting.findMany({
      where: {
        scheduledDate: { gte: day2, lt: day3 },
        status: 'scheduled',
        deletedAt: null,
        cycle: { status: 'active' },
      },
      include: {
        instructor: true,
        cycle: {
          include: {
            course: true,
            instructor: true,
            registrations: { where: { status: 'active' } },
          },
        },
      },
      orderBy: [{ startTime: 'asc' }, { endTime: 'asc' }],
    });

    // Calculate attendance rate
    const totalExpectedAttendance = await prisma.attendance.count({
      where: {
        meeting: {
          scheduledDate: { gte: today, lt: tomorrow },
        },
      },
    });
    const attendanceRate = totalExpectedAttendance > 0 
      ? Math.round((attendanceRecords / totalExpectedAttendance) * 100) 
      : 0;

    // Fetch financial data for today (from meetings)
    const financialData = await prisma.meeting.aggregate({
      where: {
        scheduledDate: { gte: today, lt: tomorrow },
        status: 'completed',
      },
      _sum: {
        revenue: true,
        instructorPayment: true,
        profit: true,
      },
    });
    const totalRevenue = Number(financialData._sum.revenue ?? 0);
    const totalInstructorPayment = Number(financialData._sum.instructorPayment ?? 0);
    const totalProfit = Number(financialData._sum.profit ?? 0);
    const revenuePerClass = completedMeetings > 0 ? Math.round(totalRevenue / completedMeetings) : 0;

    // Fetch WooCommerce payments for today (digital courses, Passover camp, private purchases)
    const israelOffset = 2 * 60 * 60 * 1000;
    const israelNow = new Date(Date.now() + israelOffset);
    const todayStr = israelNow.toISOString().slice(0, 10);
    const dayStart = new Date(`${todayStr}T00:00:00.000+02:00`);
    const dayEnd = new Date(`${todayStr}T23:59:59.999+02:00`);

    const wooPaymentsRaw = await prisma.payment.findMany({
      where: {
        status: 'paid',
        paidAt: { gte: dayStart, lte: dayEnd },
      },
      orderBy: { paidAt: 'desc' },
      select: { customerName: true, amount: true, description: true },
    });

    const wooTotal = wooPaymentsRaw.reduce((sum, p) => sum + Number(p.amount), 0);
    const wooPayments = wooPaymentsRaw.length > 0 ? {
      count: wooPaymentsRaw.length,
      total: wooTotal,
      payments: wooPaymentsRaw.map(p => ({
        customerName: p.customerName,
        amount: Number(p.amount),
        description: p.description,
      })),
    } : undefined;

    // Combined totals (meetings + online purchases)
    const combinedRevenue = totalRevenue + wooTotal;
    const combinedProfit = totalProfit + wooTotal; // online purchases are 100% profit (no instructor cost)
    const profitMargin = combinedRevenue > 0 ? Math.round((combinedProfit / combinedRevenue) * 100) : 0;

    // Build alerts
    const alerts: string[] = [];
    if (cancelledMeetings > 0) {
      alerts.push(`${cancelledMeetings} שיעורים בוטלו היום`);
    }
    if (attendanceRate < 70 && totalExpectedAttendance > 0) {
      alerts.push(`אחוז נוכחות נמוך: ${attendanceRate}%`);
    }
    const postponedMeetings = await prisma.meeting.count({
      where: { scheduledDate: { gte: today, lt: tomorrow }, status: 'postponed' },
    });
    if (postponedMeetings > 0) {
      alerts.push(`${postponedMeetings} שיעורים נדחו`);
    }

    const { start: tomorrowForZoomCheck } = getIsraelDateBoundsForDB(1);
    const zoomHostConflicts = await findZoomHostConflictsForDate(tomorrowForZoomCheck);
    for (const conflict of zoomHostConflicts.slice(0, 5)) {
      alerts.push(formatZoomHostConflictAlert(conflict));
    }
    if (zoomHostConflicts.length > 5) {
      alerts.push(`ועוד ${zoomHostConflicts.length - 5} התנגשויות Zoom מחר שלא פורטו כאן`);
    }

    // Build insights
    const insights: string[] = [];
    if (attendanceRate >= 85) {
      insights.push(`✅ נוכחות מצוינת היום — ${attendanceRate}%. שיא של מחויבות!`);
    } else if (attendanceRate >= 70) {
      insights.push(`👍 נוכחות טובה — ${attendanceRate}%. יש מקום לשיפור קל.`);
    }
    if (profitMargin > 0) {
      const combinedNote = wooTotal > 0 ? ` (כולל ₪${wooTotal.toLocaleString('he-IL')} מרכישות אונליין)` : '';
      insights.push(`💰 מרווח רווח של ${profitMargin}%${combinedNote} — ממוצע ₪${revenuePerClass.toLocaleString('he-IL')} לשיעור.`);
    }
    if (wooTotal > 0 && completedMeetings === 0) {
      insights.push(`🛒 ${wooPaymentsRaw.length} רכישות אונליין היום — סה"כ ₪${wooTotal.toLocaleString('he-IL')}.`);
    }
    if (postponedMeetings > 0) {
      const lostRevenue = Math.round(revenuePerClass * postponedMeetings);
      insights.push(`⏳ ${postponedMeetings} שיעורים נדחו — הכנסה פוטנציאלית שנדחתה: ~₪${lostRevenue.toLocaleString('he-IL')}.`);
    }
    if (completedMeetings === todayMeetings - cancelledMeetings - postponedMeetings && completedMeetings > 0) {
      insights.push(`🎯 כל השיעורים המתוכננים הושלמו בהצלחה.`);
    }

    const data: ManagementSummaryData = {
      date: formatDateHebrew(today),
      totalClasses: todayMeetings,
      completedClasses: completedMeetings,
      cancelledClasses: cancelledMeetings,
      totalStudents: attendanceRecords,
      attendanceRate,
      totalRevenue: combinedRevenue,
      totalInstructorPayment,
      totalProfit: combinedProfit,
      wooPayments,
      insights,
      upcomingClasses: upcomingMeetings.map(m => ({
        name: m.cycle.name,
        date: formatDateHebrew(m.scheduledDate),
        time: `${formatUtcTime(m.startTime)}-${formatUtcTime(m.endTime)}`,
        instructor: m.instructor?.name || m.cycle.instructor?.name || 'לא משויך',
        students: m.cycle.registrations.length,
      })),
      alerts,
    };

    // Send to all management emails
    for (const email of MANAGEMENT_SUMMARY_EMAILS) {
      await queueEmail({
        to: email.trim(),
        subject: `📊 סיכום יומי - HaiTech CRM - ${formatDateHebrew(today)}`,
        html: getTemplate('management-summary', data),
        priority: EmailPriority.LOW,
        templateId: 'management-summary',
        metadata: { reportDate: today.toISOString() },
      });
    }

    console.log(`✅ Queued management summary to ${MANAGEMENT_SUMMARY_EMAILS.length} recipients`);
  } catch (error) {
    console.error('❌ Error sending management summary:', error);
  }
};

// ─── Monthly instructor activity report ────────────────────────────────────────
const sendMonthlyInstructorReport = async () => {
  console.log('📊 Running monthly instructor report job...');
  try {
    const month = getPreviousMonth();
    const report = await buildInstructorMonthlyReport(month);
    if (report.instructors.length === 0) {
      console.log(`📊 No completed meetings found for ${report.monthLabel} — skipping report`);
      return;
    }
    const buf = await generateInstructorReportExcel(report);
    await sendInstructorMonthlyReportEmail(report, buf);
    console.log(`✅ Monthly instructor report sent for ${report.monthLabel}`);
  } catch (err) {
    console.error('❌ Monthly instructor report failed:', err);
  }
};

// ─── Daily cycle-near-completion check ────────────────────────────────────────
// Finds active cycles with exactly 1 remaining meeting whose last lesson is
// tomorrow, notifies the instructor via WhatsApp and sends a summary email to
// info@hai.tech. Runs daily but only fires the day before the last activity.
async function checkCyclesNearCompletion(): Promise<void> {
  console.log('[CycleCheck] Checking cycles with 1 remaining meeting...');
  try {
    const cycles = await prisma.cycle.findMany({
      where: {
        status: 'active',
        deletedAt: null,
        remainingMeetings: 1,
        type: { in: ['private', 'group'] }, // B2C cycles get last-lesson instructor reminders.
      },
      include: {
        course: { select: { name: true } },
        branch: { select: { name: true } },
        instructor: { select: { name: true, phone: true } },
        meetings: {
          where: { status: 'scheduled', deletedAt: null },
          orderBy: { scheduledDate: 'asc' },
          take: 1,
        },
      },
    });

    // Only remind the day BEFORE the last activity, not every day the count sits at 1.
    // tomorrowKey is the Israel-local date for tomorrow; the remaining meeting's @db.Date
    // comes back as midnight UTC, so compare on UTC date components.
    const israelNow = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Jerusalem' }));
    israelNow.setDate(israelNow.getDate() + 1);
    const tomorrowKey = `${israelNow.getFullYear()}-${String(israelNow.getMonth() + 1).padStart(2, '0')}-${String(israelNow.getDate()).padStart(2, '0')}`;

    const dueCycles = cycles.filter(c => {
      const m = c.meetings[0];
      if (!m) return false;
      const d = m.scheduledDate;
      const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
      return key === tomorrowKey;
    });

    if (dueCycles.length === 0) {
      console.log('[CycleCheck] No cycles with last lesson tomorrow.');
      return;
    }

    console.log(`[CycleCheck] ${dueCycles.length} cycle(s) with last lesson tomorrow`);

    // Build email table rows
    const cycleRows = dueCycles
      .map(c => {
        const nextDate = c.meetings[0]
          ? formatDateHebrew(c.meetings[0].scheduledDate)
          : 'לא נמצא תאריך';
        return `<tr>
          <td style="padding:8px;border:1px solid #e5e7eb;">${c.name}</td>
          <td style="padding:8px;border:1px solid #e5e7eb;">${c.course.name}</td>
          <td style="padding:8px;border:1px solid #e5e7eb;">${c.branch?.name || 'אונליין'}</td>
          <td style="padding:8px;border:1px solid #e5e7eb;">${c.instructor.name}</td>
          <td style="padding:8px;border:1px solid #e5e7eb;">${nextDate}</td>
        </tr>`;
      })
      .join('');

    // Send email to management
    await queueEmail({
      to: getOperationsEmailRecipients(),
      subject: `🔔 ${dueCycles.length} מחזורים עם שיעור אחרון לסיום`,
      html: `
        <div dir="rtl" style="font-family:Arial,sans-serif;padding:20px;max-width:700px;">
          <h2 style="color:#2563eb;">🔔 מחזורים עם שיעור אחרון בלבד</h2>
          <p>נמצאו <strong>${dueCycles.length}</strong> מחזורים פעילים עם שיעור אחרון מחר.</p>
          <table style="border-collapse:collapse;width:100%;margin-top:12px;">
            <thead>
              <tr style="background:#f3f4f6;">
                <th style="padding:8px;border:1px solid #e5e7eb;text-align:right;">מחזור</th>
                <th style="padding:8px;border:1px solid #e5e7eb;text-align:right;">קורס</th>
                <th style="padding:8px;border:1px solid #e5e7eb;text-align:right;">סניף</th>
                <th style="padding:8px;border:1px solid #e5e7eb;text-align:right;">מדריך</th>
                <th style="padding:8px;border:1px solid #e5e7eb;text-align:right;">שיעור אחרון</th>
              </tr>
            </thead>
            <tbody>${cycleRows}</tbody>
          </table>
          <p style="color:#6b7280;font-size:12px;margin-top:20px;">
            נשלח אוטומטית מ-HaiTech CRM |
            ${new Date().toLocaleString('he-IL', { timeZone: 'Asia/Jerusalem' })}
          </p>
        </div>`,
      priority: EmailPriority.NORMAL,
    });
    console.log('[CycleCheck] Summary email sent to operations recipients');

    // Send WhatsApp to each instructor
    for (const cycle of dueCycles) {
      if (!cycle.instructor.phone) {
        console.warn(`[CycleCheck] No phone for instructor of cycle "${cycle.name}"`);
        continue;
      }
      const nextDateStr = cycle.meetings[0]
        ? ` — ${formatDateHebrew(cycle.meetings[0].scheduledDate)}`
        : '';
      const message =
        `שלום ${cycle.instructor.name} 👋\n\n` +
        `נותר שיעור אחד בלבד לסיום המחזור "${cycle.name}"${nextDateStr}.\n` +
        `אנא וודא שכל פרטי הכיתה מעודכנים לקראת השיעור האחרון 🙏`;
      try {
        const result = await sendWhatsAppCloudTemplate({
          phone: cycle.instructor.phone,
          contactName: cycle.instructor.name,
          templateName: process.env.INSTRUCTOR_LAST_LESSON_WA_TEMPLATE_NAME || 'instructor_last_lesson_reminder',
          bodyParameters: [
            templateText(cycle.instructor.name, 'מדריך/ה'),
            templateText(cycle.name, 'המחזור'),
            templateText(nextDateStr.replace(/^ — /, ''), 'מחר'),
          ],
          preview: `[תבנית: instructor_last_lesson_reminder] ${message}`,
        });
        console.log(`[CycleCheck] WhatsApp to ${cycle.instructor.name}: ${result.success ? '✓' : result.error}`);
      } catch (err) {
        console.error(`[CycleCheck] WhatsApp failed for ${cycle.instructor.name}:`, err);
      }
    }
  } catch (err) {
    console.error('[CycleCheck] Error:', err);
  }
}

// Cron job schedule definitions
const schedules = {
  instructorReminders:      '0 8 * * *',    // 08:00 daily
  parentReminders:          '0 18 * * *',   // 18:00 daily
  managementSummary:        '0 23 * * *',   // 23:00 daily
  monthlyInstructorReport:  '0 8 1 * *',    // 08:00 on 1st of every month
  cyclesNearCompletion:     '0 9 * * *',    // 09:00 daily — cycles with 1 meeting left
  meetingCheckReport:       process.env.MEETINGS_CHECK_REPORT_CRON || '0 20 * * *',
  institutionalAbsenceAlerts: process.env.INSTITUTIONAL_ABSENCE_ALERT_CRON || '*/15 * * * *',
};

// Scheduled tasks
let scheduledTasks: ScheduledTask[] = [];

// Initialize scheduler
export const initEmailScheduler = () => {
  console.log('📅 Initializing email scheduler...');

  // Clear any existing tasks
  scheduledTasks.forEach(task => task.stop());
  scheduledTasks = [];

  // Schedule instructor reminders (08:00) — email + WhatsApp + unresolved alert
  const instructorTask = cron.schedule(schedules.instructorReminders, () => {
    sendInstructorReminders();
    sendMorningWhatsAppReminders();
    sendMorningUnresolvedAlert(); // alert management about yesterday's unresolved meetings
  }, { timezone: 'Asia/Jerusalem' });
  scheduledTasks.push(instructorTask);
  console.log('   ✓ Instructor reminders (email + WhatsApp): 08:00 daily');
  console.log('   ✓ Unresolved meetings alert to management: 08:00 daily');

  // Schedule parent reminders (18:00)
  const parentTask = cron.schedule(schedules.parentReminders, () => {
    sendParentReminders();
  }, { timezone: 'Asia/Jerusalem' });
  scheduledTasks.push(parentTask);
  console.log('   ✓ Parent reminders: 18:00 daily');

  // Schedule management summary (22:00)
  const summaryTask = cron.schedule(schedules.managementSummary, () => {
    sendManagementSummary();
  }, { timezone: 'Asia/Jerusalem' });
  scheduledTasks.push(summaryTask);
  console.log('   ✓ Management summary: 23:00 daily');

  // Schedule pre-meeting WhatsApp reminders (every 15 min)
  const preMeetingTask = cron.schedule('*/15 * * * *', () => {
    sendPreMeetingReminders();
  }, { timezone: 'Asia/Jerusalem' });
  scheduledTasks.push(preMeetingTask);
  console.log('   ✓ Pre-meeting WhatsApp reminders: every 15 min');

  if (process.env.INSTITUTIONAL_ABSENCE_ALERTS_ENABLED !== 'false') {
    const institutionalAbsenceTask = cron.schedule(schedules.institutionalAbsenceAlerts, () => {
      sendPendingInstitutionalAttendanceAlerts().catch((err: any) =>
        console.error('[InstitutionalAbsenceAlert] Cron failed:', err)
      );
    }, { timezone: 'Asia/Jerusalem' });
    scheduledTasks.push(institutionalAbsenceTask);
    console.log(`   ✓ Institutional absence alerts: ${schedules.institutionalAbsenceAlerts} Asia/Jerusalem → WhatsApp`);
  } else {
    console.log('   - Institutional absence alerts disabled; set INSTITUTIONAL_ABSENCE_ALERTS_ENABLED=false to keep it disabled');
  }

  // Schedule evening status check (22:00) — WhatsApp poll to instructors
  const eveningStatusTask = cron.schedule('0 22 * * *', () => {
    sendEveningStatusCheck();
  }, { timezone: 'Asia/Jerusalem' });
  scheduledTasks.push(eveningStatusTask);
  console.log('   ✓ Evening status check (WhatsApp poll): 22:00 daily');

  // Schedule monthly instructor report (08:00 on 1st of every month)
  const monthlyReportTask = cron.schedule(schedules.monthlyInstructorReport, () => {
    sendMonthlyInstructorReport();
  }, { timezone: 'Asia/Jerusalem' });
  scheduledTasks.push(monthlyReportTask);
  console.log('   ✓ Monthly instructor report: 08:00 on 1st of month → hila@hai.tech, ami@hai.tech, inna@hai.tech');


  // Daily cycle near-completion check (09:00) — 1 meeting remaining
  const cyclesNearCompletionTask = cron.schedule(schedules.cyclesNearCompletion, () => {
    checkCyclesNearCompletion().catch((err: any) =>
      console.error('[CycleCheck] Cron failed:', err)
    );
  }, { timezone: 'Asia/Jerusalem' });
  scheduledTasks.push(cyclesNearCompletionTask);
  console.log('   ✓ Cycles near completion check: 09:00 daily → WhatsApp instructor + email info@hai.tech');

  if (process.env.MEETINGS_CHECK_REPORT_ENABLED !== 'false') {
    const meetingCheckTask = cron.schedule(schedules.meetingCheckReport, () => {
      sendTomorrowMeetingCheckReport().catch((err: any) =>
        console.error('[MeetingCheck] Cron failed:', err)
      );
    }, { timezone: 'Asia/Jerusalem' });
    scheduledTasks.push(meetingCheckTask);
    console.log(`   ✓ Meeting validation report: ${schedules.meetingCheckReport} Asia/Jerusalem → WhatsApp`);
  } else {
    console.log('   - Meeting validation report disabled; set MEETINGS_CHECK_REPORT_ENABLED=false to keep it disabled');
  }

  console.log('📅 Email scheduler initialized');
};

// Stop scheduler
export const stopEmailScheduler = () => {
  scheduledTasks.forEach(task => task.stop());
  scheduledTasks = [];
  console.log('📅 Email scheduler stopped');
};

// Manual triggers for testing
export const triggerInstructorReminders = () => sendInstructorReminders();
export const triggerParentReminders = () => sendParentReminders();
export const triggerManagementSummary = () => sendManagementSummary();
export const triggerMorningWhatsApp = () => sendMorningWhatsAppReminders();
export const triggerMorningUnresolvedAlert = () => sendMorningUnresolvedAlert();
export const triggerPreMeetingWhatsApp = () => sendPreMeetingReminders();
export const triggerEveningStatusCheck = () => sendEveningStatusCheck();
export const triggerMonthlyInstructorReport = () => sendMonthlyInstructorReport();
export const triggerCyclesNearCompletion = () => checkCyclesNearCompletion();
export const triggerMeetingCheckReport = () => sendTomorrowMeetingCheckReport();
export const triggerInstitutionalAbsenceAlerts = () => sendPendingInstitutionalAttendanceAlerts();
