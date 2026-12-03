import { Router, Request, Response, NextFunction } from 'express';
import { prisma } from '../utils/prisma.js';
import { AppError } from '../middleware/errorHandler.js';
import { config } from '../config.js';
import { sendWelcomeNotifications, notifyAdminNewLead } from '../services/notifications.js';
import { findOrCreateLeadAppointment } from '../utils/lead-dedup.js';
import { handleStatusReply } from '../services/whatsapp-reminder.service.js';
import { maybeAutoReply } from '../services/whatsapp-auto-bot.js';
import { logAudit } from '../utils/audit.js';
import { sendLeadWelcomeTemplate } from '../services/lead-welcome.js';
import { meetingRevenueForMeeting } from '../utils/revenue.js';
import { calculateInstructorPayment, recalculateDailyInstructorPaymentsForMeeting } from '../services/instructor-payment.js';
import { syncMonthlyFixedForMeetings } from '../services/monthly-fixed-billing.js';
import { broadcastWaSSE } from '../services/wa-events.js';
import { autoRegisterLeadToCycle } from '../services/lead-cycle-registration.js';
import { extractLeadAttribution } from '../utils/lead-attribution.js';
import rateLimit from 'express-rate-limit';

// Rate limiter for public lead submission endpoint
// Max 5 submissions per IP per 10 minutes
const leadsRateLimiter = rateLimit({
  windowMs: 10 * 60 * 1000, // 10 minutes
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'יותר מדי בקשות. נסה שוב מאוחר יותר.' },
  keyGenerator: (req) => {
    // Use X-Forwarded-For if behind nginx proxy
    const forwarded = req.headers['x-forwarded-for'];
    return (Array.isArray(forwarded) ? forwarded[0] : forwarded?.split(',')[0]) || req.ip || 'unknown';
  },
});

// Validate input to prevent XSS / injection via lead forms
function validateLeadInput(name: string, phone?: string): string | null {
  // Reject HTML/script tags or template injection patterns
  const dangerousPattern = /<[^>]*>|\{\{|\}\}|<script|javascript:|on\w+=/i;
  if (dangerousPattern.test(name)) {
    return 'שם לא תקין';
  }
  if (name.trim().length < 2) {
    return 'שם חייב להכיל לפחות 2 תווים';
  }
  if (phone) {
    // Israeli phone: starts with 05 or +9725, 10 digits
    const cleanPhone = phone.replace(/\D/g, '');
    if (cleanPhone.length > 0 && !(
      (cleanPhone.startsWith('05') && cleanPhone.length === 10) ||
      (cleanPhone.startsWith('9725') && cleanPhone.length === 12) ||
      (cleanPhone.startsWith('9722') && cleanPhone.length === 11)
    )) {
      return 'מספר טלפון לא תקין';
    }
  }
  return null;
}

export const webhookRouter = Router();

// API Key authentication middleware
const apiKeyAuth = (req: Request, _res: Response, next: NextFunction) => {
  // Green API incoming webhook — no auth needed (public endpoint)
  if (req.path === '/whatsapp-incoming') return next();

  const apiKey = req.headers['x-api-key'] as string;

  if (!apiKey) {
    return next(new AppError(401, 'API key required'));
  }

  if (apiKey !== config.apiKey) {
    return next(new AppError(401, 'Invalid API key'));
  }

  next();
};

webhookRouter.use(apiKeyAuth);

const GREEN_INBOUND_LEAD_WINDOW_HOURS = Number(process.env.GREEN_INBOUND_LEAD_WINDOW_HOURS || 6);

type GreenMatchedCustomer = {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
};

type GreenMatchedLead = {
  id: string;
  customer_id: string | null;
  customer_name: string;
  customer_phone: string;
  sales_status: string;
};

function normalizePhoneDigits(phone: string): string {
  return phone.replace(/\D/g, '');
}

function phoneLast9(phone: string): string | null {
  const digits = normalizePhoneDigits(phone);
  return digits.length >= 9 ? digits.slice(-9) : null;
}

function normalizeWhatsAppPhone(phone: string): string | null {
  const digits = normalizePhoneDigits(phone);
  if (digits.length < 9) return null;
  if (digits.startsWith('972')) return digits;
  if (digits.startsWith('0')) return `972${digits.slice(1)}`;
  return digits;
}

function greenMessageId(body: any): string | null {
  return (
    body?.idMessage ||
    body?.messageData?.idMessage ||
    body?.messageData?.extendedTextMessageData?.stanzaId ||
    null
  );
}

function greenMessageText(body: any, fallback: string): string {
  const md = body?.messageData;
  const text =
    md?.textMessageData?.textMessage ||
    md?.extendedTextMessageData?.text ||
    md?.imageMessageData?.caption ||
    md?.videoMessageData?.caption ||
    md?.documentMessageData?.caption ||
    md?.documentMessageData?.fileName ||
    md?.buttonMessageData?.textMessage ||
    fallback;

  if (typeof text === 'string' && text.trim()) return text.trim();

  const type = md?.typeMessage;
  return type ? `התקבלה הודעת WhatsApp מסוג ${type}` : 'התקבלה הודעת WhatsApp';
}

