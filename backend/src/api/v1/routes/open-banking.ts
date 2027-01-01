import { Router } from 'express';
import { z } from 'zod';
import { authenticate } from '../middleware/auth.js';
import { requireScopeOrRole } from '../middleware/scope-check.js';
import { validate } from '../middleware/validate.js';
import { sendSuccess } from '../../../common/utils/response.js';
import {
  syncAccounts,
  syncTransactions,
  listAccounts,
  listTransactions,
  getSummary,
  runReconciliation,
  applySuggestions,
} from '../../../services/open-banking.js';

const router = Router();
router.use(authenticate);

const WRITE_ROLES = ['admin'] as const;
const READ_ROLES = ['admin', 'manager'] as const;

// ── Sync endpoints (agent-only) ───────────────────────────────────────────────

const syncAccountsSchema = z.object({
  accounts: z.array(z.object({
    externalId: z.string(),
    brand: z.string(),
    currency: z.string().default('ILS'),
    iban: z.string().optional(),
    accountName: z.string().optional(),
    consentId: z.string().optional(),
    consentStatus: z.string().optional(),
    balances: z.array(z.object({
      type: z.string(),
      amount: z.number(),
      creditLimitIncluded: z.boolean(),
      referenceDate: z.string(),
    })).optional(),
  })),
});

router.post(
  '/sync/accounts',
  requireScopeOrRole('write:open_banking', WRITE_ROLES),
  validate(syncAccountsSchema),
  async (req, res, next) => {
    try {
      const { accounts } = req.body;
      const result = await syncAccounts(accounts);
      sendSuccess(res, { synced: result.length });
    } catch (e) { next(e); }
  },
);

const syncTransactionsSchema = z.object({
  transactions: z.array(z.object({
    externalId: z.string(),
    bankAccountExternalId: z.string(),
    amount: z.number(),
    type: z.enum(['credit', 'debt']),
    currency: z.string().default('ILS'),
    bookingStatus: z.string(),
    status: z.number(),
    classification: z.number().optional(),
    valueDate: z.string(),
    bookingDate: z.string().optional(),
    description: z.string().optional(),
    counterpartyName: z.string().optional(),
    counterpartyIban: z.string().optional(),
    documentId: z.string().optional(),
  })),
});

router.post(
  '/sync/transactions',
  requireScopeOrRole('write:open_banking', WRITE_ROLES),
  validate(syncTransactionsSchema),
  async (req, res, next) => {
    try {
      const result = await syncTransactions(req.body.transactions);
      sendSuccess(res, result);
    } catch (e) { next(e); }
  },
);

// ── Read endpoints ────────────────────────────────────────────────────────────

router.get(
  '/summary',
  requireScopeOrRole('read:open_banking', READ_ROLES),
  async (_req, res, next) => {
    try { sendSuccess(res, await getSummary()); } catch (e) { next(e); }
  },
);

router.get(
  '/accounts',
  requireScopeOrRole('read:open_banking', READ_ROLES),
  async (_req, res, next) => {
    try { sendSuccess(res, await listAccounts()); } catch (e) { next(e); }
  },
);

router.get(
  '/transactions',
  requireScopeOrRole('read:open_banking', READ_ROLES),
  async (req, res, next) => {
    try {
      const filters = {
        from: req.query.from as string | undefined,
        to: req.query.to as string | undefined,
        type: req.query.type as 'credit' | 'debt' | undefined,
        bookingStatus: req.query.bookingStatus as string | undefined,
        search: req.query.search as string | undefined,
        matched: req.query.matched as 'yes' | 'no' | 'all' | undefined,
        page: req.query.page ? Number(req.query.page) : undefined,
        pageSize: req.query.pageSize ? Number(req.query.pageSize) : undefined,
      };
      sendSuccess(res, await listTransactions(filters));
    } catch (e) { next(e); }
  },
);

router.get(
  '/reconciliation',
  requireScopeOrRole('read:open_banking', READ_ROLES),
  async (_req, res, next) => {
    try { sendSuccess(res, await runReconciliation()); } catch (e) { next(e); }
  },
);

router.post(
  '/apply-suggestions',
  requireScopeOrRole('write:open_banking', WRITE_ROLES),
  async (req, res, next) => {
    try { sendSuccess(res, await applySuggestions(req.body.suggestions)); } catch (e) { next(e); }
  },
);

export { router as openBankingRouter };
