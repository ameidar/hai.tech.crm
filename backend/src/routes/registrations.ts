import { Router } from 'express';
import { randomBytes } from 'crypto';
import { prisma } from '../utils/prisma.js';
import { authenticate, cycleRosterOrAdmin, managerOrAdmin } from '../middleware/auth.js';
import { AppError } from '../middleware/errorHandler.js';
import { recalcMeetingRevenue } from '../utils/recalcMeetingRevenue.js';
import { registrationAffectsRevenue } from '../utils/revenue.js';
import { updateRegistrationSchema, uuidSchema } from '../types/schemas.js';
import { z } from 'zod';
import { parsePaginationParams, paginatedResponse } from '../utils/pagination.js';
import { sendEmail, sendWhatsAppMessage } from '../services/notifications.js';
import { logAudit, logUpdateAudit } from '../utils/audit.js';
import { cancelFutureMeetingsForCycle } from '../services/cancellations.js';
import { autoConvertLeadsForRegistration } from '../services/lead-payment-evidence.js';
import { PAYMENT_STATUSES, isPaidPaymentStatus } from '../utils/payment-status.js';
import { getRegistrationRefundSuggestion, issueRegistrationRefund } from '../services/registration-refund.js';

// `refunded` (זוכה) is not a paid status — moving to it never counts as "became paid".
function becamePaid(oldStatus: string | null | undefined, newStatus: string | null | undefined) {
  return isPaidPaymentStatus(newStatus) && !isPaidPaymentStatus(oldStatus);
}

async function hasActiveRegistrations(cycleId: string): Promise<boolean> {
  const activeCount = await prisma.registration.count({
    where: {
      cycleId,
      status: { in: ['registered', 'active'] },
    },
  });
  return activeCount > 0;
}

export const registrationsRouter = Router();

registrationsRouter.use(authenticate);

// List registrations
registrationsRouter.get('/', async (req, res, next) => {
  try {
    const { page, limit, skip, take, sort, order } = parsePaginationParams(req.query);
    const status = req.query.status as string | undefined;
    const paymentStatus = req.query.paymentStatus as string | undefined;
    const cycleId = req.query.cycleId as string | undefined;
    const studentId = req.query.studentId as string | undefined;

    const where = {
      ...(status && { status: status as any }),
      ...(paymentStatus && { paymentStatus: paymentStatus as any }),
      ...(cycleId && { cycleId }),
      ...(studentId && { studentId }),
    };

    const [registrations, total] = await Promise.all([
      prisma.registration.findMany({
        where,
        include: {
          student: {
            include: {
              customer: { select: { id: true, name: true, phone: true, email: true } },
            },
          },
          cycle: {
            include: {
              course: { select: { id: true, name: true } },
              branch: { select: { id: true, name: true } },
            },
          },
        },
        orderBy: { [sort || 'registrationDate']: order },
        skip,
        take,
      }),
      prisma.registration.count({ where }),
    ]);

    res.json(paginatedResponse(registrations, total, page, limit));
  } catch (error) {
    next(error);
  }
});

// Get registration by ID
registrationsRouter.get('/:id', async (req, res, next) => {
  try {
    const id = uuidSchema.parse(req.params.id);

    const registration = await prisma.registration.findUnique({
      where: { id },
      include: {
        student: {
          include: {
            customer: true,
          },
        },
        cycle: {
          include: {
            course: true,
            branch: true,
            instructor: { select: { id: true, name: true } },
          },
        },
        attendance: {
          include: {
            meeting: {
              select: { id: true, scheduledDate: true, status: true },
            },
          },
          orderBy: { recordedAt: 'desc' },
        },
      },
    });

    if (!registration) {
      throw new AppError(404, 'Registration not found');
    }

    res.json(registration);
  } catch (error) {
    next(error);
  }
});

