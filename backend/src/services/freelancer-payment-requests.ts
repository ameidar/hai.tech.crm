// Monthly freelancer payment flow (Ami, 2026-12):
//   1st of the month ~09:00 IL — every freelancer with activity last month is asked (WhatsApp +
//     email) to send last month's invoice to info@hai.tech; payment is on the 15th.
//   Daily — for last month, find each freelancer's invoice in the Morning mirror
//     (company_expenses, drafts included) and compare it to the CRM salary-report grandTotal:
//       · invoice ≤ CRM + ₪10 (total OR excl. VAT)            → matched (under-billing flagged)
//       · invoice > CRM + ₪10                                 → gap notice: list of unreported
//         meetings with report magic links, report by tomorrow + explain the delay
//       · ≥ 20h after the gap notice, recomputed and still gap → deferred: paid on the 30th,
//         HR (Hila) alerted
//       · no invoice by the 5th                               → one reminder + HR alert
// State lives in freelancer_payment_requests; every message is sent once per request/stage
// (claim the stage with a conditional update first, then send).
// Ships disabled: FREELANCER_PAY_FLOW_ENABLED=true turns the scheduler on,
// FREELANCER_PAY_DRY_RUN=true logs the decisions/messages without sending or writing.
import cron, { type ScheduledTask } from 'node-cron';
import { prisma } from '../utils/prisma.js';
import { sendWhatsApp } from './messaging.js';
import { sendEmail } from './email/sender.js';
import { generateMeetingMagicLink } from './instructor-reminder.service.js';
import { buildInstructorMonthlyReport } from './instructorReport.service.js';
import { daysInMonth, expenseGross, expenseNet, israelToday, shiftMonth, type ExpenseRowLike } from './company-expenses.js';
import { normalizeSupplierName } from './recurring-expenses.js';
import { activityMonthOf, buildLinkResolver, freelancerExpectedByInstructor, type FreelancerLinkLike } from './freelancer-expenses.js';

const TZ = 'Asia/Jerusalem';
const round2 = (n: number) => Math.round(n * 100) / 100;

/** Invoice may exceed the CRM amount by up to this much before it counts as a gap. */
export const GAP_TOLERANCE_ILS = 10;
/** Recheck after a gap notice no sooner than this. */
export const GAP_FOLLOWUP_MIN_HOURS = 20;
/** No invoice by this day of the month → reminder + HR alert. */
export const MISSING_REMINDER_DAY = 5;
/** Rows created after this day of the month don't send the initial "send your invoice" ask. */
export const REQUEST_LAST_DAY = 3;
export const PAYMENT_DAY = 15;
export const DEFERRED_PAYMENT_DAY = 30;
export const INVOICE_EMAIL = 'info@hai.tech';

export type PaymentRequestStatus = 'requested' | 'missing_reminded' | 'gap_notified' | 'matched' | 'deferred';

// ─── Config ─────────────────────────────────────────────────────────────────

export const isFlowEnabled = () => process.env.FREELANCER_PAY_FLOW_ENABLED === 'true';
export const isDryRun = () => process.env.FREELANCER_PAY_DRY_RUN === 'true';

export function hrRecipient() {
  return {
    email: process.env.FREELANCER_PAY_HR_EMAIL || 'hila@hai.tech',
    phone: process.env.FREELANCER_PAY_HR_PHONE || '0547107697',
  };
}

function appBaseUrl() {
  const envUrl = process.env.FRONTEND_URL;
  return envUrl && envUrl !== '*' ? envUrl : 'https://crm.orma-ai.com';
}

// ─── Amount matching (pure) ─────────────────────────────────────────────────

export interface MatchResult {
  matched: boolean;
  /** Invoice total is lower than the CRM amount by more than the tolerance (in our favour). */
  underBilled: boolean;
  /** invoice total − CRM. */
  diff: number;
}

/**
 * VAT ambiguity is intentional: VAT-registered freelancers may bill the CRM amount either
 * VAT-inclusive (total ≈ CRM) or on top (excl. VAT ≈ CRM). Either way only asking for MORE
 * than CRM + ₪10 is a gap.
 */
