/**
 * WhatsApp Cloud API Integration
 * Inbox management for HaiTech CRM
 */

import { Router, Request, Response } from 'express';
import { prisma } from '../utils/prisma.js';
import { authenticate } from '../middleware/auth.js';
import { findOrCreateCustomer } from '../utils/lead-customer.js';
import { findOrCreateLeadAppointment } from '../utils/lead-dedup.js';
import { config } from '../config.js';
import jwt from 'jsonwebtoken';
import OpenAI from 'openai';
import axios from 'axios';
import { sendEmail } from '../services/email/sender.js';
import { notifyLeadWelcomeFailed } from '../services/notifications.js';
import { describeMetaStatusError } from '../utils/meta-status-error.js';
import { sendWhatsAppToChat } from '../services/messaging.js';
import { detectHandoffPromise, buildCallbackGroupAlert } from '../services/wa-handoff-promise.js';
import { handleStatusReply, parseInstructorStatusReply } from '../services/whatsapp-reminder.service.js';
import { addWaSseClient, broadcastWaSSE as broadcastSSE, removeWaSseClient } from '../services/wa-events.js';
import { sanitizeLeadEmail, shouldSendPromisedEmailAlert } from '../utils/wa-lead-extraction.js';
import {
  applyJevRouting,
  getJevMode,
  buildComplexityState,
  classifyReplyComplexity,
  decideModelTier,
  getJevModelRoutingHumanMode,
  getJevModelRoutingMode,
  type JevComplexityResult,
  type ModelTierDecision,
} from '../services/jev-intent.js';
import {
  generateReply,
  isAnthropicCreditError,
  LlmBothProvidersFailedError,
  type ChatTurn,
  type SystemParts,
} from '../services/llm-reply.js';
import { extractInboundText } from '../utils/wa-inbound-text.js';
import {
  aggregateLeadSources,
  applyWebsiteAttribution,
  fetchLeadSourceRows,
  safeDecodeURIComponent,
  splitWaRefCode,
} from '../services/wa-lead-source.js';
import { AppError } from '../middleware/errorHandler.js';
import {
  initBotConfigFromDB,
  getSystemPrompt,
  getKnowledgeBase,
  getBotConfig,
  updateBotConfig,
} from '../services/wa-bot-config.js';

const router = Router();

// ============================================================
// Config
// ============================================================
const WA_API_URL = 'https://graph.facebook.com/v19.0';
const PHONE_NUMBER_ID = process.env.WA_PHONE_NUMBER_ID!;
const ACCESS_TOKEN = process.env.WA_ACCESS_TOKEN!;
const VERIFY_TOKEN = process.env.WA_VERIFY_TOKEN || 'haitech-wa-verify-2026';
const AI_IDLE_MS = 10 * 60 * 1000; // 10 min after last message → extract lead summary

// Optional inbound router: keep Meta webhook on the CRM, but forward selected
// WhatsApp phone-number traffic to an external agent instead of processing it here.
// Disabled by default until WA_INBOUND_FORWARD_WEBHOOK_URL is configured.
const WA_INBOUND_FORWARD_PHONE_NUMBER_ID = process.env.WA_INBOUND_FORWARD_PHONE_NUMBER_ID || '';
const WA_INBOUND_FORWARD_WEBHOOK_URL = process.env.WA_INBOUND_FORWARD_WEBHOOK_URL || '';
const WA_INBOUND_FORWARD_SECRET = process.env.WA_INBOUND_FORWARD_SECRET || '';
const WA_INBOUND_FORWARD_TIMEOUT_MS = parseInt(process.env.WA_INBOUND_FORWARD_TIMEOUT_MS || '5000', 10);

// Inbound-message alert to a Green API group when a customer "wakes up" after silence.
// Only fires when the conversation's prior activity was ≥ WA_QUIET_WAKEUP_HOURS ago
// (or it's a brand-new conversation). Prevents alert spam during active back-and-forth.
const WA_QUIET_WAKEUP_HOURS = parseFloat(process.env.WA_QUIET_WAKEUP_HOURS || '3');
const WA_INBOUND_ALERT_GROUP_ID = process.env.WA_INBOUND_ALERT_GROUP_ID || '120363308669020817@g.us';
// Callback requests (customer asked / bot escalated / bot promised a human) — set to '' to disable.
const WA_CALLBACK_ALERT_CHAT_ID = process.env.WA_CALLBACK_ALERT_CHAT_ID ?? WA_INBOUND_ALERT_GROUP_ID;
const WA_AI_FAILURE_ALERT_COOLDOWN_MINUTES = parseInt(process.env.WA_AI_FAILURE_ALERT_COOLDOWN_MINUTES || '30', 10);
const APP_URL = process.env.FRONTEND_URL || 'https://crm.orma-ai.com';

// Multi-number support: phoneNumberId → wabaId mapping
const PHONE_WABA_MAP: Record<string, string> = {
  [process.env.WA_PHONE_NUMBER_ID || '']: process.env.WA_WABA_ID || process.env.WA_CLOUD_WABA_ID || '',
  [process.env.WA_PHONE_NUMBER_ID_2 || '']: process.env.WA_WABA_ID_2 || '',
};
function getWabaId(phoneNumberId?: string | null): string {
  if (phoneNumberId && PHONE_WABA_MAP[phoneNumberId]) return PHONE_WABA_MAP[phoneNumberId];
  return process.env.WA_WABA_ID || process.env.WA_CLOUD_WABA_ID || '';
}

function cleanContactValue(value?: string | null): string {
  return (value || '').trim().replace(/\s+/g, ' ');
}

function digitsOnly(value?: string | null): string {
  return (value || '').replace(/\D/g, '');
}

function looksLikeEmail(value?: string | null): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanContactValue(value));
}

function looksLikePhoneNumber(value?: string | null): boolean {
  const clean = cleanContactValue(value);
  return digitsOnly(clean).length >= 7 && !/[A-Za-zא-ת]/.test(clean);
}

function isUsablePersonName(value?: string | null): boolean {
  const clean = cleanContactValue(value);
  return Boolean(clean) && !looksLikeEmail(clean) && !looksLikePhoneNumber(clean);
}

async function findCrmCustomerNameForWhatsAppPhone(phone?: string | null): Promise<string> {
  const last9 = digitsOnly(phone).slice(-9);
  if (!last9) return '';

  const customer = await prisma.customer.findFirst({
    where: {
      deletedAt: null,
      phone: { endsWith: last9 },
    },
    select: { name: true },
  });

  return cleanContactValue(customer?.name);
}

async function findCrmProfileForWhatsAppPhone(
  phone: string,
  conversationType: 'customer' | 'instructor',
): Promise<{ profileType: 'customer' | 'instructor'; profileId: string; profileName: string; profileUrl: string } | null> {
  const last9 = digitsOnly(phone).slice(-9);
  if (!last9) return null;

  const [customer, instructor] = await Promise.all([
    prisma.customer.findFirst({
      where: {
        deletedAt: null,
        phone: { endsWith: last9 },
      },
      select: { id: true, name: true },
    }),
    prisma.instructor.findFirst({
      where: {
        phone: { endsWith: last9 },
      },
      select: { id: true, name: true, phone: true },
    }),
  ]);

  if (conversationType === 'instructor' && instructor) {
    return {
      profileType: 'instructor',
      profileId: instructor.id,
      profileName: instructor.name,
      profileUrl: `/instructors?status=all&search=${encodeURIComponent(instructor.phone || instructor.name)}`,
    };
  }

  if (customer) {
    return {
      profileType: 'customer',
      profileId: customer.id,
      profileName: customer.name,
      profileUrl: `/customers/${customer.id}`,
    };
  }

  if (instructor) {
    return {
      profileType: 'instructor',
      profileId: instructor.id,
      profileName: instructor.name,
      profileUrl: `/instructors?status=all&search=${encodeURIComponent(instructor.phone || instructor.name)}`,
    };
  }

  return null;
}

async function resolveWhatsAppContactName(phone: string, metaName?: string | null, currentName?: string | null): Promise<string> {
  const crmName = await findCrmCustomerNameForWhatsAppPhone(phone);
  if (isUsablePersonName(crmName)) return crmName;

  const cleanMetaName = cleanContactValue(metaName);
  if (isUsablePersonName(cleanMetaName)) return cleanMetaName;

  const cleanCurrentName = cleanContactValue(currentName);
  if (isUsablePersonName(cleanCurrentName)) return cleanCurrentName;

  if (looksLikeEmail(cleanMetaName)) return cleanMetaName;
  if (looksLikeEmail(cleanCurrentName)) return cleanCurrentName;

  return phone;
}

async function forwardInboundWebhookChangeToAgent(originalBody: any, entry: any, change: any): Promise<boolean> {
  const phoneNumberId = change?.value?.metadata?.phone_number_id;
  if (!WA_INBOUND_FORWARD_PHONE_NUMBER_ID || phoneNumberId !== WA_INBOUND_FORWARD_PHONE_NUMBER_ID) return false;

  if (!WA_INBOUND_FORWARD_WEBHOOK_URL) {
    console.warn(`[WA] Inbound forward target matched phoneNumberId=${phoneNumberId}, but WA_INBOUND_FORWARD_WEBHOOK_URL is not configured; processing in CRM`);
    return false;
  }

  const forwardedBody = {
    ...originalBody,
    entry: [{
      ...entry,
      changes: [change],
    }],
  };

  try {
    await axios.post(WA_INBOUND_FORWARD_WEBHOOK_URL, forwardedBody, {
      timeout: WA_INBOUND_FORWARD_TIMEOUT_MS,
      headers: {
        'Content-Type': 'application/json',
        ...(WA_INBOUND_FORWARD_SECRET ? { 'x-wa-router-secret': WA_INBOUND_FORWARD_SECRET } : {}),
      },
    });
    console.log(`[WA] Forwarded inbound webhook change for phoneNumberId=${phoneNumberId} to external agent`);
    return true;
  } catch (err: any) {
    // Fail closed for routed phone numbers: once this number is assigned to an
    // external agent, the CRM must not also process/reply to the same inbound
    // message. Log the failure and acknowledge the change as routed so Meta
    // will not trigger duplicate CRM handling.
    console.error('[WA] Inbound forward error; skipping CRM handling for routed phone number:', err.response?.data || err.message);
    return true;
  }
}
// All active phone numbers (for new conversation picker)
const ACTIVE_PHONES: { phoneNumberId: string; businessPhone: string; label: string }[] = [
  { phoneNumberId: process.env.WA_PHONE_NUMBER_ID || '', businessPhone: '+972533027763', label: 'Bot Hai.tech (+972 53 302 7763)' },
  ...(process.env.WA_PHONE_NUMBER_ID_2 ? [{ phoneNumberId: process.env.WA_PHONE_NUMBER_ID_2, businessPhone: '+972533009742', label: 'Bot Hai.Tech (+972 53 300 9742)' }] : []),
];
const LEAD_BUSINESS_PHONE = '+972533009742';

