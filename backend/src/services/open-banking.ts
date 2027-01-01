import { prisma } from '../utils/prisma.js';
import { Prisma } from '@prisma/client';

// ── Types for agent sync payload ──────────────────────────────────────────────

export interface SyncAccountPayload {
  externalId: string;
  brand: string;
  currency: string;
  iban?: string;
  accountName?: string;
  consentId?: string;
  consentStatus?: string;
  balances?: Array<{
    type: string;
    amount: number;
    creditLimitIncluded: boolean;
    referenceDate: string;
  }>;
}

export interface SyncTransactionPayload {
  externalId: string;
  bankAccountExternalId: string;
  amount: number;
  type: 'credit' | 'debt';
  currency: string;
  bookingStatus: string;
  status: number;
  classification?: number;
  valueDate: string;
  bookingDate?: string;
  description?: string;
  counterpartyName?: string;
  counterpartyIban?: string;
  documentId?: string;
}

// ── Sync: upsert accounts + transactions from agent ───────────────────────────

export async function syncAccounts(accounts: SyncAccountPayload[]) {
  const results = [];
  for (const a of accounts) {
    const closingBooked = a.balances?.find((b) => b.type === 'closingBooked');
    const interimAvailable = a.balances?.find((b) => b.type === 'interimAvailable');
    const forwardAvailable = a.balances?.find((b) => b.type === 'forwardAvailable');
    const creditLimit =
      forwardAvailable && closingBooked
        ? forwardAvailable.amount - closingBooked.amount
        : undefined;

    const data = {
      brand: a.brand,
      currency: a.currency,
      iban: a.iban ?? null,
      accountName: a.accountName ?? null,
      consentId: a.consentId ?? null,
      consentStatus: a.consentStatus ?? null,
      closingBooked: closingBooked ? new Prisma.Decimal(closingBooked.amount) : null,
      interimAvailable: interimAvailable ? new Prisma.Decimal(interimAvailable.amount) : null,
      forwardAvailable: forwardAvailable ? new Prisma.Decimal(forwardAvailable.amount) : null,
      creditLimit: creditLimit != null ? new Prisma.Decimal(creditLimit) : null,
      balanceDate: closingBooked?.referenceDate ? new Date(closingBooked.referenceDate) : null,
      lastSyncAt: new Date(),
    };

    const row = await prisma.bankAccount.upsert({
      where: { externalId: a.externalId },
      create: { externalId: a.externalId, ...data },
      update: data,
    });
    results.push(row);
  }
  return results;
}

export async function syncTransactions(transactions: SyncTransactionPayload[]) {
  const accountMap = new Map<string, string>();
  let upserted = 0;

  for (const t of transactions) {
    let accountId = accountMap.get(t.bankAccountExternalId);
    if (!accountId) {
      const acct = await prisma.bankAccount.findUnique({
        where: { externalId: t.bankAccountExternalId },
        select: { id: true },
      });
      if (!acct) continue;
      accountId = acct.id;
      accountMap.set(t.bankAccountExternalId, accountId);
    }

    const data = {
      bankAccountId: accountId,
      amount: new Prisma.Decimal(t.amount),
      type: t.type,
      currency: t.currency,
      bookingStatus: t.bookingStatus,
      status: t.status,
      classification: t.classification ?? 0,
      valueDate: new Date(t.valueDate),
      bookingDate: t.bookingDate ? new Date(t.bookingDate) : null,
      description: t.description ?? null,
      counterpartyName: t.counterpartyName ?? null,
      counterpartyIban: t.counterpartyIban ?? null,
      documentId: t.documentId ?? null,
    };

    await prisma.bankTransaction.upsert({
      where: { externalId: t.externalId },
      create: { externalId: t.externalId, ...data },
      update: data,
    });
    upserted++;
  }

  return { upserted };
}

// ── Read: accounts with balances ──────────────────────────────────────────────

export async function listAccounts() {
  return prisma.bankAccount.findMany({
    orderBy: { brand: 'asc' },
  });
}

// ── Read: transactions with filters ───────────────────────────────────────────

export interface TransactionFilters {
  from?: string;
  to?: string;
  type?: 'credit' | 'debt';
  bookingStatus?: string;
  minAmount?: number;
  maxAmount?: number;
  search?: string;
  matched?: 'yes' | 'no' | 'all';
  page?: number;
  pageSize?: number;
}

