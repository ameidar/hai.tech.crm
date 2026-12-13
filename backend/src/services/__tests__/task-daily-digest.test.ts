import { beforeEach, describe, expect, it, vi } from 'vitest';

const prismaMock = vi.hoisted(() => ({ task: { findMany: vi.fn() } }));
const sendWhatsAppMock = vi.hoisted(() => vi.fn());
const sendEmailMock = vi.hoisted(() => vi.fn());

vi.mock('../../utils/prisma.js', () => ({ prisma: prismaMock }));
vi.mock('../messaging.js', () => ({ sendWhatsApp: sendWhatsAppMock }));
vi.mock('../email/sender.js', () => ({ sendEmail: sendEmailMock }));
vi.mock('../../config.js', () => ({ config: { frontendUrl: 'https://crm.example' } }));

import { buildDigestText, sendDailyTaskDigests, sortDigestTasks } from '../task-daily-digest.js';

const NOW = new Date('2026-12-14T06:00:00Z'); // 08:00 Israel

describe('task daily digest', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sendWhatsAppMock.mockResolvedValue({ success: true });
    sendEmailMock.mockResolvedValue(undefined);
  });

  it('sorts overdue first, then by priority, then by due date', () => {
    const sorted = sortDigestTasks([
      { id: 'a', title: 'A', status: 'new', priority: 'urgent', dueDate: null },
      { id: 'b', title: 'B', status: 'new', priority: 'low', dueDate: new Date('2026-12-10T07:00:00Z') },
      { id: 'c', title: 'C', status: 'new', priority: 'normal', dueDate: new Date('2026-12-20T07:00:00Z') },
    ], NOW);
    expect(sorted.map((t) => t.id)).toEqual(['b', 'a', 'c']);
  });

  it('builds one message with all tasks, overdue marker and links', () => {
    const text = buildDigestText('קים', [
      { id: 't1', title: 'למצוא מדריך', status: 'new', priority: 'high', dueDate: new Date('2026-12-13T07:00:00Z') },
      { id: 't2', title: 'משימה בלי יעד', status: 'waiting_info', priority: 'normal', dueDate: null },
    ], NOW);
    expect(text).toContain('בוקר טוב קים');
    expect(text).toContain('2 משימות פתוחות');
    expect(text).toContain('⚠️ באיחור');
    expect(text).toContain('ללא תאריך יעד');
    expect(text).toContain('https://crm.example/tasks?task=t1');
    expect(text.indexOf('למצוא מדריך')).toBeLessThan(text.indexOf('משימה בלי יעד'));
  });

  it('sends one digest per active assignee via WhatsApp and email', async () => {
    const kim = { id: 'u1', name: 'קים', email: 'kim@x', phone: '0500000000', isActive: true };
    const inactive = { id: 'u2', name: 'לשעבר', email: 'old@x', phone: '0501111111', isActive: false };
    prismaMock.task.findMany.mockResolvedValue([
      { id: 't1', title: 'א', status: 'new', priority: 'normal', dueDate: null, assignee: kim },
      { id: 't2', title: 'ב', status: 'in_progress', priority: 'high', dueDate: null, assignee: kim },
      { id: 't3', title: 'ג', status: 'new', priority: 'normal', dueDate: null, assignee: inactive },
    ]);

    const result = await sendDailyTaskDigests(NOW);

    expect(result).toEqual({ users: 1, sent: 1, failed: 0 });
    expect(sendWhatsAppMock).toHaveBeenCalledTimes(1);
    expect(sendWhatsAppMock.mock.calls[0][0].phone).toBe('0500000000');
    expect(sendWhatsAppMock.mock.calls[0][0].message).toContain('2 משימות פתוחות');
    expect(sendEmailMock).toHaveBeenCalledTimes(1);
    expect(prismaMock.task.findMany.mock.calls[0][0].where).toMatchObject({ deletedAt: null, status: { not: 'completed' } });
  });

  it('counts a user as failed only when both channels fail', async () => {
    prismaMock.task.findMany.mockResolvedValue([
      { id: 't1', title: 'א', status: 'new', priority: 'normal', dueDate: null, assignee: { id: 'u1', name: 'א', email: 'a@x', phone: '050', isActive: true } },
    ]);
    sendWhatsAppMock.mockResolvedValue({ success: false, error: 'down' });
    sendEmailMock.mockRejectedValue(new Error('smtp'));
    expect(await sendDailyTaskDigests(NOW)).toEqual({ users: 1, sent: 0, failed: 1 });
  });
});
