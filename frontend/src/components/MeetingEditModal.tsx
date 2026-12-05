import { useState, useEffect } from 'react';
import { useOrderLines } from './OrderUnitsPanel';
import { Receipt, Video, ExternalLink, Loader2 } from 'lucide-react';
import Modal from './ui/Modal';
import MeetingExpenses from './MeetingExpenses';
import { meetingStatusHebrew, activityTypeHebrew, meetingNatureHebrew } from '../types';
import { useInstructors } from '../hooks/useApi';
import api from '../api/client';
import type { Meeting, MeetingStatus, ActivityType, MeetingNature, VideoMeetingProvider } from '../types';

interface MeetingEditModalProps {
  meeting: Meeting | null;
  onClose: () => void;
  onSave: (id: string, data: Partial<Meeting>) => Promise<void>;
  isSaving: boolean;
  isAdmin?: boolean;
}

export default function MeetingEditModal({ 
  meeting, 
  onClose, 
  onSave,
  isSaving,
  isAdmin = false,
}: MeetingEditModalProps) {
  const { data: instructors } = useInstructors();
  const [formData, setFormData] = useState({
    status: 'scheduled' as MeetingStatus,
    nature: 'regular' as MeetingNature,
    activityType: 'frontal' as ActivityType,
    instructorId: '',
    topic: '',
    notes: '',
    scheduledDate: '',
    startTime: '',
    endTime: '',
    billingUnits: '',
    orderLineId: '',
  });
  const [zoomJoinUrl, setZoomJoinUrl] = useState<string | null>(null);
  const [videoProvider, setVideoProvider] = useState<VideoMeetingProvider>('google_meet');
  const [isCreatingZoom, setIsCreatingZoom] = useState(false);
  const [zoomError, setZoomError] = useState<string | null>(null);

  useEffect(() => {
    if (meeting) {
      setFormData({
        status: meeting.status,
        nature: meeting.nature || 'regular',
        activityType: meeting.activityType || meeting.cycle?.activityType || 'frontal',
        instructorId: meeting.instructorId || '',
        topic: meeting.topic || '',
        notes: meeting.notes || '',
        scheduledDate: meeting.scheduledDate ? new Date(meeting.scheduledDate).toISOString().split('T')[0] : '',
        startTime: formatTime(meeting.startTime),
        endTime: formatTime(meeting.endTime),
        billingUnits: meeting.billingUnits != null ? String(Number(meeting.billingUnits)) : '',
        orderLineId: meeting.orderLineId ?? '',
      });
      setZoomJoinUrl(meeting.zoomJoinUrl || null);
      setVideoProvider(meeting.videoProvider || 'google_meet');
      setZoomError(null);
    }
  }, [meeting]);

  const handleCreateZoom = async () => {
    if (!meeting) return;
    setIsCreatingZoom(true);
    setZoomError(null);
    try {
      const res = await api.post(`/meetings/${meeting.id}/add-zoom`, { videoProvider });
      setZoomJoinUrl(res.data.zoomJoinUrl);
    } catch (err: any) {
      setZoomError(err?.response?.data?.message || err?.response?.data?.error || 'שגיאה ביצירת לינק וידאו');
    } finally {
      setIsCreatingZoom(false);
    }
  };

  const formatTime = (time: string | Date | null | undefined): string => {
    if (!time) return '';
    if (typeof time === 'string') {
      if (time.includes('T')) {
        const date = new Date(time);
        return `${date.getUTCHours().toString().padStart(2, '0')}:${date.getUTCMinutes().toString().padStart(2, '0')}`;
      }
      return time.substring(0, 5);
    }
    if (time instanceof Date) {
      return `${time.getUTCHours().toString().padStart(2, '0')}:${time.getUTCMinutes().toString().padStart(2, '0')}`;
    }
    return '';
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!meeting) return;

    const payload: Partial<Meeting> & { confirmBilledChange?: boolean } = {
      status: formData.status,
      nature: formData.nature,
      activityType: formData.activityType,
      instructorId: formData.instructorId || undefined,
      topic: formData.topic || undefined,
      notes: formData.notes || undefined,
      scheduledDate: formData.scheduledDate,
      startTime: formData.startTime,
      endTime: formData.endTime,
      // Billing units: sent only when edited; empty = back to the cycle default.
      ...(unitBilled && formData.billingUnits !== initialBillingUnits
        ? { billingUnits: formData.billingUnits.trim() === '' ? null : Number(formData.billingUnits) }
        : {}),
      ...(formData.orderLineId !== (meeting.orderLineId ?? '')
        ? { orderLineId: formData.orderLineId || null }
        : {}),
    };
    try {
      await onSave(meeting.id, payload);
    } catch (err: any) {
      // Billed meeting: changing units / order line needs explicit confirmation (it is logged).
      if (err?.response?.status === 409 && err?.response?.data?.data?.code === 'BILLED_CHANGE_CONFIRM_REQUIRED') {
        const ok = window.confirm(`${err.response.data.message}\n\nלאשר את השינוי? השינוי יתועד (מי שינה ומה השתנה).`);
        if (ok) await onSave(meeting.id, { ...payload, confirmBilledChange: true } as Partial<Meeting>);
        return;
      }
      throw err;
    }
  };

  const isFixed = meeting?.cycle?.type === 'institutional_fixed';
  const { data: orderLines = [] } = useOrderLines(isFixed ? meeting?.cycle?.institutionalOrderId : null);
  const selectedLine = orderLines.find((l) => l.id === formData.orderLineId);
  const unitPrice = selectedLine
    ? Number(selectedLine.unitPrice)
    : Number(meeting?.cycle?.billingUnitPrice ?? 0);
  const unitBilled = isFixed && unitPrice > 0;
  const initialBillingUnits = meeting?.billingUnits != null ? String(Number(meeting.billingUnits)) : '';
  const cycleUnits = Number(meeting?.cycle?.billingUnitsPerMeeting ?? 0) || 1;
  const effectiveUnits = formData.billingUnits.trim() === '' ? cycleUnits : Number(formData.billingUnits);

  if (!meeting) return null;

  return (
    <Modal
      isOpen={!!meeting}
      onClose={onClose}
      title="עריכת פגישה"
      size="md"
    >
      <form onSubmit={handleSubmit} className="p-6 space-y-4">
        {/* Meeting Info Header */}
        <div className="p-3 bg-gray-50 rounded-lg">
          <p className="font-medium">{meeting.cycle?.name}</p>
          <p className="text-sm text-gray-500">{meeting.cycle?.course?.name} • {meeting.instructor?.name}</p>
        </div>

        {/* Status */}
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">סטטוס</label>
          <select
            value={formData.status}
            onChange={(e) => setFormData({ ...formData, status: e.target.value as MeetingStatus })}
            className="input w-full"
          >
            {Object.entries(meetingStatusHebrew)
              // A tentative meeting can only stay tentative or be cancelled until its cycle is confirmed;
              // 'tentative' is never offered for a regular meeting.
              .filter(([value]) => meeting.status === 'tentative'
                ? value === 'tentative' || value === 'cancelled'
                : value !== 'tentative')
              .map(([value, label]) => (
                <option key={value} value={value}>{label}</option>
              ))}
          </select>
        </div>

        {/* Activity Type */}
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">סוג פעילות</label>
          <select
            value={formData.activityType}
            onChange={(e) => setFormData({ ...formData, activityType: e.target.value as ActivityType })}
            className="input w-full"
          >
            {Object.entries(activityTypeHebrew).map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
        </div>

        {/* Meeting Nature — regular vs no-revenue (internal/operational) */}
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">אופי הפגישה</label>
          <select
            value={formData.nature}
            onChange={(e) => setFormData({ ...formData, nature: e.target.value as MeetingNature })}
            className="input w-full"
          >
            {Object.entries(meetingNatureHebrew).map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
          {formData.nature === 'no_revenue' && (
            <p className="mt-1 text-xs text-gray-500">
              פגישה זו לא תייצר הכנסה. תשלום המדריך יחושב כרגיל כהוצאה.
            </p>
          )}
        </div>

        {/* Order line override — another kind of activity inside the same cycle. */}
        {isFixed && orderLines.length > 0 && (
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">שורת הזמנה לפגישה זו</label>
            <select
              value={formData.orderLineId}
              onChange={(e) => setFormData({ ...formData, orderLineId: e.target.value })}
              className="input w-full"
            >
              <option value="">ברירת המחדל של המחזור</option>
              {orderLines.map((l) => (
                <option key={l.id} value={l.id}>{l.label} × ₪{Number(l.unitPrice).toLocaleString('he-IL')}</option>
              ))}
            </select>
          </div>
        )}

        {/* Billing units — unit-billed institutional cycles only. Independent of duration. */}
        {unitBilled && (
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">
              יחידות לחיוב{(selectedLine?.label ?? meeting.cycle?.billingUnitLabel) ? ` (${selectedLine?.label ?? meeting.cycle?.billingUnitLabel})` : ''}
            </label>
            <input
              type="number"
              min="0"
              step="0.25"
              value={formData.billingUnits}
              placeholder={`ברירת מחדל של המחזור: ${cycleUnits}`}
              onChange={(e) => setFormData({ ...formData, billingUnits: e.target.value })}
              className="input w-full"
            />
            <p className="mt-1 text-xs text-gray-500">
              הכנסה: {effectiveUnits} × ₪{unitPrice.toLocaleString('he-IL')} = ₪{(effectiveUnits * unitPrice).toLocaleString('he-IL')}.
              שינוי שעות הפגישה לא משנה את היחידות (רק את תשלום המדריך).
            </p>
          </div>
        )}

        {/* Video meeting — show when online */}
        {formData.activityType === 'online' && (
          <div className="p-3 bg-blue-50 rounded-lg border border-blue-200 space-y-2">
            <div className="flex items-center gap-2">
              <Video size={16} className="text-blue-600" />
              <span className="text-sm font-medium text-blue-800">פגישת וידאו</span>
            </div>
            {zoomJoinUrl ? (
              <a
                href={zoomJoinUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-1 text-sm text-blue-600 hover:underline break-all"
              >
                <ExternalLink size={13} />
                {zoomJoinUrl}
              </a>
            ) : (
              <>
                <select
                  value={videoProvider}
                  onChange={(event) => setVideoProvider(event.target.value as VideoMeetingProvider)}
                  className="input w-full text-sm"
                  aria-label="ספק וידאו"
                >
                  <option value="google_meet">Google Meet</option>
                  <option value="zoom">Zoom</option>
                </select>
                <button
                  type="button"
                  onClick={handleCreateZoom}
                  disabled={isCreatingZoom}
                  className="flex items-center gap-2 btn btn-primary btn-sm text-sm"
                >
                  {isCreatingZoom ? (
                    <><Loader2 size={14} className="animate-spin" /> יוצר לינק...</>
                  ) : (
                    <><Video size={14} /> צור לינק וידאו</>
                  )}
                </button>
                {zoomError && <p className="text-xs text-red-600">{zoomError}</p>}
              </>
            )}
          </div>
        )}

        {/* Instructor */}
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">מדריך</label>
          <select
            value={formData.instructorId}
            onChange={(e) => setFormData({ ...formData, instructorId: e.target.value })}
            className="input w-full"
          >
            <option value="">בחר מדריך</option>
            {instructors?.map((instructor) => (
              <option key={instructor.id} value={instructor.id}>{instructor.name}</option>
            ))}
          </select>
        </div>

        {/* Date and Time */}
        <div className="grid grid-cols-3 gap-3">
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">תאריך</label>
            <input
              type="date"
              value={formData.scheduledDate}
              onChange={(e) => setFormData({ ...formData, scheduledDate: e.target.value })}
              className="input w-full"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">שעת התחלה</label>
            <input
              type="time"
              value={formData.startTime}
              onChange={(e) => setFormData({ ...formData, startTime: e.target.value })}
              className="input w-full"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">שעת סיום</label>
            <input
              type="time"
              value={formData.endTime}
              onChange={(e) => setFormData({ ...formData, endTime: e.target.value })}
              className="input w-full"
            />
          </div>
        </div>

        {/* Topic */}
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">נושא</label>
          <input
            type="text"
            value={formData.topic}
            onChange={(e) => setFormData({ ...formData, topic: e.target.value })}
            className="input w-full"
            placeholder="נושא הפגישה"
          />
        </div>

        {/* Notes */}
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">הערות</label>
          <textarea
            value={formData.notes}
            onChange={(e) => setFormData({ ...formData, notes: e.target.value })}
            className="input w-full"
            rows={3}
            placeholder="הערות לפגישה"
          />
        </div>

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

        {/* Actions */}
        <div className="flex justify-end gap-3 pt-4 border-t">
          <button type="button" onClick={onClose} className="btn btn-secondary">
            ביטול
          </button>
          <button type="submit" disabled={isSaving} className="btn btn-primary">
            {isSaving ? 'שומר...' : 'שמור'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
