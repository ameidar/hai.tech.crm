import { NotFoundError, ValidationError } from '../../../common/errors/index.js';
import { ensureInstructorCoHostForMeetings } from '../../../services/google-meet.js';
import { meetingsRepository, MeetingsRepository } from '../repositories/meetings.repository.js';
import { logAudit } from '../../../utils/audit.js';
import { prisma } from '../../../utils/prisma.js';
import { Request } from 'express';
import {
  MeetingQuery,
  CreateMeetingInput,
  UpdateMeetingInput,
  PostponeMeetingInput,
  BulkRecalculateMeetingsInput,
  BulkUpdateMeetingStatusInput,
  BulkDeleteMeetingsInput,
  CompleteMeetingInput,
  CancelMeetingInput,
} from '../validators/meetings.js';
import { fixedMeetingRevenue, meetingRevenueForMeeting } from '../../../utils/revenue.js';
import { assertBilledChangeConfirmed, logBilledMeetingChange } from '../../../services/order-usage.js';
import { syncCycleEndDate } from '../../../utils/cycle-sync.js';
import { assertTentativeMeetingStatusChange } from '../../../services/tentative-cycles.js';
import {
  calculateInstructorPayment,
  recalculateDailyInstructorPaymentsForMeeting,
} from '../../../services/instructor-payment.js';
import { handleInstitutionalAbsenceAlert } from '../../../services/institutional-absence-alerts.js';
import { snapshotMeetingRefs, syncMonthlyFixedForCycle, syncMonthlyFixedForMeetings } from '../../../services/monthly-fixed-billing.js';

/**
 * Meetings Service - Business logic layer
 */
export class MeetingsService {
  constructor(private repository: MeetingsRepository) {}

  private queueInstitutionalAbsenceAlert(attendanceId: string): void {
    handleInstitutionalAbsenceAlert(attendanceId).catch((error) => {
      console.error(`[InstitutionalAbsenceAlert] failed after v1 meeting attendance save ${attendanceId}:`, error);
    });
  }

  /**
   * List all meetings with pagination and filters
   */
  async list(query: MeetingQuery) {
    const { meetings, total } = await this.repository.findAll(query);
    return { meetings, total, limit: query.limit, offset: query.offset };
  }

  /**
   * Get single meeting by ID
   */
  async getById(id: string) {
    const meeting = await this.repository.findById(id);
    if (!meeting) {
      throw new NotFoundError('Meeting', id);
    }
    return meeting;
  }

  /**
   * Create new meeting
   */
  async create(data: CreateMeetingInput, req?: Request) {
    // Verify cycle exists
    const cycle = await this.repository.getCycleWithInstructor(data.cycleId);
    if (!cycle) {
      throw new NotFoundError('Cycle', data.cycleId);
    }

    // Verify instructor exists
    const instructor = await prisma.instructor.findUnique({
      where: { id: data.instructorId },
    });
    if (!instructor) {
      throw new NotFoundError('Instructor', data.instructorId);
    }

    const meeting = await this.repository.create(data, { tentative: cycle.status === 'tentative' });

    // Update cycle meeting counts
    await prisma.cycle.update({
      where: { id: data.cycleId },
      data: {
        totalMeetings: { increment: 1 },
        remainingMeetings: { increment: 1 },
      },
    });

    // Adding a meeting may push the cycle past its current end date — resync it.
    await syncCycleEndDate(data.cycleId);

    // Monthly-fixed orders: keep the month split in sync (no-op for per_meeting orders).
    await syncMonthlyFixedForCycle(data.cycleId, [meeting.scheduledDate]);

    // Audit log
    if (req) {
      await logAudit({
        userId: req.user?.userId,
        action: 'CREATE',
        entity: 'Meeting',
        entityId: meeting.id,
        newValue: {
          cycleId: data.cycleId,
          scheduledDate: data.scheduledDate,
          instructorId: data.instructorId,
        },
        req,
      });
    }

    return meeting;
  }

