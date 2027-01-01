import { useQuery, useMutation, useQueryClient, keepPreviousData } from '@tanstack/react-query';
import api from '../api/client';
import type {
  Customer,
  Student,
  Course,
  Branch,
  PayingBody,
  MorningClientResult,
  PayingBodyMorningCompare,
  PayingBodySyncDirection,
  Instructor,
  LessonQuiz,
  Cycle,
  Meeting,
  Registration,
  DailySummary,
  Task,
  TaskPriority,
  TaskStatus,
  TaskUser,
  User,
  InternalZoomMeeting,
} from '../types';

// Pagination metadata
interface PaginationMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
  hasNext: boolean;
  hasPrev: boolean;
}

// API response wrapper type
interface PaginatedResponse<T> {
  data: T;
  pagination?: PaginationMeta;
}

// Export pagination types for components that need them
export type { PaginationMeta, PaginatedResponse };

// Generic fetch function - handles both paginated and direct responses
export const fetchData = async <T>(url: string): Promise<T> => {
  const response = await api.get<T | PaginatedResponse<T>>(url);
  // If response has data property with pagination, extract the data array
  if (response.data && typeof response.data === 'object' && 'data' in response.data && 'pagination' in response.data) {
    return (response.data as PaginatedResponse<T>).data;
  }
  return response.data as T;
};

// Fetch with pagination info - returns both data and pagination
const fetchDataWithPagination = async <T>(url: string): Promise<{ data: T; pagination?: PaginationMeta }> => {
  const response = await api.get<PaginatedResponse<T>>(url);
  if (response.data && typeof response.data === 'object' && 'data' in response.data) {
    return {
      data: (response.data as PaginatedResponse<T>).data,
      pagination: (response.data as PaginatedResponse<T>).pagination,
    };
  }
  return { data: response.data as T };
};

// Generic mutation function
export const mutateData = async <T, D>(url: string, method: 'post' | 'put' | 'patch' | 'delete', data?: D): Promise<T> => {
  const response = await api[method]<T>(url, data);
  return response.data;
};

/** Over-order warning returned by meeting/cycle writes — shown, never blocks. */
const showOrderUsageWarning = (data: unknown) => {
  const warning = (data as { orderUsageWarning?: string | null } | null | undefined)?.orderUsageWarning;
  if (warning) window.alert(`⚠️ שימו לב – חריגה מההזמנה:\n${warning}\n\nהשינוי נשמר. אפשר לבדוק בדף ההזמנה.`);
};

// ==================== Customers ====================
export const useCustomers = (params?: { search?: string; limit?: number; page?: number; sortBy?: string }) => {
  const queryParams = new URLSearchParams();
  if (params?.search) queryParams.append('search', params.search);
  queryParams.append('limit', String(params?.limit || 100));
  if (params?.page && params.page > 1) queryParams.append('page', String(params.page));
  if (params?.sortBy) queryParams.append('sortBy', params.sortBy);
  const queryString = queryParams.toString() ? `?${queryParams.toString()}` : '';
  return useQuery({
    queryKey: ['customers', params?.search, params?.limit, params?.page, params?.sortBy],
    queryFn: () => fetchDataWithPagination<Customer[]>(`/customers${queryString}`),
  });
};

export const useCustomer = (id: string) => {
  return useQuery({
    queryKey: ['customer', id],
    queryFn: () => fetchData<Customer>(`/customers/${id}`),
    enabled: !!id,
  });
};

export const useCreateCustomer = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: Partial<Customer>) => mutateData<Customer, Partial<Customer>>('/customers', 'post', data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['customers'] });
    },
  });
};

export const useUpdateCustomer = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: Partial<Customer> }) =>
      mutateData<Customer, Partial<Customer>>(`/customers/${id}`, 'put', data),
    onSuccess: (_, { id }) => {
      queryClient.invalidateQueries({ queryKey: ['customers'] });
      queryClient.invalidateQueries({ queryKey: ['customer', id] });
    },
  });
};

export const useDeleteCustomer = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete(`/customers/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['customers'] });
    },
  });
};

export interface CustomerRelationCounts {
  students: number;
  quotes: number;
  leadAppointments: number;
  upsellLeads: number;
  campaignRecipients: number;
  facebookLeads: number;
  payments: number;
  paymentLinks: number;
}

export const useCustomerRelationCounts = (id: string | undefined, enabled = true) => {
  return useQuery({
    queryKey: ['customer-relation-counts', id],
    queryFn: () => fetchData<CustomerRelationCounts>(`/customers/${id}/relation-counts`),
    enabled: !!id && enabled,
  });
};

export interface MergeCustomersResult {
  customer: Customer;
  moved: CustomerRelationCounts;
}

export const useMergeCustomers = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ keepId, sourceId, overrides }: { keepId: string; sourceId: string; overrides?: Record<string, string | null> }) =>
      mutateData<MergeCustomersResult, { sourceId: string; overrides?: Record<string, string | null> }>(
        `/customers/${keepId}/merge`,
        'post',
        { sourceId, overrides }
      ),
    onSuccess: (_, { keepId, sourceId }) => {
      queryClient.invalidateQueries({ queryKey: ['customers'] });
      queryClient.invalidateQueries({ queryKey: ['customer', keepId] });
      queryClient.invalidateQueries({ queryKey: ['customer', sourceId] });
      queryClient.invalidateQueries({ queryKey: ['customer-relation-counts', keepId] });
    },
  });
};

// ==================== Students ====================
export const useStudents = (
  customerId?: string,
  limit: number = 500,
  search?: string,
  enabled: boolean = true
) => {
  const baseUrl = customerId ? `/customers/${customerId}/students` : '/students';
  const params = new URLSearchParams({ limit: String(limit) });
  if (search?.trim()) params.set('search', search.trim());
  const url = `${baseUrl}?${params.toString()}`;
  return useQuery({
    queryKey: ['students', customerId, limit, search?.trim() || ''],
    queryFn: () => fetchData<Student[]>(url),
    enabled,
  });
};

export const useCreateStudent = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ customerId, data }: { customerId: string; data: Partial<Student> }) =>
      mutateData<Student, Partial<Student>>(`/customers/${customerId}/students`, 'post', data),
    onSuccess: (_, { customerId }) => {
      queryClient.invalidateQueries({ queryKey: ['students', customerId] });
      queryClient.invalidateQueries({ queryKey: ['customer', customerId] });
    },
  });
};

export const useUpdateStudent = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ studentId, customerId, data }: { studentId: string; customerId: string; data: Partial<Student> }) =>
      mutateData<Student, Partial<Student>>(`/students/${studentId}`, 'put', data),
    onSuccess: (_, { customerId }) => {
      queryClient.invalidateQueries({ queryKey: ['students', customerId] });
      queryClient.invalidateQueries({ queryKey: ['students'] });
      queryClient.invalidateQueries({ queryKey: ['customer', customerId] });
    },
  });
};

export const useDeleteStudent = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ studentId, customerId }: { studentId: string; customerId: string }) =>
      mutateData<void, undefined>(`/students/${studentId}`, 'delete'),
    onSuccess: (_, { customerId }) => {
      queryClient.invalidateQueries({ queryKey: ['students', customerId] });
      queryClient.invalidateQueries({ queryKey: ['students'] });
      queryClient.invalidateQueries({ queryKey: ['customer', customerId] });
    },
  });
};

// ==================== Courses ====================
export const useCourses = () => {
  return useQuery({
    queryKey: ['courses'],
    queryFn: () => fetchData<Course[]>('/courses'),
  });
};

export const useCourse = (id: string) => {
  return useQuery({
    queryKey: ['course', id],
    queryFn: () => fetchData<Course>(`/courses/${id}`),
    enabled: !!id,
  });
};

export const useCreateCourse = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: Partial<Course>) => mutateData<Course, Partial<Course>>('/courses', 'post', data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['courses'] });
    },
  });
};

export const useUpdateCourse = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: Partial<Course> }) =>
      mutateData<Course, Partial<Course>>(`/courses/${id}`, 'put', data),
    onSuccess: (_, { id }) => {
      queryClient.invalidateQueries({ queryKey: ['courses'] });
      queryClient.invalidateQueries({ queryKey: ['course', id] });
    },
  });
};

export const useDeleteCourse = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete(`/courses/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['courses'] });
    },
  });
};

// ==================== Branches ====================
// Branches list is small (~300 in prod) and used in dropdowns site-wide; fetch all
// in one request rather than the paginated default of 50 so the UI never truncates.
export const useBranches = () => {
  return useQuery({
    queryKey: ['branches'],
    queryFn: () => fetchData<Branch[]>('/branches?limit=5000'),
  });
};

export const useBranch = (id: string) => {
  return useQuery({
    queryKey: ['branch', id],
    queryFn: () => fetchData<Branch>(`/branches/${id}`),
    enabled: !!id,
  });
};

export const useCreateBranch = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: Partial<Branch>) => mutateData<Branch, Partial<Branch>>('/branches', 'post', data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['branches'] });
    },
  });
};

export const useUpdateBranch = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: Partial<Branch> }) =>
      mutateData<Branch, Partial<Branch>>(`/branches/${id}`, 'put', data),
    onSuccess: (_, { id }) => {
      queryClient.invalidateQueries({ queryKey: ['branches'] });
      queryClient.invalidateQueries({ queryKey: ['branch', id] });
    },
  });
};

