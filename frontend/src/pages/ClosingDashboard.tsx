import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { RefreshCcw, AlertCircle, CheckCircle2, Clock, AlertTriangle, ChevronDown, ChevronLeft } from 'lucide-react';
import { api } from '../api/client';
import PageHeader from '../components/ui/PageHeader';

type StationStatus = 'ok' | 'pending' | 'anomaly';
type ClosingStatus = 'closed' | 'pending' | 'anomaly';

interface ControlStation {
  key: string;
  label: string;
  status: StationStatus;
  evidence?: string;
  explanation?: string;
}

interface DashboardRow {
  billingPeriodId: string;
  orderName: string;
  branchName: string;
  monthStart: string;
  status: string;
  closingStatus: ClosingStatus;
  cycleCount: number;
  completedMeetings: number;
  netAmount: number;
  grossAmount: number;
  paidAmount: number;
  outstanding: number;
  proformaNumber: number | null;
  taxInvoiceNumber: number | null;
  stations: ControlStation[];
}

interface DashboardSummary {
  totalGross: number;
  totalPaid: number;
  totalOutstanding: number;
  totalOverpayment: number;
  unmatchedCredits: number;
  closedCount: number;
  pendingCount: number;
  anomalyCount: number;
  totalCount: number;
}

const HEBREW_MONTHS = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'];

function monthLabel(ym: string) {
  const [y, m] = ym.split('-').map(Number);
  return `${HEBREW_MONTHS[m - 1]} ${y}`;
}

function defaultMonth() {
  const d = new Date();
  const y = d.getMonth() === 0 ? d.getFullYear() - 1 : d.getFullYear();
  const m = d.getMonth() === 0 ? 12 : d.getMonth();
  return `${y}-${String(m).padStart(2, '0')}`;
}

const ILS = (n: number) => n.toLocaleString('he-IL', { style: 'currency', currency: 'ILS' });

const CLOSING_STATUS_CONFIG: Record<ClosingStatus, { label: string; color: string; icon: typeof CheckCircle2 }> = {
  closed: { label: 'סגור', color: 'bg-green-100 text-green-800', icon: CheckCircle2 },
  pending: { label: 'ממתין', color: 'bg-amber-100 text-amber-800', icon: Clock },
  anomaly: { label: 'חריג', color: 'bg-red-100 text-red-800', icon: AlertTriangle },
};

const STATION_STATUS_ICON: Record<StationStatus, { icon: typeof CheckCircle2; color: string }> = {
  ok: { icon: CheckCircle2, color: 'text-green-600' },
  pending: { icon: Clock, color: 'text-amber-500' },
  anomaly: { icon: AlertTriangle, color: 'text-red-600' },
};

