// Order consumption panel (institutional order page): money layer for every order, plus
// optional order lines (billing unit × ordered quantity × price) with used / reserved / available.
// Over-ordering only warns — it never blocks.
import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Gauge, Pencil, Plus, Trash2 } from 'lucide-react';
import api from '../api/client';

export interface OrderLine {
  id: string;
  label: string;
  unitMinutes: number | null;
  unitPrice: number | string;
  quantity: number | string;
  notes: string | null;
}

interface Bucket {
  ordered: number | null;
  used: number;
  reserved: number;
  available: number | null;
  status: 'ok' | 'low' | 'over' | 'untracked';
}

interface Usage {
  money: Bucket;
  lines: (Bucket & { lineId: string; label: string; unitPrice: number; unitMinutes: number | null; cycles: number })[];
  unassignedUnits: number;
  warnings: string[];
}

export const useOrderLines = (orderId: string | null | undefined) =>
  useQuery({
    queryKey: ['institutional-order-lines', orderId],
    queryFn: async () => (await api.get<OrderLine[]>(`/institutional-orders/${orderId}/lines`)).data,
    enabled: !!orderId,
  });

const fmt = (n: number, money = false) =>
  `${money ? '₪' : ''}${n.toLocaleString('he-IL', { maximumFractionDigits: 2 })}`;

const STATUS_STYLE: Record<Bucket['status'], string> = {
  ok: 'bg-green-500',
  low: 'bg-amber-500',
  over: 'bg-red-500',
  untracked: 'bg-gray-300',
};

function UsageBar({ b, money }: { b: Bucket; money?: boolean }) {
  if (b.ordered == null) {
    return (
      <p className="text-sm text-gray-500">
        לא הוזן סכום/כמות להזמנה · התקיימו {fmt(b.used, money)} · מתוכננות {fmt(b.reserved, money)}
      </p>
    );
  }
  const usedPct = Math.min(100, (b.used / b.ordered) * 100);
  const resPct = Math.min(100 - usedPct, (b.reserved / b.ordered) * 100);
  return (
    <div className="space-y-1.5">
      <div className="h-3 w-full rounded-full bg-gray-100 overflow-hidden flex">
        <div className={STATUS_STYLE[b.status]} style={{ width: `${usedPct}%` }} />
        <div className={`${STATUS_STYLE[b.status]} opacity-40`} style={{ width: `${resPct}%` }} />
      </div>
      <div className="grid grid-cols-4 gap-2 text-sm">
        <div><span className="text-gray-500 block text-xs">הוזמן</span>{fmt(b.ordered, money)}</div>
        <div><span className="text-gray-500 block text-xs">נוצל בפועל</span>{fmt(b.used, money)}</div>
        <div><span className="text-gray-500 block text-xs">משוריין (מתוכנן)</span>{fmt(b.reserved, money)}</div>
        <div>
          <span className="text-gray-500 block text-xs">יתרה זמינה</span>
          <span className={b.status === 'over' ? 'text-red-600 font-semibold' : b.status === 'low' ? 'text-amber-600 font-semibold' : 'font-semibold'}>
            {fmt(b.available ?? 0, money)}
          </span>
        </div>
      </div>
    </div>
  );
}

const emptyForm = { label: 'שעה אקדמית', unitMinutes: '45', unitPrice: '', quantity: '', notes: '' };

