import { Router } from 'express';
import { syncMonthlyFixedForCycle, syncMonthlyFixedForMeetings } from '../services/monthly-fixed-billing.js';
import { prisma } from '../utils/prisma.js';
import { authenticate, operationsManagerOrAdmin } from '../middleware/auth.js';
import { AppError } from '../middleware/errorHandler.js';
import { updateMeetingSchema, postponeMeetingSchema, paginationSchema, uuidSchema } from '../types/schemas.js';
import { addReplacementMeetingWithRetry } from '../services/replacement-meeting.js';
import { logAudit, logUpdateAudit } from '../utils/audit.js';
import { zoomService, getIsraelOffset } from '../services/zoom.js';
import { googleMeetService } from '../services/google-meet.js';
import { handleCycleCompletion } from '../services/cycle-completion.js';
import { shouldAutoCompleteCycle, syncCycleProgress, syncCycleEndDate } from '../utils/cycle-sync.js';
import { fixedMeetingRevenue, meetingRevenueFromRegistrations, revenueRegistrationCount, roundMoney } from '../utils/revenue.js';
import { assertBilledChangeConfirmed, logBilledMeetingChange, orderUsageWarningForCycle } from '../services/order-usage.js';
import { assertCyclePeriodNotLocked, assertMeetingNotInIssuedPeriod } from '../services/billing-lock.js';
import {
  calculateInstructorPayment,
  recalculateDailyInstructorPaymentsForMeeting,
} from '../services/instructor-payment.js';
import { checkAndSendNegativeProfitAlert } from '../services/negative-profit-alert.js';
import { checkAndSendMeetingReportQualityAlert } from '../services/meeting-report-quality-alert.js';
import { assertNotTentative, assertTentativeMeetingStatusChange } from '../services/tentative-cycles.js';
import {
  assertRegistrationBelongsToCycle,
  ensureTrialMeetingHasRegistration,
  upsertTrialAttendance,
  bulkRecalculateMeetings,
  bulkUpdateMeetingStatus,
  bulkUpdateMeetings,
  bulkDeleteMeetings,
} from '../services/meeting-bulk.service.js';

export const meetingsRouter = Router();

meetingsRouter.use(authenticate);

const registrationStudentInclude = {
  student: {
    include: {
      customer: { select: { id: true, name: true, phone: true } },
    },
  },
};

async function getInstructorScopeForMeetingList(userId: string, role: string) {
  if (role !== 'instructor' && role !== 'operations_control') return null;

  const instructor = await prisma.instructor.findUnique({
    where: { userId },
    select: { id: true },
  });

  if (!instructor) {
    throw new AppError(403, 'לא נמצא מדריך מקושר למשתמש הזה');
  }

  return instructor.id;
}