export default function ClosingDashboard() {
  const [rows, setRows] = useState<DashboardRow[]>([]);
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [totalFiltered, setTotalFiltered] = useState(0);
  const [pageSize] = useState(50);

  const [month, setMonth] = useState(defaultMonth());
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [expandedRow, setExpandedRow] = useState<string | null>(null);

  useEffect(() => {
    setPage(1);
  }, [month, statusFilter]);

  useEffect(() => {
    load();
  }, [month, statusFilter, page]);

  async function load() {
    try {
      setLoading(true);
      setError(null);
      const params = new URLSearchParams();
      if (month) params.set('month', month);
      if (statusFilter) params.set('status', statusFilter);
      params.set('page', String(page));
      params.set('pageSize', String(pageSize));
      const { data } = await api.get(`/v1/closing-dashboard?${params}`);
      const payload = data.data ?? data;
      setRows(payload.rows ?? []);
      setSummary(payload.summary ?? null);
      setTotalFiltered(payload.totalFiltered ?? payload.total ?? 0);
    } catch (e: any) {
      setError(e?.response?.data?.message || e.message || 'שגיאה בטעינת נתונים');
    } finally {
      setLoading(false);
    }
  }

  const totalPages = Math.max(1, Math.ceil(totalFiltered / pageSize));

  const toggleRow = (id: string) => setExpandedRow(expandedRow === id ? null : id);

  return (
    <div className="space-y-6">
      <PageHeader title="בקרת סגירה חודשית" />

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-3">
        <div>
          <label className="text-sm font-medium text-gray-600 ml-2">חודש</label>
          <input
            type="month"
            value={month}
            onChange={(e) => setMonth(e.target.value)}
            className="border rounded-lg px-3 py-1.5 text-sm"
          />
        </div>
        <div>
          <label className="text-sm font-medium text-gray-600 ml-2">סטטוס</label>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="border rounded-lg px-3 py-1.5 text-sm"
          >
            <option value="">הכל</option>
            <option value="closed">סגור</option>
            <option value="pending">ממתין</option>
            <option value="anomaly">חריג</option>
          </select>
        </div>
        <button
          onClick={load}
          disabled={loading}
          className="flex items-center gap-1 px-3 py-1.5 bg-blue-600 text-white rounded-lg text-sm hover:bg-blue-700 disabled:opacity-50"
        >
          <RefreshCcw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          רענון
        </button>
      </div>

      {/* Summary cards */}
      {summary && (
        <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-8 gap-3">
          <SummaryCard label="סה״כ ברוטו" value={ILS(summary.totalGross)} />
          <SummaryCard label="שולם" value={ILS(summary.totalPaid)} color="text-green-700" />
          <SummaryCard label="יתרה פתוחה" value={ILS(summary.totalOutstanding)} color={summary.totalOutstanding > 0 ? 'text-red-700' : 'text-green-700'} />
          {summary.totalOverpayment > 0 && (
            <SummaryCard label="עודף תשלום" value={ILS(summary.totalOverpayment)} color="text-amber-600" />
          )}
          <SummaryCard label="סגורים" value={String(summary.closedCount)} color="text-green-700" />
          <SummaryCard label="ממתינים" value={String(summary.pendingCount)} color="text-amber-600" />
          <SummaryCard label="חריגים" value={String(summary.anomalyCount)} color="text-red-700" />
          <SummaryCard label="תנועות ללא שיוך" value={String(summary.unmatchedCredits)} color={summary.unmatchedCredits > 0 ? 'text-amber-600' : 'text-gray-600'} />
        </div>
      )}

      {error && (
        <div className="bg-red-50 border border-red-200 rounded-lg p-3 flex items-center gap-2 text-red-700 text-sm">
          <AlertCircle className="w-4 h-4 shrink-0" />
          {error}
        </div>
      )}

      {/* Table */}
      {!loading && rows.length === 0 && !error && (
        <div className="text-center py-12 text-gray-500">
          אין רשומות חיוב לחודש {month ? monthLabel(month) : 'הנבחר'}
        </div>
      )}

      {rows.length > 0 && (
        <div className="bg-white rounded-xl shadow-sm border overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-gray-600">
              <tr>
                <th className="px-3 py-2 text-right font-medium w-8"></th>
                <th className="px-3 py-2 text-right font-medium">הזמנה</th>
                <th className="px-3 py-2 text-right font-medium">סניף</th>
                <th className="px-3 py-2 text-right font-medium">סטטוס סגירה</th>
                <th className="px-3 py-2 text-right font-medium">בקרות</th>
                <th className="px-3 py-2 text-left font-medium">ברוטו</th>
                <th className="px-3 py-2 text-left font-medium">שולם</th>
                <th className="px-3 py-2 text-left font-medium">יתרה</th>
                <th className="px-3 py-2 text-right font-medium">חשבון עסקה</th>
                <th className="px-3 py-2 text-right font-medium">חשבונית</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {rows.map((row) => {
                const cs = CLOSING_STATUS_CONFIG[row.closingStatus];
                const StatusIcon = cs.icon;
                const isExpanded = expandedRow === row.billingPeriodId;
                return (
                  <RowGroup key={row.billingPeriodId}>
                    <tr
                      className="hover:bg-gray-50 cursor-pointer"
                      onClick={() => toggleRow(row.billingPeriodId)}
                    >
                      <td className="px-3 py-2.5">
                        {isExpanded ? <ChevronDown className="w-4 h-4 text-gray-400" /> : <ChevronLeft className="w-4 h-4 text-gray-400" />}
                      </td>
                      <td className="px-3 py-2.5 font-medium">
                        <Link
                          to={`/billing/${row.billingPeriodId}`}
                          className="text-blue-600 hover:underline"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {row.orderName || '—'}
                        </Link>
                      </td>
                      <td className="px-3 py-2.5 text-gray-600">{row.branchName || '—'}</td>
                      <td className="px-3 py-2.5">
                        <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium ${cs.color}`}>
                          <StatusIcon className="w-3.5 h-3.5" />
                          {cs.label}
                        </span>
                      </td>
                      <td className="px-3 py-2.5">
                        <StationDots stations={row.stations} />
                      </td>
                      <td className="px-3 py-2.5 text-left tabular-nums">{ILS(row.grossAmount)}</td>
                      <td className="px-3 py-2.5 text-left tabular-nums text-green-700">{ILS(row.paidAmount)}</td>
                      <td className={`px-3 py-2.5 text-left tabular-nums ${row.outstanding > 0 ? 'text-red-700 font-medium' : 'text-green-700'}`}>
                        {ILS(row.outstanding)}
                      </td>
                      <td className="px-3 py-2.5 text-gray-600">{row.proformaNumber ?? '—'}</td>
                      <td className="px-3 py-2.5 text-gray-600">{row.taxInvoiceNumber ?? '—'}</td>
                    </tr>
                    {isExpanded && (
                      <tr>
                        <td colSpan={10} className="px-6 py-4 bg-gray-50">
                          <StationDetails stations={row.stations} />
                          <div className="mt-3 text-xs text-gray-500">
                            {row.cycleCount} מחזורים · {row.completedMeetings} מפגשים הושלמו · נטו {ILS(row.netAmount)}
                          </div>
                        </td>
                      </tr>
                    )}
                  </RowGroup>
                );
              })}
            </tbody>
          </table>
          {totalPages > 1 && (
            <div className="flex items-center justify-between px-4 py-3 border-t bg-gray-50 text-sm">
              <span className="text-gray-600">
                עמוד {page} מתוך {totalPages} ({totalFiltered} תיקים)
              </span>
              <div className="flex gap-2">
                <button
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  disabled={page <= 1}
                  className="px-3 py-1 rounded border bg-white hover:bg-gray-100 disabled:opacity-40"
                >
                  הקודם
                </button>
                <button
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  disabled={page >= totalPages}
                  className="px-3 py-1 rounded border bg-white hover:bg-gray-100 disabled:opacity-40"
                >
                  הבא
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function RowGroup({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}

function SummaryCard({ label, value, color }: { label: string; value: string; color?: string }) {
  return (
    <div className="bg-white rounded-lg border p-3 text-center">
      <div className="text-xs text-gray-500 mb-1">{label}</div>
      <div className={`text-lg font-semibold ${color || 'text-gray-900'}`}>{value}</div>
    </div>
  );
}

function StationDots({ stations }: { stations: ControlStation[] }) {
  return (
    <div className="flex items-center gap-1">
      {stations.map((s) => {
        const cfg = STATION_STATUS_ICON[s.status];
        const Icon = cfg.icon;
        return (
          <span key={s.key} title={s.label}>
            <Icon className={`w-4 h-4 ${cfg.color}`} />
          </span>
        );
      })}
    </div>
  );
}

function StationDetails({ stations }: { stations: ControlStation[] }) {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
      {stations.map((s) => {
        const cfg = STATION_STATUS_ICON[s.status];
        const Icon = cfg.icon;
        return (
          <div key={s.key} className="flex items-start gap-2 bg-white rounded-lg border p-2.5">
            <Icon className={`w-5 h-5 mt-0.5 shrink-0 ${cfg.color}`} />
            <div>
              <div className="font-medium text-sm">{s.label}</div>
              {s.evidence && <div className="text-xs text-gray-600 mt-0.5">{s.evidence}</div>}
              {s.explanation && <div className="text-xs text-amber-700 mt-0.5">{s.explanation}</div>}
            </div>
          </div>
        );
      })}
    </div>
  );
}
