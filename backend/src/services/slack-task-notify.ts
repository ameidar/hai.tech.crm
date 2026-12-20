import { config } from '../config.js';

type SlackTaskPayload = {
  id: string;
  title: string;
  description?: string | null;
  priority: string;
  status: string;
  dueDate?: Date | null;
  createdBy: { name: string } | null;
  assignee: { name: string } | null;
};

const priorityEmoji: Record<string, string> = {
  low: '⚪',
  normal: '🔵',
  high: '🟠',
  urgent: '🔴',
};

const priorityLabels: Record<string, string> = {
  low: 'נמוכה',
  normal: 'רגילה',
  high: 'גבוהה',
  urgent: 'דחופה',
};

function taskUrl(id: string) {
  const base = config.frontendUrl && config.frontendUrl !== '*' ? config.frontendUrl : 'https://crm.orma-ai.com';
  return `${base}/tasks?task=${id}`;
}

export async function notifySlackNewTask(task: SlackTaskPayload): Promise<void> {
  console.log(`[SlackTaskNotify] called for task ${task.id}`);
  const url = config.slackTaskWebhookUrl;
  if (!url) {
    console.warn('[SlackTaskNotify] no webhook URL configured, skipping');
    return;
  }

  const emoji = priorityEmoji[task.priority] || '🔵';
  const priorityLabel = priorityLabels[task.priority] || task.priority;
  const due = task.dueDate ? new Date(task.dueDate).toLocaleDateString('he-IL') : 'לא נקבע';
  const creator = task.createdBy?.name || 'לא ידוע';
  const assignee = task.assignee?.name || 'לא הוקצה';

  const shortId = task.id.slice(0, 8);

  const blocks = [
    {
      type: 'header',
      text: { type: 'plain_text', text: `${emoji} משימה חדשה [${shortId}]`, emoji: true },
    },
    {
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: [
          `*${task.title}*`,
          task.description ? task.description : null,
        ].filter(Boolean).join('\n'),
      },
    },
    {
      type: 'section',
      fields: [
        { type: 'mrkdwn', text: `*מזהה:* \`${task.id}\`` },
        { type: 'mrkdwn', text: `*עדיפות:* ${priorityLabel}` },
        { type: 'mrkdwn', text: `*יעד:* ${due}` },
        { type: 'mrkdwn', text: `*יוצר:* ${creator}` },
        { type: 'mrkdwn', text: `*מוקצה:* ${assignee}` },
      ],
    },
    {
      type: 'context',
      elements: [
        { type: 'mrkdwn', text: `משימה ${task.id} | <${taskUrl(task.id)}|פתיחה ב-CRM>` },
      ],
    },
    {
      type: 'actions',
      elements: [
        {
          type: 'button',
          text: { type: 'plain_text', text: 'פתיחה ב-CRM', emoji: true },
          url: taskUrl(task.id),
        },
      ],
    },
  ];

  try {
    console.log(`[SlackTaskNotify] sending webhook for task ${task.id}…`);
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ blocks }),
    });
    if (!response.ok) {
      console.error(`[SlackTaskNotify] webhook returned ${response.status}: ${await response.text()}`);
    } else {
      console.log(`[SlackTaskNotify] webhook sent OK for task ${task.id}`);
    }
  } catch (error) {
    console.error('[SlackTaskNotify] failed to send webhook:', error);
  }
}