// Update registration
registrationsRouter.put('/:id', cycleRosterOrAdmin, async (req, res, next) => {
  try {
    const id = uuidSchema.parse(req.params.id);
    const data = updateRegistrationSchema.parse(req.body);

    const oldRegistration = await prisma.registration.findUnique({ where: { id } });

    const { refundAmount, refundDate, creditInvoiceLink, ...coreData } = data;
    const updateData: any = {
      ...coreData,
      cancellationDate: data.status === 'cancelled' || data.status === 'pending_cancellation' ? new Date() : undefined,
    };

    // Auto-set paymentStatus = 'paid' when payment method is institutional
    if (updateData.paymentMethod === 'institutional') {
      updateData.paymentStatus = 'paid';
    }
    if (refundAmount !== undefined) updateData.refundAmount = refundAmount;
    if (refundDate !== undefined) updateData.refundDate = refundDate ? new Date(refundDate) : null;
    if (creditInvoiceLink !== undefined) updateData.creditInvoiceLink = creditInvoiceLink;

    const registration = await prisma.registration.update({
      where: { id },
      data: updateData,
      include: {
        student: {
          include: {
            customer: { select: { id: true, name: true, phone: true } },
          },
        },
        cycle: {
          select: { id: true, name: true },
        },
      },
    });

    // Audit log
    if (oldRegistration) {
      await logUpdateAudit({ entity: 'Registration', entityId: id, oldRecord: oldRegistration, newRecord: registration, req });
    }

    // Final cancellation requires a manager/admin action. Pending cancellation only
    // flags the registration for review and must not cancel the whole cycle.
    if (data.status === 'cancelled' && !(await hasActiveRegistrations(registration.cycle.id))) {
      cancelFutureMeetingsForCycle(registration.cycle.id, { req, markCycleCancelled: true }).catch(err =>
        console.error('[CANCEL CASCADE] Error:', err)
      );
    }

    if (registrationAffectsRevenue(oldRegistration, data)) {
      // Recalculate future meeting revenues: student count (cancellation) or the
      // registration amount (late payment) changed.
      recalcMeetingRevenue(registration.cycle.id).catch(err =>
        console.error('[RECALC REVENUE] Error:', err)
      );
    }

    if (becamePaid(oldRegistration?.paymentStatus, updateData.paymentStatus)) {
      await autoConvertLeadsForRegistration(registration.id);
    }

    res.json(registration);
  } catch (error) {
    next(error);
  }
});

// Delete registration
registrationsRouter.delete('/:id', cycleRosterOrAdmin, async (req, res, next) => {
  try {
    const id = uuidSchema.parse(req.params.id);

    const oldRegistration = await prisma.registration.findUnique({ where: { id } });

    // Delete related CancellationRequests first (no cascade defined)
    await prisma.cancellationRequest.deleteMany({ where: { registrationId: id } });

    await prisma.registration.delete({
      where: { id },
    });

    if (oldRegistration) {
      await logAudit({ action: 'DELETE', entity: 'Registration', entityId: id, oldValue: { status: oldRegistration.status, studentId: oldRegistration.studentId, cycleId: oldRegistration.cycleId }, req });
    }

    res.status(204).send();
  } catch (error) {
    next(error);
  }
});

// Cancel registration
registrationsRouter.post('/:id/cancel', cycleRosterOrAdmin, async (req, res, next) => {
  try {
    const id = uuidSchema.parse(req.params.id);
    const { reason } = z.object({ reason: z.string().optional() }).parse(req.body);

    const oldRegistration = await prisma.registration.findUnique({ where: { id } });

    const registration = await prisma.registration.update({
      where: { id },
      data: {
        status: 'cancelled',
        cancellationDate: new Date(),
        cancellationReason: reason,
      },
      include: {
        student: { select: { name: true } },
        cycle: { select: { id: true, name: true } },
      },
    });

    // Audit log
    if (oldRegistration) {
      await logUpdateAudit({ entity: 'Registration', entityId: id, oldRecord: oldRegistration, newRecord: registration, req });
    }

    // Final cancellation: if this was the last active registration, cancel the
    // cycle and only its future open meetings.
    if (!(await hasActiveRegistrations(registration.cycle.id))) {
      cancelFutureMeetingsForCycle(registration.cycle.id, { req, markCycleCancelled: true }).catch(err =>
        console.error('[CANCEL CASCADE] Error:', err)
      );
    }

    // Recalculate future meeting revenues based on new student count
    recalcMeetingRevenue(registration.cycle.id).catch(err =>
      console.error('[RECALC REVENUE] Error:', err)
    );

    res.json(registration);
  } catch (error) {
    next(error);
  }
});