  /**
   * Update meeting
   */
  async update(id: string, data: UpdateMeetingInput, req?: Request) {
    // Check if meeting exists
    const existing = await this.repository.findById(id);
    if (!existing) {
      throw new NotFoundError('Meeting', id);
    }
    // Tentative meetings: only date/time edits or cancellation until the cycle is confirmed.
    assertTentativeMeetingStatusChange(existing.status, (existing as any).cycle?.status, data.status);

    // Billing units / order line edits — billed meetings need explicit confirmation (logged).
    const confirmBilledChange = (data as any).confirmBilledChange;
    delete (data as any).confirmBilledChange;
    const billingEdit = data.billingUnits !== undefined || (data as any).orderLineId !== undefined;
    const existingCycle = (existing as any).cycle ?? await this.repository.getCycleWithInstructor(existing.cycleId);
    let billedBeforeEdit = false;
    if (billingEdit && existingCycle?.type === 'institutional_fixed') {
      billedBeforeEdit = await assertBilledChangeConfirmed(id, confirmBilledChange);
    }
    if ((data as any).orderLineId !== undefined) {
      const lineId = (data as any).orderLineId as string | null;
      if (lineId) {
        const line = await prisma.institutionalOrderLine.findFirst({ where: { id: lineId, deletedAt: null } });
        if (!line || line.institutionalOrderId !== existingCycle?.institutionalOrderId) {
          throw new ValidationError('שורת ההזמנה לא שייכת להזמנה של המחזור');
        }
        (data as any).billingUnitPrice = Number(line.unitPrice);
      } else {
        (data as any).billingUnitPrice = null;
      }
      (data as any).orderLineId = lineId || null;
    }
    const effBillingUnits = data.billingUnits !== undefined ? data.billingUnits : (existing as any).billingUnits;
    const effUnitPrice = (data as any).billingUnitPrice !== undefined ? (data as any).billingUnitPrice : (existing as any).billingUnitPrice;

    // Handle status change to completed - calculate financials
    if (data.status === 'completed' && existing.status !== 'completed') {
      const financials = await this.calculateMeetingFinancials({
        ...existing,
        billingUnits: effBillingUnits,
        billingUnitPrice: effUnitPrice,
      });
      data.revenue = financials.revenue;
      data.instructorPayment = financials.instructorPayment;
      data.profit = financials.profit;

      // Update cycle counters
      await prisma.cycle.update({
        where: { id: existing.cycleId },
        data: {
          completedMeetings: { increment: 1 },
          remainingMeetings: { decrement: 1 },
        },
      });
    }

    // Handle status change FROM completed to something else
    if (existing.status === 'completed' && data.status && data.status !== 'completed') {
      data.revenue = 0;
      data.instructorPayment = 0;
      data.profit = 0;

      // Update cycle counters
      await prisma.cycle.update({
        where: { id: existing.cycleId },
        data: {
          completedMeetings: { decrement: 1 },
        },
      });
    }

    // Zero amounts on any transition to postponed/cancelled — these meetings
    // didn't take place, so they shouldn't carry revenue/payment/profit.
    if (data.status === 'postponed' || data.status === 'cancelled') {
      data.revenue = 0;
      data.instructorPayment = 0;
      data.profit = 0;
    }

    // Billing units edited by hand (unit-billed institutional cycles): revenue follows
    // units × unit price, also retroactively. Duration/instructor pay are untouched.
    if (billingEdit && data.revenue === undefined && existingCycle?.type === 'institutional_fixed') {
      const effectiveStatus = data.status ?? existing.status;
      const effectiveNature = data.nature ?? (existing as any).nature;
      if (!['cancelled', 'postponed'].includes(String(effectiveStatus))) {
        const newRevenue = effectiveNature === 'no_revenue' ? 0 : fixedMeetingRevenue(existingCycle, { billingUnits: effBillingUnits, billingUnitPrice: effUnitPrice });
        data.revenue = newRevenue;
        data.profit = Number((existing as any).profit ?? 0) + (newRevenue - Number((existing as any).revenue ?? 0));
      }
    }

    const meeting = await this.repository.update(id, data, req?.user?.userId);
    if (billedBeforeEdit) {
      await logBilledMeetingChange(
        id,
        { billingUnits: (existing as any).billingUnits, orderLineId: (existing as any).orderLineId, revenue: existing.revenue },
        { billingUnits: (meeting as any).billingUnits, orderLineId: (meeting as any).orderLineId, revenue: (meeting as any).revenue },
        req,
      );
    }
    await recalculateDailyInstructorPaymentsForMeeting({
      cycleId: existing.cycleId,
      instructorId: existing.instructorId,
      scheduledDate: existing.scheduledDate,
    });
    await recalculateDailyInstructorPaymentsForMeeting({
      cycleId: meeting.cycleId,
      instructorId: meeting.instructorId,
      scheduledDate: meeting.scheduledDate,
    });

    // Substitute / instructor swap: the Meet space keeps its original co-hosts — add the new instructor.
    if (meeting.instructorId !== existing.instructorId) {
      await ensureInstructorCoHostForMeetings([meeting.id]).catch((err) =>
        console.warn('[meetings] Meet co-host sync failed:', err)
      );
    }

    // Monthly-fixed orders: keep the month split in sync (no-op for per_meeting orders).
    await syncMonthlyFixedForCycle(existing.cycleId, [existing.scheduledDate, meeting.scheduledDate]);

    // Audit log
    if (req) {
      await logAudit({
        userId: req.user?.userId,
        action: 'UPDATE',
        entity: 'Meeting',
        entityId: meeting.id,
        oldValue: { status: existing.status },
        newValue: { status: meeting.status },
        req,
      });
    }

    return meeting;
  }

