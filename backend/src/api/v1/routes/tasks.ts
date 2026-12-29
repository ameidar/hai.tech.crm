import { Router } from 'express';
import { z } from 'zod';
import { Prisma, TaskPriority, TaskStatus, UserRole } from '@prisma/client';
import { prisma } from '../../../utils/prisma.js';
import { authenticate } from '../middleware/auth.js';
import { requireScopeOrRole, requireApiKeyScope } from '../middleware/scope-check.js';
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
  parentTask: { select: { id: true, title: true, status: true } },
  subtasks: {
    where: { deletedAt: null },
    select: { id: true, title: true, status: true, blockingField: true, assignee: { select: { id: true, name: true } }, completionSummary: true },
    orderBy: { createdAt: 'asc' as const },
  },
} satisfies Prisma.TaskInclude;

const createTaskSchema = z.object({
  title: z.string().trim().min(2, 'כותרת המשימה היא שדה חובה'),
  description: z.string().trim().optional().nullable(),
  status: z.nativeEnum(TaskStatus).optional(),
  priority: z.nativeEnum(TaskPriority).optional(),
  dueDate: z.string().datetime().optional().nullable(),
  assigneeId: z.string().uuid().optional().nullable(),
  parentTaskId: z.string().uuid().optional().nullable(),
  blockingField: z.string().trim().optional().nullable(),
});

const updateTaskSchema = z.object({
  title: z.string().trim().min(2).optional(),
  description: z.string().trim().optional().nullable(),
  status: z.nativeEnum(TaskStatus).optional(),
  priority: z.nativeEnum(TaskPriority).optional(),
  dueDate: z.string().datetime().optional().nullable(),
  assigneeId: z.string().uuid().optional().nullable(),
});

const taskQuerySchema = z.object({
  status: z.nativeEnum(TaskStatus).optional(),
  priority: z.nativeEnum(TaskPriority).optional(),
  assigneeId: z.string().uuid().optional(),
  createdById: z.string().uuid().optional(),
  parentTaskId: z.string().uuid().optional(),
  search: z.string().optional(),
  dueFrom: z.string().optional(),
  dueTo: z.string().optional(),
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
router.get('/', requireApiKeyScope('read:tasks'), async (req, res, next) => {
  try {
    const query = taskQuerySchema.parse(req.query);
    const where: Prisma.TaskWhereInput = { deletedAt: null };
    if (query.status) where.status = query.status;
    if (query.priority) where.priority = query.priority;
    if (query.assigneeId) where.assigneeId = query.assigneeId;
    if (query.createdById) where.createdById = query.createdById;
    if (query.parentTaskId) where.parentTaskId = query.parentTaskId;
    if (query.search) {
      where.OR = [
        { title: { contains: query.search, mode: 'insensitive' } },
        { description: { contains: query.search, mode: 'insensitive' } },
      ];
    }
    if (query.dueFrom || query.dueTo) {
      where.dueDate = {};
      if (query.dueFrom) where.dueDate.gte = new Date(query.dueFrom);
      if (query.dueTo) where.dueDate.lte = new Date(query.dueTo);
    }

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
 * GET /tasks/users
 * List assignable users
 */
router.get('/users', requireApiKeyScope('read:tasks'), async (_req, res, next) => {
  try {
    const users = await prisma.user.findMany({
      where: { isActive: true },
      select: { id: true, name: true, email: true, role: true },
      orderBy: [{ role: 'asc' }, { name: 'asc' }],
    });
    sendSuccess(res, users);
  } catch (error) {
    next(error);
  }
});

/**
 * GET /tasks/:id
 * Get single task by ID
 */
router.get('/:id', requireApiKeyScope('read:tasks'), async (req, res, next) => {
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

    if (data.parentTaskId) {
      const parent = await prisma.task.findFirst({ where: { id: data.parentTaskId, deletedAt: null } });
      if (!parent) return res.status(400).json({ error: 'משימת ההורה לא נמצאה' });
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
        parentTaskId: data.parentTaskId || null,
        blockingField: data.blockingField || null,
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

/**
 * PATCH /tasks/:id
 * Update a task. API key: write:tasks. JWT: admin / manager / operations_manager.
 */
router.patch('/:id', requireScopeOrRole('write:tasks', TASK_WRITE_ROLES), async (req, res, next) => {
  try {
    const data = updateTaskSchema.parse(req.body);

    const existing = await prisma.task.findFirst({
      where: { id: req.params.id, deletedAt: null },
    });
    if (!existing) return res.status(404).json({ error: 'Task not found' });

    if (data.assigneeId) {
      const assignee = await prisma.user.findFirst({
        where: { id: data.assigneeId, isActive: true },
        select: { id: true },
      });
      if (!assignee) {
        return res.status(400).json({ error: 'המשתמש שהוקצה למשימה לא נמצא או אינו פעיל' });
      }
    }

    const isCompleting = data.status === 'completed' && existing.status !== 'completed';
    const isReopening = data.status && data.status !== 'completed' && existing.status === 'completed';

    const task = await prisma.task.update({
      where: { id: existing.id },
      data: {
        ...(data.title !== undefined && { title: data.title }),
        ...(data.description !== undefined && { description: data.description || null }),
        ...(data.status !== undefined && { status: data.status }),
        ...(data.priority !== undefined && { priority: data.priority }),
        ...(data.dueDate !== undefined && { dueDate: parseDate(data.dueDate) }),
        ...(data.assigneeId !== undefined && { assigneeId: data.assigneeId || null }),
        ...(isCompleting && { completedAt: new Date(), completedById: req.user!.userId }),
        ...(isReopening && { completedAt: null, completedById: null }),
      },
      include: taskInclude,
    });

    rebuildTaskReminders(task.id).catch((error) => {
      console.error('[Tasks/v1] failed to rebuild reminders:', error);
    });

    sendSuccess(res, task);
  } catch (error) {
    next(error);
  }
});

export { router as tasksRouter };