export const useDeleteBranch = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete(`/branches/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['branches'] });
    },
  });
};

// ==================== Paying Bodies (גוף משלם) ====================
export const usePayingBodies = () => {
  return useQuery({
    queryKey: ['paying-bodies'],
    queryFn: () => fetchData<PayingBody[]>('/paying-bodies?limit=5000'),
  });
};

export const useCreatePayingBody = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: Partial<PayingBody>) => mutateData<PayingBody, Partial<PayingBody>>('/paying-bodies', 'post', data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['paying-bodies'] });
    },
  });
};

export const useUpdatePayingBody = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: Partial<PayingBody> }) =>
      mutateData<PayingBody, Partial<PayingBody>>(`/paying-bodies/${id}`, 'put', data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['paying-bodies'] });
    },
  });
};

export const useDeletePayingBody = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete(`/paying-bodies/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['paying-bodies'] });
    },
  });
};

// Search Morning's client directory by name and/or taxId (returns up to 25 matches).
export const searchMorningClients = async (params: { name?: string; taxId?: string }): Promise<MorningClientResult[]> => {
  const qs = new URLSearchParams();
  if (params.name) qs.set('name', params.name);
  if (params.taxId) qs.set('taxId', params.taxId);
  const response = await api.get<{ data: MorningClientResult[] }>(`/paying-bodies/morning/search?${qs.toString()}`);
  return response.data.data;
};

// Compare a linked paying body against its Morning client, field by field.
export const comparePayingBodyMorning = async (id: string): Promise<PayingBodyMorningCompare> => {
  const response = await api.get<{ data: PayingBodyMorningCompare }>(`/paying-bodies/${id}/morning/compare`);
  return response.data.data;
};

// Apply per-field sync decisions; returns the fresh comparison after the changes.
export const syncPayingBodyMorning = async (
  id: string,
  decisions: Record<string, PayingBodySyncDirection>
): Promise<PayingBodyMorningCompare> => {
  const response = await api.post<{ data: PayingBodyMorningCompare }>(`/paying-bodies/${id}/morning/sync`, { decisions });
  return response.data.data;
};

// ==================== Instructors ====================
export const useInstructors = (params?: { isActive?: boolean | ''; search?: string; workingWithinDays?: number }) => {
  const queryString = new URLSearchParams();
  queryString.set('limit', '300');
  if (params?.isActive !== undefined && params.isActive !== '') queryString.set('isActive', String(params.isActive));
  if (params?.workingWithinDays) queryString.set('workingWithinDays', String(params.workingWithinDays));
  if (params?.search) queryString.set('search', params.search);
  return useQuery({
    queryKey: ['instructors', params],
    queryFn: () => fetchData<Instructor[]>(`/instructors?${queryString.toString()}`),
  });
};

export const useInstructor = (id: string) => {
  return useQuery({
    queryKey: ['instructor', id],
    queryFn: () => fetchData<Instructor>(`/instructors/${id}`),
    enabled: !!id,
  });
};

export const useCreateInstructor = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: Partial<Instructor>) => mutateData<Instructor, Partial<Instructor>>('/instructors', 'post', data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['instructors'] });
    },
  });
};

export const useUpdateInstructor = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: Partial<Instructor> }) =>
      mutateData<Instructor, Partial<Instructor>>(`/instructors/${id}`, 'put', data),
    onSuccess: (_, { id }) => {
      queryClient.invalidateQueries({ queryKey: ['instructors'] });
      queryClient.invalidateQueries({ queryKey: ['instructor', id] });
    },
  });
};

export const useSendInstructorInvite = () => {
  return useMutation({
    mutationFn: (instructorId: string) =>
      mutateData<{ inviteUrl: string; expiresAt: string }, undefined>(`/instructors/${instructorId}/invite`, 'post'),
  });
};

export const useResetInstructorPassword = () => {
  return useMutation({
    mutationFn: (instructorId: string) =>
      mutateData<{ resetUrl: string; expiresAt: string }, undefined>(`/instructors/${instructorId}/reset-password`, 'post'),
  });
};

export const useDeleteInstructor = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (instructorId: string) =>
      mutateData<void, undefined>(`/instructors/${instructorId}`, 'delete'),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['instructors'] });
    },
  });
};

export const useBulkUpdateInstructors = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (params: { instructorIds: string[]; data: { employmentType?: string; isActive?: boolean } }) =>
      mutateData<{ success: boolean; updated: number; message: string }, typeof params>('/instructors/bulk-update', 'post', params),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['instructors'] });
    },
  });
};

// ==================== Instructor fixed monthly additions (תוספות קבועות) ====================
export interface InstructorFixedAddition {
  id: string;
  instructorId: string;
  description: string;
  amount: number;
  isNet: boolean;
  startMonth: string; // YYYY-MM
  endMonth: string | null; // YYYY-MM, inclusive; null = open-ended
  notes: string | null;
  status: 'active' | 'ended' | 'future';
  createdAt: string;
  updatedAt: string;
}

export type InstructorFixedAdditionInput = {
  description: string;
  amount: number;
  isNet: boolean;
  startMonth: string;
  endMonth?: string | null;
  notes?: string | null;
};

export const useInstructorFixedAdditions = (instructorId: string | undefined) => {
  return useQuery({
    queryKey: ['instructor-fixed-additions', instructorId],
    queryFn: () => fetchData<InstructorFixedAddition[]>(`/instructors/${instructorId}/fixed-additions`),
    enabled: !!instructorId,
  });
};

export const useCreateInstructorFixedAddition = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ instructorId, data }: { instructorId: string; data: InstructorFixedAdditionInput }) =>
      mutateData<InstructorFixedAddition, InstructorFixedAdditionInput>(`/instructors/${instructorId}/fixed-additions`, 'post', data),
    onSuccess: (_, { instructorId }) => {
      queryClient.invalidateQueries({ queryKey: ['instructor-fixed-additions', instructorId] });
    },
  });
};

export const useUpdateInstructorFixedAddition = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ instructorId, additionId, data }: { instructorId: string; additionId: string; data: Partial<InstructorFixedAdditionInput> }) =>
      mutateData<InstructorFixedAddition, Partial<InstructorFixedAdditionInput>>(`/instructors/${instructorId}/fixed-additions/${additionId}`, 'put', data),
    onSuccess: (_, { instructorId }) => {
      queryClient.invalidateQueries({ queryKey: ['instructor-fixed-additions', instructorId] });
    },
  });
};

export const useDeleteInstructorFixedAddition = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ instructorId, additionId }: { instructorId: string; additionId: string }) =>
      mutateData<void, undefined>(`/instructors/${instructorId}/fixed-additions/${additionId}`, 'delete'),
    onSuccess: (_, { instructorId }) => {
      queryClient.invalidateQueries({ queryKey: ['instructor-fixed-additions', instructorId] });
    },
  });
};

// ==================== Cycles ====================
export const useCycles = (params?: { branchId?: string; instructorId?: string; courseId?: string; status?: string; dayOfWeek?: string; search?: string; limit?: number; startDateFrom?: string; startDateTo?: string }) => {
  const searchParams = new URLSearchParams();
  if (params?.branchId) searchParams.append('branchId', params.branchId);
  if (params?.instructorId) searchParams.append('instructorId', params.instructorId);
  if (params?.courseId) searchParams.append('courseId', params.courseId);
  if (params?.status) searchParams.append('status', params.status);
  if (params?.dayOfWeek) searchParams.append('dayOfWeek', params.dayOfWeek);
  searchParams.append('limit', String(params?.limit || 100));
  if (params?.search) searchParams.append('search', params.search);
  if (params?.startDateFrom) searchParams.append('startDateFrom', params.startDateFrom);
  if (params?.startDateTo) searchParams.append('startDateTo', params.startDateTo);
  const queryString = searchParams.toString() ? `?${searchParams.toString()}` : '';

  return useQuery({
    queryKey: ['cycles', params],
    queryFn: () => fetchData<Cycle[]>(`/cycles${queryString}`),
  });
};

// Returns just the count of cycles
export const useCyclesCount = (params?: { status?: string; branchId?: string }) => {
  const searchParams = new URLSearchParams();
  if (params?.status) searchParams.append('status', params.status);
  if (params?.branchId) searchParams.append('branchId', params.branchId);
  const queryString = searchParams.toString() ? `?${searchParams.toString()}` : '';

  return useQuery({
    queryKey: ['cyclesCount', params],
    queryFn: () => fetchData<{ total: number }>(`/cycles/count${queryString}`),
  });
};

// Returns cycles with total count from pagination
export const useCyclesWithTotal = (params?: { branchId?: string; instructorId?: string; courseId?: string; status?: string; dayOfWeek?: string; search?: string; limit?: number }) => {
  const searchParams = new URLSearchParams();
  if (params?.branchId) searchParams.append('branchId', params.branchId);
  if (params?.instructorId) searchParams.append('instructorId', params.instructorId);
  if (params?.courseId) searchParams.append('courseId', params.courseId);
  if (params?.status) searchParams.append('status', params.status);
  if (params?.dayOfWeek) searchParams.append('dayOfWeek', params.dayOfWeek);
  searchParams.append('limit', String(params?.limit || 100));
  if (params?.search) searchParams.append('search', params.search);
  const queryString = searchParams.toString() ? `?${searchParams.toString()}` : '';

  return useQuery({
    queryKey: ['cyclesWithTotal', params],
    queryFn: () => fetchDataWithPagination<Cycle[]>(`/cycles${queryString}`),
  });
};

export const useCycle = (id: string) => {
  return useQuery({
    queryKey: ['cycle', id],
    queryFn: () => fetchData<Cycle>(`/cycles/${id}`),
    enabled: !!id,
    refetchInterval: 30000, // Auto-refresh every 30 seconds
  });
};

export const useCreateCycle = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: Partial<Cycle>) => mutateData<Cycle, Partial<Cycle>>('/cycles', 'post', data),
    onSuccess: (data) => {
      showOrderUsageWarning(data);
      queryClient.invalidateQueries({ queryKey: ['cycles'] });
    },
  });
};