  /**
   * Soft delete meeting
   */
  async delete(id: string, req?: Request) {
    // Check if meeting exists
    const existing = await this.repository.findById(id);
    if (!existing) {
      throw new NotFoundError('Meeting', id);
    }

    // If meeting was completed, decrement cycle counters
    if (existing.status === 'completed') {
      await prisma.cycle.update({
        where: { id: existing.cycleId },
        data: {
          completedMeetings: { decrement: 1 },
          remainingMeetings: { increment: 1 },
        },
      });
    }

    await this.repository.softDelete(id, req?.user?.userId);
    // Monthly-fixed orders: keep the month split in sync (no-op for per_meeting orders).
    await syncMonthlyFixedForCycle(existing.cycleId, [existing.scheduledDate]);

    // Audit log
    if (req) {
      await logAudit({
        userId: req.user?.userId,
        action: 'DELETE',
        entity: 'Meeting',
        entityId: id,
        oldValue: { scheduledDate: existing.scheduledDate, status: existing.status },
        req,
      });
    }
  }

  /**
   * Get attendance for a meeting
   */
  async getAttendance(meetingId: string) {
    // Check if meeting exists
    const meeting = await this.repository.findById(meetingId);
    if (!meeting) {
      throw new NotFoundError('Meeting', meetingId);
    }

    const attendance = await this.repository.getAttendance(meetingId);

    // Get students who haven't been marked
    const markedIds = new Set(attendance.map((a) => a.registrationId));
    const unmarked = meeting.cycle?.registrations.filter((r) => !markedIds.has(r.id)) || [];

    return { marked: attendance, unmarked };
  }

  /**
   * Postpone meeting to new date
   */
  async postpone(id: string, data: PostponeMeetingInput, req?: Request) {
    // Check if meeting exists
    const existing = await this.repository.findById(id);
    if (!existing) {
      throw new NotFoundError('Meeting', id);
    }

    if (existing.status !== 'scheduled') {
      throw new ValidationError('Can only postpone scheduled meetings');
    }

    // Parse times if provided
    const newStartTime = data.newStartTime
      ? new Date(`1970-01-01T${data.newStartTime}:00Z`)
      : undefined;
    const newEndTime = data.newEndTime
      ? new Date(`1970-01-01T${data.newEndTime}:00Z`)
      : undefined;

    const newMeeting = await this.repository.createRescheduled(
      id,
      data.newDate,
      newStartTime,
      newEndTime
    );

    // The rescheduled meeting may fall after the cycle's current end date — resync it.
    await syncCycleEndDate(existing.cycleId);
    // Monthly-fixed orders: keep the month split in sync (no-op for per_meeting orders).
    await syncMonthlyFixedForCycle(existing.cycleId, [existing.scheduledDate, newMeeting?.scheduledDate]);

    // Audit log
    if (req) {
      await logAudit({
        userId: req.user?.userId,
        action: 'UPDATE',
        entity: 'Meeting',
        entityId: id,
        oldValue: { status: 'scheduled', scheduledDate: existing.scheduledDate },
        newValue: { status: 'postponed', rescheduledToId: newMeeting?.id },
        req,
      });
    }

    return {
      originalMeeting: { id, status: 'postponed' },
      newMeeting,
    };
  }

