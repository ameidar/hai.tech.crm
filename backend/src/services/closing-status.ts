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
      payments: {
        select: { id: true, amount: true, morningReceiptId: true, morningReceiptNumber: true },
      },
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
    select: { id: true, amount: true, counterpartyName: true, valueDate: true, bookingStatus: true },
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

  // Station 2: Billing amount verified — lines exist, sum is consistent, and period is issued
  const lineTotal = round2(period.lines.reduce((s, l) => s + Number(l.total), 0));
  const amountMatches = Math.abs(lineTotal - netAmount) < 0.02;
  if (period.lines.length === 0) {
    stations.push({
      key: 'billing',
      label: 'סכום החיוב אומת',
      status: 'pending',
      explanation: 'אין שורות חיוב ברשומה',
    });
  } else if (!amountMatches) {
    stations.push({
      key: 'billing',
      label: 'סכום החיוב אומת',
      status: 'anomaly',
      explanation: `סכום השורות (₪${lineTotal}) לא תואם לסכום הרשומה (₪${netAmount})`,
    });
  } else if (period.status === 'draft') {
    stations.push({
      key: 'billing',
      label: 'סכום החיוב אומת',
      status: 'pending',
      explanation: `טיוטה — החיוב טרם אושר/הונפק (₪${netAmount.toLocaleString()} נטו)`,
    });
  } else if (period.status === 'cancelled') {
    stations.push({
      key: 'billing',
      label: 'סכום החיוב אומת',
      status: 'anomaly',
      explanation: 'תקופת החיוב בוטלה',
    });
  } else if (netAmount > 0) {
    stations.push({
      key: 'billing',
      label: 'סכום החיוב אומת',
      status: 'ok',
      evidence: `₪${netAmount.toLocaleString()} נטו (₪${grossAmount.toLocaleString()} כולל מע״מ), ${period.lines.length} שורות — הונפק`,
    });
  } else {
    stations.push({
      key: 'billing',
      label: 'סכום החיוב אומת',
      status: 'pending',
      explanation: 'סכום החיוב אפס',
    });
  }

  // Station 3: Billing document linked — require both Morning doc id AND number
  if (period.morningDocId && period.morningDocNumber) {
    stations.push({
      key: 'document',
      label: 'מסמך חיוב מקושר',
      status: 'ok',
      evidence: `חשבון עסקה ${period.morningDocNumber}`,
    });
  } else {
    stations.push({
      key: 'document',
      label: 'מסמך חיוב מקושר',
      status: 'pending',
      explanation: period.morningDocId
        ? 'מזהה מסמך קיים אך חסר מספר מסמך'
        : 'לא קושר חשבון עסקה',
    });
  }

  // Station 4: Payment verified and matched — require evidence, bank verification, no double counting
  const payments = period.payments ?? [];
  const paymentSum = round2(payments.reduce((s, p) => s + Number(p.amount), 0));
  const hasBankTxs = bankTxs.length > 0;
  const bankBooked = bankTxs.filter((t) => t.bookingStatus === 'booked');
  const bankBookedTotal = round2(bankBooked.reduce((s, t) => s + Number(t.amount), 0));

  if (payments.length === 0 && !hasBankTxs) {
    stations.push({
      key: 'payment',
      label: 'תשלום אומת והותאם',
      status: 'pending',
      explanation: 'לא נרשם תשלום',
    });
  } else if (payments.length > 0 && Math.abs(paymentSum - paidAmount) > 1) {
    stations.push({
      key: 'payment',
      label: 'תשלום אומת והותאם',
      status: 'anomaly',
      explanation: `סכום רשומות תשלום (₪${paymentSum.toLocaleString()}) לא תואם paidAmount (₪${paidAmount.toLocaleString()}) — ספירה כפולה?`,
    });
  } else if (paidAmount > grossAmount + 1) {
    stations.push({
      key: 'payment',
      label: 'תשלום אומת והותאם',
      status: 'anomaly',
      explanation: `תשלום עודף: ₪${paidAmount.toLocaleString()} מתוך ₪${grossAmount.toLocaleString()}`,
    });
  } else if (Math.abs(paidAmount - grossAmount) < 1 && payments.length > 0) {
    if (hasBankTxs && Math.abs(bankBookedTotal - paidAmount) < 1) {
      stations.push({
        key: 'payment',
        label: 'תשלום אומת והותאם',
        status: 'ok',
        evidence: `₪${paidAmount.toLocaleString()} שולמו, ${bankBooked.length} תנועות בנק מאומתות`,
      });
    } else if (hasBankTxs) {
      stations.push({
        key: 'payment',
        label: 'תשלום אומת והותאם',
        status: 'pending',
        explanation: `₪${paidAmount.toLocaleString()} שולמו אך תנועות בנק (₪${bankBookedTotal.toLocaleString()}) לא תואמות — מועמד לבדיקה`,
      });
    } else {
      stations.push({
        key: 'payment',
        label: 'תשלום אומת והותאם',
        status: 'pending',
        explanation: `₪${paidAmount.toLocaleString()} שולמו אך אין תנועות בנק מקושרות`,
      });
    }
  } else if (paidAmount > 0 && paidAmount < grossAmount) {
    stations.push({
      key: 'payment',
      label: 'תשלום אומת והותאם',
      status: 'pending',
      explanation: `תשלום חלקי: ₪${paidAmount.toLocaleString()} מתוך ₪${grossAmount.toLocaleString()}, יתרה ₪${outstanding.toLocaleString()}`,
    });
  } else if (hasBankTxs && paidAmount === 0) {
    stations.push({
      key: 'payment',
      label: 'תשלום אומת והותאם',
      status: 'pending',
      explanation: `${bankTxs.length} תנועות מקושרות (₪${bankTotal.toLocaleString()}) אך לא נרשם תשלום — לא להתאים ללא אימות`,
    });
  } else {
    stations.push({
      key: 'payment',
      label: 'תשלום אומת והותאם',
      status: 'pending',
      explanation: 'לא נרשם תשלום',
    });
  }

  // Station 5: Final accounting document — 320 self-contained, 305 needs receipt
  const hasReceipt = payments.some((p) => p.morningReceiptId && p.morningReceiptNumber);
  if (period.taxInvoiceId && period.taxInvoiceNumber) {
    if (period.taxInvoiceType === 320) {
      stations.push({
        key: 'final_document',
        label: 'מסמך חשבונאי סופי',
        status: 'ok',
        evidence: `חשבונית מס-קבלה ${period.taxInvoiceNumber}`,
      });
    } else if (period.taxInvoiceType === 305) {
      if (hasReceipt) {
        const receipt = payments.find((p) => p.morningReceiptId && p.morningReceiptNumber)!;
        stations.push({
          key: 'final_document',
          label: 'מסמך חשבונאי סופי',
          status: 'ok',
          evidence: `חשבונית מס ${period.taxInvoiceNumber} + קבלה ${receipt.morningReceiptNumber}`,
        });
      } else {
        stations.push({
          key: 'final_document',
          label: 'מסמך חשבונאי סופי',
          status: 'pending',
          explanation: `חשבונית מס 305 (${period.taxInvoiceNumber}) — ממתין לקבלה נפרדת`,
        });
      }
    } else {
      stations.push({
        key: 'final_document',
        label: 'מסמך חשבונאי סופי',
        status: 'pending',
        explanation: `סוג מסמך לא מזוהה (${period.taxInvoiceType}) — ${period.taxInvoiceNumber}`,
      });
    }
  } else {
    stations.push({
      key: 'final_document',
      label: 'מסמך חשבונאי סופי',
      status: 'pending',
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
}): Promise<{
  rows: DashboardRow[];
  summary: DashboardSummary;
  total: number;
  totalFiltered: number;
  page: number;
  pageSize: number;
}> {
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

  const allPeriods = await prisma.billingPeriod.findMany({
    where,
    include: {
      institutionalOrder: {
        select: {
          orderName: true,
          branch: { select: { name: true } },
        },
      },
    },
    orderBy: [{ monthStart: 'desc' }, { createdAt: 'desc' }],
  });

  const allResults: { period: (typeof allPeriods)[0]; result: ClosingResult }[] = [];
  for (const period of allPeriods) {
    const result = await computeClosingStatus(period.id);
    allResults.push({ period, result });
  }

  let totalGross = 0;
  let totalPaid = 0;
  let closedCount = 0;
  let pendingCount = 0;
  let anomalyCount = 0;

  for (const { result } of allResults) {
    totalGross += result.summary.grossAmount;
    totalPaid += result.summary.paidAmount;
    if (result.closingStatus === 'closed') closedCount++;
    else if (result.closingStatus === 'anomaly') anomalyCount++;
    else pendingCount++;
  }

  const filtered = filters.status
    ? allResults.filter(({ result }) => result.closingStatus === filters.status)
    : allResults;
  const totalFiltered = filtered.length;

  const start = (page - 1) * pageSize;
  const pageResults = filtered.slice(start, start + pageSize);

  const rows: DashboardRow[] = pageResults.map(({ period, result }) => ({
    billingPeriodId: period.id,
    orderName: period.institutionalOrder?.orderName ?? '',
    branchName: period.institutionalOrder?.branch?.name ?? '',
    monthStart: monthLabel(period.monthStart),
    status: period.status,
    closingStatus: result.closingStatus,
    cycleCount: result.summary.cycleCount,
    completedMeetings: result.summary.completedMeetings,
    netAmount: result.summary.netAmount,
    grossAmount: result.summary.grossAmount,
    paidAmount: result.summary.paidAmount,
    outstanding: result.summary.outstanding,
    proformaNumber: period.morningDocNumber,
    taxInvoiceNumber: period.taxInvoiceNumber,
    stations: result.stations,
  }));

  const unmatchedWhere: Prisma.BankTransactionWhereInput = {
    type: 'credit',
    billingPeriodId: null,
  };
  if (filters.month) {
    const [y, m] = filters.month.split('-').map(Number);
    const monthStart = new Date(y, m - 1, 1);
    const monthEnd = new Date(y, m, 1);
    unmatchedWhere.valueDate = { gte: monthStart, lt: monthEnd };
  }
  const unmatchedCredits = await prisma.bankTransaction.count({ where: unmatchedWhere });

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
      totalCount: allPeriods.length,
    },
    total: allPeriods.length,
    totalFiltered,
    page,
    pageSize,
  };
}
