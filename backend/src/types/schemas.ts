import { z } from 'zod';
import { PAYMENT_STATUSES } from '../utils/payment-status.js';

const lowercase = <T extends string | null | undefined>(v: T): T =>
  (typeof v === 'string' ? v.trim().toLowerCase() : v) as T;

// Common schemas - allow any string ID (not just UUID)
export const uuidSchema = z.string().min(1);

export const paginationSchema = z.object({
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().min(1).max(5000).default(50),
});

// Auth schemas
export const loginSchema = z.object({
  email: z.string().email('Invalid email').transform(lowercase),
  password: z.string().min(6, 'Password must be at least 6 characters'),
});

export const registerSchema = z.object({
  email: z.string().email('Invalid email').transform(lowercase),
  password: z.string().min(6, 'Password must be at least 6 characters'),
  name: z.string().min(2, 'Name must be at least 2 characters'),
  phone: z.string().optional(),
  role: z.enum(['admin', 'manager', 'instructor']).default('instructor'),
});

// Customer schemas
export const createCustomerSchema = z.object({
  name: z.string().min(2, 'Name must be at least 2 characters'),
  email: z.union([z.string().email(), z.literal('').transform(() => null), z.null()]).optional().nullable().transform(lowercase),
  phone: z.string().min(9, 'Phone must be at least 9 characters'),
  address: z.string().optional().nullable(),
  city: z.string().optional().nullable(),
  notes: z.string().optional().nullable(),
  lmsUsername: z.string().optional().nullable(),
  lmsPassword: z.string().optional().nullable(),
  source: z.union([
    z.enum(['whatsapp', 'facebook', 'instagram', 'website', 'phone', 'upsell', 'manual', 'fireberry', 'woocommerce', 'other']),
    z.literal('').transform(() => null),
    z.null(),
  ]).optional().nullable(),
  leadStatus: z.enum(['new', 'contacted', 'in_progress', 'converted', 'closed', 'waiting_placement']).optional().nullable(),
  leadNote: z.string().optional().nullable(),
});

export const updateCustomerSchema = createCustomerSchema.partial();

// Student schemas
export const studentGenderSchema = z.enum(['unknown', 'female', 'male', 'other']);

export const createStudentSchema = z.object({
  customerId: z.string().min(1, 'Customer ID is required'),
  name: z.string().min(2, 'Name must be at least 2 characters'),
  birthDate: z.string().optional().nullable(),
  gender: studentGenderSchema.default('unknown'),
  grade: z.string().optional().nullable(),
  notes: z.string().optional().nullable(),
});

export const updateStudentSchema = createStudentSchema.partial().omit({ customerId: true });

// Course schemas
export const createCourseSchema = z.object({
  name: z.string().min(2, 'Name must be at least 2 characters'),
  description: z.string().optional().nullable(),
  targetAudience: z.string().optional().nullable(),
  category: z.enum(['programming', 'ai', 'robotics', 'printing_3d']),
  isActive: z.boolean().default(true),
  materialsFolderId: z.string().optional().nullable(),
});

export const updateCourseSchema = createCourseSchema.partial();

// Branch schemas
export const createBranchSchema = z.object({
  name: z.string().min(2, 'Name must be at least 2 characters'),
  type: z.enum(['school', 'community_center', 'frontal', 'online']),
  address: z.string().optional().nullable(),
  city: z.string().optional().nullable(),
  contactName: z.string().optional().nullable(),
  contactPhone: z.string().optional().nullable(),
  contactEmail: z.string().email().optional().nullable().or(z.literal('')).transform(v => (v ? v.trim().toLowerCase() : null)),
  isActive: z.boolean().default(true),
});

export const updateBranchSchema = createBranchSchema.partial();