export function evaluateInvoiceMatch(crmAmount: number, invoiceTotal: number, invoiceExcludeVat?: number | null): MatchResult {
  const limit = crmAmount + GAP_TOLERANCE_ILS;
  const matched = invoiceTotal <= limit || (invoiceExcludeVat != null && invoiceExcludeVat <= limit);
  return {
    matched,
    underBilled: matched && invoiceTotal < crmAmount - GAP_TOLERANCE_ILS,
    diff: round2(invoiceTotal - crmAmount),
  };
}

// ─── Invoice lookup (pure) ──────────────────────────────────────────────────

export type InvoiceRow = ExpenseRowLike & { id: string };

export type InvoiceLookup =
  | { state: 'none' }
  /** Morning OCR not finished (amount 0) — check again on the next run. */
  | { state: 'pending_parse'; ids: string[] }
  | { state: 'found'; ids: string[]; primaryId: string; total: number; excludeVat: number };

/**
 * Does this expense row belong to the freelancer? A supplier already linked (by id or name) to
 * anyone decides by that link; an unlinked supplier matches when its normalized name starts with
 * one of the freelancer's linked supplier names or with the freelancer's full name.
 */
export function makeFreelancerMatcher(allLinks: FreelancerLinkLike[]) {
  const resolve = buildLinkResolver(allLinks);
  return (row: { supplierId?: string | null; supplierName?: string | null }, instructor: { id: string; name: string }) => {
    const link = resolve(row);
    if (link) return link.instructorId === instructor.id;
    const supplier = normalizeSupplierName(row.supplierName);
    if (!supplier) return false;
    const prefixes = allLinks
      .filter((l) => l.instructorId === instructor.id)
      .map((l) => normalizeSupplierName(l.supplierName))
      .filter((p) => p.length >= 3);
    const fullName = normalizeSupplierName(instructor.name);
    if (fullName.split(' ').length >= 2) prefixes.push(fullName);
    return prefixes.some((p) => supplier.startsWith(p));
  };
}

/**
 * Invoice rows for `month`: Morning docs whose activity month is `month` (same convention as the
 * reconciliation screen — dated from the 25th of `month` to the 24th of the next one, or the CRM
 * override) plus undated drafts. Rows already consumed by another month's request are skipped.
 */
export function isInvoiceForMonth(row: InvoiceRow, month: string): boolean {
  if (!row.active) return false;
  if (row.activityMonth) return row.activityMonth === month;
  if (row.date) return activityMonthOf(row) === month;
  return row.isDraft === true;
}

export function findFreelancerInvoice(
  rows: InvoiceRow[],
  opts: {
    instructor: { id: string; name: string };
    month: string;
    matcher: ReturnType<typeof makeFreelancerMatcher>;
    consumedIds: Set<string>;
  },
): InvoiceLookup {
  const mine = rows.filter((r) =>
    !opts.consumedIds.has(r.id) && isInvoiceForMonth(r, opts.month) && opts.matcher(r, opts.instructor));
  if (mine.length === 0) return { state: 'none' };
  const ids = mine.map((r) => r.id);
  if (mine.some((r) => expenseGross(r) === 0)) return { state: 'pending_parse', ids };
  return {
    state: 'found',
    ids,
    primaryId: ids[0],
    total: round2(mine.reduce((s, r) => s + expenseGross(r), 0)),
    excludeVat: round2(mine.reduce((s, r) => s + expenseNet(r), 0)),
  };
}

// ─── Stage decision (pure) ──────────────────────────────────────────────────

export interface RequestState {
  status: PaymentRequestStatus | string;
  gapNotifiedAt: Date | null;
  missingRemindedAt: Date | null;
  matchedAt: Date | null;
  deferredAt: Date | null;
}

export type Step =
  | { kind: 'noop'; reason: string }
  | { kind: 'missing_reminder' }
  | { kind: 'matched'; match: MatchResult; confirm: boolean }
  | { kind: 'gap'; match: MatchResult }
  | { kind: 'deferred'; match: MatchResult };

