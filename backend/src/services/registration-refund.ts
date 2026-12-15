/**
 * Registration refund (זיכוי / החזר) for a cancelled, already-paid registration.
 *
 * Replaces the manual Morning flow: the admin cancels a (private-lesson) registration,
 * the CRM suggests a refund per the published policy (hai.tech/cancellation), the admin
 * may override the amount, and the CRM issues the Morning refund document and updates
 * the registration.
 *
 *  - Original document 305 / 320 (tax invoice / tax invoice + receipt)
 *      → credit note (חשבונית זיכוי, type 330) linked to the original via linkedDocumentIds.
 *  - Original document 400 (receipt)
 *      → negative receipt (type 400, payment price −amount, description "ביטול קבלה <number>"),
 *        exactly like the manual Morning refunds (e.g. 83070 for receipt 83041).
 *
 * The money itself (back to the card) is returned in the clearing system — NOT here.
 *
 * Order of operations (so a Morning document is never created for a request that can't be
 * recorded): validate everything → locate the original Morning document → create the refund
 * document → update the registration. If the DB update fails after the document was created,
 * we log loudly and return the document number so a human can reconcile.
 */

import type { Request } from 'express';
import { prisma } from '../utils/prisma.js';
import { logAudit } from '../utils/audit.js';
import { AppError } from '../middleware/errorHandler.js';
import {
  DOCUMENT_TYPES,
  PAYMENT_TYPES,
  createDocument,
  getMorningDocument,
  previewDocument,
  searchMorningDocuments,
  type CreateDocumentInput,
  type MorningClient,
  type MorningDocument,
  type MorningPaymentItem,
} from './morning/documents.js';
import { isMorningConfigured } from './morning/client.js';
import { morningInvoiceUrl } from './morning-receipt-sync.js';

// ─── policy ──────────────────────────────────────────────────────────────────

/** Published private-lesson policy (hai.tech/cancellation). */
export const REFUND_POLICY = {
  EARLY_LESSONS: 3,          // "within the first 3 lessons"
  EARLY_PER_LESSON_FEE: 175, // ₪ per lesson taken, within the first 3 lessons
  LATE_CANCELLATION_FEE: 100, // ₪ flat, after 3 lessons
} as const;

const AMOUNT_TOLERANCE = 0.01;
const DUPLICATE_WINDOW_MS = 2 * 60 * 1000;
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const CANCELLED_DOC_STATUSES = [3, 4]; // 3 cancelling, 4 cancelled
export const REFUNDABLE_ORIGINAL_TYPES: number[] = [
  DOCUMENT_TYPES.TAX_INVOICE,          // 305
  DOCUMENT_TYPES.TAX_INVOICE_RECEIPT,  // 320
  DOCUMENT_TYPES.RECEIPT,              // 400
];

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export interface RefundSuggestion {
  amountPaid: number;        // registration.amount (מחיר מסלול)
  priorRefunds: number;      // registration.refundAmount so far
  refundable: number;        // amountPaid − priorRefunds
  totalLessons: number;      // שיעורים במסלול
  usedLessons: number;       // נוצלו (completed meetings)
  remainingLessons: number;  // נותרו
  pricePerLesson: number;    // מחיר לשיעור
  policyRule: 'early' | 'late';
  policyFee: number;         // דמי ביטול לפי המדיניות
  policyRefund: number;      // refund per policy before prior refunds
  suggestedRefund: number;   // סכום מוצע (policyRefund − priorRefunds, clamped to [0, refundable])
  feeDescription: string;    // human-readable fee explanation (Hebrew)
}

/**
 * Suggest a refund per the published policy. Used lessons = completed meetings of the
 * registration's cycle (same counting as cancellations.ts — private cycles are per-student).
 *  - used ≤ 3: refund = amount − ₪175 × used
 *  - used > 3: refund = remaining × pricePerLesson − ₪100
 */
