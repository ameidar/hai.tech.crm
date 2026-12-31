import BillingUnitsFields, { billingUnitsFromCycle, billingUnitsPayload, emptyBillingUnits } from '../components/BillingUnitsFields';
import { useState, useMemo, useEffect } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Plus, RefreshCcw, Calendar, Users, Clock, Edit, Trash2, Search, X, Check, CheckSquare, Square, ArrowUpDown, ArrowUp, ArrowDown, Filter, Columns, Download } from 'lucide-react';
import { useCycles, useCourses, useBranches, useInstructors, useCreateCycle, useUpdateCycle, useDeleteCycle, useBulkUpdateCycles, useBulkGenerateMeetings, useViewData, useSyncAllCycles, useInstitutionalOrders, api } from '../hooks/useApi';
import PageHeader from '../components/ui/PageHeader';
import Loading, { SkeletonTable } from '../components/ui/Loading';
import EmptyState from '../components/ui/EmptyState';
import Modal from '../components/ui/Modal';
import SearchableSelect from '../components/ui/SearchableSelect';
import MeetingsExportModal from '../components/MeetingsExportModal';
import ViewSelector from '../components/ViewSelector';
import { useAuth } from '../context/AuthContext';
import { cycleStatusHebrew, cycleTypeHebrew, dayOfWeekHebrew, TENTATIVE_BADGE_CLASS } from '../types';
import type { Cycle, CycleType, CycleStatus, DayOfWeek, ActivityType, InstructorPaymentMode } from '../types';
import { activityTypeHebrew } from '../types';
import { exportMeetingsToExcel } from '../utils/meetingsExcel';

const getRegisteredChildrenCount = (cycle: Cycle) => cycle._count?.registrations ?? cycle.registrations?.length ?? cycle.studentCount ?? 0;