function normalizeConversationPhone(phone: string | null | undefined): string | null {
  const digits = (phone || '').replace(/\D/g, '');
  if (!digits) return null;
  if (digits.startsWith('972')) return digits;
  if (digits.startsWith('0')) return `972${digits.slice(1)}`;
  if (digits.length === 9) return `972${digits}`;
  return digits;
}

function conversationPhoneVariants(phone: string | null | undefined): string[] {
  const normalized = normalizeConversationPhone(phone);
  if (!normalized) return [];

  const variants = new Set<string>([normalized]);
  if (normalized.startsWith('972')) {
    variants.add(`0${normalized.slice(3)}`);
  }
  return Array.from(variants);
}

async function getInstructorConversationPhones(): Promise<string[]> {
  const instructors = await prisma.instructor.findMany({
    select: { phone: true },
  });

  return Array.from(new Set(instructors.flatMap(i => conversationPhoneVariants(i.phone))));
}

// OpenAI
const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

// Bot data (system prompt + knowledge base) lives in services/wa-bot-config.ts:
// files as defaults (loaded on import), DB overrides at startup.
// Fire-and-forget at startup
initBotConfigFromDB();

// ============================================================
// Meta WhatsApp Cloud API helper
// ============================================================
async function sendWhatsAppMessage(phone: string, text: string, phoneNumberId?: string | null): Promise<string | null> {
  const fromId = phoneNumberId || PHONE_NUMBER_ID;
  try {
    const res = await axios.post(
      `${WA_API_URL}/${fromId}/messages`,
      {
        messaging_product: 'whatsapp',
        to: phone,
        type: 'text',
        text: { body: text }
      },
      { headers: { Authorization: `Bearer ${ACCESS_TOKEN}`, 'Content-Type': 'application/json' } }
    );
    return res.data?.messages?.[0]?.id || null;
  } catch (err: any) {
    console.error('[WA] Send error:', err.response?.data || err.message);
    return null;
  }
}

// ============================================================
// Quiet-wakeup alert — notify management when a customer breaks silence
// ============================================================
async function maybeAlertQuietWakeup(
  conversationId: string,
  newMessageId: string,
  text: string,
  displayName: string
): Promise<void> {
  if (!WA_INBOUND_ALERT_GROUP_ID) return;

  // Look at the message immediately before the one we just stored, in either direction.
  const prior = await prisma.waMessage.findFirst({
    where: { conversationId, NOT: { id: newMessageId } },
    orderBy: { createdAt: 'desc' },
    select: { createdAt: true },
  });

  const thresholdMs = WA_QUIET_WAKEUP_HOURS * 60 * 60 * 1000;
  const isQuietWakeup = !prior || (Date.now() - prior.createdAt.getTime()) >= thresholdMs;
  if (!isQuietWakeup) return;

  const link = `${APP_URL}/whatsapp?conv=${conversationId}`;
  const snippet = text.length > 200 ? text.slice(0, 200) + '…' : text;
  const message = `🔔 לקוח חזר מהשקט\n\nמאת: ${displayName}\n"${snippet}"\n\n🔗 ${link}`;

  const result = await sendWhatsAppToChat(WA_INBOUND_ALERT_GROUP_ID, message);
  if (!result.success) {
    console.error(`[WA] quiet-wakeup alert send failed: ${result.error}`);
  } else {
    console.log(`[WA] quiet-wakeup alert sent for conv ${conversationId} (prior=${prior?.createdAt?.toISOString() || 'none'})`);
  }
}

function isOpenAICreditError(error: unknown): boolean {
  const err = error as {
    status?: number;
    statusCode?: number;
    code?: string;
    message?: string;
    error?: { code?: string; message?: string; type?: string };
  };
  const status = err?.status || err?.statusCode;
  const code = `${err?.code || ''} ${err?.error?.code || ''}`.toLowerCase();
  const message = `${err?.message || ''} ${err?.error?.message || ''}`.toLowerCase();

  return status === 429 && (
    code.includes('insufficient_quota') ||
    message.includes('no credits remaining') ||
    message.includes('billing') ||
    message.includes('quota')
  );
}

interface CreditAlertParams {
  conversationId: string;
  phone: string;
  displayName?: string | null;
  inboundText?: string | null;
  error: unknown;
}

const CREDIT_ALERT_PROVIDERS = {
  openai: {
    label: 'OpenAI',
    defaultError: 'OpenAI 429 / no credits remaining',
    billingUrl: 'https://platform.openai.com/settings/organization/billing/overview',
  },
  anthropic: {
    label: 'Anthropic',
    defaultError: 'Anthropic credit balance too low',
    billingUrl: 'https://console.anthropic.com/settings/billing',
  },
} as const;

const lastCreditAlertAt: Record<keyof typeof CREDIT_ALERT_PROVIDERS, number> = { openai: 0, anthropic: 0 };

async function alertProviderCreditIssue(provider: keyof typeof CREDIT_ALERT_PROVIDERS, params: CreditAlertParams): Promise<void> {
  if (!WA_INBOUND_ALERT_GROUP_ID) return;
  const { label, defaultError, billingUrl } = CREDIT_ALERT_PROVIDERS[provider];

  const now = Date.now();
  const cooldownMs = Math.max(WA_AI_FAILURE_ALERT_COOLDOWN_MINUTES, 1) * 60 * 1000;
  if (now - lastCreditAlertAt[provider] < cooldownMs) {
    console.warn(`[WA] ${label} credit alert throttled for conv ${params.conversationId}`);
    return;
  }
  lastCreditAlertAt[provider] = now;

  const link = `${APP_URL}/whatsapp?conv=${params.conversationId}`;
  const snippet = (params.inboundText || '').trim();
  const shortSnippet = snippet.length > 200 ? snippet.slice(0, 200) + '…' : snippet;
  const errorMessage = ((params.error as { message?: string } | null)?.message || defaultError)
    .replace(/\s+/g, ' ')
    .slice(0, 220);

  const message = [
    '🚨 תקלה קריטית בבוט הוואטסאפ',
    '',
    `הבוט קיבל הודעה מלקוח אבל לא הצליח לייצר תגובה אוטומטית כי ${label} החזיר שאין קרדיטים/מכסה זמינה.`,
    '',
    `לקוח: ${params.displayName || params.phone}`,
    `טלפון: ${params.phone}`,
    shortSnippet ? `הודעה: "${shortSnippet}"` : null,
    `שיחה ב-CRM: ${link}`,
    '',
    `שגיאה: ${errorMessage}`,
    `לטיפול בבילינג: ${billingUrl}`,
  ].filter(Boolean).join('\n');

  const result = await sendWhatsAppToChat(WA_INBOUND_ALERT_GROUP_ID, message);
  if (!result.success) {
    console.error(`[WA] ${label} credit alert send failed: ${result.error}`);
  } else {
    console.log(`[WA] ${label} credit alert sent for conv ${params.conversationId}`);
  }
}

function alertOpenAICreditIssue(params: CreditAlertParams): Promise<void> {
  return alertProviderCreditIssue('openai', params);
}

function alertAnthropicCreditIssue(params: CreditAlertParams): Promise<void> {
  return alertProviderCreditIssue('anthropic', params);
}

// ============================================================
// AI support guardrails
// ============================================================
function containsContactLoopReferral(replyText: string | null | undefined): boolean {
  if (!replyText) return false;

  const text = String(replyText).toLowerCase();

  const whatsappLinkPattern = /wa\.me\/[\d+]*972\d+|api\.whatsapp\.com|צור קשר בוואטסאפ|קישור לוואטסאפ/;
  const supportWhatsappPattern = /(פנה|לפנות|תפנה|צרו קשר|צור קשר|ממליץ).*?(תמיכה|צוות|נציג).*?(וואטסאפ|whatsapp)/s;
  const siteOrWhatsappPattern = /(אתר|האתר).*?(או|\/).*?(וואטסאפ|whatsapp)|(וואטסאפ|whatsapp).*?(או|\/).*?(אתר|האתר)/s;

  return whatsappLinkPattern.test(text) ||
    supportWhatsappPattern.test(text) ||
    siteOrWhatsappPattern.test(text);
}

function isExistingCustomerSupportRequest(userText: string | null | undefined): boolean {
  if (!userText) return false;

  const text = String(userText).toLowerCase();
  return /(גישה|הרשאה|הרשאות|התחבר|התחברות|סיסמה|חשבון|הקורס נעלם|לא מופיע|לא מצליח|לא מצליחה|תקלה|בעיה|שילמתי|תשלום|רכשתי|קניתי|החזר)/.test(text);
}

function buildHumanEscalationReply(userText: string | null | undefined): string {
  const hasEmail = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(userText || '');

  if (hasEmail) {
    return 'אני מבין/ה, זה באמת מתסכל.\nאני מעביר/ה את זה לנציג אנושי לבדיקה לפי הפרטים ששלחת. יחזרו אליך כאן בהקדם 🙏';
  }

  return 'אני מבין/ה, זה באמת מתסכל.\nאני מעביר/ה את זה לנציג אנושי לבדיקה — אין צורך לפנות שוב לוואטסאפ, זה כבר הערוץ הנכון.\n\nכדי שנאתר את החשבון מהר: מה המייל שאיתו נרשמת לקורס?';
}

function websitePageForPrompt(url: string): string {
  try {
    const u = new URL(url);
    return `${u.hostname}${safeDecodeURIComponent(u.pathname)}`;
  } catch {
    return safeDecodeURIComponent(url).slice(0, 200);
  }
}

function extractReferralContext(msg: any) {
  const referral = msg?.referral;
  if (!referral || typeof referral !== 'object') return null;

  return {
    referralSourceId: referral.source_id ? String(referral.source_id) : undefined,
    referralSourceType: referral.source_type ? String(referral.source_type) : undefined,
    referralHeadline: referral.headline ? String(referral.headline) : undefined,
    referralBody: referral.body ? String(referral.body) : undefined,
    referralSourceUrl: referral.source_url ? String(referral.source_url) : undefined,
    referralClickId: referral.ctwa_clid ? String(referral.ctwa_clid) : undefined,
  };
}

