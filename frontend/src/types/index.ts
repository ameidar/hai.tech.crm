// Enums
export type CourseCategory = 'programming' | 'ai' | 'robotics' | 'printing_3d';
export type BranchType = 'school' | 'community_center' | 'frontal' | 'online';
export type OrderStatus = 'draft' | 'active' | 'completed' | 'cancelled';
export type CycleType = 'private' | 'trial_private' | 'group' | 'institutional_per_child' | 'institutional_fixed';
export type CycleStatus = 'active' | 'completed' | 'cancelled' | 'frozen' | 'retainer' | 'tentative';
export type DayOfWeek = 'sunday' | 'monday' | 'tuesday' | 'wednesday' | 'thursday' | 'friday' | 'saturday';
export type MeetingStatus = 'scheduled' | 'completed' | 'cancelled' | 'postponed' | 'pending_cancellation' | 'pending_postponement' | 'tentative';
export type MeetingNature = 'regular' | 'no_revenue';
export type RegistrationStatus = 'registered' | 'active' | 'completed' | 'pending_cancellation' | 'cancelled' | 'trial';
// refunded = "זוכה": was paid, then cancelled with a Morning credit note. NOT paid.
export type PaymentStatus = 'unpaid' | 'partial' | 'paid' | 'refunded';
export type PaymentMethod = 'credit' | 'transfer' | 'cash' | 'standing_order' | 'institutional';
export type AttendanceStatus = 'present' | 'absent' | 'late';
export type UserRole = 'admin' | 'manager' | 'instructor' | 'sales' | 'operations' | 'operations_control' | 'operations_manager' | 'viewer';
export type ActivityType = 'online' | 'frontal' | 'private_lesson';
export type TaskStatus = 'new' | 'in_progress' | 'waiting_info' | 'completed';
export type TaskPriority = 'low' | 'normal' | 'high' | 'urgent';
export type VideoMeetingProvider = 'zoom' | 'google_meet';
export type StudentGender = 'unknown' | 'female' | 'male' | 'other';

export const studentGenderHebrew: Record<StudentGender, string> = {
  unknown: 'לא צוין',
  female: 'בת',
  male: 'בן',
  other: 'אחר',
};

// Entities
export interface User {
  id: string;
  email: string;
  name: string;
  phone?: string;
  role: UserRole;
  /** Read-only viewer: UI behaves like admin, writes are blocked. */
  isViewer?: boolean;
  isActive: boolean;
  lastLogin?: string;
  createdAt: string;
  instructor?: {
    id: string;
    hourlyRate?: number | null;
    city?: string | null;
    bankName?: string | null;
    bankBranch?: string | null;
    accountNumber?: string | null;
  } | null;
}

export interface TaskUser {
  id: string;
  name: string;
  email: string;
  phone?: string | null;
  role: UserRole;
}

export interface Task {
  id: string;
  title: string;
  description?: string | null;
  status: TaskStatus;
  priority: TaskPriority;
  dueDate?: string | null;
  createdById: string;
  assigneeId?: string | null;
  completedAt?: string | null;
  completedById?: string | null;
  completionSummary?: string | null;
  completionDetails?: string | null;
  completionLink?: string | null;
  requiresCompletionLink: boolean;
  createdAt: string;
  updatedAt: string;
  createdBy?: TaskUser;
  assignee?: TaskUser | null;
  completedBy?: TaskUser | null;
}

export interface InternalZoomMeeting {
  id: string;
  title: string;
  requesterName: string;
  requestedById?: string | null;
  startAt: string;
  endAt: string;
  date: string;
  startTime: string;
  endTime: string;
  durationMinutes: number;
  zoomHostId?: string | null;
  zoomHostEmail?: string | null;
  zoomMeetingId?: string | null;
  zoomJoinUrl?: string | null;
  zoomStartUrl?: string | null;
  zoomPassword?: string | null;
  zoomHostKey?: string | null;
  videoProvider?: VideoMeetingProvider;
  googleMeetSpaceName?: string | null;
  googleCalendarEventId?: string | null;
  status: 'scheduled' | 'cancelled';
  notes?: string | null;
  createdAt: string;
  updatedAt: string;
  cancelledAt?: string | null;
  cancelledById?: string | null;
}

export interface Customer {
  id: string;
  name: string;
  email: string;
  phone: string;
  address?: string;
  city?: string;
  notes?: string;
  lmsUsername?: string;
  lmsPassword?: string;
  source?: string;
  leadStatus?: string;
  createdAt: string;
  updatedAt?: string;
  students?: Student[];
  payments?: { id: string; amount?: number; description?: string; paidAt?: string }[];
  _count?: {
    students: number;
  };
}