// Instructor schemas
export const createInstructorSchema = z.object({
  name: z.string().min(2, 'Name must be at least 2 characters'),
  phone: z.string().min(9, 'Phone must be at least 9 characters'),
  email: z.string().email().optional().nullable().transform(lowercase),
  city: z.string().optional().nullable(),
  kind: z.enum(['instructor', 'operations']).default('instructor'),
  rateFrontal: z.number().nonnegative().optional().nullable(),
  rateOnline: z.number().nonnegative().optional().nullable(),
  ratePrivate: z.number().nonnegative().optional().nullable(),
  ratePreparation: z.number().nonnegative().optional().nullable(),
  hourlyRate: z.number().nonnegative().optional().nullable(),
  employmentType: z.enum(['freelancer', 'employee']).default('freelancer'),
  userId: z.string().min(1).optional().nullable(),
  isActive: z.boolean().default(true),
  notes: z.string().optional().nullable(),
  bankName: z.string().optional().nullable(),
  bankBranch: z.string().optional().nullable(),
  accountNumber: z.string().optional().nullable(),
});

export const updateInstructorSchema = createInstructorSchema.partial();

// Institutional Order schemas
export const createInstitutionalOrderSchema = z.object({
  branchId: z.string().min(1, 'Invalid branch ID'),
  orderNumber: z.string().optional().nullable(),
  orderDate: z.string().optional().nullable(),
  startDate: z.string(),
  endDate: z.string(),
  pricePerMeeting: z.number().positive('Price must be positive'),
  estimatedMeetings: z.number().int().positive().optional().nullable(),
  estimatedTotal: z.number().positive().optional().nullable(),
  contactName: z.string().min(2, 'Contact name must be at least 2 characters'),
  contactPhone: z.string().min(9, 'Phone must be at least 9 characters'),
  contactEmail: z.string().email().optional().nullable().transform(lowercase),
  contractFile: z.string().optional().nullable(),
  status: z.enum(['draft', 'active', 'completed', 'cancelled']).default('draft'),
  notes: z.string().optional().nullable(),
  // Billing fields — needed for issuing monthly proforma via Morning
  taxId: z.string().optional().nullable(),
  address: z.string().optional().nullable(),
  city: z.string().optional().nullable(),
  zip: z.string().optional().nullable(),
});

export const updateInstitutionalOrderSchema = createInstitutionalOrderSchema.partial().omit({ branchId: true });

// Cycle schemas
const cycleBaseSchema = z.object({
  name: z.string().min(2, 'Name must be at least 2 characters'),
  courseId: z.string().min(1, 'Course ID is required'),
  branchId: z.string().min(1, 'חובה לבחור סניף למחזור'),
  instructorId: z.string().min(1, 'Instructor ID is required'),
  institutionalOrderId: z.string().optional().nullable(),
  type: z.enum(['private', 'trial_private', 'group', 'institutional_per_child', 'institutional_fixed']),
  startDate: z.string(),
  endDate: z.string().optional(), // Will be calculated automatically if not provided
  dayOfWeek: z.enum(['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']),
  specificDates: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).optional(),
  // Optional only for tentative cycles (activity not yet confirmed) — see requireTimesUnlessTentative.
  startTime: z.string().regex(/^\d{2}:\d{2}$/, 'Time must be in HH:MM format').optional(),
  endTime: z.string().regex(/^\d{2}:\d{2}$/, 'Time must be in HH:MM format').optional(),
  durationMinutes: z.number().int().positive(),
  totalMeetings: z.number().int().positive(),
  pricePerStudent: z.number().nonnegative().optional().nullable(),
  defaultRegistrationAmount: z.number().nonnegative().optional().nullable(),
  meetingRevenue: z.number().nonnegative().optional().nullable(),
  revenueIncludesVat: z.boolean().optional().nullable().default(false),
  instructorPaymentMode: z.enum(['hourly', 'daily']).default('hourly'),
  instructorDailyRate: z.number().nonnegative().optional().nullable(),
  instructorTravelPerDay: z.number().nonnegative().optional().nullable(),
  billingUnitLabel: z.string().trim().max(50).optional().nullable(),
  billingUnitMinutes: z.number().int().positive().optional().nullable(),
  billingUnitPrice: z.number().nonnegative().optional().nullable(),
  billingUnitsPerMeeting: z.number().positive().optional().nullable(),
  orderLineId: z.string().min(1).optional().nullable(),
  studentCount: z.number().int().nonnegative().optional().nullable(),
  maxStudents: z.number().int().nonnegative().optional().nullable(),
  minimumStudentsThreshold: z.number().int().nonnegative().optional().nullable(),
  sendParentReminders: z.boolean().optional(), // default depends on cycle type — see resolveSendParentReminders
  recallBotEnabled: z.boolean().optional().default(false),
  isOnline: z.boolean().default(false),
  activityType: z.enum(['online', 'frontal', 'private_lesson']).default('frontal'),
  location: z.string().trim().optional().nullable(),
  zoomHostId: z.string().optional().nullable(),
  zoomHostEmail: z.string().optional().nullable(),
  zoomMeetingId: z.string().optional().nullable(),
  zoomJoinUrl: z.string().optional().nullable(),
  zoomHostKey: z.string().optional().nullable(),
  zoomPassword: z.string().optional().nullable(),
});