export const useUpdateCycle = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: Partial<Cycle> }) =>
      mutateData<Cycle, Partial<Cycle>>(`/cycles/${id}`, 'put', data),
    onSuccess: (data, { id }) => {
      showOrderUsageWarning(data);
      queryClient.invalidateQueries({ queryKey: ['cycles'] });
      queryClient.invalidateQueries({ queryKey: ['cycle', id] });
    },
  });
};

export const useDeleteCycle = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => mutateData<void, undefined>(`/cycles/${id}`, 'delete'),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['cycles'] });
    },
  });
};

export const useGenerateMeetings = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (cycleId: string) =>
      mutateData<{ message: string; generated: number; total: number }, undefined>(
        `/cycles/${cycleId}/generate-meetings`,
        'post'
      ),
    onSuccess: (_, cycleId) => {
      queryClient.invalidateQueries({ queryKey: ['cycles'] });
      queryClient.invalidateQueries({ queryKey: ['cycle', cycleId] });
      queryClient.invalidateQueries({ queryKey: ['cycle-meetings', cycleId] });
    },
  });
};

export const useSyncCycleProgress = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (cycleId: string) =>
      mutateData<Cycle & { synced: { completedMeetings: number; remainingMeetings: number; totalMeetings: number; meetingsInTable: number } }, undefined>(
        `/cycles/${cycleId}/sync-progress`,
        'post'
      ),
    onSuccess: (_, cycleId) => {
      queryClient.invalidateQueries({ queryKey: ['cycles'] });
      queryClient.invalidateQueries({ queryKey: ['cycle', cycleId] });
    },
  });
};

export const useBulkGenerateMeetings = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (ids: string[]) =>
      mutateData<{ message: string; totalGenerated: number; results: any[] }, { ids: string[] }>(
        '/cycles/bulk-generate-meetings',
        'post',
        { ids }
      ),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['cycles'] });
    },
  });
};

export const useSyncAllCycles = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => mutateData<{ success: boolean; synced: number }, undefined>('/cycles/sync-all', 'post', undefined),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['cycles'] });
    },
  });
};

export const useBulkUpdateCycles = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: { ids: string[]; data: Partial<Cycle> }) =>
      mutateData<{ message: string; updated: { id: string; name: string }[] }, { ids: string[]; data: Partial<Cycle> }>(
        '/cycles/bulk-update',
        'post',
        payload
      ),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['cycles'] });
    },
  });
};

// ==================== Cycle Meetings ====================
export const useCycleMeetings = (cycleId: string) => {
  return useQuery({
    queryKey: ['cycle-meetings', cycleId],
    queryFn: () => fetchData<Meeting[]>(`/cycles/${cycleId}/meetings`),
    enabled: !!cycleId,
    refetchInterval: 30000, // Auto-refresh every 30 seconds
  });
};

// ==================== Cycle Registrations ====================
export const useCycleRegistrations = (cycleId: string) => {
  return useQuery({
    queryKey: ['cycle-registrations', cycleId],
    queryFn: () => fetchData<Registration[]>(`/cycles/${cycleId}/registrations`),
    enabled: !!cycleId,
  });
};

export const useCreateRegistration = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ cycleId, data }: { cycleId: string; data: Partial<Registration> }) =>
      mutateData<Registration, Partial<Registration>>(`/cycles/${cycleId}/registrations`, 'post', data),
    onSuccess: (_, { cycleId }) => {
      queryClient.invalidateQueries({ queryKey: ['cycle-registrations', cycleId] });
      queryClient.invalidateQueries({ queryKey: ['cycle', cycleId] });
    },
  });
};

export const useUpdateRegistration = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ registrationId, cycleId, data }: { registrationId: string; cycleId: string; data: Partial<Registration> }) =>
      mutateData<Registration, Partial<Registration>>(`/registrations/${registrationId}`, 'put', data),
    onSuccess: (_, { cycleId }) => {
      queryClient.invalidateQueries({ queryKey: ['cycle-registrations', cycleId] });
      queryClient.invalidateQueries({ queryKey: ['cycle', cycleId] });
    },
  });
};

export const useDeleteRegistration = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ registrationId, cycleId }: { registrationId: string; cycleId: string }) => 
      api.delete(`/registrations/${registrationId}`),
    onSuccess: (_, { cycleId }) => {
      queryClient.invalidateQueries({ queryKey: ['cycle-registrations', cycleId] });
      queryClient.invalidateQueries({ queryKey: ['cycle', cycleId] });
    },
  });
};

// ==================== Meetings ====================
export const useMeetings = (params?: { date?: string; from?: string; to?: string; instructorId?: string; branchId?: string; cycleId?: string; status?: string; limit?: number }) => {
  const searchParams = new URLSearchParams();
  if (params?.date) searchParams.append('date', params.date);
  if (params?.from) searchParams.append('from', params.from);
  if (params?.to) searchParams.append('to', params.to);
  if (params?.instructorId) searchParams.append('instructorId', params.instructorId);
  if (params?.branchId) searchParams.append('branchId', params.branchId);
  if (params?.cycleId) searchParams.append('cycleId', params.cycleId);
  if (params?.status) searchParams.append('status', params.status);
  // The API pages at 50 by default; busy days have more (23.11.2026 had 56), so the tail of the day was silently dropped.
  searchParams.append('limit', String(params?.limit ?? 2000));
  const queryString = searchParams.toString() ? `?${searchParams.toString()}` : '';

  return useQuery({
    queryKey: ['meetings', params],
    queryFn: () => fetchData<Meeting[]>(`/meetings${queryString}`),
  });
};

export const useMeeting = (id: string | undefined) => {
  return useQuery({
    queryKey: ['meeting', id],
    queryFn: () => fetchData<Meeting>(`/meetings/${id}`),
    enabled: !!id,
  });
};

export interface CreateMeetingData {
  cycleId: string;
  instructorId: string;
  registrationId?: string;
  scheduledDate: string;
  startTime: string;
  endTime: string;
  withZoom?: boolean;
  videoProvider?: 'zoom' | 'google_meet';
  activityType?: string;
  recallBotEnabled?: boolean;
  topic?: string;
  notes?: string;
}

export const useCreateMeeting = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: CreateMeetingData) =>
      mutateData<Meeting, CreateMeetingData>('/meetings', 'post', data),
    onSuccess: (data) => {
      showOrderUsageWarning(data);
      queryClient.invalidateQueries({ queryKey: ['meetings'] });
      queryClient.invalidateQueries({ queryKey: ['cycle-meetings', data.cycleId] });
      queryClient.invalidateQueries({ queryKey: ['cycle', data.cycleId] });
      queryClient.invalidateQueries({ queryKey: ['cycles'] });
    },
  });
};

export const useUpdateMeeting = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: Partial<Meeting> }) =>
      mutateData<Meeting, Partial<Meeting>>(`/meetings/${id}`, 'put', data),
    onSuccess: (data, { id }) => {
      queryClient.invalidateQueries({ queryKey: ['meetings'] });
      queryClient.invalidateQueries({ queryKey: ['meeting', id] });
      queryClient.invalidateQueries({ queryKey: ['cycles'] });
      if (data.cycleId) {
        queryClient.invalidateQueries({ queryKey: ['cycle-meetings', data.cycleId] });
        queryClient.invalidateQueries({ queryKey: ['cycle', data.cycleId] });
      }
    },
  });
};

export const useDeleteMeeting = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      mutateData<{ success: boolean }, null>(`/meetings/${id}`, 'delete', null),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['meetings'] });
      queryClient.invalidateQueries({ queryKey: ['cycle-meetings'] });
      queryClient.invalidateQueries({ queryKey: ['cycles'] });
    },
  });
};

export const useBulkDeleteMeetings = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (ids: string[]) =>
      mutateData<{ success: boolean; deleted: number }, { ids: string[] }>('/meetings/bulk-delete', 'post', { ids }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['meetings'] });
      queryClient.invalidateQueries({ queryKey: ['cycle-meetings'] });
      queryClient.invalidateQueries({ queryKey: ['cycles'] });
    },
  });
};

export const useRecalculateMeeting = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      mutateData<Meeting, { force: boolean }>(`/meetings/${id}/recalculate`, 'post', { force: true }),
    onSuccess: (_, id) => {
      queryClient.invalidateQueries({ queryKey: ['meetings'] });
      queryClient.invalidateQueries({ queryKey: ['meeting', id] });
      queryClient.invalidateQueries({ queryKey: ['cycle-meetings'] });
    },
  });
};

export const useBulkRecalculateMeetings = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ ids, force = true }: { ids: string[]; force?: boolean }) =>
      mutateData<{ success: boolean; recalculated: number }, { ids: string[]; force: boolean }>('/meetings/bulk-recalculate', 'post', { ids, force }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['meetings'] });
      queryClient.invalidateQueries({ queryKey: ['cycle-meetings'] });
      queryClient.invalidateQueries({ queryKey: ['cycles'] });
      // Invalidate all cycle queries to refresh progress stats
      queryClient.invalidateQueries({ predicate: (query) => query.queryKey[0] === 'cycle' });
    },
  });
};

export const useBulkUpdateMeetingStatus = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ ids, status }: { ids: string[]; status: string }) =>
      mutateData<{ success: boolean; updated: number; errors?: string[] }, { ids: string[]; status: string }>(
        '/meetings/bulk-update-status',
        'post',
        { ids, status }
      ),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['meetings'] });
      queryClient.invalidateQueries({ queryKey: ['cycle-meetings'] });
      queryClient.invalidateQueries({ queryKey: ['cycles'] });
      // Invalidate all cycle queries to refresh progress stats
      queryClient.invalidateQueries({ predicate: (query) => query.queryKey[0] === 'cycle' });
    },
  });
};