function buildReferralPromptContext(conv: any): string {
  // Website click (hai.tech WhatsApp button): not a Meta ad — give the bot only the page the lead came from
  // (never the ref code / utm internals).
  if (conv.referralSourceType === 'website') {
    if (!conv.referralSourceUrl) return '';
    return `
הקשר: הלקוח לחץ על כפתור וואטסאפ באתר דרך ההייטק בעמוד: ${websitePageForPrompt(conv.referralSourceUrl)}
אם הלקוח שואל "על זה" / "אפשר פרטים?" — התייחס לנושא של העמוד הזה כהקשר המרכזי, בלי להמציא פרטים שלא נמצאים ב-Knowledge Base.
`;
  }

  const parts = [
    conv.referralHeadline ? `כותרת מודעה: ${conv.referralHeadline}` : null,
    conv.referralBody ? `טקסט מודעה: ${conv.referralBody}` : null,
    conv.referralSourceType ? `סוג מקור: ${conv.referralSourceType}` : null,
    conv.referralSourceUrl ? `קישור מקור: ${conv.referralSourceUrl}` : null,
  ].filter(Boolean);

  if (parts.length === 0) return '';

  return `
הקשר ממודעת Meta/WhatsApp:
${parts.join('\n')}

אם הלקוח שואל "על זה", "אפשר פרטים?", "מידע נוסף", "אני מעוניין/ת", "מעוניין בפרטים" או פנייה כללית דומה — התייחס למודעה הזו כהקשר המרכזי. אל תשאל "על איזה נושא?" כתשובה ראשונה.

תגובה ראשונה אחרי גילוי עניין ממודעה חייבת להיות קצרה:
1. להסביר במשפט אחד שדרך ההייטק מציעה חוגי טכנולוגיה לילדים ונוער: תכנות, גיימינג יוצר, רובלוקס/מיינקראפט ובינה מלאכותית, בהתאם לגיל ולעניין.
2. אם המודעה מזכירה נושא ספציפי, להזכיר אותו בקצרה בלי להמציא פרטים שלא נמצאים ב-Knowledge Base.
3. להציע שנציג מדרך ההייטק יחזור בהקדם להתאמה והרשמה.
4. לשאול רק שאלה אחת בסוף, למשל: "תרצה/י שנציג יחזור אליך בהקדם?"

אל תיכנס ללופ של שאלות התאמה לפני שהצעת חזרת נציג.
`;
}

// ============================================================
// AI Response generation (mirrors bot logic)
// ============================================================
/**
 * System prompt split into a static prefix (prompt + KB, cacheable) and the per-conversation tail.
 * head + tail is byte-identical to the single system prompt the bot has always sent to gpt-4o.
 */
function buildBotSystemParts(conv: any): SystemParts {
  const systemPrompt = getSystemPrompt();
  const knowledgeBase = getKnowledgeBase();
  const head = `${systemPrompt}

---
## Knowledge Base (מידע על דרך ההייטק)

${JSON.stringify(knowledgeBase, null, 2)}
`;
  const tail = `
---
## הקשר שיחה

מספר טלפון: ${conv.phone}
${conv.contactName ? `שם: ${conv.contactName}` : ''}
${conv.childName ? `שם הילד: ${conv.childName}` : ''}
${conv.summary ? `סיכום קודם: ${conv.summary}` : ''}${conv.leadInterest ? `\nהליד השאיר פרטים בטופס עם תחום עניין: ${conv.leadInterest}${conv.leadSource ? ` (מקור: ${conv.leadSource})` : ''}. התאם את השיחה לתחום העניין הזה.` : ''}
${buildReferralPromptContext(conv)}

---
## כלל אנטי-לופ (חובה!)
אל תחזור על תשובה שכבר נתת בשיחה הזו. אם שאלתם אותך משהו שכבר ענית עליו — ענה אחרת או הפנה לנציג. אם הלקוח אמר שלא שאל על נושא מסוים — אל תחזור לאותו נושא. הסתכל על ההיסטוריה ותן תשובה שלא כבר נאמרה.
`;
  return { head, tail };
}

/** Bot reply plus what produced it (stored on the outbound wa_messages row). */
interface AIReplyText {
  kind: 'reply';
  text: string | null;
  model: string;
  tokensUsed: number | null;
  route: string | null;
}

/** Jev complexity routing said `human` with JEV_MODEL_ROUTING_HUMAN=escalate → no bot reply, staff callback instead. */
interface AIReplyEscalate {
  kind: 'escalate';
}

type AIReplyOutcome = AIReplyText | AIReplyEscalate;

function describeJevRoute(mode: string, result: JevComplexityResult | null, decision: ModelTierDecision): string {
  const jev = result ? `${result.complexity}@${result.confidence.toFixed(2)}` : 'none';
  return `routing=${mode} jev=${jev} tier=${decision.tier}${decision.escalate ? ' escalate' : ''}`;
}

/** Latest lead form interest for this phone (last 9 digits match), within 60 days. */
async function findLatestLeadInterestForPhone(phone?: string | null): Promise<{ interest: string | null; source: string | null } | null> {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.length < 9) return null;
  const tail = digits.slice(-9);
  try {
    const rows = await prisma.$queryRaw<Array<{ interest: string | null; source: string | null }>>`
      SELECT interest, source FROM lead_appointments
      WHERE right(regexp_replace(customer_phone, '\D', '', 'g'), 9) = ${tail}
        AND interest IS NOT NULL AND created_at > now() - interval '60 days'
      ORDER BY created_at DESC LIMIT 1`;
    return rows[0] ?? null;
  } catch (err) {
    console.warn('[WA] lead interest lookup failed:', (err as Error).message);
    return null;
  }
}

async function generateAIReply(conversationId: string): Promise<AIReplyOutcome | null> {
  const messages = await prisma.waMessage.findMany({
    where: { conversationId },
    orderBy: { createdAt: 'desc' },
    take: 15
  });
  messages.reverse(); // Now newest 15 messages in chronological order

  const conv = await prisma.waConversation.findUnique({ where: { id: conversationId } });
  if (!conv) return null;

  const latestLead = await findLatestLeadInterestForPhone(conv.phone);
  const system = buildBotSystemParts({ ...conv, leadInterest: latestLead?.interest ?? null, leadSource: latestLead?.source ?? null });

  // Messages to exclude from GPT history to prevent looping
  const BOT_SKIP_PHRASES = [
    'אני יכול לעזור רק עם מידע על קורסים ושירותי דרך ההייטק',
    'קיבלנו את בקשתך 😊 נציג מדרך ההייטק יחזור'
  ];

  const chatMessages: ChatTurn[] = [];
  const seenOutboundContents = new Set<string>();

  for (const m of messages) {
    // Skip certain outbound messages from history — prevents GPT from looping
    if (m.direction === 'outbound' && BOT_SKIP_PHRASES.some(p => m.content.includes(p))) continue;

    // Deduplicate outbound messages — skip if identical content appeared before in this history window
    // This prevents GPT from repeating the same response when it sees its own pattern in context
    if (m.direction === 'outbound') {
      const normalized = m.content.trim().slice(0, 80); // compare first 80 chars
      if (seenOutboundContents.has(normalized)) continue;
      seenOutboundContents.add(normalized);
    }

    chatMessages.push({
      role: m.direction === 'inbound' ? 'user' : 'assistant',
      content: m.content
    });
  }

  // Nothing new to answer: when the latest kept turn is the bot's own (e.g. a second inbound message
  // in a burst whose queued run starts after the first reply was saved), skip. Anthropic models reject
  // a conversation that ends with an assistant turn (no prefill support).
  if (chatMessages.length === 0 || chatMessages[chatMessages.length - 1].role === 'assistant') {
    console.log(`[WA] skip AI reply conv=${conversationId}: latest turn is already the bot's`);
    return null;
  }

  // Jev complexity routing (JEV_MODEL_ROUTING). off → no call; shadow → classify in parallel, log only;
  // on → classify first, then pick the tier / escalate. Any failure → strong model.
  const routingMode = getJevModelRoutingMode();
  let decision: ModelTierDecision = { tier: 'strong', escalate: false };
  let route: string | null = null;
  let shadowClassification: Promise<JevComplexityResult | null> | null = null;

  if (routingMode === 'on') {
    // A message queued behind an escalation (reply lock) must not reply or escalate again.
    if (!conv.aiEnabled) return null;
    const result = await classifyReplyComplexity(buildComplexityState(messages));
    decision = decideModelTier(result, routingMode, getJevModelRoutingHumanMode());
    route = describeJevRoute(routingMode, result, decision);
    console.log(`[WA][Jev] conv=${conversationId} ${route}`);
    if (decision.escalate) return { kind: 'escalate' };
  } else if (routingMode === 'shadow') {
    shadowClassification = classifyReplyComplexity(buildComplexityState(messages));
  }

  const llm = await generateReply({ system, history: chatMessages, tier: decision.tier });

  if (shadowClassification) {
    const result = await shadowClassification;
    const wouldBe = decideModelTier(result, 'on', getJevModelRoutingHumanMode());
    route = `${describeJevRoute('shadow', result, { tier: 'strong', escalate: false })} would=${wouldBe.tier}${wouldBe.escalate ? '+escalate' : ''}`;
    console.log(`[WA][Jev] conv=${conversationId} ${route}`);
  }
  if (llm.fellBack) route = `${route ? `${route} ` : ''}fellBack=${llm.provider}`;

  let replyText = llm.text;
  const latestInboundText = [...messages].reverse().find(m => m.direction === 'inbound')?.content || '';

  if (replyText && containsContactLoopReferral(replyText) && isExistingCustomerSupportRequest(latestInboundText)) {
    console.log('[WA Guardrail] Replaced WhatsApp contact-loop referral with human escalation reply');
    replyText = buildHumanEscalationReply(latestInboundText);
  }

  const tokensUsed = llm.usage ? llm.usage.inputTokens + llm.usage.outputTokens : null;
  return { kind: 'reply', text: replyText, model: llm.model, tokensUsed, route };
}

