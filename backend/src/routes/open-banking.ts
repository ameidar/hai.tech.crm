import { Router } from 'express';
import { z } from 'zod';
import { authenticate, managerOrAdmin } from '../middleware/auth.js';
import { AppError } from '../middleware/errorHandler.js';
import {
  listAccounts,
  listTransactions,
  getSummary,
  runReconciliation,
  applyMatch,
  applySuggestions,
} from '../services/open-banking.js';

export const openBankingRouter = Router();
openBankingRouter.use(authenticate, managerOrAdmin);

openBankingRouter.get('/summary', async (_req, res, next) => {
  try {
    res.json(await getSummary());
  } catch (e) { next(e); }
});

openBankingRouter.get('/accounts', async (_req, res, next) => {
  try {
    res.json(await listAccounts());
  } catch (e) { next(e); }
});

openBankingRouter.get('/transactions', async (req, res, next) => {
  try {
    const filters = {
      from: req.query.from as string | undefined,
      to: req.query.to as string | undefined,
      type: req.query.type as 'credit' | 'debt' | undefined,
      bookingStatus: req.query.bookingStatus as string | undefined,
      minAmount: req.query.minAmount ? Number(req.query.minAmount) : undefined,
      maxAmount: req.query.maxAmount ? Number(req.query.maxAmount) : undefined,
      search: req.query.search as string | undefined,
      matched: req.query.matched as 'yes' | 'no' | 'all' | undefined,
      page: req.query.page ? Number(req.query.page) : undefined,
      pageSize: req.query.pageSize ? Number(req.query.pageSize) : undefined,
    };
    res.json(await listTransactions(filters));
  } catch (e) { next(e); }
});

openBankingRouter.get('/reconciliation', async (_req, res, next) => {
  try {
    res.json(await runReconciliation());
  } catch (e) { next(e); }
});

const matchSchema = z.object({
  transactionId: z.string().uuid(),
  billingPeriodId: z.string().uuid(),
});

openBankingRouter.post('/match', async (req, res, next) => {
  try {
    const body = matchSchema.parse(req.body);
    const result = await applyMatch(body.transactionId, body.billingPeriodId, (req as any).user.userId);
    res.json(result);
  } catch (e) { next(e); }
});

const applySuggestionsSchema = z.object({
  suggestions: z.array(z.object({
    transactionId: z.string().uuid(),
    billingPeriodId: z.string().uuid(),
  })),
});

openBankingRouter.post('/apply-suggestions', async (req, res, next) => {
  try {
    const body = applySuggestionsSchema.parse(req.body);
    res.json(await applySuggestions(body.suggestions as Array<{ transactionId: string; billingPeriodId: string }>));
  } catch (e) { next(e); }
});
