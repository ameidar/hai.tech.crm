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
  totalOverpayment: number;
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
    select: { id: true, amount: true, counterpartyName: true, valueDate: true, bookingStatus: true, type: true },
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

  // Station 2: Billing amount verified — lines consistent, issued, cross-checked vs activity
  const lineTotal = round2(period.lines.reduce((s, l) => s + Number(l.total), 0));
  const amountMatches = Math.abs(lineTotal - netAmount) < 0.02;
  const order = period.institutionalOrder;
  const pricePerMeeting = order ? Number(order.pricePerMeeting ?? 0) : 0;
  const expectedFromActivity = order?.billingMode === 'per_meeting' && pricePerMeeting > 0
    ? round2(completedMeetings.length * pricePerMeeting)
    : null;
  const activityGap = expectedFromActivity !== null && netAmount > 0
    ? Math.abs(expectedFromActivity - netAmount)
    : 0;
  const severeActivityMismatch = expectedFromActivity !== null && netAmount > 0
    && (completedMeetings.length === 0 || activityGap > netAmount);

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
    const baseEvidence = `₪${netAmount.toLocaleString()} נטו (₪${grossAmount.toLocaleString()} כולל מע״מ), ${period.lines.length} שורות — הונפק`;
    if (severeActivityMismatch) {
      stations.push({
        key: 'billing',
        label: 'סכום החיוב אומת',
        status: 'pending',
        explanation: `${baseEvidence} — פער חמור מול פעילות: ${completedMeetings.length} מפגשים × ₪${pricePerMeeting} = ₪${expectedFromActivity}`,
      });
    } else {
      const activityNote = expectedFromActivity !== null && activityGap > 1
        ? ` (פעילות: ${completedMeetings.length}×₪${pricePerMeeting}=₪${expectedFromActivity})`
        : '';
      stations.push({
        key: 'billing',
        label: 'סכום החיוב אומת',
        status: 'ok',
        evidence: baseEvidence + activityNote,
      });
    }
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
  const bankBookedCredits = bankTxs.filter((t) => t.bookingStatus === 'booked' && t.type === 'credit');
  const bankBookedCreditTotal = round2(bankBookedCredits.reduce((s, t) => s + Number(t.amount), 0));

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
    if (bankBookedCredits.length > 0 && Math.abs(bankBookedCreditTotal - paidAmount) < 1) {
      stations.push({
        key: 'payment',
        label: 'תשלום אומת והותאם',
        status: 'ok',
        evidence: `₪${paidAmount.toLocaleString()} שולמו, ${bankBookedCredits.length} תנועות בנק (credit/booked) מאומתות`,
      });
    } else if (bankBookedCredits.length > 0) {
      stations.push({
        key: 'payment',
        label: 'תשלום אומת והותאם',
        status: 'pending',
        explanation: `₪${paidAmount.toLocaleString()} שולמו אך תנועות בנק credit (₪${bankBookedCreditTotal.toLocaleString()}) לא תואמות — מועמד לבדיקה`,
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

  type DashboardEntry = {
    orderId: string;
    orderName: string;
    branchName: string;
    result: ClosingResult;
    morningDocNumber: number | null;
    taxInvoiceNumber: number | null;
    periodStatus: string;
  };
  const allResults: DashboardEntry[] = [];

  for (const period of allPeriods) {
    const result = await computeClosingStatus(period.id);
    allResults.push({
      orderId: period.institutionalOrderId,
      orderName: period.institutionalOrder?.orderName ?? '',
      branchName: period.institutionalOrder?.branch?.name ?? '',
      result,
      morningDocNumber: period.morningDocNumber,
      taxInvoiceNumber: period.taxInvoiceNumber,
      periodStatus: period.status,
    });
  }

  if (filters.month) {
    const [y, m] = filters.month.split('-').map(Number);
    const mStart = new Date(y, m - 1, 1);
    const mEnd = new Date(y, m, 1);
    const coveredOrderIds = new Set(allPeriods.map((p) => p.institutionalOrderId));

    const ordersWithActivity = await prisma.institutionalOrder.findMany({
      where: {
        id: { notIn: [...coveredOrderIds] },
        status: { in: ['active', 'completed'] },
        cycles: {
          some: {
            deletedAt: null,
            meetings: {
              some: { scheduledDate: { gte: mStart, lt: mEnd } },
            },
          },
        },
      },
      select: {
        id: true,
        orderName: true,
        branch: { select: { name: true } },
        cycles: {
          where: { deletedAt: null },
          select: {
            id: true,
            meetings: {
              where: { scheduledDate: { gte: mStart, lt: mEnd } },
              select: { id: true, status: true },
            },
          },
        },
      },
    });

    for (const order of ordersWithActivity) {
      const mtgs = order.cycles.flatMap((c) => c.meetings);
      const comp = mtgs.filter((m) => m.status === 'completed').length;
      const postCanc = mtgs.filter((m) => m.status === 'postponed' || m.status === 'cancelled').length;
      const missingResult: ClosingResult = {
        billingPeriodId: `missing:${order.id}`,
        closingStatus: 'anomaly',
        stations: [
          { key: 'activity', label: 'פעילות אומתה', status: comp > 0 ? 'ok' : 'pending', evidence: comp > 0 ? `${comp} הושלמו, ${postCanc} בוטלו/נדחו` : undefined, explanation: comp === 0 ? `${mtgs.length} מפגשים — אף אחד לא הושלם` : undefined },
          { key: 'billing', label: 'סכום החיוב אומת', status: 'anomaly', explanation: 'לא נוצרה רשומת חיוב לחודש' },
          { key: 'document', label: 'מסמך חיוב מקושר', status: 'pending', explanation: 'אין רשומת חיוב' },
          { key: 'payment', label: 'תשלום אומת והותאם', status: 'pending', explanation: 'אין רשומת חיוב' },
          { key: 'final_document', label: 'מסמך חשבונאי סופי', status: 'pending', explanation: 'אין רשומת חיוב' },
        ],
        summary: {
          orderName: order.orderName ?? '',
          monthLabel: filters.month!,
          cycleCount: order.cycles.length,
          meetingCount: mtgs.length,
          completedMeetings: comp,
          postponedOrCancelled: postCanc,
          netAmount: 0,
          grossAmount: 0,
          paidAmount: 0,
          outstanding: 0,
          proformaNumber: null,
          taxInvoiceNumber: null,
          bankTransactionCount: 0,
          bankTransactionTotal: 0,
        },
      };
      allResults.push({
        orderId: order.id,
        orderName: order.orderName ?? '',
        branchName: order.branch?.name ?? '',
        result: missingResult,
        morningDocNumber: null,
        taxInvoiceNumber: null,
        periodStatus: 'missing',
      });
    }
  }

  let totalGross = 0;
  let totalPaid = 0;
  let totalOutstanding = 0;
  let totalOverpayment = 0;
  let closedCount = 0;
  let pendingCount = 0;
  let anomalyCount = 0;

  for (const entry of allResults) {
    totalGross += entry.result.summary.grossAmount;
    totalPaid += entry.result.summary.paidAmount;
    const periodOutstanding = entry.result.summary.outstanding;
    if (periodOutstanding > 0) totalOutstanding += periodOutstanding;
    const overpay = entry.result.summary.paidAmount - entry.result.summary.grossAmount;
    if (overpay > 0.01) totalOverpayment += overpay;
    if (entry.result.closingStatus === 'closed') closedCount++;
    else if (entry.result.closingStatus === 'anomaly') anomalyCount++;
    else pendingCount++;
  }

  const filtered = filters.status
    ? allResults.filter((entry) => entry.result.closingStatus === filters.status)
    : allResults;
  const totalFiltered = filtered.length;

  const start = (page - 1) * pageSize;
  const pageResults = filtered.slice(start, start + pageSize);

  const rows: DashboardRow[] = pageResults.map((entry) => ({
    billingPeriodId: entry.result.billingPeriodId,
    orderName: entry.orderName,
    branchName: entry.branchName,
    monthStart: entry.result.summary.monthLabel,
    status: entry.periodStatus,
    closingStatus: entry.result.closingStatus,
    cycleCount: entry.result.summary.cycleCount,
    completedMeetings: entry.result.summary.completedMeetings,
    netAmount: entry.result.summary.netAmount,
    grossAmount: entry.result.summary.grossAmount,
    paidAmount: entry.result.summary.paidAmount,
    outstanding: entry.result.summary.outstanding,
    proformaNumber: entry.morningDocNumber,
    taxInvoiceNumber: entry.taxInvoiceNumber,
    stations: entry.result.stations,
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
      totalOutstanding: round2(totalOutstanding),
      totalOverpayment: round2(totalOverpayment),
      unmatchedCredits,
      closedCount,
      pendingCount,
      anomalyCount,
      totalCount: allResults.length,
    },
    total: allResults.length,
    totalFiltered,
    page,
    pageSize,
  };
}