// ============================================================
// Lead extraction (runs after idle)
// ============================================================
async function extractLeadData(conversationId: string) {
  // Only look at messages from the last 24 hours (current session)
  // This prevents acting on old promises from previous days
  const SESSION_WINDOW_HOURS = 24;
  const sessionCutoff = new Date(Date.now() - SESSION_WINDOW_HOURS * 60 * 60 * 1000);

  const messages = await prisma.waMessage.findMany({
    where: {
      conversationId,
      createdAt: { gte: sessionCutoff },
    },
    orderBy: { createdAt: 'asc' },
    take: 30
  });

  if (messages.length === 0) return;

  const conv = await prisma.waConversation.findUnique({ where: { id: conversationId } });
  if (!conv) return;

  const text = messages.map(m =>
    `${m.direction === 'inbound' ? 'לקוח' : 'נציג'}: ${m.content}`
  ).join('\n');

  try {
    const res = await openai.chat.completions.create({
      model: 'gpt-4o-mini',
      messages: [
        {
          role: 'system',
          content: `נתח שיחת וואטסאפ וחלץ מידע. החזר JSON בלבד:
{
  "lead_name": "שם מלא או null",
  "lead_email": "מייל או null",
  "child_name": "שם הילד או null",
  "child_age": null,
  "interests": ["..."],
  "lead_type": "parent/institution/teacher/other",
  "summary": "סיכום בשורה אחת",
  "course_recommended": "שם הקורס שהומלץ/הוזכר בשיחה, או null אם לא הוזכר קורס ספציפי",
  "email_promised": true/false
}`
        },
        { role: 'user', content: text }
      ],
      response_format: { type: 'json_object' }
    });

    const data = JSON.parse(res.choices[0].message.content || '{}');
    const leadEmail = sanitizeLeadEmail(data.lead_email, messages);
    const extractedLeadName = cleanContactValue(data.lead_name);
    const crmCustomerName = extractedLeadName ? '' : await findCrmCustomerNameForWhatsAppPhone(conv.phone);
    const leadName = extractedLeadName || cleanContactValue(conv.contactName) || crmCustomerName || 'שלום';

    // 1. Update conversation record
    await prisma.waConversation.update({
      where: { id: conversationId },
      data: {
        leadName,
        leadEmail,
        childName: data.child_name,
        childAge: data.child_age,
        interests: data.interests ? JSON.stringify(data.interests) : undefined,
        leadType: data.lead_type,
        summary: data.summary
      }
    });

    // 2. Update matching leadAppointment with email (if extracted)
    if (leadEmail) {
      try {
        const digitsOnly = (p: string) => p.replace(/\D/g, '');
        const last9 = (p: string) => digitsOnly(p).slice(-9);
        const phoneLast9 = last9(conv.phone);

        // Find lead with matching phone (last 9 digits)
        const leads = await prisma.$queryRaw<{ id: string; customer_email: string | null }[]>`
          SELECT id, customer_email FROM lead_appointments
          WHERE RIGHT(REPLACE(REPLACE(REPLACE(customer_phone, '+', ''), '-', ''), ' ', ''), 9) = ${phoneLast9}
          ORDER BY created_at DESC
          LIMIT 1
        `;

        if (leads.length > 0 && !leads[0].customer_email) {
          await prisma.$executeRaw`
            UPDATE lead_appointments SET customer_email = ${leadEmail}
            WHERE id = ${leads[0].id}
          `;
          console.log(`[WA] Updated lead ${leads[0].id} with email ${leadEmail}`);
        }
      } catch (e) {
        console.error('[WA] Lead email update failed:', e);
      }
    }

    // 3. Send email if bot promised one and we have the email
    if (shouldSendPromisedEmailAlert(data.email_promised, leadEmail)) {
      try {
        const courseTitle: string | null = data.course_recommended || null;

        // Find course details in knowledge base
        let courseHtml = '';
        const knowledgeBase = getKnowledgeBase();
        if (courseTitle && knowledgeBase.courses) {
          const allCourses: any[] = [
            ...(knowledgeBase.courses.digital_self_paced || []),
          ];
          const course = allCourses.find((c: any) =>
            c.title && c.title.includes(courseTitle.slice(0, 10))
          );
          if (course) {
            courseHtml = `
              <div style="background:#f0f7ff;border-radius:8px;padding:20px;margin:20px 0;">
                <h2 style="color:#1a56db;margin:0 0 8px 0;">📚 ${course.title}</h2>
                <p style="color:#374151;margin:4px 0;">${course.short_description || ''}</p>
                <p style="color:#374151;margin:4px 0;">👶 גילאים מתאימים: ${course.age_range || ''}</p>
                <p style="color:#374151;margin:4px 0;">📝 מספר שיעורים: ${course.lessons_count || ''}</p>
                <p style="color:#374151;margin:4px 0;">💰 מחיר: <strong>${course.price ? course.price + '₪' : ''}</strong> — גישה לנצח</p>
              </div>
              <div style="text-align:center;margin:24px 0;">
                <a href="https://www.hai.tech" style="background:#1a56db;color:#fff;padding:12px 28px;border-radius:6px;text-decoration:none;font-size:16px;display:inline-block;">
                  🛒 לרכישת הקורס
                </a>
              </div>`;
          }
        }

        if (!courseHtml) {
          // No specific course info — do NOT send generic email to lead.
          // Instead, send internal alert to team so they can follow up manually.
          const convPhone = conv.phone || 'לא ידוע';
          const convSummary = data.summary || 'אין סיכום';
          try {
            const digitsOnly = (p: string) => p.replace(/\D/g, '');
            const phoneLast9 = digitsOnly(conv.phone || '').slice(-9);
            if (phoneLast9) {
              const leads = await prisma.$queryRaw<{
                id: string;
                customer_email: string | null;
                appointment_notes: string | null;
              }[]>`
                SELECT id, customer_email, appointment_notes FROM lead_appointments
                WHERE deleted_at IS NULL
                AND RIGHT(REPLACE(REPLACE(REPLACE(customer_phone, '+', ''), '-', ''), ' ', ''), 9) = ${phoneLast9}
                ORDER BY created_at DESC
                LIMIT 1
              `;

              if (leads.length > 0) {
                const lead = leads[0];
                const now = new Date();
                const manualNote = [
                  'נדרשת תשובה ידנית - הבוט הבטיח לשלוח מייל אך לא מצא מידע מדויק.',
                  `מייל: ${data.lead_email}`,
                  `טלפון: ${convPhone}`,
                  `נושא: ${courseTitle || 'לא זוהה'}`,
                  `סיכום שיחה: ${convSummary}`,
                ].join('\n');
                const existingNotes = lead.appointment_notes || '';
                const nextNotes = existingNotes.includes('נדרשת תשובה ידנית')
                  ? existingNotes
                  : [existingNotes, manualNote].filter(Boolean).join('\n\n');

                await prisma.leadAppointment.update({
                  where: { id: lead.id },
                  data: {
                    customerEmail: lead.customer_email || data.lead_email,
                    appointmentStatus: 'pending',
                    salesStatus: 'interested',
                    nextFollowUpAt: now,
                    appointmentNotes: nextNotes,
                  },
                });
                await prisma.leadActivity.create({
                  data: {
                    leadAppointmentId: lead.id,
                    type: 'manual_email_required',
                    result: 'manual_email_required',
                    note: manualNote,
                    nextFollowUpAt: now,
                  },
                });
                console.log(`[WA] Marked lead ${lead.id} as manual_email_required`);
              }
            }
          } catch (e) {
            console.error('[WA] Manual email lead marker failed:', e);
          }
          await sendEmail({
            to: 'info@hai.tech',
            subject: `⚠️ ליד ממתין לתשובה — אין מידע מדויק | ${leadName}`,
            html: `
              <div dir="rtl" style="font-family:Arial,sans-serif;font-size:15px;line-height:1.8;color:#222;">
                <h2 style="color:#b45309;">⚠️ ליד ממתין לתשובה ידנית</h2>
                <p>הבוט הבטיח לשלוח מייל ללקוח, אך <strong>אין לו מידע מדויק</strong> לגבי הנושא שנשאל.</p>
                <table style="border-collapse:collapse;margin:12px 0;">
                  <tr><td style="padding:4px 12px 4px 0;color:#6b7280;">שם:</td><td style="font-weight:bold;">${leadName}</td></tr>
                  <tr><td style="padding:4px 12px 4px 0;color:#6b7280;">מייל:</td><td><a href="mailto:${leadEmail}">${leadEmail}</a></td></tr>
                  <tr><td style="padding:4px 12px 4px 0;color:#6b7280;">טלפון:</td><td>${convPhone}</td></tr>
                  <tr><td style="padding:4px 12px 4px 0;color:#6b7280;">נושא:</td><td>${courseTitle || 'לא זוהה'}</td></tr>
                  <tr><td style="padding:4px 12px 4px 0;color:#6b7280;">סיכום שיחה:</td><td>${convSummary}</td></tr>
                </table>
                <p style="color:#dc2626;font-weight:bold;">יש לחזור ללקוח ולשלוח מייל ידני עם המידע הרלוונטי.</p>
              </div>`
          });
          console.log(`[WA] No course match — internal alert sent to info@hai.tech for conv ${conversationId}`);
        } else {
          // Course found — send details email to lead
          const html = `
            <!DOCTYPE html>
            <html dir="rtl" lang="he">
            <body style="font-family:Arial,sans-serif;direction:rtl;background:#f9fafb;padding:32px;">
              <div style="max-width:600px;margin:0 auto;background:#fff;border-radius:12px;padding:32px;box-shadow:0 2px 8px rgba(0,0,0,0.08);">
                <div style="text-align:center;margin-bottom:24px;">
                  <img src="https://www.hai.tech/wp-content/uploads/2023/02/hai-tech-logo.png" alt="דרך ההייטק" style="height:50px;" onerror="this.style.display='none'"/>
                </div>
                <h1 style="color:#111827;font-size:22px;">היי ${leadName}! 👋</h1>
                <p style="color:#374151;font-size:16px;line-height:1.6;">
                  תודה שדיברת איתנו! כאמור, הכנסנו לך את הפרטים על הקורס שדיברנו עליו:
                </p>
                ${courseHtml}
                <hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0;"/>
                <p style="color:#6b7280;font-size:14px;">
                  יש שאלות? ניתן לחזור לשיחת הוואטסאפ או ליצור קשר: <a href="mailto:info@hai.tech">info@hai.tech</a>
                </p>
                <p style="color:#6b7280;font-size:12px;">דרך ההייטק — ללמד ילדים טכנולוגיה בדרך מהנה 🚀</p>
              </div>
            </body>
            </html>`;

          await sendEmail({
            to: leadEmail!,
            subject: `פרטים על ${courseTitle} - דרך ההייטק`,
            html
          });
          console.log(`[WA] Course email sent to ${leadEmail} for conv ${conversationId}`);
        }
      } catch (e) {
        console.error('[WA] Email send failed:', e);
      }
    }

    console.log(`[WA] Lead extracted for ${conversationId}`);
  } catch (e) {
    console.error('[WA] Lead extraction failed:', e);
  }
}