  /**
   * Calculate meeting financials based on cycle type.
   * Meetings with nature='no_revenue' (internal/operational) get revenue=0 but still
   * accrue instructor_payment as an expense.
   */
  private async calculateMeetingFinancials(meeting: {
    id?: string;
    cycleId: string;
    instructorId: string;
    startTime: Date;
    endTime: Date;
    activityType: string | null;
    nature?: string | null;
    billingUnits?: unknown;
    billingUnitPrice?: unknown;
  }) {
    const cycle = await this.repository.getCycleWithInstructor(meeting.cycleId);
    if (!cycle) {
      return { revenue: 0, instructorPayment: 0, profit: 0 };
    }

    const revenue = meetingRevenueForMeeting(cycle, meeting as { nature?: string | null; billingUnits?: any });

    const instructor = meeting.instructorId === cycle.instructorId
      ? cycle.instructor
      : await prisma.instructor.findUnique({ where: { id: meeting.instructorId } });
    const instructorPayment = calculateInstructorPayment(cycle, instructor, meeting);

    let expensesTotal = 0;
    if (meeting.id) {
      const approvedExpenses = await prisma.meetingExpense.aggregate({
        where: { meetingId: meeting.id, status: 'approved' },
        _sum: { amount: true },
      });
      expensesTotal = Number(approvedExpenses._sum.amount || 0);
    }

    const profit = revenue - instructorPayment - expensesTotal;

    return { revenue, instructorPayment, profit };
  }

  /**
   * Complete a meeting (mark as completed and calculate financials)
   */
  async complete(id: string, data: CompleteMeetingInput, req?: Request) {
    const existing = await this.repository.findById(id);
    if (!existing) {
      throw new NotFoundError('Meeting', id);
    }

    if (existing.status === 'completed') {
      throw new ValidationError('Meeting is already completed');
    }

    // Calculate financials
    const financials = await this.calculateMeetingFinancials(existing);

    const meeting = await this.repository.update(
      id,
      {
        status: 'completed',
        notes: data.notes || existing.notes,
        ...financials,
      },
      req?.user?.userId
    );
    await recalculateDailyInstructorPaymentsForMeeting(meeting);

    // Update cycle counters
    await prisma.cycle.update({
      where: { id: existing.cycleId },
      data: {
        completedMeetings: { increment: 1 },
        remainingMeetings: { decrement: 1 },
      },
    });

    // Monthly-fixed orders: keep the month split in sync (no-op for per_meeting orders).
    await syncMonthlyFixedForCycle(existing.cycleId, [existing.scheduledDate]);

    // Audit log
    if (req) {
      await logAudit({
        userId: req.user?.userId,
        action: 'UPDATE',
        entity: 'Meeting',
        entityId: id,
        oldValue: { status: existing.status },
        newValue: { status: 'completed', ...financials },
        req,
      });
    }

    return meeting;
  }

  /**
   * Cancel a meeting
   */
  async cancel(id: string, data: CancelMeetingInput, req?: Request) {
    const existing = await this.repository.findById(id);
    if (!existing) {
      throw new NotFoundError('Meeting', id);
    }

    if (existing.status === 'cancelled') {
      throw new ValidationError('Meeting is already cancelled');
    }

    // If meeting was completed, decrement cycle counters
    if (existing.status === 'completed') {
      await prisma.cycle.update({
        where: { id: existing.cycleId },
        data: {
          completedMeetings: { decrement: 1 },
          remainingMeetings: { increment: 1 },
        },
      });
    }

    const meeting = await this.repository.update(
      id,
      {
        status: 'cancelled',
        notes: data.reason || existing.notes,
        revenue: 0,
        instructorPayment: 0,
        profit: 0,
      },
      req?.user?.userId
    );
    await recalculateDailyInstructorPaymentsForMeeting(existing);

    // Monthly-fixed orders: keep the month split in sync (no-op for per_meeting orders).
    await syncMonthlyFixedForCycle(existing.cycleId, [existing.scheduledDate]);

    // Audit log
    if (req) {
      await logAudit({
        userId: req.user?.userId,
        action: 'UPDATE',
        entity: 'Meeting',
        entityId: id,
        oldValue: { status: existing.status },
        newValue: { status: 'cancelled', reason: data.reason },
        req,
      });
    }

    return meeting;
  }

