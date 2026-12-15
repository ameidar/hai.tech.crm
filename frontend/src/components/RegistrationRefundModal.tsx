import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { RotateCcw, AlertTriangle, CheckCircle, ExternalLink, FileText } from 'lucide-react';
import api from '../api/client';

interface Props {
  registrationId: string;
  title?: string;
  onClose: () => void;
  onDone: () => void;
}

interface Suggestion {
  amountPaid: number;
  priorRefunds: number;
  refundable: number;
  totalLessons: number;
  usedLessons: number;
  remainingLessons: number;
  pricePerLesson: number;
  policyRule: 'early' | 'late';
  policyFee: number;
  policyRefund: number;
  suggestedRefund: number;
  feeDescription: string;
}

interface RefundResult {
  dryRun: boolean;
  original: { id: string; number: number; type: number; amount: number | null; clientName: string | null; source: string };
  document: {
    type: number;
    description?: string;
    amount: number;
    clientName: string | null;
    linkedDocumentIds?: string[];
    number?: number;
    url?: string | null;
  };
  previewPdf?: string | null;
  previewError?: string | null;
  registration?: { refundAmount: number; fullyRefunded: boolean; paymentStatus: string | null };
  dbUpdated: boolean;
  warning?: string;
}

type Stage = 'form' | 'confirm' | 'done';

const DOC_TYPE_LABELS: Record<number, string> = {
  305: 'חשבונית מס',
  320: 'חשבונית מס / קבלה',
  330: 'חשבונית זיכוי',
  400: 'קבלה',
};

const SOURCE_LABELS: Record<string, string> = {
  override: 'לפי המספר שהוזן',
  invoice_link: 'מקישור החשבונית בהרשמה',
  payment: 'מרשומת התשלום של הלקוח',
};

const ils = (n: number | null | undefined) =>
  n == null ? '-' : `₪${Number(n).toLocaleString('he-IL', { maximumFractionDigits: 2 })}`;

const inputClass = 'w-full border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-purple-400';

function errorMessage(e: any, fallback: string) {
  return e?.response?.data?.message || e?.response?.data?.error || fallback;
}

function openPdf(base64: string) {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
  window.open(url, '_blank');
}