export function computeRefundSuggestion(
  registration: { amount: unknown; refundAmount?: unknown },
  cycle: { totalMeetings?: number | null },
  meetings: Array<{ status: string; deletedAt?: Date | string | null }>,
): RefundSuggestion {
  const amountPaid = round2(Math.max(0, Number(registration.amount || 0)));
  const priorRefunds = round2(Math.max(0, Number(registration.refundAmount || 0)));
  const refundable = round2(Math.max(0, amountPaid - priorRefunds));

  const live = meetings.filter((m) => !m.deletedAt);
  const totalLessons = Math.max(
    0,
    cycle.totalMeetings || live.filter((m) => m.status !== 'cancelled').length,
  );
  const completed = live.filter((m) => m.status === 'completed').length;
  const usedLessons = totalLessons > 0 ? Math.min(completed, totalLessons) : completed;
  const remainingLessons = Math.max(0, totalLessons - usedLessons);
  const pricePerLesson = totalLessons > 0 ? round2(amountPaid / totalLessons) : 0;

  let policyRule: RefundSuggestion['policyRule'];
  let policyFee: number;
  let policyRefund: number;
  let feeDescription: string;
  if (usedLessons <= REFUND_POLICY.EARLY_LESSONS) {
    policyRule = 'early';
    policyFee = REFUND_POLICY.EARLY_PER_LESSON_FEE * usedLessons;
    policyRefund = amountPaid - policyFee;
    feeDescription = usedLessons > 0
      ? `ביטול בתוך 3 השיעורים הראשונים: ₪${REFUND_POLICY.EARLY_PER_LESSON_FEE} × ${usedLessons} שיעורים שנלקחו`
      : 'ביטול לפני תחילת השיעורים — ללא דמי ביטול';
  } else {
    policyRule = 'late';
    policyFee = REFUND_POLICY.LATE_CANCELLATION_FEE;
    policyRefund = remainingLessons * pricePerLesson - policyFee;
    feeDescription = `ביטול לאחר 3 שיעורים: ${remainingLessons} שיעורים שנותרו פחות ₪${policyFee} דמי ביטול`;
  }
  policyRefund = round2(Math.max(0, Math.min(policyRefund, amountPaid)));
  const suggestedRefund = round2(Math.max(0, Math.min(policyRefund - priorRefunds, refundable)));

  return {
    amountPaid,
    priorRefunds,
    refundable,
    totalLessons,
    usedLessons,
    remainingLessons,
    pricePerLesson,
    policyRule,
    policyFee: round2(policyFee),
    policyRefund,
    suggestedRefund,
    feeDescription,
  };
}

// ─── loading ─────────────────────────────────────────────────────────────────

async function loadRegistration(registrationId: string) {
  const registration = await prisma.registration.findUnique({
    where: { id: registrationId },
    include: {
      student: { include: { customer: { select: { id: true, name: true, phone: true, email: true } } } },
      cycle: {
        select: {
          id: true,
          name: true,
          totalMeetings: true,
          course: { select: { name: true } },
          meetings: { select: { status: true, deletedAt: true } },
        },
      },
    },
  });
  if (!registration || registration.deletedAt) throw new AppError(404, 'ההרשמה לא נמצאה');
  return registration;
}

type LoadedRegistration = Awaited<ReturnType<typeof loadRegistration>>;

export async function getRegistrationRefundSuggestion(registrationId: string) {
  const registration = await loadRegistration(registrationId);
  const suggestion = computeRefundSuggestion(registration, registration.cycle, registration.cycle.meetings);
  return {
    registrationId: registration.id,
    status: registration.status,
    paymentStatus: registration.paymentStatus,
    paymentMethod: registration.paymentMethod,
    invoiceLink: registration.invoiceLink,
    studentName: registration.student?.name ?? null,
    cycleName: registration.cycle.name,
    courseName: registration.cycle.course?.name ?? null,
    suggestion,
  };
}

// ─── original Morning document ───────────────────────────────────────────────

async function findByNumber(number: number): Promise<MorningDocument | null> {
  const { items } = await searchMorningDocuments({ type: REFUNDABLE_ORIGINAL_TYPES, number });
  const matches = (items || []).filter(
    (d) => Number(d.number) === number && REFUNDABLE_ORIGINAL_TYPES.includes(Number(d.type)),
  );
  if (matches.length > 1) {
    throw new AppError(409, `נמצאו כמה מסמכים במורנינג עם המספר ${number} — יש לקשר את המסמך המקורי ידנית`);
  }
  return matches[0] ?? null;
}

/**
 * Locate the Morning document that recorded the registration's payment, in order:
 *  1. an explicit document number supplied by the admin (override);
 *  2. a Morning document id inside registration.invoice_link (morningInvoiceUrl format);
 *  3. exactly one paid payment row of the same customer and amount that carries a Morning
 *     marker (`[morning-doc:<id>]` / `[<id>]`) or an invoice number.
 * Returns null when nothing reliable is found (the caller fails with a Hebrew error).
 */