export default function Cycles() {
  const { user } = useAuth();
  const canManageCycles = user?.role === 'admin' || user?.role === 'manager' || user?.role === 'operations_manager';
  const [searchParams, setSearchParams] = useSearchParams();
  const [showAddModal, setShowAddModal] = useState(false);
  const [editingCycle, setEditingCycle] = useState<Cycle | null>(null);
  const [showBulkEditModal, setShowBulkEditModal] = useState(false);
  const [selectedCycles, setSelectedCycles] = useState<Set<string>>(new Set());
  const [activeViewId, setActiveViewId] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'filters' | 'view'>('filters');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [showColumnPicker, setShowColumnPicker] = useState(false);
  const [isExportingMeetings, setIsExportingMeetings] = useState(false);
  const [isExportingCycles, setIsExportingCycles] = useState(false);
  const [showMeetingsExportModal, setShowMeetingsExportModal] = useState(false);

  // Column visibility
  const COLUMN_KEYS = ['name', 'course', 'branch', 'instructor', 'startDate', 'dayOfWeek', 'type', 'pricePerStudent', 'meetingRevenue', 'registeredChildren', 'progress', 'status', 'zoom'] as const;
  const COLUMN_LABELS: Record<string, string> = {
    name: 'שם המחזור',
    course: 'קורס',
    branch: 'סניף',
    instructor: 'מדריך',
    startDate: 'תאריך התחלה',
    dayOfWeek: 'יום ושעה',
    type: 'סוג',
    pricePerStudent: 'מחיר לתלמיד',
    meetingRevenue: 'מחיר לפגישה',
    registeredChildren: 'ילדים רשומים',
    progress: 'התקדמות',
    status: 'סטטוס',
    zoom: 'זום',
  };

  const [columnVisibility, setColumnVisibility] = useState<Record<string, boolean>>(() => {
    const defaultVisibility = Object.fromEntries(COLUMN_KEYS.map(k => [k, true]));
    try {
      const saved = localStorage.getItem('cycles-column-visibility');
      if (saved) return { ...defaultVisibility, ...JSON.parse(saved) };
    } catch {}
    return defaultVisibility;
  });

  useEffect(() => {
    localStorage.setItem('cycles-column-visibility', JSON.stringify(columnVisibility));
  }, [columnVisibility]);

  // Set default filters on first load (no params in URL)
  useEffect(() => {
    if (searchParams.toString() === '') {
      const defaults = new URLSearchParams();
      defaults.set('status', 'active');
      defaults.set('limit', '100');
      setSearchParams(defaults, { replace: true });
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const toggleColumn = (key: string) => {
    setColumnVisibility(prev => ({ ...prev, [key]: !prev[key] }));
  };

  const isColVisible = (key: string) => columnVisibility[key] !== false;

  // Read filters from URL
  const statusFilter = (searchParams.get('status') as CycleStatus) || '';
  const instructorFilter = searchParams.get('instructorId') || '';
  const branchFilter = searchParams.get('branchId') || '';
  const courseFilter = searchParams.get('courseId') || '';
  const dayFilter = (searchParams.get('day') as DayOfWeek) || '';
  const startFromFilter = searchParams.get('startFrom') || '';
  const startToFilter = searchParams.get('startTo') || '';
  const searchQuery = searchParams.get('search') || '';
  const pageSize = parseInt(searchParams.get('limit') || '100');
  const sortField = searchParams.get('sort') || 'name';
  const sortDirection = (searchParams.get('dir') as 'asc' | 'desc') || 'asc';

  // Helper to update URL params
  const updateFilter = (key: string, value: string) => {
    const newParams = new URLSearchParams(searchParams);
    if (value) {
      newParams.set(key, value);
    } else {
      newParams.delete(key);
    }
    setSearchParams(newParams, { replace: true });
  };

  // Filter setters that update URL
  const setStatusFilter = (v: CycleStatus | '') => updateFilter('status', v);
  const setInstructorFilter = (v: string) => updateFilter('instructorId', v);
  const setBranchFilter = (v: string) => updateFilter('branchId', v);
  const setCourseFilter = (v: string) => updateFilter('courseId', v);
  const setDayFilter = (v: DayOfWeek | '') => updateFilter('day', v);
  const setStartFromFilter = (v: string) => updateFilter('startFrom', v);
  const setStartToFilter = (v: string) => updateFilter('startTo', v);
  const setSearchQuery = (v: string) => updateFilter('search', v);
  const setPageSize = (v: number) => updateFilter('limit', v.toString());
  const setSortField = (v: string) => updateFilter('sort', v);
  const setSortDirection = (v: 'asc' | 'desc') => updateFilter('dir', v);

  // Debounce search
  useMemo(() => {
    const timeout = setTimeout(() => setDebouncedSearch(searchQuery), 300);
    return () => clearTimeout(timeout);
  }, [searchQuery]);

  const { data: cycles, isLoading } = useCycles({ 
    status: statusFilter || undefined,
    instructorId: instructorFilter || undefined,
    branchId: branchFilter || undefined,
    courseId: courseFilter || undefined,
    dayOfWeek: dayFilter || undefined,
    startDateFrom: startFromFilter || undefined,
    startDateTo: startToFilter || undefined,
    search: debouncedSearch || undefined,
    limit: pageSize,
  });
  const { data: courses } = useCourses();
  const { data: branches } = useBranches();
  const { data: instructors } = useInstructors();
  const createCycle = useCreateCycle();
  const updateCycle = useUpdateCycle();
  const deleteCycle = useDeleteCycle();
  const bulkUpdateCycles = useBulkUpdateCycles();
  const bulkGenerateMeetings = useBulkGenerateMeetings();
  const syncAllCycles = useSyncAllCycles();
  const { data: viewData, isLoading: viewLoading } = useViewData(activeViewId, []);

  // Determine which data to display based on view mode
  const rawCycles = viewMode === 'view' && viewData?.data 
    ? viewData.data as Cycle[]
    : cycles || [];
  const displayLoading = viewMode === 'view' ? viewLoading : isLoading;

  // Sort cycles
  const displayCycles = useMemo(() => {
    if (!rawCycles.length) return rawCycles;
    
    return [...rawCycles].sort((a, b) => {
      let aVal: any;
      let bVal: any;
      
      switch (sortField) {
        case 'name':
          aVal = a.name || '';
          bVal = b.name || '';
          break;
        case 'course':
          aVal = a.course?.name || '';
          bVal = b.course?.name || '';
          break;
        case 'branch':
          aVal = a.branch?.name || '';
          bVal = b.branch?.name || '';
          break;
        case 'instructor':
          aVal = a.instructor?.name || '';
          bVal = b.instructor?.name || '';
          break;
        case 'startDate':
          aVal = new Date(a.startDate).getTime();
          bVal = new Date(b.startDate).getTime();
          break;
        case 'dayOfWeek':
          const dayOrder = { sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6 };
          aVal = `${dayOrder[a.dayOfWeek] ?? 0}-${a.startTime || ''}`;
          bVal = `${dayOrder[b.dayOfWeek] ?? 0}-${b.startTime || ''}`;
          break;
        case 'type':
          aVal = a.type || '';
          bVal = b.type || '';
          break;
        case 'pricePerStudent':
          aVal = Number(a.pricePerStudent) || 0;
          bVal = Number(b.pricePerStudent) || 0;
          break;
        case 'meetingRevenue':
          aVal = Number(a.revenuePerMeeting ?? a.meetingRevenue) || 0;
          bVal = Number(b.revenuePerMeeting ?? b.meetingRevenue) || 0;
          break;
        case 'registeredChildren':
          aVal = getRegisteredChildrenCount(a);
          bVal = getRegisteredChildrenCount(b);
          break;
        case 'progress':
          aVal = a.totalMeetings > 0 ? a.completedMeetings / a.totalMeetings : 0;
          bVal = b.totalMeetings > 0 ? b.completedMeetings / b.totalMeetings : 0;
          break;
        case 'status':
          aVal = a.status || '';
          bVal = b.status || '';
          break;
        case 'zoom':
          aVal = a.zoomJoinUrl ? 1 : 0;
          bVal = b.zoomJoinUrl ? 1 : 0;
          break;
        default:
          return 0;
      }
      
      if (typeof aVal === 'string') {
        const comparison = aVal.localeCompare(bVal, 'he');
        return sortDirection === 'asc' ? comparison : -comparison;
      }
      
      return sortDirection === 'asc' ? aVal - bVal : bVal - aVal;
    });
  }, [rawCycles, sortField, sortDirection]);

  // Toggle sort
  const handleSort = (field: string) => {
    const newParams = new URLSearchParams(searchParams);
    if (sortField === field) {
      newParams.set('dir', sortDirection === 'asc' ? 'desc' : 'asc');
    } else {
      newParams.set('sort', field);
      newParams.set('dir', 'asc');
    }
    setSearchParams(newParams, { replace: true });
  };

  // Selection helpers
  const toggleCycle = (id: string) => {
    setSelectedCycles(prev => {
      const newSet = new Set(prev);
      if (newSet.has(id)) {
        newSet.delete(id);
      } else {
        newSet.add(id);
      }
      return newSet;
    });
  };

  const toggleAll = () => {
    if (!displayCycles || displayCycles.length === 0) return;
    if (selectedCycles.size === displayCycles.length) {
      setSelectedCycles(new Set());
    } else {
      setSelectedCycles(new Set(displayCycles.map(c => c.id)));
    }
  };

  const handleBulkUpdate = async (data: Partial<Cycle>) => {
    try {
      await bulkUpdateCycles.mutateAsync({
        ids: Array.from(selectedCycles),
        data,
      });
      setSelectedCycles(new Set());
      setShowBulkEditModal(false);
    } catch (error) {
      console.error('Failed to bulk update cycles:', error);
      alert('שגיאה בעדכון המחזורים');
    }
  };

  const handleExportSelectedMeetings = async (month?: string) => {
    if (selectedCycles.size === 0) return;
    setIsExportingMeetings(true);
    try {
      const cycleDetails = await Promise.all(
        Array.from(selectedCycles).map(async (cycleId) => {
          const response = await api.get<Cycle>(`/cycles/${cycleId}`);
          return response.data;
        })
      );

      exportMeetingsToExcel(
        cycleDetails.map((cycle) => ({
          name: cycle.name,
          meetings: cycle.meetings || [],
        })),
        `פגישות - ${cycleDetails.length} מחזורים${month ? ` - ${month}` : ''}`,
        true,
        month ? { month } : undefined
      );
      setShowMeetingsExportModal(false);
    } catch (error) {
      console.error('Failed to export meetings:', error);
      alert('שגיאה בייצוא הפגישות לאקסל');
    } finally {
      setIsExportingMeetings(false);
    }
  };

  const handleExportCycles = async () => {
    setIsExportingCycles(true);
    try {
      const params = new URLSearchParams();
      if (statusFilter) params.set('status', statusFilter);
      if (instructorFilter) params.set('instructorId', instructorFilter);
      if (branchFilter) params.set('branchId', branchFilter);
      if (courseFilter) params.set('courseId', courseFilter);
      if (dayFilter) params.set('dayOfWeek', dayFilter);
      if (startFromFilter) params.set('startDateFrom', startFromFilter);
      if (startToFilter) params.set('startDateTo', startToFilter);
      if (debouncedSearch) params.set('search', debouncedSearch);
      if (sortField) params.set('sort', sortField);
      if (sortDirection) params.set('dir', sortDirection);

      const response = await api.get(`/cycles/export?${params.toString()}`, {
        responseType: 'blob',
      });
      const blob = new Blob([response.data], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      const today = new Date().toISOString().slice(0, 10);
      link.href = url;
      link.download = `מחזורים_${today}.xlsx`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    } catch (error) {
      console.error('Failed to export cycles:', error);
      alert('שגיאה בייצוא המחזורים לאקסל');
    } finally {
      setIsExportingCycles(false);
    }
  };

  const clearFilters = () => {
    setStatusFilter('');
    setInstructorFilter('');
    setBranchFilter('');
    setCourseFilter('');
    setDayFilter('');
    setStartFromFilter('');
    setStartToFilter('');
    setSearchQuery('');
  };

  const hasActiveFilters = statusFilter || instructorFilter || branchFilter || courseFilter || dayFilter || searchQuery;

  const handleDeleteCycle = async (id: string, name: string) => {
    if (window.confirm(`האם למחוק את המחזור "${name}"? פעולה זו תמחק גם את כל הפגישות הקשורות.`)) {
      try {
        await deleteCycle.mutateAsync(id);
      } catch (error) {
        console.error('Failed to delete cycle:', error);
        alert('שגיאה במחיקת המחזור');
      }
    }
  };

  const handleAddCycle = async (data: Partial<Cycle>) => {
    try {
      await createCycle.mutateAsync(data);
      setShowAddModal(false);
    } catch (error) {
      console.error('Failed to create cycle:', error);
    }
  };

  const handleUpdateCycle = async (data: Partial<Cycle>) => {
    if (!editingCycle) return;
    try {
      await updateCycle.mutateAsync({ id: editingCycle.id, data });
      setEditingCycle(null);
    } catch (error) {
      console.error('Failed to update cycle:', error);
      alert('שגיאה בעדכון המחזור');
    }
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

  return (
    <>
      <PageHeader
        title="מחזורים"
        subtitle={`${displayCycles?.length || 0} מחזורים`}
        actions={
          <div className="flex gap-2">
            {canManageCycles && (
              <>
                <button
                  onClick={() => syncAllCycles.mutateAsync(undefined).then(r => alert(`✅ סונכרנו ${(r as any).synced} מחזורים`))}
                  disabled={syncAllCycles.isPending}
                  className="btn btn-secondary flex items-center gap-1"
                  title="סנכרן התקדמות כל המחזורים"
                >
                  {syncAllCycles.isPending ? '⏳' : '🔄'} סנכרן הכל
                </button>
                <button onClick={() => setShowAddModal(true)} className="btn btn-primary" data-testid="add-cycle-btn">
                  <Plus size={18} />
                  מחזור חדש
                </button>
              </>
            )}
          </div>
        }
      />

      <div className="flex-1 p-6 overflow-auto">
        {/* Filters */}
        <div className="mb-6 space-y-4">
          {/* Search - always visible */}
          <div className="flex flex-wrap gap-3 items-center">
            <div className="relative flex-1 min-w-[150px] max-w-md">
              <Search size={18} className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="חיפוש לפי שם מחזור..."
                className="form-input pr-10 w-full"
                data-testid="search-input"
              />
            </div>

            {/* Mobile filter toggle */}
            <button
              onClick={() => {
                const el = document.getElementById('cycles-filters');
                if (el) el.classList.toggle('hidden');
              }}
              className="md:hidden btn btn-secondary flex items-center gap-1 min-h-[44px]"
            >
              <Filter size={16} />
              סינון
              {hasActiveFilters && <span className="w-2 h-2 rounded-full bg-blue-500" />}
            </button>

            {/* Clear filters button */}
            {hasActiveFilters && (
              <button
                onClick={clearFilters}
                className="btn btn-secondary flex items-center gap-1 min-h-[44px]"
              >
                <X size={16} />
                <span className="hidden md:inline">נקה סינון</span>
              </button>
            )}

            {/* Column picker */}
            <div className="relative hidden md:block">
              <button
                onClick={() => setShowColumnPicker(prev => !prev)}
                className="btn btn-secondary flex items-center gap-1 min-h-[44px]"
              >
                <Columns size={16} />
                עמודות
              </button>
              {showColumnPicker && (
                <>
                  <div className="fixed inset-0 z-30" onClick={() => setShowColumnPicker(false)} />
                  <div className="absolute left-0 top-full mt-1 z-40 bg-white border border-gray-200 rounded-lg shadow-lg py-2 min-w-[180px]">
                    {COLUMN_KEYS.map(key => (
                      <label key={key} className="flex items-center gap-2 px-3 py-1.5 hover:bg-gray-50 cursor-pointer text-sm">
                        <input
                          type="checkbox"
                          checked={isColVisible(key)}
                          onChange={() => toggleColumn(key)}
                          className="rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                        />
                        {COLUMN_LABELS[key]}
                      </label>
                    ))}
                  </div>
                </>
              )}
            </div>

            <button
              onClick={handleExportCycles}
              disabled={isExportingCycles || displayLoading}
              className="btn btn-secondary flex items-center gap-1 min-h-[44px]"
              title="ייצוא תצוגת המחזורים לאקסל"
            >
              <Download size={16} />
              <span className="hidden md:inline">{isExportingCycles ? 'מייצא...' : 'ייצא לאקסל'}</span>
              <span className="md:hidden">ייצא</span>
            </button>
          </div>

          {/* Collapsible filters - hidden on mobile by default */}
          <div id="cycles-filters" className="hidden md:flex flex-wrap gap-3 items-center">
            <div className="w-full md:w-44">
              <SearchableSelect
                value={instructorFilter}
                onChange={setInstructorFilter}
                options={(instructors || []).map((instructor) => ({ value: instructor.id, label: instructor.name }))}
                placeholder="כל המדריכים"
                searchPlaceholder="חפש מדריך..."
              />
            </div>
            <div className="w-full md:w-44">
              <SearchableSelect
                value={branchFilter}
                onChange={setBranchFilter}
                options={(branches || []).map((branch) => ({ value: branch.id, label: branch.name }))}
                placeholder="כל הסניפים"
                searchPlaceholder="חפש סניף..."
              />
            </div>
            <div className="w-full md:w-44">
              <SearchableSelect
                value={courseFilter}
                onChange={setCourseFilter}
                options={(courses || []).map((course) => ({ value: course.id, label: course.name }))}
                placeholder="כל הקורסים"
                searchPlaceholder="חפש קורס..."
              />
            </div>
            <div className="w-1/2 md:w-28">
              <select value={dayFilter} onChange={(e) => setDayFilter(e.target.value as DayOfWeek | '')} className="form-input w-full">
                <option value="">כל הימים</option>
                <option value="sunday">ראשון</option>
                <option value="monday">שני</option>
                <option value="tuesday">שלישי</option>
                <option value="wednesday">רביעי</option>
                <option value="thursday">חמישי</option>
                <option value="friday">שישי</option>
              </select>
            </div>
            <div className="w-1/2 md:w-32">
              <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value as CycleStatus | '')} className="form-input w-full">
                <option value="">כל הסטטוסים</option>
                <option value="active">פעיל</option>
                <option value="completed">הושלם</option>
                <option value="cancelled">בוטל</option>
                <option value="frozen">❄️ מוקפא</option>
                <option value="retainer">💼 ריטיינר</option>
                <option value="tentative">טנטטיבי</option>
              </select>
            </div>
            <div className="w-1/2 md:w-40">
              <input
                type="date"
                value={startFromFilter}
                onChange={(e) => setStartFromFilter(e.target.value)}
                className="form-input w-full"
                title="התחילו מתאריך"
                placeholder="התחילו מ-"
              />
            </div>
            <div className="w-1/2 md:w-40">
              <input
                type="date"
                value={startToFilter}
                onChange={(e) => setStartToFilter(e.target.value)}
                className="form-input w-full"
                title="התחילו עד תאריך"
                placeholder="התחילו עד-"
              />
            </div>
            <div className="hidden md:block w-28">
              <select value={pageSize} onChange={(e) => setPageSize(Number(e.target.value))} className="form-input">
                <option value={50}>50</option>
                <option value={100}>100</option>
                <option value={200}>200</option>
                <option value={500}>הכל</option>
              </select>
            </div>
            <div className="hidden md:block">
              <ViewSelector entity="cycles" onApplyView={() => {}} onViewSelect={(viewId) => { setActiveViewId(viewId); if (viewId) { setViewMode('view'); } else { setViewMode('filters'); } }} />
            </div>
          </div>

        </div>

        {/* Bulk Actions Bar */}
        {selectedCycles.size > 0 && (
          <div className="mb-4 p-4 bg-blue-50 border border-blue-200 rounded-lg flex items-center justify-between">
            <div className="flex items-center gap-3">
              <CheckSquare size={20} className="text-blue-600" />
              <span className="font-medium text-blue-900">
                {selectedCycles.size} מחזורים נבחרו
              </span>
            </div>
            <div className="flex items-center gap-2">
              {canManageCycles && (
                <>
                  <button
                    onClick={() => setShowBulkEditModal(true)}
                    className="btn btn-primary flex items-center gap-2"
                  >
                    <Edit size={16} />
                    עריכה גורפת
                  </button>
                  <button
                    onClick={async () => {
                      if (confirm(`האם ליצור פגישות ל-${selectedCycles.size} מחזורים?`)) {
                        try {
                          const result = await bulkGenerateMeetings.mutateAsync(Array.from(selectedCycles));
                          alert(result.message);
                          setSelectedCycles(new Set());
                        } catch (error: any) {
                          alert(error.message || 'שגיאה ביצירת פגישות');
                        }
                      }
                    }}
                    disabled={bulkGenerateMeetings.isPending}
                    className="btn btn-success flex items-center gap-2"
                  >
                    <Calendar size={16} />
                    {bulkGenerateMeetings.isPending ? 'יוצר...' : 'צור פגישות'}
                  </button>
                </>
              )}
              <button
                onClick={() => setShowMeetingsExportModal(true)}
                disabled={isExportingMeetings}
                className="btn btn-secondary flex items-center gap-2"
                title="ייצוא פגישות המחזורים שנבחרו לאקסל"
              >
                <Download size={16} />
                {isExportingMeetings ? 'מייצא...' : 'פלט פגישות'}
              </button>
              <button
                onClick={() => setSelectedCycles(new Set())}
                className="btn btn-secondary"
              >
                בטל בחירה
              </button>
            </div>
          </div>
        )}

        <MeetingsExportModal
          isOpen={showMeetingsExportModal}
          onClose={() => setShowMeetingsExportModal(false)}
          onExport={handleExportSelectedMeetings}
          isExporting={isExportingMeetings}
          title={`פלט פגישות - ${selectedCycles.size} מחזורים`}
        />

        {displayLoading ? (
          <SkeletonTable rows={8} columns={12} />
        ) : displayCycles && displayCycles.length > 0 ? (
          <>
          {/* Mobile card view */}
          <div className="md:hidden space-y-2">
            {displayCycles.map((cycle) => {
              const progress = cycle.totalMeetings > 0 ? (cycle.completedMeetings / cycle.totalMeetings) * 100 : 0;
              return (
                <Link
                  key={cycle.id}
                  to={`/cycles/${cycle.id}`}
                  className="block bg-white rounded-lg border border-gray-100 p-4 shadow-sm active:bg-gray-50"
                >
                  <div className="flex items-center justify-between mb-1">
                    <span className="font-semibold text-blue-600 text-sm">{cycle.name}</span>
                    <span className={`badge text-xs ${cycle.status === 'active' ? 'badge-success' : cycle.status === 'completed' ? 'badge-info' : cycle.status === 'frozen' ? 'badge-secondary' : cycle.status === 'tentative' ? TENTATIVE_BADGE_CLASS : cycle.status === 'retainer' ? 'badge-warning' : 'badge-danger'}`}>
                      {cycleStatusHebrew[cycle.status]}
                    </span>
                  </div>
                  <p className="text-sm text-gray-600">{cycle.instructor?.name || '-'} • {cycle.branch?.name || '-'}</p>
                  <div className="flex items-center justify-between mt-2">
                    <span className="text-xs text-gray-500">{dayOfWeekHebrew[cycle.dayOfWeek]} {formatTime(cycle.startTime)}</span>
                    <span className="text-xs text-gray-500">{cycle.completedMeetings}/{cycle.totalMeetings} מפגשים</span>
                  </div>
                  <div className="mt-2 h-1.5 bg-gray-200 rounded-full overflow-hidden">
                    <div className="h-full bg-gradient-to-r from-blue-500 to-blue-600 rounded-full" style={{ width: `${progress}%` }} />
                  </div>
                </Link>
              );
            })}
          </div>

          {/* Desktop table view */}
          <div className="hidden md:block bg-white rounded-xl shadow-sm border border-gray-100 overflow-hidden">
            <div className="overflow-x-auto">
              <table data-testid="cycles-table">
                <thead>
                  <tr>
                    <th className="w-12">
                      <button
                        onClick={toggleAll}
                        className="p-1 hover:bg-gray-200 rounded transition-colors"
                        title={selectedCycles.size === displayCycles.length ? 'בטל הכל' : 'בחר הכל'}
                      >
                        {selectedCycles.size === displayCycles.length ? (
                          <CheckSquare size={18} className="text-blue-600" />
                        ) : selectedCycles.size > 0 ? (
                          <CheckSquare size={18} className="text-blue-400" />
                        ) : (
                          <Square size={18} className="text-gray-400" />
                        )}
                      </button>
                    </th>
                    {COLUMN_KEYS.filter(isColVisible).map(col => (
                      <th key={col} className="cursor-pointer hover:bg-gray-50" onClick={() => handleSort(col)}>
                        <div className="flex items-center gap-1">
                          {COLUMN_LABELS[col]}
                          {sortField === col ? (sortDirection === 'asc' ? <ArrowUp size={14} /> : <ArrowDown size={14} />) : <ArrowUpDown size={14} className="text-gray-300" />}
                        </div>
                      </th>
                    ))}
                    {canManageCycles && <th>פעולות</th>}
                  </tr>
                </thead>
                <tbody>
                  {displayCycles.map((cycle, index) => (
                    <tr 
                      key={cycle.id} 
                      className={`
                        ${selectedCycles.has(cycle.id) ? 'bg-blue-50 hover:bg-blue-100' : ''}
                        transition-colors duration-150
                      `}
                    >
                      <td>
                        <button
                          onClick={() => toggleCycle(cycle.id)}
                          className="p-1 hover:bg-gray-100 rounded transition-colors"
                        >
                          {selectedCycles.has(cycle.id) ? (
                            <CheckSquare size={18} className="text-blue-600" />
                          ) : (
                            <Square size={18} className="text-gray-400 hover:text-gray-600" />
                          )}
                        </button>
                      </td>
                      {isColVisible('name') && (
                        <td>
                          <Link to={`/cycles/${cycle.id}`} className="text-blue-600 hover:text-blue-800 hover:underline font-medium">
                            {cycle.name}
                          </Link>
                        </td>
                      )}
                      {isColVisible('course') && (
                        <td>
                          {cycle.course ? (
                            <Link to={`/courses?search=${encodeURIComponent(cycle.course.name)}`} className="text-blue-600 hover:text-blue-800 hover:underline">
                              {cycle.course.name}
                            </Link>
                          ) : <span className="text-gray-400">-</span>}
                        </td>
                      )}
                      {isColVisible('branch') && (
                        <td>
                          {cycle.branch ? (
                            <Link to={`/branches?search=${encodeURIComponent(cycle.branch.name)}`} className="text-blue-600 hover:text-blue-800 hover:underline">
                              {cycle.branch.name}
                            </Link>
                          ) : <span className="text-gray-400">-</span>}
                        </td>
                      )}
                      {isColVisible('instructor') && (
                        <td>
                          {cycle.instructor ? (
                            <Link to={`/instructors?search=${encodeURIComponent(cycle.instructor.name)}`} className="text-blue-600 hover:text-blue-800 hover:underline">
                              {cycle.instructor.name}
                            </Link>
                          ) : <span className="text-gray-400">-</span>}
                        </td>
                      )}
                      {isColVisible('startDate') && (
                        <td className="text-gray-600">
                          {new Date(cycle.startDate).toLocaleDateString('he-IL')}
                        </td>
                      )}
                      {isColVisible('dayOfWeek') && (
                        <td>
                          <div className="flex items-center gap-1.5 text-gray-700">
                            <Clock size={14} className="text-gray-400" />
                            <span>{dayOfWeekHebrew[cycle.dayOfWeek]} {formatTime(cycle.startTime)}</span>
                          </div>
                        </td>
                      )}
                      {isColVisible('type') && (
                        <td>
                          <span className={`badge ${(cycle.type === 'private' || cycle.type === 'trial_private') ? 'badge-warning' : 'badge-info'}`}>
                            {cycleTypeHebrew[cycle.type]}
                          </span>
                        </td>
                      )}
                      {isColVisible('pricePerStudent') && (
                        <td className="text-gray-600">
                          {cycle.pricePerStudent || cycle.defaultRegistrationAmount
                            ? `₪${Number(cycle.pricePerStudent || cycle.defaultRegistrationAmount).toLocaleString()}`
                            : '-'}
                        </td>
                      )}
                      {isColVisible('meetingRevenue') && (
                        <td className="text-gray-600">
                          {(cycle.revenuePerMeeting || cycle.meetingRevenue)
                            ? `₪${Number(cycle.revenuePerMeeting ?? cycle.meetingRevenue).toLocaleString()}`
                            : '-'}
                        </td>
                      )}
                      {isColVisible('registeredChildren') && (
                        <td className="text-gray-600">
                          <div className="flex items-center gap-1.5">
                            <Users size={14} className="text-gray-400" />
                            <span className="tabular-nums">{getRegisteredChildrenCount(cycle).toLocaleString('he-IL')}</span>
                          </div>
                        </td>
                      )}
                      {isColVisible('progress') && (
                        <td>
                          <div className="flex items-center gap-2">
                            <div className="w-20 h-2 bg-gray-200 rounded-full overflow-hidden">
                              <div
                                className="h-full bg-gradient-to-r from-blue-500 to-blue-600 rounded-full transition-all duration-300"
                                style={{ width: `${(cycle.completedMeetings / cycle.totalMeetings) * 100}%` }}
                              />
                            </div>
                            <span className="text-sm text-gray-500 tabular-nums">
                              {cycle.completedMeetings}/{cycle.totalMeetings}
                            </span>
                          </div>
                        </td>
                      )}
                      {isColVisible('status') && (
                        <td>
                          <span className={`badge ${
                            cycle.status === 'active' ? 'badge-success' :
                            cycle.status === 'completed' ? 'badge-info' : cycle.status === 'frozen' ? 'badge-secondary' : cycle.status === 'tentative' ? TENTATIVE_BADGE_CLASS : cycle.status === 'retainer' ? 'badge-warning' : 'badge-danger'
                          }`}>
                            {cycleStatusHebrew[cycle.status]}
                          </span>
                        </td>
                      )}
                      {isColVisible('zoom') && (
                        <td>
                          {cycle.zoomJoinUrl ? (
                            <a href={cycle.zoomJoinUrl} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:text-blue-800 hover:underline text-sm">
                              🔗 קישור
                            </a>
                          ) : <span className="text-gray-400">-</span>}
                        </td>
                      )}
                      {canManageCycles && (
                        <td>
                          <div className="flex items-center gap-1">
                            <button
                              onClick={() => setEditingCycle(cycle)}
                              className="icon-btn icon-btn-primary"
                              title="עריכה"
                            >
                              <Edit size={16} />
                            </button>
                            <button
                              onClick={() => handleDeleteCycle(cycle.id, cycle.name)}
                              className="icon-btn icon-btn-danger"
                              title="מחיקה"
                            >
                              <Trash2 size={16} />
                            </button>
                          </div>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
          </>
        ) : (
          <EmptyState
            icon={<RefreshCcw size={40} />}
            title="אין מחזורים"
            description="עדיין לא נוספו מחזורים למערכת. צור מחזור חדש כדי להתחיל!"
            action={
              <button onClick={() => setShowAddModal(true)} className="btn btn-primary">
                <Plus size={18} />
                הוסף מחזור ראשון
              </button>
            }
          />
        )}
      </div>

      {/* Add Cycle Modal */}
      <Modal
        isOpen={showAddModal}
        onClose={() => setShowAddModal(false)}
        title="מחזור חדש"
        size="xl"
      >
        <CycleForm
          courses={courses || []}
          branches={branches || []}
          instructors={instructors || []}
          onSubmit={handleAddCycle}
          onCancel={() => setShowAddModal(false)}
          isLoading={createCycle.isPending}
        />
      </Modal>

      {/* Edit Cycle Modal */}
      <Modal
        isOpen={!!editingCycle}
        onClose={() => setEditingCycle(null)}
        title="עריכת מחזור"
        size="xl"
      >
        {editingCycle && (
          <CycleEditForm
            cycle={editingCycle}
            courses={courses || []}
            branches={branches || []}
            instructors={instructors || []}
            onSubmit={handleUpdateCycle}
            onCancel={() => setEditingCycle(null)}
            isLoading={updateCycle.isPending}
          />
        )}
      </Modal>

      {/* Bulk Edit Modal */}
      <Modal
        isOpen={showBulkEditModal}
        onClose={() => setShowBulkEditModal(false)}
        title={`עריכה גורפת - ${selectedCycles.size} מחזורים`}
        size="lg"
      >
        <BulkEditForm
          selectedCount={selectedCycles.size}
          instructors={instructors || []}
          courses={courses || []}
          branches={branches || []}
          onSubmit={handleBulkUpdate}
          onCancel={() => setShowBulkEditModal(false)}
          isLoading={bulkUpdateCycles.isPending}
        />
      </Modal>
    </>
  );
}

// Cycle Form
interface CycleFormProps {
  courses: { id: string; name: string }[];
  branches: { id: string; name: string }[];
  instructors: { id: string; name: string }[];
  onSubmit: (data: Partial<Cycle>) => void;
  onCancel: () => void;
  isLoading?: boolean;
}

function CycleForm({ courses, branches, instructors, onSubmit, onCancel, isLoading }: CycleFormProps) {
  const [formData, setFormData] = useState({
    name: '',
    courseId: '',
    branchId: '',
    instructorId: '',
    institutionalOrderId: '',
    type: 'private' as CycleType,
    startDate: '',
    endDate: '',
    dayOfWeek: 'sunday' as DayOfWeek,
    startTime: '16:00',
    endTime: '17:30',
    durationMinutes: 90,
    totalMeetings: 12,
    pricePerStudent: 0,
    defaultRegistrationAmount: 0,
    meetingRevenue: 0,
    includesVat: false,
    instructorPaymentMode: 'hourly' as InstructorPaymentMode,
    instructorDailyRate: 0,
    instructorTravelPerDay: '',
    ...emptyBillingUnits,
    studentCount: 0,
    maxStudents: 15,
    minimumStudentsThreshold: 0,
    sendParentReminders: true,
    recallBotEnabled: false,
    isOnline: false,
    activityType: 'frontal' as ActivityType,
    location: '',
    // 'tentative' = activity not yet confirmed: meetings only feed the forecast, no side effects.
    status: 'active' as 'active' | 'tentative',
  });

  const [useSpecificDates, setUseSpecificDates] = useState(false);
  const [specificDates, setSpecificDates] = useState<string[]>([]);
  const [newDateInput, setNewDateInput] = useState('');

  const { data: instOrdersData } = useInstitutionalOrders({ limit: 500 });
  const institutionalOrders: any[] = (instOrdersData as any)?.data || [];
  const isInstitutionalType = formData.type === 'institutional_per_child' || formData.type === 'institutional_fixed';
  const isTentative = formData.status === 'tentative';

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();

    if (!formData.courseId || !formData.branchId || !formData.instructorId) {
      alert('יש לבחור קורס, סניף ומדריך');
      return;
    }

    if (isInstitutionalType && !formData.institutionalOrderId) {
      alert('חובה לשייך הזמנה מוסדית למחזור מסוג מוסדי');
      return;
    }

    if (useSpecificDates && specificDates.length === 0) {
      alert('יש להוסיף לפחות תאריך אחד');
      return;
    }

    // Location is mandatory for frontal cycles (online/private have no physical location)
    if (formData.activityType === 'frontal' && !formData.location.trim()) {
      alert('יש למלא מיקום/עיר למחזור פרונטלי');
      return;
    }

    if (formData.instructorPaymentMode === 'daily' && Number(formData.instructorDailyRate) <= 0) {
      alert('יש להזין עלות יומית למדריך');
      return;
    }

    if (!isTentative && (!formData.startTime || !formData.endTime)) {
      alert('יש להזין שעת התחלה וסיום');
      return;
    }
    
    const priceValue = Number(formData.pricePerStudent);
    const defaultRegistrationAmountValue = Number(formData.defaultRegistrationAmount);
    let meetingRevenueValue = Number(formData.meetingRevenue);
    const studentCountValue = Number(formData.studentCount);
    const maxStudentsValue = Number(formData.maxStudents);
    const minimumStudentsThresholdValue = Number(formData.minimumStudentsThreshold);
    
    // Amounts entered here are always before VAT. VAT is not HaiTech revenue.
    
    // Calculate duration from start/end times (a tentative cycle may have no times yet)
    const hasTimes = Boolean(formData.startTime && formData.endTime);
    const [startHour, startMin] = hasTimes ? formData.startTime.split(':').map(Number) : [0, 0];
    const [endHour, endMin] = hasTimes ? formData.endTime.split(':').map(Number) : [0, 0];
    const calculatedDuration = (endHour * 60 + endMin) - (startHour * 60 + startMin);
    const durationMinutes = calculatedDuration > 0 ? calculatedDuration : Number(formData.durationMinutes);
    
    const submitData: any = {
      ...formData,
      durationMinutes,
      totalMeetings: Number(formData.totalMeetings),
      institutionalOrderId: isInstitutionalType ? formData.institutionalOrderId : undefined,
      pricePerStudent: formData.type === 'institutional_per_child' && priceValue > 0 ? priceValue : undefined,
      defaultRegistrationAmount: defaultRegistrationAmountValue > 0 ? defaultRegistrationAmountValue : null,
      meetingRevenue: (formData.type === 'institutional_fixed' || formData.type === 'trial_private') && meetingRevenueValue > 0 ? meetingRevenueValue : undefined,
      instructorPaymentMode: formData.instructorPaymentMode,
      instructorDailyRate: formData.instructorPaymentMode === 'daily' ? Number(formData.instructorDailyRate) : null,
      instructorTravelPerDay: formData.instructorTravelPerDay === '' ? null : Number(formData.instructorTravelPerDay),
      ...billingUnitsPayload(formData, String(formData.type)),
      studentCount: formData.type === 'institutional_per_child' && studentCountValue > 0 ? studentCountValue : undefined,
      maxStudents: maxStudentsValue > 0 ? maxStudentsValue : undefined,
      minimumStudentsThreshold: minimumStudentsThresholdValue > 0 ? minimumStudentsThresholdValue : null,
    };
    if (formData.type === 'institutional_fixed') {
      submitData.revenueIncludesVat = false;
    }
    delete submitData.includesVat;
    if (!hasTimes) {
      // Tentative without final times — the server stores a placeholder slot.
      delete submitData.startTime;
      delete submitData.endTime;
    }
    // Remove endDate if empty - it will be calculated automatically
    if (!submitData.endDate) {
      delete submitData.endDate;
    }
    if (useSpecificDates && specificDates.length > 0) {
      const sorted = [...specificDates].sort();
      submitData.specificDates = sorted;
      submitData.totalMeetings = sorted.length;
      submitData.startDate = sorted[0];
      const dayNames: DayOfWeek[] = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
      submitData.dayOfWeek = dayNames[new Date(sorted[0] + 'T00:00:00').getDay()];
    }
    onSubmit(submitData);
  };

  return (
    <form onSubmit={handleSubmit} className="p-6 space-y-4">
      <div className="grid grid-cols-2 gap-4">
        <div className="col-span-2">
          <label className="form-label">שם המחזור *</label>
          <input
            type="text"
            value={formData.name}
            onChange={(e) => setFormData({ ...formData, name: e.target.value })}
            className="form-input"
            placeholder="לדוגמה: מיינקראפט JS - אורט באר שבע - סמסטר א"
            required
          />
        </div>

        <div>
          <label className="form-label">קורס *</label>
          <SearchableSelect
            value={formData.courseId}
            onChange={(value) => setFormData({ ...formData, courseId: value })}
            options={courses.map((course) => ({ value: course.id, label: course.name }))}
            placeholder="חפש קורס"
            searchPlaceholder="חפש קורס..."
            allowClear={false}
          />
        </div>

        <div>
          <label className="form-label">סניף *</label>
          <SearchableSelect
            value={formData.branchId}
            onChange={(value) => setFormData({ ...formData, branchId: value })}
            options={branches.map((branch) => ({ value: branch.id, label: branch.name }))}
            placeholder="חפש סניף"
            searchPlaceholder="חפש סניף..."
            allowClear={false}
          />
        </div>

        <div>
          <label className="form-label">מדריך *</label>
          <SearchableSelect
            value={formData.instructorId}
            onChange={(value) => setFormData({ ...formData, instructorId: value })}
            options={instructors.map((instructor) => ({ value: instructor.id, label: instructor.name }))}
            placeholder="חפש מדריך"
            searchPlaceholder="חפש מדריך..."
            allowClear={false}
          />
        </div>

        <div>
          <label className="form-label">סוג מחזור *</label>
          <select
            value={formData.type}
            onChange={(e) => {
              const type = e.target.value as CycleType;
              // Per-meeting institutional cycles (schools) have no paying parent — reminders default off.
              setFormData({ ...formData, type, sendParentReminders: type !== 'institutional_fixed' });
            }}
            className="form-input"
          >
            <option value="private">פרטי</option>
            <option value="trial_private">שיעור ניסיון פרטי</option>
            <option value="group">קבוצתי</option>
            <option value="institutional_per_child">מוסדי (פר ילד)</option>
            <option value="institutional_fixed">מוסדי (סכום קבוע)</option>
          </select>
        </div>

        <div>
          <label className="form-label">סטטוס</label>
          <select
            value={formData.status}
            onChange={(e) => setFormData({ ...formData, status: e.target.value as 'active' | 'tentative' })}
            className="form-input"
            data-testid="cycle-create-status"
          >
            <option value="active">פעיל</option>
            <option value="tentative">טנטטיבי (טרם אושר)</option>
          </select>
          {isTentative && (
            <p className="text-xs text-gray-500 mt-1">
              המפגשים ייכנסו לתחזית כהכנסה טנטטיבית בלבד — ללא תזכורות, הודעות, קישורי וידאו, שיבוץ למדריך, חיוב או שכר. שעות אינן חובה.
            </p>
          )}
        </div>

        {isInstitutionalType && (
          <div className="col-span-2">
            <label className="form-label">הזמנה מוסדית *</label>
            <select
              value={formData.institutionalOrderId}
              onChange={(e) => setFormData({ ...formData, institutionalOrderId: e.target.value })}
              className="form-input"
              required
            >
              <option value="">בחר הזמנה מוסדית</option>
              {institutionalOrders.map((order: any) => (
                <option key={order.id} value={order.id}>
                  {order.orderName || order.orderNumber || order.id}
                  {order.branch?.name ? ` — ${order.branch.name}` : ''}
                </option>
              ))}
            </select>
          </div>
        )}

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
              orderId={formData.institutionalOrderId}
              onChange={(next) => setFormData({ ...formData, ...next })}
            />
          </div>
        )}
      </div>

      <div className="border-t pt-4">
        <h4 className="font-medium text-gray-700 mb-4">תאריכים</h4>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="form-label">תאריך התחלה *</label>
            <input
              type="date"
              value={formData.startDate}
              onChange={(e) => setFormData({ ...formData, startDate: e.target.value })}
              className="form-input"
              required
            />
          </div>

          <div>
            <label className="form-label">תאריך סיום</label>
            <input
              type="date"
              value={formData.endDate}
              onChange={(e) => setFormData({ ...formData, endDate: e.target.value })}
              className="form-input"
            />
            <p className="text-xs text-gray-500 mt-1">אופציונלי - יחושב אוטומטית לפי מספר המפגשים וחגים</p>
          </div>
        </div>
      </div>

      <div className="border-t pt-4">
        <h4 className="font-medium text-gray-700 mb-4">לוח זמנים</h4>

        <div className="mb-4">
          <label className="inline-flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={useSpecificDates}
              onChange={(e) => setUseSpecificDates(e.target.checked)}
              className="h-4 w-4 rounded border-gray-300 text-blue-600"
            />
            <span className="text-sm text-gray-700">תאריכים ספציפיים (לא שבועי קבוע)</span>
          </label>
          {useSpecificDates && (
            <p className="text-xs text-gray-500 mt-1">הזן את התאריכים המדויקים של המפגשים. מספר המפגשים יחושב אוטומטית.</p>
          )}
        </div>

        {useSpecificDates ? (
          <div className="space-y-3">
            <div className="flex gap-2 items-end">
              <div className="flex-1">
                <label className="form-label">הוסף תאריך</label>
                <input
                  type="date"
                  value={newDateInput}
                  onChange={(e) => setNewDateInput(e.target.value)}
                  className="form-input"
                />
              </div>
              <button
                type="button"
                onClick={() => {
                  if (newDateInput && !specificDates.includes(newDateInput)) {
                    setSpecificDates(prev => [...prev, newDateInput].sort());
                    setNewDateInput('');
                  }
                }}
                disabled={!newDateInput || specificDates.includes(newDateInput)}
                className="px-3 py-2 bg-blue-600 text-white text-sm rounded hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                הוסף
              </button>
            </div>

            {specificDates.length > 0 && (
              <div>
                <p className="text-sm text-gray-600 mb-2">{specificDates.length} מפגשים:</p>
                <div className="flex flex-wrap gap-2">
                  {specificDates.map(date => (
                    <span key={date} className="inline-flex items-center gap-1 px-2 py-1 bg-blue-50 text-blue-700 text-sm rounded-full border border-blue-200">
                      {new Date(date + 'T00:00:00').toLocaleDateString('he-IL', { weekday: 'short', day: 'numeric', month: 'numeric' })}
                      <button
                        type="button"
                        onClick={() => setSpecificDates(prev => prev.filter(d => d !== date))}
                        className="text-blue-400 hover:text-red-500 mr-1"
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              </div>
            )}

            {specificDates.length === 0 && (
              <p className="text-sm text-amber-600">יש להוסיף לפחות תאריך אחד</p>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="form-label">יום בשבוע *</label>
              <select
                value={formData.dayOfWeek}
                onChange={(e) => setFormData({ ...formData, dayOfWeek: e.target.value as DayOfWeek })}
                className="form-input"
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
              <label className="form-label">סה"כ מפגשים *</label>
              <input
                type="number"
                value={formData.totalMeetings}
                onChange={(e) => setFormData({ ...formData, totalMeetings: Number(e.target.value) })}
                className="form-input"
                min="1"
                required
              />
            </div>
          </div>
        )}

        <div className="grid grid-cols-2 gap-4 mt-4">
          <div>
            <label className="form-label">שעת התחלה {isTentative ? '(אופציונלי)' : '*'}</label>
            <input
              type="time"
              value={formData.startTime}
              onChange={(e) => setFormData({ ...formData, startTime: e.target.value })}
              className="form-input"
              required={!isTentative}
            />
          </div>

          <div>
            <label className="form-label">שעת סיום {isTentative ? '(אופציונלי)' : '*'}</label>
            <input
              type="time"
              value={formData.endTime}
              onChange={(e) => setFormData({ ...formData, endTime: e.target.value })}
              className="form-input"
              required={!isTentative}
            />
          </div>
        </div>
      </div>

      <div className="border-t pt-4">
        <h4 className="font-medium text-gray-700 mb-4">הגדרות נוספות</h4>
        <div className="grid grid-cols-3 gap-4">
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

          <div className="col-span-2 rounded-md border border-blue-200 bg-blue-50 px-3 py-2 text-sm text-blue-900">
            כל המחירים וההכנסות במחזור הם ללא מע״מ. המע״מ מתווסף בנפרד ואינו חלק מההכנסה.
          </div>

          {formData.type === 'institutional_per_child' && (
            <div>
              <label className="form-label">מחיר לתלמיד למפגש לפני מע״מ</label>
              <div className="relative">
                <span className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-500">₪</span>
                <input
                  type="number"
                  value={formData.pricePerStudent}
                  onChange={(e) => setFormData({ ...formData, pricePerStudent: Number(e.target.value) })}
                  className="form-input pr-8"
                  min="0"
                  step="0.01"
                />
              </div>
            </div>
          )}

          <div>
            <label className="form-label">סכום הרשמה ברירת מחדל</label>
            <div className="relative">
              <span className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-500">₪</span>
              <input
                type="number"
                value={formData.defaultRegistrationAmount}
                onChange={(e) => setFormData({ ...formData, defaultRegistrationAmount: Number(e.target.value) })}
                className="form-input pr-8"
                min="0"
                step="0.01"
              />
            </div>
          </div>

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

          {(formData.type === 'institutional_fixed' || formData.type === 'trial_private') && (
            <>
              <div>
                <label className="form-label">הכנסה למפגש לפני מע״מ *</label>
                <div className="relative">
                  <span className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-500">₪</span>
                  <input
                    type="number"
                    value={formData.meetingRevenue}
                    onChange={(e) => setFormData({ ...formData, meetingRevenue: Number(e.target.value) })}
                    className="form-input pr-8"
                    min="0"
                    step="0.01"
                  />
                </div>
              </div>
            </>
          )}
        </div>

        <div className="mt-4">
          <label className="form-label">סוג פעילות *</label>
          <select
            value={formData.activityType}
            onChange={(e) => {
              const newActivityType = e.target.value as ActivityType;
              setFormData({ 
                ...formData, 
                activityType: newActivityType,
                isOnline: newActivityType === 'online'
              });
            }}
            className="form-input w-36"
          >
            <option value="frontal">פרונטלי</option>
            <option value="online">אונליין</option>
            <option value="private_lesson">פרטי</option>
          </select>
        </div>

        {formData.activityType === 'frontal' && (
          <div className="mt-4">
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

        <div className="flex items-center gap-6 mt-4">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={formData.sendParentReminders}
              onChange={(e) => setFormData({ ...formData, sendParentReminders: e.target.checked })}
              className="rounded border-gray-300 text-blue-600 focus:ring-blue-500"
            />
            <span className="text-sm text-gray-700">שלח תזכורות להורים</span>
          </label>
        </div>

        {(formData.activityType === 'online' || formData.activityType === 'private_lesson') && (
          <div className="mt-4">
            <label className="flex items-start gap-3 cursor-pointer rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2">
              <input
                type="checkbox"
                checked={formData.recallBotEnabled}
                onChange={(e) => setFormData({ ...formData, recallBotEnabled: e.target.checked })}
                className="mt-1 rounded border-gray-300 text-emerald-600 focus:ring-emerald-500"
              />
              <span>
                <span className="block text-sm font-medium text-emerald-900">הפעל Recall bot למחזור</span>
                <span className="block text-xs text-emerald-800 mt-1">רק לפגישות Google Meet.</span>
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
          {isLoading ? 'יוצר מחזור...' : 'צור מחזור'}
        </button>
      </div>
    </form>
  );
}

// Cycle Edit Form
interface CycleEditFormProps {
  cycle: Cycle;
  courses: { id: string; name: string }[];
  branches: { id: string; name: string }[];
  instructors: { id: string; name: string }[];
  onSubmit: (data: Partial<Cycle>) => void;
  onCancel: () => void;
  isLoading?: boolean;
}

function CycleEditForm({ cycle, courses, branches, instructors, onSubmit, onCancel, isLoading }: CycleEditFormProps) {
  const formatTimeForInput = (time: string) => {
    if (time.includes('T')) {
      const date = new Date(time);
      return date.toISOString().substring(11, 16);
    }
    return time.substring(0, 5);
  };

  const [formData, setFormData] = useState({
    name: cycle.name,
    courseId: cycle.courseId,
    branchId: cycle.branchId,
    instructorId: cycle.instructorId,
    institutionalOrderId: cycle.institutionalOrderId || '',
    type: cycle.type,
    status: cycle.status,
    dayOfWeek: cycle.dayOfWeek,
    startTime: formatTimeForInput(cycle.startTime),
    endTime: formatTimeForInput(cycle.endTime),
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
    sendParentReminders: cycle.sendParentReminders,
    recallBotEnabled: !!cycle.recallBotEnabled,
    isOnline: cycle.isOnline,
    activityType: cycle.activityType || 'frontal',
    location: cycle.location || '',
  });

  const { data: instOrdersData } = useInstitutionalOrders({ limit: 500 });
  const institutionalOrders: any[] = (instOrdersData as any)?.data || [];
  const isInstitutionalType = formData.type === 'institutional_per_child' || formData.type === 'institutional_fixed';

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();

    if (!formData.courseId || !formData.branchId || !formData.instructorId) {
      alert('יש לבחור קורס, סניף ומדריך');
      return;
    }

    if (isInstitutionalType && !formData.institutionalOrderId) {
      alert('חובה לשייך הזמנה מוסדית למחזור מסוג מוסדי');
      return;
    }

    // Location is mandatory for frontal cycles (online/private have no physical location)
    if (formData.activityType === 'frontal' && !formData.location.trim()) {
      alert('יש למלא מיקום/עיר למחזור פרונטלי');
      return;
    }
    
    if (formData.instructorPaymentMode === 'daily' && Number(formData.instructorDailyRate) <= 0) {
      alert('יש להזין עלות יומית למדריך');
      return;
    }
    
    const priceValue = Number(formData.pricePerStudent);
    const defaultRegistrationAmountValue = Number(formData.defaultRegistrationAmount);
    let meetingRevenueValue = Number(formData.meetingRevenue);
    const studentCountValue = Number(formData.studentCount);
    const maxStudentsValue = Number(formData.maxStudents);
    const minimumStudentsThresholdValue = Number(formData.minimumStudentsThreshold);
    
    // Amounts entered here are always before VAT. VAT is not HaiTech revenue.
    
    // Calculate duration from start/end times
    const [startHour, startMin] = formData.startTime.split(':').map(Number);
    const [endHour, endMin] = formData.endTime.split(':').map(Number);
    const calculatedDuration = (endHour * 60 + endMin) - (startHour * 60 + startMin);
    const durationMinutes = calculatedDuration > 0 ? calculatedDuration : 60; // default to 60 if invalid
    
    onSubmit({
      name: formData.name,
      courseId: formData.courseId,
      branchId: formData.branchId,
      instructorId: formData.instructorId,
      institutionalOrderId: isInstitutionalType ? formData.institutionalOrderId : null,
      type: formData.type,
      status: formData.status,
      dayOfWeek: formData.dayOfWeek,
      startTime: formData.startTime,
      endTime: formData.endTime,
      durationMinutes,
      totalMeetings: Number(formData.totalMeetings),
      pricePerStudent: formData.type === 'institutional_per_child' && priceValue > 0 ? priceValue : null,
      defaultRegistrationAmount: defaultRegistrationAmountValue > 0 ? defaultRegistrationAmountValue : null,
      meetingRevenue: (formData.type === 'institutional_fixed' || formData.type === 'trial_private') && meetingRevenueValue > 0 ? meetingRevenueValue : undefined,
      revenueIncludesVat: formData.type === 'institutional_fixed' ? false : undefined,
      instructorPaymentMode: formData.instructorPaymentMode,
      instructorDailyRate: formData.instructorPaymentMode === 'daily' ? Number(formData.instructorDailyRate) : null,
      instructorTravelPerDay: formData.instructorTravelPerDay === '' ? null : Number(formData.instructorTravelPerDay),
      ...billingUnitsPayload(formData, String(formData.type)),
      studentCount: formData.type === 'institutional_per_child' && studentCountValue > 0 ? studentCountValue : undefined,
      maxStudents: maxStudentsValue > 0 ? maxStudentsValue : undefined,
      minimumStudentsThreshold: minimumStudentsThresholdValue > 0 ? minimumStudentsThresholdValue : null,
      sendParentReminders: formData.sendParentReminders,
      recallBotEnabled: formData.recallBotEnabled,
      isOnline: formData.isOnline,
      activityType: formData.activityType,
      location: formData.location.trim() || null,
    });
  };

  return (
    <form onSubmit={handleSubmit} className="p-6 space-y-4">
      <div className="grid grid-cols-2 gap-4">
        <div className="col-span-2">
          <label className="form-label">שם המחזור *</label>
          <input
            type="text"
            value={formData.name}
            onChange={(e) => setFormData({ ...formData, name: e.target.value })}
            className="form-input"
            required
          />
        </div>

        <div>
          <label className="form-label">קורס *</label>
          <SearchableSelect
            value={formData.courseId}
            onChange={(value) => setFormData({ ...formData, courseId: value })}
            options={courses.map((course) => ({ value: course.id, label: course.name }))}
            placeholder="חפש קורס"
            searchPlaceholder="חפש קורס..."
            allowClear={false}
          />
        </div>

        <div>
          <label className="form-label">סניף *</label>
          <SearchableSelect
            value={formData.branchId}
            onChange={(value) => setFormData({ ...formData, branchId: value })}
            options={branches.map((branch) => ({ value: branch.id, label: branch.name }))}
            placeholder="חפש סניף"
            searchPlaceholder="חפש סניף..."
            allowClear={false}
          />
        </div>

        <div>
          <label className="form-label">מדריך *</label>
          <SearchableSelect
            value={formData.instructorId}
            onChange={(value) => setFormData({ ...formData, instructorId: value })}
            options={instructors.map((instructor) => ({ value: instructor.id, label: instructor.name }))}
            placeholder="חפש מדריך"
            searchPlaceholder="חפש מדריך..."
            allowClear={false}
          />
        </div>

        <div>
          <label className="form-label">סוג מחזור</label>
          <select
            value={formData.type}
            onChange={(e) => setFormData({ ...formData, type: e.target.value as CycleType })}
            className="form-input"
          >
            <option value="private">פרטי</option>
            <option value="trial_private">שיעור ניסיון פרטי</option>
            <option value="group">קבוצתי</option>
            <option value="institutional_per_child">מוסדי (פר ילד)</option>
            <option value="institutional_fixed">מוסדי (סכום קבוע)</option>
          </select>
        </div>

        {isInstitutionalType && (
          <div className="col-span-2">
            <label className="form-label">הזמנה מוסדית *</label>
            <select
              value={formData.institutionalOrderId}
              onChange={(e) => setFormData({ ...formData, institutionalOrderId: e.target.value })}
              className="form-input"
              required
            >
              <option value="">בחר הזמנה מוסדית</option>
              {institutionalOrders.map((order: any) => (
                <option key={order.id} value={order.id}>
                  {order.orderName || order.orderNumber || order.id}
                  {order.branch?.name ? ` — ${order.branch.name}` : ''}
                </option>
              ))}
            </select>
          </div>
        )}

        <div>
          <label className="form-label">סטטוס</label>
          <select
            value={formData.status}
            onChange={(e) => setFormData({ ...formData, status: e.target.value as CycleStatus })}
            className="form-input"
          >
            {cycle.status === 'tentative' ? (
              // A tentative cycle can only be confirmed (→ פעיל) or cancelled.
              <>
                <option value="tentative">טנטטיבי (טרם אושר)</option>
                <option value="active">פעיל — אשר מחזור</option>
                <option value="cancelled">בוטל</option>
              </>
            ) : (
              <>
                <option value="active">פעיל</option>
                <option value="completed">הושלם</option>
                <option value="cancelled">בוטל</option>
                <option value="frozen">❄️ מוקפא</option>
                <option value="retainer">💼 ריטיינר</option>
              </>
            )}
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
              orderId={cycle.institutionalOrderId}
              onChange={(next) => setFormData({ ...formData, ...next })}
            />
          </div>
        )}
      </div>

      <div className="border-t pt-4">
        <h4 className="font-medium text-gray-700 mb-4">לוח זמנים</h4>
        <div className="grid grid-cols-4 gap-4">
          <div>
            <label className="form-label">יום בשבוע</label>
            <select
              value={formData.dayOfWeek}
              onChange={(e) => setFormData({ ...formData, dayOfWeek: e.target.value as DayOfWeek })}
              className="form-input"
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
            <label className="form-label">שעת התחלה</label>
            <input
              type="time"
              value={formData.startTime}
              onChange={(e) => setFormData({ ...formData, startTime: e.target.value })}
              className="form-input"
            />
          </div>

          <div>
            <label className="form-label">שעת סיום</label>
            <input
              type="time"
              value={formData.endTime}
              onChange={(e) => setFormData({ ...formData, endTime: e.target.value })}
              className="form-input"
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
        </div>
      </div>

      <div className="border-t pt-4">
        <h4 className="font-medium text-gray-700 mb-4">הגדרות נוספות</h4>
        <div className="grid grid-cols-3 gap-4">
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

          <div className="col-span-2 rounded-md border border-blue-200 bg-blue-50 px-3 py-2 text-sm text-blue-900">
            כל המחירים וההכנסות במחזור הם ללא מע״מ. המע״מ מתווסף בנפרד ואינו חלק מההכנסה.
          </div>

          {formData.type === 'institutional_per_child' && (
            <div>
              <label className="form-label">מחיר לתלמיד למפגש לפני מע״מ</label>
              <div className="relative">
                <span className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-500">₪</span>
                <input
                  type="number"
                  value={formData.pricePerStudent}
                  onChange={(e) => setFormData({ ...formData, pricePerStudent: Number(e.target.value) })}
                  className="form-input pr-8"
                  min="0"
                  step="0.01"
                />
              </div>
            </div>
          )}

          <div>
            <label className="form-label">סכום הרשמה ברירת מחדל</label>
            <div className="relative">
              <span className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-500">₪</span>
              <input
                type="number"
                value={formData.defaultRegistrationAmount}
                onChange={(e) => setFormData({ ...formData, defaultRegistrationAmount: Number(e.target.value) })}
                className="form-input pr-8"
                min="0"
                step="0.01"
              />
            </div>
          </div>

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

          {(formData.type === 'institutional_fixed' || formData.type === 'trial_private') && (
            <>
              <div>
                <label className="form-label">הכנסה למפגש לפני מע״מ *</label>
                <div className="relative">
                  <span className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-500">₪</span>
                  <input
                    type="number"
                    value={formData.meetingRevenue}
                    onChange={(e) => setFormData({ ...formData, meetingRevenue: Number(e.target.value) })}
                    className="form-input pr-8"
                    min="0"
                    step="0.01"
                  />
                </div>
              </div>
            </>
          )}
        </div>

        <div className="mt-4">
          <label className="form-label">סוג פעילות *</label>
          <select
            value={formData.activityType}
            onChange={(e) => {
              const newActivityType = e.target.value as ActivityType;
              setFormData({ 
                ...formData, 
                activityType: newActivityType,
                isOnline: newActivityType === 'online'
              });
            }}
            className="form-input w-36"
          >
            <option value="frontal">פרונטלי</option>
            <option value="online">אונליין</option>
            <option value="private_lesson">פרטי</option>
          </select>
        </div>

        {formData.activityType === 'frontal' && (
          <div className="mt-4">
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

        <div className="flex items-center gap-6 mt-4">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={formData.sendParentReminders}
              onChange={(e) => setFormData({ ...formData, sendParentReminders: e.target.checked })}
              className="rounded border-gray-300 text-blue-600 focus:ring-blue-500"
            />
            <span className="text-sm text-gray-700">שלח תזכורות להורים</span>
          </label>
        </div>

        {(formData.activityType === 'online' || formData.activityType === 'private_lesson') && (
          <div className="mt-4">
            <label className="flex items-start gap-3 cursor-pointer rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2">
              <input
                type="checkbox"
                checked={formData.recallBotEnabled}
                onChange={(e) => setFormData({ ...formData, recallBotEnabled: e.target.checked })}
                className="mt-1 rounded border-gray-300 text-emerald-600 focus:ring-emerald-500"
              />
              <span>
                <span className="block text-sm font-medium text-emerald-900">הפעל Recall bot למחזור</span>
                <span className="block text-xs text-emerald-800 mt-1">רק לפגישות Google Meet.</span>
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
          {isLoading ? 'שומר...' : 'שמור שינויים'}
        </button>
      </div>
    </form>
  );
}

// Bulk Edit Form
interface BulkEditFormProps {
  selectedCount: number;
  instructors: { id: string; name: string }[];
  courses: { id: string; name: string }[];
  branches: { id: string; name: string }[];
  onSubmit: (data: Partial<Cycle>) => void;
  onCancel: () => void;
  isLoading?: boolean;
}

function BulkEditForm({ selectedCount, instructors, courses, branches, onSubmit, onCancel, isLoading }: BulkEditFormProps) {
  const [formData, setFormData] = useState<{
    status?: CycleStatus;
    instructorId?: string;
    courseId?: string;
    branchId?: string;
    meetingRevenue?: number;
    pricePerStudent?: number;
    defaultRegistrationAmount?: number;
    studentCount?: number;
    sendParentReminders?: boolean;
    activityType?: ActivityType;
  }>({});

  const [enabledFields, setEnabledFields] = useState<Set<string>>(new Set());

  const toggleField = (field: string) => {
    setEnabledFields(prev => {
      const newSet = new Set(prev);
      if (newSet.has(field)) {
        newSet.delete(field);
        // Also clear the value
        setFormData(f => {
          const newData = { ...f };
          delete newData[field as keyof typeof f];
          return newData;
        });
      } else {
        newSet.add(field);
      }
      return newSet;
    });
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    
    // Only submit fields that are enabled
    const dataToSubmit: Partial<Cycle> = {};
    if (enabledFields.has('status') && formData.status) {
      dataToSubmit.status = formData.status;
    }
    if (enabledFields.has('instructorId') && formData.instructorId) {
      dataToSubmit.instructorId = formData.instructorId;
    }
    if (enabledFields.has('courseId') && formData.courseId) {
      dataToSubmit.courseId = formData.courseId;
    }
    if (enabledFields.has('branchId') && formData.branchId) {
      dataToSubmit.branchId = formData.branchId;
    }
    if (enabledFields.has('meetingRevenue') && formData.meetingRevenue !== undefined) {
      dataToSubmit.meetingRevenue = formData.meetingRevenue;
    }
    if (enabledFields.has('pricePerStudent') && formData.pricePerStudent !== undefined) {
      dataToSubmit.pricePerStudent = formData.pricePerStudent;
    }
    if (enabledFields.has('defaultRegistrationAmount') && formData.defaultRegistrationAmount !== undefined) {
      dataToSubmit.defaultRegistrationAmount = formData.defaultRegistrationAmount;
    }
    if (enabledFields.has('studentCount') && formData.studentCount !== undefined) {
      dataToSubmit.studentCount = formData.studentCount;
    }
    if (enabledFields.has('sendParentReminders') && formData.sendParentReminders !== undefined) {
      dataToSubmit.sendParentReminders = formData.sendParentReminders;
    }
    if (enabledFields.has('activityType') && formData.activityType) {
      dataToSubmit.activityType = formData.activityType;
    }

    if (Object.keys(dataToSubmit).length === 0) {
      alert('יש לבחור לפחות שדה אחד לעדכון');
      return;
    }

    onSubmit(dataToSubmit);
  };

  return (
    <form onSubmit={handleSubmit} className="p-6 space-y-4">
      <p className="text-gray-600 mb-4">
        בחר את השדות שברצונך לעדכן. רק שדות מסומנים יעודכנו ב-{selectedCount} מחזורים.
      </p>

      <div className="space-y-4">
        {/* Status */}
        <div className="flex items-start gap-3">
          <input
            type="checkbox"
            checked={enabledFields.has('status')}
            onChange={() => toggleField('status')}
            className="mt-2 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
          />
          <div className="flex-1">
            <label className="form-label">סטטוס</label>
            <select
              value={formData.status || ''}
              onChange={(e) => setFormData({ ...formData, status: e.target.value as CycleStatus })}
              className="form-input"
              disabled={!enabledFields.has('status')}
            >
              <option value="">בחר סטטוס</option>
              <option value="active">פעיל</option>
              <option value="completed">הושלם</option>
              <option value="cancelled">בוטל</option>
            </select>
          </div>
        </div>

        {/* Instructor */}
        <div className="flex items-start gap-3">
          <input
            type="checkbox"
            checked={enabledFields.has('instructorId')}
            onChange={() => toggleField('instructorId')}
            className="mt-2 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
          />
          <div className="flex-1">
            <label className="form-label">מדריך</label>
            <SearchableSelect
              value={formData.instructorId || ''}
              onChange={(value) => setFormData({ ...formData, instructorId: value })}
              options={instructors.map((instructor) => ({ value: instructor.id, label: instructor.name }))}
              placeholder="חפש מדריך"
              searchPlaceholder="חפש מדריך..."
              disabled={!enabledFields.has('instructorId')}
            />
          </div>
        </div>

        {/* Course */}
        <div className="flex items-start gap-3">
          <input
            type="checkbox"
            checked={enabledFields.has('courseId')}
            onChange={() => toggleField('courseId')}
            className="mt-2 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
          />
          <div className="flex-1">
            <label className="form-label">קורס</label>
            <SearchableSelect
              value={formData.courseId || ''}
              onChange={(value) => setFormData({ ...formData, courseId: value })}
              options={courses.map((course) => ({ value: course.id, label: course.name }))}
              placeholder="חפש קורס"
              searchPlaceholder="חפש קורס..."
              disabled={!enabledFields.has('courseId')}
            />
          </div>
        </div>

        {/* Branch */}
        <div className="flex items-start gap-3">
          <input
            type="checkbox"
            checked={enabledFields.has('branchId')}
            onChange={() => toggleField('branchId')}
            className="mt-2 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
          />
          <div className="flex-1">
            <label className="form-label">סניף</label>
            <SearchableSelect
              value={formData.branchId || ''}
              onChange={(value) => setFormData({ ...formData, branchId: value })}
              options={branches.map((branch) => ({ value: branch.id, label: branch.name }))}
              placeholder="חפש סניף"
              searchPlaceholder="חפש סניף..."
              disabled={!enabledFields.has('branchId')}
            />
          </div>
        </div>

        {/* Meeting Revenue (for institutional_fixed) */}
        <div className="flex items-start gap-3">
          <input
            type="checkbox"
            checked={enabledFields.has('meetingRevenue')}
            onChange={() => toggleField('meetingRevenue')}
            className="mt-2 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
          />
          <div className="flex-1">
            <label className="form-label">הכנסה למפגש (מוסדי - סכום קבוע)</label>
            <div className="relative">
              <span className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-500">₪</span>
              <input
                type="number"
                value={formData.meetingRevenue || ''}
                onChange={(e) => setFormData({ ...formData, meetingRevenue: Number(e.target.value) })}
                className="form-input pr-8"
                min="0"
                step="0.01"
                disabled={!enabledFields.has('meetingRevenue')}
              />
            </div>
          </div>
        </div>

        {/* Price Per Student */}
        <div className="flex items-start gap-3">
          <input
            type="checkbox"
            checked={enabledFields.has('pricePerStudent')}
            onChange={() => toggleField('pricePerStudent')}
            className="mt-2 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
          />
          <div className="flex-1">
            <label className="form-label">מחיר לתלמיד למפגש (מוסדי פר ילד)</label>
            <div className="relative">
              <span className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-500">₪</span>
              <input
                type="number"
                value={formData.pricePerStudent || ''}
                onChange={(e) => setFormData({ ...formData, pricePerStudent: Number(e.target.value) })}
                className="form-input pr-8"
                min="0"
                step="0.01"
                disabled={!enabledFields.has('pricePerStudent')}
              />
            </div>
          </div>
        </div>

        {/* Default Registration Amount */}
        <div className="flex items-start gap-3">
          <input
            type="checkbox"
            checked={enabledFields.has('defaultRegistrationAmount')}
            onChange={() => toggleField('defaultRegistrationAmount')}
            className="mt-2 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
          />
          <div className="flex-1">
            <label className="form-label">סכום הרשמה ברירת מחדל</label>
            <div className="relative">
              <span className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-500">₪</span>
              <input
                type="number"
                value={formData.defaultRegistrationAmount || ''}
                onChange={(e) => setFormData({ ...formData, defaultRegistrationAmount: Number(e.target.value) })}
                className="form-input pr-8"
                min="0"
                step="0.01"
                disabled={!enabledFields.has('defaultRegistrationAmount')}
              />
            </div>
          </div>
        </div>

        {/* Student Count */}
        <div className="flex items-start gap-3">
          <input
            type="checkbox"
            checked={enabledFields.has('studentCount')}
            onChange={() => toggleField('studentCount')}
            className="mt-2 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
          />
          <div className="flex-1">
            <label className="form-label">מספר תלמידים (מוסדי פר ילד)</label>
            <input
              type="number"
              value={formData.studentCount || ''}
              onChange={(e) => setFormData({ ...formData, studentCount: Number(e.target.value) })}
              className="form-input"
              min="0"
              disabled={!enabledFields.has('studentCount')}
            />
          </div>
        </div>

        {/* Activity Type */}
        <div className="flex items-start gap-3">
          <input
            type="checkbox"
            checked={enabledFields.has('activityType')}
            onChange={() => toggleField('activityType')}
            className="mt-2 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
          />
          <div className="flex-1">
            <label className="form-label">סוג פעילות</label>
            <select
              value={formData.activityType || ''}
              onChange={(e) => setFormData({ ...formData, activityType: e.target.value as ActivityType })}
              className="form-input"
              disabled={!enabledFields.has('activityType')}
            >
              <option value="">בחר סוג</option>
              <option value="frontal">פרונטלי</option>
              <option value="online">אונליין</option>
              <option value="private_lesson">פרטי</option>
            </select>
          </div>
        </div>

        {/* Send Parent Reminders */}
        <div className="flex items-start gap-3">
          <input
            type="checkbox"
            checked={enabledFields.has('sendParentReminders')}
            onChange={() => toggleField('sendParentReminders')}
            className="mt-2 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
          />
          <div className="flex-1">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={formData.sendParentReminders ?? false}
                onChange={(e) => setFormData({ ...formData, sendParentReminders: e.target.checked })}
                disabled={!enabledFields.has('sendParentReminders')}
                className="rounded border-gray-300 text-blue-600 focus:ring-blue-500"
              />
              <span className="text-sm text-gray-700">שלח תזכורות להורים</span>
            </label>
          </div>
        </div>
      </div>

      <div className="flex justify-end gap-3 pt-4 border-t">
        <button type="button" onClick={onCancel} className="btn btn-secondary">
          ביטול
        </button>
        <button
          type="submit"
          className="btn btn-primary"
          disabled={isLoading || enabledFields.size === 0}
        >
          {isLoading ? 'מעדכן...' : `עדכן ${selectedCount} מחזורים`}
        </button>
      </div>
    </form>
  );
}
