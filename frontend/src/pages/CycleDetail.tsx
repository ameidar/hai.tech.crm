import BillingUnitsFields, { billingUnitsFromCycle, billingUnitsPayload, emptyBillingUnits } from '../components/BillingUnitsFields';
import { useState, useMemo, useEffect } from 'react';
import { useParams, Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import {
  ArrowRight,
  Calendar,
  Clock,
  Users,
  Building2,
  UserCheck,
  BookOpen,
  CheckCircle,
  XCircle,
  AlertCircle,
  Plus,
  Edit,
  CreditCard,
  RefreshCcw,
  ExternalLink,
  User,
  Phone,
  Mail,
  ClipboardList,
  Trash2,
  Video,
  Copy,
  Link as LinkIcon,
  Key,
  Lock,
  Receipt,
  CalendarX,
  FileText,
  Download,
  MessageCircle,
} from 'lucide-react';
import MeetingExpenses from '../components/MeetingExpenses';
import MeetingsExportModal from '../components/MeetingsExportModal';
import {
  useCycle,
  useCycleMeetings,
  useCycleRegistrations,
  useUpdateMeeting,
  useBulkDeleteMeetings,
  useBulkRecalculateMeetings,
  useRecalculateMeeting,
  useUpdateCycle,
  useStudents,
  useInstructors,
  useCourses,
  useBranches,
  useCreateRegistration,
  useUpdateRegistration,
  useDeleteRegistration,
  useZoomMeeting,
  useCreateZoomMeeting,
  useDeleteZoomMeeting,
  useScheduleCycleRecallBots,
  useScheduleMeetingRecallBot,
  useMeetingLessonQuiz,
  useGenerateMeetingLessonQuiz,
  useSendMeetingLessonQuizToParent,
  useGenerateMeetings,
  useSyncCycleProgress,
  useCreateMeeting,
  useInstitutionalOrders,
  api,
} from '../hooks/useApi';
import PageHeader from '../components/ui/PageHeader';
import Loading from '../components/ui/Loading';
import EmptyState from '../components/ui/EmptyState';
import Modal from '../components/ui/Modal';
import AttendanceModal from '../components/AttendanceModal';
import CycleExpenses from '../components/CycleExpenses';
import { useCycleExpenses } from '../hooks/useExpenses';
import type { CycleExpense } from '../hooks/useExpenses';
import {
  cycleStatusHebrew,
  cycleTypeHebrew,
  dayOfWeekHebrew,
  meetingStatusHebrew,
  studentGenderHebrew,
  TENTATIVE_BADGE_CLASS,
} from '../types';
import type { Meeting, MeetingStatus, MeetingNature, Registration, RegistrationStatus, PaymentStatus, PaymentMethod, ActivityType, Cycle, Course, Branch, Instructor, CycleStatus, CycleType, DayOfWeek, InstructorPaymentMode, StudentGender } from '../types';
import { paymentStatusHebrew, paymentStatusBadgeClass, activityTypeHebrew, meetingNatureHebrew } from '../types';
import { exportCycleMeetingsToExcel } from '../utils/meetingsExcel';

// Add Student Modal with search + create new
function AddStudentModal({
  isOpen,
  onClose,
  registeredStudentIds,
  onSelectStudent,
  isLoading,
  cycleId,
}: {
  isOpen: boolean;
  onClose: () => void;
  registeredStudentIds: string[];
  onSelectStudent: (studentId: string) => void;
  isLoading: boolean;
  cycleId: string;
}) {
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newCustomerName, setNewCustomerName] = useState('');
  const [newCustomerPhone, setNewCustomerPhone] = useState('');
  const [newCustomerEmail, setNewCustomerEmail] = useState('');
  const [newStudentName, setNewStudentName] = useState('');
  const [newStudentGender, setNewStudentGender] = useState<StudentGender>('unknown');
  const [newStudentGrade, setNewStudentGrade] = useState('');
  const [creating, setCreating] = useState(false);

  // Debounce the search term to avoid a request on every keystroke
  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search.trim()), 300);
    return () => clearTimeout(t);
  }, [search]);

  // Server-side search: the CRM has thousands of students, so we cannot load
  // them all into the client. Query the backend by name/customer/phone instead.
  const { data: searchResults, isFetching: isSearching } = useStudents(
    undefined,
    100,
    debouncedSearch,
    isOpen
  );

  const registeredSet = useMemo(
    () => new Set(registeredStudentIds),
    [registeredStudentIds]
  );

  const filtered = useMemo(
    () => (searchResults || []).filter((s) => !registeredSet.has(s.id)),
    [searchResults, registeredSet]
  );

  const handleCreate = async () => {
    if (!newStudentName.trim() || !newCustomerName.trim()) return;
    setCreating(true);
    try {
      // Create customer — if phone/email already exists, reuse the existing one
      let customerId: string;
      try {
        const customer = await api.post('/customers', {
          name: newCustomerName,
          phone: newCustomerPhone || undefined,
          email: newCustomerEmail || undefined,
        });
        customerId = customer.data.id;
      } catch (err: any) {
        const existing = err?.response?.data?.existingCustomer;
        if (err?.response?.status === 409 && existing) {
          const useExisting = window.confirm(
            `לקוח "${existing.name}" (${existing.phone || existing.email}) כבר קיים במערכת.\nהאם להוסיף את התלמיד תחת הלקוח הקיים?`
          );
          if (!useExisting) { setCreating(false); return; }
          customerId = existing.id;
        } else {
          throw err;
        }
      }
      // Create student under customer
      const student = await api.post(`/customers/${customerId}/students`, {
        name: newStudentName,
        gender: newStudentGender,
        grade: newStudentGrade || undefined,
      });
      // Add to cycle
      onSelectStudent(student.data.id);
      // Reset form
      setShowCreateForm(false);
      setNewCustomerName('');
      setNewCustomerPhone('');
      setNewCustomerEmail('');
      setNewStudentName('');
      setNewStudentGender('unknown');
      setNewStudentGrade('');
    } catch (err: any) {
      alert(err?.response?.data?.message || 'שגיאה ביצירת תלמיד');
    } finally {
      setCreating(false);
    }
  };

  const handleClose = () => {
    setSearch('');
    setShowCreateForm(false);
    onClose();
  };

  return (
    <Modal isOpen={isOpen} onClose={handleClose} title="הוסף תלמיד למחזור">
      <div className="p-6">
        {!showCreateForm ? (
          <>
            {/* Search */}
            <div className="mb-4">
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="חיפוש לפי שם תלמיד, הורה או טלפון..."
                className="w-full p-3 border rounded-lg text-right focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                autoFocus
              />
            </div>

            {/* Student list */}
            {filtered.length > 0 ? (
              <div className="space-y-2 max-h-72 overflow-y-auto">
                {filtered.map((student) => (
                  <button
                    key={student.id}
                    onClick={() => onSelectStudent(student.id)}
                    disabled={isLoading}
                    className="w-full p-3 text-right border rounded-lg hover:bg-blue-50 hover:border-blue-300 transition-colors disabled:opacity-50"
                  >
                    <p className="font-medium">{student.name}</p>
                    <p className="text-sm text-gray-500">
                      {student.customer?.name} • {studentGenderHebrew[student.gender ?? 'unknown']} • {student.grade || 'לא צוין כיתה'}
                    </p>
                  </button>
                ))}
              </div>
            ) : (
              <div className="text-center py-6">
                <p className="text-gray-500 mb-2">
                  {isSearching
                    ? 'מחפש...'
                    : debouncedSearch
                    ? 'לא נמצאו תלמידים תואמים'
                    : 'התחל להקליד שם תלמיד, הורה או טלפון לחיפוש'}
                </p>
              </div>
            )}

            {/* Create new button */}
            <div className="mt-4 pt-4 border-t flex justify-between items-center">
              <button
                onClick={() => setShowCreateForm(true)}
                className="btn btn-primary flex items-center gap-2"
              >
                <Plus size={16} />
                תלמיד + לקוח חדש
              </button>
              <button onClick={handleClose} className="btn btn-secondary">
                סגור
              </button>
            </div>
          </>
        ) : (
          /* Create new student + customer form */
          <div className="space-y-4">
            <h3 className="font-bold text-lg mb-2">לקוח חדש</h3>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">שם הורה *</label>
              <input
                type="text"
                value={newCustomerName}
                onChange={(e) => setNewCustomerName(e.target.value)}
                className="w-full p-2 border rounded-lg text-right"
                autoFocus
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">טלפון</label>
                <input
                  type="tel"
                  value={newCustomerPhone}
                  onChange={(e) => setNewCustomerPhone(e.target.value)}
                  className="w-full p-2 border rounded-lg text-right"
                  dir="ltr"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">אימייל</label>
                <input
                  type="email"
                  value={newCustomerEmail}
                  onChange={(e) => setNewCustomerEmail(e.target.value)}
                  className="w-full p-2 border rounded-lg text-right"
                  dir="ltr"
                />
              </div>
            </div>

            <h3 className="font-bold text-lg mt-4 mb-2">תלמיד/ה</h3>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">שם תלמיד/ה *</label>
                <input
                  type="text"
                  value={newStudentName}
                  onChange={(e) => setNewStudentName(e.target.value)}
                  className="w-full p-2 border rounded-lg text-right"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">כיתה</label>
                <input
                  type="text"
                  value={newStudentGrade}
                  onChange={(e) => setNewStudentGrade(e.target.value)}
                  className="w-full p-2 border rounded-lg text-right"
                  placeholder="לדוגמא: ד׳"
                />
              </div>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">מגדר</label>
              <select
                value={newStudentGender}
                onChange={(e) => setNewStudentGender(e.target.value as StudentGender)}
                className="w-full p-2 border rounded-lg text-right"
              >
                {Object.entries(studentGenderHebrew).map(([value, label]) => (
                  <option key={value} value={value}>{label}</option>
                ))}
              </select>
            </div>

            <div className="mt-4 pt-4 border-t flex justify-between items-center">
              <button
                onClick={handleCreate}
                disabled={creating || !newStudentName.trim() || !newCustomerName.trim()}
                className="btn btn-primary disabled:opacity-50"
              >
                {creating ? 'יוצר...' : 'צור והוסף למחזור'}
              </button>
              <button
                onClick={() => setShowCreateForm(false)}
                className="btn btn-secondary"
              >
                חזרה לחיפוש
              </button>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}

export default function CycleDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin' || user?.role === 'manager' || user?.role === 'operations' || user?.role === 'operations_manager' || user?.role === 'operations_control';
  const [selectedMeeting, setSelectedMeeting] = useState<Meeting | null>(null);
  const [viewingMeeting, setViewingMeeting] = useState<Meeting | null>(null);
  const [showAddStudentModal, setShowAddStudentModal] = useState(false);
  const [editingRegistration, setEditingRegistration] = useState<Registration | null>(null);
  const [viewingRegistration, setViewingRegistration] = useState<Registration | null>(null);
  const [showChangeInstructorModal, setShowChangeInstructorModal] = useState(false);
  const [selectedMeetingIds, setSelectedMeetingIds] = useState<Set<string>>(new Set());
  const [showBulkEditModal, setShowBulkEditModal] = useState(false);
  const [attendanceMeeting, setAttendanceMeeting] = useState<Meeting | null>(null);
  const [showEditCycleModal, setShowEditCycleModal] = useState(false);
  const [showCreateMeetingModal, setShowCreateMeetingModal] = useState(false);
  const [showMeetingsExportModal, setShowMeetingsExportModal] = useState(false);
  const [sendCancellationReg, setSendCancellationReg] = useState<Registration | null>(null);

  const { data: cycle, isLoading } = useCycle(id!);
  const { data: meetings } = useCycleMeetings(id!);
  const { data: registrations } = useCycleRegistrations(id!);
  const { data: cycleExpenses } = useCycleExpenses(id!);
  const { data: instructors } = useInstructors();
  const { data: courses } = useCourses();
  const { data: branches } = useBranches();
  const updateMeeting = useUpdateMeeting();
  const bulkDeleteMeetings = useBulkDeleteMeetings();
  const bulkRecalculateMeetings = useBulkRecalculateMeetings();
  const recalculateMeeting = useRecalculateMeeting();
  const updateCycle = useUpdateCycle();
  const createRegistration = useCreateRegistration();
  const updateRegistration = useUpdateRegistration();
  const deleteRegistration = useDeleteRegistration();
  const { data: zoomMeeting, isLoading: zoomLoading } = useZoomMeeting(id!);
  const createZoomMeeting = useCreateZoomMeeting();
  const deleteZoomMeeting = useDeleteZoomMeeting();
  const scheduleCycleRecallBots = useScheduleCycleRecallBots();
  const scheduleMeetingRecallBot = useScheduleMeetingRecallBot();
  const { data: lessonQuiz, isLoading: lessonQuizLoading } = useMeetingLessonQuiz(viewingMeeting?.id);
  const generateLessonQuiz = useGenerateMeetingLessonQuiz();
  const sendLessonQuizToParent = useSendMeetingLessonQuizToParent();
  const [selectedVideoProvider, setSelectedVideoProvider] = useState<'zoom' | 'google_meet'>('google_meet');
  const generateMeetings = useGenerateMeetings();
  const syncCycleProgress = useSyncCycleProgress();
  const createMeeting = useCreateMeeting();

  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [showFreezeModal, setShowFreezeModal] = useState(false);
  const [showConfirmTentativeModal, setShowConfirmTentativeModal] = useState(false);
  const [confirmStartDate, setConfirmStartDate] = useState('');
  const [confirmStartTime, setConfirmStartTime] = useState('');
  const [confirmEndTime, setConfirmEndTime] = useState('');
  const [showResumeModal, setShowResumeModal] = useState(false);
  const [freezeReason, setFreezeReason] = useState('');
  const [freezeResumeDate, setFreezeResumeDate] = useState('');
  const [resumeNewStartDate, setResumeNewStartDate] = useState('');
  const [freezeLoading, setFreezeLoading] = useState(false);

  // Calculate total cycle expenses and expense per meeting
  const calculateCycleExpensePerMeeting = () => {
    if (!cycleExpenses || !cycle?.totalMeetings) return 0;
    const meetingRevenue = Number(cycle.meetingRevenue) || 0;
    const totalRevenue = meetingRevenue * cycle.totalMeetings;
    
    const totalExpenses = cycleExpenses.reduce((sum: number, expense: CycleExpense) => {
      if (expense.isPercentage && expense.percentage) {
        // Calculate percentage of total revenue
        return sum + (totalRevenue * Number(expense.percentage) / 100);
      }
      return sum + Number(expense.amount || 0);
    }, 0);
    
    return totalExpenses / cycle.totalMeetings;
  };

  const cycleExpensePerMeeting = calculateCycleExpensePerMeeting();

  // Calculate adjusted profit for a meeting (including cycle expenses)
  const getAdjustedProfit = (meeting: Meeting) => {
    const baseProfit = Number(meeting.profit || 0);
    return baseProfit - cycleExpensePerMeeting;
  };

  const copyToClipboard = (text: string, field: string) => {
    navigator.clipboard.writeText(text);
    setCopiedField(field);
    setTimeout(() => setCopiedField(null), 2000);
  };

  const handleGenerateLessonQuiz = async () => {
    if (!viewingMeeting) return;
    try {
      await generateLessonQuiz.mutateAsync(viewingMeeting.id);
      alert('החידון נוצר בהצלחה');
    } catch (error: any) {
      console.error('Failed to generate lesson quiz:', error);
      alert(error.response?.data?.error || 'שגיאה ביצירת החידון');
    }
  };

  const handleSendLessonQuizToParent = async () => {
    if (!viewingMeeting || !lessonQuiz?.url) return;
    const message = lessonQuiz.parentMessagePreview;
    const target = lessonQuiz.parentName || lessonQuiz.parentPhone || 'ההורה';
    const confirmed = window.confirm(
      message
        ? `לשלוח ל${target} ב-WhatsApp את ההודעה הבאה?\n\n${message}`
        : `לשלוח ל${target} ב-WhatsApp את לינק החידון?`
    );
    if (!confirmed) return;

    try {
      await sendLessonQuizToParent.mutateAsync(viewingMeeting.id);
      alert('החידון נשלח להורה בהצלחה');
    } catch (error: any) {
      console.error('Failed to send lesson quiz to parent:', error);
      alert(error.response?.data?.error || 'שגיאה בשליחת החידון להורה');
    }
  };

  const handleCreateZoomMeeting = async () => {
    try {
      await createZoomMeeting.mutateAsync({ cycleId: id!, videoProvider: selectedVideoProvider });
    } catch (error: any) {
      console.error('Failed to create video meeting:', error);
      alert(error.response?.data?.error || 'שגיאה ביצירת פגישת וידאו');
    }
  };

  const handleDeleteZoomMeeting = async () => {
    if (confirm('האם למחוק את פגישת הווידאו? פעולה זו לא ניתנת לביטול.')) {
      try {
        await deleteZoomMeeting.mutateAsync(id!);
      } catch (error) {
        console.error('Failed to delete video meeting:', error);
        alert('שגיאה במחיקת פגישת וידאו');
      }
    }
  };

  const handleScheduleRecallBots = async () => {
    if (!cycle) return;
    const googleMeetCount = (meetings || []).filter((meeting) =>
      meeting.status === 'scheduled' &&
      !meeting.recallBotId &&
      !!meeting.zoomJoinUrl &&
      meeting.zoomJoinUrl.includes('meet.google.com')
    ).length;

    if (googleMeetCount === 0) {
      alert('לא נמצאו פגישות Google Meet עתידיות בלי Recall bot במחזור הזה');
      return;
    }

    try {
      await updateCycle.mutateAsync({ id: cycle.id, data: { recallBotEnabled: true } as any });
      const result = await scheduleCycleRecallBots.mutateAsync(cycle.id);
      alert(`Recall הופעל למחזור. נוצרו ${result.scheduled.length} בוטים, דולגו ${result.skipped.length}.`);
    } catch (error: any) {
      console.error('Failed to schedule Recall bots:', error);
      alert(error.response?.data?.error || 'שגיאה בהפעלת Recall למחזור');
    }
  };

  const handleDisableCycleRecall = async () => {
    if (!cycle) return;
    try {
      await updateCycle.mutateAsync({ id: cycle.id, data: { recallBotEnabled: false } as any });
    } catch (error: any) {
      console.error('Failed to disable Recall:', error);
      alert(error.response?.data?.error || 'שגיאה בכיבוי Recall למחזור');
    }
  };

  const handleSyncProgress = async () => {
    try {
      const result = await syncCycleProgress.mutateAsync(id!);
      const { synced } = result as any;
      if (synced) {
        alert(`סונכרן: ${synced.completedMeetings} הושלמו מתוך ${synced.totalMeetings} (${synced.meetingsInTable} פגישות בטבלה)`);
      }
    } catch (error) {
      console.error('Failed to sync cycle progress:', error);
      alert('שגיאה בסנכרון התקדמות');
    }
  };

  const handleExportMeetings = (month?: string) => {
    if (!cycle || !meetings || meetings.length === 0) return;
    exportCycleMeetingsToExcel(cycle, meetings, month ? { month } : undefined);
    setShowMeetingsExportModal(false);
  };

  const handleCreateMeeting = async (data: {
    instructorId: string;
    registrationId?: string;
    scheduledDate: string;
    startTime: string;
    endTime: string;
    withZoom: boolean;
    videoProvider?: 'zoom' | 'google_meet';
    activityType?: string;
    recallBotEnabled?: boolean;
    topic?: string;
    notes?: string;
  }) => {
    try {
      await createMeeting.mutateAsync({
        cycleId: id!,
        ...data,
      });
      setShowCreateMeetingModal(false);
    } catch (error) {
      console.error('Failed to create meeting:', error);
      alert('שגיאה ביצירת הפגישה');
    }
  };

  const handleDeleteRegistration = async (registrationId: string) => {
    if (confirm('האם למחוק את ההרשמה? פעולה זו לא ניתנת לביטול.')) {
      try {
        await deleteRegistration.mutateAsync({ registrationId, cycleId: id! });
      } catch (error) {
        console.error('Failed to delete registration:', error);
        alert('שגיאה במחיקת ההרשמה');
      }
    }
  };

  const handleUpdateCycle = async (data: Partial<Cycle>) => {
    try {
      await updateCycle.mutateAsync({ id: id!, data });
      if (data.recallBotEnabled === true) {
        await scheduleCycleRecallBots.mutateAsync(id!);
      }
      setShowEditCycleModal(false);
    } catch (error) {
      console.error('Failed to update cycle:', error);
      alert('שגיאה בעדכון המחזור');
    }
  };

  // Tentative cycle → active: the backend flips its tentative meetings to "scheduled"
  // (rebuilding them first when the dates/times changed) and from then on reminders,
  // instructor schedule, billing and video-link creation apply as for any active cycle.
  const openConfirmTentative = () => {
    if (!cycle) return;
    const start = formatTime(cycle.startTime);
    const end = formatTime(cycle.endTime);
    const placeholder = start === '00:00';
    setConfirmStartDate(String(cycle.startDate).slice(0, 10));
    setConfirmStartTime(placeholder ? '' : start);
    setConfirmEndTime(placeholder ? '' : end);
    setShowConfirmTentativeModal(true);
  };

  const handleConfirmTentative = async () => {
    if (!id || !cycle) return;
    const data: Record<string, unknown> = {
      status: 'active',
      startTime: confirmStartTime,
      endTime: confirmEndTime,
    };
    if (confirmStartDate && confirmStartDate !== String(cycle.startDate).slice(0, 10)) {
      data.startDate = confirmStartDate;
    }
    try {
      await updateCycle.mutateAsync({ id, data: data as any });
      setShowConfirmTentativeModal(false);
      window.location.reload();
    } catch (error: any) {
      console.error('Failed to confirm tentative cycle:', error);
      alert(error?.response?.data?.error || error?.response?.data?.message || 'שגיאה באישור המחזור');
    }
  };

  const handleFreeze = async () => {
    if (!id) return;
    setFreezeLoading(true);
    try {
      await api.post(`/cycles/${id}/freeze`, {
        reason: freezeReason.trim() || undefined,
        resumeDate: freezeResumeDate || undefined,
      });
      setShowFreezeModal(false);
      setFreezeReason('');
      setFreezeResumeDate('');
      window.location.reload();
    } catch (error) {
      console.error('Failed to freeze cycle:', error);
      alert('שגיאה בהקפאת המחזור');
    } finally {
      setFreezeLoading(false);
    }
  };

  const handleResume = async () => {
    if (!id) return;
    setFreezeLoading(true);
    try {
      await api.post(`/cycles/${id}/resume`, {
        newStartDate: resumeNewStartDate || undefined,
      });
      setShowResumeModal(false);
      setResumeNewStartDate('');
      window.location.reload();
    } catch (error) {
      console.error('Failed to resume cycle:', error);
      alert('שגיאה בחידוש המחזור');
    } finally {
      setFreezeLoading(false);
    }
  };

  const handleChangeCycleInstructor = async (newInstructorId: string) => {
    try {
      await updateCycle.mutateAsync({
        id: id!,
        data: { instructorId: newInstructorId },
      });
      setShowChangeInstructorModal(false);
    } catch (error) {
      console.error('Failed to update cycle instructor:', error);
      alert('שגיאה בעדכון מדריך המחזור');
    }
  };

  // Bulk edit handlers
  const toggleMeetingSelection = (meetingId: string) => {
    const newSelected = new Set(selectedMeetingIds);
    if (newSelected.has(meetingId)) {
      newSelected.delete(meetingId);
    } else {
      newSelected.add(meetingId);
    }
    setSelectedMeetingIds(newSelected);
  };

  const toggleAllMeetings = () => {
    if (selectedMeetingIds.size === meetings?.length) {
      setSelectedMeetingIds(new Set());
    } else {
      setSelectedMeetingIds(new Set(meetings?.map(m => m.id) || []));
    }
  };

  const handleBulkUpdate = async (data: { instructorId?: string; status?: MeetingStatus }) => {
    try {
      const updatePromises = Array.from(selectedMeetingIds).map(meetingId =>
        updateMeeting.mutateAsync({ id: meetingId, data })
      );
      await Promise.all(updatePromises);
      setSelectedMeetingIds(new Set());
      setShowBulkEditModal(false);
    } catch (error) {
      console.error('Failed to bulk update meetings:', error);
      alert('שגיאה בעדכון הפגישות');
    }
  };

  const handleBulkDelete = async () => {
    const count = selectedMeetingIds.size;
    if (!window.confirm(`האם למחוק ${count} פגישות? פעולה זו לא ניתנת לביטול.`)) {
      return;
    }
    try {
      await bulkDeleteMeetings.mutateAsync(Array.from(selectedMeetingIds));
      setSelectedMeetingIds(new Set());
    } catch (error) {
      console.error('Failed to bulk delete meetings:', error);
      alert('שגיאה במחיקת הפגישות');
    }
  };

  const handleRecalculate = async (meetingId: string) => {
    try {
      const updated = await recalculateMeeting.mutateAsync(meetingId);
      setViewingMeeting(updated);
    } catch (error) {
      console.error('Failed to recalculate meeting:', error);
      alert('שגיאה בחישוב מחדש');
    }
  };

  const handleBulkRecalculate = async () => {
    try {
      const result = await bulkRecalculateMeetings.mutateAsync({ ids: Array.from(selectedMeetingIds), force: true });
      alert(`חושבו מחדש ${result.recalculated} פגישות`);
      setSelectedMeetingIds(new Set());
      setShowBulkEditModal(false);
    } catch (error) {
      console.error('Failed to bulk recalculate meetings:', error);
      alert('שגיאה בחישוב מחדש');
    }
  };

  const handleUpdatePayment = async (data: Partial<Registration>) => {
    if (!editingRegistration) return;
    try {
      await updateRegistration.mutateAsync({
        registrationId: editingRegistration.id,
        cycleId: id!,
        data,
      });
      setEditingRegistration(null);
    } catch (error) {
      console.error('Failed to update registration:', error);
      alert('שגיאה בעדכון פרטי התשלום');
    }
  };

  const handleAddStudent = async (studentId: string) => {
    try {
      await createRegistration.mutateAsync({
        cycleId: id!,
        data: {
          studentId,
          status: 'active',
          registrationDate: new Date().toISOString().split('T')[0],
        },
      });
      setShowAddStudentModal(false);
    } catch (error) {
      console.error('Failed to register student:', error);
      alert('שגיאה בהרשמת התלמיד');
    }
  };

  // Already-registered student IDs are excluded from the add-student search
  const registeredStudentIds = useMemo(
    () => (registrations || []).map((reg) => reg.studentId),
    [registrations]
  );

  const formatDate = (dateStr: string) => {
    return new Date(dateStr).toLocaleDateString('he-IL', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    });
  };

  const formatTime = (time: string) => {
    // Handle ISO date format (1970-01-01T16:00:00.000Z) or simple time (16:00)
    if (time.includes('T')) {
      // Extract UTC time directly without timezone conversion
      const date = new Date(time);
      const hours = date.getUTCHours().toString().padStart(2, '0');
      const minutes = date.getUTCMinutes().toString().padStart(2, '0');
      return `${hours}:${minutes}`;
    }
    return time.substring(0, 5);
  };

  const getStatusIcon = (status: MeetingStatus) => {
    switch (status) {
      case 'completed':
        return <CheckCircle className="text-green-500" size={18} />;
      case 'cancelled':
        return <XCircle className="text-red-500" size={18} />;
      case 'postponed':
        return <AlertCircle className="text-yellow-500" size={18} />;
      case 'tentative':
        return <Clock className="text-gray-400" size={18} />;
      default:
        return <Clock className="text-blue-500" size={18} />;
    }
  };

  const getStatusBadgeClass = (status: MeetingStatus) => {
    switch (status) {
      case 'completed':
        return 'badge-success';
      case 'cancelled':
        return 'badge-danger';
      case 'postponed':
        return 'badge-warning';
      case 'tentative':
        return TENTATIVE_BADGE_CLASS;
      default:
        return 'badge-info';
    }
  };

  const getMeetingRegistration = (meeting: Meeting): Registration | null => {
    if (meeting.registration) return meeting.registration;
    const attendanceWithRegistration = meeting.attendance?.find((item) => item.registration);
    return attendanceWithRegistration?.registration || null;
  };

  const formatRegistrationLabel = (registration: Registration) => {
    const studentName = registration.student?.name || 'תלמיד ללא שם';
    const customerName = registration.student?.customer?.name;
    const phone = registration.student?.customer?.phone;
    return [studentName, customerName, phone].filter(Boolean).join(' | ');
  };

  const handleUpdateMeetingData = async (meetingId: string, data: { status?: MeetingStatus; nature?: MeetingNature; instructorId?: string; registrationId?: string | null; topic?: string; notes?: string; scheduledDate?: string; startTime?: string; endTime?: string; activityType?: ActivityType; recallBotEnabled?: boolean; zoomJoinUrl?: string | null; zoomMeetingId?: string | null; zoomHostKey?: string | null }) => {
    try {
      await updateMeeting.mutateAsync({
        id: meetingId,
        data: data as any,
      });
      if (data.recallBotEnabled === true) {
        await scheduleMeetingRecallBot.mutateAsync(meetingId);
      }
      setSelectedMeeting(null);
    } catch (error) {
      console.error('Failed to update meeting:', error);
      alert('שגיאה בעדכון הפגישה');
    }
  };

  if (isLoading) {
    return <Loading size="lg" text="טוען פרטי מחזור..." />;
  }

  if (!cycle) {
    return (
      <EmptyState
        title="מחזור לא נמצא"
        description="המחזור המבוקש לא נמצא במערכת"
        action={
          <Link to="/cycles" className="btn btn-primary">
            חזרה לרשימת מחזורים
          </Link>
        }
      />
    );
  }

  return (
    <>
      <PageHeader
        title={cycle.name}
        actions={
          <button onClick={() => navigate(-1)} className="btn btn-secondary">
            <ArrowRight size={18} />
            חזרה
          </button>
        }
      />

      <div className="flex-1 p-6 overflow-auto">
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Cycle Info */}
          <div className="space-y-6">
            {/* Details Card */}
            <div className="card">
              <div className="card-header flex items-center justify-between">
                <h2 className="font-semibold">פרטי המחזור</h2>
                <button
                  onClick={() => setShowEditCycleModal(true)}
                  className="p-1.5 text-blue-500 hover:bg-blue-50 rounded-lg transition-colors"
                  title="עריכה"
                >
                  <Edit size={16} />
                </button>
              </div>
              <div className="card-body space-y-4">
                <div className="flex items-center gap-3">
                  <div className="p-2 bg-blue-50 rounded-lg">
                    <BookOpen size={18} className="text-blue-600" />
                  </div>
                  <div>
                    <p className="text-sm text-gray-500">קורס</p>
                    <p className="font-medium">{cycle.course?.name || '-'}</p>
                  </div>
                </div>

                <div className="flex items-center gap-3">
                  <div className="p-2 bg-blue-50 rounded-lg">
                    <Building2 size={18} className="text-blue-600" />
                  </div>
                  <div>
                    <p className="text-sm text-gray-500">סניף</p>
                    <p className="font-medium">{cycle.branch?.name || '-'}</p>
                  </div>
                </div>

                {cycle.institutionalOrderId && (
                  <div className="flex items-center gap-3">
                    <div className="p-2 bg-purple-50 rounded-lg">
                      <FileText size={18} className="text-purple-600" />
                    </div>
                    <div>
                      <p className="text-sm text-gray-500">הזמנה מוסדית</p>
                      <a
                        href={`/institutional-orders?open=${cycle.institutionalOrderId}`}
                        className="font-medium text-purple-700 hover:text-purple-900 underline"
                      >
                        {cycle.institutionalOrder?.orderName || cycle.institutionalOrder?.orderNumber || cycle.institutionalOrderId}
                      </a>
                    </div>
                  </div>
                )}

                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <div className="p-2 bg-blue-50 rounded-lg">
                      <UserCheck size={18} className="text-blue-600" />
                    </div>
                    <div>
                      <p className="text-sm text-gray-500">מדריך</p>
                      <p className="font-medium">{cycle.instructor?.name || '-'}</p>
                    </div>
                  </div>
                  <button
                    onClick={() => setShowChangeInstructorModal(true)}
                    className="p-1.5 text-blue-500 hover:bg-blue-50 rounded-lg transition-colors"
                    title="החלף מדריך"
                  >
                    <Edit size={16} />
                  </button>
                </div>

                <div className="flex items-center gap-3">
                  <div className="p-2 bg-blue-50 rounded-lg">
                    <Calendar size={18} className="text-blue-600" />
                  </div>
                  <div>
                    <p className="text-sm text-gray-500">יום ושעה</p>
                    <p className="font-medium">
                      {dayOfWeekHebrew[cycle.dayOfWeek]} {formatTime(cycle.startTime)} - {formatTime(cycle.endTime)}
                    </p>
                  </div>
                </div>

                <div className="pt-4 border-t flex items-center justify-between">
                  <span className={`badge ${
                    (cycle.type === 'private' || cycle.type === 'trial_private') ? 'badge-warning' : 'badge-info'
                  }`}>
                    {cycleTypeHebrew[cycle.type]}
                  </span>
                  <div className="flex items-center gap-2">
                    <span className={`badge ${
                      cycle.status === 'active' ? 'badge-success' :
                      cycle.status === 'completed' ? 'badge-info' :
                      cycle.status === 'frozen' ? 'badge-secondary' :
                      cycle.status === 'tentative' ? TENTATIVE_BADGE_CLASS :
                      cycle.status === 'retainer' ? 'badge-warning' : 'badge-danger'
                    }`}>
                      {cycleStatusHebrew[cycle.status]}
                    </span>
                    {isAdmin && cycle.status === 'tentative' && (
                      <button
                        onClick={openConfirmTentative}
                        className="btn btn-sm text-xs px-2 py-1 bg-green-50 text-green-700 hover:bg-green-100 border border-green-200 rounded-lg"
                        title="אישור המחזור — המפגשים יהפכו למתוכננים"
                        data-testid="confirm-tentative-btn"
                      >
                        ✓ אשר מחזור
                      </button>
                    )}
                    {isAdmin && cycle.status === 'active' && (
                      <button
                        onClick={() => setShowFreezeModal(true)}
                        className="btn btn-sm text-xs px-2 py-1 bg-blue-50 text-blue-600 hover:bg-blue-100 border border-blue-200 rounded-lg"
                        title="הקפא מחזור"
                      >
                        ❄️ הקפא
                      </button>
                    )}
                    {isAdmin && cycle.status === 'frozen' && (
                      <button
                        onClick={() => setShowResumeModal(true)}
                        className="btn btn-sm text-xs px-2 py-1 bg-green-50 text-green-600 hover:bg-green-100 border border-green-200 rounded-lg"
                        title="חדש מחזור"
                      >
                        ▶️ חדש
                      </button>
                    )}
                  </div>
                </div>
                {/* Tentative info */}
                {cycle.status === 'tentative' && (
                  <div className="mt-3 p-3 bg-gray-50 border border-dashed border-gray-300 rounded-lg text-sm text-gray-600 space-y-1">
                    <div className="font-medium text-gray-700">מחזור טנטטיבי — טרם אושר</div>
                    <div>המפגשים נספרים בתחזית כהכנסה טנטטיבית בלבד. אין תזכורות, הודעות, קישורי וידאו, שיבוץ למדריך, חיוב או שכר עד לאישור.</div>
                    <div className="text-xs text-gray-500">ניתן לעדכן תאריכים ושעות — המפגשים הטנטטיביים יתעדכנו אוטומטית.</div>
                  </div>
                )}
                {/* Frozen info */}
                {cycle.status === 'frozen' && (
                  <div className="mt-3 p-3 bg-blue-50 rounded-lg text-sm space-y-1">
                    {cycle.frozenReason && (
                      <div className="text-blue-700"><span className="font-medium">סיבה:</span> {cycle.frozenReason}</div>
                    )}
                    {cycle.resumeDate && (
                      <div className="text-blue-700"><span className="font-medium">תאריך חזרה מתוכנן:</span> {new Date(cycle.resumeDate).toLocaleDateString('he-IL')}</div>
                    )}
                    {cycle.frozenAt && (
                      <div className="text-blue-500 text-xs">הוקפא: {new Date(cycle.frozenAt).toLocaleDateString('he-IL')}</div>
                    )}
                  </div>
                )}

                {/* Revenue per meeting */}
                {(cycle.type === 'institutional_fixed' || cycle.type === 'institutional_per_child') && (
                  <div className="pt-3 mt-3 border-t">
                    <div className="flex items-center justify-between text-sm">
                      <span className="text-gray-500">הכנסה למפגש:</span>
                      <span className="font-semibold text-green-600">
                        {cycle.type === 'institutional_fixed' 
                          ? `₪${Number(cycle.meetingRevenue || 0).toLocaleString()}`
                          : `₪${Number(cycle.pricePerStudent || 0).toLocaleString()} × ${registrations?.length ?? cycle.studentCount ?? 0} תלמידים`
                        }
                      </span>
                    </div>
                  </div>
                )}

                {(cycle.type === 'private' || cycle.type === 'trial_private' || cycle.type === 'group') && (
                  <div className="pt-3 mt-3 border-t space-y-1">
                    <div className="flex items-center justify-between text-sm">
                      <span className="text-gray-500">מחיר לפגישה:</span>
                      <span className="font-semibold text-green-600">
                        ₪{Number(cycle.revenuePerMeeting ?? cycle.meetingRevenue ?? 0).toLocaleString()}
                      </span>
                    </div>
                    {!!cycle.pricePerStudent && (
                      <div className="flex items-center justify-between text-sm">
                        <span className="text-gray-500">מחיר לתלמיד למפגש:</span>
                        <span className="font-semibold text-gray-500 text-xs">
                          ₪{Number(cycle.pricePerStudent).toLocaleString()}
                        </span>
                      </div>
                    )}
                    {!!cycle.defaultRegistrationAmount && (
                      <div className="flex items-center justify-between text-sm">
                        <span className="text-gray-500">סכום הרשמה:</span>
                        <span className="font-semibold text-gray-500 text-xs">
                          ₪{Number(cycle.defaultRegistrationAmount).toLocaleString()}
                        </span>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* Progress Card */}
            <div className="card" data-testid="progress-section">
              <div className="card-header flex items-center justify-between">
                <h2 className="font-semibold">התקדמות</h2>
                {isAdmin && (
                  <button
                    onClick={handleSyncProgress}
                    disabled={syncCycleProgress.isPending}
                    className="p-1.5 text-gray-500 hover:bg-gray-100 rounded-lg transition-colors disabled:opacity-50"
                    title="סנכרן התקדמות מטבלת הפגישות"
                  >
                    <RefreshCcw size={16} className={syncCycleProgress.isPending ? 'animate-spin' : ''} />
                  </button>
                )}
              </div>
              <div className="card-body">
                {(() => {
                  // Live calculation: completed = meetings with status='completed'
                  // Total = cycle settings (totalMeetings), NOT actual meetings in table
                  const completedCount = meetings?.filter(m => m.status === 'completed').length ?? 0;
                  const totalCount = cycle.totalMeetings || 0;
                  const remainingCount = cycle.status === 'completed'
                    ? 0
                    : Math.max(0, totalCount - completedCount);
                  
                  return (
                    <>
                      <div className="mb-4">
                        <div className="flex justify-between text-sm mb-1">
                          <span className="text-gray-500">מפגשים</span>
                          <span className="font-medium">
                            {completedCount} / {totalCount}
                          </span>
                        </div>
                        <div className="w-full h-3 bg-gray-200 rounded-full overflow-hidden">
                          <div
                            className="h-full bg-blue-600 rounded-full transition-all"
                            style={{
                              width: `${totalCount > 0 ? (completedCount / totalCount) * 100 : 0}%`,
                            }}
                          />
                        </div>
                      </div>

                      <div className="grid grid-cols-3 gap-4 text-center">
                        <div className="p-3 bg-green-50 rounded-lg">
                          <p className="text-2xl font-bold text-green-600">{completedCount}</p>
                          <p className="text-xs text-gray-500">הושלמו</p>
                        </div>
                        <div className="p-3 bg-blue-50 rounded-lg">
                          <p className="text-2xl font-bold text-blue-600">{remainingCount}</p>
                          <p className="text-xs text-gray-500">נותרו</p>
                        </div>
                        <div className="p-3 bg-gray-50 rounded-lg">
                          <p className="text-2xl font-bold text-gray-600">{registrations?.length || 0}</p>
                          <p className="text-xs text-gray-500">תלמידים</p>
                        </div>
                      </div>
                    </>
                  );
                })()}
              </div>
            </div>

            {/* Video Meeting Card - For online or private cycles */}
            {(cycle.activityType === 'online' || cycle.activityType === 'private_lesson' || cycle.type === 'private' || cycle.type === 'trial_private') && (
              <div className="card" data-testid="zoom-section">
                <div className="card-header flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Video size={18} className="text-blue-600" />
                    <h2 className="font-semibold">פגישת וידאו</h2>
                  </div>
                  {zoomMeeting?.hasMeeting && (
                    <button
                      onClick={handleDeleteZoomMeeting}
                      className="p-1.5 text-red-500 hover:bg-red-50 rounded-lg transition-colors"
                      title="מחק פגישת וידאו"
                    >
                      <Trash2 size={16} />
                    </button>
                  )}
                </div>
                <div className="card-body">
                  {zoomLoading ? (
                    <div className="text-center py-4 text-gray-500">טוען...</div>
                  ) : zoomMeeting?.hasMeeting ? (
                    <div className="space-y-3">
                      <div className="inline-flex items-center rounded-md border border-blue-200 bg-blue-50 px-2 py-1 text-xs font-medium text-blue-700">
                        {zoomMeeting.videoProvider === 'google_meet' ? 'Google Meet' : 'Zoom'}
                      </div>
                      {/* Join URL */}
                      <div className="flex items-center justify-between p-3 bg-blue-50 rounded-lg">
                        <div className="flex items-center gap-2">
                          <LinkIcon size={16} className="text-blue-600" />
                          <span className="text-sm font-medium">לינק לכניסה</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <a
                            href={zoomMeeting.zoomJoinUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-blue-600 hover:text-blue-800 text-sm"
                          >
                            <ExternalLink size={16} />
                          </a>
                          <button
                            onClick={() => copyToClipboard(zoomMeeting.zoomJoinUrl!, 'joinUrl')}
                            className={`p-1.5 rounded transition-colors ${
                              copiedField === 'joinUrl' ? 'bg-green-100 text-green-600' : 'hover:bg-blue-100 text-blue-600'
                            }`}
                            title="העתק לינק"
                          >
                            {copiedField === 'joinUrl' ? <CheckCircle size={16} /> : <Copy size={16} />}
                          </button>
                        </div>
                      </div>

                      {/* Meeting ID */}
                      <div className="flex items-center justify-between p-3 bg-gray-50 rounded-lg">
                        <div className="flex items-center gap-2">
                          <Video size={16} className="text-gray-600" />
                          <span className="text-sm">{zoomMeeting.videoProvider === 'google_meet' ? 'קוד Meet' : 'Meeting ID'}</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-sm">{zoomMeeting.zoomMeetingId}</span>
                          <button
                            onClick={() => copyToClipboard(zoomMeeting.zoomMeetingId!, 'meetingId')}
                            className={`p-1.5 rounded transition-colors ${
                              copiedField === 'meetingId' ? 'bg-green-100 text-green-600' : 'hover:bg-gray-200 text-gray-600'
                            }`}
                            title="העתק"
                          >
                            {copiedField === 'meetingId' ? <CheckCircle size={16} /> : <Copy size={16} />}
                          </button>
                        </div>
                      </div>

                      {/* Password - hidden, showing only Host Key instead */}

                      {/* Host Email */}
                      {zoomMeeting.zoomHostEmail && (
                        <div className="flex items-center justify-between p-3 bg-purple-50 rounded-lg">
                          <div className="flex items-center gap-2">
                            <Mail size={16} className="text-purple-600" />
                            <span className="text-sm">חשבון מארח</span>
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="text-sm">{zoomMeeting.zoomHostEmail}</span>
                            <button
                              onClick={() => copyToClipboard(zoomMeeting.zoomHostEmail!, 'hostEmail')}
                              className={`p-1.5 rounded transition-colors ${
                                copiedField === 'hostEmail' ? 'bg-green-100 text-green-600' : 'hover:bg-purple-100 text-purple-600'
                              }`}
                              title="העתק"
                            >
                              {copiedField === 'hostEmail' ? <CheckCircle size={16} /> : <Copy size={16} />}
                            </button>
                          </div>
                        </div>
                      )}

                      {/* Host Key */}
                      {zoomMeeting.zoomHostKey && (
                        <div className="flex items-center justify-between p-3 bg-yellow-50 rounded-lg">
                          <div className="flex items-center gap-2">
                            <Key size={16} className="text-yellow-600" />
                            <span className="text-sm font-medium">קוד מארח (Claim Host)</span>
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-sm font-bold">{zoomMeeting.zoomHostKey}</span>
                            <button
                              onClick={() => copyToClipboard(zoomMeeting.zoomHostKey!, 'hostKey')}
                              className={`p-1.5 rounded transition-colors ${
                                copiedField === 'hostKey' ? 'bg-green-100 text-green-600' : 'hover:bg-yellow-100 text-yellow-600'
                              }`}
                              title="העתק"
                            >
                              {copiedField === 'hostKey' ? <CheckCircle size={16} /> : <Copy size={16} />}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="text-center py-4">
                      <Video size={48} className="mx-auto mb-4 text-gray-300" />
                      <p className="text-gray-500 mb-4">לא הוגדרה פגישת וידאו למחזור זה</p>
                      <div className="mb-3 flex justify-center">
                        <select
                          value={selectedVideoProvider}
                          onChange={(event) => setSelectedVideoProvider(event.target.value as 'zoom' | 'google_meet')}
                          className="form-input w-auto"
                          aria-label="סוג פגישת וידאו"
                        >
                          <option value="google_meet">Google Meet</option>
                          <option value="zoom">Zoom</option>
                        </select>
                      </div>
                      {cycle.status === 'tentative' && (
                        <p className="text-xs text-gray-500 mb-2">מחזור טנטטיבי — יש לאשר את המחזור לפני יצירת פגישת וידאו</p>
                      )}
                      <button
                        onClick={handleCreateZoomMeeting}
                        disabled={createZoomMeeting.isPending || cycle.status === 'tentative'}
                        className="btn btn-primary"
                        data-testid="create-zoom-btn"
                      >
                        {createZoomMeeting.isPending ? (
                          <>
                            <RefreshCcw size={16} className="animate-spin" />
                            יוצר פגישה...
                          </>
                        ) : (
                          <>
                            <Video size={16} />
                            צור פגישת וידאו
                          </>
                        )}
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )}

            {(cycle.activityType === 'online' || cycle.activityType === 'private_lesson' || cycle.type === 'private' || cycle.type === 'trial_private') && (
              <div className="card" data-testid="recall-section">
                <div className="card-header flex items-center gap-2">
                  <FileText size={18} className="text-emerald-600" />
                  <h2 className="font-semibold">Recall AI</h2>
                </div>
                <div className="card-body space-y-3">
                  <label className="flex items-start gap-3 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={!!cycle.recallBotEnabled}
                      onChange={(e) => {
                        if (e.target.checked) {
                          handleScheduleRecallBots();
                        } else {
                          handleDisableCycleRecall();
                        }
                      }}
                      disabled={updateCycle.isPending || scheduleCycleRecallBots.isPending}
                      className="mt-1 rounded border-gray-300 text-emerald-600 focus:ring-emerald-500"
                    />
                    <span>
                      <span className="block text-sm font-medium text-gray-800">
                        הפעל סיכום AI לשיעורי Google Meet במחזור
                      </span>
                      <span className="block text-xs text-gray-500 mt-1">
                        מיועד רק לקישורי meet.google.com. סימון יזמן בוטים לפגישות עתידיות במחזור שעדיין אין להן בוט.
                      </span>
                    </span>
                  </label>
                  <div className="grid grid-cols-3 gap-3 text-center text-sm">
                    <div className="p-3 bg-emerald-50 rounded-lg">
                      <p className="font-semibold text-emerald-700">
                        {(meetings || []).filter((meeting) => !!meeting.recallBotId).length}
                      </p>
                      <p className="text-xs text-gray-500">בוטים קיימים</p>
                    </div>
                    <div className="p-3 bg-blue-50 rounded-lg">
                      <p className="font-semibold text-blue-700">
                        {(meetings || []).filter((meeting) => meeting.lessonReportStatus === 'ready').length}
                      </p>
                      <p className="text-xs text-gray-500">דוחות מוכנים</p>
                    </div>
                    <div className="p-3 bg-gray-50 rounded-lg">
                      <p className="font-semibold text-gray-700">
                        {(meetings || []).filter((meeting) => meeting.zoomJoinUrl?.includes('meet.google.com') && !meeting.recallBotId).length}
                      </p>
                      <p className="text-xs text-gray-500">Google Meet ללא בוט</p>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Registrations */}
            <div className="card" data-testid="registrations-list">
              <div className="card-header flex items-center justify-between">
                <h2 className="font-semibold">תלמידים ({registrations?.length || 0})</h2>
                <button
                  onClick={() => setShowAddStudentModal(true)}
                  className="btn btn-primary text-sm"
                  data-testid="add-student-btn"
                >
                  <Plus size={16} />
                  הוסף תלמיד
                </button>
              </div>
              {registrations && registrations.length > 0 ? (
                <div className="divide-y">
                  {registrations.map((reg) => (
                    <div key={reg.id} className={`p-4 flex items-center justify-between ${reg.status === 'cancelled' ? 'bg-red-50 opacity-60' : ''}`}>
                      <div 
                        className="cursor-pointer hover:bg-gray-50 rounded p-1 -m-1 transition-colors"
                        onClick={() => setViewingRegistration(reg)}
                      >
                        <div className="flex items-center gap-2">
                          <p className={`font-medium text-blue-600 hover:text-blue-800 ${reg.status === 'cancelled' ? 'line-through text-gray-400' : ''}`}>{reg.student?.name}</p>
                          {reg.status === 'cancelled' && (
                            <span className="badge badge-danger text-xs">בוטל</span>
                          )}
                          {reg.status === 'pending_cancellation' && (
                            <span className="badge badge-warning text-xs">ממתין לביטול</span>
                          )}
                        </div>
                        <p className="text-sm text-gray-500">
                          {reg.student?.customer?.name}
                        </p>
                        {reg.status === 'cancelled' && (reg.cancellationDate || reg.refundAmount || reg.creditInvoiceLink) && (
                          <div className="text-xs text-gray-500 mt-1 space-y-0.5">
                            {reg.cancellationDate && <div>📅 בוטל: {new Date(reg.cancellationDate).toLocaleDateString('he-IL')}</div>}
                            {reg.cancellationReason && <div>💬 סיבה: {reg.cancellationReason}</div>}
                            {reg.refundAmount && <div>💰 זוכה: ₪{reg.refundAmount}</div>}
                            {reg.refundDate && <div>📅 תאריך זיכוי: {new Date(reg.refundDate).toLocaleDateString('he-IL')}</div>}
                            {reg.creditInvoiceLink && <div>🧾 <a href={reg.creditInvoiceLink} target="_blank" rel="noopener noreferrer" className="text-blue-500 hover:underline">חשבונית זיכוי</a></div>}
                          </div>
                        )}
                      </div>
                      <div className="flex items-center gap-3">
                        <div className="text-left">
                          {reg.amount && (
                            <p className="text-sm font-medium">₪{reg.amount}</p>
                          )}
                          <span className={`badge ${
                            paymentStatusBadgeClass[reg.paymentStatus || 'unpaid']
                          }`}>
                            {reg.paymentMethod === 'institutional' ? 'שולם (מוסדי)' : paymentStatusHebrew[reg.paymentStatus || 'unpaid']}
                          </span>
                        </div>
                        {['active', 'registered'].includes(reg.status) && isAdmin && (
                          <button
                            onClick={() => setSendCancellationReg(reg)}
                            className="p-1.5 text-orange-500 hover:bg-orange-50 rounded-lg transition-colors"
                            title="שלח טופס ביטול"
                          >
                            <Mail size={18} />
                          </button>
                        )}
                        <button
                          onClick={() => setEditingRegistration(reg)}
                          className="p-1.5 text-blue-500 hover:bg-blue-50 rounded-lg transition-colors"
                          title="עדכון הרשמה"
                        >
                          <CreditCard size={18} />
                        </button>
                        <button
                          onClick={() => handleDeleteRegistration(reg.id)}
                          className="p-1.5 text-gray-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                          title="מחק הרשמה"
                        >
                          <Trash2 size={18} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="p-8 text-center text-gray-500">
                  <Users size={48} className="mx-auto mb-4 text-gray-300" />
                  <p>אין תלמידים רשומים</p>
                </div>
              )}
            </div>

            {/* Cycle Expenses */}
            <div className="card mt-4" data-testid="cycle-expenses">
              <div className="card-header">
                <h2 className="font-semibold">הוצאות מחזור</h2>
              </div>
              <div className="p-4">
                <CycleExpenses
                  cycleId={id!}
                  totalMeetings={cycle?.totalMeetings || 0}
                  meetingRevenue={Number(cycle?.meetingRevenue) || 0}
                  isAdmin={isAdmin}
                  defaultInstructorId={cycle?.instructorId || ''}
                />
              </div>
            </div>
          </div>

          {/* Meetings */}
          <div className="lg:col-span-2">
            <div className="card">
              <div className="card-header flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <h2 className="font-semibold">מפגשים ({meetings?.length || 0})</h2>
                  <button
                    onClick={() => setShowMeetingsExportModal(true)}
                    disabled={!meetings || meetings.length === 0}
                    className="btn btn-secondary text-sm"
                    title="ייצוא רשימת המפגשים לאקסל"
                  >
                    <Download size={16} />
                    ייצוא לאקסל
                  </button>
                  {/* Generate meetings button - show when cycle has fewer meetings than totalMeetings */}
                  {isAdmin && cycle && cycle.status !== 'completed' && (meetings?.length || 0) < cycle.totalMeetings && (
                    <button
                      onClick={async () => {
                        if (confirm(`האם ליצור ${cycle.totalMeetings - (meetings?.length || 0)} פגישות חדשות?`)) {
                          try {
                            const result = await generateMeetings.mutateAsync(id!);
                            alert(result.message);
                          } catch (error: any) {
                            alert(error.message || 'שגיאה ביצירת פגישות');
                          }
                        }
                      }}
                      disabled={generateMeetings.isPending}
                      className="btn btn-success text-sm"
                    >
                      <Plus size={16} />
                      {generateMeetings.isPending ? 'יוצר...' : 'צור פגישות'}
                    </button>
                  )}
                  {/* Add exceptional meeting button */}
                  {isAdmin && (
                    <button
                      onClick={() => setShowCreateMeetingModal(true)}
                      className="btn btn-secondary text-sm"
                    >
                      <Plus size={16} />
                      פגישה חריגה
                    </button>
                  )}
                </div>
                {selectedMeetingIds.size > 0 && isAdmin && (
                  <div className="flex items-center gap-3">
                    <span className="text-sm text-gray-500">
                      נבחרו {selectedMeetingIds.size} פגישות
                    </span>
                    <button
                      onClick={() => setShowBulkEditModal(true)}
                      className="btn btn-primary text-sm"
                    >
                      <Edit size={16} />
                      עריכה גורפת
                    </button>
                    <button
                      onClick={handleBulkDelete}
                      className="btn btn-danger text-sm"
                      disabled={bulkDeleteMeetings.isPending}
                    >
                      <XCircle size={16} />
                      {bulkDeleteMeetings.isPending ? 'מוחק...' : 'מחיקה גורפת'}
                    </button>
                    <button
                      onClick={() => setSelectedMeetingIds(new Set())}
                      className="btn btn-secondary text-sm"
                    >
                      בטל בחירה
                    </button>
                  </div>
                )}
              </div>
              {meetings && meetings.length > 0 ? (
                <div className="overflow-x-auto">
                  <table data-testid="meetings-table">
                    <thead>
                      <tr>
                        <th className="w-10">
                          {isAdmin && (
                            <input
                              type="checkbox"
                              checked={meetings.length > 0 && selectedMeetingIds.size === meetings.length}
                              onChange={toggleAllMeetings}
                              className="rounded border-gray-300"
                            />
                          )}
                        </th>
                        <th>#</th>
                        <th>תאריך</th>
                        <th>שעה</th>
                        <th>מדריך</th>
                        <th>סטטוס</th>
                        <th>נושא</th>
                        <th>פעולות</th>
                      </tr>
                    </thead>
                    <tbody>
                      {meetings
                        .sort((a, b) => a.scheduledDate.localeCompare(b.scheduledDate))
                        .map((meeting, index) => (
                          <tr 
                            key={meeting.id} 
                            className={`cursor-pointer hover:bg-gray-50 ${selectedMeetingIds.has(meeting.id) ? 'bg-blue-50' : ''}`}
                            onClick={() => setViewingMeeting(meeting)}
                          >
                            <td onClick={(e) => e.stopPropagation()}>
                              {isAdmin && (
                                <input
                                  type="checkbox"
                                  checked={selectedMeetingIds.has(meeting.id)}
                                  onChange={() => toggleMeetingSelection(meeting.id)}
                                  className="rounded border-gray-300"
                                />
                              )}
                            </td>
                            <td className="font-medium">{index + 1}</td>
                            <td>{formatDate(meeting.scheduledDate)}</td>
                            <td>
                              {formatTime(meeting.startTime)} - {formatTime(meeting.endTime)}
                            </td>
                            <td>{meeting.instructor?.name || cycle.instructor?.name}</td>
                            <td>
                              <div className="flex flex-col gap-1">
                                <span className={`badge ${getStatusBadgeClass(meeting.status)}`}>
                                  {meetingStatusHebrew[meeting.status]}
                                </span>
                                {(meeting as any).changeRequests?.length > 0 && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 text-xs font-medium">
                                  ⚠️ {(meeting as any).changeRequests[0].type === 'cancel' ? 'בקשת ביטול' : (meeting as any).changeRequests[0].type === 'postpone' ? 'בקשת דחייה' : 'בקשת החלפה'}
                                </span>
                                )}
                                {meeting.status === 'postponed' && !meeting.rescheduledToId && (
                                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-red-100 text-red-800 text-xs font-medium" title="הפגישה נדחתה אך לא נוצרה פגישה חלופית">
                                    🚨 אין חילופית
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="text-gray-500 max-w-[240px]">
                              <div className="truncate">{meeting.topic || '-'}</div>
                              {cycle.type === 'trial_private' && (() => {
                                const assignedRegistration = getMeetingRegistration(meeting);
                                return assignedRegistration ? (
                                  <div className="mt-1 text-xs text-blue-700 truncate">
                                    {formatRegistrationLabel(assignedRegistration)}
                                  </div>
                                ) : (
                                  <div className="mt-1 text-xs text-red-600 font-medium">
                                    לא משויך לתלמיד
                                  </div>
                                );
                              })()}
                            </td>
                            <td>
                              <div className="flex items-center gap-2">
                                <button
                                  onClick={(e) => { e.stopPropagation(); setAttendanceMeeting(meeting); }}
                                  className="p-1.5 text-green-600 hover:bg-green-50 rounded-lg transition-colors"
                                  title="נוכחות"
                                >
                                  <ClipboardList size={16} />
                                </button>
                                {/* Instructors can only edit today's meetings */}
                                {(isAdmin || meeting.scheduledDate.split('T')[0] === new Date().toISOString().split('T')[0]) && (
                                  <button
                                    onClick={(e) => { e.stopPropagation(); setSelectedMeeting(meeting); }}
                                    className="text-blue-600 hover:underline text-sm"
                                  >
                                    עדכון
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="p-8 text-center text-gray-500">
                  <Calendar size={48} className="mx-auto mb-4 text-gray-300" />
                  <p>אין מפגשים מתוכננים</p>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      <MeetingsExportModal
        isOpen={showMeetingsExportModal}
        onClose={() => setShowMeetingsExportModal(false)}
        onExport={handleExportMeetings}
      />

      {/* Meeting Details Modal */}
      <Modal
        isOpen={!!viewingMeeting}
        onClose={() => setViewingMeeting(null)}
        title="פרטי מפגש"
        size="lg"
      >
        {viewingMeeting && (
          <div className="p-6 space-y-6">
            {/* Basic Info */}
            <div className="grid grid-cols-2 gap-4">
              <div>
                <p className="text-sm text-gray-500">תאריך</p>
                <p className="font-medium">{formatDate(viewingMeeting.scheduledDate)}</p>
              </div>
              <div>
                <p className="text-sm text-gray-500">שעה</p>
                <p className="font-medium">{formatTime(viewingMeeting.startTime)} - {formatTime(viewingMeeting.endTime)}</p>
              </div>
              <div>
                <p className="text-sm text-gray-500">מדריך</p>
                <p className="font-medium">{viewingMeeting.instructor?.name || cycle?.instructor?.name}</p>
              </div>
              <div>
                <p className="text-sm text-gray-500">סטטוס</p>
                <span className={`badge ${getStatusBadgeClass(viewingMeeting.status)}`}>
                  {meetingStatusHebrew[viewingMeeting.status]}
                </span>
              </div>
              <div className="col-span-2">
                <p className="text-sm text-gray-500">נושא</p>
                <p className="font-medium">{viewingMeeting.topic || '-'}</p>
              </div>
              {cycle.type === 'trial_private' && (
                <div className="col-span-2">
                  <p className="text-sm text-gray-500">תלמיד/הורה</p>
                  {(() => {
                    const assignedRegistration = getMeetingRegistration(viewingMeeting);
                    return assignedRegistration ? (
                      <p className="font-medium">{formatRegistrationLabel(assignedRegistration)}</p>
                    ) : (
                      <p className="font-medium text-red-600">לא משויך לתלמיד</p>
                    );
                  })()}
                </div>
              )}
              {viewingMeeting.notes && (
                <div className="col-span-2">
                  <p className="text-sm text-gray-500">הערות</p>
                  <p className="font-medium">{viewingMeeting.notes}</p>
                </div>
              )}
            </div>

            {/* Zoom Info */}
            {viewingMeeting.zoomJoinUrl && (
              <div className="border-t pt-4">
                <div className="flex items-center justify-between mb-3">
                  <h4 className="font-medium text-gray-700 flex items-center gap-2">
                    <Video size={18} className="text-blue-600" />
                    פרטי Zoom
                  </h4>
                  <a
                    href={viewingMeeting.zoomJoinUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn btn-primary text-sm py-1.5"
                  >
                    <ExternalLink size={14} />
                    פתח Zoom
                  </a>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {/* Join URL */}
                  <div className="col-span-2 flex items-center justify-between p-3 bg-blue-50 rounded-lg">
                    <span className="text-sm text-gray-600">לינק לכניסה</span>
                    <button
                      onClick={() => copyToClipboard(viewingMeeting.zoomJoinUrl!, 'meetingZoomUrl')}
                      className={`flex items-center gap-1 px-2 py-1 rounded text-sm ${
                        copiedField === 'meetingZoomUrl' ? 'bg-green-100 text-green-600' : 'hover:bg-blue-100 text-blue-600'
                      }`}
                    >
                      {copiedField === 'meetingZoomUrl' ? <CheckCircle size={14} /> : <Copy size={14} />}
                      {copiedField === 'meetingZoomUrl' ? 'הועתק!' : 'העתק לינק'}
                    </button>
                  </div>
                  
                  {/* Meeting ID */}
                  <div className="flex items-center justify-between p-3 bg-gray-50 rounded-lg">
                    <span className="text-sm text-gray-600">Meeting ID</span>
                    <span className="font-mono text-sm">{viewingMeeting.zoomMeetingId}</span>
                  </div>
                  
                  {/* Password - hidden */}
                  
                  {/* Host Key */}
                  {viewingMeeting.zoomHostKey && (
                    <div className="col-span-2 flex items-center justify-between p-3 bg-yellow-50 rounded-lg">
                      <span className="text-sm text-gray-600">קוד מארח (Claim Host)</span>
                      <div className="flex items-center gap-1">
                        <span className="font-mono font-bold">{viewingMeeting.zoomHostKey}</span>
                        <button
                          onClick={() => copyToClipboard(viewingMeeting.zoomHostKey!, 'viewZoomHost')}
                          className={`p-1 rounded ${
                            copiedField === 'viewZoomHost' ? 'text-green-600' : 'text-gray-400 hover:text-yellow-600'
                          }`}
                        >
                          {copiedField === 'viewZoomHost' ? <CheckCircle size={12} /> : <Copy size={12} />}
                        </button>
                      </div>
                    </div>
                  )}
                  
                  {/* Host Email */}
                  {viewingMeeting.zoomHostEmail && (
                    <div className="col-span-2 flex items-center justify-between p-3 bg-purple-50 rounded-lg">
                      <span className="text-sm text-gray-600">חשבון Zoom</span>
                      <span className="text-sm">{viewingMeeting.zoomHostEmail}</span>
                    </div>
                  )}
                  
                  {/* Recording */}
                  {viewingMeeting.zoomRecordingUrl && (
                    <div className="col-span-2 flex items-center justify-between p-3 bg-red-50 rounded-lg">
                      <span className="text-sm text-gray-600 flex items-center gap-1">
                        🎥 הקלטה
                      </span>
                      <a
                        href={viewingMeeting.zoomRecordingUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="btn btn-secondary text-sm py-1"
                      >
                        <ExternalLink size={14} />
                        צפה בהקלטה
                      </a>
                    </div>
                  )}

                  {/* Recall AI Report */}
                  {(viewingMeeting.recallBotId || viewingMeeting.lessonSummary || viewingMeeting.recallRecordingUrl) && (
                    <div className="col-span-2 p-4 bg-emerald-50 rounded-lg">
                      <h4 className="text-sm font-medium text-emerald-800 mb-2 flex items-center gap-2">
                        <FileText size={16} />
                        דוח AI מהשיעור
                      </h4>
                      <div className="space-y-3 text-sm text-gray-700">
                        {viewingMeeting.lessonReportStatus && (
                          <div className="flex items-center justify-between">
                            <span className="text-gray-600">סטטוס דוח</span>
                            <span className="font-medium">{viewingMeeting.lessonReportStatus}</span>
                          </div>
                        )}
                        {viewingMeeting.lessonReportGeneratedAt && (
                          <div className="flex items-center justify-between">
                            <span className="text-gray-600">נוצר בתאריך</span>
                            <span className="font-medium">
                              {new Date(viewingMeeting.lessonReportGeneratedAt).toLocaleString('he-IL')}
                            </span>
                          </div>
                        )}
                        {viewingMeeting.recallRecordingUrl && (
                          <a
                            href={viewingMeeting.recallRecordingUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="btn btn-secondary text-sm py-1 inline-flex"
                          >
                            <ExternalLink size={14} />
                            צפייה בהקלטת Recall
                          </a>
                        )}
                        {viewingMeeting.lessonSummary && (
                          <div className="whitespace-pre-wrap leading-relaxed">
                            {viewingMeeting.lessonSummary}
                          </div>
                        )}
                        {viewingMeeting.lessonReportStatus === 'ready' && (
                          <div className="border border-emerald-200 bg-white rounded-lg p-3 space-y-2">
                            <div className="flex items-center justify-between gap-3">
                              <div>
                                <div className="font-medium text-emerald-900">חידון לתלמיד</div>
                                <div className="text-xs text-gray-500">
                                  {lessonQuizLoading
                                    ? 'טוען...'
                                    : lessonQuiz
                                      ? `${lessonQuiz.totalQuestions} שאלות · ${lessonQuiz.status === 'submitted' ? 'הוגש' : 'מוכן'}`
                                      : 'עדיין לא נוצר'}
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={handleGenerateLessonQuiz}
                                disabled={generateLessonQuiz.isPending}
                                className="btn btn-secondary text-sm py-1"
                              >
                                <RefreshCcw size={14} className={generateLessonQuiz.isPending ? 'animate-spin' : ''} />
                                {lessonQuiz ? 'צור מחדש' : 'צור חידון'}
                              </button>
                            </div>
                            {lessonQuiz?.url && (
                              <div className="flex flex-wrap items-center gap-2">
                                <a
                                  href={lessonQuiz.url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="btn btn-secondary text-sm py-1 inline-flex"
                                >
                                  <ExternalLink size={14} />
                                  פתח חידון
                                </a>
                                <button
                                  type="button"
                                  onClick={() => copyToClipboard(lessonQuiz.url, 'lessonQuizUrl')}
                                  className={`btn btn-secondary text-sm py-1 ${copiedField === 'lessonQuizUrl' ? 'bg-green-100 text-green-600' : ''}`}
                                >
                                  {copiedField === 'lessonQuizUrl' ? <CheckCircle size={14} /> : <Copy size={14} />}
                                  {copiedField === 'lessonQuizUrl' ? 'הועתק!' : 'העתק לינק'}
                                </button>
                                <button
                                  type="button"
                                  onClick={handleSendLessonQuizToParent}
                                  disabled={sendLessonQuizToParent.isPending || !lessonQuiz.parentPhone}
                                  className="btn btn-primary text-sm py-1"
                                  title={lessonQuiz.parentPhone ? 'שלח חידון להורה בוואטסאפ' : 'אין טלפון הורה לשליחה'}
                                >
                                  <MessageCircle size={14} className={sendLessonQuizToParent.isPending ? 'animate-pulse' : ''} />
                                  {sendLessonQuizToParent.isPending ? 'שולח...' : 'שלח להורה'}
                                </button>
                                {lessonQuiz.score !== null && lessonQuiz.score !== undefined && (
                                  <span className="text-sm text-gray-600">
                                    ציון: {lessonQuiz.score}/{lessonQuiz.totalQuestions}
                                  </span>
                                )}
                              </div>
                            )}
                            {lessonQuiz?.submittedAt && (
                              <div className="text-sm text-emerald-800 bg-emerald-50 border border-emerald-200 rounded p-2">
                                הוגש ב-{new Date(lessonQuiz.submittedAt).toLocaleString('he-IL')}
                                {lessonQuiz.score !== null && lessonQuiz.score !== undefined
                                  ? ` · ציון ${lessonQuiz.score}/${lessonQuiz.totalQuestions}`
                                  : ''}
                              </div>
                            )}
                            {lessonQuiz?.parentSentAt && (
                              <div className="text-sm text-green-800 bg-green-50 border border-green-200 rounded p-2">
                                נשלח להורה ב-{new Date(lessonQuiz.parentSentAt).toLocaleString('he-IL')}
                                {lessonQuiz.parentSentToPhone ? ` · ${lessonQuiz.parentSentToPhone}` : ''}
                              </div>
                            )}
                            {lessonQuiz?.generationError && (
                              <div className="text-red-700 bg-red-50 border border-red-200 rounded p-2">
                                {lessonQuiz.generationError}
                              </div>
                            )}
                            {lessonQuiz?.parentSendError && (
                              <div className="text-amber-700 bg-amber-50 border border-amber-200 rounded p-2">
                                {lessonQuiz.parentSendError}
                              </div>
                            )}
                            {lessonQuiz?.emailError && (
                              <div className="text-amber-700 bg-amber-50 border border-amber-200 rounded p-2">
                                {lessonQuiz.emailError}
                              </div>
                            )}
                          </div>
                        )}
                        {viewingMeeting.lessonReportError && (
                          <div className="text-red-700 bg-red-50 border border-red-200 rounded p-2">
                            {viewingMeeting.lessonReportError}
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                  
                  {/* Lesson Transcript */}
                  {viewingMeeting.lessonTranscript && (
                    <div className="col-span-2 p-4 bg-blue-50 rounded-lg">
                      <h4 className="text-sm font-medium text-blue-800 mb-2 flex items-center gap-2">
                        📝 תמלול השיעור
                      </h4>
                      <div className="text-sm text-gray-700 whitespace-pre-wrap max-h-48 overflow-y-auto">
                        {viewingMeeting.lessonTranscript}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Financial Info - Admin only */}
            {isAdmin && viewingMeeting.status === 'completed' && (
              <div className="border-t pt-4">
                <h4 className="font-medium text-gray-700 mb-4">נתונים כספיים</h4>
                <div className="grid grid-cols-3 gap-4 text-center">
                  <div className="p-4 bg-green-50 rounded-lg">
                    <p className="text-sm text-gray-500">הכנסה</p>
                    <p className="text-2xl font-bold text-green-600">₪{Number(viewingMeeting.revenue || 0).toLocaleString()}</p>
                  </div>
                  <div className="p-4 bg-red-50 rounded-lg">
                    <p className="text-sm text-gray-500">עלות מדריך</p>
                    <p className="text-2xl font-bold text-red-600">₪{Number(viewingMeeting.instructorPayment || 0).toLocaleString()}</p>
                  </div>
                  <div className="p-4 bg-blue-50 rounded-lg">
                    <p className="text-sm text-gray-500">רווח (כולל הוצאות מחזור)</p>
                    <p className={`text-2xl font-bold ${getAdjustedProfit(viewingMeeting) >= 0 ? 'text-blue-600' : 'text-red-600'}`}>
                      ₪{getAdjustedProfit(viewingMeeting).toLocaleString()}
                    </p>
                    {cycleExpensePerMeeting > 0 && (
                      <p className="text-xs text-gray-400 mt-1">
                        (לפני הוצאות: ₪{Number(viewingMeeting.profit || 0).toLocaleString()}, הוצאות מחזור: ₪{cycleExpensePerMeeting.toFixed(0)})
                      </p>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* Actions */}
            <div className="flex justify-between pt-4 border-t">
              <div>
                {isAdmin && viewingMeeting.status === 'completed' && (
                  <button
                    onClick={() => handleRecalculate(viewingMeeting.id)}
                    className="btn btn-secondary flex items-center gap-2"
                    disabled={recalculateMeeting.isPending}
                  >
                    <RefreshCcw size={16} className={recalculateMeeting.isPending ? 'animate-spin' : ''} />
                    {recalculateMeeting.isPending ? 'מחשב...' : 'חשב מחדש'}
                  </button>
                )}
              </div>
              <div className="flex gap-3">
                <button
                  onClick={() => setViewingMeeting(null)}
                  className="btn btn-secondary"
                >
                  סגור
                </button>
                <button
                  onClick={() => { setViewingMeeting(null); setSelectedMeeting(viewingMeeting); }}
                  className="btn btn-primary"
                >
                  עריכה
                </button>
              </div>
            </div>
          </div>
        )}
      </Modal>

      {/* Update Meeting Modal */}
      <Modal
        isOpen={!!selectedMeeting}
        onClose={() => setSelectedMeeting(null)}
        title="עדכון מפגש"
      >
        {selectedMeeting && (
          <>
            {/* Zoom Info in Edit Modal */}
            {selectedMeeting.zoomJoinUrl && (
              <div className="px-6 py-4 bg-blue-50 border-b space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Video size={18} className="text-blue-600" />
                    <span className="font-medium">פרטי Zoom</span>
                  </div>
                  <a
                    href={selectedMeeting.zoomJoinUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn btn-primary text-sm py-1.5"
                  >
                    <ExternalLink size={14} />
                    פתח Zoom
                  </a>
                </div>
                
                <div className="grid grid-cols-2 gap-2 text-sm">
                  {/* Join URL */}
                  <div className="col-span-2 flex items-center justify-between p-2 bg-white rounded">
                    <span className="text-gray-600">לינק:</span>
                    <button
                      onClick={() => copyToClipboard(selectedMeeting.zoomJoinUrl!, 'editZoomUrl')}
                      className={`flex items-center gap-1 px-2 py-1 rounded ${
                        copiedField === 'editZoomUrl' ? 'bg-green-100 text-green-600' : 'hover:bg-gray-100 text-blue-600'
                      }`}
                    >
                      {copiedField === 'editZoomUrl' ? <CheckCircle size={14} /> : <Copy size={14} />}
                      {copiedField === 'editZoomUrl' ? 'הועתק!' : 'העתק'}
                    </button>
                  </div>
                  
                  {/* Meeting ID */}
                  <div className="flex items-center justify-between p-2 bg-white rounded">
                    <span className="text-gray-600">Meeting ID:</span>
                    <span className="font-mono">{selectedMeeting.zoomMeetingId}</span>
                  </div>
                  
                  {/* Password - hidden */}
                  
                  {/* Host Key */}
                  {selectedMeeting.zoomHostKey && (
                    <div className="flex items-center justify-between p-2 bg-yellow-50 rounded">
                      <span className="text-gray-600">קוד מארח:</span>
                      <div className="flex items-center gap-1">
                        <span className="font-mono font-bold">{selectedMeeting.zoomHostKey}</span>
                        <button
                          onClick={() => copyToClipboard(selectedMeeting.zoomHostKey!, 'editZoomHost')}
                          className={`p-1 rounded ${
                            copiedField === 'editZoomHost' ? 'text-green-600' : 'text-gray-400 hover:text-yellow-600'
                          }`}
                        >
                          {copiedField === 'editZoomHost' ? <CheckCircle size={12} /> : <Copy size={12} />}
                        </button>
                      </div>
                    </div>
                  )}
                  
                  {/* Host Email */}
                  {selectedMeeting.zoomHostEmail && (
                    <div className="col-span-2 flex items-center justify-between p-2 bg-white rounded">
                      <span className="text-gray-600">חשבון Zoom:</span>
                      <span className="text-sm">{selectedMeeting.zoomHostEmail}</span>
                    </div>
                  )}
                </div>
              </div>
            )}
          <MeetingUpdateForm
            meeting={selectedMeeting}
            instructors={instructors || []}
            cycleType={cycle?.type}
            registrations={registrations || cycle?.registrations || []}
            defaultInstructorId={cycle?.instructorId}
            defaultActivityType={cycle?.activityType}
            onUpdate={(data) => handleUpdateMeetingData(selectedMeeting.id, data)}
            onCancel={() => setSelectedMeeting(null)}
            isLoading={updateMeeting.isPending}
            isAdmin={isAdmin}
          />
          </>
        )}
      </Modal>

      {/* Add Student Modal */}
      <AddStudentModal
        isOpen={showAddStudentModal}
        onClose={() => setShowAddStudentModal(false)}
        registeredStudentIds={registeredStudentIds}
        onSelectStudent={handleAddStudent}
        isLoading={createRegistration.isPending}
        cycleId={id!}
      />

      {/* Payment Edit Modal */}
      <Modal
        isOpen={!!editingRegistration}
        onClose={() => setEditingRegistration(null)}
        title={`עדכון הרשמה - ${editingRegistration?.student?.name || ''}`}
      >
        {editingRegistration && (
          <PaymentEditForm
            registration={editingRegistration}
            onSubmit={handleUpdatePayment}
            onCancel={() => setEditingRegistration(null)}
            isLoading={updateRegistration.isPending}
          />
        )}
      </Modal>

      {/* Change Cycle Instructor Modal */}
      <Modal
        isOpen={showChangeInstructorModal}
        onClose={() => setShowChangeInstructorModal(false)}
        title="החלפת מדריך למחזור"
      >
        <div className="p-6">
          <p className="text-sm text-gray-500 mb-4">
            בחר מדריך חדש עבור המחזור "{cycle?.name}". שים לב: שינוי זה לא ישפיע על פגישות קיימות - רק על מחזור עתידי.
          </p>
          <div className="space-y-2 max-h-96 overflow-y-auto">
            {instructors?.filter(i => i.isActive).map((instructor) => (
              <button
                key={instructor.id}
                onClick={() => handleChangeCycleInstructor(instructor.id)}
                disabled={updateCycle.isPending || instructor.id === cycle?.instructorId}
                className={`w-full p-3 text-right border rounded-lg transition-colors disabled:opacity-50 ${
                  instructor.id === cycle?.instructorId
                    ? 'border-blue-300 bg-blue-50'
                    : 'hover:bg-blue-50 hover:border-blue-300'
                }`}
              >
                <p className="font-medium">{instructor.name}</p>
                <p className="text-sm text-gray-500">{instructor.phone}</p>
                {instructor.id === cycle?.instructorId && (
                  <span className="text-xs text-blue-600">מדריך נוכחי</span>
                )}
              </button>
            ))}
          </div>
          <div className="mt-4 pt-4 border-t flex justify-end">
            <button
              onClick={() => setShowChangeInstructorModal(false)}
              className="btn btn-secondary"
            >
              ביטול
            </button>
          </div>
        </div>
      </Modal>

      {/* Bulk Edit Modal */}
      <Modal
        isOpen={showBulkEditModal}
        onClose={() => setShowBulkEditModal(false)}
        title={`עריכה גורפת (${selectedMeetingIds.size} פגישות)`}
      >
        <BulkEditForm
          instructors={instructors || []}
          onSubmit={handleBulkUpdate}
          onRecalculate={handleBulkRecalculate}
          onCancel={() => setShowBulkEditModal(false)}
          isLoading={updateMeeting.isPending}
          isRecalculating={bulkRecalculateMeetings.isPending}
        />
      </Modal>

      {/* Student Detail Modal */}
      <Modal
        isOpen={!!viewingRegistration}
        onClose={() => setViewingRegistration(null)}
        title="פרטי תלמיד"
      >
        {viewingRegistration && (
          <div className="p-6 space-y-6">
            {/* Student Info */}
            <div className="bg-gray-50 rounded-lg p-4">
              <div className="flex items-center gap-3 mb-3">
                <div className="w-12 h-12 bg-blue-100 rounded-full flex items-center justify-center">
                  <User size={24} className="text-blue-600" />
                </div>
                <div>
                  <h3 className="font-semibold text-lg">{viewingRegistration.student?.name}</h3>
                  {viewingRegistration.student?.grade && (
                    <p className="text-sm text-gray-500">כיתה: {viewingRegistration.student.grade}</p>
                  )}
                </div>
              </div>
              {viewingRegistration.student?.birthDate && (
                <p className="text-sm text-gray-500">
                  תאריך לידה: {new Date(viewingRegistration.student.birthDate).toLocaleDateString('he-IL')}
                </p>
              )}
            </div>

            {/* Parent/Customer Info */}
            {viewingRegistration.student?.customer && (
              <div className="border rounded-lg p-4">
                <h4 className="font-medium text-gray-700 mb-3">פרטי הורה</h4>
                <div className="space-y-2">
                  <p className="font-medium">{viewingRegistration.student.customer.name}</p>
                  {viewingRegistration.student.customer.phone && (
                    <div className="flex items-center gap-2 text-sm text-gray-600">
                      <Phone size={14} />
                      <a href={`tel:${viewingRegistration.student.customer.phone}`} className="hover:text-blue-600">
                        {viewingRegistration.student.customer.phone}
                      </a>
                    </div>
                  )}
                  {viewingRegistration.student.customer.email && (
                    <div className="flex items-center gap-2 text-sm text-gray-600">
                      <Mail size={14} />
                      <a href={`mailto:${viewingRegistration.student.customer.email}`} className="hover:text-blue-600">
                        {viewingRegistration.student.customer.email}
                      </a>
                    </div>
                  )}
                </div>
                <Link
                  to={`/customers/${viewingRegistration.student.customer.id}`}
                  className="mt-3 inline-flex items-center gap-2 text-sm text-blue-600 hover:text-blue-800"
                >
                  <ExternalLink size={14} />
                  עבור לדף הלקוח
                </Link>
              </div>
            )}

            {/* Registration Info */}
            <div className="border rounded-lg p-4">
              <h4 className="font-medium text-gray-700 mb-3">פרטי הרשמה</h4>
              <div className="grid grid-cols-2 gap-4 text-sm">
                <div>
                  <p className="text-gray-500">סטטוס</p>
                  <span className={`badge ${
                    viewingRegistration.status === 'active' ? 'badge-success' :
                    viewingRegistration.status === 'pending_cancellation' ? 'badge-warning' :
                    viewingRegistration.status === 'cancelled' ? 'badge-danger' : 'badge-secondary'
                  }`}>
                    {viewingRegistration.status === 'active' ? 'פעיל' :
                     viewingRegistration.status === 'pending_cancellation' ? 'ממתין לביטול' :
                     viewingRegistration.status === 'cancelled' ? 'בוטל' :
                     viewingRegistration.status === 'registered' ? 'נרשם' : viewingRegistration.status}
                  </span>
                </div>
                {viewingRegistration.amount && (
                  <div>
                    <p className="text-gray-500">סכום</p>
                    <p className="font-medium">₪{viewingRegistration.amount}</p>
                  </div>
                )}
                {viewingRegistration.paymentStatus && (
                  <div>
                    <p className="text-gray-500">סטטוס תשלום</p>
                    <span className={`badge ${paymentStatusBadgeClass[viewingRegistration.paymentStatus]}`}>
                      {paymentStatusHebrew[viewingRegistration.paymentStatus]}
                    </span>
                  </div>
                )}
                <div>
                  <p className="text-gray-500">תאריך הרשמה</p>
                  <p>{new Date(viewingRegistration.registrationDate).toLocaleDateString('he-IL')}</p>
                </div>
              </div>
            </div>

            {/* Actions */}
            <div className="flex justify-between pt-4 border-t">
              <button
                onClick={() => {
                  setViewingRegistration(null);
                  setEditingRegistration(viewingRegistration);
                }}
                className="btn btn-secondary flex items-center gap-2"
              >
                <Edit size={16} />
                ערוך הרשמה
              </button>
              <button
                onClick={() => setViewingRegistration(null)}
                className="btn btn-primary"
              >
                סגור
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* Attendance Modal */}
      {attendanceMeeting && cycle && (
        <AttendanceModal
          meetingId={attendanceMeeting.id}
          meetingDate={attendanceMeeting.scheduledDate}
          cycleName={cycle.name}
          isOpen={!!attendanceMeeting}
          onClose={() => setAttendanceMeeting(null)}
        />
      )}

      {/* Edit Cycle Modal */}
      <Modal
        isOpen={showEditCycleModal}
        onClose={() => setShowEditCycleModal(false)}
        title="עריכת פרטי מחזור"
        size="lg"
      >
        {cycle && (
          <CycleQuickEditForm
            cycle={cycle}
            courses={courses || []}
            branches={branches || []}
            instructors={instructors || []}
            onSubmit={handleUpdateCycle}
            onCancel={() => setShowEditCycleModal(false)}
            isLoading={updateCycle.isPending}
            hasZoom={zoomMeeting?.hasMeeting === true}
            zoomLoading={zoomLoading}
          />
        )}
      </Modal>

      {/* Create Exceptional Meeting Modal */}
      <Modal
        isOpen={showCreateMeetingModal}
        onClose={() => setShowCreateMeetingModal(false)}
        title="יצירת פגישה חריגה"
        size="md"
      >
        {cycle && (
          <CreateMeetingForm
            cycle={cycle}
            instructors={instructors || []}
            registrations={registrations || cycle.registrations || []}
            onSubmit={handleCreateMeeting}
            onCancel={() => setShowCreateMeetingModal(false)}
            isLoading={createMeeting.isPending}
          />
        )}
      </Modal>

      {/* ── Freeze Modal ───────────────────────────── */}
      <Modal
        isOpen={showFreezeModal}
        onClose={() => setShowFreezeModal(false)}
        title="❄️ הקפאת מחזור"
      >
        <div className="space-y-4 p-1" dir="rtl">
          <p className="text-sm text-gray-600">
            הקפאת המחזור תעביר את {cycle?.remainingMeetings || 0} הפגישות הקרובות לסטטוס "נדחה". ניתן לחדש בכל עת.
          </p>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">סיבה להקפאה *</label>
            <textarea
              value={freezeReason}
              onChange={e => setFreezeReason(e.target.value)}
              placeholder="לדוגמה: בקשת הלקוח, חגי בית ספר, מחלה..."
              className="w-full border border-gray-300 rounded-lg p-2 text-sm focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
              rows={3}
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">תאריך חזרה מתוכנן (אופציונלי)</label>
            <input
              type="date"
              value={freezeResumeDate}
              onChange={e => setFreezeResumeDate(e.target.value)}
              className="w-full border border-gray-300 rounded-lg p-2 text-sm focus:ring-2 focus:ring-blue-500"
            />
            <p className="text-xs text-gray-400 mt-1">תקבל תזכורת ביום זה לחדש את המחזור</p>
          </div>
          <div className="flex gap-2 pt-2">
            <button
              onClick={handleFreeze}
              disabled={freezeLoading || !freezeReason.trim()}
              className="btn btn-primary flex-1 disabled:opacity-50"
            >
              {freezeLoading ? 'מקפיא...' : '❄️ הקפא מחזור'}
            </button>
            <button onClick={() => setShowFreezeModal(false)} className="btn btn-secondary">
              ביטול
            </button>
          </div>
        </div>
      </Modal>

      {/* ── Confirm Tentative Modal ───────────────────── */}
      <Modal
        isOpen={showConfirmTentativeModal}
        onClose={() => setShowConfirmTentativeModal(false)}
        title="✓ אישור מחזור טנטטיבי"
      >
        <div className="space-y-4 p-1" dir="rtl">
          <p className="text-sm text-gray-600">
            לאחר האישור המחזור יהפוך לפעיל והמפגשים הטנטטיביים יהפכו למפגשים מתוכננים — כולל תזכורות, שיבוץ למדריך וחיוב.
            פגישת וידאו (למחזור מקוון) נוצרת כרגיל מכרטיס המחזור לאחר האישור.
          </p>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">תאריך התחלה</label>
            <input
              type="date"
              value={confirmStartDate}
              onChange={e => setConfirmStartDate(e.target.value)}
              className="w-full border border-gray-300 rounded-lg p-2 text-sm focus:ring-2 focus:ring-green-500"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">שעת התחלה *</label>
              <input
                type="time"
                value={confirmStartTime}
                onChange={e => setConfirmStartTime(e.target.value)}
                className="w-full border border-gray-300 rounded-lg p-2 text-sm focus:ring-2 focus:ring-green-500"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">שעת סיום *</label>
              <input
                type="time"
                value={confirmEndTime}
                onChange={e => setConfirmEndTime(e.target.value)}
                className="w-full border border-gray-300 rounded-lg p-2 text-sm focus:ring-2 focus:ring-green-500"
              />
            </div>
          </div>
          <div className="flex gap-2 pt-2">
            <button
              onClick={handleConfirmTentative}
              disabled={updateCycle.isPending || !confirmStartTime || !confirmEndTime || confirmStartTime === '00:00'}
              className="btn btn-primary flex-1 disabled:opacity-50"
            >
              {updateCycle.isPending ? 'מאשר...' : '✓ אשר מחזור'}
            </button>
            <button onClick={() => setShowConfirmTentativeModal(false)} className="btn btn-secondary">
              ביטול
            </button>
          </div>
        </div>
      </Modal>

      {/* ── Resume Modal ───────────────────────────── */}
      <Modal
        isOpen={showResumeModal}
        onClose={() => setShowResumeModal(false)}
        title="▶️ חידוש מחזור"
      >
        <div className="space-y-4 p-1" dir="rtl">
          {cycle?.frozenReason && (
            <div className="p-3 bg-blue-50 rounded-lg text-sm text-blue-700">
              <span className="font-medium">סיבת הקפאה:</span> {cycle.frozenReason}
            </div>
          )}
          <p className="text-sm text-gray-600">
            בחר תאריך לפגישה הראשונה — הפגישות הנותרות ייקבעו בהמשך (שבועי, לפי יום המחזור).
          </p>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">תאריך פגישה ראשונה</label>
            <input
              type="date"
              value={resumeNewStartDate}
              onChange={e => setResumeNewStartDate(e.target.value)}
              min={new Date().toISOString().split('T')[0]}
              className="w-full border border-gray-300 rounded-lg p-2 text-sm focus:ring-2 focus:ring-green-500"
            />
          </div>
          <div className="flex gap-2 pt-2">
            <button
              onClick={handleResume}
              disabled={freezeLoading}
              className="btn flex-1 bg-green-600 text-white hover:bg-green-700 disabled:opacity-50"
            >
              {freezeLoading ? 'מחדש...' : '▶️ חדש מחזור'}
            </button>
            <button onClick={() => setShowResumeModal(false)} className="btn btn-secondary">
              ביטול
            </button>
          </div>
        </div>
      </Modal>

      {/* Send Cancellation Form Modal */}
      {sendCancellationReg && (
        <SendCancellationModal
          registration={sendCancellationReg}
          onClose={() => setSendCancellationReg(null)}
        />
      )}
    </>
  );
}

// Send Cancellation Modal
function SendCancellationModal({ registration, onClose }: { registration: Registration; onClose: () => void }) {
  const customer = (registration.student as any)?.customer;
  const [email, setEmail] = useState(customer?.email || '');
  const [phone, setPhone] = useState(customer?.phone || '');
  const [sendEmailChk, setSendEmailChk] = useState(!!customer?.email);
  const [sendWaChk, setSendWaChk] = useState(!!customer?.phone);
  const [loading, setLoading] = useState(false);

  const handleSend = async () => {
    if (!sendEmailChk && !sendWaChk) { alert('בחר לפחות ערוץ שליחה אחד'); return; }
    setLoading(true);
    try {
      await api.post(`/registrations/${registration.id}/send-cancellation-form`, {
        overrideEmail: sendEmailChk ? email || undefined : undefined,
        overridePhone: sendWaChk ? phone || undefined : undefined,
        sendEmail: sendEmailChk,
        sendWhatsApp: sendWaChk,
      });
      alert('טופס ביטול נשלח בהצלחה ✅');
      onClose();
    } catch (err: any) {
      alert(err?.response?.data?.message || 'שגיאה בשליחת טופס ביטול');
    } finally {
      setLoading(false);
    }
  };

  return (
    <Modal isOpen={true} onClose={onClose} title={`שלח טופס ביטול — ${registration.student?.name}`}>
      <div className="p-6 space-y-4">
        <div className="flex items-center gap-3">
          <input type="checkbox" id="chk-email" checked={sendEmailChk} onChange={e => setSendEmailChk(e.target.checked)} className="w-4 h-4" />
          <label htmlFor="chk-email" className="font-medium text-sm">שלח למייל</label>
          {sendEmailChk && (
            <input type="email" value={email} onChange={e => setEmail(e.target.value)} placeholder="כתובת מייל" className="form-input flex-1 text-sm" dir="ltr" />
          )}
        </div>
        <div className="flex items-center gap-3">
          <input type="checkbox" id="chk-wa" checked={sendWaChk} onChange={e => setSendWaChk(e.target.checked)} className="w-4 h-4" />
          <label htmlFor="chk-wa" className="font-medium text-sm">שלח ל-WhatsApp</label>
          {sendWaChk && (
            <input type="tel" value={phone} onChange={e => setPhone(e.target.value)} placeholder="מספר טלפון" className="form-input flex-1 text-sm" dir="ltr" />
          )}
        </div>
        <div className="flex justify-end gap-3 pt-4 border-t">
          <button onClick={onClose} className="btn btn-secondary">ביטול</button>
          <button onClick={handleSend} disabled={loading} className="btn btn-primary">
            {loading ? 'שולח...' : '📤 שלח טופס'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

// Payment Edit Form
interface PaymentEditFormProps {
  registration: Registration;
  onSubmit: (data: Partial<Registration>) => void;
  onCancel: () => void;
  isLoading?: boolean;
}

function PaymentEditForm({ registration, onSubmit, onCancel, isLoading }: PaymentEditFormProps) {
  const [formData, setFormData] = useState<{
    status: RegistrationStatus;
    amount: number;
    paymentStatus: PaymentStatus;
    paymentMethod: string;
    invoiceLink: string;
    notes: string;
    cancellationDate: string;
    cancellationReason: string;
    refundAmount: string;
    refundDate: string;
    creditInvoiceLink: string;
  }>({
    status: registration.status || 'active' as RegistrationStatus,
    amount: registration.amount || 0,
    paymentStatus: registration.paymentStatus || 'unpaid',
    paymentMethod: registration.paymentMethod || '',
    invoiceLink: registration.invoiceLink || '',
    notes: registration.notes || '',
    cancellationDate: registration.cancellationDate ? registration.cancellationDate.split('T')[0] : '',
    cancellationReason: registration.cancellationReason || '',
    refundAmount: registration.refundAmount ? String(registration.refundAmount) : '',
    refundDate: registration.refundDate ? registration.refundDate.split('T')[0] : '',
    creditInvoiceLink: registration.creditInvoiceLink || '',
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const payload: Partial<Registration> = {
      status: formData.status as RegistrationStatus,
      amount: formData.amount ? Number(formData.amount) : undefined,
      paymentStatus: formData.paymentStatus as PaymentStatus,
      paymentMethod: formData.paymentMethod as PaymentMethod || undefined,
      invoiceLink: formData.invoiceLink || undefined,
      notes: formData.notes || undefined,
    };
    if (formData.status === 'cancelled') {
      payload.cancellationDate = formData.cancellationDate || undefined;
      payload.cancellationReason = formData.cancellationReason || undefined;
      payload.refundAmount = formData.refundAmount ? Number(formData.refundAmount) : undefined;
      payload.refundDate = formData.refundDate || undefined;
      payload.creditInvoiceLink = formData.creditInvoiceLink || undefined;
    }
    onSubmit(payload);
  };

  return (
    <form onSubmit={handleSubmit} className="p-6 space-y-4">
      {/* Registration Status */}
      <div>
        <label className="form-label">סטטוס הרשמה</label>
        <select
          value={formData.status}
          onChange={(e) => setFormData({ ...formData, status: e.target.value as RegistrationStatus })}
          className="form-input"
        >
          <option value="registered">נרשם</option>
          <option value="active">פעיל</option>
          <option value="completed">הושלם</option>
          <option value="pending_cancellation">ממתין לביטול</option>
          <option value="cancelled">בוטל</option>
        </select>
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div>
          <label className="form-label">סכום לתשלום (₪)</label>
          <input
            type="number"
            value={formData.amount}
            onChange={(e) => setFormData({ ...formData, amount: Number(e.target.value) })}
            className="form-input"
            min="0"
            step="0.01"
          />
        </div>

        <div>
          <label className="form-label">סטטוס תשלום</label>
          <select
            value={formData.paymentStatus}
            onChange={(e) => setFormData({ ...formData, paymentStatus: e.target.value as PaymentStatus })}
            className="form-input"
          >
            <option value="unpaid">לא שולם</option>
            <option value="partial">שולם חלקית</option>
            <option value="paid">שולם במלואו</option>
            <option value="refunded">זוכה (בוטל בחשבונית זיכוי)</option>
          </select>
        </div>

        <div>
          <label className="form-label">אמצעי תשלום</label>
          <select
            value={formData.paymentMethod}
            onChange={(e) => setFormData({ ...formData, paymentMethod: e.target.value })}
            className="form-input"
          >
            <option value="">בחר...</option>
            <option value="credit">אשראי</option>
            <option value="transfer">העברה בנקאית</option>
            <option value="cash">מזומן</option>
            <option value="standing_order">הוראת קבע</option>
            <option value="institutional">מוסד</option>
          </select>
        </div>

        <div>
          <label className="form-label">קישור לחשבונית</label>
          <div className="flex gap-2 items-center">
            <input
              type="url"
              value={formData.invoiceLink}
              onChange={(e) => setFormData({ ...formData, invoiceLink: e.target.value })}
              className="form-input flex-1"
              dir="ltr"
              placeholder="https://..."
            />
            {formData.invoiceLink && (
              <a
                href={formData.invoiceLink}
                target="_blank"
                rel="noopener noreferrer"
                className="flex-shrink-0 px-3 py-2 bg-blue-50 hover:bg-blue-100 text-blue-600 rounded-lg text-sm font-medium transition-colors border border-blue-200"
                title="פתח חשבונית"
              >
                🔗 פתח
              </a>
            )}
          </div>
        </div>

        <div className="col-span-2">
          <label className="form-label">הערות</label>
          <textarea
            value={formData.notes}
            onChange={(e) => setFormData({ ...formData, notes: e.target.value })}
            className="form-input"
            rows={2}
          />
        </div>
      </div>

      {formData.status === 'cancelled' && (
        <div className="border-t pt-4 space-y-3">
          <h4 className="text-sm font-semibold text-red-600">פרטי ביטול</h4>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="form-label">תאריך ביטול</label>
              <input type="date" className="form-input" value={formData.cancellationDate} onChange={(e) => setFormData({...formData, cancellationDate: e.target.value})} />
            </div>
            <div>
              <label className="form-label">סכום זיכוי (₪)</label>
              <input type="number" className="form-input" value={formData.refundAmount} onChange={(e) => setFormData({...formData, refundAmount: e.target.value})} min="0" />
            </div>
            <div className="col-span-2">
              <label className="form-label">סיבת ביטול</label>
              <textarea className="form-input" value={formData.cancellationReason} onChange={(e) => setFormData({...formData, cancellationReason: e.target.value})} rows={2} />
            </div>
            <div>
              <label className="form-label">תאריך זיכוי</label>
              <input type="date" className="form-input" value={formData.refundDate} onChange={(e) => setFormData({...formData, refundDate: e.target.value})} />
            </div>
            <div>
              <label className="form-label">לינק חשבונית זיכוי</label>
              <input type="url" className="form-input" placeholder="https://..." value={formData.creditInvoiceLink} onChange={(e) => setFormData({...formData, creditInvoiceLink: e.target.value})} dir="ltr" />
            </div>
          </div>
        </div>
      )}

      <div className="flex justify-end gap-3 pt-4 border-t">
        <button type="button" onClick={onCancel} className="btn btn-secondary">
          ביטול
        </button>
        <button type="submit" className="btn btn-primary" disabled={isLoading}>
          {isLoading ? 'שומר...' : 'שמור'}
        </button>
      </div>
    </form>
  );
}

// Meeting Update Form
interface MeetingUpdateFormProps {
  meeting: Meeting;
  instructors: { id: string; name: string; isActive: boolean }[];
  cycleType?: CycleType;
  registrations: Registration[];
  defaultInstructorId?: string;
  defaultActivityType?: ActivityType;
  onUpdate: (data: { status?: MeetingStatus; nature?: MeetingNature; instructorId?: string; registrationId?: string | null; activityType?: ActivityType; topic?: string; notes?: string; scheduledDate?: string; startTime?: string; endTime?: string; recallBotEnabled?: boolean; zoomJoinUrl?: string | null; zoomMeetingId?: string | null; zoomHostKey?: string | null }) => void;
  onCancel: () => void;
  isLoading?: boolean;
  isAdmin?: boolean;
}

function MeetingUpdateForm({ meeting, instructors, cycleType, registrations, defaultInstructorId, defaultActivityType, onUpdate, onCancel, isLoading, isAdmin = false }: MeetingUpdateFormProps) {
  const formatTimeForInput = (time: string | Date | undefined): string => {
    if (!time) return '16:00';
    if (typeof time === 'string') {
      if (time.includes('T')) {
        const date = new Date(time);
        return `${date.getUTCHours().toString().padStart(2, '0')}:${date.getUTCMinutes().toString().padStart(2, '0')}`;
      }
      return time.substring(0, 5);
    }
    const date = new Date(time);
    return `${date.getUTCHours().toString().padStart(2, '0')}:${date.getUTCMinutes().toString().padStart(2, '0')}`;
  };

  const formatDateForInput = (dateStr: string): string => {
    const date = new Date(dateStr);
    return date.toISOString().split('T')[0];
  };

  const [status, setStatus] = useState(meeting.status);
  const [nature, setNature] = useState<MeetingNature>(meeting.nature || 'regular');
  const [instructorId, setInstructorId] = useState(meeting.instructor?.id || defaultInstructorId || '');
  const [registrationId, setRegistrationId] = useState(meeting.registrationId || meeting.registration?.id || '');
  const [activityType, setActivityType] = useState<ActivityType>(meeting.activityType || defaultActivityType || 'frontal');
  const [topic, setTopic] = useState(meeting.topic || '');
  const [notes, setNotes] = useState(meeting.notes || '');
  const [recallBotEnabled, setRecallBotEnabled] = useState(!!meeting.recallBotEnabled);
  const [scheduledDate, setScheduledDate] = useState(formatDateForInput(meeting.scheduledDate));
  const [startTime, setStartTime] = useState(formatTimeForInput(meeting.startTime));
  const [endTime, setEndTime] = useState(formatTimeForInput(meeting.endTime));
  const [zoomJoinUrl, setZoomJoinUrl] = useState((meeting as any).zoomJoinUrl || '');
  const [zoomMeetingId, setZoomMeetingId] = useState((meeting as any).zoomMeetingId || '');
  const [zoomHostKey, setZoomHostKey] = useState((meeting as any).zoomHostKey || '');
  const trialRegistrations = registrations.filter((registration) =>
    ['active', 'registered', 'trial'].includes(registration.status)
  );
  const registrationLabel = (registration: Registration) => {
    const studentName = registration.student?.name || 'תלמיד ללא שם';
    const customerName = registration.student?.customer?.name;
    const phone = registration.student?.customer?.phone;
    return [studentName, customerName, phone].filter(Boolean).join(' | ');
  };

  const formatDateDisplay = (dateStr: string) => {
    return new Date(dateStr).toLocaleDateString('he-IL', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
    });
  };

  const handleSubmit = () => {
    const originalDate = formatDateForInput(meeting.scheduledDate);
    const originalStart = formatTimeForInput(meeting.startTime);
    const originalEnd = formatTimeForInput(meeting.endTime);

    onUpdate({
      status,
      nature: nature !== (meeting.nature || 'regular') ? nature : undefined,
      instructorId: instructorId !== (meeting.instructor?.id || defaultInstructorId) ? instructorId : undefined,
      registrationId: registrationId !== (meeting.registrationId || meeting.registration?.id || '') ? (registrationId || null) : undefined,
      activityType: activityType !== (meeting.activityType || defaultActivityType) ? activityType : undefined,
      topic: topic || undefined,
      notes: notes || undefined,
      recallBotEnabled: recallBotEnabled !== !!meeting.recallBotEnabled ? recallBotEnabled : undefined,
      scheduledDate: scheduledDate !== originalDate ? scheduledDate : undefined,
      startTime: startTime !== originalStart ? startTime : undefined,
      endTime: endTime !== originalEnd ? endTime : undefined,
      zoomJoinUrl: zoomJoinUrl !== ((meeting as any).zoomJoinUrl || '') ? (zoomJoinUrl || null) : undefined,
      zoomMeetingId: zoomMeetingId !== ((meeting as any).zoomMeetingId || '') ? (zoomMeetingId || null) : undefined,
      zoomHostKey: zoomHostKey !== ((meeting as any).zoomHostKey || '') ? (zoomHostKey || null) : undefined,
    });
  };

  return (
    <div className="p-6 space-y-4">
      {/* Date and Time Section - Admin only */}
      {isAdmin && (
        <div className="grid grid-cols-3 gap-3">
          <div>
            <label className="form-label">תאריך</label>
            <input
              type="date"
              value={scheduledDate}
              onChange={(e) => setScheduledDate(e.target.value)}
              className="form-input"
            />
          </div>
          <div>
            <label className="form-label">שעת התחלה</label>
            <input
              type="time"
              value={startTime}
              onChange={(e) => setStartTime(e.target.value)}
              className="form-input"
            />
          </div>
          <div>
            <label className="form-label">שעת סיום</label>
            <input
              type="time"
              value={endTime}
              onChange={(e) => setEndTime(e.target.value)}
              className="form-input"
            />
          </div>
        </div>
      )}
      
      {/* Display date for instructors (read-only) */}
      {!isAdmin && (
        <div className="bg-gray-50 rounded-lg p-4">
          <p className="text-sm text-gray-500">תאריך המפגש</p>
          <p className="font-medium">{formatDateDisplay(meeting.scheduledDate)}</p>
        </div>
      )}

      {/* Instructor dropdown - Admin only */}
      {isAdmin && (
        <div>
          <label className="form-label">מדריך</label>
          <select
            value={instructorId}
            onChange={(e) => setInstructorId(e.target.value)}
            className="form-input"
          >
            {instructors.filter(i => i.isActive).map((instructor) => (
              <option key={instructor.id} value={instructor.id}>
                {instructor.name}
              </option>
            ))}
          </select>
        </div>
      )}

      {isAdmin && cycleType === 'trial_private' && (
        <div>
          <label className="form-label">תלמיד/הרשמה לשיעור ניסיון</label>
          <select
            value={registrationId}
            onChange={(e) => setRegistrationId(e.target.value)}
            className="form-input"
          >
            <option value="">בחר תלמיד</option>
            {trialRegistrations.map((registration) => (
              <option key={registration.id} value={registration.id}>
                {registrationLabel(registration)}
              </option>
            ))}
          </select>
        </div>
      )}

      <div>
        <label className="form-label">סטטוס</label>
        <div className="grid grid-cols-2 gap-3">
          <button
            type="button"
            onClick={() => setStatus('scheduled')}
            className={`p-3 rounded-lg border-2 flex items-center gap-2 transition-colors ${
              status === 'scheduled'
                ? 'border-blue-500 bg-blue-50 text-blue-700'
                : 'border-gray-200 hover:border-gray-300'
            }`}
          >
            <Clock size={20} />
            <span>מתוכנן</span>
          </button>
          <button
            type="button"
            onClick={() => setStatus('completed')}
            className={`p-3 rounded-lg border-2 flex items-center gap-2 transition-colors ${
              status === 'completed'
                ? 'border-green-500 bg-green-50 text-green-700'
                : 'border-gray-200 hover:border-gray-300'
            }`}
          >
            <CheckCircle size={20} />
            <span>התקיים</span>
          </button>
          <button
            type="button"
            onClick={() => setStatus('cancelled')}
            className={`p-3 rounded-lg border-2 flex items-center gap-2 transition-colors ${
              status === 'cancelled'
                ? 'border-red-500 bg-red-50 text-red-700'
                : 'border-gray-200 hover:border-gray-300'
            }`}
          >
            <XCircle size={20} />
            <span>בוטל</span>
          </button>
          <button
            type="button"
            onClick={() => setStatus('postponed')}
            className={`p-3 rounded-lg border-2 flex items-center gap-2 transition-colors ${
              status === 'postponed'
                ? 'border-orange-500 bg-orange-50 text-orange-700'
                : 'border-gray-200 hover:border-gray-300'
            }`}
          >
            <CalendarX size={20} />
            <span>נדחה</span>
          </button>
        </div>
      </div>

      <div>
        <label className="form-label">סוג פעילות</label>
        <select
          value={activityType}
          onChange={(e) => setActivityType(e.target.value as ActivityType)}
          className="form-input"
        >
          <option value="frontal">פרונטלי</option>
          <option value="online">אונליין</option>
          <option value="private_lesson">פרטי</option>
        </select>
        <p className="text-xs text-gray-500 mt-1">משפיע על חישוב התשלום למדריך</p>
      </div>

      <div>
        <label className="form-label">אופי הפגישה</label>
        <select
          value={nature}
          onChange={(e) => setNature(e.target.value as MeetingNature)}
          className="form-input"
        >
          {Object.entries(meetingNatureHebrew).map(([value, label]) => (
            <option key={value} value={value}>{label}</option>
          ))}
        </select>
        {nature === 'no_revenue' && (
          <p className="text-xs text-gray-500 mt-1">
            פגישה ללא הכנסה — תשלום המדריך יחושב כרגיל כהוצאה.
          </p>
        )}
      </div>

      <div>
        <label className="form-label">נושא השיעור</label>
        <input
          type="text"
          value={topic}
          onChange={(e) => setTopic(e.target.value)}
          className="form-input"
          placeholder="מה נלמד בשיעור?"
        />
      </div>

      <div>
        <label className="form-label">הערות</label>
        <textarea
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          className="form-input"
          rows={3}
          placeholder="הערות נוספות..."
        />
      </div>

      <label className="flex items-start gap-3 cursor-pointer rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2">
        <input
          type="checkbox"
          checked={recallBotEnabled}
          onChange={(e) => setRecallBotEnabled(e.target.checked)}
          disabled={!!meeting.recallBotId}
          className="mt-1 rounded border-gray-300 text-emerald-600 focus:ring-emerald-500 disabled:opacity-50"
        />
        <span>
          <span className="block text-sm font-medium text-emerald-900">
            הפעל Recall bot לפגישה
          </span>
          <span className="block text-xs text-emerald-800 mt-1">
            מיועד רק לפגישת Google Meet. אם כבר הוזמן בוט, לא ניתן לכבות אותו מהטופס.
          </span>
        </span>
      </label>

      {/* Zoom Fields - Admin only */}
      {isAdmin && (
        <div className="border-t pt-4">
          <h4 className="font-medium text-gray-900 flex items-center gap-2 mb-3">
            <Video size={18} className="text-blue-600" />
            פרטי Zoom
          </h4>
          <div className="space-y-3">
            <div>
              <label className="form-label">לינק לכניסה (Join URL)</label>
              <input
                type="url"
                value={zoomJoinUrl}
                onChange={(e) => setZoomJoinUrl(e.target.value)}
                className="form-input"
                placeholder="https://zoom.us/j/..."
                dir="ltr"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="form-label">Meeting ID</label>
                <input
                  type="text"
                  value={zoomMeetingId}
                  onChange={(e) => setZoomMeetingId(e.target.value)}
                  className="form-input"
                  placeholder="123 456 7890"
                  dir="ltr"
                />
              </div>
              <div>
                <label className="form-label">קוד מארח (Host Key)</label>
                <input
                  type="text"
                  value={zoomHostKey}
                  onChange={(e) => setZoomHostKey(e.target.value)}
                  className="form-input"
                  placeholder="123456"
                  dir="ltr"
                />
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Meeting Expenses */}
      <div className="border-t pt-4">
        <h4 className="font-medium text-gray-900 flex items-center gap-2 mb-3">
          <Receipt size={18} />
          הוצאות נלוות
        </h4>
        <MeetingExpenses 
          meetingId={meeting.id} 
          isAdmin={isAdmin}
          canSubmit={true}
        />
      </div>

      <div className="flex justify-end gap-3 pt-4 border-t">
        <button type="button" onClick={onCancel} className="btn btn-secondary">
          ביטול
        </button>
        <button
          onClick={handleSubmit}
          className="btn btn-primary"
          disabled={isLoading}
        >
          {isLoading ? 'שומר...' : 'שמור'}
        </button>
      </div>
    </div>
  );
}

// Bulk Edit Form
interface BulkEditFormProps {
  instructors: { id: string; name: string; isActive: boolean }[];
  onSubmit: (data: { instructorId?: string; status?: MeetingStatus }) => void;
  onRecalculate: () => void;
  onCancel: () => void;
  isLoading?: boolean;
  isRecalculating?: boolean;
}

function BulkEditForm({ instructors, onSubmit, onRecalculate, onCancel, isLoading, isRecalculating }: BulkEditFormProps) {
  const [updateInstructor, setUpdateInstructor] = useState(false);
  const [updateStatus, setUpdateStatus] = useState(false);
  const [instructorId, setInstructorId] = useState('');
  const [status, setStatus] = useState<MeetingStatus>('scheduled');

  const handleSubmit = () => {
    const data: { instructorId?: string; status?: MeetingStatus } = {};
    if (updateInstructor && instructorId) {
      data.instructorId = instructorId;
    }
    if (updateStatus) {
      data.status = status;
    }
    if (Object.keys(data).length === 0) {
      alert('יש לבחור לפחות שדה אחד לעדכון');
      return;
    }
    onSubmit(data);
  };

  return (
    <div className="p-6 space-y-6">
      <p className="text-sm text-gray-500">
        בחר את השדות שברצונך לעדכן עבור כל הפגישות שנבחרו:
      </p>

      {/* Update Instructor */}
      <div className="border rounded-lg p-4">
        <label className="flex items-center gap-3 cursor-pointer">
          <input
            type="checkbox"
            checked={updateInstructor}
            onChange={(e) => setUpdateInstructor(e.target.checked)}
            className="rounded border-gray-300"
          />
          <span className="font-medium">שנה מדריך</span>
        </label>
        {updateInstructor && (
          <div className="mt-4">
            <select
              value={instructorId}
              onChange={(e) => setInstructorId(e.target.value)}
              className="form-input"
            >
              <option value="">בחר מדריך...</option>
              {instructors.filter(i => i.isActive).map((instructor) => (
                <option key={instructor.id} value={instructor.id}>
                  {instructor.name}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      {/* Update Status */}
      <div className="border rounded-lg p-4">
        <label className="flex items-center gap-3 cursor-pointer">
          <input
            type="checkbox"
            checked={updateStatus}
            onChange={(e) => setUpdateStatus(e.target.checked)}
            className="rounded border-gray-300"
          />
          <span className="font-medium">שנה סטטוס</span>
        </label>
        {updateStatus && (
          <div className="mt-4 grid grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() => setStatus('scheduled')}
              className={`p-3 rounded-lg border-2 flex items-center gap-2 transition-colors ${
                status === 'scheduled'
                  ? 'border-blue-500 bg-blue-50 text-blue-700'
                  : 'border-gray-200 hover:border-gray-300'
              }`}
            >
              <Clock size={20} />
              <span>מתוכנן</span>
            </button>
            <button
              type="button"
              onClick={() => setStatus('completed')}
              className={`p-3 rounded-lg border-2 flex items-center gap-2 transition-colors ${
                status === 'completed'
                  ? 'border-green-500 bg-green-50 text-green-700'
                  : 'border-gray-200 hover:border-gray-300'
              }`}
            >
              <CheckCircle size={20} />
              <span>התקיים</span>
            </button>
            <button
              type="button"
              onClick={() => setStatus('cancelled')}
              className={`p-3 rounded-lg border-2 flex items-center gap-2 transition-colors ${
                status === 'cancelled'
                  ? 'border-red-500 bg-red-50 text-red-700'
                  : 'border-gray-200 hover:border-gray-300'
              }`}
            >
              <XCircle size={20} />
              <span>בוטל</span>
            </button>
            <button
              type="button"
              onClick={() => setStatus('postponed')}
              className={`p-3 rounded-lg border-2 flex items-center gap-2 transition-colors ${
                status === 'postponed'
                  ? 'border-orange-500 bg-orange-50 text-orange-700'
                  : 'border-gray-200 hover:border-gray-300'
              }`}
            >
              <CalendarX size={20} />
              <span>נדחה</span>
            </button>
          </div>
        )}
      </div>

      <div className="flex justify-between pt-4 border-t">
        <button
          type="button"
          onClick={onRecalculate}
          className="btn btn-secondary flex items-center gap-2"
          disabled={isRecalculating}
        >
          <RefreshCcw size={16} className={isRecalculating ? 'animate-spin' : ''} />
          {isRecalculating ? 'מחשב...' : 'חשב מחדש'}
        </button>
        <div className="flex gap-3">
          <button type="button" onClick={onCancel} className="btn btn-secondary">
            ביטול
          </button>
          <button
            onClick={handleSubmit}
            className="btn btn-primary"
            disabled={isLoading || (!updateInstructor && !updateStatus)}
          >
            {isLoading ? 'מעדכן...' : 'עדכן פגישות'}
          </button>
        </div>
      </div>
    </div>
  );
}

// Cycle Quick Edit Form
interface CycleQuickEditFormProps {
  cycle: Cycle;
  courses: Course[];
  branches: Branch[];
  instructors: Instructor[];
  onSubmit: (data: Partial<Cycle>) => void;
  onCancel: () => void;
  isLoading?: boolean;
  hasZoom?: boolean;
  zoomLoading?: boolean;
}

function CycleQuickEditForm({ cycle, courses, branches, instructors, onSubmit, onCancel, isLoading, hasZoom, zoomLoading }: CycleQuickEditFormProps) {
  // Disable schedule fields if has zoom OR if zoom is still loading (for online cycles)
  const scheduleFieldsLocked = hasZoom || (cycle.activityType === 'online' && zoomLoading);
  const formatDateForInput = (date: string | Date | undefined): string => {
    if (!date) return '';
    const d = new Date(date);
    return d.toISOString().split('T')[0];
  };

  const { data: instOrdersData } = useInstitutionalOrders({ limit: 500 });
  const institutionalOrders: any[] = (instOrdersData as any)?.data || [];

  const [formData, setFormData] = useState({
    name: cycle.name,
    courseId: cycle.courseId || cycle.course?.id || '',
    branchId: cycle.branchId || cycle.branch?.id || '',
    instructorId: cycle.instructorId || cycle.instructor?.id || '',
    institutionalOrderId: cycle.institutionalOrderId || '',
    type: cycle.type,
    status: cycle.status,
    startDate: formatDateForInput(cycle.startDate),
    dayOfWeek: cycle.dayOfWeek,
    startTime: cycle.startTime ? formatTimeForInput(cycle.startTime) : '16:00',
    endTime: cycle.endTime ? formatTimeForInput(cycle.endTime) : '17:00',
    totalMeetings: cycle.totalMeetings,
    pricePerStudent: cycle.pricePerStudent || 0,
    defaultRegistrationAmount: cycle.defaultRegistrationAmount || 0,
    meetingRevenue: cycle.meetingRevenue || 0,
    includesVat: false,
    instructorPaymentMode: (cycle.instructorPaymentMode || 'hourly') as InstructorPaymentMode,
    instructorDailyRate: cycle.instructorDailyRate || 0,
    instructorTravelPerDay: cycle.instructorTravelPerDay != null ? String(Number(cycle.instructorTravelPerDay)) : '',
    ...billingUnitsFromCycle(cycle),
    studentCount: cycle.studentCount || 0,
    maxStudents: cycle.maxStudents || 15,
    minimumStudentsThreshold: cycle.minimumStudentsThreshold || 0,
    activityType: cycle.activityType || 'frontal',
    location: cycle.location || '',
    recallBotEnabled: !!cycle.recallBotEnabled,
  });

  const [regenerateMeetings, setRegenerateMeetings] = useState(false);
  const originalStartDate = formatDateForInput(cycle.startDate);
  const originalDayOfWeek = cycle.dayOfWeek;
  const originalStartTime = cycle.startTime ? formatTimeForInput(cycle.startTime) : '16:00';
  const originalEndTime = cycle.endTime ? formatTimeForInput(cycle.endTime) : '17:00';
  
  // Check if schedule fields changed
  const scheduleChanged = formData.startDate !== originalStartDate ||
    formData.dayOfWeek !== originalDayOfWeek ||
    formData.startTime !== originalStartTime ||
    formData.endTime !== originalEndTime;

  function formatTimeForInput(time: string | Date): string {
    if (!time) return '16:00';
    if (typeof time === 'string') {
      if (time.includes('T')) {
        const date = new Date(time);
        return `${date.getUTCHours().toString().padStart(2, '0')}:${date.getUTCMinutes().toString().padStart(2, '0')}`;
      }
      return time.substring(0, 5);
    }
    const date = new Date(time);
    return `${date.getUTCHours().toString().padStart(2, '0')}:${date.getUTCMinutes().toString().padStart(2, '0')}`;
  }

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    
    // Location is mandatory for frontal cycles (online/private have no physical location)
    if (formData.activityType === 'frontal' && !formData.location.trim()) {
      alert('יש למלא מיקום/עיר למחזור פרונטלי');
      return;
    }

    if (formData.instructorPaymentMode === 'daily' && Number(formData.instructorDailyRate) <= 0) {
      alert('יש להזין עלות יומית למדריך');
      return;
    }
    
    // Calculate duration from times
    const [startHour, startMin] = formData.startTime.split(':').map(Number);
    const [endHour, endMin] = formData.endTime.split(':').map(Number);
    const durationMinutes = (endHour * 60 + endMin) - (startHour * 60 + startMin);

    // If schedule fields are locked and schedule changed, prevent submit
    if (scheduleFieldsLocked && scheduleChanged) {
      alert('לא ניתן לשנות ימים ושעות כשיש פגישת זום. יש למחוק את הזום קודם.');
      return;
    }

    // If schedule changed, regenerate meetings
    const shouldRegenerate = scheduleChanged && regenerateMeetings;
    
    // Amounts entered here are always before VAT. VAT is not HaiTech revenue.
    let meetingRevenueValue = Number(formData.meetingRevenue);
    const defaultRegistrationAmountValue = Number(formData.defaultRegistrationAmount);

    onSubmit({
      name: formData.name,
      courseId: formData.courseId,
      branchId: formData.branchId,
      instructorId: formData.instructorId,
      type: formData.type as CycleType,
      status: formData.status as CycleStatus,
      startDate: formData.startDate,
      dayOfWeek: formData.dayOfWeek as DayOfWeek,
      startTime: formData.startTime,
      endTime: formData.endTime,
      durationMinutes: durationMinutes > 0 ? durationMinutes : 60,
      totalMeetings: Number(formData.totalMeetings),
      pricePerStudent: formData.type === 'institutional_per_child' ? Number(formData.pricePerStudent) : null,
      defaultRegistrationAmount: defaultRegistrationAmountValue > 0 ? defaultRegistrationAmountValue : null,
      meetingRevenue: (formData.type === 'institutional_fixed' || formData.type === 'trial_private') ? meetingRevenueValue : undefined,
      revenueIncludesVat: formData.type === 'institutional_fixed' ? false : undefined,
      instructorPaymentMode: formData.instructorPaymentMode,
      instructorDailyRate: formData.instructorPaymentMode === 'daily' ? Number(formData.instructorDailyRate) : null,
      instructorTravelPerDay: formData.instructorTravelPerDay === '' ? null : Number(formData.instructorTravelPerDay),
      ...billingUnitsPayload(formData, String(formData.type)),
      studentCount: formData.type === 'institutional_per_child' ? Number(formData.studentCount) : undefined,
      maxStudents: Number(formData.maxStudents),
      minimumStudentsThreshold: Number(formData.minimumStudentsThreshold) > 0 ? Number(formData.minimumStudentsThreshold) : null,
      activityType: formData.activityType as ActivityType,
      location: formData.location.trim() || null,
      recallBotEnabled: formData.recallBotEnabled,
      institutionalOrderId: formData.institutionalOrderId || null,
      regenerateMeetings: shouldRegenerate,
    } as any);
  };

  return (
    <form onSubmit={handleSubmit} className="p-6 space-y-4">
      <div className="grid grid-cols-2 gap-4">
        <div className="col-span-2">
          <label className="form-label">שם המחזור</label>
          <input
            type="text"
            value={formData.name}
            onChange={(e) => setFormData({ ...formData, name: e.target.value })}
            className="form-input"
            required
          />
        </div>

        <div>
          <label className="form-label">קורס</label>
          <select
            value={formData.courseId}
            onChange={(e) => setFormData({ ...formData, courseId: e.target.value })}
            className="form-input"
          >
            <option value="">בחר קורס</option>
            {courses.map((course) => (
              <option key={course.id} value={course.id}>{course.name}</option>
            ))}
          </select>
        </div>

        <div>
          <label className="form-label">סניף</label>
          <select
            value={formData.branchId}
            onChange={(e) => setFormData({ ...formData, branchId: e.target.value })}
            className="form-input"
          >
            <option value="">בחר סניף</option>
            {branches.map((branch) => (
              <option key={branch.id} value={branch.id}>{branch.name}</option>
            ))}
          </select>
        </div>

        <div>
          <label className="form-label">מדריך</label>
          <select
            value={formData.instructorId}
            onChange={(e) => setFormData({ ...formData, instructorId: e.target.value })}
            className="form-input"
          >
            <option value="">בחר מדריך</option>
            {instructors.filter(i => i.isActive).map((instructor) => (
              <option key={instructor.id} value={instructor.id}>{instructor.name}</option>
            ))}
          </select>
        </div>

        <div className="col-span-2">
          <label className="form-label">הזמנה מוסדית (אופציונלי)</label>
          <select
            value={formData.institutionalOrderId}
            onChange={(e) => setFormData({ ...formData, institutionalOrderId: e.target.value })}
            className="form-input"
          >
            <option value="">ללא הזמנה מוסדית</option>
            {institutionalOrders.map((order: any) => (
              <option key={order.id} value={order.id}>
                {order.orderName || order.orderNumber || order.id}
                {order.branch?.name ? ` — ${order.branch.name}` : ''}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="form-label">סוג מחזור</label>
          <select
            value={formData.type}
            onChange={(e) => setFormData({ ...formData, type: e.target.value as CycleType })}
            className="form-input"
          >
            <option value="private">פרטי</option>
            <option value="group">קבוצתי</option>
            <option value="institutional_per_child">מוסדי (לפי ילד)</option>
            <option value="institutional_fixed">מוסדי (סכום קבוע)</option>
          </select>
        </div>

        <div>
          <label className="form-label">סטטוס</label>
          <select
            value={formData.status}
            onChange={(e) => setFormData({ ...formData, status: e.target.value as CycleStatus })}
            className="form-input"
          >
            <option value="active">פעיל</option>
            <option value="completed">הושלם</option>
            <option value="cancelled">בוטל</option>
          </select>
        </div>

        <div>
          <label className="form-label">תשלום מדריך</label>
          <select
            value={formData.instructorPaymentMode}
            onChange={(e) => setFormData({ ...formData, instructorPaymentMode: e.target.value as InstructorPaymentMode })}
            className="form-input"
          >
            <option value="hourly">לפי שעות</option>
            <option value="daily">יומי גלובלי</option>
          </select>
        </div>

        {formData.instructorPaymentMode === 'daily' && (
          <div>
            <label className="form-label">עלות יומית למדריך</label>
            <input
              type="number"
              value={formData.instructorDailyRate}
              onChange={(e) => setFormData({ ...formData, instructorDailyRate: Number(e.target.value) })}
              className="form-input"
              min="1"
            />
          </div>
        )}

        <div>
          <label className="form-label">נסיעות למדריך ליום עבודה</label>
          <input
            type="number"
            value={formData.instructorTravelPerDay}
            onChange={(e) => setFormData({ ...formData, instructorTravelPerDay: e.target.value })}
            className="form-input"
            min="0"
            placeholder="ללא נסיעות"
          />
          <p className="mt-1 text-xs text-gray-500">פעם אחת לכל יום עבודה פרונטלי (לא לכל מפגש). אם למדריך כמה מחזורים באותו יום – משולם הסכום הגבוה ביניהם. מחליף לא מקבל אוטומטית.</p>
        </div>

        {formData.type === 'institutional_fixed' && (
          <div className="col-span-full">
            <BillingUnitsFields
              value={formData}
              orderId={formData.institutionalOrderId || cycle.institutionalOrderId}
              onChange={(next) => setFormData({ ...formData, ...next })}
            />
          </div>
        )}

        <div>
          <label className="form-label">תאריך התחלה {scheduleFieldsLocked && <span className="text-red-500 text-xs">(נעול - יש זום)</span>}</label>
          <input
            type="date"
            value={formData.startDate}
            onChange={(e) => setFormData({ ...formData, startDate: e.target.value })}
            className={`form-input ${scheduleFieldsLocked ? 'bg-gray-100 cursor-not-allowed' : ''}`}
            disabled={scheduleFieldsLocked}
          />
        </div>

        {/* Warning when has Zoom and trying to change schedule */}
        {scheduleFieldsLocked && scheduleChanged && (
          <div className="col-span-2 bg-red-50 border border-red-200 rounded-lg p-3">
            <span className="text-sm text-red-800">
              <strong>⚠️ לא ניתן לשנות ימים ושעות כשיש פגישת זום.</strong><br />
              יש למחוק את הזום קודם ואז לערוך את המחזור.
            </span>
          </div>
        )}

        {/* Regenerate meetings option when schedule changes (only if no Zoom) */}
        {!scheduleFieldsLocked && scheduleChanged && (
          <div className="col-span-2 bg-yellow-50 border border-yellow-200 rounded-lg p-3">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={regenerateMeetings}
                onChange={(e) => setRegenerateMeetings(e.target.checked)}
                className="rounded border-gray-300 text-blue-600"
              />
              <span className="text-sm text-yellow-800">
                <strong>שים לב:</strong> שינית את לוח הזמנים. סמן כדי למחוק פגישות עתידיות וליצור מחדש לפי הנתונים החדשים.
              </span>
            </label>
          </div>
        )}

        <div>
          <label className="form-label">יום בשבוע {scheduleFieldsLocked && <span className="text-red-500 text-xs">(נעול - יש זום)</span>}</label>
          <select
            value={formData.dayOfWeek}
            onChange={(e) => setFormData({ ...formData, dayOfWeek: e.target.value as DayOfWeek })}
            className={`form-input ${scheduleFieldsLocked ? 'bg-gray-100 cursor-not-allowed' : ''}`}
            disabled={scheduleFieldsLocked}
          >
            <option value="sunday">ראשון</option>
            <option value="monday">שני</option>
            <option value="tuesday">שלישי</option>
            <option value="wednesday">רביעי</option>
            <option value="thursday">חמישי</option>
            <option value="friday">שישי</option>
          </select>
        </div>

        <div>
          <label className="form-label">שעת התחלה {scheduleFieldsLocked && <span className="text-red-500 text-xs">(נעול - יש זום)</span>}</label>
          <input
            type="time"
            value={formData.startTime}
            onChange={(e) => setFormData({ ...formData, startTime: e.target.value })}
            className={`form-input ${scheduleFieldsLocked ? 'bg-gray-100 cursor-not-allowed' : ''}`}
            disabled={scheduleFieldsLocked}
          />
        </div>

        <div>
          <label className="form-label">שעת סיום {scheduleFieldsLocked && <span className="text-red-500 text-xs">(נעול - יש זום)</span>}</label>
          <input
            type="time"
            value={formData.endTime}
            onChange={(e) => setFormData({ ...formData, endTime: e.target.value })}
            className={`form-input ${scheduleFieldsLocked ? 'bg-gray-100 cursor-not-allowed' : ''}`}
            disabled={scheduleFieldsLocked}
          />
        </div>

        <div>
          <label className="form-label">סה"כ מפגשים</label>
          <input
            type="number"
            value={formData.totalMeetings}
            onChange={(e) => setFormData({ ...formData, totalMeetings: Number(e.target.value) })}
            className="form-input"
            min="1"
          />
        </div>

        {formData.type === 'institutional_per_child' && (
          <div>
            <label className="form-label">מחיר לתלמיד למפגש לפני מע״מ (₪)</label>
            <input
              type="number"
              value={formData.pricePerStudent}
              onChange={(e) => setFormData({ ...formData, pricePerStudent: Number(e.target.value) })}
              className="form-input"
              min="0"
              step="0.01"
            />
          </div>
        )}

        <div>
          <label className="form-label">סכום הרשמה ברירת מחדל (₪)</label>
          <input
            type="number"
            value={formData.defaultRegistrationAmount}
            onChange={(e) => setFormData({ ...formData, defaultRegistrationAmount: Number(e.target.value) })}
            className="form-input"
            min="0"
            step="0.01"
          />
        </div>

        {(formData.type === 'private' || formData.type === 'trial_private' || formData.type === 'group') && (
          <div>
            <label className="form-label">מחיר לפגישה לפני מע״מ (₪)</label>
            <input
              type="number"
              value={formData.meetingRevenue}
              onChange={(e) => setFormData({ ...formData, meetingRevenue: Number(e.target.value) })}
              className="form-input"
              min="0"
              step="0.01"
              placeholder="0"
            />
          </div>
        )}

        {formData.type === 'institutional_per_child' && (
          <div>
            <label className="form-label">מספר נרשמים</label>
            <input
              type="number"
              value={formData.studentCount}
              onChange={(e) => setFormData({ ...formData, studentCount: Number(e.target.value) })}
              className="form-input"
              min="0"
            />
          </div>
        )}

        <div className="col-span-2 rounded-md border border-blue-200 bg-blue-50 px-3 py-2 text-sm text-blue-900">
          כל המחירים וההכנסות במחזור הם ללא מע״מ. המע״מ מתווסף בנפרד ואינו חלק מההכנסה.
        </div>

        {formData.type === 'institutional_fixed' && (
          <>
            <div>
              <label className="form-label">הכנסה לפגישה לפני מע״מ (₪) *</label>
              <input
                type="number"
                value={formData.meetingRevenue}
                onChange={(e) => setFormData({ ...formData, meetingRevenue: Number(e.target.value) })}
                className="form-input"
                min="0"
                step="0.01"
              />
            </div>
          </>
        )}

        <div>
          <label className="form-label">מקסימום תלמידים</label>
          <input
            type="number"
            value={formData.maxStudents}
            onChange={(e) => setFormData({ ...formData, maxStudents: Number(e.target.value) })}
            className="form-input"
            min="1"
          />
        </div>

        <div>
          <label className="form-label">סף מינימום ילדים למעקב</label>
          <input
            type="number"
            value={formData.minimumStudentsThreshold}
            onChange={(e) => setFormData({ ...formData, minimumStudentsThreshold: Number(e.target.value) })}
            className="form-input"
            min="0"
          />
        </div>

        <div>
          <label className="form-label">סוג פעילות</label>
          <select
            value={formData.activityType}
            onChange={(e) => setFormData({ ...formData, activityType: e.target.value as ActivityType })}
            className="form-input"
          >
            <option value="frontal">פרונטלי</option>
            <option value="online">אונליין</option>
            <option value="private_lesson">שיעור פרטי</option>
          </select>
        </div>

        {formData.activityType === 'frontal' && (
          <div>
            <label className="form-label">מיקום / עיר *</label>
            <input
              type="text"
              value={formData.location}
              onChange={(e) => setFormData({ ...formData, location: e.target.value })}
              className="form-input"
              placeholder="לדוגמה: ירושלים"
            />
          </div>
        )}

        {(formData.activityType === 'online' || formData.activityType === 'private_lesson') && (
          <div className="col-span-2">
            <label className="flex items-start gap-3 cursor-pointer rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2">
              <input
                type="checkbox"
                checked={formData.recallBotEnabled}
                onChange={(e) => setFormData({ ...formData, recallBotEnabled: e.target.checked })}
                className="mt-1 rounded border-gray-300 text-emerald-600 focus:ring-emerald-500"
              />
              <span>
                <span className="block text-sm font-medium text-emerald-900">
                  הפעל Recall bot למחזור
                </span>
                <span className="block text-xs text-emerald-800 mt-1">
                  מיועד רק לפגישות Google Meet. סימון במחזור מסמן גם פגישות עתידיות בלי בוט.
                </span>
              </span>
            </label>
          </div>
        )}
      </div>

      <div className="flex justify-end gap-3 pt-4 border-t">
        <button type="button" onClick={onCancel} className="btn btn-secondary">
          ביטול
        </button>
        <button type="submit" className="btn btn-primary" disabled={isLoading}>
          {isLoading ? 'שומר...' : 'שמור'}
        </button>
      </div>
    </form>
  );
}

// Create Exceptional Meeting Form
interface CreateMeetingFormProps {
  cycle: Cycle;
  instructors: Instructor[];
  registrations: Registration[];
  onSubmit: (data: {
    instructorId: string;
    registrationId?: string;
    scheduledDate: string;
    startTime: string;
    endTime: string;
    withZoom: boolean;
    videoProvider?: 'zoom' | 'google_meet';
    activityType?: string;
    recallBotEnabled?: boolean;
    topic?: string;
    notes?: string;
  }) => void;
  onCancel: () => void;
  isLoading?: boolean;
}

function CreateMeetingForm({ cycle, instructors, registrations, onSubmit, onCancel, isLoading }: CreateMeetingFormProps) {
  const [formData, setFormData] = useState({
    instructorId: cycle.instructorId || cycle.instructor?.id || '',
    registrationId: '',
    scheduledDate: new Date().toISOString().split('T')[0],
    startTime: cycle.startTime ? (typeof cycle.startTime === 'string' ? cycle.startTime.substring(0, 5) : new Date(cycle.startTime).toISOString().substring(11, 16)) : '16:00',
    endTime: cycle.endTime ? (typeof cycle.endTime === 'string' ? cycle.endTime.substring(0, 5) : new Date(cycle.endTime).toISOString().substring(11, 16)) : '17:00',
    withZoom: cycle.activityType === 'online',
    videoProvider: 'google_meet' as 'zoom' | 'google_meet',
    activityType: (cycle.activityType || 'frontal') as string,
    recallBotEnabled: !!cycle.recallBotEnabled,
    topic: '',
    notes: '',
  });
  const trialRegistrations = registrations.filter((registration) =>
    ['active', 'registered', 'trial'].includes(registration.status)
  );
  const registrationLabel = (registration: Registration) => {
    const studentName = registration.student?.name || 'תלמיד ללא שם';
    const customerName = registration.student?.customer?.name;
    const phone = registration.student?.customer?.phone;
    return [studentName, customerName, phone].filter(Boolean).join(' | ');
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onSubmit({
      ...formData,
      registrationId: formData.registrationId || undefined,
    });
  };

  return (
    <form onSubmit={handleSubmit} className="p-6 space-y-4">
      <div className="grid grid-cols-2 gap-4">
        <div>
          <label className="form-label">תאריך *</label>
          <input
            type="date"
            value={formData.scheduledDate}
            onChange={(e) => setFormData({ ...formData, scheduledDate: e.target.value })}
            className="form-input"
            required
          />
        </div>

        <div>
          <label className="form-label">מדריך *</label>
          <select
            value={formData.instructorId}
            onChange={(e) => setFormData({ ...formData, instructorId: e.target.value })}
            className="form-input"
            required
          >
            <option value="">בחר מדריך</option>
            {instructors.filter(i => i.isActive).map((instructor) => (
              <option key={instructor.id} value={instructor.id}>
                {instructor.name}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="form-label">שעת התחלה *</label>
          <input
            type="time"
            value={formData.startTime}
            onChange={(e) => setFormData({ ...formData, startTime: e.target.value })}
            className="form-input"
            required
          />
        </div>

        <div>
          <label className="form-label">שעת סיום *</label>
          <input
            type="time"
            value={formData.endTime}
            onChange={(e) => setFormData({ ...formData, endTime: e.target.value })}
            className="form-input"
            required
          />
        </div>

        <div>
          <label className="form-label">סוג פעילות</label>
          <select
            value={formData.activityType}
            onChange={(e) => setFormData({ ...formData, activityType: e.target.value })}
            className="form-input"
          >
            <option value="frontal">פרונטלי</option>
            <option value="online">אונליין</option>
            <option value="private_lesson">שיעור פרטי</option>
          </select>
        </div>

        {cycle.type === 'trial_private' && (
          <div className="col-span-2">
            <label className="form-label">תלמיד/הרשמה לשיעור ניסיון *</label>
            <select
              value={formData.registrationId}
              onChange={(e) => setFormData({ ...formData, registrationId: e.target.value })}
              className="form-input"
              required
            >
              <option value="">בחר תלמיד</option>
              {trialRegistrations.map((registration) => (
                <option key={registration.id} value={registration.id}>
                  {registrationLabel(registration)}
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="flex items-center">
          <label className="flex items-center gap-2 cursor-pointer mt-6">
            <input
              type="checkbox"
              checked={formData.withZoom}
              onChange={(e) => setFormData({ ...formData, withZoom: e.target.checked })}
              className="rounded border-gray-300 text-blue-600 focus:ring-blue-500"
            />
            <span className="text-sm text-gray-700">צור פגישת וידאו</span>
          </label>
        </div>

        {formData.withZoom && (
          <div>
            <label className="form-label">ספק וידאו</label>
            <select
              value={formData.videoProvider}
              onChange={(e) => setFormData({ ...formData, videoProvider: e.target.value as 'zoom' | 'google_meet' })}
              className="form-input"
            >
              <option value="google_meet">Google Meet</option>
              <option value="zoom">Zoom</option>
            </select>
          </div>
        )}

        {formData.withZoom && formData.videoProvider === 'google_meet' && (
          <div className="col-span-2">
            <label className="flex items-start gap-3 cursor-pointer rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2">
              <input
                type="checkbox"
                checked={formData.recallBotEnabled}
                onChange={(e) => setFormData({ ...formData, recallBotEnabled: e.target.checked })}
                className="mt-1 rounded border-gray-300 text-emerald-600 focus:ring-emerald-500"
              />
              <span>
                <span className="block text-sm font-medium text-emerald-900">
                  הפעל Recall bot לפגישה
                </span>
                <span className="block text-xs text-emerald-800 mt-1">
                  רלוונטי רק אם לפגישה יהיה קישור Google Meet.
                </span>
              </span>
            </label>
          </div>
        )}

        <div className="col-span-2">
          <label className="form-label">נושא</label>
          <input
            type="text"
            value={formData.topic}
            onChange={(e) => setFormData({ ...formData, topic: e.target.value })}
            className="form-input"
            placeholder="נושא הפגישה (אופציונלי)"
          />
        </div>

        <div className="col-span-2">
          <label className="form-label">הערות</label>
          <textarea
            value={formData.notes}
            onChange={(e) => setFormData({ ...formData, notes: e.target.value })}
            className="form-input"
            rows={2}
            placeholder="הערות (אופציונלי)"
          />
        </div>
      </div>

      <div className="flex justify-end gap-3 pt-4 border-t">
        <button type="button" onClick={onCancel} className="btn btn-secondary">
          ביטול
        </button>
        <button type="submit" className="btn btn-primary" disabled={isLoading}>
          {isLoading ? 'יוצר פגישה...' : 'צור פגישה'}
        </button>
      </div>
    </form>
  );
}