export default function RegistrationRefundModal({ registrationId, title, onClose, onDone }: Props) {
  const [stage, setStage] = useState<Stage>('form');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [suggestion, setSuggestion] = useState<Suggestion | null>(null);
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [feeDescription, setFeeDescription] = useState('');
  const [originalNumber, setOriginalNumber] = useState('');
  const [plan, setPlan] = useState<RefundResult | null>(null);
  const [result, setResult] = useState<RefundResult | null>(null);

  useEffect(() => {
    let cancelled = false;
    api.get(`/registrations/${registrationId}/refund-suggestion`)
      .then(({ data }) => {
        if (cancelled) return;
        const s: Suggestion = data.suggestion;
        setSuggestion(s);
        setAmount(String(s.suggestedRefund));
        setFeeDescription(s.feeDescription);
      })
      .catch((e) => !cancelled && setError(errorMessage(e, 'שגיאה בטעינת חישוב הזיכוי')))
      .finally(() => !cancelled && setLoading(false));
    return () => { cancelled = true; };
  }, [registrationId]);

  const body = (dryRun: boolean) => ({
    amount: Number(amount),
    reason: reason.trim(),
    feeDescription: feeDescription.trim() || null,
    originalDocumentNumber: originalNumber.trim() ? Number(originalNumber.trim()) : null,
    dryRun,
  });

  const validate = () => {
    const n = Number(amount);
    if (!amount || isNaN(n) || n <= 0) return 'נא להזין סכום זיכוי תקין';
    if (suggestion && n > suggestion.refundable + 0.01) return `הסכום גבוה מהיתרה לזיכוי (${ils(suggestion.refundable)})`;
    if (!reason.trim()) return 'נא להזין סיבת ביטול';
    if (originalNumber.trim() && !/^\d+$/.test(originalNumber.trim())) return 'מספר מסמך מקורי חייב להיות מספר';
    return '';
  };

  const prepare = async () => {
    const v = validate();
    if (v) { setError(v); return; }
    setError('');
    setBusy(true);
    try {
      const { data } = await api.post(`/registrations/${registrationId}/refund`, body(true));
      setPlan(data);
      setStage('confirm');
    } catch (e: any) {
      setError(errorMessage(e, 'שגיאה בהכנת הזיכוי'));
    } finally {
      setBusy(false);
    }
  };

  const issue = async () => {
    setError('');
    setBusy(true);
    try {
      const { data } = await api.post(`/registrations/${registrationId}/refund`, body(false));
      setResult(data);
      setStage('done');
      onDone();
    } catch (e: any) {
      setError(errorMessage(e, 'שגיאה בהפקת הזיכוי'));
    } finally {
      setBusy(false);
    }
  };

  const row = (label: string, value: string, strong = false) => (
    <div className="flex justify-between py-1 border-b border-gray-100 last:border-0">
      <span className="text-gray-600">{label}</span>
      <span className={strong ? 'font-semibold text-gray-900' : 'text-gray-800'}>{value}</span>
    </div>
  );

  const cardReminder = (
    <div className="flex items-start gap-2 bg-amber-50 border border-amber-200 text-amber-800 rounded-lg p-3 text-sm">
      <AlertTriangle size={16} className="mt-0.5 shrink-0" />
      <span>
        מסמך הזיכוי נוצר במורנינג בלבד — <strong>יש לבצע את ההחזר לכרטיס במערכת הסליקה</strong> (תוך 14 ימי עסקים, באותו אמצעי תשלום).
      </span>
    </div>
  );

  return createPortal(
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-[9999]" onClick={busy ? undefined : onClose}>
      <div
        dir="rtl"
        className="bg-white rounded-2xl shadow-xl p-6 w-full max-w-lg mx-4 max-h-[90vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 className="text-lg font-semibold mb-1 flex items-center gap-2">
          <RotateCcw size={18} className="text-purple-600" />
          זיכוי / החזר
        </h3>
        {title && <p className="text-sm text-gray-500 mb-4">{title}</p>}

        {loading && <p className="text-sm text-gray-500">טוען...</p>}

        {!loading && stage === 'form' && suggestion && (
          <div className="space-y-4">
            <div className="bg-gray-50 rounded-lg p-3 text-sm">
              {row('מחיר מסלול', ils(suggestion.amountPaid))}
              {row('שיעורים במסלול', String(suggestion.totalLessons))}
              {row('נוצלו', String(suggestion.usedLessons))}
              {row('נותרו', String(suggestion.remainingLessons))}
              {row('מחיר לשיעור', ils(suggestion.pricePerLesson))}
              {row('דמי ביטול לפי המדיניות', ils(suggestion.policyFee))}
              {suggestion.priorRefunds > 0 && row('זוכה בעבר', ils(suggestion.priorRefunds))}
              {row('סכום מוצע', ils(suggestion.suggestedRefund), true)}
              <p className="text-xs text-gray-500 mt-2">{suggestion.feeDescription}</p>
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">סכום לזיכוי (₪) *</label>
              <input
                type="number"
                min="0.01"
                step="0.01"
                max={suggestion.refundable}
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                className={inputClass}
                dir="ltr"
              />
              <p className="text-xs text-gray-500 mt-1">ניתן לשנות את הסכום המוצע. מקסימום: {ils(suggestion.refundable)}</p>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">סיבת ביטול *</label>
              <input
                type="text"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="למשל: ביטול לבקשת ההורה"
                className={inputClass}
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">תיאור דמי הביטול</label>
              <input
                type="text"
                value={feeDescription}
                onChange={(e) => setFeeDescription(e.target.value)}
                className={inputClass}
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">מספר המסמך המקורי במורנינג (אופציונלי)</label>
              <input
                type="text"
                inputMode="numeric"
                value={originalNumber}
                onChange={(e) => setOriginalNumber(e.target.value)}
                placeholder="יאותר אוטומטית; להזין רק אם לא נמצא"
                className={inputClass}
                dir="ltr"
              />
            </div>
            {cardReminder}
          </div>
        )}

        {stage === 'confirm' && plan && (
          <div className="space-y-4 text-sm">
            <p className="font-medium text-gray-800">יופק במורנינג המסמך הבא:</p>
            <div className="bg-gray-50 rounded-lg p-3">
              {row('סוג מסמך', `${DOC_TYPE_LABELS[plan.document.type] || plan.document.type} (${plan.document.type})${plan.document.type === 400 ? ' — קבלה שלילית' : ''}`, true)}
              {plan.document.description && row('כותרת', plan.document.description)}
              {row('סכום', ils(plan.document.amount), true)}
              {row('לקוח במורנינג', plan.document.clientName || '-')}
              {row(
                'מסמך מקורי',
                `${DOC_TYPE_LABELS[plan.original.type] || plan.original.type} ${plan.original.number} · ${ils(plan.original.amount)}`,
              )}
              {plan.document.linkedDocumentIds?.length ? row('קישור', 'מקושר למסמך המקורי') : null}
              {row('אותר', SOURCE_LABELS[plan.original.source] || plan.original.source)}
            </div>
            <div className="bg-gray-50 rounded-lg p-3">
              {row('סיבת ביטול', reason)}
              {feeDescription && row('דמי ביטול', feeDescription)}
              {row('ההרשמה תעודכן', 'מבוטלת + סכום/תאריך זיכוי + הערה')}
            </div>
            {plan.previewPdf && (
              <button
                type="button"
                onClick={() => openPdf(plan.previewPdf!)}
                className="flex items-center gap-1 text-purple-700 hover:underline"
              >
                <FileText size={14} /> תצוגה מקדימה של המסמך (לא נשמר במורנינג)
              </button>
            )}
            {plan.previewError && (
              <p className="text-amber-700 bg-amber-50 rounded p-2">
                התצוגה המקדימה במורנינג נכשלה: {plan.previewError}
              </p>
            )}
            {cardReminder}
            <p className="text-red-600 font-medium">שים לב: מסמך במורנינג אינו ניתן למחיקה לאחר הפקתו.</p>
          </div>
        )}

        {stage === 'done' && result && (
          <div className="space-y-4 text-sm">
            <div className="flex items-center gap-2 text-green-700 font-medium">
              <CheckCircle size={18} />
              {DOC_TYPE_LABELS[result.document.type] || 'מסמך'} {result.document.number} הופק במורנינג
            </div>
            {result.document.url && (
              <a
                href={result.document.url}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-1 text-purple-700 hover:underline"
              >
                <ExternalLink size={14} /> פתיחת המסמך במורנינג
              </a>
            )}
            {result.registration && (
              <p className="text-gray-700">
                סה״כ זוכה בהרשמה: {ils(result.registration.refundAmount)}
                {result.registration.fullyRefunded ? ' (זיכוי מלא — סטטוס תשלום: זוכה)' : ' (זיכוי חלקי)'}
              </p>
            )}
            {result.warning && (
              <p className="text-red-700 bg-red-50 rounded p-2 font-medium">{result.warning}</p>
            )}
            {cardReminder}
          </div>
        )}

        {error && <p className="text-sm text-red-600 mt-4 whitespace-pre-line">{error}</p>}

        <div className="flex gap-3 mt-6">
          {stage === 'form' && suggestion && (
            <button
              onClick={prepare}
              disabled={busy}
              className="flex-1 bg-purple-600 text-white py-2 rounded-lg hover:bg-purple-700 disabled:opacity-50 font-medium text-sm"
            >
              {busy ? 'מאתר מסמך מקורי...' : 'המשך לאישור'}
            </button>
          )}
          {stage === 'confirm' && (
            <>
              <button
                onClick={issue}
                disabled={busy}
                className="flex-1 bg-red-600 text-white py-2 rounded-lg hover:bg-red-700 disabled:opacity-50 font-medium text-sm"
              >
                {busy ? 'מפיק...' : `אישור והפקת ${DOC_TYPE_LABELS[plan?.document.type ?? 0] || 'מסמך'}`}
              </button>
              <button
                onClick={() => { setStage('form'); setError(''); }}
                disabled={busy}
                className="px-4 py-2 text-sm text-gray-600 hover:text-gray-800 border rounded-lg hover:bg-gray-50"
              >
                חזרה
              </button>
            </>
          )}
          <button
            onClick={onClose}
            disabled={busy}
            className="px-4 py-2 text-sm text-gray-600 hover:text-gray-800 border rounded-lg hover:bg-gray-50"
          >
            {stage === 'done' ? 'סגור' : 'ביטול'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