// Track idle timers per conversation
const idleTimers = new Map<string, NodeJS.Timeout>();

// Reply lock per conversation — prevents parallel AI replies causing duplicate/stale responses
const replyLocks = new Map<string, Promise<void>>();

function scheduleLeadExtraction(conversationId: string) {
  const existing = idleTimers.get(conversationId);
  if (existing) clearTimeout(existing);
  const timer = setTimeout(() => {
    extractLeadData(conversationId);
    idleTimers.delete(conversationId);
  }, AI_IDLE_MS);
  idleTimers.set(conversationId, timer);
}

// ============================================================
// Callback Request Detection
// ============================================================

const CALLBACK_KEYWORDS = [
  // Hebrew
  'שיחזרו אליי', 'שיחזרו אלי', 'לחזור אליי', 'לחזור אלי',
  'חזרו אליי', 'חזרו אלי', 'להתקשר אליי', 'להתקשר אלי',
  'שמישהו יחזור', 'שנציג יחזור', 'שיתקשרו אליי', 'שיתקשרו אלי',
  'רוצה שיחזרו', 'רוצה שיתקשרו', 'אפשר שיחזרו', 'אפשר לחזור',
  'לדבר עם נציג', 'לדבר עם אדם', 'לדבר עם מישהו',
  'נציג אנושי', 'שיחה טלפונית', 'שיחת טלפון',
  // English fallback
  'call me back', 'call me', 'callback', 'call back',
  'speak to someone', 'talk to someone', 'human agent'
];

function detectCallbackIntent(text: string): boolean {
  const lower = text.toLowerCase();
  return CALLBACK_KEYWORDS.some(kw => lower.includes(kw));
}

const CALLBACK_CONFIRMATION_MSG = 'תודה! קיבלנו את בקשתך 😊 נציג מדרך ההייטק יחזור אליך בהקדם האפשרי.';

// Send the "we'll get back to you" confirmation to the customer and record it as a bot message.
async function sendCallbackConfirmation(conv: any, phone: string): Promise<void> {
  try {
    const waId = await sendWhatsAppMessage(phone, CALLBACK_CONFIRMATION_MSG, conv.phoneNumberId);
    const botMsg = await prisma.waMessage.create({
      data: {
        conversationId: conv.id,
        direction: 'outbound',
        content: CALLBACK_CONFIRMATION_MSG,
        waMessageId: waId || undefined,
        status: 'sent',
        isAiGenerated: true
      }
    });
    await prisma.waConversation.update({
      where: { id: conv.id },
      data: { lastMessageAt: new Date(), lastMessagePreview: CALLBACK_CONFIRMATION_MSG.slice(0, 100), updatedAt: new Date() }
    });
    broadcastSSE('new_message', { conversationId: conv.id, message: botMsg });
  } catch (e) {
    console.error('[WA] Callback confirmation send error:', e);
  }
}

type CallbackReason = 'customer_request' | 'escalation' | 'bot_promise';

async function handleCallbackRequest(
  conv: any,
  messageText: string,
  opts: { reason?: CallbackReason; botReply?: string } = {}
): Promise<void> {
  const reason = opts.reason ?? 'customer_request';
  try {
    // Check if there's already a pending callback request for this conversation in the last 24h
    const recent = await (prisma as any).waCallbackRequest.findFirst({
      where: {
        conversationId: conv.id,
        status: 'pending',
        createdAt: { gte: new Date(Date.now() - 24 * 60 * 60 * 1000) }
      }
    });
    if (recent) return; // Already registered, skip

    // Save callback request
    await (prisma as any).waCallbackRequest.create({
      data: {
        conversationId: conv.id,
        phone: conv.phone,
        contactName: conv.contactName || null,
        message: opts.botReply ? `${messageText}\n\n[הבוט ענה: ${opts.botReply}]` : messageText,
        status: 'pending'
      }
    });

    // WhatsApp alert to the coordination group — email alone was being missed.
    if (WA_CALLBACK_ALERT_CHAT_ID) {
      const alert = buildCallbackGroupAlert({
        contactName: conv.leadName || conv.contactName,
        phone: conv.phone,
        customerText: messageText,
        botReply: opts.botReply,
        link: `${APP_URL}/whatsapp?conv=${conv.id}`,
        reason,
      });
      Promise.resolve()
        .then(() => sendWhatsAppToChat(WA_CALLBACK_ALERT_CHAT_ID, alert))
        .then((r) => { if (r && !r.success) console.error(`[WA] callback group alert failed: ${r.error}`); })
        .catch((e) => console.error('[WA] callback group alert failed:', e));
    }

    // Send email to info@hai.tech
    const convLink = `https://crm.orma-ai.com/whatsapp?conv=${conv.id}`;
    const customerLabel = conv.contactName
      ? `${conv.contactName} (${conv.phone})`
      : conv.phone;

    await sendEmail({
      to: 'info@hai.tech',
      subject: `📞 בקשת חזרה מ-WhatsApp — ${customerLabel}`,
      html: `
        <div dir="rtl" style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;">
          <div style="background:#1a56db;padding:20px;border-radius:8px 8px 0 0;">
            <h2 style="color:#fff;margin:0;">📞 בקשת חזרה — WhatsApp</h2>
          </div>
          <div style="background:#f9fafb;padding:24px;border:1px solid #e5e7eb;border-radius:0 0 8px 8px;">
            <p style="font-size:16px;color:#111827;margin:0 0 16px 0;">
              לקוח ביקש שנחזור אליו דרך הבוט:
            </p>
            <div style="background:#fff;border:1px solid #e5e7eb;border-radius:6px;padding:16px;margin-bottom:20px;">
              <p style="margin:4px 0;color:#374151;"><strong>שם:</strong> ${conv.contactName || '—'}</p>
              <p style="margin:4px 0;color:#374151;"><strong>טלפון:</strong> <a href="tel:${conv.phone}" style="color:#1a56db;">${conv.phone}</a></p>
              <p style="margin:4px 0;color:#374151;"><strong>הודעה:</strong></p>
              <blockquote style="background:#f3f4f6;border-right:4px solid #1a56db;padding:10px 14px;margin:8px 0;border-radius:4px;color:#1f2937;">
                ${messageText}
              </blockquote>
            </div>
            <div style="text-align:center;">
              <a href="${convLink}" style="background:#1a56db;color:#fff;padding:12px 28px;border-radius:6px;text-decoration:none;font-size:15px;display:inline-block;">
                פתח שיחה ב-CRM →
              </a>
            </div>
          </div>
          <p style="text-align:center;color:#9ca3af;font-size:12px;margin-top:12px;">
            HaiTech CRM · דרך ההייטק
          </p>
        </div>
      `
    });

    console.log(`[WA] Callback request registered for ${conv.phone}`);
    broadcastSSE('callback_request', { conversationId: conv.id, phone: conv.phone, contactName: conv.contactName });
  } catch (err) {
    console.error('[WA] Callback request handling error:', err);
  }
}

// ============================================================
// Routes
// ============================================================

// ── GET /api/wa/webhook — Meta verification
router.get('/webhook', (req: Request, res: Response) => {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];

  if (mode === 'subscribe' && token === VERIFY_TOKEN) {
    console.log('[WA] Webhook verified by Meta');
    res.status(200).send(challenge);
  } else {
    res.sendStatus(403);
  }
});

// ── POST /api/wa/webhook — Incoming messages from Meta
export async function applyMessageStatuses(statuses: any[]): Promise<void> {
  for (const status of statuses) {
    if (!status?.id) continue;
    if (status.status === 'failed') {
      await recordFailedMessageStatus(status);
      continue;
    }
    await prisma.waMessage.updateMany({
      where: { waMessageId: status.id },
      data: { status: status.status }
    });
    broadcastSSE('message_status', { waMessageId: status.id, status: status.status });
  }
}

async function recordFailedMessageStatus(status: any) {
  const { code, message } = describeMetaStatusError(status);
  const existing = await prisma.waMessage.findFirst({
    where: { waMessageId: status.id },
    select: { id: true, status: true, content: true, conversationId: true, conversation: { select: { phone: true, contactName: true } } },
  });
  await prisma.waMessage.updateMany({
    where: { waMessageId: status.id },
    data: { status: 'failed', errorCode: code, errorMessage: message },
  });
  broadcastSSE('message_status', { waMessageId: status.id, status: 'failed', errorMessage: message });
  console.warn(`[WA] Message ${status.id} failed: ${message || 'no reason'}`);

  // The automatic welcome to a new lead didn't arrive — make sure someone calls instead.
  if (existing && existing.status !== 'failed' && existing.content.startsWith('[תבנית: lead_welcome')) {
    notifyLeadWelcomeFailed({
      phone: existing.conversation.phone,
      name: existing.conversation.contactName,
      reason: message,
      conversationId: existing.conversationId,
    }).catch(err => console.error('[WA] lead welcome failure alert error:', err));
  }
}