async function routeGreenInboundToCrm(params: {
  phone: string;
  chatId: string;
  message: string;
  messageId: string | null;
  messageType?: string;
}) {
  const last9 = phoneLast9(params.phone);
  if (!last9) return;
  const normalizedPhone = normalizeWhatsAppPhone(params.phone);
  if (!normalizedPhone) return;
  const greenWaMessageId = params.messageId ? `green:${params.messageId}` : null;

  if (params.messageId) {
    const existing = await prisma.$queryRaw<{ id: string }[]>`
      SELECT id
      FROM audit_logs
      WHERE entity = 'communication_whatsapp'
        AND new_value->>'greenMessageId' = ${params.messageId}
      LIMIT 1
    `;
    if (existing.length > 0) return;
  }

  if (greenWaMessageId) {
    const existingMessage = await prisma.waMessage.findUnique({
      where: { waMessageId: greenWaMessageId },
      select: { id: true },
    });
    if (existingMessage) return;
  }

  const customers = await prisma.$queryRaw<GreenMatchedCustomer[]>`
    SELECT id, name, phone, email
    FROM customers
    WHERE deleted_at IS NULL
      AND RIGHT(regexp_replace(COALESCE(phone, ''), '[^0-9]', '', 'g'), 9) = ${last9}
    ORDER BY updated_at DESC
    LIMIT 1
  `;

  const windowStart = new Date(Date.now() - GREEN_INBOUND_LEAD_WINDOW_HOURS * 60 * 60 * 1000);
  const leads = await prisma.$queryRaw<GreenMatchedLead[]>`
    SELECT id, customer_id, customer_name, customer_phone, sales_status
    FROM lead_appointments
    WHERE appointment_status NOT IN ('done', 'cancelled', 'rejected')
      AND COALESCE(sales_status, 'new') NOT IN ('converted', 'not_relevant')
      AND RIGHT(regexp_replace(COALESCE(customer_phone, ''), '[^0-9]', '', 'g'), 9) = ${last9}
      AND (
        created_at >= ${windowStart}
        OR updated_at >= ${windowStart}
        OR last_contacted_at >= ${windowStart}
      )
    ORDER BY COALESCE(last_contacted_at, updated_at, created_at) DESC
    LIMIT 1
  `;

  const lead = leads[0];
  let customer: GreenMatchedCustomer | undefined = customers[0];

  if (!customer && lead?.customer_id) {
    const leadCustomer = await prisma.customer.findFirst({
      where: { id: lead.customer_id, deletedAt: null },
      select: { id: true, name: true, phone: true, email: true },
    });
    customer = leadCustomer || undefined;
  }

  if (customer) {
    await prisma.auditLog.create({
      data: {
        userName: 'Green API',
        action: 'CREATE',
        entity: 'communication_whatsapp',
        entityId: customer.id,
        newValue: {
          direction: 'inbound',
          provider: 'green',
          source: 'green_webhook',
          phone: params.phone,
          chatId: params.chatId,
          message: params.message,
          messageType: params.messageType,
          greenMessageId: params.messageId,
          customerId: customer.id,
          customerName: customer.name,
          leadAppointmentId: lead?.id,
        },
      },
    });

    let conversation = await prisma.waConversation.findFirst({
      where: { phone: normalizedPhone },
      orderBy: { lastMessageAt: 'desc' },
    });

    const contactName = customer.name || lead?.customer_name || normalizedPhone;
    const now = new Date();

    if (!conversation) {
      conversation = await prisma.waConversation.create({
        data: {
          phone: normalizedPhone,
          contactName,
          status: 'open',
          unreadCount: 0,
          lastMessageAt: now,
          lastMessagePreview: params.message.slice(0, 100),
          businessPhone: 'Green API',
          phoneNumberId: null,
          aiEnabled: false,
        },
      });
    }

    const waMessage = await prisma.waMessage.create({
      data: {
        conversationId: conversation.id,
        direction: 'inbound',
        content: params.message,
        waMessageId: greenWaMessageId,
        status: 'received',
      },
    });

    await prisma.waConversation.update({
      where: { id: conversation.id },
      data: {
        unreadCount: { increment: 1 },
        lastMessageAt: now,
        lastMessagePreview: params.message.slice(0, 100),
        contactName,
        businessPhone: conversation.businessPhone || 'Green API',
        aiEnabled: false,
        updatedAt: now,
      },
    });

    broadcastWaSSE('new_message', {
      conversationId: conversation.id,
      message: waMessage,
      phone: normalizedPhone,
      contactName,
      provider: 'green',
    });
  }

  if (!lead) return;

  const now = new Date();
  await (prisma as any).leadActivity.create({
    data: {
      leadAppointmentId: lead.id,
      type: 'whatsapp',
      result: 'green_reply',
      note: `הלקוח הגיב ב-WhatsApp Green:\n${params.message}`,
      nextFollowUpAt: now,
    },
  });

  await (prisma as any).leadAppointment.update({
    where: { id: lead.id },
    data: {
      customerId: customer?.id || undefined,
      salesStatus: ['new', 'no_answer'].includes(lead.sales_status) ? 'follow_up' : undefined,
      lastContactResult: 'green_reply',
      lastContactedAt: now,
      nextFollowUpAt: now,
    },
  });
}