export interface Student {
  id: string;
  customerId: string;
  name: string;
  birthDate?: string;
  gender?: StudentGender;
  grade?: string;
  notes?: string;
  customer?: Customer;
  registrations?: Registration[];
}

export interface Course {
  id: string;
  name: string;
  description?: string;
  targetAudience?: string;
  category: CourseCategory;
  isActive: boolean;
  materialsFolderId?: string | null;
  createdAt: string;
  _count?: {
    cycles: number;
  };
}

export interface Branch {
  id: string;
  name: string;
  type: BranchType;
  address?: string;
  city?: string;
  contactName?: string;
  contactPhone?: string;
  contactEmail?: string;
  isActive: boolean;
  createdAt: string;
  _count?: {
    cycles: number;
    institutionalOrders: number;
  };
}

// גוף משלם — a reusable payer that mirrors a client in Morning (Green Invoice).
export interface PayingBody {
  id: string;
  name: string;
  taxId?: string | null;
  contactName?: string | null;
  email?: string | null;
  phone?: string | null;
  address?: string | null;
  city?: string | null;
  zip?: string | null;
  morningClientId?: string | null;
  isComplete: boolean;
  createdAt: string;
  _count?: {
    institutionalOrders: number;
  };
}

// A client record returned from Morning's directory search.
export interface MorningClientResult {
  id: string;
  name: string;
  taxId?: string | null;
  emails?: string[];
  phone?: string | null;
  address?: string | null;
  city?: string | null;
}

export type PayingBodySyncField = 'name' | 'taxId' | 'email' | 'phone' | 'address' | 'city' | 'zip';
export type PayingBodySyncDirection = 'fromMorning' | 'toMorning';

// One field's comparison between the CRM paying body and its linked Morning client.
export interface PayingBodyFieldDiff {
  field: PayingBodySyncField;
  crm: string | null;
  morning: string | null;
  equal: boolean;
  // taxId conflict: both sides set and different — copying is blocked in either direction.
  locked: boolean;
}

export interface PayingBodyMorningCompare {
  morningClientId: string;
  fields: PayingBodyFieldDiff[];
}

export interface InstitutionalOrder {
  id: string;
  branchId?: string;
  orderName?: string;
  orderNumber?: string;
  orderDate?: string;
  startDate?: string;
  endDate?: string;
  pricePerMeeting?: number;
  estimatedMeetings?: number;
  estimatedTotal?: number;
  contactName?: string;
  contactPhone?: string;
  contactEmail?: string;
  contractFile?: string;
  status: OrderStatus;
  fireberryStatus?: string;
  notes?: string;
  totalAmount?: number;
  payingBody?: string;
  followUpDate?: string;
  salesperson?: string;
  orderType?: string;
  createdBy?: string;
  billingMode?: 'per_meeting' | 'monthly_fixed';
  monthlyAmounts?: Record<string, number> | null;
  monthlyAmountsIncludeVat?: boolean;
  createdAt: string;
  branch?: Branch;
}

export type EmploymentType = 'freelancer' | 'employee';
export type InstructorPaymentMode = 'hourly' | 'daily';

export type InstructorKind = 'instructor' | 'operations';

export interface Instructor {
  id: string;
  name: string;
  phone: string;
  email: string;
  city?: string;
  kind?: InstructorKind;
  rateFrontal: number;
  rateOnline: number;
  ratePrivate: number;
  ratePreparation: number;
  hourlyRate?: number | null;
  employmentType: EmploymentType;
  userId?: string;
  isActive: boolean;
  notes?: string;
  bankName?: string;
  bankBranch?: string;
  accountNumber?: string;
  createdAt: string;
  _count?: {
    cycles: number;
    meetings: number;
  };
}

