import cron, { ScheduledTask } from 'node-cron';
import { TaskPriority, TaskStatus } from '@prisma/client';
import { prisma } from '../utils/prisma.js';
import { sendWhatsApp } from './messaging.js';
import { sendEmail } from './email/sender.js';
import { config } from '../config.js';

/**
 * Daily task digest: every working-day morning, each user with open tasks
 * (status != completed, not deleted) gets ONE message listing all of them.
 * Complements task-reminders.ts (per-task due/overdue reminders).
 */

const TZ = 'Asia/Jerusalem';
// 08:00 Israel time, Sunday–Thursday.
const DIGEST_CRON = process.env.TASK_DIGEST_CRON || '0 8 * * 0-4';

let scheduledTask: ScheduledTask | null = null;
let lastRunDate: string | null = null;

const priorityLabels: Record<TaskPriority, string> = {
  low: 'נמוכה',
  normal: 'רגילה',
  high: 'גבוהה',
  urgent: 'דחופה',
};

const statusLabels: Record<TaskStatus, string> = {
  new: 'חדשה',
  in_progress: 'בטיפול',
  waiting_info: 'ממתינה למידע',
  completed: 'הושלמה',
};

const priorityRank: Record<TaskPriority, number> = { urgent: 0, high: 1, normal: 2, low: 3 };

export interface DigestTask {
  id: string;
  title: string;
  status: TaskStatus;
  priority: TaskPriority;
  dueDate: Date | null;
}

function crmBase() {
  return config.frontendUrl && config.frontendUrl !== '*' ? config.frontendUrl : 'https://crm.orma-ai.com';
}

function taskUrl(id: string) {
  return `${crmBase()}/tasks?task=${id}`;
}

function israelDateString(date: Date) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(date);
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (char) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char] as string
  ));
}

/** Overdue first, then by priority, then by due date (no due date last). */
export function sortDigestTasks(tasks: DigestTask[], now = new Date()): DigestTask[] {
  const today = israelDateString(now);
  const isOverdue = (t: DigestTask) => !!t.dueDate && israelDateString(t.dueDate) < today;
  return [...tasks].sort((a, b) => {
    const od = Number(isOverdue(b)) - Number(isOverdue(a));
    if (od !== 0) return od;
    const pr = priorityRank[a.priority] - priorityRank[b.priority];
    if (pr !== 0) return pr;
    const ad = a.dueDate ? a.dueDate.getTime() : Number.MAX_SAFE_INTEGER;
    const bd = b.dueDate ? b.dueDate.getTime() : Number.MAX_SAFE_INTEGER;
    return ad - bd;
  });
}

function dueLabel(task: DigestTask, now: Date) {
  if (!task.dueDate) return 'ללא תאריך יעד';
  const due = israelDateString(task.dueDate);
  const today = israelDateString(now);
  const formatted = task.dueDate.toLocaleDateString('he-IL', { timeZone: TZ });
  if (due < today) return `⚠️ באיחור (יעד ${formatted})`;
  if (due === today) return `יעד היום (${formatted})`;
  return `יעד ${formatted}`;
}

export function buildDigestText(name: string, tasks: DigestTask[], now = new Date()): string {
  const sorted = sortDigestTasks(tasks, now);
  const lines = [
    `בוקר טוב ${name} 👋`,
    `יש לך ${sorted.length === 1 ? 'משימה פתוחה אחת' : `${sorted.length} משימות פתוחות`} ב-HaiTech CRM:`,
    '',
  ];
  sorted.forEach((task, index) => {
    lines.push(`${index + 1}. *${task.title}*`);
    lines.push(`   ${statusLabels[task.status]} · עדיפות ${priorityLabels[task.priority]} · ${dueLabel(task, now)}`);
    lines.push(`   ${taskUrl(task.id)}`);
  });
  lines.push('', 'בסיום משימה יש לסמן אותה כהושלמה במערכת.');
  return lines.join('\n');
}

function buildDigestHtml(name: string, tasks: DigestTask[], now: Date): string {
  const items = sortDigestTasks(tasks, now).map((task) => `
    <li style="margin-bottom: 10px;">
      <a href="${taskUrl(task.id)}"><strong>${escapeHtml(task.title)}</strong></a><br/>
      ${statusLabels[task.status]} · עדיפות ${priorityLabels[task.priority]} · ${escapeHtml(dueLabel(task, now))}
    </li>`).join('');
  return `<div dir="rtl" style="font-family: Arial, sans-serif; line-height: 1.6;">
    <h2>בוקר טוב ${escapeHtml(name)}</h2>
    <p>אלה המשימות הפתוחות שלך ב-HaiTech CRM:</p>
    <ol>${items}</ol>
    <p>בסיום משימה יש לסמן אותה כהושלמה במערכת.</p>
  </div>`;
}

export async function sendDailyTaskDigests(now = new Date()) {
  const tasks = await prisma.task.findMany({
    where: {
      deletedAt: null,
      status: { not: 'completed' },
      assigneeId: { not: null },
    },
    select: {
      id: true,
      title: true,
      status: true,
      priority: true,
      dueDate: true,
      assignee: { select: { id: true, name: true, email: true, phone: true, isActive: true } },
    },
  });

  const byAssignee = new Map<string, { assignee: NonNullable<(typeof tasks)[number]['assignee']>; tasks: DigestTask[] }>();
  for (const task of tasks) {
    if (!task.assignee || task.assignee.isActive === false) continue;
    const entry = byAssignee.get(task.assignee.id) || { assignee: task.assignee, tasks: [] };
    entry.tasks.push({ id: task.id, title: task.title, status: task.status, priority: task.priority, dueDate: task.dueDate });
    byAssignee.set(task.assignee.id, entry);
  }

  let sent = 0;
  let failed = 0;
  for (const { assignee, tasks: userTasks } of byAssignee.values()) {
    const text = buildDigestText(assignee.name, userTasks, now);
    let delivered = false;

    if (assignee.phone) {
      try {
        const result = await sendWhatsApp({ phone: assignee.phone, message: text });
        if (!result.success) throw new Error(result.error || 'WhatsApp send failed');
        delivered = true;
      } catch (error) {
        console.error('[TaskDigest] WhatsApp failed for', assignee.id, error instanceof Error ? error.message : error);
      }
    }

    if (assignee.email) {
      try {
        await sendEmail({
          to: assignee.email,
          subject: `המשימות הפתוחות שלך (${userTasks.length})`,
          text,
          html: buildDigestHtml(assignee.name, userTasks, now),
        });
        delivered = true;
      } catch (error) {
        console.error('[TaskDigest] email failed for', assignee.id, error instanceof Error ? error.message : error);
      }
    }

    if (delivered) sent++;
    else failed++;
  }

  console.log(`[TaskDigest] users=${byAssignee.size} sent=${sent} failed=${failed}`);
  return { users: byAssignee.size, sent, failed };
}

export function initTaskDigestScheduler() {
  if (scheduledTask) scheduledTask.stop();
  scheduledTask = cron.schedule(DIGEST_CRON, () => {
    const today = israelDateString(new Date());
    if (lastRunDate === today) return; // guard against a double fire in the same day
    lastRunDate = today;
    sendDailyTaskDigests().catch((error) => {
      console.error('[TaskDigest] scheduler failed:', error);
    });
  }, { timezone: TZ });
  console.log(`   ✓ Task daily digest: ${DIGEST_CRON} (${TZ}) → WhatsApp + email`);
}

export function stopTaskDigestScheduler() {
  scheduledTask?.stop();
  scheduledTask = null;
}