// Search cycles by name
// GET /api/webhook/cycles/search?name=xxx
webhookRouter.get('/cycles/search', async (req, res, next) => {
  try {
    const name = req.query.name as string;

    if (!name) {
      throw new AppError(400, 'name query parameter is required');
    }

    const cycles = await prisma.cycle.findMany({
      where: {
        name: {
          contains: name,
          mode: 'insensitive',
        },
        deletedAt: null,
      },
      select: {
        id: true,
        name: true,
        status: true,
        startDate: true,
        endDate: true,
        type: true,
        course: { select: { id: true, name: true } },
        branch: { select: { id: true, name: true } },
        instructor: { select: { id: true, name: true } },
        _count: { select: { meetings: true } },
      },
      orderBy: { startDate: 'desc' },
      take: 10,
    });

    res.json({
      success: true,
      count: cycles.length,
      cycles: cycles.map(c => ({
        id: c.id,
        name: c.name,
        status: c.status,
        startDate: c.startDate,
        endDate: c.endDate,
        type: c.type,
        courseName: c.course?.name,
        branchName: c.branch?.name,
        instructorName: c.instructor?.name,
        meetingsCount: c._count.meetings,
      })),
    });
  } catch (error) {
    next(error);
  }
});

// Get meeting for a cycle by date (defaults to today)
// GET /api/webhook/cycles/:id/meeting?date=2026-02-07 (optional, defaults to today)
webhookRouter.get('/cycles/:id/meeting', async (req, res, next) => {
  try {
    const cycleId = req.params.id;
    const dateParam = req.query.date as string;

    // Parse date or use today
    let targetDate: Date;
    if (dateParam) {
      targetDate = new Date(dateParam);
    } else {
      targetDate = new Date();
    }
    targetDate.setHours(0, 0, 0, 0);

    const nextDay = new Date(targetDate);
    nextDay.setDate(nextDay.getDate() + 1);

    const meeting = await prisma.meeting.findFirst({
      where: {
        cycleId,
        scheduledDate: {
          gte: targetDate,
          lt: nextDay,
        },
        status: { not: 'tentative' }, // unconfirmed cycle — not a real meeting yet
      },
      select: {
        id: true,
        scheduledDate: true,
        startTime: true,
        endTime: true,
        status: true,
        zoomJoinUrl: true,
      },
    });

    if (!meeting) {
      res.json({
        success: true,
        meeting: null,
        message: `No meeting found for date ${targetDate.toISOString().split('T')[0]}`,
      });
      return;
    }

    res.json({
      success: true,
      meeting: {
        id: meeting.id,
        scheduledDate: meeting.scheduledDate.toISOString().split('T')[0],
        startTime: meeting.startTime,
        endTime: meeting.endTime,
        status: meeting.status,
        hasZoomLink: !!meeting.zoomJoinUrl,
      },
    });
  } catch (error) {
    next(error);
  }
});

// Get next scheduled meeting for a cycle
// GET /api/webhook/cycles/:id/next-meeting
webhookRouter.get('/cycles/:id/next-meeting', async (req, res, next) => {
  try {
    const cycleId = req.params.id;
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const meeting = await prisma.meeting.findFirst({
      where: {
        cycleId,
        status: 'scheduled',
        scheduledDate: { gte: today },
      },
      orderBy: { scheduledDate: 'asc' },
      select: {
        id: true,
        scheduledDate: true,
        startTime: true,
        endTime: true,
        status: true,
        zoomJoinUrl: true,
      },
    });

    if (!meeting) {
      res.json({
        success: true,
        meeting: null,
        message: 'No upcoming scheduled meetings found',
      });
      return;
    }

    res.json({
      success: true,
      meeting: {
        id: meeting.id,
        scheduledDate: meeting.scheduledDate.toISOString().split('T')[0],
        startTime: meeting.startTime,
        endTime: meeting.endTime,
        status: meeting.status,
        hasZoomLink: !!meeting.zoomJoinUrl,
      },
    });
  } catch (error) {
    next(error);
  }
});

// Update meeting Zoom link
// POST /api/webhook/meetings/:id/zoom
webhookRouter.post('/meetings/:id/zoom', async (req, res, next) => {
  try {
    const meetingId = req.params.id;
    const { zoomMeetingId, zoomJoinUrl, zoomStartUrl } = req.body;

    if (!zoomJoinUrl) {
      throw new AppError(400, 'zoomJoinUrl is required');
    }

    const meeting = await prisma.meeting.update({
      // Tentative meetings never get video links (confirm the cycle first).
      where: { id: meetingId, status: { not: 'tentative' } },
      data: {
        zoomMeetingId: zoomMeetingId || null,
        zoomJoinUrl,
        zoomStartUrl: zoomStartUrl || null,
      },
      select: {
        id: true,
        zoomMeetingId: true,
        zoomJoinUrl: true,
        zoomStartUrl: true,
      },
    });

    res.json({
      success: true,
      meeting,
    });
  } catch (error) {
    next(error);
  }
});

