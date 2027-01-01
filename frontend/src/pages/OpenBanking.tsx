import { useState } from 'react';
import {
  ArrowDownRight,
  ArrowUpRight,
  Banknote,
  CheckCircle2,
  CreditCard,
  ExternalLink,
  Link2,
  RefreshCw,
  Search,
  Zap,
} from 'lucide-react';
import PageHeader from '../components/ui/PageHeader';
import Loading from '../components/ui/Loading';
import {
  useOpenBankingSummary,
  useOpenBankingAccounts,
  useOpenBankingTransactions,
  useOpenBankingReconciliation,
  useApplyOpenBankingSuggestions,
  type BankTransaction,
} from '../hooks/useApi';

const ils = (n: number | null | undefined) =>
  n != null ? `₪${Math.round(n).toLocaleString('he-IL')}` : '—';

const dateStr = (d: string | null | undefined) => {
  if (!d) return '—';
  const dt = new Date(d);
  return dt.toLocaleDateString('he-IL');
};

const brandLabel: Record<string, string> = {
  mizrahi: 'מזרחי-טפחות',
  hapoalim: 'הפועלים',
  leumi: 'לאומי',
  discount: 'דיסקונט',
  fibi: 'הבינלאומי',
};

type Tab = 'overview' | 'transactions' | 'reconciliation';