export async function findOriginalMorningDocument(
  registration: Pick<LoadedRegistration, 'invoiceLink' | 'amount'> & {
    student?: { customer?: { id: string } | null } | null;
  },
  overrideNumber?: number | null,
): Promise<{ document: MorningDocument; source: 'override' | 'invoice_link' | 'payment' } | null> {
  if (overrideNumber) {
    const doc = await findByNumber(overrideNumber);
    return doc ? { document: doc, source: 'override' } : null;
  }

  const linkId = UUID_RE.exec(registration.invoiceLink || '')?.[0];
  if (linkId) {
    try {
      const doc = await getMorningDocument(linkId);
      if (doc?.id) return { document: doc, source: 'invoice_link' };
    } catch (err) {
      console.warn(`[RegistrationRefund] invoice_link id ${linkId} not found in Morning`, err);
    }
  }

  const customerId = registration.student?.customer?.id;
  const amount = Number(registration.amount || 0);
  if (customerId && amount > 0) {
    const payments = await prisma.payment.findMany({
      where: { customerId, status: 'paid', amount: { gte: amount - 1, lte: amount + 1 } },
      select: { id: true, description: true, invoiceNumber: true },
    });
    const refs = payments
      .map((p) => {
        const id = /\[morning-doc:([^\]]+)\]/.exec(p.description)?.[1]
          ?? (/\[([0-9a-f-]{36})\]/i.exec(p.description)?.[1]);
        const number = p.invoiceNumber && /^\d+$/.test(p.invoiceNumber.trim()) ? Number(p.invoiceNumber.trim()) : null;
        return { id, number };
      })
      .filter((r) => r.id || r.number);
    if (refs.length === 1) {
      const ref = refs[0];
      if (ref.id) {
        try {
          const doc = await getMorningDocument(ref.id);
          if (doc?.id) return { document: doc, source: 'payment' };
        } catch (err) {
          console.warn(`[RegistrationRefund] payment doc id ${ref.id} not found in Morning`, err);
        }
      }
      if (ref.number) {
        const doc = await findByNumber(ref.number);
        if (doc) return { document: doc, source: 'payment' };
      }
    }
  }
  return null;
}

// ─── payload ─────────────────────────────────────────────────────────────────

function israelToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('sv', { timeZone: 'Asia/Jerusalem' }).format(now);
}

function refundClient(original: MorningDocument): MorningClient {
  const c = original.client || {};
  if (c.id) return { id: c.id, name: c.name };
  return {
    name: c.name || 'לקוח',
    taxId: c.taxId,
    emails: c.emails,
    phone: c.phone,
    mobile: c.mobile,
  };
}

const PAYMENT_METHOD_TO_MORNING: Record<string, number> = {
  credit: PAYMENT_TYPES.CREDIT_CARD,
  transfer: PAYMENT_TYPES.BANK_TRANSFER,
  cash: PAYMENT_TYPES.CASH,
  standing_order: PAYMENT_TYPES.BANK_TRANSFER,
};

// Fields copied from the original receipt line so the negative line uses the same means
// (card type / last digits, payment app, bank). Installment/amount fields are NOT copied.
const COPIED_PAYMENT_FIELDS = [
  'type', 'currency', 'cardType', 'cardNum', 'dealType', 'appType', 'accountId',
  'bankName', 'bankBranch', 'bankAccount', 'chequeNum',
] as const;

function negativePaymentLine(
  original: MorningDocument,
  amount: number,
  date: string,
  fallbackMethod: string | null | undefined,
): MorningPaymentItem {
  const source = (original.payment || [])[0] as Record<string, any> | undefined;
  const line: Record<string, any> = {};
  if (source) {
    for (const key of COPIED_PAYMENT_FIELDS) {
      if (source[key] !== undefined && source[key] !== null && source[key] !== '') line[key] = source[key];
    }
  }
  if (line.type === undefined) line.type = PAYMENT_METHOD_TO_MORNING[fallbackMethod || ''] ?? PAYMENT_TYPES.CREDIT_CARD;
  return { ...line, date, price: -round2(amount), currency: line.currency || 'ILS' } as MorningPaymentItem;
}

