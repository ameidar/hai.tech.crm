// Billing units for institutional_fixed cycles: the client is billed per unit (academic hour,
// full hour, 75 min, a 3-hour fair…), independent of the meeting duration that drives
// instructor pay. Leave the unit price empty to keep billing per meeting.

import { useOrderLines } from './OrderUnitsPanel';

export interface BillingUnitsForm {
  orderLineId: string;
  billingUnitLabel: string;
  billingUnitMinutes: string;
  billingUnitPrice: string;
  billingUnitsPerMeeting: string;
}

const PRESETS: { label: string; minutes: number | null }[] = [
  { label: 'שעה אקדמית', minutes: 45 },
  { label: 'שעה', minutes: 60 },
  { label: 'יחידה של 75 דק׳', minutes: 75 },
  { label: 'יחידה של 3 שעות', minutes: 180 },
];

type Num = number | string | null | undefined;
const str = (v: Num) => (v == null || v === '' ? '' : String(Number(v)));

export const emptyBillingUnits: BillingUnitsForm = {
  orderLineId: '',
  billingUnitLabel: '',
  billingUnitMinutes: '',
  billingUnitPrice: '',
  billingUnitsPerMeeting: '',
};

export function billingUnitsFromCycle(cycle: {
  orderLineId?: string | null;
  billingUnitLabel?: string | null;
  billingUnitMinutes?: Num;
  billingUnitPrice?: Num;
  billingUnitsPerMeeting?: Num;
}): BillingUnitsForm {
  return {
    orderLineId: cycle.orderLineId ?? '',
    billingUnitLabel: cycle.billingUnitLabel ?? '',
    billingUnitMinutes: str(cycle.billingUnitMinutes),
    billingUnitPrice: str(cycle.billingUnitPrice),
    billingUnitsPerMeeting: str(cycle.billingUnitsPerMeeting),
  };
}

/** API payload — only for institutional_fixed cycles; empty fields are sent as null. */
export function billingUnitsPayload(form: BillingUnitsForm, cycleType: string) {
  if (cycleType !== 'institutional_fixed') return {};
  const num = (v: string) => (v.trim() === '' ? null : Number(v));
  return {
    orderLineId: form.orderLineId || null,
    billingUnitLabel: form.billingUnitLabel.trim() || null,
    billingUnitMinutes: num(form.billingUnitMinutes),
    billingUnitPrice: num(form.billingUnitPrice),
    billingUnitsPerMeeting: num(form.billingUnitsPerMeeting),
  };
}

export default function BillingUnitsFields({
  value,
  onChange,
  orderId,
}: {
  value: BillingUnitsForm;
  onChange: (next: BillingUnitsForm) => void;
  orderId?: string | null;
}) {
  const { data: orderLines = [] } = useOrderLines(orderId || null);
  const linked = !!value.orderLineId;
  const preset = PRESETS.find((p) => p.label === value.billingUnitLabel);
  const price = Number(value.billingUnitPrice);
  const units = Number(value.billingUnitsPerMeeting) || 1;
  const set = (patch: Partial<BillingUnitsForm>) => onChange({ ...value, ...patch });

  return (
    <div className="border-t pt-4">
      <h4 className="font-medium text-gray-700 mb-1">יחידות חיוב</h4>
      <p className="text-xs text-gray-500 mb-3">
        גבייה מהלקוח לפי יחידה (שעה אקדמית, שעה, 75 דק׳…) ולא לפי פגישה. משך הפגישה בדקות נשאר לתשלום המדריך.
        להשאיר מחיר ריק כדי להמשיך לחייב לפי פגישה.
      </p>
      {orderLines.length > 0 && (
        <div className="mb-3 max-w-md">
          <label className="form-label">שורת הזמנה</label>
          <select
            className="form-input"
            value={value.orderLineId}
            onChange={(e) => {
              const line = orderLines.find((l) => l.id === e.target.value);
              if (!line) { set({ orderLineId: '' }); return; }
              set({
                orderLineId: line.id,
                billingUnitLabel: line.label,
                billingUnitMinutes: line.unitMinutes != null ? String(line.unitMinutes) : '',
                billingUnitPrice: String(Number(line.unitPrice)),
              });
            }}
          >
            <option value="">ללא שיוך לשורה</option>
            {orderLines.map((l) => (
              <option key={l.id} value={l.id}>
                {Number(l.quantity).toLocaleString('he-IL')} {l.label} × ₪{Number(l.unitPrice).toLocaleString('he-IL')}
              </option>
            ))}
          </select>
          {linked && <p className="text-xs text-gray-500 mt-1">סוג היחידה והמחיר נלקחים משורת ההזמנה. ניצול השורה מוצג בדף ההזמנה.</p>}
        </div>
      )}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <div>
          <label className="form-label">סוג יחידה</label>
          <select
            disabled={linked}
            className="form-input"
            value={preset ? preset.label : value.billingUnitLabel ? '__custom' : ''}
            onChange={(e) => {
              const p = PRESETS.find((x) => x.label === e.target.value);
              if (p) set({ billingUnitLabel: p.label, billingUnitMinutes: p.minutes ? String(p.minutes) : '' });
              else if (e.target.value === '__custom') set({ billingUnitLabel: value.billingUnitLabel || 'יחידה' });
              else set({ billingUnitLabel: '', billingUnitMinutes: '' });
            }}
          >
            <option value="">—</option>
            {PRESETS.map((p) => (
              <option key={p.label} value={p.label}>{p.label}{p.minutes ? ` (${p.minutes} דק׳)` : ''}</option>
            ))}
            <option value="__custom">אחר…</option>
          </select>
          {value.billingUnitLabel && !preset && (
            <div className="grid grid-cols-2 gap-2 mt-2">
              <input
                className="form-input"
                placeholder="שם היחידה"
                value={value.billingUnitLabel}
                onChange={(e) => set({ billingUnitLabel: e.target.value })}
              />
              <input
                type="number"
                min="1"
                className="form-input"
                placeholder="דקות"
                value={value.billingUnitMinutes}
                onChange={(e) => set({ billingUnitMinutes: e.target.value })}
              />
            </div>
          )}
        </div>
        <div>
          <label className="form-label">מחיר ליחידה (₪)</label>
          <input
            type="number"
            min="0"
            step="0.01"
            disabled={linked}
            className="form-input"
            placeholder="ללא – חיוב לפי פגישה"
            value={value.billingUnitPrice}
            onChange={(e) => set({ billingUnitPrice: e.target.value })}
          />
        </div>
        <div>
          <label className="form-label">יחידות לכל מפגש</label>
          <input
            type="number"
            min="0.25"
            step="0.25"
            className="form-input"
            placeholder="1"
            value={value.billingUnitsPerMeeting}
            onChange={(e) => set({ billingUnitsPerMeeting: e.target.value })}
          />
        </div>
        <div className="flex items-end">
          {price > 0 && (
            <p className="text-sm text-gray-700">
              הכנסה למפגש: <span className="font-semibold">₪{(units * price).toLocaleString('he-IL')}</span>
              <span className="block text-xs text-gray-500">{units} × ₪{price.toLocaleString('he-IL')} · ניתן לשנות יחידות בכל פגישה</span>
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
