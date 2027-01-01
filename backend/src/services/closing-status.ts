import { Prisma } from '@prisma/client';
import { prisma } from '../utils/prisma.js';
import { billingPeriodChargedGross, billingPeriodOutstandingGross } from './billing.js';

export type StationStatus = 'ok' | 'pending' | 'anomaly';
export type ClosingStatus = 'closed' | 'pending' | 'anomaly';

export interface ControlStation {
  key: string;
  label: string;
  status: StationStatus;
  evidence?: string;
  explanation?: string;
}

export interface ClosingResult {
  billingPeriodId: string;
  closingStatus: ClosingStatus;
  stations: ControlStation[];
  summary: {
    orderName: string;
    monthLabel: string;
    cycleCount: number;
    meetingCount: number;
    completedMeetings: number;
    postponedOrCancelled: number;
    netAmount: number;
    grossAmount: number;
    paidAmount: number;
    outstanding: number;
    proformaNumber: number | null;
    taxInvoiceNumber: number | null;
    bankTransactionCount: number;
    bankTransactionTotal: number;
  };
}

export interface DashboardRow {
  billingPeriodId: string;
  orderName: string;
  branchName: string;
  monthStart: string;
  status: string;
  closingStatus: ClosingStatus;
  cycleCount: number;
  completedMeetings: number;
  netAmount: number;
  grossAmount: number;
  paidAmount: number;
  outstanding: number;
  proformaNumber: number | null;
  taxInvoiceNumber: number | null;
  stations: ControlStation[];
}

export interface DashboardSummary {
  totalGross: number;
  totalPaid: number;
  totalOutstanding: number;
  unmatchedCredits: number;
  closedCount: number;
  pendingCount: number;
  anomalyCount: number;
  totalCount: number;
}