export interface Cycle {
  id: string;
  name: string;
  courseId: string;
  branchId: string;
  instructorId: string;
  institutionalOrderId?: string | null;
  type: CycleType;
  startDate: string;
  endDate: string;
  dayOfWeek: DayOfWeek;
  startTime: string;
  endTime: string;
  durationMinutes: number;
  totalMeetings: number;
  pricePerStudent?: number | null;
  defaultRegistrationAmount?: number | null;
  meetingRevenue?: number | null;
  revenuePerMeeting?: number;
  revenueIncludesVat?: boolean | null;
  instructorPaymentMode?: InstructorPaymentMode;
  instructorDailyRate?: number | null;
  instructorTravelPerDay?: number | string | null; // ₪ to the cycle's instructor per frontal work day
  orderLineId?: string | null;
  billingUnitLabel?: string | null;
  billingUnitMinutes?: number | null;
  billingUnitPrice?: number | string | null;
  billingUnitsPerMeeting?: number | string | null;
  studentCount?: number;
  maxStudents?: number;
  minimumStudentsThreshold?: number | null;
  sendParentReminders: boolean;
  recallBotEnabled?: boolean;
  isOnline: boolean;
  activityType: ActivityType;
  location?: string | null;
  zoomJoinUrl?: string;
  zoomMeetingId?: string;
  zoomPassword?: string;
  zoomHostKey?: string;
  zoomHostEmail?: string;
  videoProvider?: VideoMeetingProvider;
  googleMeetSpaceName?: string | null;
  googleCalendarEventId?: string | null;
  completedMeetings: number;
  remainingMeetings: number;
  status: CycleStatus;
  frozenAt?: string | null;
  frozenReason?: string | null;
  resumeDate?: string | null;
  createdAt: string;
  course?: Course;
  branch?: Branch;
  instructor?: Instructor;
  institutionalOrder?: InstitutionalOrder;
  meetings?: Meeting[];
  registrations?: Registration[];
  _count?: {
    meetings?: number;
    registrations?: number;
  };
}

export interface Meeting {
  id: string;
  cycleId: string;
  instructorId: string;
  registrationId?: string | null;
  scheduledDate: string;
  startTime: string;
  endTime: string;
  status: MeetingStatus;
  nature: MeetingNature;
  statusUpdatedAt?: string;
  statusUpdatedById?: string;
  billingUnits?: number | string | null; // unit-billed cycles; null = cycle default
  orderLineId?: string | null; // order-line override; null = the cycle's line
  billingUnitPrice?: number | string | null; // price snapshot of the overriding line
  revenue: number;
  instructorPayment: number;
  profit: number;
  adjustedProfit?: number;
  cycleExpenseShare?: number;
  expenses?: {
    id: string;
    type: string;
    amount: number;
    description?: string;
    status?: string;
  }[];
  activityType?: ActivityType;
  topic?: string;
  notes?: string;
  zoomMeetingId?: string;
  zoomJoinUrl?: string;
  zoomStartUrl?: string;
  zoomPassword?: string;
  zoomHostKey?: string;
  zoomHostEmail?: string;
  videoProvider?: VideoMeetingProvider;
  googleMeetSpaceName?: string | null;
  googleCalendarEventId?: string | null;
  zoomRecordingUrl?: string;
  zoomRecordingPassword?: string;
  lessonTranscript?: string;
  recallBotEnabled?: boolean;
  recallBotId?: string | null;
  recallBotStatus?: string | null;
  recallRecordingId?: string | null;
  recallRecordingUrl?: string | null;
  recallTranscriptUrl?: string | null;
  lessonSummary?: string | null;
  lessonReportStatus?: string | null;
  lessonReportGeneratedAt?: string | null;
  lessonReportError?: string | null;
  lessonQuiz?: LessonQuiz | null;
  rescheduledToId?: string;
  createdAt: string;
  cycle?: Cycle;
  instructor?: Instructor;
  registration?: Registration | null;
  attendance?: Attendance[];
  _count?: {
    attendance: number;
  };
}

export interface LessonQuizQuestion {
  id: string;
  question: string;
  options: string[];
  correctIndex?: number;
  explanation?: string;
}

