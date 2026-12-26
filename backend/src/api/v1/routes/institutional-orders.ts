import { Router } from 'express';
import { z } from 'zod';
import { authenticate } from '../middleware/auth.js';
import { requireScopeOrRole } from '../middleware/scope-check.js';
import { validate, validateParams, validateQuery } from '../middleware/validate.js';
import { opsIdParamSchema, institutionalOrderQuerySchema } from '../validators/ops.js';
import { sendCreated, sendPaged, sendSuccess } from '../../../common/utils/response.js';
import {
  listInstitutionalOrders,
  getInstitutionalOrder,
  createInstitutionalOrder,
  updateInstitutionalOrder,
} from '../../../services/institutional-orders.service.js';
import {
  listOrderLines,
  createOrderLine,
  updateOrderLine,
  deleteOrderLine,
  getOrderUsage,
} from '../../../services/order-usage.js';

/**
 * Institutional orders (הזמנות מוסדיות) — v1 ops API.
 * Same business logic as /api/institutional-orders (services/institutional-orders.service.ts):
 * create requires branchId AND payingBodyId; update accepts partial payloads so legacy
 * rows stay editable.
 */
const router = Router();

router.use(authenticate);

const READ_ROLES = ['admin', 'manager', 'operations_manager'] as const;
const WRITE_ROLES = ['admin', 'manager'] as const; // internal route: managerOrAdmin

router.get(
  '/',
  requireScopeOrRole('read:institutional_orders', READ_ROLES),
  validateQuery(institutionalOrderQuerySchema),
  async (req, res, next) => {
    try {
      const q = req.query as any;
      const result = await listInstitutionalOrders({
        page: q.page,
        limit: q.limit,
        status: q.status,
        search: q.search,
        withCycles: q.withCycles,
        withRelevantCycles: q.withRelevantCycles,
        forBilling: q.forBilling,
      });
      sendPaged(res, result);
    } catch (error) {
      next(error);
    }
  }
);

router.get(
  '/:id',
  requireScopeOrRole('read:institutional_orders', READ_ROLES),
  validateParams(opsIdParamSchema),
  async (req, res, next) => {
    try {
      sendSuccess(res, await getInstitutionalOrder(req.params.id));
    } catch (error) {
      next(error);
    }
  }
);

router.post('/', requireScopeOrRole('write:institutional_orders', WRITE_ROLES), async (req, res, next) => {
  try {
    sendCreated(res, await createInstitutionalOrder(req.body, req));
  } catch (error) {
    next(error);
  }
});

router.put(
  '/:id',
  requireScopeOrRole('write:institutional_orders', WRITE_ROLES),
  validate({ params: opsIdParamSchema }),
  async (req, res, next) => {
    try {
      sendSuccess(res, await updateInstitutionalOrder(req.params.id, req.body, req));
    } catch (error) {
      next(error);
    }
  }
);

// ─── Order lines (billing units) ─────────────────────────────────────────────

const orderLineSchema = z.object({
  label: z.string().trim().min(1).max(60),
  unitMinutes: z.number().int().positive().optional().nullable(),
  unitPrice: z.number().nonnegative(),
  quantity: z.number().positive(),
  notes: z.string().optional().nullable(),
  sortOrder: z.number().int().optional(),
});

router.get(
  '/:id/lines',
  requireScopeOrRole('read:institutional_orders', READ_ROLES),
  validateParams(opsIdParamSchema),
  async (req, res, next) => {
    try {
      sendSuccess(res, await listOrderLines(req.params.id));
    } catch (error) {
      next(error);
    }
  }
);

router.post(
  '/:id/lines',
  requireScopeOrRole('write:institutional_orders', WRITE_ROLES),
  validateParams(opsIdParamSchema),
  async (req, res, next) => {
    try {
      const line = await createOrderLine(req.params.id, orderLineSchema.parse(req.body));
      sendCreated(res, line);
    } catch (error) {
      next(error);
    }
  }
);

router.put(
  '/:id/lines/:lineId',
  requireScopeOrRole('write:institutional_orders', WRITE_ROLES),
  async (req, res, next) => {
    try {
      const line = await updateOrderLine(req.params.id, req.params.lineId, orderLineSchema.partial().parse(req.body));
      sendSuccess(res, line);
    } catch (error) {
      next(error);
    }
  }
);

router.delete(
  '/:id/lines/:lineId',
  requireScopeOrRole('write:institutional_orders', WRITE_ROLES),
  async (req, res, next) => {
    try {
      await deleteOrderLine(req.params.id, req.params.lineId);
      res.status(204).send();
    } catch (error) {
      next(error);
    }
  }
);

// ─── Usage summary ───────────────────────────────────────────────────────────

router.get(
  '/:id/usage',
  requireScopeOrRole('read:institutional_orders', READ_ROLES),
  validateParams(opsIdParamSchema),
  async (req, res, next) => {
    try {
      sendSuccess(res, await getOrderUsage(req.params.id));
    } catch (error) {
      next(error);
    }
  }
);

export { router as institutionalOrdersRouter };