  /**
   * Recalculate meeting financials
   */
  async recalculate(id: string, req?: Request) {
    const existing = await this.repository.findById(id);
    if (!existing) {
      throw new NotFoundError('Meeting', id);
    }

    if (existing.status !== 'completed') {
      throw new ValidationError('Can only recalculate completed meetings');
    }

    // Calculate financials
    const financials = await this.calculateMeetingFinancials(existing);

    const meeting = await this.repository.update(id, financials, req?.user?.userId);
    await recalculateDailyInstructorPaymentsForMeeting(meeting);

    // Monthly-fixed orders: keep the month split in sync (no-op for per_meeting orders).
    await syncMonthlyFixedForCycle(existing.cycleId, [existing.scheduledDate]);

    // Audit log
    if (req) {
      await logAudit({
        userId: req.user?.userId,
        action: 'UPDATE',
        entity: 'Meeting',
        entityId: id,
        oldValue: {
          revenue: existing.revenue,
          instructorPayment: existing.instructorPayment,
          profit: existing.profit,
        },
        newValue: financials,
        req,
      });
    }

    return meeting;
  }

  /**
   * Bulk recalculate meetings
   */
  async bulkRecalculate(input: BulkRecalculateMeetingsInput, req?: Request) {
    let recalculated = 0;
    const errors: string[] = [];

    for (const id of input.ids) {
      try {
        const meeting = await this.repository.findById(id);
        if (!meeting || meeting.status !== 'completed') {
          continue;
        }

        const financials = await this.calculateMeetingFinancials(meeting);
        const updated = await this.repository.update(id, financials, req?.user?.userId);
        await recalculateDailyInstructorPaymentsForMeeting(updated);
        recalculated++;
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : 'Unknown error';
        errors.push(`Meeting ${id}: ${message}`);
      }
    }

    // Monthly-fixed orders: keep the month split in sync (no-op for per_meeting orders).
    await syncMonthlyFixedForMeetings(input.ids);

    // Audit log
    if (req) {
      await logAudit({
        userId: req.user?.userId,
        action: 'UPDATE',
        entity: 'Meeting',
        entityId: input.ids.join(','),
        newValue: { action: 'bulk-recalculate', recalculated, errors },
        req,
      });
    }

    return { success: true, recalculated, errors: errors.length > 0 ? errors : undefined };
  }

  /**
   * Bulk update meeting status
   */
  async bulkUpdateStatus(input: BulkUpdateMeetingStatusInput, req?: Request) {
    let updated = 0;
    const errors: string[] = [];

    for (const id of input.ids) {
      try {
        const existing = await this.repository.findById(id);
        if (!existing) {
          errors.push(`Meeting ${id} not found`);
          continue;
        }

        const updateData: UpdateMeetingInput = {
          status: input.status,
        };

        // Handle status change to completed
        if (input.status === 'completed' && existing.status !== 'completed') {
          const financials = await this.calculateMeetingFinancials(existing);
          Object.assign(updateData, financials);

          await prisma.cycle.update({
            where: { id: existing.cycleId },
            data: {
              completedMeetings: { increment: 1 },
              remainingMeetings: { decrement: 1 },
            },
          });
        }

        // Handle status change FROM completed
        if (existing.status === 'completed' && input.status !== 'completed') {
          updateData.revenue = 0;
          updateData.instructorPayment = 0;
          updateData.profit = 0;

          await prisma.cycle.update({
            where: { id: existing.cycleId },
            data: {
              completedMeetings: { decrement: 1 },
              remainingMeetings: { increment: 1 },
            },
          });
        }

        // Zero amounts on any transition to postponed/cancelled — these
        // meetings didn't take place, so they shouldn't carry $ figures.
        if (input.status === 'postponed' || input.status === 'cancelled') {
          updateData.revenue = 0;
          updateData.instructorPayment = 0;
          updateData.profit = 0;
        }

        await this.repository.update(id, updateData, req?.user?.userId);
        updated++;
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : 'Unknown error';
        errors.push(`Meeting ${id}: ${message}`);
      }
    }

    // Monthly-fixed orders: keep the month split in sync (no-op for per_meeting orders).
    await syncMonthlyFixedForMeetings(input.ids);

    // Audit log
    if (req) {
      await logAudit({
        userId: req.user?.userId,
        action: 'UPDATE',
        entity: 'Meeting',
        entityId: input.ids.join(','),
        newValue: { action: 'bulk-update-status', status: input.status, updated, errors },
        req,
      });
    }

    return { success: true, updated, errors: errors.length > 0 ? errors : undefined };
  }