export interface LessonQuiz {
  id: string;
  meetingId: string;
  token: string;
  url: string;
  status: string;
  questions: LessonQuizQuestion[];
  score?: number | null;
  totalQuestions: number;
  submittedAt?: string | null;
  instructorEmailSnapshot?: string | null;
  studentNameSnapshot?: string | null;
  emailSentAt?: string | null;
  emailError?: string | null;
  parentSentAt?: string | null;
  parentSentToPhone?: string | null;
  parentMessageId?: string | null;
  parentSendError?: string | null;
  parentName?: string | null;
  parentPhone?: string | null;
  parentMessagePreview?: string | null;
  generationError?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Registration {
  id: string;
  studentId: string;
  cycleId: string;
  registrationDate: string;
  status: RegistrationStatus;
  amount?: number;
  paymentStatus?: PaymentStatus;
  paymentMethod?: PaymentMethod;
  invoiceLink?: string;
  cancellationDate?: string;
  cancellationReason?: string;
  refundAmount?: number;
  refundDate?: string;
  creditInvoiceLink?: string;
  notes?: string;
  createdAt: string;
  student?: Student;
  cycle?: Cycle;
}

export interface Attendance {
  id: string;
  meetingId: string;
  registrationId: string;
  status: AttendanceStatus;
  notes?: string;
  recordedAt: string;
  recordedById: string;
  meeting?: Meeting;
  registration?: Registration;
}

// API Response types
export interface LoginResponse {
  accessToken: string;
  refreshToken: string;
  user: User;
}

export interface PaginatedResponse<T> {
  data: T[];
  total: number;
  page: number;
  limit: number;
}

// Dashboard types
export interface DailySummary {
  date: string;
  totalMeetings: number;
  completedMeetings: number;
  cancelledMeetings: number;
  pendingMeetings: number;
  totalRevenue: number;
  totalCosts: number;
  profit: number;
  meetings: Meeting[];
}

// Hebrew translations
export const dayOfWeekHebrew: Record<DayOfWeek, string> = {
  sunday: 'ראשון',
  monday: 'שני',
  tuesday: 'שלישי',
  wednesday: 'רביעי',
  thursday: 'חמישי',
  friday: 'שישי',
  saturday: 'שבת',
};

export const meetingStatusHebrew: Record<MeetingStatus, string> = {
  scheduled: 'מתוכנן',
  completed: 'הושלם',
  cancelled: 'בוטל',
  postponed: 'נדחה',
  pending_cancellation: 'בקשת ביטול',
  pending_postponement: 'בקשת דחיה',
  tentative: 'טנטטיבי',
};

export const meetingNatureHebrew: Record<MeetingNature, string> = {
  regular: 'פגישה רגילה',
  no_revenue: 'ללא הכנסה',
};

export const cycleStatusHebrew: Record<CycleStatus, string> = {
  active: 'פעיל',
  completed: 'הושלם',
  cancelled: 'בוטל',
  frozen: '❄️ מוקפא',
  retainer: '💼 ריטיינר',
  tentative: 'טנטטיבי',
};

/** Extra classes (after `badge`) for a tentative (unconfirmed) cycle/meeting — grey + dashed border. */
export const TENTATIVE_BADGE_CLASS = 'bg-gray-100 text-gray-600 border border-dashed border-gray-400';

export const cycleTypeHebrew: Record<CycleType, string> = {
  private: 'פרטי',
  trial_private: 'שיעור ניסיון פרטי',
  group: 'קבוצתי',
  institutional_per_child: 'מוסדי (פר ילד)',
  institutional_fixed: 'מוסדי (סכום קבוע)',
};

export const branchTypeHebrew: Record<BranchType, string> = {
  school: 'בית ספר',
  community_center: 'מתנ"ס',
  frontal: 'פרונטלי',
  online: 'אונליין',
};

export const categoryHebrew: Record<CourseCategory, string> = {
  programming: 'תכנות',
  ai: 'בינה מלאכותית',
  robotics: 'רובוטיקה',
  printing_3d: 'הדפסה תלת-מימדית',
};

export const paymentStatusHebrew: Record<PaymentStatus, string> = {
  unpaid: 'לא שולם',
  partial: 'חלקי',
  paid: 'שולם',
  refunded: 'זוכה',
};

/** `.badge-*` class per payment status — refunded (זוכה) is neutral gray, not red. */
export const paymentStatusBadgeClass: Record<PaymentStatus, string> = {
  unpaid: 'badge-danger',
  partial: 'badge-warning',
  paid: 'badge-success',
  refunded: 'badge-gray',
};

/** Tailwind pill classes per payment status (bordered chips). */
export const paymentStatusPillClass: Record<PaymentStatus, string> = {
  unpaid: 'bg-red-50 text-red-700 border-red-200',
  partial: 'bg-yellow-50 text-yellow-700 border-yellow-200',
  paid: 'bg-green-50 text-green-700 border-green-200',
  refunded: 'bg-gray-100 text-gray-600 border-gray-300',
};

/** Label + classes for the free-text `payments.status` column (payment history rows). */
export function paymentRecordStatusDisplay(status: string | null | undefined): { label: string; cls: string } {
  if (status === 'paid') return { label: 'שולם ✅', cls: 'bg-green-100 text-green-700' };
  if (status === 'cancelled') return { label: 'בוטל ❌', cls: 'bg-red-100 text-red-700' };
  if (status === 'refunded') return { label: 'זוכה', cls: 'bg-gray-100 text-gray-600' };
  return { label: 'ממתין ⏳', cls: 'bg-yellow-100 text-yellow-700' };
}

export const attendanceStatusHebrew: Record<AttendanceStatus, string> = {
  present: 'נוכח',
  absent: 'נעדר',
  late: 'מאחר',
};

export const activityTypeHebrew: Record<ActivityType, string> = {
  online: 'אונליין',
  frontal: 'פרונטלי',
  private_lesson: 'פרטי',
};
