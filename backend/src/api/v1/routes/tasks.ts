import { Router } from 'express';
import { z } from 'zod';
import { Prisma, TaskPriority, TaskStatus, UserRole } from '@prisma/client';
import { prisma } from '../../../utils/prisma.js';
import { authenticate } from '../middleware/auth.js';
import { requireScopeOrRole } from '../middleware/scope-check.js';
import { sendCreated, sendSuccess } from '../../../common/utils/response.js';
import { notifySlackNewTask } from '../../../services/slack-task-notify.js';
import { rebuildTaskReminders } from '../../../services/task-reminders.js';

const router = Router();

router.use(authenticate);

const TASK_WRITE_ROLES: readonly UserRole[] = ['admin', 'manager', 'operations_manager' as UserRole];

const taskInclude = {
  createdBy: { select: { id: true, name: true, email: true, role: true } },
  assignee: { select: { id: true, name: true, email: true, role: true } },
  completedBy: { select: { id: true, name: true, email: true, role: true } },
} satisfies Prisma.TaskInclude;

const createTaskSchema = z.object({
  title: z.string().trim().min(2, 'כותרת המשימה היא שדה חובה'),
  description: z.string().trim().optional().nullable(),
  status: z.nativeEnum(TaskStatus).optional(),
  priority: z.nativeEnum(TaskPriority).optional(),
  dueDate: z.string().datetime().optional().nullable(),
  assigneeId: z.string().uuid().optional().nullable(),
});

const taskQuerySchema = z.object({
  status: z.nativeEnum(TaskStatus).optional(),
  assigneeId: z.string().uuid().optional(),
  createdById: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

function parseDate(value?: string | null) {
  if (!value) return null;
  return new Date(value);
}

/**
 * GET /tasks
 * List tasks with optional filters
 */
router.get('/', async (req, res, next) => {
  try {
    const query = taskQuerySchema.parse(req.query);
    const where: Prisma.TaskWhereInput = {};
    if (query.status) where.status = query.status;
    if (query.assigneeId) where.assigneeId = query.assigneeId;
    if (query.createdById) where.createdById = query.createdById;

    const [tasks, total] = await Promise.all([
      prisma.task.findMany({
        where,
        include: taskInclude,
        orderBy: { createdAt: 'desc' },
        take: query.limit,
        skip: query.offset,
      }),
      prisma.task.count({ where }),
    ]);

    sendSuccess(res, { data: tasks, pagination: { total, limit: query.limit, offset: query.offset } });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /tasks/:id
 * Get single task by ID
 */
router.get('/:id', async (req, res, next) => {
  try {
    const task = await prisma.task.findUnique({
      where: { id: req.params.id },
      include: taskInclude,
    });
    if (!task) return res.status(404).json({ error: 'Task not found' });
    sendSuccess(res, task);
  } catch (error) {
    next(error);
  }
});

/**
 * POST /tasks
 * Create a new task. Fires Slack webhook + assignment notifications.
 * API key: write:tasks. JWT: admin / manager / operations_manager.
 */
router.post('/', requireScopeOrRole('write:tasks', TASK_WRITE_ROLES), async (req, res, next) => {
  try {
    const data = createTaskSchema.parse(req.body);

    if (data.assigneeId) {
      const assignee = await prisma.user.findFirst({
        where: { id: data.assigneeId, isActive: true },
        select: { id: true },
      });
      if (!assignee) {
        return res.status(400).json({ error: 'המשתמש שהוקצה למשימה לא נמצא או אינו פעיל' });
      }
    }

    const task = await prisma.task.create({
      data: {
        title: data.title,
        description: data.description || null,
        status: data.status || 'new',
        priority: data.priority || 'normal',
        dueDate: parseDate(data.dueDate),
        createdById: req.user!.userId,
        assigneeId: data.assigneeId || null,
      },
      include: taskInclude,
    });

    rebuildTaskReminders(task.id).catch((error) => {
      console.error('[Tasks/v1] failed to rebuild reminders:', error);
    });

    notifySlackNewTask({
      id: task.id,
      title: task.title,
      description: task.description,
      priority: task.priority,
      status: task.status,
      dueDate: task.dueDate,
      createdBy: task.createdBy,
      assignee: task.assignee,
    }).catch((err) => {
      console.error('[SlackTaskNotify] failed:', err);
    });

    sendCreated(res, task);
  } catch (error) {
    next(error);
  }
});

export { router as tasksRouter };