// Location is mandatory for frontal cycles; online/private lessons don't have a physical location.
const requireLocationForFrontal = (
  data: { activityType?: string; location?: string | null },
  ctx: z.RefinementCtx,
) => {
  if (data.activityType === 'frontal' && !data.location?.trim()) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['location'],
      message: 'חובה למלא מיקום/עיר למחזור פרונטלי',
    });
  }
};

// Institutional cycles must be linked to an institutional order, otherwise their
// meetings can never enter a billing period and become unbillable orphans.
// Private/trial cycles are billed per-student and must NOT carry an order.
const requireOrderForInstitutional = (
  data: { type?: string; institutionalOrderId?: string | null },
  ctx: z.RefinementCtx,
) => {
  const isInstitutional = data.type === 'institutional_per_child' || data.type === 'institutional_fixed';
  if (isInstitutional && !data.institutionalOrderId?.trim()) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['institutionalOrderId'],
      message: 'חובה לשייך הזמנה מוסדית למחזור מסוג מוסדי',
    });
  }
};

// A tentative cycle (not yet confirmed) may be created without final times — a
// placeholder slot is stored. Any other cycle must have real start/end times.
const requireTimesUnlessTentative = (
  data: { status?: string; startTime?: string; endTime?: string },
  ctx: z.RefinementCtx,
) => {
  if (data.status === 'tentative') return;
  for (const key of ['startTime', 'endTime'] as const) {
    if (!data[key]) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: [key], message: 'Time must be in HH:MM format' });
    }
  }
};

export const createCycleSchema = cycleBaseSchema
  .extend({
    // Only 'active' (default) or 'tentative' make sense for a brand-new cycle.
    status: z.enum(['active', 'tentative']).optional(),
  })
  .superRefine(requireTimesUnlessTentative)
  .superRefine(requireLocationForFrontal)
  .superRefine(requireOrderForInstitutional);

export const updateCycleSchema = cycleBaseSchema.partial().extend({
  status: z.enum(['active', 'completed', 'cancelled', 'frozen', 'retainer', 'tentative']).optional(),
  completedMeetings: z.number().int().nonnegative().optional(),
  remainingMeetings: z.number().int().nonnegative().optional(),
});

// Registration schemas
export const createRegistrationSchema = z.object({
  studentId: z.string().min(1, 'Invalid student ID'),
  cycleId: z.string().min(1, 'Invalid cycle ID'),
  registrationDate: z.string().optional(),
  status: z.enum(['registered', 'active', 'completed', 'pending_cancellation', 'cancelled']).default('registered'),
  amount: z.number().positive().optional().nullable(),
  paymentStatus: z.enum(PAYMENT_STATUSES).optional().nullable(),
  paymentMethod: z.enum(['credit', 'transfer', 'cash', 'institutional', 'standing_order']).optional().nullable(),
  invoiceLink: z.string().optional().nullable(),
  notes: z.string().optional().nullable(),
});