// Bulk update Zoom links for a cycle
// POST /api/webhook/cycles/:id/zoom
webhookRouter.post('/cycles/:id/zoom', async (req, res, next) => {
  try {
    const cycleId = req.params.id;
    const { meetings } = req.body;

    if (!Array.isArray(meetings)) {
      throw new AppError(400, 'meetings array is required');
    }

    const updates = await Promise.all(
      meetings.map(async (m: { meetingId: string; zoomMeetingId?: string; zoomJoinUrl: string; zoomStartUrl?: string }) => {
        return prisma.meeting.update({
          where: {
            id: m.meetingId,
            cycleId, // Ensure meeting belongs to cycle
            status: { not: 'tentative' }, // tentative meetings never get video links
          },
          data: {
            zoomMeetingId: m.zoomMeetingId || null,
            zoomJoinUrl: m.zoomJoinUrl,
            zoomStartUrl: m.zoomStartUrl || null,
          },
        });
      })
    );

    res.json({
      success: true,
      updated: updates.length,
    });
  } catch (error) {
    next(error);
  }
});

// Get cycle meetings for Zoom creation
// GET /api/webhook/cycles/:id/meetings
webhookRouter.get('/cycles/:id/meetings', async (req, res, next) => {
  try {
    const cycleId = req.params.id;

    const cycle = await prisma.cycle.findUnique({
      where: { id: cycleId },
      include: {
        course: { select: { name: true } },
        instructor: { select: { name: true, email: true } },
        meetings: {
          where: { status: 'scheduled' },
          orderBy: { scheduledDate: 'asc' },
          select: {
            id: true,
            scheduledDate: true,
            startTime: true,
            endTime: true,
            zoomJoinUrl: true,
          },
        },
      },
    });

    if (!cycle) {
      throw new AppError(404, 'Cycle not found');
    }

    res.json({
      cycle: {
        id: cycle.id,
        name: cycle.name,
        courseName: cycle.course.name,
        instructorName: cycle.instructor.name,
        instructorEmail: cycle.instructor.email,
        isOnline: cycle.isOnline,
      },
      meetings: cycle.meetings.map(m => ({
        id: m.id,
        scheduledDate: m.scheduledDate.toISOString().split('T')[0],
        startTime: m.startTime,
        endTime: m.endTime,
        hasZoomLink: !!m.zoomJoinUrl,
      })),
    });
  } catch (error) {
    next(error);
  }
});

// LMS signups and checkout leads come from someone already mid-flow on the site;
// the generic chatbot welcome ("ask me about ages, prices...") doesn't fit them.
const NO_WELCOME_SOURCES = new Set(['website-lms', 'purchase-form']);
// An LMS signup is usually followed seconds later by a purchase-form lead for the same
// person. Hold the signup alert briefly so only one (the richer purchase) alert goes out.
const LMS_SIGNUP_NOTIFY_DELAY_MS = 2 * 60 * 1000;
// Repeat submissions merged into a lead touched within this window don't re-alert
// (checkout leads always alert - they signal intent to pay).
const REPEAT_NOTIFY_WINDOW_MS = 60 * 60 * 1000;

function notifyAdminWebsiteLead(
  data: Parameters<typeof notifyAdminNewLead>[0],
  ctx: { source: string; lead: { id: string; updatedAt?: Date | null }; previousUpdatedAt?: Date | null },
) {
  const { source, lead, previousUpdatedAt } = ctx;
  if (
    source !== 'purchase-form' &&
    previousUpdatedAt &&
    Date.now() - new Date(previousUpdatedAt).getTime() < REPEAT_NOTIFY_WINDOW_MS
  ) {
    console.log(`[WEBHOOK] Skipping admin alert for lead ${lead.id} (${source}) - same lead alerted within the last hour`);
    return;
  }

  const send = () =>
    notifyAdminNewLead(data).catch(err => console.error('[WEBHOOK] Failed to notify admin:', err));

  if (source !== 'website-lms') {
    send();
    return;
  }

  const touchedAt = lead.updatedAt ? new Date(lead.updatedAt).getTime() : 0;
  setTimeout(async () => {
    try {
      const current = await prisma.leadAppointment.findUnique({ where: { id: lead.id }, select: { updatedAt: true } });
      if (current?.updatedAt && current.updatedAt.getTime() > touchedAt) {
        console.log(`[WEBHOOK] Skipping LMS signup alert for lead ${lead.id} - a later submission already alerted`);
        return;
      }
    } catch (err) {
      console.error('[WEBHOOK] LMS signup alert check failed, sending anyway:', err);
    }
    send();
  }, LMS_SIGNUP_NOTIFY_DELAY_MS).unref?.();
}