export function decideStep(
  req: RequestState,
  ctx: { now: Date; israelDay: number; crmAmount: number; invoice: InvoiceLookup },
): Step {
  if (req.status === 'matched' || req.status === 'deferred') return { kind: 'noop', reason: `final:${req.status}` };
  const inv = ctx.invoice;
  if (inv.state === 'none') {
    if (ctx.israelDay >= MISSING_REMINDER_DAY && !req.missingRemindedAt && req.status === 'requested') {
      return { kind: 'missing_reminder' };
    }
    return { kind: 'noop', reason: 'no_invoice' };
  }
  if (inv.state === 'pending_parse') return { kind: 'noop', reason: 'pending_parse' };
  const match = evaluateInvoiceMatch(ctx.crmAmount, inv.total, inv.excludeVat);
  if (match.matched) return { kind: 'matched', match, confirm: req.status === 'gap_notified' };
  if (req.status !== 'gap_notified' || !req.gapNotifiedAt) return { kind: 'gap', match };
  const hours = (ctx.now.getTime() - req.gapNotifiedAt.getTime()) / 3_600_000;
  if (hours >= GAP_FOLLOWUP_MIN_HOURS) return { kind: 'deferred', match };
  return { kind: 'noop', reason: 'gap_waiting' };
}

// ─── Message builders (pure) ────────────────────────────────────────────────

export interface OutMessage {
  whatsapp: string;
  subject: string;
  html: string;
  text: string;
}

export interface UnreportedMeeting {
  id: string;
  date: string; // DD/MM/YYYY
  time: string; // HH:MM
  cycleName: string;
  link: string;
}

const HE_MONTHS = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'];

export function hebrewMonthLabel(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return `${HE_MONTHS[m - 1]} ${y}`;
}

export function formatIls(n: number): string {
  const fixed = round2(n).toFixed(2).replace(/\.00$/, '');
  const [int, dec] = fixed.split('.');
  return `₪${int.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${dec ? `.${dec}` : ''}`;
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
}

function firstName(name: string) {
  return (name || '').trim().split(/\s+/)[0] || '';
}

function htmlWrap(body: string) {
  return `<div dir="rtl" style="font-family: Arial, sans-serif; line-height: 1.6; text-align: right;">${body}<p style="color:#6b7280;font-size:12px;">דרך ההייטק</p></div>`;
}

function paragraphsHtml(lines: string[]) {
  return lines.map((l) => `<p>${escapeHtml(l)}</p>`).join('');
}

/** Payment day in the month after `month` (30 → last day for February). */
export function paymentDateLabel(month: string, day: number): string {
  const payMonth = shiftMonth(month, 1);
  const d = Math.min(day, daysInMonth(payMonth));
  const [y, m] = payMonth.split('-');
  return `${String(d).padStart(2, '0')}/${m}/${y}`;
}

export function buildRequestMessage(p: { name: string; month: string }): OutMessage {
  const label = hebrewMonthLabel(p.month);
  const pay = paymentDateLabel(p.month, PAYMENT_DAY);
  const lines = [
    `היי ${firstName(p.name)},`,
    `נא לשלוח את דרישת התשלום / החשבונית עבור חודש ${label} למייל ${INVOICE_EMAIL}.`,
    `הסכום צריך להתאים לדיווחי השיעורים שלך במערכת עבור ${label}. אם יש שיעורים שעוד לא דיווחת — נא לדווח עליהם לפני שליחת החשבונית.`,
    `התשלום יועבר ב-${pay}.`,
    'תודה!',
  ];
  return {
    whatsapp: lines.join('\n'),
    subject: `דרישת תשלום עבור ${label} — נא לשלוח ל-${INVOICE_EMAIL}`,
    text: lines.join('\n'),
    html: htmlWrap(paragraphsHtml(lines)),
  };
}

export function buildMissingReminderMessage(p: { name: string; month: string }): OutMessage {
  const label = hebrewMonthLabel(p.month);
  const lines = [
    `היי ${firstName(p.name)},`,
    `עדיין לא קיבלנו ממך דרישת תשלום / חשבונית עבור חודש ${label}.`,
    `נא לשלוח אותה בהקדם למייל ${INVOICE_EMAIL} כדי שנוכל להעביר את התשלום ב-${paymentDateLabel(p.month, PAYMENT_DAY)}.`,
    'תודה!',
  ];
  return {
    whatsapp: lines.join('\n'),
    subject: `תזכורת: חסרה דרישת תשלום עבור ${label}`,
    text: lines.join('\n'),
    html: htmlWrap(paragraphsHtml(lines)),
  };
}