export const useBulkUpdateMeetings = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ ids, data }: { ids: string[]; data: Record<string, any> }) =>
      mutateData<{ success: boolean; updated: number; errors?: string[] }, { ids: string[]; data: Record<string, any> }>(
        '/meetings/bulk-update',
        'post',
        { ids, data }
      ),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['meetings'] });
      queryClient.invalidateQueries({ queryKey: ['cycle-meetings'] });
      queryClient.invalidateQueries({ queryKey: ['cycles'] });
      queryClient.invalidateQueries({ predicate: (query) => query.queryKey[0] === 'cycle' });
    },
  });
};

// ==================== Reports ====================
export const useDailyReport = (date: string) => {
  return useQuery({
    queryKey: ['daily-report', date],
    queryFn: () => fetchData<DailySummary>(`/reports/daily?date=${date}`),
    enabled: !!date,
  });
};

export const useMonthlyReport = (month: string) => {
  return useQuery({
    queryKey: ['monthly-report', month],
    queryFn: () => fetchData<any>(`/reports/monthly?month=${month}`),
    enabled: !!month,
  });
};

// ==================== Attendance ====================
export interface AttendanceRecord {
  registrationId: string | null;
  studentId: string | null;
  studentName: string;
  customerName: string | null;
  customerPhone: string | null;
  grade: string | null;
  status: 'present' | 'absent' | 'late' | null;
  isTrial: boolean;
  notes: string | null;
  attendanceId: string | null;
}

export interface AttendanceData {
  meetingId: string;
  cycleName: string;
  scheduledDate: string;
  editable: boolean;
  attendance: AttendanceRecord[];
  stats: {
    total: number;
    present: number;
    absent: number;
    late: number;
    notMarked: number;
    trials: number;
  };
}

export interface StudentSearchResult {
  id: string;
  name: string;
  grade: string | null;
  customerName: string;
  customerPhone: string;
}

export const useMeetingAttendance = (meetingId: string | undefined) => {
  return useQuery({
    queryKey: ['attendance', meetingId],
    queryFn: () => fetchData<AttendanceData>(`/attendance/meeting/${meetingId}`),
    enabled: !!meetingId,
  });
};

export const useRecordAttendance = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      meetingId,
      data,
    }: {
      meetingId: string;
      data: {
        registrationId?: string;
        studentId?: string;
        guestName?: string;
        status: 'present' | 'absent' | 'late';
        isTrial?: boolean;
        notes?: string;
      };
    }) => mutateData<any, any>(`/attendance/meeting/${meetingId}`, 'post', data),
    onSuccess: (_, { meetingId }) => {
      queryClient.invalidateQueries({ queryKey: ['attendance', meetingId] });
    },
  });
};

export const useBulkRecordAttendance = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      meetingId,
      attendance,
    }: {
      meetingId: string;
      attendance: Array<{
        registrationId?: string;
        studentId?: string;
        guestName?: string;
        status: 'present' | 'absent' | 'late';
        isTrial?: boolean;
        notes?: string;
      }>;
    }) => mutateData<any, any>(`/attendance/meeting/${meetingId}/bulk`, 'put', { attendance }),
    onSuccess: (_, { meetingId }) => {
      queryClient.invalidateQueries({ queryKey: ['attendance', meetingId] });
    },
  });
};

export const useSearchStudentsForAttendance = (meetingId: string | undefined, search: string) => {
  return useQuery({
    queryKey: ['attendance-search', meetingId, search],
    queryFn: () =>
      fetchData<StudentSearchResult[]>(
        `/attendance/meeting/${meetingId}/search-students?search=${encodeURIComponent(search)}`
      ),
    enabled: !!meetingId && search.length >= 2,
  });
};

export const useDeleteAttendance = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => mutateData<void, void>(`/attendance/${id}`, 'delete'),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['attendance'] });
    },
  });
};

// ==================== Views ====================

export const useViewData = (
  viewId: string | null, 
  additionalFilters: Array<{ field: string; operator: string; value?: any }> = [],
  page: number = 1, 
  limit: number = 50
) => {
  return useQuery({
    queryKey: ['view-data', viewId, JSON.stringify(additionalFilters), page, limit],
    queryFn: async () => {
      const response = await api.post(`/views/${viewId}/apply?page=${page}&limit=${limit}`, {
        additionalFilters,
      });
      return response.data;
    },
    enabled: !!viewId,
  });
};

// ==================== Communication ====================

export const useSendWhatsApp = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ phone, message, customerId, customerName }: { phone: string; message: string; customerId?: string; customerName?: string }) =>
      mutateData<{ success: boolean }, { phone: string; message: string; customerId?: string; customerName?: string }>(
        '/communication/whatsapp',
        'post',
        { phone, message, customerId, customerName }
      ),
    onSuccess: (_, { customerId }) => {
      if (customerId) {
        queryClient.invalidateQueries({ queryKey: ['communication-history', customerId] });
      }
    },
  });
};

// ==================== Customer WhatsApp (Meta official channel) ====================

export interface WaMessage {
  id: string;
  conversationId: string;
  direction: 'inbound' | 'outbound';
  content: string;
  waMessageId?: string | null;
  status: string;
  isAiGenerated: boolean;
  createdAt: string;
}

export interface WaConversation {
  id: string;
  phone: string;
  contactName?: string | null;
  status: 'open' | 'pending' | 'closed';
  phoneNumberId?: string | null;
  businessPhone?: string | null;
  lastMessageAt?: string | null;
  lastMessagePreview?: string | null;
}

export interface CustomerWhatsAppThread {
  customer: { id: string; name: string; phone: string | null };
  normalizedPhone: string | null;
  conversation: WaConversation | null;
  messages: WaMessage[];
  windowOpen: boolean;
}

export interface WaTemplate {
  name: string;
  status: string;
  language: string;
  components: { type: string; text?: string; format?: string }[];
}

export const useCustomerWhatsApp = (customerId: string) => {
  return useQuery({
    queryKey: ['customer-whatsapp', customerId],
    queryFn: () => fetchData<CustomerWhatsAppThread>(`/wa/customer/${customerId}`),
    enabled: !!customerId,
  });
};

export const useWaTemplates = (phoneNumberId?: string | null) => {
  const qs = phoneNumberId ? `?phoneNumberId=${encodeURIComponent(phoneNumberId)}` : '';
  return useQuery({
    queryKey: ['wa-templates', phoneNumberId || 'default'],
    queryFn: () => fetchData<WaTemplate[]>(`/wa/templates${qs}`),
  });
};

export const useSendWaText = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ conversationId, text }: { conversationId: string; text: string; customerId: string }) =>
      mutateData<WaMessage, { conversationId: string; text: string }>('/wa/send', 'post', { conversationId, text }),
    onSuccess: (_, { customerId }) => {
      queryClient.invalidateQueries({ queryKey: ['customer-whatsapp', customerId] });
    },
  });
};

export const useSendWaTemplate = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (vars: {
      customerId: string;
      conversationId?: string;
      phone?: string;
      contactName?: string;
      templateName: string;
      language?: string;
      variables?: string[];
      previewText?: string;
      fromPhoneNumberId?: string;
    }) => {
      const { customerId, ...body } = vars;
      void customerId;
      return mutateData<WaMessage, typeof body>('/wa/send-template', 'post', body);
    },
    onSuccess: (_, { customerId }) => {
      queryClient.invalidateQueries({ queryKey: ['customer-whatsapp', customerId] });
    },
  });
};

export const useSendEmail = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ to, subject, body, customerId, customerName }: { to: string; subject: string; body: string; customerId?: string; customerName?: string }) =>
      mutateData<{ success: boolean }, { to: string; subject: string; body: string; customerId?: string; customerName?: string }>(
        '/communication/email',
        'post',
        { to, subject, body, customerId, customerName }
      ),
    onSuccess: (_, { customerId }) => {
      if (customerId) {
        queryClient.invalidateQueries({ queryKey: ['communication-history', customerId] });
      }
    },
  });
};

// ==================== Zoom ====================

interface ZoomMeeting {
  hasMeeting: boolean;
  canCreate?: boolean;
  meetingExists?: boolean;
  videoProvider?: 'zoom' | 'google_meet';
  zoomMeetingId?: string;
  zoomJoinUrl?: string;
  zoomHostKey?: string;
  zoomPassword?: string;
  zoomHostEmail?: string;
  googleMeetSpaceName?: string | null;
  googleCalendarEventId?: string | null;
}

interface ZoomCreateResponse {
  success: boolean;
  cycle: {
    id: string;
    name: string;
    videoProvider?: 'zoom' | 'google_meet';
    zoomMeetingId: string;
    zoomJoinUrl: string;
    zoomHostKey: string | null;
    zoomPassword: string;
  };
  hostUser: {
    id: string;
    email: string;
    name: string;
  };
}

export const useZoomMeeting = (cycleId: string) => {
  return useQuery({
    queryKey: ['zoom-meeting', cycleId],
    queryFn: () => fetchData<ZoomMeeting>(`/zoom/cycles/${cycleId}/meeting`),
    enabled: !!cycleId,
    refetchInterval: 30000, // Auto-refresh every 30 seconds
  });
};