// Create a lead/customer from external website
// POST /api/webhook/leads
webhookRouter.post('/leads', leadsRateLimiter, async (req, res, next) => {
  try {
    const {
      name,
      phone,
      email,
      city,
      notes,
      source = 'website',
      students, // Optional: array of { name, birthDate?, grade? }
      // New fields from website form
      childName,
      childAge,
      grade,
      interest,
      cycleLabel,
      message,
    } = req.body;
    const cycleId = String(req.body.cycleId || req.body.cycle_id || req.body.selectedCycleId || '').trim();
    // hai.tech forms (via the LMS lead proxy) send UTM/gclid nested under `utm`; top-level fields win.
    const nestedUtm = req.body.utm && typeof req.body.utm === 'object' && !Array.isArray(req.body.utm) ? req.body.utm : {};
    const attribution = extractLeadAttribution({ ...nestedUtm, ...req.body });

    if (!name) {
      throw new AppError(400, 'name is required');
    }

    if (!phone && !email) {
      throw new AppError(400, 'Either phone or email is required');
    }

    // Security: validate input against XSS/injection
    const validationError = validateLeadInput(name, phone);
    if (validationError) {
      console.warn(`[WEBHOOK/leads] Rejected suspicious input from ${req.ip}: name="${name}", phone="${phone}"`);
      throw new AppError(400, validationError);
    }

    // Log the incoming IP for audit
    const clientIp = (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() || req.ip;
    console.log(`[WEBHOOK/leads] New lead from IP ${clientIp}: ${name} / ${phone}`);

    // Validate phone format if provided
    if (phone) {
      const phoneRegex = /^[\d\s\-\+\(\)]{7,20}$/;
      if (!phoneRegex.test(phone.trim())) {
        throw new AppError(400, 'Invalid phone number format');
      }
    }

    // Check if customer already exists by phone or email
    let existingCustomer = null;
    if (phone) {
      existingCustomer = await prisma.customer.findFirst({
        where: { phone },
      });
    }
    if (!existingCustomer && email) {
      existingCustomer = await prisma.customer.findFirst({
        where: { email },
      });
    }

    // Build notes from all available info
    const buildNotes = () => {
      const parts = [];
      if (interest) parts.push(`תחום עניין: ${interest}`);
      if (message) parts.push(`הודעה: ${message}`);
      if (notes) parts.push(notes);
      if (childName && childAge) parts.push(`ילד/ה: ${childName}, גיל ${childAge}`);
      else if (childName) parts.push(`ילד/ה: ${childName}`);
      if (cycleId) parts.push(`מחזור: ${cycleId}`);
      if (attribution.note) parts.push(attribution.note);
      return parts.length > 0 ? parts.join(' | ') : 'פנייה חדשה';
    };

    if (existingCustomer) {
      // Update existing customer with any new info
      const noteText = buildNotes();
      const customer = await prisma.customer.update({
        where: { id: existingCustomer.id },
        data: {
          notes: existingCustomer.notes
            ? `${existingCustomer.notes}\n---\n[${new Date().toISOString()}] ${source}: ${noteText}`
            : `[${new Date().toISOString()}] ${source}: ${noteText}`,
          source: existingCustomer.source || source || 'website',
        },
        include: {
          students: true,
        },
      });

      // If childName provided, check if student exists and create if not
      if (childName) {
        const existingStudent = await prisma.student.findFirst({
          where: { customerId: existingCustomer.id, name: childName },
        });
        if (!existingStudent) {
          await prisma.student.create({
            data: {
              customerId: existingCustomer.id,
              name: childName,
              notes: childAge ? `גיל: ${childAge}${interest ? ` | תחום עניין: ${interest}` : ''}` : (interest ? `תחום עניין: ${interest}` : undefined),
            },
          });
        }
      }

      // Existing customers should still create/merge a lead record just like new leads
      const { lead, isDuplicate, previousUpdatedAt } = await findOrCreateLeadAppointment({
        customerId: customer.id,
        customerName: customer.name,
        customerPhone: customer.phone || phone || '',
        customerEmail: customer.email || email || null,
        childName: childName || null,
        interest: interest || null,
        source,
        appointmentStatus: 'pending',
        appointmentNotes: noteText,
        campaignId: attribution.campaignId ?? null,
        campaignName: attribution.campaignName ?? null,
        adId: attribution.adId ?? null,
        adName: attribution.adName ?? null,
        adsetName: attribution.adsetName ?? null,
        formId: attribution.formId ?? null,
      });

      const autoRegistration = await autoRegisterLeadToCycle({
        source,
        customerId: customer.id,
        childName: childName || null,
        childAge: childAge || null,
        grade: grade || null,
        cycleId,
        cycleLabel: cycleLabel || null,
        interest: interest || null,
      });

      // Send welcome template also for returning customers (every new lead submission)
      if (customer.phone && !NO_WELCOME_SOURCES.has(source)) {
        sendLeadWelcomeTemplate(customer.phone, customer.name, interest)
          .catch(err => console.error('[WEBHOOK] welcome template error (existing customer):', err));
      }

      // Notify admin about returning lead
      notifyAdminWebsiteLead({
        name: customer.name,
        phone: customer.phone,
        email: customer.email,
        childName: childName || undefined,
        interest: interest || undefined,
        source,
        customerId: customer.id,
        leadAppointmentId: lead.id,
      }, { source, lead, previousUpdatedAt: isDuplicate ? previousUpdatedAt : null });


      // Create audit log for repeat website lead activity as well
      logAudit({
        userId: 'system',
        userName: 'Website Lead',
        action: isDuplicate ? 'UPDATE' : 'CREATE',
        entity: 'lead_appointment',
        entityId: lead.id,
        req,
        newValue: {
          source,
          customerId: customer.id,
          name: customer.name,
          phone: customer.phone,
          email: customer.email,
          childName,
          cycleId,
          cycleLabel,
          autoRegistration,
          interest,
          isDuplicate,
          attribution,
          clientIp,
        },
      }).catch(err => console.error('[WEBHOOK] Failed to create audit log (existing customer):', err));

      res.json({
        success: true,
        isNew: false,
        isDuplicateLead: isDuplicate,
        customer: {
          id: customer.id,
          name: customer.name,
          phone: customer.phone,
          email: customer.email,
        },
        lead: {
          id: lead.id,
          appointmentStatus: lead.appointmentStatus,
        },
        autoRegistration,
        message: 'Customer already exists, customer and lead updated',
      });
      return;
    }

    // Build student data from either students array or childName/childAge
    let studentsToCreate: Array<{ name: string; birthDate?: Date | null; grade?: string | null; notes?: string }> = [];

    if (students && Array.isArray(students) && students.length > 0) {
      studentsToCreate = students.map((s: { name: string; birthDate?: string; grade?: string }) => ({
        name: s.name,
        birthDate: s.birthDate ? new Date(s.birthDate) : null,
        grade: s.grade || null,
      }));
    } else if (childName) {
      studentsToCreate = [{
        name: childName,
        notes: childAge ? `גיל: ${childAge}${interest ? ` | תחום עניין: ${interest}` : ''}` : (interest ? `תחום עניין: ${interest}` : undefined),
      }];
    }

    const noteText = buildNotes();

    // Create new customer
    const customer = await prisma.customer.create({
      data: {
        name,
        phone: phone || null,
        email: email || null,
        city: city || null,
        notes: `[${new Date().toISOString()}] ${source}: ${noteText}`,
        source: source || 'website',
        students: studentsToCreate.length > 0
          ? { create: studentsToCreate }
          : undefined,
      },
      include: {
        students: true,
      },
    });

    // Create/find LeadAppointment record (idempotent — initiateVapiCall below
    // calls findOrCreateLeadAppointment again and will reuse this same lead)
    const { lead } = await findOrCreateLeadAppointment({
      customerId: customer.id,
      customerName: customer.name,
      customerPhone: customer.phone || phone || '',
      customerEmail: customer.email || null,
      childName: childName || null,
      interest: interest || null,
      source,
      appointmentStatus: 'pending',
      appointmentNotes: noteText,
      campaignId: attribution.campaignId ?? null,
      campaignName: attribution.campaignName ?? null,
      adId: attribution.adId ?? null,
      adName: attribution.adName ?? null,
      adsetName: attribution.adsetName ?? null,
      formId: attribution.formId ?? null,
    });

    const autoRegistration = await autoRegisterLeadToCycle({
      source,
      customerId: customer.id,
      childName: childName || null,
      childAge: childAge || null,
      grade: grade || null,
      cycleId,
      cycleLabel: cycleLabel || null,
      interest: interest || null,
    });

    // Send welcome notifications (async, don't block response)
    if (!NO_WELCOME_SOURCES.has(source)) {
      sendWelcomeNotifications({
        name: customer.name,
        phone: customer.phone,
        email: customer.email,
      }).catch(err => console.error('[WEBHOOK] Failed to send welcome notifications:', err));
    }

    // Auto-send WhatsApp welcome template to new leads (feature flag gated)
    if (customer.phone && !NO_WELCOME_SOURCES.has(source)) {
      sendLeadWelcomeTemplate(customer.phone, customer.name, interest)
        .catch(err => console.error('[WEBHOOK] welcome template error:', err));
    }

    // Notify admin about new lead
    notifyAdminWebsiteLead({
      name: customer.name,
      phone: customer.phone,
      email: customer.email,
      childName: childName || undefined,
      interest: interest || undefined,
      source,
      customerId: customer.id,
      leadAppointmentId: lead.id,
    }, { source, lead });


    // Create audit log (includes IP + user-agent via req)
    logAudit({
      userId: 'system',
      userName: 'Website Lead',
      action: 'CREATE',
      entity: 'customer',
      entityId: customer.id,
      req,
      newValue: {
        source,
        name: customer.name,
        phone: customer.phone,
        email: customer.email,
        childName,
        cycleId,
        cycleLabel,
        autoRegistration,
        interest,
        attribution,
        clientIp,
      },
    }).catch(err => console.error('[WEBHOOK] Failed to create audit log:', err));

    res.status(201).json({
      success: true,
      isNew: true,
      customer: {
        id: customer.id,
        name: customer.name,
        phone: customer.phone,
        email: customer.email,
        students: customer.students.map(s => ({
          id: s.id,
          name: s.name,
        })),
      },
      autoRegistration,
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/webhook/whatsapp-summary
// Receives WhatsApp conversation summaries from Make.com
// Creates LeadAppointment records (and optionally Customer records)
webhookRouter.post('/whatsapp-summary', async (req, res, next) => {
  try {
    // Accept both array and single object
    const items = Array.isArray(req.body) ? req.body : [req.body];
    const results = [];

    for (const item of items) {
      const { summary, name, phone, email, child_name, child_age } = item;

      if (!name && !phone) {
        results.push({ error: 'name or phone is required', item });
        continue;
      }

      // Try to find or create customer
      let customerId: string | null = null;
      if (phone) {
        const existing = await prisma.customer.findFirst({ where: { phone } });
        if (existing) {
          customerId = existing.id;
          // Append summary to customer notes
          await prisma.customer.update({
            where: { id: existing.id },
            data: {
              notes: existing.notes
                ? `${existing.notes}\n---\n[${new Date().toISOString()}] whatsapp: ${summary || 'שיחת וואטסאפ'}`
                : `[${new Date().toISOString()}] whatsapp: ${summary || 'שיחת וואטסאפ'}`,
            },
          });
        } else if (name) {
          const customer = await prisma.customer.create({
            data: {
              name,
              phone,
              email: (email && email !== 'לא') ? email : null,
              notes: `[${new Date().toISOString()}] whatsapp: ${summary || 'שיחת וואטסאפ'}`,
              source: 'whatsapp',
              students: (child_name && child_name !== 'לא') ? {
                create: [{
                  name: child_name,
                  notes: (child_age && child_age !== 'לא') ? `גיל: ${child_age}` : undefined,
                }],
              } : undefined,
            },
          });
          customerId = customer.id;
        }
      }

      // Create or merge LeadAppointment (dedup by phone)
      const { lead, isDuplicate } = await findOrCreateLeadAppointment({
        customerId,
        customerName: name || 'לא ידוע',
        customerPhone: phone || '',
        customerEmail: (email && email !== 'לא') ? email : null,
        childName: (child_name && child_name !== 'לא') ? child_name : null,
        source: 'whatsapp',
        callSummary: summary || null,
        appointmentStatus: 'new',
      });

      if (isDuplicate) {
        console.log(`[WhatsApp-summary] Merged duplicate lead for phone ${phone}`);
      }

      results.push({ success: true, leadId: lead.id, customerId, isDuplicate });
    }

    // Notify admin
    const count = results.filter(r => r.success).length;
    if (count > 0) {
      const firstSuccess = results.find(r => r.success);
      notifyAdminNewLead({
        name: items[0]?.name || 'לא ידוע',
        phone: items[0]?.phone || null,
        source: 'whatsapp',
        customerId: firstSuccess?.customerId,
        leadAppointmentId: firstSuccess?.leadId,
      }).catch(err => console.error('[WEBHOOK] Failed to notify admin:', err));
    }

    logAudit({
      userId: 'system',
      userName: 'Make WhatsApp',
      action: 'CREATE',
      entity: 'lead_appointment',
      entityId: results[0]?.leadId || 'batch',
      newValue: { count, source: 'whatsapp' },
    }).catch(err => console.error('[WEBHOOK] Failed to create audit log:', err));

    res.status(201).json({ success: true, results });
  } catch (error) {
    next(error);
  }
});

// Generic meeting update
// Helper function to recalculate meeting financials
async function recalculateMeetingFinancials(meetingId: string) {
  const meeting = await prisma.meeting.findUnique({
    where: { id: meetingId },
    include: {
      cycle: {
        include: {
          registrations: {
            where: { status: { in: ['registered', 'active', 'completed'] } },
          },
        },
      },
      instructor: true,
    },
  });

  if (!meeting || meeting.status !== 'completed') {
    return null;
  }

  const cycleData = meeting.cycle;

  const revenue = meetingRevenueForMeeting(cycleData, meeting);

  const instructorPayment = calculateInstructorPayment(cycleData, meeting.instructor, meeting);

  const profit = revenue - instructorPayment;

  // Update meeting with calculated values
  const updatedMeeting = await prisma.meeting.update({
    where: { id: meetingId },
    data: {
      revenue,
      instructorPayment,
      profit,
    },
  });
  await recalculateDailyInstructorPaymentsForMeeting(updatedMeeting);
  // Monthly-fixed orders: restore the month split the per-meeting revenue overwrote.
  await syncMonthlyFixedForMeetings([meetingId]);
  return updatedMeeting;
}

// PATCH /api/webhook/meetings/:id
webhookRouter.patch('/meetings/:id', async (req, res, next) => {
  try {
    const meetingId = req.params.id;
    const allowedFields = ['zoomMeetingId', 'zoomJoinUrl', 'zoomStartUrl', 'topic', 'notes', 'status'];
    const validStatuses = ['scheduled', 'completed', 'cancelled', 'postponed'];

    const updateData: Record<string, any> = {};
    for (const field of allowedFields) {
      if (req.body[field] !== undefined) {
        // Validate status value
        if (field === 'status' && !validStatuses.includes(req.body[field])) {
          throw new AppError(400, `Invalid status. Must be one of: ${validStatuses.join(', ')}`);
        }
        updateData[field] = req.body[field];
      }
    }

    if (Object.keys(updateData).length === 0) {
      throw new AppError(400, 'No valid fields to update');
    }

    let meeting = await prisma.meeting.update({
      where: { id: meetingId },
      data: updateData,
    });

    // If status changed to completed, automatically recalculate financials
    if (updateData.status === 'completed') {
      const recalculated = await recalculateMeetingFinancials(meetingId);
      if (recalculated) {
        meeting = recalculated;
      }
    } else if (updateData.status) {
      // Monthly-fixed orders: cancel/postpone/reschedule changes the month split.
      await syncMonthlyFixedForMeetings([meetingId]);
    }

    res.json({
      success: true,
      meeting,
    });
  } catch (error) {
    next(error);
  }
});

// ==================== Incoming WhatsApp (Green API) ====================
// POST /api/webhook/whatsapp-incoming
// Handles: instructor poll replies + text replies for CRM status updates only.
// Group messages are ignored.
webhookRouter.post('/whatsapp-incoming', async (req: Request, res: Response) => {
  // Always return 200 quickly to Green API
  res.json({ received: true });

  try {
    const body = req.body;
    const typeWebhook = body?.typeWebhook;

    // Only handle incoming messages
    if (typeWebhook !== 'incomingMessageReceived') return;

    const chatId: string = body?.senderData?.chatId || '';

    // Ignore all group messages
    if (chatId.includes('@g.us')) return;

    // Extract phone number (remove @c.us)
    const phone = chatId.replace('@c.us', '');
    if (!phone) return;

    const msgType = body?.messageData?.typeMessage;
    let isYes: boolean | null = null;
    let rawMessage = '';

    if (msgType === 'pollUpdateMessage') {
      // Green API has shipped at least two payload shapes for poll votes over
      // time. The "votes" array lives under one of: pollMessageData,
      // pollUpdateMessageData, or (legacy) pollUpdateMessageData.stateMessage.
      // Voter entries are usually plain chatId strings ("9725...@c.us"), but
      // we've also seen objects with id/chatId/voter fields. Try every shape
      // before giving up — and log the raw payload if we still come up empty,
      // so the next format change is one log line away from a fix.
      const md = body?.messageData;
      const votes: any[] =
        md?.pollMessageData?.votes ||
        md?.pollUpdateMessageData?.votes ||
        md?.pollUpdateMessageData?.stateMessage?.votes ||
        [];

      const phoneDigits = phone.replace(/\D/g, '');
      const voterMatches = (voter: unknown): boolean => {
        const candidate =
          typeof voter === 'string'
            ? voter
            : (voter as any)?.id || (voter as any)?.chatId || (voter as any)?.voter || '';
        return typeof candidate === 'string' && candidate.replace(/\D/g, '').includes(phoneDigits);
      };

      for (const vote of votes) {
        const voters: any[] = vote?.optionVoters || vote?.voters || [];
        if (!voters.some(voterMatches)) continue;
        rawMessage = vote?.optionName || vote?.name || '';
        if (rawMessage.includes('כן') || rawMessage.toLowerCase().includes('yes') || rawMessage.includes('✅')) {
          isYes = true;
        } else if (rawMessage.includes('לא') || rawMessage.toLowerCase().includes('no') || rawMessage.includes('❌')) {
          isYes = false;
        }
        break;
      }

      if (isYes === null) {
        // Parser couldn't extract a vote. Dump enough of the payload to
        // diagnose without flooding logs.
        const dump = JSON.stringify({ messageData: md }, null, 0).slice(0, 2000);
        console.warn(`[WhatsApp] pollUpdateMessage parsed nothing for ${phone}. payload=${dump}`);
      }
    } else if (msgType === 'textMessage' || msgType === 'extendedTextMessage') {
      rawMessage =
        body?.messageData?.textMessageData?.textMessage ||
        body?.messageData?.extendedTextMessageData?.text ||
        '';
      const lower = rawMessage.toLowerCase().trim();
      if (/^(כן|כ|נכון|yes|y|עברתי|העברתי|✅)/.test(lower)) {
        isYes = true;
      } else if (/^(לא|ל|no|n|לא עברתי|❌)/.test(lower)) {
        isYes = false;
      }
    }

    if (isYes !== null) {
      await handleStatusReply(phone, isYes);
    } else {
      console.log(`[WhatsApp] Unrecognized incoming message from ${phone}: "${rawMessage}"`);
      // Catch-all bot: anything we don't otherwise process gets a one-time
      // "I'm a bot, contact 053-300-9742" reply. State lives in a flat JSON
      // file — see services/whatsapp-auto-bot.ts.
      maybeAutoReply(chatId).catch(err =>
        console.error('[WhatsApp] auto-bot reply failed:', err?.message || err),
      );
    }

    const message = greenMessageText(body, rawMessage);
    await routeGreenInboundToCrm({
      phone,
      chatId,
      message,
      messageId: greenMessageId(body),
      messageType: msgType,
    });
  } catch (error: any) {
    console.error('[WhatsApp] Error processing incoming message:', error.message);
  }
});