export function buildGapMessage(p: {
  name: string;
  month: string;
  invoiceAmount: number;
  crmAmount: number;
  meetings: UnreportedMeeting[];
}): OutMessage {
  const label = hebrewMonthLabel(p.month);
  const head = [
    `היי ${firstName(p.name)},`,
    `קיבלנו את דרישת התשלום שלך עבור ${label} על סך ${formatIls(p.invoiceAmount)}, אבל לפי הדיווחים במערכת הסכום לחודש זה הוא ${formatIls(p.crmAmount)}.`,
  ];
  const meetingLines = p.meetings.map((m) => `• ${m.date} ${m.time} — ${m.cycleName}\n  לדיווח: ${m.link}`);
  const listIntro = p.meetings.length
    ? 'אלה השיעורים של החודש שעדיין לא דווחו כהתקיימו:'
    : 'לא מצאנו שיעורים פתוחים לדיווח בחודש זה — אם יש פער, נא לפרט ממה הוא נובע.';
  const tail = [
    'נא לדווח על השיעורים עד מחר (הקישורים בתוקף ל-24 שעות),',
    'ולהשיב להודעה זו עם הסבר מדוע הדיווח לא בוצע בזמן.',
    `אם לא יושלם הדיווח עד מחר, התשלום יועבר ב-${paymentDateLabel(p.month, DEFERRED_PAYMENT_DAY)} במקום ב-${paymentDateLabel(p.month, PAYMENT_DAY)}.`,
  ];
  const whatsapp = [...head, '', listIntro, ...meetingLines, '', ...tail].join('\n');
  const listHtml = p.meetings.length
    ? `<ul>${p.meetings.map((m) => `<li>${escapeHtml(`${m.date} ${m.time} — ${m.cycleName}`)} — <a href="${escapeHtml(m.link)}">לדיווח</a></li>`).join('')}</ul>`
    : '';
  return {
    whatsapp,
    subject: `פער בדרישת התשלום עבור ${label} — נדרש דיווח שיעורים`,
    text: whatsapp,
    html: htmlWrap(`${paragraphsHtml(head)}<p>${escapeHtml(listIntro)}</p>${listHtml}${paragraphsHtml(tail)}`),
  };
}

export function buildMatchedConfirmation(p: { name: string; month: string }): OutMessage {
  const label = hebrewMonthLabel(p.month);
  const lines = [
    `היי ${firstName(p.name)}, תודה! הדיווחים עבור ${label} תואמים כעת לדרישת התשלום.`,
    `התשלום יועבר ב-${paymentDateLabel(p.month, PAYMENT_DAY)}.`,
  ];
  return {
    whatsapp: lines.join('\n'),
    subject: `דרישת התשלום עבור ${label} אושרה`,
    text: lines.join('\n'),
    html: htmlWrap(paragraphsHtml(lines)),
  };
}

export function buildDeferredMessage(p: { name: string; month: string; invoiceAmount: number; crmAmount: number }): OutMessage {
  const label = hebrewMonthLabel(p.month);
  const lines = [
    `היי ${firstName(p.name)},`,
    `דרישת התשלום שלך עבור ${label} (${formatIls(p.invoiceAmount)}) עדיין גבוהה מהסכום המדווח במערכת (${formatIls(p.crmAmount)}).`,
    `לכן התשלום עבור ${label} יועבר ב-${paymentDateLabel(p.month, DEFERRED_PAYMENT_DAY)} במקום ב-${paymentDateLabel(p.month, PAYMENT_DAY)}.`,
    'נא להשלים את הדיווחים החסרים ולהשיב עם הסבר על הפער.',
  ];
  return {
    whatsapp: lines.join('\n'),
    subject: `התשלום עבור ${label} יועבר ב-${paymentDateLabel(p.month, DEFERRED_PAYMENT_DAY)}`,
    text: lines.join('\n'),
    html: htmlWrap(paragraphsHtml(lines)),
  };
}