// List meetings
meetingsRouter.get('/', async (req, res, next) => {
  try {
    const { page, limit } = paginationSchema.parse(req.query);
    const date = req.query.date as string | undefined;
    const from = req.query.from as string | undefined;
    const to = req.query.to as string | undefined;
    const status = req.query.status as string | undefined;
    let instructorId = req.query.instructorId as string | undefined;
    const cycleId = req.query.cycleId as string | undefined;
    const branchId = req.query.branchId as string | undefined;
    const sortParam = (req.query.sort as string | undefined)?.toLowerCase();
    const sortDir: 'asc' | 'desc' = sortParam === 'desc' ? 'desc' : 'asc';

    const scopedInstructorId = await getInstructorScopeForMeetingList(req.user!.userId, req.user!.role);
    if (scopedInstructorId) {
      instructorId = scopedInstructorId;
    }

    const where = {
      deletedAt: null,
      ...(date && { scheduledDate: new Date(date) }),
      ...(from && to && {
        scheduledDate: {
          gte: new Date(from + 'T00:00:00.000Z'),
          lte: new Date(to + 'T23:59:59.999Z'),
        },
      }),
      ...(from && !to && {
        scheduledDate: { gte: new Date(from + 'T00:00:00.000Z') }
      }),
      ...(status && { status: status as any }),
      // Instructor-facing list never shows tentative (unconfirmed) meetings.
      ...(scopedInstructorId && {
        status: status === 'tentative' ? ({ in: [] } as any) : (status ? (status as any) : { not: 'tentative' as any }),
      }),
      ...(instructorId && { instructorId }),
      ...(cycleId && { cycleId }),
      // Always hide meetings from cancelled cycles
      cycle: {
        status: { not: 'cancelled' as any },
        ...(branchId && { branchId }),
      },
    };

    const [meetings, total] = await Promise.all([
      prisma.meeting.findMany({
        where,
        include: {
          cycle: {
            include: {
              course: { select: { id: true, name: true } },
              branch: { select: { id: true, name: true } },
              _count: { select: { registrations: true } },
            },
          },
          instructor: { select: { id: true, name: true, phone: true } },
          registration: { include: registrationStudentInclude },
          attendance: {
            include: {
              registration: { include: registrationStudentInclude },
            },
          },
          expenses: {
            where: { status: 'approved' },
            select: { id: true, type: true, amount: true, description: true, status: true },
          },
          _count: { select: { attendance: true } },
          changeRequests: {
            where: { status: 'pending' },
            select: { id: true, type: true, reason: true, status: true, createdAt: true },
          },
        },
        orderBy: [
          { scheduledDate: sortDir },
          { startTime: sortDir },
        ],
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.meeting.count({ where }),
    ]);

    // Get unique cycle IDs from the meetings
    const cycleIds = [...new Set(meetings.map(m => m.cycleId))];
    
    // Fetch cycle expenses for all relevant cycles
    const cycleExpenses = await prisma.cycleExpense.groupBy({
      by: ['cycleId'],
      where: { cycleId: { in: cycleIds } },
      _sum: { amount: true },
    });
    
    // Create a map of cycle expenses
    const cycleExpenseMap = new Map<string, number>();
    for (const ce of cycleExpenses) {
      cycleExpenseMap.set(ce.cycleId, Number(ce._sum.amount || 0));
    }
    
    // Calculate adjusted profit for each meeting
    const meetingsWithAdjustedProfit = meetings.map(meeting => {
      const totalCycleExpenses = cycleExpenseMap.get(meeting.cycleId) || 0;
      const totalMeetings = meeting.cycle?.totalMeetings || 1;
      const cycleExpensePerMeeting = totalCycleExpenses / totalMeetings;
      const baseProfit = Number(meeting.profit || 0);
      const adjustedProfit = baseProfit - cycleExpensePerMeeting;
      
      return {
        ...meeting,
        adjustedProfit: Math.round(adjustedProfit * 100) / 100,
        cycleExpenseShare: Math.round(cycleExpensePerMeeting * 100) / 100,
      };
    });

    const totalPages = Math.ceil(total / limit);
    res.json({
      data: meetingsWithAdjustedProfit,
      pagination: {
        page,
        limit,
        total,
        totalPages,
        hasNext: page < totalPages,
        hasPrev: page > 1,
      },
    });
  } catch (error) {
    next(error);
  }
});

// Get meeting by ID
meetingsRouter.get('/:id', async (req, res, next) => {
  try {
    const id = uuidSchema.parse(req.params.id);

    const meeting = await prisma.meeting.findUnique({
      where: { id },
      include: {
        cycle: {
          include: {
            course: true,
            branch: true,
            registrations: {
              where: { status: { in: ['registered', 'active', 'completed'] } },
              include: {
                student: {
                  include: {
                    customer: { select: { id: true, name: true, phone: true } },
                  },
                },
              },
            },
          },
        },
        instructor: true,
        attendance: {
          include: {
            registration: {
              include: registrationStudentInclude,
            },
            recordedBy: { select: { id: true, name: true } },
          },
        },
        registration: { include: registrationStudentInclude },
        statusUpdatedBy: { select: { id: true, name: true } },
        rescheduledTo: { select: { id: true, scheduledDate: true } },
        rescheduledFrom: { select: { id: true, scheduledDate: true } },
      },
    });

    if (!meeting || (req.user!.role === 'instructor' && meeting.status === 'tentative')) {
      throw new AppError(404, 'Meeting not found');
    }

    res.json(meeting);
  } catch (error) {
    next(error);
  }
});

// Create exceptional/ad-hoc meeting for a cycle
meetingsRouter.post('/', operationsManagerOrAdmin, async (req, res, next) => {
  try {
    const {
      cycleId,
      instructorId,
      registrationId,
      scheduledDate,
      startTime,
      endTime,
      withZoom,
      activityType,
      topic,
      notes,
      recallBotEnabled,
    } = req.body;
    const videoProvider = req.body.videoProvider === 'google_meet' ? 'google_meet' : 'zoom';

    if (!cycleId || !instructorId || !scheduledDate || !startTime || !endTime) {
      throw new AppError(400, 'Missing required fields: cycleId, instructorId, scheduledDate, startTime, endTime');
    }

    // Get cycle details for revenue calculation
    const cycle = await prisma.cycle.findUnique({
      where: { id: cycleId },
      include: { 
        course: true,
        registrations: {
          where: { status: { in: ['registered', 'active', 'completed'] } },
        },
      },
    });

    if (!cycle) {
      throw new AppError(404, 'Cycle not found');
    }

    // A meeting added to a tentative cycle is tentative too and never gets a video link.
    const cycleIsTentative = cycle.status === 'tentative';

    if (cycle.type === 'trial_private') {
      if (!registrationId) {
        throw new AppError(400, 'חובה לבחור תלמיד/הרשמה לשיעור ניסיון');
      }
      await assertRegistrationBelongsToCycle(registrationId, cycleId);
    } else if (registrationId) {
      await assertRegistrationBelongsToCycle(registrationId, cycleId);
    }

    // Block adding meetings into a month that already has an issued billing invoice.
    await assertCyclePeriodNotLocked(cycleId, new Date(scheduledDate));

    // Get instructor for cost calculation
    const instructor = await prisma.instructor.findUnique({
      where: { id: instructorId },
    });

    if (!instructor) {
      throw new AppError(404, 'Instructor not found');
    }

    // Calculate duration in minutes
    const [startHour, startMin] = startTime.split(':').map(Number);
    const [endHour, endMin] = endTime.split(':').map(Number);
    const durationMinutes = (endHour * 60 + endMin) - (startHour * 60 + startMin);

    // Calculate revenue based on cycle type
    let revenue = 0;
    if (cycle.type === 'institutional_fixed') {
      revenue = fixedMeetingRevenue(cycle, null);
    } else if (cycle.type === 'institutional_per_child' && cycle.pricePerStudent) {
      const studentCount = revenueRegistrationCount(cycle.registrations);
      revenue = Number(cycle.pricePerStudent) * studentCount;
    } else if (['private', 'trial_private', 'group'].includes(String(cycle.type))) {
      if (cycle.meetingRevenue && Number(cycle.meetingRevenue) > 0) {
        revenue = Number(cycle.meetingRevenue);
      } else {
        revenue = meetingRevenueFromRegistrations(cycle.registrations, cycle.totalMeetings, cycle.type);
      }
    }

    const instructorPayment = calculateInstructorPayment(cycle, instructor, {
      instructorId,
      startTime: new Date(`1970-01-01T${startTime}:00Z`),
      endTime: new Date(`1970-01-01T${endTime}:00Z`),
      activityType: activityType || cycle.activityType || 'frontal',
    });
    
    const profit = revenue - instructorPayment;

    // Create the meeting
    const meeting = await prisma.meeting.create({
      data: {
        cycleId,
        instructorId,
        registrationId: registrationId || null,
        scheduledDate: new Date(scheduledDate),
        startTime: new Date(`1970-01-01T${startTime}:00Z`),
        endTime: new Date(`1970-01-01T${endTime}:00Z`),
        status: cycleIsTentative ? 'tentative' : 'scheduled',
        activityType: activityType || cycle.activityType || 'frontal',
        topic,
        notes,
        recallBotEnabled: recallBotEnabled ?? cycle.recallBotEnabled ?? false,
        revenue,
        instructorPayment,
        profit,
      },
      include: {
        cycle: { include: { course: true, branch: true } },
        instructor: true,
        registration: { include: registrationStudentInclude },
      },
    });

    // Create video meeting if requested (never for a tentative cycle)
    if (withZoom && !cycleIsTentative) {
      try {
        const dateStr = new Date(scheduledDate).toISOString().split('T')[0];
        if (videoProvider === 'google_meet') {
          const lessonDate = new Date(`${dateStr}T${startTime}:00${getIsraelOffset(new Date(scheduledDate))}`);
          const googleMeeting = await googleMeetService.createMeeting({
            topic: cycle.name,
            lessonStart: lessonDate,
            durationMinutes,
            instructorEmail: instructor.email,
            record: true,
            transcript: true,
          });
          if (googleMeeting) {
            await prisma.meeting.update({
              where: { id: meeting.id },
              data: {
                videoProvider: 'google_meet',
                zoomMeetingId: googleMeeting.id,
                zoomJoinUrl: googleMeeting.joinUrl,
                zoomStartUrl: googleMeeting.startUrl,
                zoomPassword: null,
                zoomHostKey: null,
                zoomHostEmail: googleMeeting.hostEmail,
                googleMeetSpaceName: googleMeeting.spaceName ?? null,
                googleCalendarEventId: googleMeeting.calendarEventId ?? null,
              },
            });

            Object.assign(meeting, {
              videoProvider: 'google_meet',
              zoomMeetingId: googleMeeting.id,
              zoomJoinUrl: googleMeeting.joinUrl,
              zoomStartUrl: googleMeeting.startUrl,
              zoomPassword: null,
              zoomHostKey: null,
              zoomHostEmail: googleMeeting.hostEmail,
              googleMeetSpaceName: googleMeeting.spaceName ?? null,
              googleCalendarEventId: googleMeeting.calendarEventId ?? null,
            });
          } else {
            console.warn('No available Google Meet host found for meeting');
          }
        }

        if (videoProvider === 'zoom') {
          // startTime is in Israel local time (HH:MM), build Zoom datetime 10 minutes early.
          let [sHour, sMin] = startTime.split(':').map(Number);
          sMin -= 10;
          if (sMin < 0) {
            sMin += 60;
            sHour -= 1;
            if (sHour < 0) sHour = 23;
          }
          const timeStr = `${sHour.toString().padStart(2, '0')}:${sMin.toString().padStart(2, '0')}:00`;
          const meetingDate = new Date(`${dateStr}T${timeStr}${getIsraelOffset(new Date(scheduledDate))}`);

          // Add 10 minutes to duration to cover the early start
          const zoomDuration = durationMinutes + 10;

          // Find an available Zoom user
          const availableUser = await zoomService.findAvailableUser(meetingDate, zoomDuration);
          if (availableUser) {
            const zoomMeeting = await zoomService.createMeeting(availableUser.id, {
              topic: cycle.name,
              startTime: meetingDate,
              duration: zoomDuration,
            });

            // Update meeting with Zoom details
            await prisma.meeting.update({
              where: { id: meeting.id },
              data: {
                videoProvider: 'zoom',
                zoomMeetingId: zoomMeeting.id?.toString(),
                zoomJoinUrl: zoomMeeting.join_url,
                zoomStartUrl: zoomMeeting.start_url,
                zoomPassword: zoomMeeting.password,
                zoomHostKey: zoomMeeting.host_key,
                zoomHostEmail: availableUser.email,
              },
            });

            // Merge Zoom details into response
            Object.assign(meeting, {
              videoProvider: 'zoom',
              zoomMeetingId: zoomMeeting.id?.toString(),
              zoomJoinUrl: zoomMeeting.join_url,
              zoomStartUrl: zoomMeeting.start_url,
              zoomPassword: zoomMeeting.password,
              zoomHostKey: zoomMeeting.host_key,
              zoomHostEmail: availableUser.email,
            });
          } else {
            console.warn('No available Zoom user found for meeting');
          }
        }
      } catch (zoomError) {
        console.error('Failed to create Zoom meeting:', zoomError);
        // Continue without Zoom - don't fail the entire request
      }
    }

    // Update cycle remaining count (totalMeetings is static — set at cycle creation)
    await prisma.cycle.update({
      where: { id: cycleId },
      data: {
        remainingMeetings: { increment: 1 },
      },
    });

    // Adding a meeting may push the cycle past its current end date — resync it.
    await syncCycleEndDate(cycleId);

    // Log audit
    await logAudit({
      action: 'CREATE',
      entity: 'meeting',
      entityId: meeting.id,
      userId: (req.user as any)?.id,
      newValue: meeting as any,
      req,
    });

    // Monthly-fixed orders: a new meeting changes the month's split.
    await syncMonthlyFixedForCycle(cycleId, [meeting.scheduledDate]);

    // Over-order warning for the cycle's institutional order (never blocks).
    res.status(201).json({ ...meeting, orderUsageWarning: await orderUsageWarningForCycle(cycleId) });
  } catch (error) {
    next(error);
  }
});

// Update meeting (status, notes, etc.)
meetingsRouter.put('/:id', async (req, res, next) => {
  try {
    const id = uuidSchema.parse(req.params.id);
    const data = updateMeetingSchema.parse(req.body);

    // Check if user can update this meeting
    const existingMeeting = await prisma.meeting.findUnique({
      where: { id },
      include: { cycle: true },
    });

    if (!existingMeeting) {
      throw new AppError(404, 'Meeting not found');
    }

    // Tentative meetings: only date/time edits or cancellation until the cycle is confirmed.
    assertTentativeMeetingStatusChange(existingMeeting.status, existingMeeting.cycle?.status, data.status);
    if (req.user!.role === 'instructor' && existingMeeting.status === 'tentative') {
      throw new AppError(403, 'מפגש טנטטיבי אינו זמין למדריכים');
    }

    // Instructors: restricted to status (completed only) and topic, only on meeting day
    if (req.user!.role === 'instructor') {
      const today = new Date().toISOString().split('T')[0];
      const meetingDate = existingMeeting.scheduledDate.toISOString().split('T')[0];
      
      if (today !== meetingDate) {
        throw new AppError(403, 'Instructors can only update meetings on the scheduled day');
      }

      // Block instructors from setting cancelled status directly
      if (data.status === 'cancelled') {
        throw new AppError(403, 'מדריכים לא יכולים לבטל פגישה ישירות. יש להגיש בקשת ביטול');
      }

      // Instructors can only update status and topic - strip everything else
      const allowedFields = ['status', 'topic'];
      const strippedData: any = {};
      for (const key of allowedFields) {
        if ((data as any)[key] !== undefined) {
          strippedData[key] = (data as any)[key];
        }
      }
      // Only allow completed status
      if (strippedData.status && strippedData.status !== 'completed') {
        throw new AppError(403, 'מדריכים יכולים רק לסמן פגישה כהושלמה');
      }
      Object.keys(data).forEach(k => { if (!allowedFields.includes(k)) delete (data as any)[k]; });
    }

    const updateData: any = { ...data };
    delete updateData.confirmBilledChange;

    // Billing units / order line edits — billed meetings need explicit confirmation (logged).
    const billingEdit = data.billingUnits !== undefined || data.orderLineId !== undefined;
    let billedBeforeEdit = false;
    if (billingEdit && existingMeeting.cycle?.type === 'institutional_fixed') {
      billedBeforeEdit = await assertBilledChangeConfirmed(id, data.confirmBilledChange);
    }
    if (data.orderLineId !== undefined) {
      if (data.orderLineId) {
        const line = await prisma.institutionalOrderLine.findFirst({ where: { id: data.orderLineId, deletedAt: null } });
        if (!line || line.institutionalOrderId !== existingMeeting.cycle?.institutionalOrderId) {
          throw new AppError(400, 'שורת ההזמנה לא שייכת להזמנה של המחזור');
        }
        updateData.billingUnitPrice = Number(line.unitPrice);
      } else {
        updateData.billingUnitPrice = null;
      }
      updateData.orderLineId = data.orderLineId || null;
    }

    if (Object.prototype.hasOwnProperty.call(data, 'registrationId')) {
      updateData.registrationId = data.registrationId || null;
      if (data.registrationId) {
        await assertRegistrationBelongsToCycle(data.registrationId, existingMeeting.cycleId);
      }
    }
    
    // Handle date and time updates
    if (data.scheduledDate) {
      updateData.scheduledDate = new Date(data.scheduledDate);
    }
    if (data.startTime) {
      updateData.startTime = new Date(`1970-01-01T${data.startTime}:00Z`);
    }
    if (data.endTime) {
      updateData.endTime = new Date(`1970-01-01T${data.endTime}:00Z`);
    }

    // Flags for post-update cycle sync
    let statusChangedToCompleted = false;
    let statusChangedFromCompleted = false;
    
    // Track status change
    if (data.status && data.status !== existingMeeting.status) {
      updateData.statusUpdatedAt = new Date();
      updateData.statusUpdatedById = req.user!.userId;
      
      // Update cycle counters and calculate financials when completed
      if (data.status === 'completed') {
        const trialRegistrationId = await ensureTrialMeetingHasRegistration({
          ...existingMeeting,
          registrationId: updateData.registrationId ?? existingMeeting.registrationId,
        });

        // Get full cycle data with registrations and instructor
        const cycleData = await prisma.cycle.findUnique({
          where: { id: existingMeeting.cycleId },
          include: {
            registrations: {
              where: { status: { in: ['registered', 'active', 'completed'] } },
            },
            instructor: true,
          },
        });

        if (cycleData) {
          // Calculate revenue based on cycle type. no_revenue meetings
          // (internal/operational) recognize no revenue but still accrue instructor pay.
          let revenue = 0;
          const registrationCount = revenueRegistrationCount(cycleData.registrations);

          if (existingMeeting.nature !== 'no_revenue') {
            if (['private', 'trial_private', 'group'].includes(String(cycleData.type))) {
              if (cycleData.meetingRevenue && Number(cycleData.meetingRevenue) > 0) {
                revenue = Number(cycleData.meetingRevenue);
              } else {
                revenue = meetingRevenueFromRegistrations(cycleData.registrations, cycleData.totalMeetings, cycleData.type);
              }
            } else if (cycleData.type === 'institutional_per_child') {
              // Price per student × live revenue-bearing registrations.
              const pricePerStudent = Number(cycleData.pricePerStudent || 0);
              const studentCount = registrationCount;
              revenue = roundMoney(pricePerStudent * studentCount);
            } else if (cycleData.type === 'institutional_fixed') {
              // Fixed meeting revenue — or billing units × unit price
              revenue = fixedMeetingRevenue(cycleData, {
                billingUnits: updateData.billingUnits !== undefined ? updateData.billingUnits : existingMeeting.billingUnits,
                billingUnitPrice: updateData.billingUnitPrice !== undefined ? updateData.billingUnitPrice : existingMeeting.billingUnitPrice,
              });
            }
          }

          const meetingInstructorId = data.instructorId || existingMeeting.instructorId;
          const instructor = await prisma.instructor.findUnique({ where: { id: meetingInstructorId } });
          const instructorPayment = calculateInstructorPayment(cycleData, instructor, {
            instructorId: meetingInstructorId,
            startTime: updateData.startTime || existingMeeting.startTime,
            endTime: updateData.endTime || existingMeeting.endTime,
            activityType: data.activityType || existingMeeting.activityType,
          });

          // Get approved meeting expenses
          const approvedExpenses = await prisma.meetingExpense.aggregate({
            where: {
              meetingId: id,
              status: 'approved',
            },
            _sum: {
              amount: true,
            },
          });
          const expensesTotal = Number(approvedExpenses._sum.amount || 0);

          // Calculate profit (including approved expenses)
          const profit = revenue - instructorPayment - expensesTotal;

          updateData.revenue = revenue;
          updateData.instructorPayment = instructorPayment;
          updateData.profit = profit;

          // Mark for post-update sync (cycle counters updated after meeting is saved)
          statusChangedToCompleted = true;

          if (trialRegistrationId) {
            await upsertTrialAttendance(id, trialRegistrationId, req.user!.userId);
            updateData.registrationId = trialRegistrationId;
          }

        }
      }
      
      // Handle status change FROM completed to something else
      if (existingMeeting.status === 'completed' && data.status !== 'completed') {
        // Mark for post-update sync (cycle counters updated after meeting is saved)
        statusChangedFromCompleted = true;

        // Reset financial fields
        updateData.revenue = 0;
        updateData.instructorPayment = 0;
        updateData.profit = 0;
      }

      // Zero amounts on any transition to postponed/cancelled — these meetings
      // didn't take place, so they shouldn't carry revenue/payment/profit.
      // Covers cycles (e.g. institutional_fixed) where revenue is set at creation
      // and would otherwise persist through a scheduled→postponed/cancelled jump.
      if (data.status === 'postponed' || data.status === 'cancelled') {
        updateData.revenue = 0;
        updateData.instructorPayment = 0;
        updateData.profit = 0;
      }
    }

    // Billing units edited by hand (unit-billed institutional cycles): revenue follows
    // units × unit price — also after the meeting was held/billed (retro corrections allowed).
    // Duration/instructor pay are untouched; units never change on their own.
    if (billingEdit && updateData.revenue === undefined && existingMeeting.cycle?.type === 'institutional_fixed') {
      const effectiveStatus = data.status ?? existingMeeting.status;
      const effectiveNature = data.nature ?? existingMeeting.nature;
      if (!['cancelled', 'postponed'].includes(String(effectiveStatus))) {
        const newRevenue = effectiveNature === 'no_revenue' ? 0 : fixedMeetingRevenue(existingMeeting.cycle, {
          billingUnits: data.billingUnits !== undefined ? data.billingUnits : existingMeeting.billingUnits,
          billingUnitPrice: updateData.billingUnitPrice !== undefined ? updateData.billingUnitPrice : existingMeeting.billingUnitPrice,
        });
        updateData.revenue = newRevenue;
        updateData.profit = Number(existingMeeting.profit ?? 0) + (newRevenue - Number(existingMeeting.revenue ?? 0));
      }
    }

    const meeting = await prisma.meeting.update({
      where: { id },
      data: updateData,
      include: {
        cycle: {
          include: {
            course: { select: { name: true } },
            branch: { select: { name: true } },
          },
        },
        instructor: { select: { id: true, name: true } },
        registration: { include: registrationStudentInclude },
        attendance: {
          include: {
            registration: { include: registrationStudentInclude },
          },
        },
      },
    });
    await recalculateDailyInstructorPaymentsForMeeting(existingMeeting);
    await recalculateDailyInstructorPaymentsForMeeting(meeting);
    await checkAndSendNegativeProfitAlert(meeting.id, 'meeting-update');

    // Sync cycle progress AFTER meeting is updated (accurate DB count)
    if (statusChangedToCompleted || statusChangedFromCompleted) {
      const { remainingMeetings } = await syncCycleProgress(existingMeeting.cycleId);
      console.log(`[CycleSync] cycleId=${existingMeeting.cycleId} remaining=${remainingMeetings}`);

      // Trigger cycle completion if all meetings done
      if (statusChangedToCompleted && remainingMeetings <= 0 && await shouldAutoCompleteCycle(existingMeeting.cycleId)) {
        handleCycleCompletion(existingMeeting.cycleId).catch(err =>
          console.error('Cycle completion error:', err)
        );
      }
    }

    if (req.user!.role === 'instructor' && statusChangedToCompleted) {
      await checkAndSendMeetingReportQualityAlert(id, 'instructor-meeting-update');
    }

    // Substitute / instructor swap: the Meet space keeps its original co-hosts — add the new instructor.
    if (data.instructorId && data.instructorId !== existingMeeting.instructorId) {
      await googleMeetService.ensureInstructorCoHostForMeetings([id]).catch((err) =>
        console.warn('[meetings] Meet co-host sync failed:', err)
      );
    }

    // Audit log for meeting updates - capture all changed fields
    const auditOldRecord = {
      status: existingMeeting.status,
      scheduledDate: existingMeeting.scheduledDate,
      startTime: existingMeeting.startTime,
      endTime: existingMeeting.endTime,
      instructorId: existingMeeting.instructorId,
      activityType: existingMeeting.activityType,
      nature: existingMeeting.nature,
      topic: existingMeeting.topic,
      notes: existingMeeting.notes,
    };
    const auditNewRecord = {
      status: meeting.status,
      scheduledDate: meeting.scheduledDate,
      startTime: meeting.startTime,
      endTime: meeting.endTime,
      instructorId: meeting.instructorId,
      activityType: meeting.activityType,
      nature: meeting.nature,
      topic: meeting.topic,
      notes: meeting.notes,
    };
    // Trigger replacement meeting when admin sets status to 'postponed'
    if (data.status === 'postponed' && existingMeeting.status !== 'postponed') {
      const replacementId = await addReplacementMeetingWithRetry(id, req.user!.userId, existingMeeting.cycle?.name ?? 'לא ידוע');
      if (!replacementId) {
        console.error('[ReplacementMeeting] All retries failed for meeting', id, '— admin was notified via WhatsApp');
      } else {
        console.log('[ReplacementMeeting] Created replacement', replacementId, 'for postponed meeting', id);
      }
    }

    // Monthly-fixed orders: status/date/nature changes alter the month split (old + new month).
    await syncMonthlyFixedForCycle(existingMeeting.cycleId, [existingMeeting.scheduledDate, meeting.scheduledDate]);

    await logUpdateAudit({
      entity: 'Meeting',
      entityId: meeting.id,
      oldRecord: auditOldRecord,
      newRecord: auditNewRecord,
      req,
    });

    if (billedBeforeEdit) {
      await logBilledMeetingChange(
        id,
        { billingUnits: existingMeeting.billingUnits, orderLineId: existingMeeting.orderLineId, revenue: existingMeeting.revenue },
        { billingUnits: meeting.billingUnits, orderLineId: meeting.orderLineId, revenue: meeting.revenue },
        req,
      );
    }

    res.json(meeting);
  } catch (error) {
    next(error);
  }
});

// Postpone meeting
meetingsRouter.post('/:id/postpone', operationsManagerOrAdmin, async (req, res, next) => {
  try {
    const id = uuidSchema.parse(req.params.id);
    const data = postponeMeetingSchema.parse(req.body);

    const existingMeeting = await prisma.meeting.findUnique({
      where: { id },
      include: { cycle: true },
    });

    if (!existingMeeting) {
      throw new AppError(404, 'Meeting not found');
    }

    if (existingMeeting.status !== 'scheduled') {
      throw new AppError(400, 'Can only postpone scheduled meetings');
    }

    // Create new meeting
    const newMeeting = await prisma.meeting.create({
      data: {
        cycleId: existingMeeting.cycleId,
        instructorId: existingMeeting.instructorId,
        scheduledDate: new Date(data.newDate),
        startTime: data.newStartTime 
          ? new Date(`1970-01-01T${data.newStartTime}:00Z`)
          : existingMeeting.startTime,
        endTime: data.newEndTime
          ? new Date(`1970-01-01T${data.newEndTime}:00Z`)
          : existingMeeting.endTime,
        status: 'scheduled',
      },
    });

    // Update original meeting (zero amounts — postponed meetings don't generate revenue)
    const postponedMeeting = await prisma.meeting.update({
      where: { id },
      data: {
        status: 'postponed',
        statusUpdatedAt: new Date(),
        statusUpdatedById: req.user!.userId,
        rescheduledToId: newMeeting.id,
        revenue: 0,
        instructorPayment: 0,
        profit: 0,
      },
    });
    await checkAndSendNegativeProfitAlert(postponedMeeting.id, 'meeting-postpone');
    await syncMonthlyFixedForCycle(existingMeeting.cycleId, [existingMeeting.scheduledDate, newMeeting.scheduledDate]);

    // The replacement meeting may fall after the cycle's current end date — resync it.
    await syncCycleEndDate(existingMeeting.cycleId);

    // Audit log for postponement
    await logAudit({
      userId: req.user?.userId,
      action: 'UPDATE',
      entity: 'Meeting',
      entityId: id,
      oldValue: { status: existingMeeting.status },
      newValue: { status: 'postponed', rescheduledToId: newMeeting.id },
      req,
    });

    res.json({
      originalMeeting: { id, status: 'postponed' },
      newMeeting,
    });
  } catch (error) {
    next(error);
  }
});

// Get meeting attendance
meetingsRouter.get('/:id/attendance', async (req, res, next) => {
  try {
    const id = uuidSchema.parse(req.params.id);

    const attendance = await prisma.attendance.findMany({
      where: { meetingId: id },
      include: {
        registration: {
          include: {
            student: {
              include: {
                customer: { select: { name: true, phone: true } },
              },
            },
          },
        },
        recordedBy: { select: { id: true, name: true } },
      },
    });

    // Also get students who haven't been marked
    const meeting = await prisma.meeting.findUnique({
      where: { id },
      include: {
        cycle: {
          include: {
            registrations: {
              where: { status: { in: ['registered', 'active', 'completed'] } },
              include: {
                student: {
                  include: {
                    customer: { select: { name: true, phone: true } },
                  },
                },
              },
            },
          },
        },
      },
    });

    const markedIds = new Set(attendance.map(a => a.registrationId));
    const unmarked = meeting?.cycle.registrations.filter(r => !markedIds.has(r.id)) || [];

    res.json({
      marked: attendance,
      unmarked,
    });
  } catch (error) {
    next(error);
  }
});

// Delete a single meeting
meetingsRouter.delete('/:id', operationsManagerOrAdmin, async (req, res, next) => {
  try {
    const id = uuidSchema.parse(req.params.id);

    const meeting = await prisma.meeting.findUnique({
      where: { id },
      select: {
        cycleId: true,
        scheduledDate: true,
        status: true,
        zoomMeetingId: true,
        videoProvider: true,
        zoomHostEmail: true,
        googleMeetSpaceName: true,
        googleCalendarEventId: true,
      },
    });

    if (!meeting) {
      throw new AppError(404, 'Meeting not found');
    }

    // Block deleting a meeting that is already part of an issued billing invoice.
    await assertMeetingNotInIssuedPeriod(id);

    // Delete Zoom meeting if exists
    if (meeting.zoomMeetingId && (meeting.videoProvider ?? 'zoom') === 'zoom') {
      try {
        await zoomService.deleteMeeting(meeting.zoomMeetingId);
      } catch (e) {
        console.warn(`[meetings] Failed to delete Zoom meeting ${meeting.zoomMeetingId}:`, e);
      }
    } else if ((meeting.videoProvider ?? 'zoom') === 'google_meet') {
      try {
        await googleMeetService.deleteGoogleMeetMeeting({
          hostEmail: meeting.zoomHostEmail,
          googleMeetSpaceName: meeting.googleMeetSpaceName,
          googleCalendarEventIds: [meeting.googleCalendarEventId],
        });
      } catch (e) {
        console.warn(`[meetings] Failed to delete Google Meet calendar event for meeting ${id}:`, e);
      }
    }

    await prisma.$transaction(async (tx) => {
      // If meeting was completed, decrement cycle counters
      if (meeting.status === 'completed') {
        const cycleData = await tx.cycle.findUnique({
          where: { id: meeting.cycleId },
        });

        if (cycleData && cycleData.completedMeetings > 0) {
          await tx.cycle.update({
            where: { id: meeting.cycleId },
            data: {
              completedMeetings: { decrement: 1 },
              remainingMeetings: { increment: 1 },
            },
          });
        }
      }

      await tx.meetingChangeRequest.deleteMany({
        where: { meetingId: id },
      });
      await tx.meeting.updateMany({
        where: { rescheduledToId: id },
        data: { rescheduledToId: null },
      });
      await tx.meeting.delete({ where: { id } });
    });
    await syncMonthlyFixedForCycle(meeting.cycleId, [meeting.scheduledDate]);

    res.json({ success: true });
  } catch (error) {
    next(error);
  }
});

// Add Zoom meeting to an existing meeting
meetingsRouter.post('/:id/add-zoom', operationsManagerOrAdmin, async (req, res, next) => {
  try {
    const id = uuidSchema.parse(req.params.id);

    const provider = req.body.videoProvider === 'google_meet' || req.body.provider === 'google_meet' ? 'google_meet' : 'zoom';
    const meeting = await prisma.meeting.findUnique({
      where: { id },
      include: { cycle: true, instructor: true },
    });
    if (!meeting) throw new AppError(404, 'Meeting not found');
    assertNotTentative(meeting.status, 'מפגש טנטטיבי');
    assertNotTentative(meeting.cycle?.status, 'מחזור טנטטיבי');

    const duration = meeting.cycle?.durationMinutes || 60;
    const scheduledDate = meeting.scheduledDate;
    const startTime = meeting.startTime;

    // Build Israel-time start datetime
    const dateStr = scheduledDate.toISOString().split('T')[0];
    const sHour = startTime.getUTCHours();
    const sMin = startTime.getUTCMinutes();
    // Determine correct Israel UTC offset (handles DST: +02:00 winter / +03:00 summer)
    const offsetFormatter = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Jerusalem', timeZoneName: 'shortOffset' });
    const tzPart = offsetFormatter.formatToParts(scheduledDate).find(p => p.type === 'timeZoneName');
    const offsetMatch = tzPart?.value?.match(/GMT([+-])(\d+)/);
    const israelOffset = offsetMatch ? `${offsetMatch[1]}${offsetMatch[2].padStart(2,'0')}:00` : '+02:00';
    const israelDateStr = `${dateStr}T${String(sHour).padStart(2,'0')}:${String(sMin).padStart(2,'0')}:00${israelOffset}`;
    const meetingDate = new Date(israelDateStr);

    if (provider === 'google_meet') {
      const googleMeeting = await googleMeetService.createMeeting({
        topic: meeting.cycle?.name || 'שיעור',
        lessonStart: meetingDate,
        durationMinutes: duration,
        instructorEmail: meeting.instructor?.email,
        record: true,
        transcript: true,
      });
      if (!googleMeeting) throw new AppError(503, 'No available Google Meet host found');
      const updated = await prisma.meeting.update({
        where: { id },
        data: {
          videoProvider: 'google_meet',
          zoomMeetingId: googleMeeting.id,
          zoomJoinUrl: googleMeeting.joinUrl,
          zoomStartUrl: googleMeeting.startUrl,
          zoomPassword: null,
          zoomHostKey: null,
          zoomHostEmail: googleMeeting.hostEmail,
          googleMeetSpaceName: googleMeeting.spaceName ?? null,
          googleCalendarEventId: googleMeeting.calendarEventId ?? null,
        },
        include: { cycle: true, instructor: true },
      });
      return res.json({ success: true, zoomJoinUrl: googleMeeting.joinUrl, zoomPassword: null, meeting: updated });
    }

    const availableUser = await zoomService.findAvailableUser(meetingDate, duration + 10);
    if (!availableUser) throw new AppError(503, 'No available Zoom host found');

    const zoomMeeting = await zoomService.createMeeting(availableUser.id, {
      topic: meeting.cycle?.name || 'שיעור',
      startTime: meetingDate,
      duration: duration + 10,
    });

    const updated = await prisma.meeting.update({
      where: { id },
      data: {
        videoProvider: 'zoom',
        zoomMeetingId: zoomMeeting.id?.toString(),
        zoomJoinUrl: zoomMeeting.join_url,
        zoomStartUrl: zoomMeeting.start_url,
        zoomPassword: zoomMeeting.password,
        zoomHostKey: zoomMeeting.host_key,
        zoomHostEmail: availableUser.email,
      },
      include: { cycle: true, instructor: true },
    });

    res.json({ success: true, zoomJoinUrl: zoomMeeting.join_url, zoomPassword: zoomMeeting.password, meeting: updated });
  } catch (err) { next(err); }
});

// Recalculate meeting costs
meetingsRouter.post('/:id/recalculate', operationsManagerOrAdmin, async (req, res, next) => {
  try {
    const id = uuidSchema.parse(req.params.id);
    const force = req.query.force === 'true' || req.body.force === true;

    const meeting = await prisma.meeting.findUnique({
      where: { id },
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

    if (!meeting) {
      throw new AppError(404, 'Meeting not found');
    }

    if (meeting.status !== 'completed') {
      throw new AppError(400, 'Can only recalculate completed meetings');
    }

    // Skip if already has financials calculated (unless force=true)
    if (!force && meeting.revenue !== null && Number(meeting.revenue) > 0) {
      return res.json({
        success: true,
        skipped: true,
        message: 'Meeting already has financials. Use force=true to recalculate.',
        meeting,
      });
    }

    const cycleData = meeting.cycle;

    // Calculate revenue based on cycle type — skipped for no_revenue meetings.
    let revenue = 0;
    const registrationCount = revenueRegistrationCount(cycleData.registrations);

    if (meeting.nature !== 'no_revenue') {
      if (['private', 'trial_private', 'group'].includes(String(cycleData.type))) {
        if (cycleData.meetingRevenue && Number(cycleData.meetingRevenue) > 0) {
          revenue = Number(cycleData.meetingRevenue);
        } else {
          revenue = meetingRevenueFromRegistrations(cycleData.registrations, cycleData.totalMeetings, cycleData.type);
        }
      } else if (cycleData.type === 'institutional_per_child') {
        const pricePerStudent = Number(cycleData.pricePerStudent || 0);
        const studentCount = registrationCount;
        revenue = roundMoney(pricePerStudent * studentCount);
      } else if (cycleData.type === 'institutional_fixed') {
        revenue = fixedMeetingRevenue(cycleData, meeting);
      }
    }

    const instructorPayment = calculateInstructorPayment(cycleData, meeting.instructor, meeting);

    // Get approved meeting expenses
    const approvedExpenses = await prisma.meetingExpense.aggregate({
      where: {
        meetingId: id,
        status: 'approved',
      },
      _sum: {
        amount: true,
      },
    });
    const expensesTotal = Number(approvedExpenses._sum.amount || 0);

    const profit = revenue - instructorPayment - expensesTotal;

    // Update meeting
    const updatedMeeting = await prisma.meeting.update({
      where: { id },
      data: {
        revenue,
        instructorPayment,
        profit,
      },
      include: {
        cycle: {
          include: {
            course: { select: { name: true } },
            branch: { select: { name: true } },
          },
        },
        instructor: { select: { id: true, name: true } },
      },
    });
    await recalculateDailyInstructorPaymentsForMeeting(updatedMeeting);
    await checkAndSendNegativeProfitAlert(updatedMeeting.id, 'meeting-recalculate');
    // Monthly-fixed orders: per-meeting recalculation would overwrite the month split.
    await syncMonthlyFixedForMeetings([id]);

    res.json(updatedMeeting);
  } catch (error) {
    next(error);
  }
});

// Bulk operations — logic lives in services/meeting-bulk.service.ts (shared with v1).
meetingsRouter.post('/bulk-recalculate', operationsManagerOrAdmin, async (req, res, next) => {
  try {
    res.json(await bulkRecalculateMeetings(req.body, req));
  } catch (error) {
    next(error);
  }
});

meetingsRouter.post('/bulk-update-status', operationsManagerOrAdmin, async (req, res, next) => {
  try {
    res.json(await bulkUpdateMeetingStatus(req.body, req));
  } catch (error) {
    next(error);
  }
});

meetingsRouter.post('/bulk-update', operationsManagerOrAdmin, async (req, res, next) => {
  try {
    res.json(await bulkUpdateMeetings(req.body, req));
  } catch (error) {
    next(error);
  }
});

meetingsRouter.post('/bulk-delete', operationsManagerOrAdmin, async (req, res, next) => {
  try {
    res.json(await bulkDeleteMeetings(req.body, req));
  } catch (error) {
    next(error);
  }
});