  /**
   * Bulk delete meetings
   */
  async bulkDelete(input: BulkDeleteMeetingsInput, req?: Request) {
    // Get meetings to check their status
    const meetings = await prisma.meeting.findMany({
      where: { id: { in: input.ids }, deletedAt: null },
      select: { id: true, cycleId: true, status: true },
    });
    const refsBefore = await snapshotMeetingRefs(input.ids);

    // Group completed meetings by cycle to update counters
    const completedByCycle = meetings
      .filter((m) => m.status === 'completed')
      .reduce((acc, m) => {
        acc[m.cycleId] = (acc[m.cycleId] || 0) + 1;
        return acc;
      }, {} as Record<string, number>);

    // Update cycle counters
    for (const [cycleId, count] of Object.entries(completedByCycle)) {
      await prisma.cycle.update({
        where: { id: cycleId },
        data: {
          completedMeetings: { decrement: count },
          remainingMeetings: { increment: count },
        },
      });
    }

    // Soft delete all meetings
    const result = await prisma.meeting.updateMany({
      where: { id: { in: input.ids } },
      data: {
        deletedAt: new Date(),
        deletedBy: req?.user?.userId,
      },
    });

    // Monthly-fixed orders: keep the month split in sync (no-op for per_meeting orders).
    await syncMonthlyFixedForMeetings(input.ids, refsBefore);

    // Audit log
    if (req) {
      await logAudit({
        userId: req.user?.userId,
        action: 'DELETE',
        entity: 'Meeting',
        entityId: input.ids.join(','),
        oldValue: { ids: input.ids, meetings: meetings.length },
        req,
      });
    }

    return { success: true, deleted: result.count };
  }

  /**
   * Bulk record attendance for a meeting
   */
  async bulkRecordAttendance(
    meetingId: string,
    records: Array<{
      registrationId?: string;
      studentId?: string;
      guestName?: string;
      status: 'present' | 'absent' | 'late';
      isTrial?: boolean;
      notes?: string;
    }>,
    req?: Request
  ) {
    // Verify meeting exists
    const meeting = await this.repository.findById(meetingId);
    if (!meeting) {
      throw new NotFoundError('Meeting', meetingId);
    }

    const results = [];

    for (const record of records) {
      // Check for existing attendance
      let existingAttendance = null;
      if (record.registrationId) {
        existingAttendance = await prisma.attendance.findFirst({
          where: { meetingId, registrationId: record.registrationId },
        });
      } else if (record.studentId) {
        existingAttendance = await prisma.attendance.findFirst({
          where: { meetingId, studentId: record.studentId },
        });
      }

      if (existingAttendance) {
        // Update existing
        const updated = await prisma.attendance.update({
          where: { id: existingAttendance.id },
          data: {
            status: record.status,
            isTrial: record.isTrial,
            notes: record.notes,
          },
        });
        results.push(updated);
        this.queueInstitutionalAbsenceAlert(updated.id);
      } else {
        // Create new
        const created = await prisma.attendance.create({
          data: {
            meetingId,
            registrationId: record.registrationId,
            studentId: record.studentId,
            guestName: record.guestName,
            status: record.status,
            isTrial: record.isTrial || false,
            notes: record.notes,
            recordedById: req?.user?.userId,
          },
        });
        results.push(created);
        this.queueInstitutionalAbsenceAlert(created.id);
      }
    }

    // Audit log
    if (req) {
      await logAudit({
        userId: req.user?.userId,
        action: 'UPDATE',
        entity: 'Attendance',
        entityId: meetingId,
        newValue: { meetingId, recordCount: results.length },
        req,
      });
    }

    return { count: results.length, records: results };
  }
}

export const meetingsService = new MeetingsService(meetingsRepository);