router.post('/webhook', async (req: Request, res: Response) => {
  res.sendStatus(200); // Respond immediately to Meta

  try {
    const body = req.body;
    if (body.object !== 'whatsapp_business_account') return;

    for (const entry of body.entry || []) {
      for (const change of entry.changes || []) {
        const value = change.value;

        // Route selected phone-number traffic to an external agent. Inbound messages are the
        // agent's to handle, but delivery statuses still belong to messages the CRM sent from that
        // number (instructor reminders, report nudges…), so keep applying them here.
        const forwardedToAgent = await forwardInboundWebhookChangeToAgent(body, entry, change);

        // Status updates (delivered/read/failed)
        await applyMessageStatuses(value.statuses || []);

        if (forwardedToAgent) continue;

        // Incoming messages
        const businessPhone = value.metadata?.display_phone_number ? '+' + value.metadata.display_phone_number.replace(/\D/g, '') : undefined;
        const bizPhoneNumberId = value.metadata?.phone_number_id;

        for (const msg of value.messages || []) {
          // Text, plus quick-reply button taps (template buttons / interactive replies).
          const rawText = extractInboundText(msg);
          if (rawText === null) continue;
          // hai.tech appends "🔹CODE" (website click ref) to the prefilled text. Pull it out so the
          // stored message, the bot and lead extraction never see/echo it; the code drives attribution.
          const { code: waRefCode, text } = splitWaRefCode(rawText);

          const phone = msg.from;
          const waMessageId = msg.id;
          const rawContactName = value.contacts?.[0]?.profile?.name;
          const referralContext = extractReferralContext(msg);
          // Meta Click-to-WhatsApp ad → the webhook carries msg.referral.
          const referralData = referralContext ? { ...referralContext, leadSourceChannel: 'meta_ctwa' } : null;

          // Dedup
          const existing = await prisma.waMessage.findUnique({ where: { waMessageId } });
          if (existing) continue;

          // Get or create conversation (unique per sender+businessPhone combo)
          let conv = await prisma.waConversation.findFirst({ where: { phone, phoneNumberId: bizPhoneNumberId || undefined } });
          if (!conv) {
            // fallback: find by phone only if no bizPhoneNumberId
            conv = await prisma.waConversation.findFirst({ where: { phone, phoneNumberId: null } }) || null;
          }
          let isNewConversation = false;
          if (!conv) {
            conv = await prisma.waConversation.create({
              data: {
                phone,
                contactName: await resolveWhatsAppContactName(phone, rawContactName),
                businessPhone,
                phoneNumberId: bizPhoneNumberId,
                ...(referralData || {})
              }
            });
            isNewConversation = true;
          } else if ((!conv.businessPhone && businessPhone) || referralContext) {
            conv = await prisma.waConversation.update({
              where: { id: conv.id },
              data: {
                ...(!conv.businessPhone && businessPhone ? { businessPhone, phoneNumberId: bizPhoneNumberId } : {}),
                ...(referralData || {})
              }
            });
          }

          // Website click attribution (only when there's no Meta referral on the conversation).
          let websiteSource: Awaited<ReturnType<typeof applyWebsiteAttribution>> = null;
          if (waRefCode && !conv.referralSourceType) {
            try {
              websiteSource = await applyWebsiteAttribution(conv, waRefCode);
              if (websiteSource) {
                conv = { ...conv, ...websiteSource };
                console.log(`[WA] Website source ${websiteSource.leadSourceChannel} matched for conv ${conv.id} (ref ${waRefCode})`);
              }
            } catch (e) {
              console.error('[WA] Website attribution error:', e);
            }
          }

          const contactName = await resolveWhatsAppContactName(phone, rawContactName, conv.contactName);

          // Auto-create lead if new conversation from unknown customer
          if (isNewConversation) {
            try {
              const waLink = `https://crm.orma-ai.com/whatsapp?conv=${conv.id}`;

              // Find or create customer + add to communication history
              const { customerId: waCustomerId, isNew } = await findOrCreateCustomer({
                name: contactName || undefined,
                phone,
                source: 'whatsapp',
                notes: `שיחת וואטסאפ. קישור: ${waLink}`,
              });

              await findOrCreateLeadAppointment({
                customerId: waCustomerId || null,
                customerName: contactName || phone,
                customerPhone: phone,
                source: 'whatsapp',
                adId: referralContext?.referralSourceId,
                adName: referralContext?.referralHeadline,
                appointmentNotes: [
                  isNew
                    ? `ליד חדש מוואטסאפ. לשיחה: ${waLink}`
                    : `לקוח קיים פנה שוב בוואטסאפ. לשיחה: ${waLink}`,
                  referralContext?.referralHeadline ? `כותרת מודעה: ${referralContext.referralHeadline}` : null,
                  referralContext?.referralBody ? `טקסט מודעה: ${referralContext.referralBody}` : null,
                  referralContext?.referralSourceUrl ? `קישור מקור: ${referralContext.referralSourceUrl}` : null,
                  websiteSource ? `מקור מהאתר: ${websiteSource.referralBody}` : null,
                  websiteSource?.referralSourceUrl ? `עמוד באתר: ${websiteSource.referralSourceUrl}` : null,
                ].filter(Boolean).join('\n'),
                appointmentStatus: 'pending',
              });
              console.log(`[WA] Lead upserted for ${isNew ? 'new' : 'existing'} customer ${phone}`);
            } catch (e) {
              console.error('[WA] Lead creation error:', e);
            }
          }

          // Store message
          const newMsg = await prisma.waMessage.create({
            data: {
              conversationId: conv.id,
              direction: 'inbound',
              content: text,
              waMessageId,
              status: 'received'
            }
          });

          // Update conversation
          await prisma.waConversation.update({
            where: { id: conv.id },
            data: {
              unreadCount: { increment: 1 },
              lastMessageAt: new Date(),
              lastMessagePreview: text.slice(0, 100),
              contactName: contactName || conv.contactName,
              updatedAt: new Date()
            }
          });

          broadcastSSE('new_message', {
            conversationId: conv.id,
            message: { ...newMsg, direction: 'inbound' },
            phone,
            contactName
          });

          const instructorStatusReply = parseInstructorStatusReply(text);
          if (instructorStatusReply !== null) {
            const handled = await handleStatusReply(phone, instructorStatusReply);
            if (handled) continue;
          }

          // Quiet-wakeup alert — notify the management group via Green API when a
          // customer breaks silence. New conversations (no prior message) always alert.
          maybeAlertQuietWakeup(conv.id, newMsg.id, text, contactName || conv.contactName || phone).catch(err =>
            console.error('[WA] quiet-wakeup alert failed:', err)
          );

          // Jev intent routing (JEV_ROUTING_ENABLED). Off → skipped entirely; shadow → classify+store only.
          // Fails open: any error/low confidence returns 'continue' (current behavior).
          const jevAction = getJevMode() === 'off' ? 'continue' : await applyJevRouting(conv, text, newMsg.id);

          // Callback request detection — takes priority over AI reply
          const isCallbackRequest = detectCallbackIntent(text);

          if (jevAction === 'escalate') {
            // human / support / job: bot already stopped (aiEnabled=false) — raise the staff callback alert
            // and send the callback confirmation once. Exclusive with the keyword branch below → never sent twice.
            handleCallbackRequest(conv, text, { reason: 'escalation' });
            await sendCallbackConfirmation(conv, phone);
          } else if (jevAction === 'acknowledge') {
            // irrelevant (spam / other business's auto-responder): bot already stopped (aiEnabled=false) so an
            // auto-responder can't loop with us — send the confirmation once, no staff alert.
            await sendCallbackConfirmation(conv, phone);
          } else if (isCallbackRequest) {
            handleCallbackRequest(conv, text); // save to DB + email info@hai.tech

            // Send confirmation to customer instead of generic AI reply
            if (conv.aiEnabled) {
              await sendCallbackConfirmation(conv, phone);
            }
          } else if (conv.aiEnabled) {
            // Regular AI auto-reply — queued per conversation to prevent parallel/duplicate replies
            const prevLock = replyLocks.get(conv.id) || Promise.resolve();
            const currentLock = prevLock.then(async () => {
              try {
                const outcome = await generateAIReply(conv.id);
                if (outcome?.kind === 'escalate') {
                  // Jev complexity said `human` (JEV_MODEL_ROUTING=on + JEV_MODEL_ROUTING_HUMAN=escalate):
                  // same path as Jev intent `escalate` — bot off, staff callback alert, one confirmation reply.
                  await prisma.waConversation.update({ where: { id: conv.id }, data: { aiEnabled: false } });
                  handleCallbackRequest(conv, text, { reason: 'escalation' });
                  await sendCallbackConfirmation(conv, phone);
                  return;
                }
                const reply = outcome?.text;
                if (outcome && reply) {
                  const waId = await sendWhatsAppMessage(phone, reply, conv.phoneNumberId);
                  const botMsg = await prisma.waMessage.create({
                    data: {
                      conversationId: conv.id,
                      direction: 'outbound',
                      content: reply,
                      waMessageId: waId || undefined,
                      status: 'sent',
                      isAiGenerated: true,
                      tokensUsed: outcome.tokensUsed,
                      aiModel: outcome.model,
                      aiRoute: outcome.route,
                    }
                  });
                  await prisma.waConversation.update({
                    where: { id: conv.id },
                    data: {
                      lastMessageAt: new Date(),
                      lastMessagePreview: reply.slice(0, 100),
                      updatedAt: new Date()
                    }
                  });
                  broadcastSSE('new_message', { conversationId: conv.id, message: botMsg });

                  // The bot told the customer it will pass things on to a human — make that real.
                  if (detectHandoffPromise(reply)) {
                    console.log(`[WA] bot promised human handoff conv=${conv.id} → callback request`);
                    handleCallbackRequest(conv, text, { reason: 'bot_promise', botReply: reply });
                  }
                }
              } catch (e) {
                console.error('[WA] AI reply error:', e);
                // Reaching here means no provider produced a reply (with fallback on, both failed).
                const providerErrors = e instanceof LlmBothProvidersFailedError ? [e.primaryError, e.fallbackError] : [e];
                const alertParams = {
                  conversationId: conv.id,
                  phone,
                  displayName: contactName || conv.contactName,
                  inboundText: text,
                };
                const openaiCreditError = providerErrors.find(isOpenAICreditError);
                if (openaiCreditError) {
                  alertOpenAICreditIssue({ ...alertParams, error: openaiCreditError }).catch((alertError) => {
                    console.error('[WA] OpenAI credit alert failed:', alertError);
                  });
                }
                const anthropicCreditError = providerErrors.find(isAnthropicCreditError);
                if (anthropicCreditError) {
                  alertAnthropicCreditIssue({ ...alertParams, error: anthropicCreditError }).catch((alertError) => {
                    console.error('[WA] Anthropic credit alert failed:', alertError);
                  });
                }
              }
            });
            replyLocks.set(conv.id, currentLock);
            // Clean up lock reference after completion to prevent memory leak
            currentLock.finally(() => {
              if (replyLocks.get(conv.id) === currentLock) {
                replyLocks.delete(conv.id);
              }
            });
          }

          scheduleLeadExtraction(conv.id);
        }
      }
    }
  } catch (err) {
    console.error('[WA] Webhook error:', err);
  }
});