export const useCreateZoomMeeting = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: string | { cycleId: string; videoProvider?: 'zoom' | 'google_meet' }) => {
      const cycleId = typeof input === 'string' ? input : input.cycleId;
      const videoProvider = typeof input === 'string' ? 'zoom' : input.videoProvider || 'zoom';
      return mutateData<ZoomCreateResponse, { videoProvider: 'zoom' | 'google_meet' }>(
        `/zoom/cycles/${cycleId}/meeting`,
        'post',
        { videoProvider }
      );
    },
    onSuccess: (_, input) => {
      const cycleId = typeof input === 'string' ? input : input.cycleId;
      queryClient.invalidateQueries({ queryKey: ['zoom-meeting', cycleId] });
      queryClient.invalidateQueries({ queryKey: ['cycle', cycleId] });
      queryClient.invalidateQueries({ queryKey: ['cycle-meetings', cycleId] });
    },
  });
};

export const useDeleteZoomMeeting = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (cycleId: string) =>
      api.delete(`/zoom/cycles/${cycleId}/meeting`),
    onSuccess: (_, cycleId) => {
      queryClient.invalidateQueries({ queryKey: ['zoom-meeting', cycleId] });
      queryClient.invalidateQueries({ queryKey: ['cycle', cycleId] });
      queryClient.invalidateQueries({ queryKey: ['cycle-meetings', cycleId] });
    },
  });
};

export interface InternalZoomRequestPayload {
  title: string;
  requesterName: string;
  date: string;
  startTime: string;
  durationMinutes: number;
  videoProvider?: 'zoom' | 'google_meet';
  notes?: string;
}

export interface InternalZoomCreateResponse {
  success: boolean;
  meeting: InternalZoomMeeting;
  hostUser: {
    id: string;
    email: string;
    name: string;
  };
}

export const useInternalZoomMeetings = (params?: { from?: string; to?: string }) => {
  const queryParams = new URLSearchParams();
  if (params?.from) queryParams.set('from', params.from);
  if (params?.to) queryParams.set('to', params.to);
  const queryString = queryParams.toString() ? `?${queryParams.toString()}` : '';

  return useQuery({
    queryKey: ['internal-zoom-meetings', params?.from || '', params?.to || ''],
    queryFn: () => fetchData<InternalZoomMeeting[]>(`/zoom/internal-meetings${queryString}`),
    refetchInterval: 30000,
  });
};

export const useCreateInternalZoomMeeting = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: InternalZoomRequestPayload) =>
      mutateData<InternalZoomCreateResponse, InternalZoomRequestPayload>('/zoom/internal-meetings', 'post', data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['internal-zoom-meetings'] });
    },
  });
};