export interface RefundPayloadInput {
  amount: number;
  reason: string;
  feeDescription?: string | null;
  itemDescription: string;   // e.g. "קורס X – תלמיד Y"
  paymentMethod?: string | null;
  date?: string;
}

/**
 * Build the Morning refund document for an original 305/320 (→ 330 credit note, linked) or
 * 400 (→ negative 400 receipt, "ביטול קבלה <number>").
 */
export function buildRefundDocumentPayload(original: MorningDocument, input: RefundPayloadInput): CreateDocumentInput {
  const type = Number(original.type);
  const date = input.date || israelToday();
  const amount = round2(input.amount);
  const remarks = [
    `סיבת ביטול: ${input.reason}`,
    input.feeDescription ? `דמי ביטול: ${input.feeDescription}` : null,
  ].filter(Boolean).join('\n');

  if (type === DOCUMENT_TYPES.RECEIPT) {
    return {
      type: DOCUMENT_TYPES.RECEIPT,
      date,
      client: refundClient(original),
      description: `ביטול קבלה ${original.number}`,
      remarks,
      income: [],
      payment: [negativePaymentLine(original, amount, date, input.paymentMethod)],
    };
  }

  if (type === DOCUMENT_TYPES.TAX_INVOICE || type === DOCUMENT_TYPES.TAX_INVOICE_RECEIPT) {
    return {
      type: DOCUMENT_TYPES.CREDIT_INVOICE,
      date,
      vatType: 0,
      client: refundClient(original),
      description: `זיכוי למסמך ${original.number}`,
      remarks,
      // Refund amount is what the customer paid back, i.e. VAT-inclusive → per-line vatType 1
      // (same convention as morning-payment-link.ts; line vatType 2 = exempt in Morning).
      income: [{ description: `זיכוי – ${input.itemDescription}`, quantity: 1, price: amount, currency: 'ILS', vatType: 1 }],
      linkedDocumentIds: [original.id],
    };
  }

  throw new AppError(400, `סוג המסמך המקורי (${type}) אינו נתמך לזיכוי — רק 305 / 320 / 400`);
}

// ─── double-submit guard ─────────────────────────────────────────────────────

const recentRefunds = new Map<string, number>(); // `${registrationId}:${amount}` → timestamp
const inFlight = new Set<string>();              // registrationId

/** Test helper — clears the in-memory double-click guard. */
export function __resetRefundGuard() {
  recentRefunds.clear();
  inFlight.clear();
}

function guardKey(registrationId: string, amount: number) {
  return `${registrationId}:${round2(amount).toFixed(2)}`;
}

// ─── issue ───────────────────────────────────────────────────────────────────

export interface IssueRefundInput {
  registrationId: string;
  amount: number;
  reason: string;
  feeDescription?: string | null;
  userId?: string;
  userName?: string;
  /** Admin-supplied Morning number of the original document, when it can't be found automatically. */
  originalDocumentNumber?: number | null;
  /** Resolve and build everything (incl. a Morning preview render) without creating any document. */
  dryRun?: boolean;
  req?: Request;
  now?: Date;
}

export interface IssueRefundResult {
  dryRun: boolean;
  original: { id: string; number: number; type: number; amount: number | null; clientName: string | null; source: string };
  document: {
    type: number;
    description?: string;
    amount: number;
    clientName: string | null;
    linkedDocumentIds?: string[];
    id?: string;
    number?: number;
    url?: string | null;
  };
  previewPdf?: string | null;   // dryRun only — base64 PDF from Morning's preview endpoint
  previewError?: string | null;
  registration?: {
    status: string;
    paymentStatus: string | null;
    refundAmount: number;
    fullyRefunded: boolean;
  };
  dbUpdated: boolean;
  warning?: string;
}

function noteDate(date: string): string {
  const [, mm, dd] = date.split('-');
  return `${dd}.${mm}`;
}

function appendNote(text: string | null | undefined, note: string): string {
  const base = (text || '').trim();
  return base ? `${base}\n${note}` : note;
}