export async function listTransactions(filters: TransactionFilters) {
  const where: Prisma.BankTransactionWhereInput = {};
  const page = filters.page ?? 1;
  const pageSize = Math.min(filters.pageSize ?? 50, 200);

  if (filters.from) where.valueDate = { ...(where.valueDate as any), gte: new Date(filters.from) };
  if (filters.to) where.valueDate = { ...(where.valueDate as any), lte: new Date(filters.to) };
  if (filters.type) where.type = filters.type;
  if (filters.bookingStatus) where.bookingStatus = filters.bookingStatus;
  if (filters.minAmount != null) where.amount = { ...(where.amount as any), gte: filters.minAmount };
  if (filters.maxAmount != null) where.amount = { ...(where.amount as any), lte: filters.maxAmount };
  if (filters.search) {
    where.OR = [
      { counterpartyName: { contains: filters.search, mode: 'insensitive' } },
      { description: { contains: filters.search, mode: 'insensitive' } },
    ];
  }
  if (filters.matched === 'yes') where.billingPeriodId = { not: null };
  if (filters.matched === 'no') where.billingPeriodId = null;

  const [rows, total] = await Promise.all([
    prisma.bankTransaction.findMany({
      where,
      include: {
        bankAccount: { select: { brand: true, iban: true } },
        billingPeriod: {
          select: {
            id: true,
            morningDocNumber: true,
            totalAmount: true,
            monthStart: true,
            institutionalOrder: { select: { orderName: true } },
          },
        },
      },
      orderBy: { valueDate: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.bankTransaction.count({ where }),
  ]);

  return { rows, total, page, pageSize, pages: Math.ceil(total / pageSize) };
}

// ── Reconciliation: auto-match via documentId ─────────────────────────────────

export async function runReconciliation() {
  const unmatched = await prisma.bankTransaction.findMany({
    where: {
      documentId: { not: null },
      billingPeriodId: null,
      type: 'credit',
    },
  });

  let matched = 0;
  const suggestions: Array<{
    transactionId: string;
    billingPeriodId: string;
    orderName: string;
    confidence: string;
  }> = [];

  for (const tx of unmatched) {
    if (!tx.documentId) continue;

    const bp = await prisma.billingPeriod.findFirst({
      where: {
        OR: [
          { morningDocId: tx.documentId },
          { taxInvoiceId: tx.documentId },
        ],
      },
      include: { institutionalOrder: { select: { orderName: true } } },
    });

    if (bp) {
      suggestions.push({
        transactionId: tx.id,
        billingPeriodId: bp.id,
        orderName: bp.institutionalOrder.orderName ?? '',
        confidence: 'auto',
      });
      matched++;
    }
  }

  // Also check BillingPayment morning receipt links
  const unmatchedWithDoc = unmatched.filter(
    (tx) => tx.documentId && !suggestions.find((s) => s.transactionId === tx.id),
  );
  for (const tx of unmatchedWithDoc) {
    const payment = await prisma.billingPayment.findFirst({
      where: { morningReceiptId: tx.documentId! },
      include: {
        billingPeriod: {
          include: { institutionalOrder: { select: { orderName: true } } },
        },
      },
    });

    if (payment?.billingPeriod) {
      suggestions.push({
        transactionId: tx.id,
        billingPeriodId: payment.billingPeriod.id,
        orderName: payment.billingPeriod.institutionalOrder.orderName ?? '',
        confidence: 'auto',
      });
      matched++;
    }
  }

  return { scanned: unmatched.length, matched, suggestions };
}

export async function applyMatch(transactionId: string, billingPeriodId: string, userId: string) {
  return prisma.bankTransaction.update({
    where: { id: transactionId },
    data: {
      billingPeriodId,
      matchConfidence: 'manual',
      matchedAt: new Date(),
      matchedById: userId,
    },
  });
}

export async function applySuggestions(
  suggestions: Array<{ transactionId: string; billingPeriodId: string }>,
) {
  let applied = 0;
  for (const s of suggestions) {
    await prisma.bankTransaction.update({
      where: { id: s.transactionId },
      data: {
        billingPeriodId: s.billingPeriodId,
        matchConfidence: 'auto',
        matchedAt: new Date(),
      },
    });
    applied++;
  }
  return { applied };
}

// ── Summary stats ─────────────────────────────────────────────────────────────

export async function getSummary() {
  const [accounts, txCount, unmatchedCredit, matchedCredit] = await Promise.all([
    prisma.bankAccount.findMany({ select: { id: true, brand: true, closingBooked: true, lastSyncAt: true } }),
    prisma.bankTransaction.count(),
    prisma.bankTransaction.count({ where: { type: 'credit', billingPeriodId: null } }),
    prisma.bankTransaction.count({ where: { type: 'credit', billingPeriodId: { not: null } } }),
  ]);
  return { accounts, txCount, unmatchedCredit, matchedCredit };
}