export const useCancelInternalZoomMeeting = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete(`/zoom/internal-meetings/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['internal-zoom-meetings'] });
    },
  });
};

interface ScheduleRecallBotsResponse {
  success: boolean;
  scheduled: Array<{ meetingId: string; botId: string; joinAt?: string }>;
  skipped: Array<{ meetingId: string; reason: string }>;
}

export const useScheduleCycleRecallBots = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (cycleId: string) =>
      mutateData<ScheduleRecallBotsResponse, undefined>(`/lesson-ai/cycles/${cycleId}/recall-bots`, 'post'),
    onSuccess: (_, cycleId) => {
      queryClient.invalidateQueries({ queryKey: ['cycle', cycleId] });
      queryClient.invalidateQueries({ queryKey: ['cycle-meetings', cycleId] });
    },
  });
};

export const useScheduleMeetingRecallBot = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (meetingId: string) =>
      mutateData<{ success: boolean; botId: string; joinAt?: string; status?: string }, undefined>(
        `/lesson-ai/meetings/${meetingId}/recall-bot`,
        'post'
      ),
    onSuccess: (_, meetingId) => {
      queryClient.invalidateQueries({ queryKey: ['meetings'] });
      queryClient.invalidateQueries({ queryKey: ['meeting', meetingId] });
      queryClient.invalidateQueries({ queryKey: ['cycle-meetings'] });
    },
  });
};

export const useMeetingLessonQuiz = (meetingId?: string | null) => {
  return useQuery({
    queryKey: ['meeting-lesson-quiz', meetingId],
    queryFn: async () => {
      const response = await api.get<{ data: LessonQuiz | null }>(`/lesson-ai/meetings/${meetingId}/quiz`);
      return response.data.data;
    },
    enabled: !!meetingId,
  });
};

export const useGenerateMeetingLessonQuiz = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (meetingId: string) => {
      const response = await api.post<{ success: boolean; data: LessonQuiz | null }>(
        `/lesson-ai/meetings/${meetingId}/quiz`
      );
      return response.data.data;
    },
    onSuccess: (_, meetingId) => {
      queryClient.invalidateQueries({ queryKey: ['meeting-lesson-quiz', meetingId] });
      queryClient.invalidateQueries({ queryKey: ['meeting', meetingId] });
      queryClient.invalidateQueries({ queryKey: ['cycle-meetings'] });
    },
  });
};

export const useSendMeetingLessonQuizToParent = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (meetingId: string) => {
      const response = await api.post<{ success: boolean; data: LessonQuiz | null; messageId?: string }>(
        `/lesson-ai/meetings/${meetingId}/quiz/send-parent`
      );
      return response.data;
    },
    onSuccess: (_, meetingId) => {
      queryClient.invalidateQueries({ queryKey: ['meeting-lesson-quiz', meetingId] });
      queryClient.invalidateQueries({ queryKey: ['meeting', meetingId] });
      queryClient.invalidateQueries({ queryKey: ['cycle-meetings'] });
    },
  });
};

// ==================== Messaging ====================

export const useMessageTemplates = () => {
  return useQuery({
    queryKey: ['message-templates'],
    queryFn: () => fetchData<any[]>('/messaging/templates'),
  });
};

export const useSendMessage = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: {
      instructorId: string;
      channel: 'whatsapp' | 'email';
      templateId?: string;
      customMessage?: string;
      customSubject?: string;
      meetingId?: string;
    }) => mutateData<{ success: boolean; messageId?: string }, typeof data>('/messaging/send', 'post', data),
    onSuccess: (_, { instructorId }) => {
      queryClient.invalidateQueries({ queryKey: ['message-logs', instructorId] });
    },
  });
};

export const useBulkSendMessage = () => {
  return useMutation({
    mutationFn: (data: {
      instructorIds: string[];
      channel: 'whatsapp' | 'email';
      templateId: string;
      customMessage?: string;
    }) => mutateData<{ sent: number; failed: number; errors: string[] }, typeof data>('/messaging/bulk-send', 'post', data),
  });
};

export const useMessageLogs = (instructorId?: string) => {
  return useQuery({
    queryKey: ['message-logs', instructorId],
    queryFn: () => fetchData<any[]>(instructorId ? `/messaging/logs/${instructorId}` : '/messaging/logs'),
    enabled: true,
  });
};

export const useInstructorMeetings = (instructorId: string | undefined, date: string) => {
  return useQuery({
    queryKey: ['instructor-meetings', instructorId, date],
    queryFn: () => fetchData<any[]>(`/meetings?instructorId=${instructorId}&date=${date}`),
    enabled: !!instructorId,
  });
};

// ==================== Forecast ====================

interface MonthlyData {
  month: string;
  monthName: string;
  revenue: number;
  instructorPayments: number;
  cycleExpenses: number;
  meetingExpenses: number;
  fixedInstructorAdditions?: number;
  companyFixedCosts?: number;
  fixedCostItems?: { label: string; amount: number; source: 'instructor_addition' | 'company' }[];
  totalExpenses: number;
  profit: number;
  meetingCount: number;
  isHistorical: boolean;
  isPartial?: boolean;
  completedCount?: number;
  scheduledCount?: number;
  /** Net revenue from draft institutional orders (forecast months) + tentative cycles' meetings; not part of revenue/profit. */
  tentativeRevenue?: number;
  profitIncludingTentative?: number;
}

export interface TentativeOrderSummary {
  id: string;
  name: string;
  orderNumber: string | null;
  branchName: string | null;
  total: number;
  monthsCovered: string[];
  unscheduled: boolean;
}

/** A tentative (unconfirmed) cycle whose meetings feed tentativeRevenue. */
export interface TentativeCycleSummary {
  id: string;
  name: string;
  branchName: string | null;
  total: number;
  meetingCount: number;
  monthsCovered: string[];
}

interface ExpensePattern {
  cycleId: string;
  cycleName: string;
  type: string;
  description: string | null;
  avgAmount: number;
  frequency: number;
  months: string[];
}

interface ForecastSummary {
  avgMonthlyRevenue: number;
  avgMonthlyExpenses: number;
  avgMonthlyProfit: number;
  revenueStdDev: number;
  expensesStdDev: number;
  profitStdDev: number;
  forecastConfidence: number;
  tentativeTotal?: number;
  tentativeUnscheduledTotal?: number;
  tentativeCyclesTotal?: number;
}

interface ForecastResult {
  historical: MonthlyData[];
  forecast: MonthlyData[];
  patterns: ExpensePattern[];
  summary: ForecastSummary;
  tentativeOrders?: TentativeOrderSummary[];
  tentativeCycles?: TentativeCycleSummary[];
}

// ==================== Company fixed costs ====================

export interface CompanyFixedCost {
  id: string;
  name: string;
  category: string;
  amount: number;
  startMonth: string; // YYYY-MM
  endMonth: string | null;
  monthOverrides: Record<string, number> | null;
  notes: string | null;
}

export type CompanyFixedCostInput = Partial<Omit<CompanyFixedCost, 'id' | 'category'>>;

export const useCompanyFixedCosts = () =>
  useQuery({
    queryKey: ['companyFixedCosts'],
    queryFn: () => fetchData<CompanyFixedCost[]>('/company-fixed-costs'),
  });

const invalidateFixedCosts = (queryClient: ReturnType<typeof useQueryClient>) => {
  queryClient.invalidateQueries({ queryKey: ['companyFixedCosts'] });
  queryClient.invalidateQueries({ queryKey: ['forecast'] });
  queryClient.invalidateQueries({ queryKey: ['morningFinancials'] });
};

export const useSaveCompanyFixedCost = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, data }: { id?: string; data: CompanyFixedCostInput }) => {
      const res = id
        ? await api.put<CompanyFixedCost>(`/company-fixed-costs/${id}`, data)
        : await api.post<CompanyFixedCost>('/company-fixed-costs', data);
      return res.data;
    },
    onSuccess: () => invalidateFixedCosts(queryClient),
  });
};

export const useDeleteCompanyFixedCost = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      await api.delete(`/company-fixed-costs/${id}`);
    },
    onSuccess: () => invalidateFixedCosts(queryClient),
  });
};

// ─── Company expenses (Morning expense mirror, admin only) ─────────────────────

export interface CompanyExpense {
  id: string;
  morningId: string;
  status: number | null; // Morning: 10 = אושרה לדוח (approved, not yet reported), 20 = דווחה (reported)
  documentType: string | null;
  number: string | null;
  date: string | null; // YYYY-MM-DD
  reportingDate: string | null;
  month: string | null; // YYYY-MM bucket (reporting month, else doc date)
  amount: number; // gross incl. VAT, ILS
  amountExcludeVat: number | null;
  vat: number | null;
  currency: string | null;
  originalAmount: number | null; // gross in the doc's own currency (foreign docs)
  isDraft: boolean; // uploaded to Morning, not yet approved
  activityMonthOverride?: string | null; // CRM-only "YYYY-MM" activity month for freelancer invoices
  description: string | null;
  supplierId: string | null;
  supplierName: string | null;
  /** Linked freelancer instructor's name, when it differs from the supplier name. */
  freelancerName?: string | null;
  categoryId: string | null;
  categoryTitle: string | null;
  url: string | null;
  active: boolean;
}

interface ExpenseTotals { gross: number; net: number; count: number }

/** Other expenses (reporting month) + freelancer pay per salary report (activity month). */
export interface ExpenseMonthOverview {
  gross: number;
  other: ExpenseTotals;
  freelancerExpected: number;
  freelancerInvoicedNet: number;
  freelancerInvoicedGross: number;
  freelancerInvoicedCount: number;
}

export interface CompanyExpenseSummary {
  currentMonth: string;
  /** gross/net/count + legacy freelancerGross/Net = by reporting month; freelancerExpected/Invoiced* = by activity month. */
  months: Array<{
    month: string;
    freelancerGross: number;
    freelancerNet: number;
    otherGross: number;
    otherNet: number;
    freelancerExpected: number;
    freelancerInvoicedNet: number;
    freelancerInvoicedGross: number;
    freelancerInvoicedCount: number;
  } & ExpenseTotals>;
  kpis: {
    thisMonth: ExpenseTotals;
    thisMonthFreelancers: ExpenseTotals;
    thisMonthOther: ExpenseTotals;
    lastMonth: ExpenseTotals;
    threeMonthAvg: { gross: number; net: number };
    thisMonthOverview: ExpenseMonthOverview;
    lastMonthOverview: ExpenseMonthOverview;
    threeMonthAvgOverview: { gross: number };
    pendingCount: number;
    pendingGross: number;
  };
  byCategory: Array<{ category: string } & ExpenseTotals>;
  topSuppliers: Array<{ supplierName: string; supplierId: string | null; freelancerName?: string | null } & ExpenseTotals>;
  pending: CompanyExpense[];
  lastSyncedAt: string | null;
  syncRunning: boolean;
  morningConfigured: boolean;
  filters: { suppliers: string[]; categories: string[] };
}

export interface CompanyExpenseFilters {
  from?: string;
  to?: string;
  supplier?: string;
  category?: string;
  status?: string;
  search?: string;
  kind?: 'freelancer' | 'other';
  page?: number;
  limit?: number;
}

export interface CompanyExpenseListResult {
  data: CompanyExpense[];
  totals: { gross: number; net: number };
  pagination: PaginationMeta;
}

export type RecurringExpenseStatus = 'suggested' | 'active' | 'ignored';

export type SupplierCadence = 'monthly' | 'yearly' | 'usage';
export type SupplierInvoiceSource = 'email' | 'portal' | 'freelancer' | 'other';

export interface RecurringExpense {
  id: string;
  supplierId: string | null;
  supplierName: string;
  label: string;
  expectedDayOfMonth: number;
  expectedAmount: number | null;
  tolerancePct: number | null;
  cadence: SupplierCadence;
  expectedMonth: number | null;
  aliases: string[];
  invoiceSource: SupplierInvoiceSource;
  portalUrl: string | null;
  instructions: string | null;
  owner: string | null;
  emailMailbox: string | null;
  emailFrom: string | null;
  emailSubject: string | null;
  categoryTitle: string | null;
  status: RecurringExpenseStatus;
  source: 'auto' | 'manual';
  notes: string | null;
  /** Linked freelancer instructor's name (read-only), when it differs from the supplier name. */
  freelancerName?: string | null;
}

export type RecurringExpenseInput = Partial<Omit<RecurringExpense, 'id' | 'source' | 'freelancerName'>>;

export type SupplierGridCellState = 'approved' | 'pending' | 'draft' | 'missing' | 'not_due' | 'not_expected';

export interface SupplierGridCell {
  state: SupplierGridCellState;
  count: number;
  gross: number;
  expenseIds: string[];
}

export interface SupplierGrid {
  months: string[];
  suppliers: Array<RecurringExpense & { cells: Record<string, SupplierGridCell> }>;
}

export interface ExpenseUploadResult {
  fileName: string;
  size: number;
  status: 'uploaded' | 'duplicate' | 'failed';
  error?: string;
  uploadId?: string;
}

export interface ExpenseUploadResponse {
  results: ExpenseUploadResult[];
  summary: { uploaded: number; duplicate: number; failed: number };
  syncScheduled: boolean;
}

export interface MissingRecurringExpense {
  id: string;
  label: string;
  supplierName: string;
  month: string;
  expectedDayOfMonth: number;
  expectedAmount: number | null;
  tolerancePct: number | null;
  daysOverdue: number;
}

export const useCompanyExpenseSummary = () =>
  useQuery({
    queryKey: ['companyExpenses', 'summary'],
    queryFn: async () => (await api.get<CompanyExpenseSummary>('/company-expenses/summary')).data,
  });

export const useCompanyExpenses = (filters: CompanyExpenseFilters) =>
  useQuery({
    queryKey: ['companyExpenses', 'list', filters],
    queryFn: async () => {
      const params = Object.fromEntries(Object.entries(filters).filter(([, v]) => v !== undefined && v !== ''));
      return (await api.get<CompanyExpenseListResult>('/company-expenses', { params })).data;
    },
  });

export const useRecurringExpenses = () =>
  useQuery({
    queryKey: ['companyExpenses', 'recurring'],
    queryFn: async () => (await api.get<RecurringExpense[]>('/company-expenses/recurring')).data,
  });

export const useMissingRecurringExpenses = () =>
  useQuery({
    queryKey: ['companyExpenses', 'missing'],
    queryFn: async () => (await api.get<MissingRecurringExpense[]>('/company-expenses/recurring/missing')).data,
  });

export const useSyncCompanyExpenses = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (full: boolean = false) =>
      (await api.post<{ fetched: number; created: number; updated: number; newRecurringSuggestions: number }>('/company-expenses/sync', { full })).data,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['companyExpenses'] }),
  });
};

export const useDetectRecurringExpenses = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => (await api.post<{ candidates: number; created: number }>('/company-expenses/recurring/detect')).data,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['companyExpenses'] }),
  });
};

export const useSaveRecurringExpense = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, data }: { id?: string; data: RecurringExpenseInput }) => {
      const res = id
        ? await api.put<RecurringExpense>(`/company-expenses/recurring/${id}`, data)
        : await api.post<RecurringExpense>('/company-expenses/recurring', data);
      return res.data;
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['companyExpenses'] }),
  });
};

export const useSupplierGrid = (months = 6, includeSuggested = false) =>
  useQuery({
    queryKey: ['companyExpenses', 'supplierGrid', months, includeSuggested],
    queryFn: async () =>
      (await api.get<SupplierGrid>('/company-expenses/suppliers/grid', {
        params: { months, ...(includeSuggested && { includeSuggested: 'true' }) },
      })).data,
  });

export const useUploadExpenseInvoices = () =>
  useMutation({
    mutationFn: async ({ files, recurringExpenseId }: { files: File[]; recurringExpenseId?: string }) => {
      const formData = new FormData();
      if (recurringExpenseId) formData.append('recurringExpenseId', recurringExpenseId);
      files.forEach((f) => formData.append('files', f));
      const res = await api.post<ExpenseUploadResponse>('/company-expenses/upload', formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
        timeout: 180_000,
      });
      return res.data;
    },
  });

// ─── Freelancer pay (שכר פרילנסרים) ─────────────────────────────────────────────

export type FreelancerReconciliationStatus = 'match' | 'mismatch' | 'missing_invoice' | 'no_activity';

export interface FreelancerReconciliationRow {
  instructorId: string;
  name: string;
  isActive: boolean;
  linked: boolean;
  suppliers: string[];
  expected: { meetings: number; hours: number; payment: number; expenses: number; fixedAdditions: number; grandTotal: number };
  invoiced: { net: number; gross: number; count: number; hasDrafts: boolean };
  diff: number; // invoiced (matched amount — net or gross; net when neither) − expected grandTotal
  matchedOn: 'net' | 'gross' | null;
  status: FreelancerReconciliationStatus;
  expenses: Array<CompanyExpense & { activityMonth: string | null }>;
}

export interface FreelancerReconciliation {
  month: string;
  rows: FreelancerReconciliationRow[];
  totals: { expected: number; invoicedNet: number; invoicedGross: number; diff: number; problems: number };
}

export interface FreelancerLinkSuggestion {
  supplierId: string | null;
  supplierName: string;
  docCount: number;
  gross: number;
  net: number;
  lastDate: string | null;
  candidates: Array<{ instructorId: string; name: string; score: number; reasons: string[] }>;
}

export interface FreelancerLink {
  id: string;
  instructorId: string;
  instructorName: string | null;
  supplierId: string | null;
  supplierName: string;
  createdBy: string | null;
  createdAt: string;
}

export const useFreelancerReconciliation = (month: string) =>
  useQuery({
    queryKey: ['companyExpenses', 'freelancers', 'reconciliation', month],
    queryFn: async () =>
      (await api.get<FreelancerReconciliation>('/company-expenses/freelancers/reconciliation', { params: { month } })).data,
  });

export const useFreelancerSuggestions = () =>
  useQuery({
    queryKey: ['companyExpenses', 'freelancers', 'suggestions'],
    queryFn: async () =>
      (await api.get<{ suggestions: FreelancerLinkSuggestion[]; instructors: Array<{ id: string; name: string; isActive: boolean }> }>(
        '/company-expenses/freelancers/suggestions',
      )).data,
  });

export const useFreelancerLinks = () =>
  useQuery({
    queryKey: ['companyExpenses', 'freelancers', 'links'],
    queryFn: async () => (await api.get<FreelancerLink[]>('/company-expenses/freelancers/links')).data,
  });

export const useCreateFreelancerLink = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (data: { instructorId: string; supplierId?: string | null; supplierName: string }) =>
      (await api.post<FreelancerLink>('/company-expenses/freelancers/links', data)).data,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['companyExpenses'] }),
  });
};

export const useDeleteFreelancerLink = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => { await api.delete(`/company-expenses/freelancers/links/${id}`); },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['companyExpenses'] }),
  });
};

export const useSetExpenseActivityMonth = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, activityMonth }: { id: string; activityMonth: string | null }) =>
      (await api.put<CompanyExpense>(`/company-expenses/${id}/activity-month`, { activityMonth })).data,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['companyExpenses'] }),
  });
};

export const useForecast = (historicalMonths = 6, forecastMonths = 3) => {
  return useQuery({
    queryKey: ['forecast', historicalMonths, forecastMonths],
    queryFn: () => fetchData<ForecastResult>(`/forecast?historicalMonths=${historicalMonths}&forecastMonths=${forecastMonths}`),
  });
};

interface MorningMonthData {
  month: string;
  monthName: string;
  income: number;
  morningExpenses: number;
  instructorPayments: number;
  globalSalaries: number;
  expenses: number;
  profit: number;
  docCount: number;
}

export interface MorningFinancialsResult {
  months: MorningMonthData[];
  hasExpenses: boolean;
  globalEmployees?: { name: string; amount: number }[];
}

export const useMorningFinancials = (range: number | 'ytd' = 12) => {
  const qs = range === 'ytd' ? 'mode=ytd' : `months=${range}`;
  return useQuery({
    queryKey: ['morningFinancials', range],
    queryFn: () => fetchData<MorningFinancialsResult>(`/morning/financials?${qs}`),
  });
};

export type FinancialDetailCategory = 'income' | 'morningExpenses' | 'instructorPayments' | 'globalSalaries';

export interface FinancialDetailItem {
  date?: string;
  reportingDate?: string;
  type?: number;
  number?: string;
  name?: string;
  description?: string;
  instructorName?: string;
  cycleName?: string;
  status?: string;
  amount: number;
  url?: string | null;
}

export const useMorningFinancialsDetails = (
  month: string | null,
  category: FinancialDetailCategory | null,
) => {
  return useQuery({
    queryKey: ['morningFinancialsDetails', month, category],
    queryFn: () => fetchData<{ items: FinancialDetailItem[] }>(
      `/morning/financials/details?month=${month}&category=${category}`,
    ),
    enabled: !!month && !!category,
  });
};

export interface PayingBodyReconciliationRow {
  payingBodyId: string;
  payingBodyName: string;
  taxId: string | null;
  isComplete: boolean;
  morningClientId: string | null;
  shouldBillTotal: number;
  issuedTotal: number;
  paidTotal: number;
  monthly: { month: string; shouldBill: number; issued: number; paid: number }[];
}

export interface OrderWithoutPayingBody {
  orderId: string;
  orderName: string | null;
  orderNumber: string | null;
  status: string;
  branchName: string | null;
  legacyPayingBody: string | null;
  activeCycles: string[];
}

export interface PayingBodyReconciliationResult {
  months: string[];
  payingBodies: PayingBodyReconciliationRow[];
  ordersWithoutPayingBody: OrderWithoutPayingBody[];
}

export const usePayingBodyReconciliation = (range: number | 'ytd' = 'ytd') => {
  const qs = range === 'ytd' ? 'mode=ytd' : `months=${range}`;
  return useQuery({
    queryKey: ['payingBodyReconciliation', range],
    queryFn: () => fetchData<PayingBodyReconciliationResult>(`/morning/paying-body-reconciliation?${qs}`),
  });
};

export const useCycleForecast = (cycleId: string, forecastMonths = 3) => {
  return useQuery({
    queryKey: ['cycle-forecast', cycleId, forecastMonths],
    queryFn: () => fetchData<any>(`/forecast/cycle/${cycleId}?forecastMonths=${forecastMonths}`),
    enabled: !!cycleId,
  });
};

// ==================== Meeting Change Requests ====================
export interface MeetingChangeRequest {
  id: string;
  meetingId: string;
  instructorId: string;
  type: 'cancel' | 'postpone' | 'replacement';
  reason: string | null;
  status: 'pending' | 'approved' | 'rejected';
  reviewedBy: string | null;
  reviewedAt: string | null;
  reviewNotes: string | null;
  createdAt: string;
  updatedAt: string;
  meeting?: Meeting;
  instructor?: Instructor;
}

export const useMeetingChangeRequests = (params?: { meetingId?: string; status?: string }) => {
  const queryParams = new URLSearchParams();
  if (params?.meetingId) queryParams.append('meetingId', params.meetingId);
  if (params?.status) queryParams.append('status', params.status);
  const qs = queryParams.toString() ? `?${queryParams.toString()}` : '';
  return useQuery({
    queryKey: ['meeting-change-requests', params?.meetingId, params?.status],
    queryFn: () => fetchData<MeetingChangeRequest[]>(`/meeting-requests${qs}`),
  });
};

export const useCreateMeetingChangeRequest = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: { meetingId: string; type: string; reason: string }) =>
      mutateData<MeetingChangeRequest, typeof data>('/meeting-requests', 'post', data),
    onSuccess: (_, { meetingId }) => {
      queryClient.invalidateQueries({ queryKey: ['meeting-change-requests'] });
      queryClient.invalidateQueries({ queryKey: ['meeting', meetingId] });
    },
  });
};

export const useApproveMeetingChangeRequest = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      mutateData<MeetingChangeRequest, undefined>(`/meeting-requests/${id}/approve`, 'put'),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['meeting-change-requests'] });
      queryClient.invalidateQueries({ queryKey: ['meetings'] });
    },
  });
};

export const useRejectMeetingChangeRequest = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      mutateData<MeetingChangeRequest, undefined>(`/meeting-requests/${id}/reject`, 'put'),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['meeting-change-requests'] });
    },
  });
};

// ===== System Users (Admin/Manager management) =====

export const useSystemUsers = () => {
  return useQuery({
    queryKey: ['system-users'],
    queryFn: () => fetchData<User[]>('/system-users'),
  });
};

export const useCreateSystemUser = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: { email: string; name: string; phone?: string; role: 'admin' | 'manager' | 'sales' | 'operations' | 'operations_control' | 'operations_manager' | 'viewer'; password?: string; hourlyRate?: number | null; city?: string | null; bankName?: string | null; bankBranch?: string | null; accountNumber?: string | null }) =>
      mutateData<User & { inviteUrl: string }, typeof data>('/system-users', 'post', data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['system-users'] });
    },
  });
};

export const useUpdateSystemUser = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: { name?: string; phone?: string; role?: 'admin' | 'manager' | 'sales' | 'operations' | 'operations_control' | 'operations_manager' | 'viewer'; isActive?: boolean; hourlyRate?: number | null; city?: string | null; bankName?: string | null; bankBranch?: string | null; accountNumber?: string | null } }) =>
      mutateData<User, typeof data>(`/system-users/${id}`, 'put', data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['system-users'] });
    },
  });
};

export const useResetSystemUserPassword = () => {
  return useMutation({
    mutationFn: (id: string) =>
      mutateData<{ resetUrl: string; expiresAt: string; user: { id: string; name: string; email: string; phone?: string | null } }, undefined>(
        `/system-users/${id}/reset-password`,
        'post'
      ),
  });
};

export const useDeleteSystemUser = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      mutateData<void, undefined>(`/system-users/${id}`, 'delete'),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['system-users'] });
    },
  });
};

// ===== Tasks =====

export interface TaskFilters {
  status?: TaskStatus | '';
  priority?: TaskPriority | '';
  assigneeId?: string;
  createdById?: string;
  search?: string;
  dueFrom?: string;
  dueTo?: string;
}

export type TaskPayload = {
  title: string;
  description?: string | null;
  status?: TaskStatus;
  priority?: TaskPriority;
  dueDate?: string | null;
  assigneeId?: string | null;
  completionSummary?: string | null;
  completionDetails?: string | null;
  completionLink?: string | null;
  requiresCompletionLink?: boolean;
};

const taskQueryString = (filters?: TaskFilters) => {
  const params = new URLSearchParams();
  Object.entries(filters || {}).forEach(([key, value]) => {
    if (value) params.append(key, value);
  });
  const qs = params.toString();
  return qs ? `?${qs}` : '';
};

export const useTasks = (filters?: TaskFilters) => {
  return useQuery({
    queryKey: ['tasks', filters],
    queryFn: () => fetchData<Task[]>(`/tasks${taskQueryString(filters)}`),
  });
};

export const useTaskUsers = () => {
  return useQuery({
    queryKey: ['task-users'],
    queryFn: () => fetchData<TaskUser[]>('/tasks/users'),
  });
};

export const useCreateTask = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: TaskPayload) => mutateData<Task, TaskPayload>('/tasks', 'post', data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['tasks'] });
    },
  });
};

export const useUpdateTask = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: Partial<TaskPayload> }) =>
      mutateData<Task, Partial<TaskPayload>>(`/tasks/${id}`, 'patch', data),
    onSuccess: (_, { id }) => {
      queryClient.invalidateQueries({ queryKey: ['tasks'] });
      queryClient.invalidateQueries({ queryKey: ['task', id] });
    },
  });
};

export const useDeleteTask = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => mutateData<void, undefined>(`/tasks/${id}`, 'delete'),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['tasks'] });
    },
  });
};

// ===================
// FILE ATTACHMENTS
// ===================

export interface FileAttachment {
  id: string;
  entityType: string;
  entityId: string;
  fileName: string;
  originalName: string;
  mimeType: string;
  fileSize: number;
  filePath: string;
  label?: string | null;
  uploadedById?: string | null;
  createdAt: string;
  uploadedBy?: { id: string; name: string } | null;
}

export const uploadFileAttachment = async (
  entityType: string,
  entityId: string,
  { file, label }: { file: File; label?: string }
) => {
  const formData = new FormData();
  formData.append('file', file);
  if (label) formData.append('label', label);
  const res = await api.post<FileAttachment>(`/files/${entityType}/${entityId}`, formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
  return res.data;
};

export const useFileAttachments = (entityType: string, entityId: string | undefined) => {
  return useQuery({
    queryKey: ['files', entityType, entityId],
    queryFn: () => fetchData<FileAttachment[]>(`/files/${entityType}/${entityId}`),
    enabled: !!entityId,
  });
};

export const useUploadFile = (entityType: string, entityId: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: { file: File; label?: string }) => uploadFileAttachment(entityType, entityId, payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['files', entityType, entityId] });
    },
  });
};

export const useDeleteFile = (entityType: string, entityId: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete(`/files/${id}`).then(r => r.data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['files', entityType, entityId] });
    },
  });
};

export const useUpdateFileLabel = (entityType: string, entityId: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, label }: { id: string; label: string }) =>
      api.patch<FileAttachment>(`/files/${id}`, { label }).then(r => r.data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['files', entityType, entityId] });
    },
  });
};

// ==================== Institutional Orders ====================
export interface InstitutionalOrderData {
  branchId?: string | null;
  orderName?: string | null;
  orderNumber?: string | null;
  orderDate?: string | null;
  startDate?: string | null;
  endDate?: string | null;
  pricePerMeeting?: number | null;
  estimatedMeetings?: number | null;
  estimatedTotal?: number | null;
  contactName?: string | null;
  contactPhone?: string | null;
  contactEmail?: string | null;
  status?: 'draft' | 'active' | 'completed' | 'cancelled';
  fireberryStatus?: string | null;
  notes?: string | null;
  totalAmount?: number | null;
  invoiceNumber?: string | null;
  invoiceLink?: string | null;
  paymentStatus?: 'unpaid' | 'partial' | 'paid' | 'refunded' | null;
  paidAmount?: number | null;
  payingBody?: string | null;
  payingBodyId?: string | null;
  taxId?: string | null;
  paymentTermsDays?: number;
  followUpDate?: string | null;
  salesperson?: string | null;
  orderType?: string | null;
  createdBy?: string | null;
  billingMode?: 'per_meeting' | 'monthly_fixed';
  monthlyAmounts?: Record<string, number> | null;
  monthlyAmountsIncludeVat?: boolean;
}

export const useInstitutionalOrders = (params?: { status?: string; page?: number; limit?: number; withCycles?: boolean; withRelevantCycles?: boolean; search?: string }) => {
  const queryString = new URLSearchParams();
  if (params?.status) queryString.set('status', params.status);
  if (params?.page) queryString.set('page', String(params.page));
  if (params?.withCycles) queryString.set('withCycles', 'true');
  if (params?.withRelevantCycles) queryString.set('withRelevantCycles', 'true');
  if (params?.search) queryString.set('search', params.search);
  queryString.set('limit', String(params?.limit || 50));
  return useQuery({
    queryKey: ['institutional-orders', params],
    queryFn: () => fetchDataWithPagination<any[]>(`/institutional-orders?${queryString}`),
  });
};

export const useInstitutionalOrderById = (id: string | null) =>
  useQuery({
    queryKey: ['institutional-order', id],
    queryFn: () => fetchData<any>(`/institutional-orders/${id}`),
    enabled: !!id,
  });

export const useCreateInstitutionalOrder = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: InstitutionalOrderData) =>
      mutateData<any, InstitutionalOrderData>('/institutional-orders', 'post', data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['institutional-orders'] });
    },
  });
};

export const useUpdateInstitutionalOrder = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: Partial<InstitutionalOrderData> }) =>
      mutateData<any, Partial<InstitutionalOrderData>>(`/institutional-orders/${id}`, 'put', data),
    onSuccess: (_res, { id }) => {
      queryClient.invalidateQueries({ queryKey: ['institutional-orders'] });
      queryClient.invalidateQueries({ queryKey: ['institutional-order', id] });
    },
  });
};

export const useDeleteInstitutionalOrder = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete(`/institutional-orders/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['institutional-orders'] });
    },
  });
};