// ── GET /api/wa/failed-messages — Outbound messages Meta reported as failed (latest first)
router.get('/failed-messages', authenticate, async (req: Request, res: Response) => {
  try {
    const days = Math.min(Math.max(Number(req.query.days) || 30, 1), 180);
    const rows = await prisma.waMessage.findMany({
      where: {
        direction: 'outbound',
        status: 'failed',
        createdAt: { gte: new Date(Date.now() - days * 24 * 60 * 60 * 1000) },
      },
      orderBy: { createdAt: 'desc' },
      take: 200,
      select: {
        id: true, conversationId: true, content: true, errorCode: true, errorMessage: true, createdAt: true,
        conversation: { select: { phone: true, contactName: true, leadName: true } },
      },
    });
    res.json(rows);
  } catch (err) {
    console.error('[WA] Failed messages list error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ── GET /api/wa/callbacks — List callback requests
router.get('/callbacks', authenticate, async (req: Request, res: Response) => {
  try {
    const { status } = req.query;
    const where: any = {};
    if (status) where.status = status;

    const rows = await (prisma as any).waCallbackRequest.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 100
    });
    res.json(rows);
  } catch (err) {
    console.error('[WA] Callbacks list error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ── PATCH /api/wa/callbacks/:id — Mark callback as done/pending
router.patch('/callbacks/:id', authenticate, async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { status } = req.body;
    if (!['pending', 'done'].includes(status)) {
      res.status(400).json({ error: 'Invalid status' });
      return;
    }
    const updated = await (prisma as any).waCallbackRequest.update({
      where: { id },
      data: {
        status,
        resolvedAt: status === 'done' ? new Date() : null,
        resolvedBy: status === 'done' ? (req as any).user?.email : null
      }
    });
    res.json(updated);
  } catch (err) {
    console.error('[WA] Callbacks update error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ── GET /api/wa/callbacks/count — Pending count for badge
router.get('/callbacks/count', authenticate, async (_req: Request, res: Response) => {
  try {
    const count = await (prisma as any).waCallbackRequest.count({
      where: { status: 'pending' }
    });
    res.json({ count });
  } catch (err) {
    res.status(500).json({ error: 'Server error' });
  }
});

// ── GET /api/wa/bot-config — Get current system prompt + knowledge base (admin)
router.get('/bot-config', authenticate, async (req: Request, res: Response) => {
  const user = (req as any).user;
  if (!['admin', 'manager'].includes(user?.role)) { res.status(403).json({ error: 'Forbidden' }); return; }
  res.json(getBotConfig());
});

// ── PUT /api/wa/bot-config — Save system prompt and/or knowledge base (admin)
router.put('/bot-config', authenticate, async (req: Request, res: Response) => {
  const user = (req as any).user;
  if (!['admin', 'manager'].includes(user?.role)) { res.status(403).json({ error: 'Forbidden' }); return; }

  try {
    await updateBotConfig({ systemPrompt: req.body?.systemPrompt, knowledgeBase: req.body?.knowledgeBase }, req);
    res.json({ ok: true, message: 'Bot configuration saved successfully' });
  } catch (err) {
    if (err instanceof AppError && err.statusCode === 400) {
      res.status(400).json({ error: err.message, ...(err.data ?? {}) });
      return;
    }
    console.error('[WA] Bot config save error:', err);
    res.status(500).json({ error: 'Failed to save configuration' });
  }
});

// ── SSE — Real-time updates (token via query param for EventSource)
router.get('/events', (req: Request, res: Response) => {
  // EventSource can't send headers, so we accept token as query param
  const token = req.query.token as string || req.headers.authorization?.replace('Bearer ', '');
  if (!token) { res.status(401).end(); return; }
  try {
    jwt.verify(token, config.jwt.secret);
  } catch { res.status(401).end(); return; }
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  addWaSseClient(res);
  res.write('event: connected\ndata: {}\n\n');

  req.on('close', () => removeWaSseClient(res));
});

// ── POST /api/wa/templates — Create a new template in Meta
router.post('/templates', authenticate, async (req: Request, res: Response) => {
  try {
    const { name, category, language, headerText, bodyText, footerText, buttons, examples, phoneNumberId: reqPhoneId } = req.body;
    if (!name || !bodyText) return res.status(400).json({ error: 'Missing name or bodyText' });

    const wabaId = getWabaId(reqPhoneId);

    // Count variables in text ({{1}}, {{2}}, ...)
    const countVars = (text: string) => [...new Set(text.match(/\{\{\d+\}\}/g) || [])].length;

    const components: any[] = [];
    if (headerText) {
      const headerVars = countVars(headerText);
      components.push({
        type: 'HEADER',
        format: 'TEXT',
        text: headerText,
        ...(headerVars > 0 && {
          example: { header_text: Array(headerVars).fill('ערך') }
        })
      });
    }

    const bodyVarCount = countVars(bodyText);
    const bodyExamples = examples && examples.length > 0
      ? examples
      : Array(bodyVarCount).fill('דוגמה');

    components.push({
      type: 'BODY',
      text: bodyText,
      ...(bodyVarCount > 0 && {
        example: { body_text: [bodyExamples] }
      })
    });

    if (footerText) components.push({ type: 'FOOTER', text: footerText });
    if (buttons && buttons.length > 0) {
      components.push({
        type: 'BUTTONS',
        buttons: buttons.map((b: any) => ({ type: b.type || 'QUICK_REPLY', text: b.text }))
      });
    }

    const resp = await axios.post(
      `${WA_API_URL}/${wabaId}/message_templates`,
      {
        name: name.toLowerCase().replace(/[^a-z0-9_]/g, '_'),
        language: language || 'he',
        category: category || 'MARKETING',
        components
      },
      { headers: { Authorization: `Bearer ${ACCESS_TOKEN}`, 'Content-Type': 'application/json' } }
    );

    res.json({ id: resp.data.id, status: resp.data.status, name: resp.data.name });
  } catch (err: any) {
    console.error('[WA] Create template error:', err.response?.data || err.message);
    res.status(500).json({ error: 'Failed to create template', details: err.response?.data });
  }
});

// ── GET /api/wa/templates — Fetch approved templates from Meta
router.get('/templates', authenticate, async (req: Request, res: Response) => {
  try {
    const phoneNumberId = req.query.phoneNumberId as string | undefined;
    const wabaId = getWabaId(phoneNumberId);
    const resp = await axios.get(
      `${WA_API_URL}/${wabaId}/message_templates`,
      {
        params: { fields: 'name,status,language,components', limit: 100 },
        headers: { Authorization: `Bearer ${ACCESS_TOKEN}` }
      }
    );
    // Sort: APPROVED first, then PENDING, then others
    const all = (resp.data.data || []).sort((a: any, b: any) => {
      const order: Record<string, number> = { APPROVED: 0, PENDING: 1, REJECTED: 2 };
      return (order[a.status] ?? 3) - (order[b.status] ?? 3);
    });
    res.json(all);
  } catch (err: any) {
    console.error('[WA] Templates fetch error:', err.response?.data || err.message);
    res.status(500).json({ error: 'Failed to fetch templates' });
  }
});

// ── POST /api/wa/send-template — Send a template message
router.post('/send-template', authenticate, async (req: Request, res: Response) => {
  try {
    const { conversationId, phone: phoneParam, contactName, templateName, language, variables, previewText, fromPhoneNumberId } = req.body;
    if (!templateName) return res.status(400).json({ error: 'Missing templateName' });
    if (!conversationId && !phoneParam) return res.status(400).json({ error: 'Missing conversationId or phone' });

    let conv;
    if (conversationId) {
      conv = await prisma.waConversation.findUnique({ where: { id: conversationId } });
    } else {
      // Normalize phone (052... → 97252...)
      const phone = phoneParam.replace(/\D/g, '').replace(/^0/, '972');
      conv = await prisma.waConversation.findFirst({ where: { phone } });
      if (!conv) {
        const usePhoneId = fromPhoneNumberId || PHONE_NUMBER_ID;
        const activePh = ACTIVE_PHONES.find(p => p.phoneNumberId === usePhoneId);
        conv = await prisma.waConversation.create({
          data: { phone, contactName: contactName || phone, phoneNumberId: usePhoneId, businessPhone: activePh?.businessPhone || '+972533027763' }
        });
      }
    }
    if (!conv) return res.status(404).json({ error: 'Conversation not found' });

    // Build template components with variables
    const components: any[] = [];
    if (variables && variables.length > 0) {
      components.push({
        type: 'body',
        parameters: variables.map((v: string) => ({ type: 'text', text: v }))
      });
    }

    // Send via Meta API (use conversation's phone number ID if available)
    const sendFromPhoneId = (fromPhoneNumberId as string | undefined) || conv.phoneNumberId || PHONE_NUMBER_ID;
    let waId: string | null = null;
    try {
      const resp = await axios.post(
        `${WA_API_URL}/${sendFromPhoneId}/messages`,
        {
          messaging_product: 'whatsapp',
          to: conv.phone,
          type: 'template',
          template: {
            name: templateName,
            language: { code: language || 'he' },
            ...(components.length > 0 && { components })
          }
        },
        { headers: { Authorization: `Bearer ${ACCESS_TOKEN}`, 'Content-Type': 'application/json' } }
      );
      waId = resp.data?.messages?.[0]?.id || null;
    } catch (err: any) {
      console.error('[WA] Template send error:', err.response?.data || err.message);
      return res.status(500).json({ error: 'Failed to send template via Meta', details: err.response?.data });
    }

    // Store message in DB
    const content = previewText || `[תבנית: ${templateName}]`;
    const msg = await prisma.waMessage.create({
      data: {
        conversationId: conv.id,
        direction: 'outbound',
        content,
        waMessageId: waId || undefined,
        status: 'sent',
        isAiGenerated: false
      }
    });

    await prisma.waConversation.update({
      where: { id: conv.id },
      data: {
        lastMessageAt: new Date(),
        lastMessagePreview: content.slice(0, 100),
        updatedAt: new Date()
      }
    });

    broadcastSSE('new_message', { conversationId: conv.id, message: msg });
    res.json(msg);
  } catch (err) {
    console.error('[WA] send-template error:', err);
    res.status(500).json({ error: 'Failed to send template' });
  }
});

// ── POST /api/wa/broadcast — Send template to multiple recipients + log in CRM
router.post('/broadcast', authenticate, async (req: Request, res: Response) => {
  try {
    const {
      templateName,
      language = 'he',
      components = [],
      phoneNumberId: reqPhoneNumberId,
      recipients,   // [{ phone: '972XXXXXXXXX', name?: string }]
      delayMs = 4000,
      previewText
    } = req.body;

    if (!templateName || !Array.isArray(recipients) || recipients.length === 0) {
      return res.status(400).json({ error: 'templateName and recipients[] are required' });
    }

    const phoneNumId = reqPhoneNumberId || PHONE_NUMBER_ID;
    const bizPhone = ACTIVE_PHONES.find(p => p.phoneNumberId === phoneNumId)?.businessPhone || null;
    const token = ACCESS_TOKEN;

    const results: { phone: string; name?: string; status: 'sent' | 'failed'; waMessageId?: string; error?: string }[] = [];

    const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

    for (let i = 0; i < recipients.length; i++) {
      const { phone, name } = recipients[i];
      if (i > 0) await sleep(delayMs);

      let waId: string | null = null;
      try {
        // Send template via Meta API
        const resp = await axios.post(
          `${WA_API_URL}/${phoneNumId}/messages`,
          {
            messaging_product: 'whatsapp',
            to: phone,
            type: 'template',
            template: {
              name: templateName,
              language: { code: language },
              ...(components.length > 0 && { components })
            }
          },
          { headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } }
        );
        waId = resp.data?.messages?.[0]?.id || null;
      } catch (err: any) {
        const errMsg = err.response?.data?.error?.message || err.message;
        console.error(`[WA Broadcast] Failed to send to ${phone}:`, errMsg);
        results.push({ phone, name, status: 'failed', error: errMsg });
        continue;
      }

      // Find or create conversation
      let conv = await prisma.waConversation.findFirst({
        where: { phone, phoneNumberId: phoneNumId }
      });
      if (!conv) {
        conv = await prisma.waConversation.create({
          data: {
            phone,
            contactName: name || null,
            status: 'open',
            businessPhone: bizPhone,
            phoneNumberId: phoneNumId,
            lastMessageAt: new Date(),
            lastMessagePreview: previewText?.slice(0, 100) || `[תבנית: ${templateName}]`
          }
        });
      }

      // Log message
      const content = previewText || `[תבנית: ${templateName}]`;
      await prisma.waMessage.create({
        data: {
          conversationId: conv.id,
          direction: 'outbound',
          content,
          waMessageId: waId || undefined,
          status: 'sent',
          isAiGenerated: false
        }
      });

      await prisma.waConversation.update({
        where: { id: conv.id },
        data: {
          lastMessageAt: new Date(),
          lastMessagePreview: content.slice(0, 100),
          updatedAt: new Date()
        }
      });

      results.push({ phone, name, status: 'sent', waMessageId: waId || undefined });
    }

    const sent = results.filter(r => r.status === 'sent').length;
    const failed = results.filter(r => r.status === 'failed').length;
    console.log(`[WA Broadcast] Done — sent: ${sent}, failed: ${failed}`);
    res.json({ sent, failed, results });
  } catch (err) {
    console.error('[WA] broadcast error:', err);
    res.status(500).json({ error: 'Broadcast failed' });
  }
});

// ── GET /api/wa/phones — List active WhatsApp phone numbers
router.get('/phones', authenticate, (_req: Request, res: Response) => {
  res.json(ACTIVE_PHONES.filter(p => p.phoneNumberId));
});

// ── GET /api/wa/conversations — List all conversations
router.get('/conversations', authenticate, async (_req: Request, res: Response) => {
  try {
    const instructorPhones = await getInstructorConversationPhones();
    const instructorPhoneSet = new Set(instructorPhones);

    const conversations = await prisma.waConversation.findMany({
      orderBy: [
        { lastMessageAt: { sort: 'desc', nulls: 'last' } },
        { updatedAt: 'desc' },
      ],
      include: {
        _count: { select: { messages: true } }
      }
    });

    const displayConversations = await Promise.all(conversations.map(async (conv) => {
      const isLeadBusinessPhone = conv.businessPhone === LEAD_BUSINESS_PHONE ||
        Boolean(process.env.WA_PHONE_NUMBER_ID_2 && conv.phoneNumberId === process.env.WA_PHONE_NUMBER_ID_2);
      const conversationType = instructorPhoneSet.has(conv.phone) && !isLeadBusinessPhone
        ? 'instructor'
        : 'customer';
      const crmProfile = await findCrmProfileForWhatsAppPhone(conv.phone, conversationType);

      if (isUsablePersonName(conv.contactName)) return { ...conv, conversationType, crmProfile };

      const leadName = cleanContactValue(conv.leadName);
      if (isUsablePersonName(leadName)) {
        return { ...conv, contactName: leadName, conversationType, crmProfile };
      }

      if (conv.leadEmail) {
        return { ...conv, contactName: conv.leadEmail, conversationType, crmProfile };
      }

      return {
        ...conv,
        conversationType,
        crmProfile,
        contactName: await resolveWhatsAppContactName(conv.phone, undefined, conv.contactName),
      };
    }));

    res.json(displayConversations);
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch conversations' });
  }
});

// ── GET /api/wa/conversations/:id/messages
router.get('/conversations/:id/messages', authenticate, async (req: Request, res: Response) => {
  try {
    const messages = await prisma.waMessage.findMany({
      where: { conversationId: req.params.id },
      orderBy: { createdAt: 'asc' }
    });

    // Mark as read
    await prisma.waConversation.update({
      where: { id: req.params.id },
      data: { unreadCount: 0 }
    });

    res.json(messages);
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch messages' });
  }
});

// ── PATCH /api/wa/conversations/:id — Update conversation (status, aiEnabled, etc.)
router.patch('/conversations/:id', authenticate, async (req: Request, res: Response) => {
  try {
    const { status, aiEnabled, contactName } = req.body;
    const conv = await prisma.waConversation.update({
      where: { id: req.params.id },
      data: {
        ...(status !== undefined && { status }),
        ...(aiEnabled !== undefined && { aiEnabled }),
        ...(contactName !== undefined && { contactName })
      }
    });
    broadcastSSE('conversation_updated', conv);
    res.json(conv);
  } catch (err) {
    res.status(500).json({ error: 'Failed to update conversation' });
  }
});

// ── POST /api/wa/send — Send manual message
router.post('/send', authenticate, async (req: Request, res: Response) => {
  try {
    const { conversationId, text } = req.body;
    if (!conversationId || !text) {
      return res.status(400).json({ error: 'Missing conversationId or text' });
    }

    const conv = await prisma.waConversation.findUnique({ where: { id: conversationId } });
    if (!conv) return res.status(404).json({ error: 'Conversation not found' });

    const waId = await sendWhatsAppMessage(conv.phone, text, conv.phoneNumberId);
    const msg = await prisma.waMessage.create({
      data: {
        conversationId,
        direction: 'outbound',
        content: text,
        waMessageId: waId || undefined,
        status: 'sent',
        isAiGenerated: false
      }
    });

    await prisma.waConversation.update({
      where: { id: conversationId },
      data: {
        lastMessageAt: new Date(),
        lastMessagePreview: text.slice(0, 100),
        updatedAt: new Date()
      }
    });

    broadcastSSE('new_message', { conversationId, message: msg });
    scheduleLeadExtraction(conversationId);
    res.json(msg);
  } catch (err) {
    res.status(500).json({ error: 'Failed to send message' });
  }
});

// ── GET /api/wa/customer/:customerId — WhatsApp thread for a customer (matched by phone)
// Returns the customer's most recent WA conversation + its messages, plus `windowOpen`
// (true when the last inbound message is < 24h old — i.e. free-form replies are allowed;
// otherwise only approved templates can be sent, per Meta's customer-service window).
router.get('/customer/:customerId', authenticate, async (req: Request, res: Response) => {
  try {
    const customer = await prisma.customer.findUnique({
      where: { id: req.params.customerId },
      select: { id: true, name: true, phone: true },
    });
    if (!customer) return res.status(404).json({ error: 'Customer not found' });

    if (!customer.phone) {
      return res.json({ customer, normalizedPhone: null, conversation: null, messages: [], windowOpen: false });
    }

    // Normalize to Meta format (0529... → 972529..., +972... → 972...), matching how
    // conversations are stored elsewhere in this router.
    const normalizedPhone = customer.phone.replace(/\D/g, '').replace(/^0/, '972');

    const conversation = await prisma.waConversation.findFirst({
      where: { phone: normalizedPhone },
      orderBy: [
        { lastMessageAt: { sort: 'desc', nulls: 'last' } },
        { updatedAt: 'desc' },
      ],
    });

    if (!conversation) {
      return res.json({ customer, normalizedPhone, conversation: null, messages: [], windowOpen: false });
    }

    const messages = await prisma.waMessage.findMany({
      where: { conversationId: conversation.id },
      orderBy: { createdAt: 'asc' },
    });

    // Mark as read now that the thread is being viewed on the customer card.
    if (conversation.unreadCount > 0) {
      await prisma.waConversation.update({
        where: { id: conversation.id },
        data: { unreadCount: 0 },
      });
    }

    const lastInbound = [...messages].reverse().find(m => m.direction === 'inbound');
    const windowOpen = !!lastInbound && (Date.now() - new Date(lastInbound.createdAt).getTime()) < 24 * 60 * 60 * 1000;

    res.json({ customer, normalizedPhone, conversation, messages, windowOpen });
  } catch (err) {
    console.error('[WA] customer thread error:', err);
    res.status(500).json({ error: 'Failed to fetch customer WhatsApp thread' });
  }
});

// ── GET /api/wa/lead-sources?from=YYYY-MM-DD&to=YYYY-MM-DD — new WA conversations per lead-source channel
// (+ how many became registered customers, best-effort phone join), top campaigns and website pages.
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
function israelDay(d: Date): string {
  return d.toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });
}
router.get('/lead-sources', authenticate, async (req: Request, res: Response) => {
  try {
    const to = typeof req.query.to === 'string' && req.query.to ? req.query.to : israelDay(new Date());
    const from = typeof req.query.from === 'string' && req.query.from
      ? req.query.from
      : israelDay(new Date(Date.now() - 29 * 24 * 60 * 60 * 1000));
    if (!ISO_DAY.test(from) || !ISO_DAY.test(to) || Number.isNaN(Date.parse(from)) || Number.isNaN(Date.parse(to))) {
      return res.status(400).json({ error: 'from/to must be YYYY-MM-DD' });
    }
    if (from > to) return res.status(400).json({ error: 'from must be <= to' });

    const instructorPhones = new Set(await getInstructorConversationPhones());
    const rows = (await fetchLeadSourceRows(from, to)).filter(r => !instructorPhones.has(r.phone));
    res.json(aggregateLeadSources(rows, from, to));
  } catch (err) {
    console.error('[WA] lead-sources report error:', err);
    res.status(500).json({ error: 'Failed to build lead-source report' });
  }
});

export default router;