function monthLabel(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export async function computeClosingStatus(billingPeriodId: string): Promise<ClosingResult> {
  const period = await prisma.billingPeriod.findUnique({
    where: { id: billingPeriodId },
    include: {
      institutionalOrder: { select: { id: true, orderName: true, pricePerMeeting: true, billingMode: true } },
      lines: { orderBy: { sortOrder: 'asc' } },
      payments: true,
    },
  });
  if (!period) throw new Error('Billing period not found');

  const monthStart = period.monthStart;
  const monthEnd = new Date(monthStart);
  monthEnd.setMonth(monthEnd.getMonth() + 1);

  const cycles = await prisma.cycle.findMany({
    where: { institutionalOrderId: period.institutionalOrderId, deletedAt: null },
    select: { id: true, name: true },
  });

  const meetings = await prisma.meeting.findMany({
    where: {
      cycleId: { in: cycles.map((c) => c.id) },
      scheduledDate: { gte: monthStart, lt: monthEnd },
    },
    select: { id: true, status: true, cycleId: true },
  });

  const finalStatuses = new Set(['completed', 'postponed', 'cancelled']);
  const completedMeetings = meetings.filter((m) => m.status === 'completed');
  const postponedOrCancelled = meetings.filter((m) => m.status === 'postponed' || m.status === 'cancelled');
  const unresolved = meetings.filter((m) => !finalStatuses.has(m.status));

  const bankTxs = await prisma.bankTransaction.findMany({
    where: { billingPeriodId },
    select: { id: true, amount: true, counterpartyName: true, valueDate: true },
  });

  const netAmount = round2(Number(period.totalAmount ?? 0));
  const grossAmount = round2(billingPeriodChargedGross(period));
  const paidAmount = round2(Number(period.paidAmount ?? 0));
  const outstanding = round2(billingPeriodOutstandingGross(period));
  const bankTotal = round2(bankTxs.reduce((s, t) => s + Number(t.amount), 0));

  const stations: ControlStation[] = [];

  // Station 1: Activity verified
  const allResolved = unresolved.length === 0;
  const hasCompletedMeetings = completedMeetings.length > 0;
  if (allResolved && hasCompletedMeetings) {
    stations.push({
      key: 'activity',
      label: 'פעילות אומתה',
      status: 'ok',
      evidence: `${completedMeetings.length} מפגשים הושלמו, ${postponedOrCancelled.length} בוטלו/נדחו`,
    });
  } else if (unresolved.length > 0) {
    stations.push({
      key: 'activity',
      label: 'פעילות אומתה',
      status: 'pending',
      explanation: `${unresolved.length} מפגשים ללא סטטוס סופי`,
    });
  } else {
    stations.push({
      key: 'activity',
      label: 'פעילות אומתה',
      status: meetings.length === 0 ? 'pending' : 'ok',
      explanation: meetings.length === 0 ? 'אין מפגשים בחודש זה' : undefined,
      evidence: meetings.length > 0 ? `${completedMeetings.length} הושלמו` : undefined,
    });
  }

  // Station 2: Billing amount verified
  const lineTotal = round2(period.lines.reduce((s, l) => s + Number(l.total), 0));
  const amountMatches = Math.abs(lineTotal - netAmount) < 0.02;
  if (period.lines.length > 0 && amountMatches && netAmount > 0) {
    stations.push({
      key: 'billing',
      label: 'סכום החיוב אומת',
      status: 'ok',
      evidence: `₪${netAmount.toLocaleString()} נטו (₪${grossAmount.toLocaleString()} כולל מע״מ), ${period.lines.length} שורות`,
    });
  } else if (period.lines.length === 0) {
    stations.push({
      key: 'billing',
      label: 'סכום החיוב אומת',
      status: 'pending',
      explanation: 'אין שורות חיוב ברשומה',
    });
  } else {
    stations.push({
      key: 'billing',
      label: 'סכום החיוב אומת',
      status: 'anomaly',
      explanation: `סכום השורות (₪${lineTotal}) לא תואם לסכום הרשומה (₪${netAmount})`,
    });
  }

  // Station 3: Billing document linked
  if (period.morningDocId && period.morningDocNumber) {
    stations.push({
      key: 'document',
      label: 'מסמך חיוב מקושר',
      status: 'ok',
      evidence: `חשבון עסקה ${period.morningDocNumber}`,
    });
  } else if (period.status === 'issued') {
    stations.push({
      key: 'document',
      label: 'מסמך חיוב מקושר',
      status: 'ok',
      evidence: `סטטוס issued, מסמך ${period.morningDocNumber ?? 'ידני'}`,
    });
  } else {
    stations.push({
      key: 'document',
      label: 'מסמך חיוב מקושר',
      status: 'pending',
      explanation: 'לא קושר חשבון עסקה',
    });
  }

  // Station 4: Payment verified and matched
  if (paidAmount > 0 && Math.abs(paidAmount - grossAmount) < 1) {
    stations.push({
      key: 'payment',
      label: 'תשלום אומת והותאם',
      status: 'ok',
      evidence: `₪${paidAmount.toLocaleString()} התקבלו${bankTxs.length > 0 ? `, ${bankTxs.length} תנועות בנק מקושרות` : ''}`,
    });
  } else if (paidAmount > 0 && paidAmount < grossAmount) {
    stations.push({
      key: 'payment',
      label: 'תשלום אומת והותאם',
      status: 'pending',
      explanation: `תשלום חלקי: ₪${paidAmount.toLocaleString()} מתוך ₪${grossAmount.toLocaleString()}, יתרה ₪${outstanding.toLocaleString()}`,
    });
  } else if (paidAmount > grossAmount + 1) {
    stations.push({
      key: 'payment',
      label: 'תשלום אומת והותאם',
      status: 'anomaly',
      explanation: `תשלום עודף: ₪${paidAmount.toLocaleString()} מתוך ₪${grossAmount.toLocaleString()}`,
    });
  } else if (bankTxs.length > 0 && paidAmount === 0) {
    stations.push({
      key: 'payment',
      label: 'תשלום אומת והותאם',
      status: 'pending',
      explanation: `${bankTxs.length} תנועות מקושרות (₪${bankTotal.toLocaleString()}) אך לא נרשם תשלום`,
    });
  } else {
    stations.push({
      key: 'payment',
      label: 'תשלום אומת והותאם',
      status: 'pending',
      explanation: 'לא נרשם תשלום',
    });
  }

  // Station 5: Final accounting document
  if (period.taxInvoiceId && period.taxInvoiceNumber) {
    const typeLabel = period.taxInvoiceType === 320 ? 'חשבונית מס-קבלה' : period.taxInvoiceType === 305 ? 'חשבונית מס' : 'מסמך חשבונאי';
    stations.push({
      key: 'final_document',
      label: 'מסמך חשבונאי סופי',
      status: 'ok',
      evidence: `${typeLabel} ${period.taxInvoiceNumber}`,
    });
  } else if (period.taxInvoiceType === 305 && !period.payments?.length) {
    stations.push({
      key: 'final_document',
      label: 'מסמך חשבונאי סופי',
      status: 'pending',
      explanation: 'חשבונית מס 305 קיימת, ממתין לקבלה',
    });
  } else {
    stations.push({
      key: 'final_document',
      label: 'מסמך חשבונאי סופי',
      status: period.paymentStatus === 'paid' ? 'pending' : 'pending',
      explanation: 'לא קושר מסמך חשבונאי סופי',
    });
  }

  const allOk = stations.every((s) => s.status === 'ok');
  const hasAnomaly = stations.some((s) => s.status === 'anomaly');
  const closingStatus: ClosingStatus = allOk ? 'closed' : hasAnomaly ? 'anomaly' : 'pending';

  return {
    billingPeriodId,
    closingStatus,
    stations,
    summary: {
      orderName: period.institutionalOrder?.orderName ?? '',
      monthLabel: monthLabel(monthStart),
      cycleCount: cycles.length,
      meetingCount: meetings.length,
      completedMeetings: completedMeetings.length,
      postponedOrCancelled: postponedOrCancelled.length,
      netAmount,
      grossAmount,
      paidAmount,
      outstanding,
      proformaNumber: period.morningDocNumber,
      taxInvoiceNumber: period.taxInvoiceNumber,
      bankTransactionCount: bankTxs.length,
      bankTransactionTotal: bankTotal,
    },
  };
}

export async function getClosingDashboard(filters: {
  month?: string;
  institutionalOrderId?: string;
  status?: ClosingStatus;
  page?: number;
  pageSize?: number;
}): Promise<{ rows: DashboardRow[]; summary: DashboardSummary; total: number }> {
  const page = filters.page ?? 1;
  const pageSize = Math.min(filters.pageSize ?? 50, 200);

  const where: Prisma.BillingPeriodWhereInput = {};
  if (filters.month) {
    const [y, m] = filters.month.split('-').map(Number);
    const start = new Date(y, m - 1, 1);
    where.monthStart = start;
  }
  if (filters.institutionalOrderId) {
    where.institutionalOrderId = filters.institutionalOrderId;
  }

  const [periods, total] = await Promise.all([
    prisma.billingPeriod.findMany({
      where,
      include: {
        institutionalOrder: {
          select: {
            orderName: true,
            branch: { select: { name: true } },
          },
        },
        lines: { select: { total: true } },
        payments: { select: { amount: true } },
      },
      orderBy: [{ monthStart: 'desc' }, { createdAt: 'desc' }],
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.billingPeriod.count({ where }),
  ]);

  const rows: DashboardRow[] = [];
  let totalGross = 0;
  let totalPaid = 0;
  let closedCount = 0;
  let pendingCount = 0;
  let anomalyCount = 0;

  for (const period of periods) {
    const result = await computeClosingStatus(period.id);
    const gross = result.summary.grossAmount;
    const paid = result.summary.paidAmount;

    totalGross += gross;
    totalPaid += paid;
    if (result.closingStatus === 'closed') closedCount++;
    else if (result.closingStatus === 'anomaly') anomalyCount++;
    else pendingCount++;

    if (filters.status && result.closingStatus !== filters.status) continue;

    rows.push({
      billingPeriodId: period.id,
      orderName: period.institutionalOrder?.orderName ?? '',
      branchName: period.institutionalOrder?.branch?.name ?? '',
      monthStart: monthLabel(period.monthStart),
      status: period.status,
      closingStatus: result.closingStatus,
      cycleCount: result.summary.cycleCount,
      completedMeetings: result.summary.completedMeetings,
      netAmount: result.summary.netAmount,
      grossAmount: gross,
      paidAmount: paid,
      outstanding: result.summary.outstanding,
      proformaNumber: period.morningDocNumber,
      taxInvoiceNumber: period.taxInvoiceNumber,
      stations: result.stations,
    });
  }

  const unmatchedCredits = await prisma.bankTransaction.count({
    where: { type: 'credit', billingPeriodId: null },
  });

  return {
    rows,
    summary: {
      totalGross: round2(totalGross),
      totalPaid: round2(totalPaid),
      totalOutstanding: round2(totalGross - totalPaid),
      unmatchedCredits,
      closedCount,
      pendingCount,
      anomalyCount,
      totalCount: total,
    },
    total,
  };
}