export const updateRegistrationSchema = createRegistrationSchema.partial().omit({ studentId: true, cycleId: true }).extend({
  refundAmount: z.number().nonnegative().optional().nullable(),
  refundDate: z.string().optional().nullable(),
  creditInvoiceLink: z.string().url().optional().nullable(),
});

// Meeting schemas
export const meetingNatureEnum = z.enum(['regular', 'no_revenue']);
export const videoMeetingProviderEnum = z.enum(['zoom', 'google_meet']);

export const createMeetingSchema = z.object({
  cycleId: z.string().min(1, 'Invalid cycle ID'),
  instructorId: z.string().min(1, 'Invalid instructor ID'),
  scheduledDate: z.string(),
  startTime: z.string().regex(/^\d{2}:\d{2}$/, 'Time must be in HH:MM format'),
  endTime: z.string().regex(/^\d{2}:\d{2}$/, 'Time must be in HH:MM format'),
  status: z.enum(['scheduled', 'completed', 'cancelled', 'postponed']).default('scheduled'),
  nature: meetingNatureEnum.optional(),
  activityType: z.enum(['online', 'frontal', 'private_lesson']).optional().nullable(),
  topic: z.string().optional().nullable(),
  notes: z.string().optional().nullable(),
  recallBotEnabled: z.boolean().optional(),
  registrationId: z.string().min(1).optional().nullable(),
  videoProvider: videoMeetingProviderEnum.optional().default('zoom'),
  zoomMeetingId: z.string().optional().nullable(),
  zoomJoinUrl: z.string().optional().nullable(),
  zoomStartUrl: z.string().optional().nullable(),
});

export const updateMeetingSchema = z.object({
  // 'tentative' is accepted only as a no-op (re-sent by the edit form for a tentative meeting);
  // the tentative guard rejects any change into it.
  status: z.enum(['scheduled', 'completed', 'cancelled', 'postponed', 'tentative']).optional(),
  nature: meetingNatureEnum.optional(),
  topic: z.string().optional().nullable(),
  notes: z.string().optional().nullable(),
  instructorId: z.string().min(1).optional(),
  activityType: z.enum(['online', 'frontal', 'private_lesson']).optional().nullable(),
  registrationId: z.string().min(1).optional().nullable(),
  revenue: z.number().optional(),
  instructorPayment: z.number().optional(),
  profit: z.number().optional(),
  // Billing units for unit-billed cycles; null = back to the cycle default.
  billingUnits: z.number().nonnegative().optional().nullable(),
  // Order-line override for this meeting; null = back to the cycle's line.
  orderLineId: z.string().min(1).optional().nullable(),
  // Required to change billing units / line of a meeting that was already billed.
  confirmBilledChange: z.boolean().optional(),
  scheduledDate: z.string().optional(),
  startTime: z.string().regex(/^\d{2}:\d{2}$/, 'Time must be in HH:MM format').optional(),
  endTime: z.string().regex(/^\d{2}:\d{2}$/, 'Time must be in HH:MM format').optional(),
  // Video meeting fields
  videoProvider: videoMeetingProviderEnum.optional(),
  zoomMeetingId: z.string().optional().nullable(),
  zoomJoinUrl: z.string().url().optional().nullable(),
  zoomStartUrl: z.string().url().optional().nullable(),
  zoomPassword: z.string().optional().nullable(),
  zoomHostKey: z.string().optional().nullable(),
  zoomHostEmail: z.string().email().optional().nullable().transform(lowercase),
  googleMeetSpaceName: z.string().optional().nullable(),
  googleCalendarEventId: z.string().optional().nullable(),
});