// ==================== Quotes (delete hook) ====================
export const useDeleteQuote = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete(`/quotes/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['quotes'] });
    },
  });
};

// ==================== Payments ====================
export const usePaymentsToday = () => {
  return useQuery({
    queryKey: ['payments-today'],
    queryFn: async () => {
      const res = await api.get('/payments/today');
      return res.data as { date: string; total: number; count: number; payments: any[] };
    },
    refetchInterval: 60000, // refresh every minute
  });
};

// ==================== Open Banking ====================

export interface BankAccount {
  id: string;
  externalId: string;
  brand: string;
  currency: string;
  iban: string | null;
  accountName: string | null;
  closingBooked: number | null;
  interimAvailable: number | null;
  forwardAvailable: number | null;
  creditLimit: number | null;
  balanceDate: string | null;
  lastSyncAt: string | null;
  consentStatus: string | null;
}

export interface BankTransaction {
  id: string;
  externalId: string;
  amount: number;
  type: 'credit' | 'debt';
  currency: string;
  bookingStatus: string;
  status: number;
  classification: number | null;
  valueDate: string;
  bookingDate: string | null;
  description: string | null;
  counterpartyName: string | null;
  counterpartyIban: string | null;
  documentId: string | null;
  billingPeriodId: string | null;
  matchConfidence: string | null;
  bankAccount: { brand: string; iban: string | null };
  billingPeriod: {
    id: string;
    morningDocNumber: number | null;
    totalAmount: number;
    monthStart: string;
    institutionalOrder: { orderName: string };
  } | null;
}

export interface OpenBankingSummary {
  accounts: Array<{ id: string; brand: string; closingBooked: number | null; lastSyncAt: string | null }>;
  txCount: number;
  unmatchedCredit: number;
  matchedCredit: number;
}

export interface ReconciliationResult {
  scanned: number;
  matched: number;
  suggestions: Array<{
    transactionId: string;
    billingPeriodId: string;
    orderName: string;
    confidence: string;
  }>;
}

export const useOpenBankingSummary = () =>
  useQuery({
    queryKey: ['open-banking', 'summary'],
    queryFn: async () => (await api.get('/open-banking/summary')).data as OpenBankingSummary,
    refetchInterval: 300_000,
  });

export const useOpenBankingAccounts = () =>
  useQuery({
    queryKey: ['open-banking', 'accounts'],
    queryFn: async () => (await api.get('/open-banking/accounts')).data as BankAccount[],
  });

export const useOpenBankingTransactions = (filters: Record<string, string | undefined>) =>
  useQuery({
    queryKey: ['open-banking', 'transactions', filters],
    queryFn: async () => {
      const params = Object.fromEntries(Object.entries(filters).filter(([, v]) => v != null));
      const res = await api.get('/open-banking/transactions', { params });
      return res.data as { rows: BankTransaction[]; total: number; page: number; pageSize: number; pages: number };
    },
    placeholderData: keepPreviousData,
  });

export const useOpenBankingReconciliation = (enabled: boolean) =>
  useQuery({
    queryKey: ['open-banking', 'reconciliation'],
    queryFn: async () => (await api.get('/open-banking/reconciliation')).data as ReconciliationResult,
    enabled,
  });

export const useApplyOpenBankingSuggestions = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (suggestions: Array<{ transactionId: string; billingPeriodId: string }>) =>
      api.post('/open-banking/apply-suggestions', { suggestions }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['open-banking'] });
    },
  });
};

export const useManualMatch = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: { transactionId: string; billingPeriodId: string }) =>
      api.post('/open-banking/match', data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['open-banking'] });
    },
  });
};

// Re-export api for direct use in components
export { api };