export function buildHrAlert(p: {
  kind: 'missing' | 'deferred';
  name: string;
  month: string;
  invoiceAmount?: number | null;
  crmAmount: number;
}): OutMessage {
  const label = hebrewMonthLabel(p.month);
  const lines = p.kind === 'missing'
    ? [
      `⚠️ פרילנסר ללא דרישת תשלום: ${p.name}`,
      `חודש: ${label}`,
      `סכום לפי CRM: ${formatIls(p.crmAmount)}`,
      `לא התקבלה חשבונית עד ה-${MISSING_REMINDER_DAY} לחודש — נשלחה תזכורת.`,
    ]
    : [
      `⚠️ תשלום פרילנסר נדחה ל-${paymentDateLabel(p.month, DEFERRED_PAYMENT_DAY)}: ${p.name}`,
      `חודש: ${label}`,
      `חשבונית: ${formatIls(p.invoiceAmount ?? 0)} | לפי CRM: ${formatIls(p.crmAmount)}`,
      'הפרילנסר קיבל רשימת שיעורים לא מדווחים ולא השלים את הדיווח תוך יום.',
    ];
  return {
    whatsapp: lines.join('\n'),
    subject: p.kind === 'missing' ? `חסרה דרישת תשלום — ${p.name} (${label})` : `תשלום נדחה ל-30 — ${p.name} (${label})`,
    text: lines.join('\n'),
    html: htmlWrap(paragraphsHtml(lines)),
  };
}

// ─── Delivery ───────────────────────────────────────────────────────────────

interface Recipient { name: string; phone?: string | null; email?: string | null }

/**
 * WhatsApp via Green API (free text — same path as task reminders / manual instructor messages;
 * the Cloud API would need approved templates for business-initiated messages) + email.
 * Returns a compact log string; never throws.
 */
export async function deliver(to: Recipient, msg: OutMessage, tag: string): Promise<string> {
  if (isDryRun()) {
    console.log(`[FreelancerPay][DRY-RUN] ${tag} → ${to.name} (${to.phone || '-'} / ${to.email || '-'})\n${msg.whatsapp}`);
    return 'dry-run';
  }
  const parts: string[] = [];
  if (to.phone) {
    try {
      const r = await sendWhatsApp({ phone: to.phone, message: msg.whatsapp });
      parts.push(r.success ? 'wa=ok' : `wa=fail(${r.error || 'unknown'})`);
    } catch (e: any) {
      parts.push(`wa=fail(${e?.message || e})`);
    }
  } else parts.push('wa=no-phone');
  if (to.email) {
    try {
      await sendEmail({ to: to.email, subject: msg.subject, html: msg.html, text: msg.text, replyTo: INVOICE_EMAIL });
      parts.push('email=ok');
    } catch (e: any) {
      parts.push(`email=fail(${e?.message || e})`);
    }
  } else parts.push('email=no-email');
  return parts.join(' ');
}

const noteLine = (now: Date, text: string) => `[${now.toISOString()}] ${text}`;
const appendNote = (prev: string | null | undefined, line: string) => (prev ? `${prev}\n${line}` : line);

// ─── Data loading ───────────────────────────────────────────────────────────

const OPEN_MEETING_STATUSES = ['scheduled', 'postponed', 'pending_cancellation', 'pending_postponement'] as const;

function monthBounds(month: string) {
  return { gte: new Date(`${month}-01T00:00:00.000Z`), lt: new Date(`${shiftMonth(month, 1)}-01T00:00:00.000Z`) };
}

const pad2 = (n: number) => String(n).padStart(2, '0');
const fmtDate = (d: Date) => `${pad2(d.getUTCDate())}/${pad2(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}`;
const fmtTime = (d: Date | null) => (d ? `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}` : '');

export async function loadUnreportedMeetings(instructorId: string, month: string): Promise<UnreportedMeeting[]> {
  const meetings = await prisma.meeting.findMany({
    where: {
      instructorId,
      deletedAt: null,
      status: { in: [...OPEN_MEETING_STATUSES] },
      scheduledDate: monthBounds(month),
    },
    select: { id: true, scheduledDate: true, startTime: true, cycle: { select: { name: true } } },
    orderBy: [{ scheduledDate: 'asc' }, { startTime: 'asc' }],
  });
  const base = appBaseUrl();
  return meetings.map((m) => ({
    id: m.id,
    date: fmtDate(m.scheduledDate),
    time: fmtTime(m.startTime),
    cycleName: m.cycle?.name || 'שיעור',
    link: generateMeetingMagicLink(instructorId, m.id, base),
  }));
}