// Send cancellation form to customer
registrationsRouter.post('/:id/send-cancellation-form', cycleRosterOrAdmin, async (req, res, next) => {
  try {
    const id = uuidSchema.parse(req.params.id);

    const registration = await prisma.registration.findUnique({
      where: { id },
      include: {
        student: {
          include: {
            customer: { select: { id: true, name: true, phone: true, email: true } },
          },
        },
        cycle: {
          include: {
            course: { select: { id: true, name: true } },
          },
        },
      },
    });

    if (!registration) {
      throw new AppError(404, 'Registration not found');
    }

    const customer = registration.student.customer;
    if (!customer) {
      throw new AppError(400, 'לא נמצא לקוח להרשמה זו');
    }

    const courseName = registration.cycle.course?.name || registration.cycle.name;

    // Find existing pending request or create a new one
    let cancellationRequest = await prisma.cancellationRequest.findFirst({
      where: { registrationId: id, status: 'pending' },
    });

    let token: string;
    if (cancellationRequest) {
      token = cancellationRequest.token;
    } else {
      token = randomBytes(32).toString('hex');
      cancellationRequest = await prisma.cancellationRequest.create({
        data: {
          registrationId: id,
          customerName: customer.name,
          studentName: registration.student.name,
          token,
          status: 'pending',
        },
      });
    }

    // Mark registration as pending_cancellation so UI shows the indicator
    if (registration.status !== 'pending_cancellation' && registration.status !== 'cancelled') {
      await prisma.registration.update({
        where: { id },
        data: { status: 'pending_cancellation' },
      });
    }

    const formUrl = `https://crm.orma-ai.com/public/cancel/${token}`;

    // Optional overrides from request body
    const {
      overrideEmail,
      overridePhone,
      sendEmail: doSendEmail = true,
      sendWhatsApp: doSendWhatsApp = true,
    } = req.body as { overrideEmail?: string; overridePhone?: string; sendEmail?: boolean; sendWhatsApp?: boolean };

    const targetEmail = overrideEmail || customer.email;
    const targetPhone = overridePhone || customer.phone;

    // Send email
    if (doSendEmail && targetEmail) {
      const emailHtml = `
<!DOCTYPE html>
<html dir="rtl" lang="he">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
<body style="margin: 0; padding: 0; font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background-color: #f5f5f5;">
  <table role="presentation" style="width: 100%; border-collapse: collapse;">
    <tr>
      <td style="padding: 40px 0;">
        <table role="presentation" style="max-width: 600px; margin: 0 auto; background-color: #ffffff; border-radius: 16px; overflow: hidden; box-shadow: 0 4px 6px rgba(0, 0, 0, 0.1);">
          <tr>
            <td style="background: linear-gradient(135deg, #2563eb 0%, #1d4ed8 100%); padding: 40px; text-align: center;">
              <h1 style="color: #ffffff; margin: 0; font-size: 28px;">🎯 Hai.Tech</h1>
            </td>
          </tr>
          <tr>
            <td style="padding: 40px;">
              <h2 style="color: #1f2937;">שלום ${customer.name},</h2>
              <p style="color: #4b5563; font-size: 16px; line-height: 1.6;">
                קיבלנו את פנייתך בנוגע לביטול הקורס <strong>${courseName}</strong> עבור ${registration.student.name}.
              </p>
              <p style="color: #4b5563; font-size: 16px; line-height: 1.6;">
                על מנת להשלים את תהליך הביטול, נא למלא את הטופס הבא:
              </p>
              <div style="text-align: center; margin: 30px 0;">
                <a href="${formUrl}" style="display: inline-block; background: linear-gradient(135deg, #dc2626 0%, #b91c1c 100%); color: #ffffff; text-decoration: none; padding: 14px 28px; border-radius: 8px; font-size: 16px; font-weight: 600;">
                  מילוי טופס ביטול →
                </a>
              </div>
              <p style="color: #9ca3af; font-size: 14px;">אם לא ביקשת ביטול, ניתן להתעלם מהודעה זו.</p>
            </td>
          </tr>
          <tr>
            <td style="background-color: #f9fafb; padding: 30px; text-align: center; border-top: 1px solid #e5e7eb;">
              <p style="color: #9ca3af; font-size: 12px; margin: 0;">📧 info@hai.tech | 🌐 hai.tech</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
      // Non-blocking — respond immediately, send in background
      sendEmail(targetEmail, `טופס ביטול - ${courseName} - Hai.Tech`, emailHtml)
        .catch((err: unknown) => console.error('[CancelForm] Failed to send email:', err));
    }

    // Send WhatsApp — non-blocking
    if (doSendWhatsApp && targetPhone) {
      const whatsappMessage = `שלום ${customer.name},

קיבלנו את פנייתך בנוגע לביטול הקורס ${courseName} עבור ${registration.student.name}.

למילוי טופס הביטול:
${formUrl}

צוות Hai.Tech 💙`;
      sendWhatsAppMessage(targetPhone, whatsappMessage)
        .catch((err: unknown) => console.error('[CancelForm] Failed to send WhatsApp:', err));
    }

    res.json({ success: true, token, link: formUrl, message: 'טופס ביטול נשלח ללקוח' });
  } catch (error) {
    next(error);
  }
});

// Update payment status
registrationsRouter.post('/:id/payment', managerOrAdmin, async (req, res, next) => {
  try {
    const id = uuidSchema.parse(req.params.id);
    const data = z.object({
      paymentStatus: z.enum(PAYMENT_STATUSES),
      paymentMethod: z.enum(['credit', 'transfer', 'cash', 'institutional', 'standing_order']).optional(),
      amount: z.number().positive().optional(),
      invoiceLink: z.string().optional(),
    }).parse(req.body);

    const oldRegistration = await prisma.registration.findUnique({ where: { id } });

    const registration = await prisma.registration.update({
      where: { id },
      data,
      include: {
        student: { select: { name: true } },
        cycle: { select: { name: true } },
      },
    });

    // Audit log
    if (oldRegistration) {
      await logUpdateAudit({ entity: 'Registration', entityId: id, oldRecord: oldRegistration, newRecord: registration, req });
    }

    if (becamePaid(oldRegistration?.paymentStatus, data.paymentStatus)) {
      await autoConvertLeadsForRegistration(registration.id);
    }

    res.json(registration);
  } catch (error) {
    next(error);
  }
});

// Refund suggestion per the published cancellation policy (admin/manager — money operation)
registrationsRouter.get('/:id/refund-suggestion', managerOrAdmin, async (req, res, next) => {
  try {
    const id = uuidSchema.parse(req.params.id);
    res.json(await getRegistrationRefundSuggestion(id));
  } catch (error) {
    next(error);
  }
});

// Issue a refund: Morning credit note (330) / negative receipt (400) + registration update.
// `dryRun: true` resolves the original document and returns what would be created, without
// creating anything. The card refund itself is done in the clearing system, not here.
registrationsRouter.post('/:id/refund', managerOrAdmin, async (req, res, next) => {
  try {
    const id = uuidSchema.parse(req.params.id);
    const body = z.object({
      amount: z.number().positive(),
      reason: z.string().trim().min(1, 'יש להזין סיבת ביטול'),
      feeDescription: z.string().trim().optional().nullable(),
      originalDocumentNumber: z.number().int().positive().optional().nullable(),
      dryRun: z.boolean().optional(),
    }).parse(req.body);

    const user = (req as any).user;
    const result = await issueRegistrationRefund({
      registrationId: id,
      amount: body.amount,
      reason: body.reason,
      feeDescription: body.feeDescription,
      originalDocumentNumber: body.originalDocumentNumber,
      dryRun: body.dryRun,
      userId: user?.userId,
      userName: user?.name || user?.email,
      req,
    });
    res.status(result.dryRun ? 200 : result.dbUpdated ? 201 : 207).json(result);
  } catch (error) {
    next(error);
  }
});
