import { Router } from 'express';
import { authenticate } from '../middleware/auth.js';
import { requireScopeOrRole } from '../middleware/scope-check.js';
import { sendSuccess } from '../../../common/utils/response.js';
import { computeClosingStatus, getClosingDashboard, type ClosingStatus } from '../../../services/closing-status.js';

const router = Router();
router.use(authenticate);

const READ_ROLES = ['admin', 'manager'] as const;

router.get(
  '/',
  requireScopeOrRole('read:institutional_orders', READ_ROLES),
  requireScopeOrRole('read:open_banking', READ_ROLES),
  async (req, res, next) => {
    try {
      const filters = {
        month: req.query.month as string | undefined,
        institutionalOrderId: req.query.institutionalOrderId as string | undefined,
        status: req.query.status as ClosingStatus | undefined,
        page: req.query.page ? Number(req.query.page) : undefined,
        pageSize: req.query.pageSize ? Number(req.query.pageSize) : undefined,
      };
      sendSuccess(res, await getClosingDashboard(filters));
    } catch (e) { next(e); }
  },
);

router.get(
  '/:billingPeriodId',
  requireScopeOrRole('read:institutional_orders', READ_ROLES),
  requireScopeOrRole('read:open_banking', READ_ROLES),
  async (req, res, next) => {
    try {
      sendSuccess(res, await computeClosingStatus(req.params.billingPeriodId));
    } catch (e) { next(e); }
  },
);

export { router as closingDashboardRouter };