export const postponeMeetingSchema = z.object({
  newDate: z.string(),
  newStartTime: z.string().regex(/^\d{2}:\d{2}$/, 'Time must be in HH:MM format').optional(),
  newEndTime: z.string().regex(/^\d{2}:\d{2}$/, 'Time must be in HH:MM format').optional(),
});

// Attendance schemas
export const createAttendanceSchema = z.object({
  meetingId: z.string().min(1, 'Invalid meeting ID'),
  registrationId: z.string().min(1, 'Invalid registration ID'),
  status: z.enum(['present', 'absent', 'late']),
  notes: z.string().optional().nullable(),
});

export const updateAttendanceSchema = z.object({
  status: z.enum(['present', 'absent', 'late']).optional(),
  notes: z.string().optional().nullable(),
});

export const bulkAttendanceSchema = z.object({
  meetingId: z.string().min(1, 'Invalid meeting ID'),
  attendance: z.array(z.object({
    registrationId: z.string().min(1, 'Invalid registration ID'),
    status: z.enum(['present', 'absent', 'late']),
    notes: z.string().optional().nullable(),
  })),
});

// Bulk update cycles schema
export const bulkUpdateCyclesSchema = z.object({
  ids: z.array(z.string().min(1)).min(1, 'At least one cycle ID is required'),
  data: z.object({
    status: z.enum(['active', 'completed', 'cancelled', 'frozen', 'retainer']).optional(),
    instructorId: z.string().min(1).optional(),
    courseId: z.string().min(1).optional(),
    branchId: z.string().min(1).optional(),
    meetingRevenue: z.number().positive().optional().nullable(),
    revenueIncludesVat: z.boolean().optional().nullable(),
    pricePerStudent: z.number().positive().optional().nullable(),
    defaultRegistrationAmount: z.number().positive().optional().nullable(),
    studentCount: z.number().int().positive().optional().nullable(),
    minimumStudentsThreshold: z.number().int().nonnegative().optional().nullable(),
    sendParentReminders: z.boolean().optional(),
    recallBotEnabled: z.boolean().optional(),
    activityType: z.enum(['online', 'frontal', 'private_lesson']).optional(),
  }).refine(
    (data) => Object.keys(data).some(k => data[k as keyof typeof data] !== undefined),
    { message: 'At least one field to update is required' }
  ),
});

// Export types
export type LoginInput = z.infer<typeof loginSchema>;
export type RegisterInput = z.infer<typeof registerSchema>;
export type CreateCustomerInput = z.infer<typeof createCustomerSchema>;
export type UpdateCustomerInput = z.infer<typeof updateCustomerSchema>;
export type CreateStudentInput = z.infer<typeof createStudentSchema>;
export type UpdateStudentInput = z.infer<typeof updateStudentSchema>;
export type CreateCourseInput = z.infer<typeof createCourseSchema>;
export type UpdateCourseInput = z.infer<typeof updateCourseSchema>;
export type CreateBranchInput = z.infer<typeof createBranchSchema>;
export type UpdateBranchInput = z.infer<typeof updateBranchSchema>;
export type CreateInstructorInput = z.infer<typeof createInstructorSchema>;
export type UpdateInstructorInput = z.infer<typeof updateInstructorSchema>;
export type CreateCycleInput = z.infer<typeof createCycleSchema>;
export type UpdateCycleInput = z.infer<typeof updateCycleSchema>;
export type CreateRegistrationInput = z.infer<typeof createRegistrationSchema>;
export type UpdateRegistrationInput = z.infer<typeof updateRegistrationSchema>;
export type CreateMeetingInput = z.infer<typeof createMeetingSchema>;
export type UpdateMeetingInput = z.infer<typeof updateMeetingSchema>;
export type CreateAttendanceInput = z.infer<typeof createAttendanceSchema>;
export type BulkAttendanceInput = z.infer<typeof bulkAttendanceSchema>;
export type BulkUpdateCyclesInput = z.infer<typeof bulkUpdateCyclesSchema>;