/** Freelancers with activity in `month`: any non-cancelled meeting, or salary-report pay > 0. */
async function loadMonthContext(month: string) {
  const [freelancers, report, meetingCounts, links, expenses, otherRequests] = await Promise.all([
    prisma.instructor.findMany({
      where: { employmentType: 'freelancer' },
      select: { id: true, name: true, phone: true, email: true },
    }),
    buildInstructorMonthlyReport(month),
    prisma.meeting.groupBy({
      by: ['instructorId'],
      where: { deletedAt: null, status: { notIn: ['cancelled', 'tentative'] }, scheduledDate: monthBounds(month) },
      _count: { _all: true },
    }),
    prisma.instructorExpenseSupplier.findMany({ select: { instructorId: true, supplierId: true, supplierName: true } }),
    prisma.companyExpense.findMany({
      where: {
        active: true,
        OR: [
          { activityMonth: month },
          { activityMonth: null, date: { gte: new Date(`${month}-25T00:00:00.000Z`), lt: new Date(`${shiftMonth(month, 1)}-25T00:00:00.000Z`) } },
          { activityMonth: null, date: null, isDraft: true },
        ],
      },
      orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
    }),
    prisma.freelancerPaymentRequest.findMany({
      where: { month: { not: month, gte: shiftMonth(month, -3) } },
      select: { invoiceExpenseIds: true },
    }),
  ]);
  const freelancerIds = new Set(freelancers.map((f) => f.id));
  const expected = freelancerExpectedByInstructor(report, freelancerIds);
  const withMeetings = new Set(meetingCounts.filter((c) => c._count._all > 0).map((c) => c.instructorId));
  const active = freelancers.filter((f) => withMeetings.has(f.id) || (expected.get(f.id)?.grandTotal ?? 0) > 0);
  const consumedIds = new Set(otherRequests.flatMap((r) => r.invoiceExpenseIds ?? []));
  return {
    freelancers: active,
    crmAmountOf: (id: string) => round2(expected.get(id)?.grandTotal ?? 0),
    matcher: makeFreelancerMatcher(links),
    expenses: expenses as unknown as InvoiceRow[],
    consumedIds,
  };
}

// ─── Cycle ──────────────────────────────────────────────────────────────────

export interface CycleSummary {
  month: string;
  dryRun: boolean;
  freelancers: number;
  created: number;
  requested: number;
  steps: Record<string, number>;
}

let running = false;

/**
 * One idempotent pass over last month's freelancers. Safe to run any number of times a day:
 * each message stage is claimed with a conditional update (status + empty stamp) before sending.
 */
