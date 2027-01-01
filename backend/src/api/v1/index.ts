import { Router } from 'express';
import { requestIdMiddleware, httpLogger, apiErrorHandler } from './middleware/index.js';
import { rateLimit } from './middleware/rate-limit.js';
import { auditMiddleware } from './middleware/audit.js';
import { healthRouter } from './routes/health.js';
import { authRouter } from './routes/auth.js';
import { customersRouter } from './routes/customers.js';
import { studentsRouter } from './routes/students.js';
import { coursesRouter } from './routes/courses.js';
import { branchesRouter } from './routes/branches.js';
import { instructorsRouter } from './routes/instructors.js';
import { cyclesRouter } from './routes/cycles.js';
import { meetingsRouter } from './routes/meetings.js';
import { registrationsRouter } from './routes/registrations.js';
import { attendanceRouter } from './routes/attendance.js';
import apiKeysRouter from './routes/api-keys.js';
import webhooksRouter from './routes/webhooks.js';
import reportsRouter from './routes/reports.js';
import auditLogsRouter from './routes/audit-logs.js';
import docsRouter from './routes/docs.js';
import { leadsRouter } from './routes/leads.js';
import { institutionalOrdersRouter } from './routes/institutional-orders.js';
import { payingBodiesRouter } from './routes/paying-bodies.js';
import { botConfigRouter } from './routes/bot-config.js';
import { tasksRouter } from './routes/tasks.js';
import { openBankingRouter } from './routes/open-banking.js';
import { closingDashboardRouter } from './routes/closing-dashboard.js';

/**
 * API v1 Router
 * 
 * This is the main entry point for API v1.
 * All routes are prefixed with /api/v1
 */
const router = Router();

// =============================================================================
// Middleware (applied to all v1 routes)
// =============================================================================

// Generate unique request ID for each request
router.use(requestIdMiddleware);

// HTTP request/response logging with correlation ID
router.use(httpLogger);

// Rate limiting: anonymous traffic per IP here; credentialed traffic per API key / user
// right after authentication (see middleware/auth.ts + rate-limit.ts).
router.use(rateLimit);

// Audit logging for mutations
router.use(auditMiddleware);

// =============================================================================
// Routes
// =============================================================================

// Health checks (public)
router.use('/health', healthRouter);

// API Documentation (public)
router.use('/docs', docsRouter);

// Authentication (public + protected)
router.use('/auth', authRouter);

// Core CRUD endpoints (protected)
router.use('/customers', customersRouter);
router.use('/students', studentsRouter);
router.use('/courses', coursesRouter);
router.use('/branches', branchesRouter);
router.use('/instructors', instructorsRouter);
router.use('/cycles', cyclesRouter);
router.use('/meetings', meetingsRouter);
router.use('/registrations', registrationsRouter);
router.use('/attendance', attendanceRouter);
router.use('/leads', leadsRouter);

// Security & Admin endpoints (protected, admin only)
router.use('/api-keys', apiKeysRouter);
router.use('/webhooks', webhooksRouter);
router.use('/reports', reportsRouter);
router.use('/audit-logs', auditLogsRouter);

// Ops/admin endpoints (v1.62.0) — machine-identity (API key) friendly, scope-gated
router.use('/institutional-orders', institutionalOrdersRouter);
router.use('/paying-bodies', payingBodiesRouter);
router.use('/bot-config', botConfigRouter);
router.use('/tasks', tasksRouter);
router.use('/open-banking', openBankingRouter);
router.use('/closing-dashboard', closingDashboardRouter);

// =============================================================================
// Error Handler (must be last)
// =============================================================================
router.use(apiErrorHandler);

export { router as apiV1Router };