export async function issueRegistrationRefund(input: IssueRefundInput): Promise<IssueRefundResult> {
  const amount = round2(Number(input.amount));
  const reason = (input.reason || '').trim();
  const feeDescription = (input.feeDescription || '').trim() || null;
  const nowMs = (input.now ?? new Date()).getTime();

  // ── a. validation (nothing is created in Morning before all of this passes) ──
  if (!(amount > 0)) throw new AppError(400, 'סכום הזיכוי חייב להיות גדול מ-0');
  if (!reason) throw new AppError(400, 'יש להזין סיבת ביטול');

  const key = guardKey(input.registrationId, amount);
  if (!input.dryRun) {
    const last = recentRefunds.get(key);
    if (last && nowMs - last < DUPLICATE_WINDOW_MS) {
      throw new AppError(409, 'זיכוי זהה להרשמה זו בוצע בדקתיים האחרונות — נחסם כדי למנוע כפילות');
    }
    if (inFlight.has(input.registrationId)) {
      throw new AppError(409, 'זיכוי להרשמה זו כבר בתהליך — יש להמתין');
    }
  }

  if (!input.dryRun) inFlight.add(input.registrationId);
  try {
    const registration = await loadRegistration(input.registrationId);
    if (registration.paymentStatus !== 'paid') {
      throw new AppError(400, registration.paymentStatus === 'refunded'
        ? 'ההרשמה כבר זוכתה במלואה'
        : 'ניתן לזכות רק הרשמה ששולמה');
    }
    const amountPaid = round2(Number(registration.amount || 0));
    const priorRefunds = round2(Number(registration.refundAmount || 0));
    const refundable = round2(amountPaid - priorRefunds);
    if (!(amountPaid > 0)) throw new AppError(400, 'להרשמה אין סכום ששולם');
    if (amount > refundable + AMOUNT_TOLERANCE) {
      throw new AppError(400, `סכום הזיכוי (₪${amount}) גבוה מהיתרה לזיכוי (₪${refundable})`);
    }
    if (!isMorningConfigured()) throw new AppError(503, 'חיבור מורנינג אינו מוגדר');

    // ── b. original document ──
    let found: Awaited<ReturnType<typeof findOriginalMorningDocument>>;
    try {
      found = await findOriginalMorningDocument(registration, input.originalDocumentNumber);
    } catch (err: any) {
      if (err instanceof AppError) throw err;
      throw new AppError(502, `שגיאה בחיפוש המסמך המקורי במורנינג: ${err?.message || err}`);
    }
    if (!found) {
      throw new AppError(
        404,
        input.originalDocumentNumber
          ? `מסמך ${input.originalDocumentNumber} לא נמצא במורנינג (חשבונית מס / חשבונית מס-קבלה / קבלה). לא נוצר מסמך.`
          : 'לא נמצא מסמך התשלום המקורי במורנינג להרשמה זו. יש להזין את מספר הקבלה/החשבונית המקורית. לא נוצר מסמך.',
      );
    }
    const original = found.document;
    if (!REFUNDABLE_ORIGINAL_TYPES.includes(Number(original.type))) {
      throw new AppError(400, `המסמך המקורי ${original.number} מסוג ${original.type} — ניתן לזכות רק 305 / 320 / 400`);
    }
    if (CANCELLED_DOC_STATUSES.includes(Number(original.status))) {
      throw new AppError(400, `המסמך המקורי ${original.number} כבר מבוטל במורנינג`);
    }
    const originalAmount = original.amount != null ? Number(original.amount) : null;
    if (originalAmount != null && amount > Math.abs(originalAmount) + AMOUNT_TOLERANCE) {
      throw new AppError(400, `סכום הזיכוי (₪${amount}) גבוה מסכום המסמך המקורי ${original.number} (₪${originalAmount})`);
    }

    const studentName = registration.student?.name || '';
    const courseName = registration.cycle.course?.name || registration.cycle.name;
    const payload = buildRefundDocumentPayload(original, {
      amount,
      reason,
      feeDescription,
      itemDescription: [courseName, studentName].filter(Boolean).join(' – '),
      paymentMethod: registration.paymentMethod,
      date: israelToday(new Date(nowMs)),
    });

    const originalSummary = {
      id: original.id,
      number: original.number,
      type: Number(original.type),
      amount: originalAmount,
      clientName: original.client?.name ?? null,
      source: found.source,
    };
    const documentSummary = {
      type: payload.type,
      description: payload.description,
      amount: payload.type === DOCUMENT_TYPES.RECEIPT ? -amount : amount,
      clientName: payload.client.name ?? null,
      linkedDocumentIds: payload.linkedDocumentIds,
    };

    if (input.dryRun) {
      let previewPdf: string | null = null;
      let previewError: string | null = null;
      try {
        previewPdf = (await previewDocument(payload))?.file ?? null;
      } catch (err: any) {
        previewError = err?.message || String(err);
      }
      return { dryRun: true, original: originalSummary, document: documentSummary, previewPdf, previewError, dbUpdated: false };
    }

    // ── c. create the Morning refund document ──
    let created: MorningDocument;
    try {
      created = await createDocument(payload);
    } catch (err: any) {
      throw new AppError(502, `יצירת המסמך במורנינג נכשלה — לא בוצע זיכוי: ${err?.message || err}`);
    }
    recentRefunds.set(key, nowMs);
    const docUrl = created.url?.he || created.url?.origin || morningInvoiceUrl(created.id);
    const createdSummary = { ...documentSummary, id: created.id, number: created.number, url: docUrl };

    // ── d. update the registration ──
    const newRefundTotal = round2(priorRefunds + amount);
    const fullyRefunded = newRefundTotal + AMOUNT_TOLERANCE >= amountPaid;
    const today = new Date(`${israelToday(new Date(nowMs))}T00:00:00.000Z`);
    const docLabel = payload.type === DOCUMENT_TYPES.RECEIPT ? 'קבלה שלילית' : 'חשבונית זיכוי';
    // Ends with "זיכוי מורנינג <n>]" — the marker morning-credit-notes.ts uses to treat a
    // registration as already handled when the 330 webhook arrives.
    const note = `[זוכה מה-CRM ${noteDate(israelToday(new Date(nowMs)))} ₪${amount} (${docLabel} ${created.number}` +
      ` למסמך ${original.number}; ${reason}${feeDescription ? `; ${feeDescription}` : ''}) ${docUrl}` +
      ` – זיכוי מורנינג ${created.number}]`;
    const data = {
      status: 'cancelled' as const,
      cancellationDate: registration.cancellationDate ?? today,
      cancellationReason: registration.cancellationReason || reason,
      refundAmount: newRefundTotal,
      refundDate: today,
      ...(fullyRefunded ? { paymentStatus: 'refunded' as const } : {}),
      ...(registration.creditInvoiceLink ? {} : { creditInvoiceLink: docUrl }),
      notes: appendNote(registration.notes, note),
    };

    try {
      await prisma.registration.update({ where: { id: registration.id }, data });
    } catch (err) {
      console.error(
        `[RegistrationRefund] !!! RECONCILE MANUALLY !!! Morning ${docLabel} #${created.number} (${created.id}) ` +
          `₪${amount} was created for registration ${registration.id}, but the DB update FAILED`,
        err,
      );
      return {
        dryRun: false,
        original: originalSummary,
        document: createdSummary,
        dbUpdated: false,
        warning: `מסמך ${created.number} נוצר במורנינג אך עדכון ההרשמה ב-CRM נכשל — יש לעדכן ידנית`,
      };
    }

    await logAudit({
      userId: input.userId,
      userName: input.userName,
      action: 'UPDATE',
      entity: 'Registration',
      entityId: registration.id,
      oldValue: {
        status: registration.status,
        paymentStatus: registration.paymentStatus,
        refundAmount: priorRefunds,
        refundDate: registration.refundDate,
      },
      newValue: {
        status: data.status,
        paymentStatus: fullyRefunded ? 'refunded' : registration.paymentStatus,
        refundAmount: newRefundTotal,
        refundDate: today,
        refund: {
          amount,
          reason,
          feeDescription,
          morningDocType: payload.type,
          morningDocNumber: created.number,
          morningDocId: created.id,
          originalDocNumber: original.number,
          originalDocType: Number(original.type),
        },
      },
      req: input.req,
    });

    console.log(
      `[RegistrationRefund] registration ${registration.id}: ₪${amount} → Morning ${payload.type} #${created.number} ` +
        `(original ${original.type} #${original.number}), total refunded ₪${newRefundTotal}`,
    );

    return {
      dryRun: false,
      original: originalSummary,
      document: createdSummary,
      registration: {
        status: 'cancelled',
        paymentStatus: fullyRefunded ? 'refunded' : registration.paymentStatus,
        refundAmount: newRefundTotal,
        fullyRefunded,
      },
      dbUpdated: true,
    };
  } finally {
    if (!input.dryRun) inFlight.delete(input.registrationId);
  }
}