export async function runFreelancerPaymentCycle(now: Date = new Date()): Promise<CycleSummary> {
  const today = israelToday(now);
  const month = shiftMonth(today.iso.slice(0, 7), -1);
  const dryRun = isDryRun();
  const summary: CycleSummary = { month, dryRun, freelancers: 0, created: 0, requested: 0, steps: {} };
  if (running) {
    console.warn('[FreelancerPay] previous run still in progress — skipped');
    return summary;
  }
  running = true;
  try {
    const ctx = await loadMonthContext(month);
    summary.freelancers = ctx.freelancers.length;
    const existing = await prisma.freelancerPaymentRequest.findMany({ where: { month } });
    const byInstructor = new Map(existing.map((r) => [r.instructorId, r]));

    for (const f of ctx.freelancers) {
      try {
        const crmAmount = ctx.crmAmountOf(f.id);
        let req = byInstructor.get(f.id) ?? null;

        // 1) Create the row (and ask for the invoice in the first days of the month).
        if (!req) {
          const sendAsk = today.day <= REQUEST_LAST_DAY;
          const msg = buildRequestMessage({ name: f.name, month });
          if (dryRun) {
            if (sendAsk) await deliver(f, msg, 'request');
            req = { status: 'requested', gapNotifiedAt: null, missingRemindedAt: null, matchedAt: null, deferredAt: null, notes: null } as any;
          } else {
            try {
              req = await prisma.freelancerPaymentRequest.create({
                data: {
                  instructorId: f.id,
                  month,
                  status: 'requested',
                  crmAmount,
                  requestedAt: sendAsk ? now : null,
                  lastCheckAt: now,
                  notes: noteLine(now, sendAsk ? 'request: sending' : `created on day ${today.day} — initial request not sent`),
                },
              });
            } catch (e: any) {
              if (e?.code !== 'P2002') throw e; // created concurrently — the other run owns the ask
              continue;
            }
            if (sendAsk) {
              const log = await deliver(f, msg, 'request');
              await prisma.freelancerPaymentRequest.update({
                where: { id: req!.id },
                data: { notes: appendNote(req!.notes, noteLine(now, `request: ${log}`)) },
              });
            }
          }
          summary.created++;
          if (sendAsk) summary.requested++;
        }

        // 2) Invoice check.
        const invoice = findFreelancerInvoice(ctx.expenses, { instructor: f, month, matcher: ctx.matcher, consumedIds: ctx.consumedIds });
        const step = decideStep(req as RequestState, { now, israelDay: today.day, crmAmount, invoice });
        const stepKey = step.kind === 'noop' ? `noop:${step.reason}` : step.kind;
        summary.steps[stepKey] = (summary.steps[stepKey] ?? 0) + 1;
        if (dryRun) {
          console.log(`[FreelancerPay][DRY-RUN] ${f.name} ${month}: crm=${crmAmount} invoice=${invoice.state === 'found' ? invoice.total : invoice.state} → ${stepKey}`);
          await executeStep(step, { f, month, crmAmount, invoice, now, req: req as any, dryRun: true });
          continue;
        }
        await executeStep(step, { f, month, crmAmount, invoice, now, req: req as any, dryRun: false });
      } catch (err) {
        console.error(`[FreelancerPay] ${f.name} (${f.id}) ${month} failed:`, err);
      }
    }
    console.log(`[FreelancerPay] ${month}${dryRun ? ' [DRY-RUN]' : ''}: ${JSON.stringify(summary)}`);
    return summary;
  } finally {
    running = false;
  }
}

type FreelancerRow = { id: string; name: string; phone: string | null; email: string | null };