export default function OpenBanking() {
  const [tab, setTab] = useState<Tab>('overview');
  const [txFilters, setTxFilters] = useState<Record<string, string | undefined>>({});
  const [page, setPage] = useState(1);
  const [showRecon, setShowRecon] = useState(false);

  const summary = useOpenBankingSummary();
  const accounts = useOpenBankingAccounts();
  const transactions = useOpenBankingTransactions({ ...txFilters, page: String(page) });
  const reconciliation = useOpenBankingReconciliation(showRecon);
  const applySuggestions = useApplyOpenBankingSuggestions();

  if (summary.isLoading) return <Loading />;

  const data = summary.data;

  return (
    <div className="space-y-6" dir="rtl">
      <PageHeader
        title="בנקאות פתוחה — תזרים"
        subtitle="יתרות בנק, תנועות והתאמות מול מסמכי מורנינג"
      />

      {/* Tab bar */}
      <div className="flex gap-2 border-b pb-1">
        {([
          ['overview', 'סקירה'],
          ['transactions', 'תנועות'],
          ['reconciliation', 'התאמות'],
        ] as [Tab, string][]).map(([key, label]) => (
          <button
            key={key}
            onClick={() => {
              setTab(key);
              if (key === 'reconciliation') setShowRecon(true);
            }}
            className={`px-4 py-2 rounded-t-lg text-sm font-medium transition-colors ${
              tab === key
                ? 'bg-indigo-50 text-indigo-700 border-b-2 border-indigo-600'
                : 'text-gray-500 hover:text-gray-700'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Overview */}
      {tab === 'overview' && (
        <div className="space-y-6">
          {/* Summary cards */}
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <Card
              icon={<Banknote className="w-5 h-5 text-green-600" />}
              title="יתרה נוכחית"
              value={ils(data?.accounts[0]?.closingBooked)}
              sub={data?.accounts[0]?.lastSyncAt ? `עודכן ${dateStr(data.accounts[0].lastSyncAt)}` : undefined}
            />
            <Card
              icon={<CreditCard className="w-5 h-5 text-blue-600" />}
              title="מסגרת זמינה"
              value={
                data?.accounts[0]?.closingBooked != null
                  ? ils(
                      (accounts.data?.[0]?.forwardAvailable as any) -
                        (accounts.data?.[0]?.closingBooked as any),
                    )
                  : '—'
              }
            />
            <Card
              icon={<CheckCircle2 className="w-5 h-5 text-indigo-600" />}
              title="תקבולים מותאמים"
              value={String(data?.matchedCredit ?? 0)}
            />
            <Card
              icon={<Link2 className="w-5 h-5 text-amber-600" />}
              title="ממתינים להתאמה"
              value={String(data?.unmatchedCredit ?? 0)}
            />
          </div>

          {/* Accounts list */}
          {accounts.data && accounts.data.length > 0 && (
            <section className="bg-white rounded-xl border p-5">
              <h3 className="font-semibold text-lg mb-3">חשבונות בנק</h3>
              <div className="overflow-x-auto">
                <table className="min-w-full text-sm">
                  <thead>
                    <tr className="border-b text-gray-500">
                      <th className="text-right py-2 pr-2">בנק</th>
                      <th className="text-right py-2">יתרה (סגירה)</th>
                      <th className="text-right py-2">זמין (כולל מסגרת)</th>
                      <th className="text-right py-2">תאריך יתרה</th>
                      <th className="text-right py-2">סנכרון אחרון</th>
                      <th className="text-right py-2">סטטוס הסכמה</th>
                    </tr>
                  </thead>
                  <tbody>
                    {accounts.data.map((a) => (
                      <tr key={a.id} className="border-b hover:bg-gray-50">
                        <td className="py-2 pr-2 font-medium">
                          {brandLabel[a.brand] || a.brand}
                        </td>
                        <td className="py-2">{ils(a.closingBooked as any)}</td>
                        <td className="py-2">{ils(a.forwardAvailable as any)}</td>
                        <td className="py-2">{dateStr(a.balanceDate)}</td>
                        <td className="py-2">{dateStr(a.lastSyncAt)}</td>
                        <td className="py-2">
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${
                              a.consentStatus === 'valid'
                                ? 'bg-green-100 text-green-700'
                                : 'bg-gray-100 text-gray-600'
                            }`}
                          >
                            {a.consentStatus === 'valid' ? 'תקף' : a.consentStatus || '—'}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </div>
      )}

      {/* Transactions */}
      {tab === 'transactions' && (
        <section className="space-y-4">
          <TransactionFilters filters={txFilters} onChange={(f) => { setTxFilters(f); setPage(1); }} />
          {transactions.isLoading ? (
            <Loading />
          ) : (
            <>
              <TransactionTable rows={transactions.data?.rows ?? []} />
              {transactions.data && transactions.data.pages > 1 && (
                <Pagination
                  page={page}
                  pages={transactions.data.pages}
                  total={transactions.data.total}
                  onPageChange={setPage}
                />
              )}
            </>
          )}
        </section>
      )}

      {/* Reconciliation */}
      {tab === 'reconciliation' && (
        <section className="space-y-4">
          {reconciliation.isLoading ? (
            <Loading />
          ) : reconciliation.data ? (
            <div className="space-y-4">
              <div className="flex items-center gap-4 text-sm text-gray-600">
                <span>נסרקו: {reconciliation.data.scanned} תנועות ללא התאמה</span>
                <span>•</span>
                <span>נמצאו: {reconciliation.data.matched} התאמות</span>
                {reconciliation.data.suggestions.length > 0 && (
                  <button
                    onClick={() =>
                      applySuggestions.mutate(
                        reconciliation.data!.suggestions.map((s) => ({
                          transactionId: s.transactionId,
                          billingPeriodId: s.billingPeriodId,
                        })),
                      )
                    }
                    disabled={applySuggestions.isLoading}
                    className="mr-auto flex items-center gap-1.5 bg-indigo-600 text-white px-3 py-1.5 rounded-lg text-sm hover:bg-indigo-700 disabled:opacity-50"
                  >
                    <Zap className="w-4 h-4" />
                    {applySuggestions.isLoading ? 'מחיל...' : `החל ${reconciliation.data.suggestions.length} התאמות`}
                  </button>
                )}
              </div>

              {reconciliation.data.suggestions.length === 0 ? (
                <p className="text-gray-400 text-center py-8">אין הצעות התאמה חדשות</p>
              ) : (
                <div className="bg-white rounded-xl border overflow-hidden">
                  <table className="min-w-full text-sm">
                    <thead>
                      <tr className="bg-gray-50 border-b text-gray-500">
                        <th className="text-right py-2 pr-3">תנועה</th>
                        <th className="text-right py-2">חשבון חודשי</th>
                        <th className="text-right py-2">סוג</th>
                      </tr>
                    </thead>
                    <tbody>
                      {reconciliation.data.suggestions.map((s) => (
                        <tr key={s.transactionId} className="border-b hover:bg-gray-50">
                          <td className="py-2 pr-3 font-mono text-xs">{s.transactionId.slice(0, 8)}</td>
                          <td className="py-2">{s.orderName}</td>
                          <td className="py-2">
                            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-green-100 text-green-700">
                              {s.confidence}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ) : null}
        </section>
      )}
    </div>
  );
}

// ── Sub-components ────────────────────────────────────────────────────────────

function Card({
  icon,
  title,
  value,
  sub,
}: {
  icon: React.ReactNode;
  title: string;
  value: string;
  sub?: string;
}) {
  return (
    <div className="bg-white rounded-xl border p-4 flex items-start gap-3">
      <div className="mt-0.5">{icon}</div>
      <div>
        <p className="text-sm text-gray-500">{title}</p>
        <p className="text-2xl font-bold">{value}</p>
        {sub && <p className="text-xs text-gray-400 mt-0.5">{sub}</p>}
      </div>
    </div>
  );
}

function TransactionFilters({
  filters,
  onChange,
}: {
  filters: Record<string, string | undefined>;
  onChange: (f: Record<string, string | undefined>) => void;
}) {
  const set = (key: string, val: string | undefined) => onChange({ ...filters, [key]: val || undefined });

  return (
    <div className="flex flex-wrap gap-3 items-end bg-white rounded-xl border p-4">
      <div>
        <label className="text-xs text-gray-500 block mb-1">מתאריך</label>
        <input
          type="date"
          value={filters.from ?? ''}
          onChange={(e) => set('from', e.target.value)}
          className="border rounded-lg px-3 py-1.5 text-sm"
        />
      </div>
      <div>
        <label className="text-xs text-gray-500 block mb-1">עד תאריך</label>
        <input
          type="date"
          value={filters.to ?? ''}
          onChange={(e) => set('to', e.target.value)}
          className="border rounded-lg px-3 py-1.5 text-sm"
        />
      </div>
      <div>
        <label className="text-xs text-gray-500 block mb-1">סוג</label>
        <select
          value={filters.type ?? ''}
          onChange={(e) => set('type', e.target.value)}
          className="border rounded-lg px-3 py-1.5 text-sm"
        >
          <option value="">הכל</option>
          <option value="credit">זיכוי</option>
          <option value="debt">חיוב</option>
        </select>
      </div>
      <div>
        <label className="text-xs text-gray-500 block mb-1">התאמה</label>
        <select
          value={filters.matched ?? 'all'}
          onChange={(e) => set('matched', e.target.value === 'all' ? undefined : e.target.value)}
          className="border rounded-lg px-3 py-1.5 text-sm"
        >
          <option value="all">הכל</option>
          <option value="yes">מותאם</option>
          <option value="no">לא מותאם</option>
        </select>
      </div>
      <div className="flex-1">
        <label className="text-xs text-gray-500 block mb-1">חיפוש</label>
        <div className="relative">
          <Search className="absolute right-2 top-2 w-4 h-4 text-gray-400" />
          <input
            type="text"
            placeholder="שם צד נגדי או תיאור..."
            value={filters.search ?? ''}
            onChange={(e) => set('search', e.target.value)}
            className="border rounded-lg pr-8 pl-3 py-1.5 text-sm w-full"
          />
        </div>
      </div>
    </div>
  );
}

function TransactionTable({ rows }: { rows: BankTransaction[] }) {
  if (rows.length === 0) {
    return <p className="text-gray-400 text-center py-8">אין תנועות</p>;
  }

  return (
    <div className="bg-white rounded-xl border overflow-hidden">
      <table className="min-w-full text-sm">
        <thead>
          <tr className="bg-gray-50 border-b text-gray-500">
            <th className="text-right py-2 pr-3">תאריך</th>
            <th className="text-right py-2">צד נגדי</th>
            <th className="text-right py-2">תיאור</th>
            <th className="text-right py-2">סכום</th>
            <th className="text-right py-2">סוג</th>
            <th className="text-right py-2">סטטוס</th>
            <th className="text-right py-2">התאמה</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((tx) => (
            <tr key={tx.id} className="border-b hover:bg-gray-50">
              <td className="py-2 pr-3">{dateStr(tx.valueDate)}</td>
              <td className="py-2 font-medium">{tx.counterpartyName || '—'}</td>
              <td className="py-2 text-gray-500 truncate max-w-[200px]">{tx.description || '—'}</td>
              <td className={`py-2 font-semibold ${tx.type === 'credit' ? 'text-green-700' : 'text-red-600'}`}>
                {tx.type === 'credit' ? (
                  <span className="flex items-center gap-1">
                    <ArrowDownRight className="w-3.5 h-3.5" />
                    {ils(tx.amount as any)}
                  </span>
                ) : (
                  <span className="flex items-center gap-1">
                    <ArrowUpRight className="w-3.5 h-3.5" />
                    {ils(Math.abs(tx.amount as any))}
                  </span>
                )}
              </td>
              <td className="py-2">
                <span
                  className={`inline-flex px-2 py-0.5 rounded-full text-xs font-medium ${
                    tx.bookingStatus === 'booked'
                      ? 'bg-gray-100 text-gray-700'
                      : 'bg-yellow-100 text-yellow-700'
                  }`}
                >
                  {tx.bookingStatus === 'booked' ? 'סופי' : 'ממתין'}
                </span>
              </td>
              <td className="py-2">
                {tx.status === 40 ? (
                  <span className="text-green-600 text-xs">מותאם במורנינג</span>
                ) : (
                  <span className="text-gray-400 text-xs">חדש</span>
                )}
              </td>
              <td className="py-2">
                {tx.billingPeriod ? (
                  <a
                    href={`/billing/${tx.billingPeriod.id}`}
                    className="flex items-center gap-1 text-indigo-600 hover:underline text-xs"
                  >
                    <Link2 className="w-3 h-3" />
                    {tx.billingPeriod.institutionalOrder.orderName}
                    {tx.billingPeriod.morningDocNumber ? ` (#${tx.billingPeriod.morningDocNumber})` : ''}
                  </a>
                ) : tx.documentId ? (
                  <span className="text-amber-600 text-xs">יש מסמך, לא מותאם</span>
                ) : (
                  <span className="text-gray-300 text-xs">—</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Pagination({
  page,
  pages,
  total,
  onPageChange,
}: {
  page: number;
  pages: number;
  total: number;
  onPageChange: (p: number) => void;
}) {
  return (
    <div className="flex items-center justify-between text-sm text-gray-500">
      <span>{total} תנועות</span>
      <div className="flex gap-1">
        <button
          disabled={page <= 1}
          onClick={() => onPageChange(page - 1)}
          className="px-3 py-1 border rounded disabled:opacity-30"
        >
          הקודם
        </button>
        <span className="px-3 py-1">
          {page} / {pages}
        </span>
        <button
          disabled={page >= pages}
          onClick={() => onPageChange(page + 1)}
          className="px-3 py-1 border rounded disabled:opacity-30"
        >
          הבא
        </button>
      </div>
    </div>
  );
}