export default function OrderUnitsPanel({ orderId, canEdit }: { orderId: string; canEdit: boolean }) {
  const qc = useQueryClient();
  const { data: lines = [] } = useOrderLines(orderId);
  const { data: usage } = useQuery({
    queryKey: ['institutional-order-usage', orderId],
    queryFn: async () => (await api.get<Usage>(`/institutional-orders/${orderId}/usage`)).data,
  });
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  const [form, setForm] = useState(emptyForm);
  const [error, setError] = useState<string | null>(null);

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ['institutional-order-lines', orderId] });
    qc.invalidateQueries({ queryKey: ['institutional-order-usage', orderId] });
    qc.invalidateQueries({ queryKey: ['cycles'] });
    qc.invalidateQueries({ queryKey: ['meetings'] });
  };

  const save = useMutation({
    mutationFn: async () => {
      const body = {
        label: form.label.trim(),
        unitMinutes: form.unitMinutes.trim() ? Number(form.unitMinutes) : null,
        unitPrice: Number(form.unitPrice),
        quantity: Number(form.quantity),
        notes: form.notes.trim() || null,
      };
      if (editing === 'new') await api.post(`/institutional-orders/${orderId}/lines`, body);
      else await api.put(`/institutional-orders/${orderId}/lines/${editing}`, body);
    },
    onSuccess: () => { setEditing(null); setError(null); invalidate(); },
    onError: (e: any) => setError(e?.response?.data?.message || 'שמירה נכשלה'),
  });

  const remove = useMutation({
    mutationFn: async (lineId: string) => api.delete(`/institutional-orders/${orderId}/lines/${lineId}`),
    onSuccess: invalidate,
    onError: (e: any) => alert(e?.response?.data?.message || 'מחיקה נכשלה'),
  });

  const startEdit = (l?: OrderLine) => {
    setError(null);
    if (!l) { setForm(emptyForm); setEditing('new'); return; }
    setForm({
      label: l.label,
      unitMinutes: l.unitMinutes != null ? String(l.unitMinutes) : '',
      unitPrice: String(Number(l.unitPrice)),
      quantity: String(Number(l.quantity)),
      notes: l.notes ?? '',
    });
    setEditing(l.id);
  };

  return (
    <div className="card lg:col-span-3">
      <div className="card-header flex items-center justify-between">
        <h2 className="font-semibold flex items-center gap-2"><Gauge size={18} />ניצול ההזמנה</h2>
        {canEdit && editing === null && (
          <button type="button" className="btn btn-secondary btn-sm flex items-center gap-1" onClick={() => startEdit()}>
            <Plus size={14} /> שורת הזמנה
          </button>
        )}
      </div>
      <div className="card-body space-y-5">
        {usage && usage.warnings.length > 0 && (
          <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-sm text-amber-800 space-y-1">
            {usage.warnings.map((w) => (
              <p key={w} className="flex items-start gap-2"><AlertTriangle size={15} className="mt-0.5 shrink-0" />{w}</p>
            ))}
          </div>
        )}

        <div>
          <h3 className="text-sm font-medium text-gray-700 mb-2">כספי (כל ההזמנה)</h3>
          {usage ? <UsageBar b={usage.money} money /> : <p className="text-sm text-gray-400">טוען…</p>}
        </div>

        <div className="space-y-4">
          <h3 className="text-sm font-medium text-gray-700">שורות הזמנה (יחידות)</h3>
          {lines.length === 0 && editing === null && (
            <p className="text-sm text-gray-500">
              אין שורות – ההזמנה נמדדת לפי כסף בלבד. כדי לעקוב אחרי יחידות (שעות אקדמיות, ימי יריד…) מוסיפים שורה ומשייכים אליה מחזורים.
            </p>
          )}
          {lines.map((l) => {
            const u = usage?.lines.find((x) => x.lineId === l.id);
            return (
              <div key={l.id} className="p-3 rounded-lg border border-gray-200 space-y-2">
                <div className="flex items-center justify-between">
                  <p className="font-medium">
                    {fmt(Number(l.quantity))} {l.label}
                    {l.unitMinutes ? <span className="text-gray-500 text-sm"> ({l.unitMinutes} דק׳)</span> : null}
                    <span className="text-gray-500 text-sm"> × ₪{Number(l.unitPrice).toLocaleString('he-IL')}</span>
                    {u && <span className="text-gray-400 text-xs"> · {u.cycles} מחזורים</span>}
                  </p>
                  {canEdit && editing === null && (
                    <div className="flex gap-1">
                      <button type="button" className="p-1 text-gray-500 hover:text-blue-600" onClick={() => startEdit(l)} title="עריכה"><Pencil size={15} /></button>
                      <button
                        type="button"
                        className="p-1 text-gray-500 hover:text-red-600"
                        title="מחיקה"
                        onClick={() => confirm(`למחוק את השורה "${l.label}"?`) && remove.mutate(l.id)}
                      ><Trash2 size={15} /></button>
                    </div>
                  )}
                </div>
                {u && <UsageBar b={u} />}
                {l.notes && <p className="text-xs text-gray-500">{l.notes}</p>}
              </div>
            );
          })}
          {usage && usage.unassignedUnits > 0 && (
            <p className="text-xs text-gray-500">{fmt(usage.unassignedUnits)} יחידות במחזורים שעדיין לא שויכו לשורת הזמנה.</p>
          )}

          {editing !== null && (
            <div className="p-3 rounded-lg border border-blue-200 bg-blue-50/40 space-y-3">
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                <div>
                  <label className="form-label">סוג יחידה</label>
                  <input className="form-input" value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} />
                </div>
                <div>
                  <label className="form-label">דקות ליחידה</label>
                  <input type="number" min="1" className="form-input" value={form.unitMinutes} onChange={(e) => setForm({ ...form, unitMinutes: e.target.value })} />
                </div>
                <div>
                  <label className="form-label">כמות שהוזמנה</label>
                  <input type="number" min="0.25" step="0.25" className="form-input" value={form.quantity} onChange={(e) => setForm({ ...form, quantity: e.target.value })} />
                </div>
                <div>
                  <label className="form-label">מחיר ליחידה (₪)</label>
                  <input type="number" min="0" step="0.01" className="form-input" value={form.unitPrice} onChange={(e) => setForm({ ...form, unitPrice: e.target.value })} />
                </div>
              </div>
              <input className="form-input" placeholder="הערות (לא חובה)" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
              {editing !== 'new' && (
                <p className="text-xs text-gray-500">שינוי מחיר/סוג יחידה מתעדכן במחזורים המשויכים. פגישות שכבר חויבו לא ישתנו אוטומטית.</p>
              )}
              {error && <p className="text-sm text-red-600">{error}</p>}
              <div className="flex gap-2">
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={save.isPending || !form.label.trim() || !(Number(form.quantity) > 0) || form.unitPrice === ''}
                  onClick={() => save.mutate()}
                >שמירה</button>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setEditing(null)}>ביטול</button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