async function executeStep(
  step: Step,
  c: {
    f: FreelancerRow;
    month: string;
    crmAmount: number;
    invoice: InvoiceLookup;
    now: Date;
    req: { id?: string; status: string; notes: string | null };
    dryRun: boolean;
  },
) {
  const { f, month, crmAmount, invoice, now, req, dryRun } = c;
  const hr = hrRecipient();
  const hrTo = { name: 'HR', phone: hr.phone, email: hr.email };
  const invoiceData = invoice.state === 'found'
    ? {
      invoiceAmount: invoice.total,
      invoiceAmountExcludeVat: invoice.excludeVat,
      invoiceExpenseId: invoice.primaryId,
      invoiceExpenseIds: invoice.ids,
    }
    : {};

  // Claim: move the row out of its current stage only if nobody else did (and the stamp is empty).
  const claim = async (stamp: 'missingRemindedAt' | 'matchedAt' | 'gapNotifiedAt' | 'deferredAt', data: Record<string, unknown>) => {
    if (dryRun) return true;
    const { count } = await prisma.freelancerPaymentRequest.updateMany({
      where: { id: req.id, status: req.status, [stamp]: null },
      data: { ...data, [stamp]: now, crmAmount, lastCheckAt: now },
    });
    return count === 1;
  };
  const log = async (line: string) => {
    if (dryRun) return;
    const fresh = await prisma.freelancerPaymentRequest.findUnique({ where: { id: req.id }, select: { notes: true } });
    await prisma.freelancerPaymentRequest.update({
      where: { id: req.id },
      data: { notes: appendNote(fresh?.notes, noteLine(now, line)) },
    });
  };

  switch (step.kind) {
    case 'noop': {
      if (dryRun || step.reason.startsWith('final:')) return;
      await prisma.freelancerPaymentRequest.update({
        where: { id: req.id },
        data: {
          crmAmount,
          lastCheckAt: now,
          ...(step.reason === 'gap_waiting' ? invoiceData : {}),
        },
      });
      return;
    }
    case 'missing_reminder': {
      if (!(await claim('missingRemindedAt', { status: 'missing_reminded' }))) return;
      const a = await deliver(f, buildMissingReminderMessage({ name: f.name, month }), 'missing_reminder');
      const b = await deliver(hrTo, buildHrAlert({ kind: 'missing', name: f.name, month, crmAmount }), 'hr_missing');
      await log(`missing_reminder: freelancer ${a}; hr ${b}`);
      return;
    }
    case 'matched': {
      const data = { status: 'matched', underBilled: step.match.underBilled, invoiceFoundAt: now, ...invoiceData };
      if (!(await claim('matchedAt', data))) return;
      let line = `matched: diff=${step.match.diff}${step.match.underBilled ? ' (under-billed)' : ''}`;
      if (step.confirm) line += `; confirmation ${await deliver(f, buildMatchedConfirmation({ name: f.name, month }), 'matched_confirmation')}`;
      await log(line);
      return;
    }
    case 'gap': {
      if (!(await claim('gapNotifiedAt', { status: 'gap_notified', invoiceFoundAt: now, ...invoiceData }))) return;
      const meetings = await loadUnreportedMeetings(f.id, month);
      const amount = invoice.state === 'found' ? invoice.total : 0;
      const r = await deliver(f, buildGapMessage({ name: f.name, month, invoiceAmount: amount, crmAmount, meetings }), 'gap');
      await log(`gap: invoice=${amount} crm=${crmAmount} open_meetings=${meetings.length}; ${r}`);
      return;
    }
    case 'deferred': {
      if (!(await claim('deferredAt', { status: 'deferred', ...invoiceData }))) return;
      const amount = invoice.state === 'found' ? invoice.total : 0;
      const a = await deliver(f, buildDeferredMessage({ name: f.name, month, invoiceAmount: amount, crmAmount }), 'deferred');
      const b = await deliver(hrTo, buildHrAlert({ kind: 'deferred', name: f.name, month, invoiceAmount: amount, crmAmount }), 'hr_deferred');
      await log(`deferred: invoice=${amount} crm=${crmAmount}; freelancer ${a}; hr ${b}`);
      return;
    }
  }
}

// ─── HR read API helper ─────────────────────────────────────────────────────

export async function listFreelancerPaymentRequests(month: string) {
  const rows = await prisma.freelancerPaymentRequest.findMany({
    where: { month },
    include: { instructor: { select: { id: true, name: true, phone: true, email: true } } },
    orderBy: [{ status: 'asc' }, { createdAt: 'asc' }],
  });
  return rows.map((r) => ({
    ...r,
    crmAmount: r.crmAmount === null ? null : Number(r.crmAmount),
    invoiceAmount: r.invoiceAmount === null ? null : Number(r.invoiceAmount),
    invoiceAmountExcludeVat: r.invoiceAmountExcludeVat === null ? null : Number(r.invoiceAmountExcludeVat),
  }));
}

// ─── Scheduler ──────────────────────────────────────────────────────────────

let tasks: ScheduledTask[] = [];

export function initFreelancerPaymentScheduler() {
  tasks.forEach((t) => t.stop());
  tasks = [];
  if (!isFlowEnabled()) {
    console.log('[FreelancerPay] FREELANCER_PAY_FLOW_ENABLED!=true — freelancer payment flow disabled');
    return;
  }
  const run = (label: string) => () => {
    runFreelancerPaymentCycle().catch((err) => console.error(`[FreelancerPay] ${label} run failed:`, err));
  };
  // 1st of the month 09:00 — the invoice request; daily 09:30 + 15:30 — invoice checks.
  tasks.push(cron.schedule('0 9 1 * *', run('monthly request'), { timezone: TZ }));
  tasks.push(cron.schedule('30 9,15 * * *', run('daily check'), { timezone: TZ }));
  console.log(`   ✓ Freelancer payment flow: 1st 09:00 request + daily 09:30/15:30 checks${isDryRun() ? ' [DRY-RUN]' : ''}`);
}

export function stopFreelancerPaymentScheduler() {
  tasks.forEach((t) => t.stop());
  tasks = [];
}
