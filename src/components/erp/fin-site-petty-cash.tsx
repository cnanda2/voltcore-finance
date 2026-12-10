'use client';
import { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import { MapPin, Plus, Pencil, Trash2, Loader2, Download, Upload, AlertTriangle, LayoutDashboard, BookOpen, Wallet, Eye } from 'lucide-react';
import { toast } from 'sonner';
import { useTheme } from 'next-themes';
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend } from 'recharts';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter, AlertDialogAction, AlertDialogCancel } from '@/components/ui/alert-dialog';
import { useTableControls, SearchInput, PaginationBar } from './_table-controls';
import { getCurrentUserEmail } from '@/lib/current-user';
import { EXPENSE_HEADS, PAYMENT_MODES, RECEIVED, SPENT, RECEIPT_HEAD } from '@/lib/site-petty-cash';
import { parseExcelFile, generateExcelFile, ExcelRow } from '@/lib/site-petty-cash-excel';

/**
 * Site Petty Cash — each site's cash book: money received at the site and
 * money spent there against its jobs, with a running cash-in-hand balance,
 * and a dashboard of where the cash went (by month, head, job, mode, person).
 * The Site Manager has full access for their site(s); Finance and others who
 * may view petty cash see it read-only (the API enforces the same rule).
 */

interface Site { id: number; siteCode: string; name: string }
interface Job { id: number; jobCode: string; siteId: number; description?: string | null }
interface Entry {
  id: number; voucherNo: string; date: string; type: string; category: string | null; amount: number; paymentMode: string | null;
  description: string; siteId: number | null; jobCode: string | null; referenceNo: string | null; remarks: string | null;
  balance: number; site: Site | null;
}
interface FormState { id?: number; siteId: string; date: string; type: string; category: string; jobCode: string; referenceNo: string; paymentMode: string; amount: string; description: string; remarks: string }

// Chart series colours, stepped separately for each theme (validated for colour-blind separation).
const SERIES = { light: { in: '#257de0', out: '#f47230' }, dark: { in: '#338ced', out: '#e76624' } };
const ALL = 'all';

const inr = (n: number) => '₹' + (n ?? 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const day = (v: string) => String(v).slice(0, 10);
const monthKey = (v: string) => String(v).slice(0, 7);
const monthLabel = (k: string) => new Date(`${k}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'short', year: 'numeric' });
const todayStr = () => new Date().toLocaleDateString('en-CA');
const signed = (e: Entry) => (e.type === RECEIVED ? e.amount : -e.amount);
const blankForm = (siteId: string): FormState => ({ siteId, date: todayStr(), type: SPENT, category: '', jobCode: '', referenceNo: '', paymentMode: 'Cash', amount: '', description: '', remarks: '' });

// Helper functions for period filtering
const getWeekKey = (dateStr: string) => {
  const d = new Date(dateStr);
  const start = new Date(d);
  start.setDate(d.getDate() - d.getDay());
  return start.toISOString().slice(0, 10);
};
const getYearKey = (dateStr: string) => String(dateStr).slice(0, 4);
const getWeekLabel = (weekStart: string) => {
  const start = new Date(weekStart);
  const end = new Date(start);
  end.setDate(start.getDate() + 6);
  return `${start.toLocaleDateString('en-IN', { month: 'short', day: 'numeric' })} - ${end.toLocaleDateString('en-IN', { month: 'short', day: 'numeric' })}`;
};
const isInDateRange = (dateStr: string, start: string, end: string) => {
  const d = new Date(dateStr).getTime();
  const s = new Date(start).getTime();
  const e = new Date(end).getTime();
  return d >= s && d <= e;
};

async function api(method: string, body?: unknown, query = '') {
  const res = await fetch(`/api/fin/site-petty-cash${query}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'x-actor-email': getCurrentUserEmail() },
    body: body === undefined ? undefined : JSON.stringify({ ...(body as object), actor: getCurrentUserEmail() }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.success) throw new Error(json.error || `Request failed (${res.status})`);
  return json;
}

function Tile({ label, value, tone, note }: { label: string; value: string; tone?: 'bad'; note?: string }) {
  return (
    <div className="vc-panel px-4 py-3">
      <div className="text-[10px] font-semibold uppercase tracking-wider text-[#8899aa]">{label}</div>
      <div className={`mt-1 text-[20px] font-bold font-mono ${tone === 'bad' ? 'text-[#ff3d3d]' : 'text-[#e2e8f0]'}`}>{value}</div>
      {note && <div className={`mt-0.5 flex items-center gap-1 text-[10px] ${tone === 'bad' ? 'text-[#ff3d3d]' : 'text-[#5a6878]'}`}>{tone === 'bad' && <AlertTriangle size={10} />}{note}</div>}
    </div>
  );
}

/** One-hue share bars with the value written beside each bar. */
function ShareBars({ rows, color, empty }: { rows: { label: string; sub?: string; value: number }[]; color: string; empty: string }) {
  const total = rows.reduce((t, r) => t + r.value, 0);
  const max = Math.max(...rows.map(r => r.value), 1);
  if (!rows.length) return <div className="py-8 text-center text-[11px] text-[#5a6878]">{empty}</div>;
  return (
    <div className="space-y-2 p-4">
      {rows.map(r => (
        <div key={r.label} title={`${r.label}: ${inr(r.value)} (${total ? Math.round((r.value / total) * 100) : 0}%)`}>
          <div className="mb-0.5 flex justify-between gap-3 text-[11px]">
            <span className="truncate text-[#e2e8f0]">{r.label}{r.sub && <span className="ml-1.5 text-[#5a6878]">{r.sub}</span>}</span>
            <span className="whitespace-nowrap font-mono text-[#8899aa]">{inr(r.value)} · {total ? Math.round((r.value / total) * 100) : 0}%</span>
          </div>
          <div className="h-2 rounded-full bg-[#252e3a]/50"><div className="h-2 rounded-r-[4px]" style={{ width: `${(r.value / max) * 100}%`, background: color }} /></div>
        </div>
      ))}
    </div>
  );
}

function ChartTip({ active, payload, label }: any) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-lg border border-[#252e3a] bg-[#0f1318] px-3 py-2 text-[11px] shadow-lg">
      <div className="mb-1 font-semibold text-[#e2e8f0]">{label}</div>
      {payload.map((p: any) => (
        <div key={p.dataKey} className="flex items-center gap-2 text-[#8899aa]">
          <span className="inline-block h-2 w-2 rounded-sm" style={{ background: p.color }} />{p.name}: <span className="font-mono text-[#e2e8f0]">{inr(p.value)}</span>
        </div>
      ))}
    </div>
  );
}

export default function FinSitePettyCash() {
  const { resolvedTheme } = useTheme();
  const colors = resolvedTheme === 'light' ? SERIES.light : SERIES.dark;
  const [entries, setEntries] = useState<Entry[]>([]);
  const [sites, setSites] = useState<Site[]>([]);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<'dashboard' | 'book'>('dashboard');
  const [siteFilter, setSiteFilter] = useState(ALL);
  const [periodType, setPeriodType] = useState<'month' | 'week' | 'year' | 'custom'>('month');
  const [monthFilter, setMonthFilter] = useState(ALL);
  const [weekFilter, setWeekFilter] = useState(ALL);
  const [yearFilter, setYearFilter] = useState(ALL);
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const [form, setForm] = useState<FormState | null>(null);
  const [busy, setBusy] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Entry | null>(null);
  const [entrySites, setEntrySites] = useState<'all' | string[]>([]);
  const [importMode, setImportMode] = useState(false);
  const [importTab, setImportTab] = useState<'upload' | 'map' | 'preview' | 'status'>('upload');
  const [importFile, setImportFile] = useState<File | null>(null);
  const [importData, setImportData] = useState<ExcelRow[]>([]);
  const [importBusy, setImportBusy] = useState(false);
  const [importResult, setImportResult] = useState<{ success: number; failed: number; errors: string[] } | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const [book, siteRes, jobRes] = await Promise.all([
        fetch('/api/fin/site-petty-cash', { headers: { 'x-actor-email': getCurrentUserEmail() } }).then(r => r.json()),
        fetch('/api/fin/sites').then(r => r.json()),
        fetch('/api/fin/jobs').then(r => r.json()),
      ]);
      if (!book.success) throw new Error(book.error || 'Could not load the cash book');
      setEntries(book.data || []);
      setEntrySites(book.entrySites === 'all' ? 'all' : Array.isArray(book.entrySites) ? book.entrySites : []);
      setSites(siteRes.success ? siteRes.data || [] : []);
      setJobs(jobRes.success ? jobRes.data || [] : []);
      if (!siteRes.success) toast.error('Could not load sites');
    } catch (e: any) {
      setEntries([]);
      setEntrySites([]);
      toast.error(e.message || 'Could not load site petty cash');
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const canWrite = (siteCode?: string | null) => entrySites === 'all' || (!!siteCode && entrySites.includes(siteCode));
  const writableSites = useMemo(() => sites.filter(s => entrySites === 'all' || entrySites.includes(s.siteCode)), [sites, entrySites]);
  const readOnly = writableSites.length === 0;
  // A Site Manager of one site starts on that site.
  useEffect(() => { if (writableSites.length === 1 && entrySites !== 'all') setSiteFilter(String(writableSites[0].id)); }, [writableSites, entrySites]);
  const jobDesc = useMemo(() => new Map(jobs.map(j => [j.jobCode, j.description || ''])), [jobs]);
  const siteRows = useMemo(() => (siteFilter === ALL ? entries : entries.filter(e => String(e.siteId) === siteFilter)), [entries, siteFilter]);

  // Generate period options based on type
  const months = useMemo(() => [...new Set(siteRows.map(e => monthKey(e.date)))].sort().reverse(), [siteRows]);
  useEffect(() => { if (monthFilter !== ALL && !months.includes(monthFilter)) setMonthFilter(ALL); }, [months, monthFilter]);

  const weeks = useMemo(() => [...new Set(siteRows.map(e => getWeekKey(e.date)))].sort().reverse(), [siteRows]);
  useEffect(() => { if (weekFilter !== ALL && !weeks.includes(weekFilter)) setWeekFilter(ALL); }, [weeks, weekFilter]);

  const years = useMemo(() => [...new Set(siteRows.map(e => getYearKey(e.date)))].sort().reverse(), [siteRows]);
  useEffect(() => { if (yearFilter !== ALL && !years.includes(yearFilter)) setYearFilter(ALL); }, [years, yearFilter]);

  // Calculate period based on selected filter type
  const period = useMemo(() => {
    if (periodType === 'month') return monthFilter === ALL ? siteRows : siteRows.filter(e => monthKey(e.date) === monthFilter);
    if (periodType === 'week') return weekFilter === ALL ? siteRows : siteRows.filter(e => getWeekKey(e.date) === weekFilter);
    if (periodType === 'year') return yearFilter === ALL ? siteRows : siteRows.filter(e => getYearKey(e.date) === yearFilter);
    if (periodType === 'custom') return customStart && customEnd ? siteRows.filter(e => isInDateRange(e.date, customStart, customEnd)) : siteRows;
    return siteRows;
  }, [siteRows, periodType, monthFilter, weekFilter, yearFilter, customStart, customEnd]);

  const opening = useMemo(() => {
    if (periodType === 'month' && monthFilter !== ALL) return siteRows.filter(e => monthKey(e.date) < monthFilter).reduce((t, e) => t + signed(e), 0);
    if (periodType === 'week' && weekFilter !== ALL) return siteRows.filter(e => getWeekKey(e.date) < weekFilter).reduce((t, e) => t + signed(e), 0);
    if (periodType === 'year' && yearFilter !== ALL) return siteRows.filter(e => getYearKey(e.date) < yearFilter).reduce((t, e) => t + signed(e), 0);
    if (periodType === 'custom' && customStart) return siteRows.filter(e => new Date(e.date) < new Date(customStart)).reduce((t, e) => t + signed(e), 0);
    return 0;
  }, [siteRows, periodType, monthFilter, weekFilter, yearFilter, customStart]);
  const received = period.filter(e => e.type === RECEIVED).reduce((t, e) => t + e.amount, 0);
  const spentRows = period.filter(e => e.type === SPENT);
  const spent = spentRows.reduce((t, e) => t + e.amount, 0);
  const closing = Math.round((opening + received - spent) * 100) / 100;

  const monthly = useMemo(() => {
    const m = new Map<string, { month: string; received: number; spent: number }>();
    for (const e of siteRows) {
      const k = monthKey(e.date);
      const row = m.get(k) ?? { month: monthLabel(k), received: 0, spent: 0 };
      if (e.type === RECEIVED) row.received += e.amount; else row.spent += e.amount;
      m.set(k, row);
    }
    return [...m.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, v]) => v);
  }, [siteRows]);

  const groupSpend = (key: (e: Entry) => string, rows = spentRows) => {
    const m = new Map<string, number>();
    for (const e of rows) m.set(key(e), (m.get(key(e)) ?? 0) + e.amount);
    return [...m.entries()].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value);
  };
  const byHead = groupSpend(e => e.category || 'Uncategorised');
  const byJob = groupSpend(e => e.jobCode || 'No job').map(r => ({ ...r, sub: jobDesc.get(r.label) || undefined }));
  const byPerson = groupSpend(e => e.description.trim().toUpperCase(), spentRows.filter(e => e.category === 'Advance')).slice(0, 10);
  const modes = PAYMENT_MODES.map(mode => {
    const rows = period.filter(e => e.paymentMode === mode);
    return { mode, received: rows.filter(e => e.type === RECEIVED).reduce((t, e) => t + e.amount, 0), spent: rows.filter(e => e.type === SPENT).reduce((t, e) => t + e.amount, 0), count: rows.length };
  }).filter(m => m.count > 0);

  // Days in the period that ended with a site's cash in hand below zero.
  const shortDays = useMemo(() => {
    const lastOfDay = new Map<string, Entry>();
    for (const e of period) lastOfDay.set(`${e.siteId}|${day(e.date)}`, e); // entries arrive in balance order
    return [...lastOfDay.values()].filter(e => e.balance < 0).sort((a, b) => a.balance - b.balance);
  }, [period]);

  const tc = useTableControls(period, e => `${e.voucherNo} ${e.description} ${e.category ?? ''} ${e.jobCode ?? ''} ${e.referenceNo ?? ''} ${e.remarks ?? ''} ${e.paymentMode ?? ''}`, 25);

  const openCreate = () => setForm(blankForm(writableSites.some(s => String(s.id) === siteFilter) ? siteFilter : writableSites.length === 1 ? String(writableSites[0].id) : ''));
  const openEdit = (e: Entry) => setForm({
    id: e.id, siteId: String(e.siteId ?? ''), date: day(e.date), type: e.type, category: e.type === SPENT ? e.category || '' : '', jobCode: e.jobCode || '',
    referenceNo: e.referenceNo || '', paymentMode: e.paymentMode || 'Cash', amount: String(e.amount), description: e.description, remarks: e.remarks || '',
  });

  const save = async () => {
    if (!form) return;
    setBusy(true);
    try {
      const body = { ...form, siteId: Number(form.siteId), amount: Number(form.amount), category: form.type === RECEIVED ? RECEIPT_HEAD : form.category };
      const res = await api(form.id ? 'PUT' : 'POST', body);
      toast.success(form.id ? 'Entry updated' : `Entry ${res.data?.voucherNo} saved`);
      if (res.warning) toast.warning(res.warning);
      setForm(null);
      await load();
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!deleteTarget) return;
    try {
      await api('DELETE', undefined, `?id=${deleteTarget.id}`);
      toast.success(`Entry ${deleteTarget.voucherNo} deleted`);
      setDeleteTarget(null);
      await load();
    } catch (e: any) {
      toast.error(e.message);
    }
  };

  const exportExcel = async () => {
    if (!period.length) { toast.error('Nothing to export for this selection'); return; }
    try {
      const filename = `site-petty-cash-${siteFilter === ALL ? 'all-sites' : sites.find(s => String(s.id) === siteFilter)?.siteCode}-${monthFilter}.xlsx`;
      await generateExcelFile(
        period.map(e => ({
          date: day(e.date),
          voucherNo: e.voucherNo,
          siteCode: e.site?.siteCode,
          category: e.category ?? undefined,
          jobCode: e.jobCode ?? undefined,
          jobDescription: e.jobCode ? jobDesc.get(e.jobCode) : undefined,
          referenceNo: e.referenceNo ?? undefined,
          paymentMode: e.paymentMode ?? undefined,
          description: e.description,
          received: e.type === RECEIVED ? e.amount : undefined,
          spent: e.type === SPENT ? e.amount : undefined,
          balance: e.balance,
          remarks: e.remarks ?? undefined,
        })),
        filename
      );
      toast.success('Export downloaded');
    } catch (e: any) {
      toast.error(e.message || 'Export failed');
    }
  };

  const downloadTemplate = async () => {
    try {
      const filename = `site-petty-cash-import-template.xlsx`;
      await generateExcelFile(
        [
          {
            date: '2026-12-10',
            voucherNo: 'Template',
            siteCode: 'SITE-004',
            category: 'Fuel Expenses',
            jobCode: 'JOB-001',
            referenceNo: 'NA',
            paymentMode: 'Cash',
            description: 'Replace with your data',
            received: undefined,
            spent: 1000,
            balance: 0,
            remarks: 'Example row',
          },
        ],
        filename
      );
      toast.success('Template downloaded');
    } catch (e: any) {
      toast.error('Failed to download template');
    }
  };

  const handleFileSelect = async (file: File) => {
    if (!file) return;
    setImportFile(file);
    try {
      const rows = await parseExcelFile(file);
      setImportData(rows);
      setImportTab('preview');
      toast.success(`Parsed ${rows.length} rows`);
    } catch (e: any) {
      toast.error('Failed to parse file: ' + (e.message || 'Unknown error'));
    }
  };

  const handleDrag = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.type === 'dragenter' || e.type === 'dragover') {
      setDragActive(true);
    } else if (e.type === 'dragleave') {
      setDragActive(false);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    const file = e.dataTransfer.files?.[0];
    if (file) handleFileSelect(file);
  };

  const confirmImport = async () => {
    if (!importData.length) {
      toast.error('No data to import');
      return;
    }
    setImportBusy(true);
    try {
      const errors: string[] = [];
      let success = 0;
      const siteMap = new Map(sites.map(s => [s.siteCode.toLowerCase(), s.id]));

      for (let i = 0; i < importData.length; i++) {
        const row = importData[i];
        try {
          const siteId = row.site ? siteMap.get(row.site.toLowerCase()) : undefined;
          if (!siteId) {
            errors.push(`Row ${i + 2}: Site "${row.site}" not found`);
            continue;
          }

          const hasReceived = row.received && Number(row.received) > 0;
          const hasSpent = row.spent && Number(row.spent) > 0;
          if (!hasReceived && !hasSpent) {
            errors.push(`Row ${i + 2}: Either received or spent amount is required`);
            continue;
          }
          const type = hasReceived ? RECEIVED : SPENT;
          const amount = hasReceived ? row.received : row.spent;

          const res = await api('POST', {
            siteId,
            date: row.date,
            type,
            category: type === SPENT ? row.head : undefined,
            amount,
            paymentMode: row.mode || 'Cash',
            description: row.description,
            jobCode: row.job,
            referenceNo: row.poWoNo,
            remarks: row.remarks,
          });

          if (res.success) {
            success++;
          } else {
            errors.push(`Row ${i + 2}: ${res.error || 'Failed to create entry'}`);
          }
        } catch (e: any) {
          errors.push(`Row ${i + 2}: ${e.message || 'Unknown error'}`);
        }
      }

      setImportResult({ success, failed: errors.length, errors: errors.slice(0, 10) });
      setImportTab('status');
      if (success > 0) {
        await load();
        toast.success(`Imported ${success} entries`);
      }
      if (errors.length > 0) {
        toast.error(`${errors.length} rows had errors`);
      }
    } catch (e: any) {
      toast.error(e.message || 'Import failed');
    } finally {
      setImportBusy(false);
    }
  };

  if (loading) return <div className="flex h-64 items-center justify-center"><Loader2 className="animate-spin text-[#f5a623]" size={24} /></div>;

  const sel = 'bg-[#0f1318] border border-[#252e3a] rounded-lg px-2.5 py-1.5 text-[11px] text-[#e2e8f0] focus:border-[#f5a623] focus:outline-none';
  const inp = 'vc-input text-[12px] w-full';
  const lbl = 'block text-[10px] font-semibold text-[#8899aa] uppercase mb-1';
  const th = 'text-left py-2 px-3 text-[#5a6878] font-semibold uppercase tracking-wider text-[9px] whitespace-nowrap';
  const formJobs = form ? jobs.filter(j => String(j.siteId) === form.siteId) : [];
  const periodName = useMemo(() => {
    if (periodType === 'month') return monthFilter === ALL ? 'All months' : monthLabel(monthFilter);
    if (periodType === 'week') return weekFilter === ALL ? 'All weeks' : `Week of ${getWeekLabel(weekFilter)}`;
    if (periodType === 'year') return yearFilter === ALL ? 'All years' : `Year ${yearFilter}`;
    if (periodType === 'custom') return customStart && customEnd ? `${day(customStart)} to ${day(customEnd)}` : 'Custom range';
    return 'All time';
  }, [periodType, monthFilter, weekFilter, yearFilter, customStart, customEnd]);
  const multiSite = siteFilter === ALL && new Set(entries.map(e => e.siteId)).size > 1;

  return (
    <div className="space-y-4 p-6">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#f5a623]/10"><MapPin size={18} className="text-[#f5a623]" /></div>
        <div>
          <h2 className="text-[16px] font-bold text-[#e2e8f0]">Site Petty Cash</h2>
          <p className="text-[11px] text-[#5a6878]">Petty Cash › Site Petty Cash</p>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <select value={siteFilter} onChange={e => setSiteFilter(e.target.value)} className={sel} aria-label="Site">
            <option value={ALL}>All sites</option>
            {sites.map(s => <option key={s.id} value={String(s.id)}>{s.siteCode} — {s.name}</option>)}
          </select>
          <div className="flex rounded-lg border border-[#252e3a] p-0.5">
            {(['month', 'week', 'year', 'custom'] as const).map(pt => (
              <button key={pt} onClick={() => { setPeriodType(pt); if (pt === 'month') setMonthFilter(ALL); else if (pt === 'week') setWeekFilter(ALL); else if (pt === 'year') setYearFilter(ALL); }} className={`rounded-md px-2 py-1 text-[10px] font-semibold capitalize ${periodType === pt ? 'bg-[#f5a623]/15 text-[#f5a623]' : 'text-[#8899aa] hover:text-[#e2e8f0]'}`}>{pt}</button>
            ))}
          </div>
          {periodType === 'month' && <select value={monthFilter} onChange={e => setMonthFilter(e.target.value)} className={sel} aria-label="Month"><option value={ALL}>All months</option>{months.map(m => <option key={m} value={m}>{monthLabel(m)}</option>)}</select>}
          {periodType === 'week' && <select value={weekFilter} onChange={e => setWeekFilter(e.target.value)} className={sel} aria-label="Week"><option value={ALL}>All weeks</option>{weeks.map(w => <option key={w} value={w}>{getWeekLabel(w)}</option>)}</select>}
          {periodType === 'year' && <select value={yearFilter} onChange={e => setYearFilter(e.target.value)} className={sel} aria-label="Year"><option value={ALL}>All years</option>{years.map(y => <option key={y} value={y}>{y}</option>)}</select>}
          {periodType === 'custom' && (
            <div className="flex gap-1">
              <input type="date" value={customStart} onChange={e => setCustomStart(e.target.value)} className={sel} placeholder="From" title="Start date" />
              <input type="date" value={customEnd} onChange={e => setCustomEnd(e.target.value)} className={sel} placeholder="To" title="End date" />
            </div>
          )}
          <div className="flex rounded-lg border border-[#252e3a] p-0.5">
            {([['dashboard', 'Dashboard', LayoutDashboard], ['book', 'Cash Book', BookOpen]] as const).map(([key, label, Icon]) => (
              <button key={key} onClick={() => setTab(key)} className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] ${tab === key ? 'bg-[#f5a623]/15 text-[#f5a623]' : 'text-[#8899aa] hover:text-[#e2e8f0]'}`}><Icon size={12} />{label}</button>
            ))}
          </div>
          {readOnly
            ? <span className="vc-badge flex items-center gap-1 bg-[#252e3a] text-[#8899aa]" title="Entries are made by the Site Manager"><Eye size={11} /> Read only</span>
            : <button onClick={openCreate} className="vc-btn-primary flex items-center gap-1.5"><Plus size={13} /> New Entry</button>}
          {!readOnly && <button onClick={() => setImportMode(true)} className="vc-btn-ghost flex items-center gap-1.5" title="Import from Excel"><Upload size={13} /> Import</button>}
          <button onClick={exportExcel} className="vc-btn-ghost flex items-center gap-1.5"><Download size={13} /> Export</button>
          <input ref={fileInputRef} type="file" accept=".xlsx,.xls" onChange={e => e.target.files?.[0] && handleFileSelect(e.target.files[0])} style={{ display: 'none' }} />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile label={`Opening balance · ${periodName}`} value={inr(opening)} tone={opening < 0 ? 'bad' : undefined} note={
          periodType === 'month' ? (monthFilter === ALL ? 'Start of the cash book' : 'Cash in hand at month start') :
          periodType === 'week' ? (weekFilter === ALL ? 'Start of the cash book' : 'Cash in hand at week start') :
          periodType === 'year' ? (yearFilter === ALL ? 'Start of the cash book' : 'Cash in hand at year start') :
          periodType === 'custom' && customStart ? 'Cash in hand at period start' : 'Start of the cash book'
        } />
        <Tile label="Received" value={inr(received)} note={`${period.filter(e => e.type === RECEIVED).length} receipts`} />
        <Tile label="Spent" value={inr(spent)} note={`${spentRows.length} payments`} />
        <Tile label="Closing balance" value={inr(closing)} tone={closing < 0 ? 'bad' : undefined} note={closing < 0 ? 'Overspent — more paid out than received' : 'Cash in hand'} />
      </div>

      {tab === 'dashboard' && (entries.length === 0 ? (
        <div className="vc-panel flex min-h-[260px] flex-col items-center justify-center gap-2 text-[12px] text-[#5a6878]">
          <Wallet size={22} className="text-[#5a6878]" />
          {readOnly ? 'No site petty cash entries yet. Site Managers record them; they will show here.' : <>No site petty cash entries yet. Use <span className="text-[#f5a623]">New Entry</span> to record money received or spent at a site.</>}
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="vc-panel lg:col-span-2">
            <div className="vc-panel-header"><span className="text-[12px] font-semibold text-[#e2e8f0]">Received vs spent by month</span><span className="ml-auto text-[10px] text-[#5a6878]">{siteFilter === ALL ? 'All sites' : sites.find(s => String(s.id) === siteFilter)?.name}</span></div>
            <div className="h-[260px] p-3">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={monthly} barGap={2} margin={{ top: 8, right: 8, left: 8, bottom: 0 }}>
                  <CartesianGrid vertical={false} stroke="#252e3a" strokeOpacity={0.5} />
                  <XAxis dataKey="month" tick={{ fill: '#8899aa', fontSize: 10 }} axisLine={{ stroke: '#252e3a' }} tickLine={false} />
                  <YAxis tick={{ fill: '#8899aa', fontSize: 10 }} axisLine={false} tickLine={false} tickFormatter={v => `₹${Number(v) >= 1000 ? `${Math.round(Number(v) / 1000)}k` : v}`} width={48} />
                  <Tooltip content={<ChartTip />} cursor={{ fill: '#252e3a', fillOpacity: 0.3 }} />
                  <Legend wrapperStyle={{ fontSize: 11, color: '#8899aa' }} iconType="square" iconSize={8} />
                  <Bar dataKey="received" name="Received" fill={colors.in} radius={[4, 4, 0, 0]} maxBarSize={28} />
                  <Bar dataKey="spent" name="Spent" fill={colors.out} radius={[4, 4, 0, 0]} maxBarSize={28} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="vc-panel">
            <div className="vc-panel-header"><span className="text-[12px] font-semibold text-[#e2e8f0]">Spend by expense head</span><span className="ml-auto text-[10px] text-[#5a6878]">{periodName}</span></div>
            <ShareBars rows={byHead} color={colors.out} empty="No spending in this period" />
          </div>

          <div className="vc-panel">
            <div className="vc-panel-header"><span className="text-[12px] font-semibold text-[#e2e8f0]">Spend by job code</span><span className="ml-auto text-[10px] text-[#5a6878]">{periodName}</span></div>
            <ShareBars rows={byJob} color={colors.out} empty="No spending in this period" />
          </div>

          <div className="vc-panel">
            <div className="vc-panel-header"><span className="text-[12px] font-semibold text-[#e2e8f0]">Advances by person (top 10)</span><span className="ml-auto text-[10px] text-[#5a6878]">{periodName}</span></div>
            <ShareBars rows={byPerson} color={colors.out} empty="No advances in this period" />
          </div>

          <div className="space-y-4">
            <div className="vc-panel">
              <div className="vc-panel-header"><span className="text-[12px] font-semibold text-[#e2e8f0]">By payment mode</span></div>
              <table className="w-full text-[11px]">
                <thead><tr className="bg-[#0f1318]"><th className={th}>Mode</th><th className={`${th} text-right`}>Received</th><th className={`${th} text-right`}>Spent</th><th className={`${th} text-right`}>Entries</th></tr></thead>
                <tbody className="divide-y divide-[#1a2028]">
                  {modes.map(m => (
                    <tr key={m.mode}><td className="px-3 py-2 text-[#e2e8f0]">{m.mode}</td><td className="px-3 py-2 text-right font-mono text-[#8899aa]">{inr(m.received)}</td><td className="px-3 py-2 text-right font-mono text-[#8899aa]">{inr(m.spent)}</td><td className="px-3 py-2 text-right text-[#8899aa]">{m.count}</td></tr>
                  ))}
                  {!modes.length && <tr><td colSpan={4} className="py-6 text-center text-[#5a6878]">No entries in this period</td></tr>}
                </tbody>
              </table>
            </div>
            <div className="vc-panel">
              <div className="vc-panel-header">
                <AlertTriangle size={13} className={shortDays.length ? 'text-[#ff3d3d]' : 'text-[#5a6878]'} />
                <span className="text-[12px] font-semibold text-[#e2e8f0]">Days the cash went below zero</span>
                <span className={`vc-badge ml-auto ${shortDays.length ? 'bg-[#ff3d3d]/15 text-[#ff3d3d]' : 'bg-[#252e3a] text-[#8899aa]'}`}>{shortDays.length}</span>
              </div>
              {shortDays.length ? (
                <table className="w-full text-[11px]">
                  <thead><tr className="bg-[#0f1318]"><th className={th}>Date</th>{multiSite && <th className={th}>Site</th>}<th className={`${th} text-right`}>Cash in hand at day end</th></tr></thead>
                  <tbody className="divide-y divide-[#1a2028]">
                    {shortDays.slice(0, 8).map(e => (
                      <tr key={e.id}><td className="px-3 py-2 font-mono text-[#e2e8f0]">{day(e.date)}</td>{multiSite && <td className="px-3 py-2 text-[#8899aa]">{e.site?.siteCode}</td>}<td className="px-3 py-2 text-right font-mono text-[#ff3d3d]">{inr(e.balance)}</td></tr>
                    ))}
                  </tbody>
                </table>
              ) : <div className="py-6 text-center text-[11px] text-[#5a6878]">Cash in hand never went below zero in this period</div>}
            </div>
          </div>
        </div>
      ))}

      {tab === 'book' && (
        <div className="vc-panel">
          <div className="vc-panel-header">
            <BookOpen size={15} className="text-[#f5a623]" />
            <span className="text-[12px] font-semibold text-[#e2e8f0]">Cash Book · {periodName}</span>
            <span className="vc-badge ml-auto bg-[#252e3a] text-[#8899aa]">{tc.total}</span>
            <div className="ml-2"><SearchInput value={tc.search} onChange={tc.setSearch} placeholder="Search description, head, job..." /></div>
          </div>
          <div className="overflow-x-auto"><div className="max-h-[560px] overflow-y-auto">
            <table className="w-full min-w-max text-[11px]">
              <thead className="sticky top-0 z-10"><tr className="bg-[#0f1318]">
                {['Date', 'Voucher', ...(multiSite ? ['Site'] : []), 'Head', 'Job Code', 'PO / WO No', 'Mode', 'Description'].map(h => <th key={h} className={th}>{h}</th>)}
                <th className={`${th} text-right`}>Received</th><th className={`${th} text-right`}>Spent</th><th className={`${th} text-right`}>Balance</th><th className={th}>Remarks</th><th className={th}></th>
              </tr></thead>
              <tbody className="divide-y divide-[#1a2028]">
                {monthFilter !== ALL && !multiSite && (
                  <tr className="bg-[#0f1318]/50"><td colSpan={9} className="px-3 py-2 font-semibold text-[#8899aa]">Opening balance</td><td className={`px-3 py-2 text-right font-mono ${opening < 0 ? 'text-[#ff3d3d]' : 'text-[#e2e8f0]'}`}>{inr(opening)}</td><td colSpan={2} /></tr>
                )}
                {tc.pageItems.map(e => (
                  <tr key={e.id} className="hover:bg-[#141920]">
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-[#8899aa]">{day(e.date)}</td>
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-[#f5a623]">{e.voucherNo}</td>
                    {multiSite && <td className="px-3 py-2 text-[#8899aa]">{e.site?.siteCode}</td>}
                    <td className="whitespace-nowrap px-3 py-2 text-[#e2e8f0]">{e.category}</td>
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-[#8899aa]" title={e.jobCode ? jobDesc.get(e.jobCode) : ''}>{e.jobCode || '—'}</td>
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-[#8899aa]">{e.referenceNo || '—'}</td>
                    <td className="px-3 py-2 text-[#8899aa]">{e.paymentMode}</td>
                    <td className="max-w-[260px] truncate px-3 py-2 text-[#e2e8f0]" title={e.description}>{e.description}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-right font-mono text-[#e2e8f0]">{e.type === RECEIVED ? inr(e.amount) : ''}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-right font-mono text-[#e2e8f0]">{e.type === SPENT ? inr(e.amount) : ''}</td>
                    <td className={`whitespace-nowrap px-3 py-2 text-right font-mono ${e.balance < 0 ? 'text-[#ff3d3d]' : 'text-[#8899aa]'}`}>{inr(e.balance)}</td>
                    <td className="max-w-[200px] truncate px-3 py-2 text-[#5a6878]" title={e.remarks || ''}>{e.remarks || ''}</td>
                    <td className="px-3 py-2">{canWrite(e.site?.siteCode) && <div className="flex gap-1">
                      <button title="Edit" onClick={() => openEdit(e)} className="rounded p-1 text-[#5a6878] hover:bg-[#00d4ff]/10 hover:text-[#00d4ff]"><Pencil size={13} /></button>
                      <button title="Delete" onClick={() => setDeleteTarget(e)} className="rounded p-1 text-[#5a6878] hover:bg-[#ff3d3d]/10 hover:text-[#ff3d3d]"><Trash2 size={13} /></button>
                    </div>}</td>
                  </tr>
                ))}
                {tc.pageItems.length === 0 && <tr><td colSpan={14} className="py-8 text-center text-[#5a6878]">{entries.length ? 'No entries match this selection' : 'No site petty cash entries yet'}</td></tr>}
              </tbody>
              {period.length > 0 && (
                <tfoot><tr className="border-t border-[#252e3a] bg-[#0f1318] font-semibold">
                  <td colSpan={multiSite ? 8 : 7} className="px-3 py-2 text-[#8899aa]">Total · {periodName}</td>
                  <td className="px-3 py-2 text-right font-mono text-[#e2e8f0]">{inr(received)}</td>
                  <td className="px-3 py-2 text-right font-mono text-[#e2e8f0]">{inr(spent)}</td>
                  <td className={`px-3 py-2 text-right font-mono ${closing < 0 ? 'text-[#ff3d3d]' : 'text-[#e2e8f0]'}`}>{inr(closing)}</td>
                  <td colSpan={2} />
                </tr></tfoot>
              )}
            </table>
          </div>
          <PaginationBar page={tc.page} totalPages={tc.totalPages} pageSize={tc.pageSize} setPage={tc.setPage} setPageSize={tc.setPageSize} from={tc.from} to={tc.to} total={tc.total} /></div>
        </div>
      )}

      <Dialog open={!!form} onOpenChange={o => { if (!o) setForm(null); }}>
        <DialogContent aria-describedby={undefined} className="max-h-[90vh] overflow-y-auto border-[#252e3a] bg-[#161c24] text-[#e2e8f0] sm:max-w-2xl">
          <DialogHeader><DialogTitle>{form?.id ? 'Edit entry' : 'New site petty cash entry'}</DialogTitle></DialogHeader>
          {form && (
            <div className="grid grid-cols-2 gap-3">
              <div className="col-span-2 flex rounded-lg border border-[#252e3a] p-0.5">
                {[[SPENT, 'Money spent'], [RECEIVED, 'Money received']].map(([v, label]) => (
                  <button key={v} type="button" onClick={() => setForm({ ...form, type: v })} className={`flex-1 rounded-md py-1.5 text-[12px] ${form.type === v ? 'bg-[#f5a623]/15 text-[#f5a623]' : 'text-[#8899aa]'}`}>{label}</button>
                ))}
              </div>
              <div><label className={lbl}>Site *</label>
                <select value={form.siteId} onChange={e => setForm({ ...form, siteId: e.target.value, jobCode: '' })} className={inp}>
                  <option value="">Select site</option>{writableSites.map(s => <option key={s.id} value={String(s.id)}>{s.siteCode} — {s.name}</option>)}
                </select></div>
              <div><label className={lbl}>Date *</label><input type="date" max={todayStr()} value={form.date} onChange={e => setForm({ ...form, date: e.target.value })} className={inp} /></div>
              {form.type === SPENT && (
                <div><label className={lbl}>Expense head *</label>
                  <select value={form.category} onChange={e => setForm({ ...form, category: e.target.value })} className={inp}>
                    <option value="">Select head</option>{EXPENSE_HEADS.map(h => <option key={h} value={h}>{h}</option>)}
                  </select></div>
              )}
              <div><label className={lbl}>Job code {form.type === SPENT ? '*' : '(optional)'}</label>
                <select value={form.jobCode} onChange={e => setForm({ ...form, jobCode: e.target.value })} className={inp} disabled={!form.siteId}>
                  <option value="">{form.siteId ? (formJobs.length ? 'Select job' : 'No jobs at this site') : 'Select a site first'}</option>
                  {formJobs.map(j => <option key={j.id} value={j.jobCode}>{j.jobCode}{j.description ? ` — ${j.description}` : ''}</option>)}
                </select></div>
              <div><label className={lbl}>PO / WO No</label><input value={form.referenceNo} onChange={e => setForm({ ...form, referenceNo: e.target.value })} placeholder="e.g. client work order, or NA" className={inp} /></div>
              <div><label className={lbl}>Payment mode *</label>
                <select value={form.paymentMode} onChange={e => setForm({ ...form, paymentMode: e.target.value })} className={inp}>{PAYMENT_MODES.map(m => <option key={m} value={m}>{m}</option>)}</select></div>
              <div><label className={lbl}>Amount (₹) *</label><input type="number" min="0" step="0.01" value={form.amount} onChange={e => setForm({ ...form, amount: e.target.value })} className={inp} /></div>
              <div className="col-span-2"><label className={lbl}>{form.type === RECEIVED ? 'Received from *' : 'Paid to / purpose *'}</label>
                <input value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} placeholder={form.type === RECEIVED ? 'e.g. From site manager' : 'e.g. Worker name, or what was bought'} className={inp} /></div>
              <div className="col-span-2"><label className={lbl}>Remarks</label><input value={form.remarks} onChange={e => setForm({ ...form, remarks: e.target.value })} className={inp} /></div>
            </div>
          )}
          <DialogFooter>
            <button onClick={() => setForm(null)} className="vc-btn-ghost">Cancel</button>
            <button onClick={save} disabled={busy} className="vc-btn-primary flex items-center gap-1.5 disabled:opacity-50">{busy && <Loader2 size={13} className="animate-spin" />}{form?.id ? 'Save changes' : 'Save entry'}</button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!deleteTarget} onOpenChange={o => { if (!o) setDeleteTarget(null); }}>
        <AlertDialogContent className="border-[#252e3a] bg-[#161c24] text-[#e2e8f0]">
          <AlertDialogHeader>
            <AlertDialogTitle>Delete entry {deleteTarget?.voucherNo}?</AlertDialogTitle>
            <AlertDialogDescription className="text-[#8899aa]">{deleteTarget?.description} — {deleteTarget ? inr(deleteTarget.amount) : ''}. The site&apos;s balance is recalculated without it.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="vc-btn-ghost">Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={remove} className="vc-btn-danger">Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog open={importMode} onOpenChange={o => { if (!o) { setImportMode(false); setImportTab('upload'); setImportFile(null); setImportData([]); setImportResult(null); } }}>
        <DialogContent aria-describedby={undefined} className="border-[#252e3a] bg-[#161c24] text-[#e2e8f0] sm:max-w-4xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <button onClick={() => setImportMode(false)} className="text-[#5a6878] hover:text-[#e2e8f0]">← Data Import</button>
              </div>
              <div className="flex gap-1 rounded-lg border border-[#252e3a] p-0.5">
                {(['upload', 'preview', 'status'] as const).map(tab => (
                  <button
                    key={tab}
                    onClick={() => setImportTab(tab)}
                    disabled={tab === 'preview' && !importData.length}
                    className={`rounded-md px-3 py-1 text-[11px] font-semibold capitalize transition ${importTab === tab ? 'bg-[#f5a623]/15 text-[#f5a623]' : 'text-[#8899aa] disabled:opacity-50'}`}
                  >
                    {tab === 'upload' && '📤 Upload'}{tab === 'preview' && '👁 Preview'}{tab === 'status' && '✓ Status'}
                  </button>
                ))}
              </div>
            </div>
          </DialogHeader>

          {importTab === 'upload' && (
            <div className="grid grid-cols-3 gap-6">
              <div className="col-span-2 space-y-6">
                <div>
                  <h3 className="mb-2 text-[14px] font-bold text-[#e2e8f0]">Import Excel Spreadsheet</h3>
                  <p className="text-[12px] text-[#8899aa]">Upload your Petty Cash data to begin the automated import process. We support .xlsx and .csv formats.</p>
                </div>

                <div
                  onDragEnter={handleDrag}
                  onDragLeave={handleDrag}
                  onDragOver={handleDrag}
                  onDrop={handleDrop}
                  className={`rounded-lg border-2 border-dashed p-12 text-center transition ${dragActive ? 'border-[#f5a623] bg-[#f5a623]/5' : 'border-[#252e3a] hover:border-[#f5a623]/50'}`}
                >
                  <div className="mb-3 text-[32px]">📄</div>
                  <div className="mb-1 text-[14px] font-semibold text-[#e2e8f0]">Drag and drop file here</div>
                  <div className="mb-4 text-[12px] text-[#8899aa]">or click to browse from your computer</div>
                  <button
                    onClick={() => fileInputRef.current?.click()}
                    className="vc-btn-primary rounded-lg px-6 py-2.5 text-[12px] font-semibold"
                  >
                    📁 Select File
                  </button>
                </div>

                {importFile && (
                  <div className="rounded-lg bg-[#0f1318] p-3">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-[#8899aa]">Selected File</div>
                    <div className="mt-2 flex items-center justify-between">
                      <div className="text-[12px] text-[#e2e8f0]">{importFile.name}</div>
                      <button onClick={() => { setImportFile(null); setImportData([]); }} className="text-[11px] text-[#ff3d3d] hover:underline">Remove</button>
                    </div>
                  </div>
                )}
              </div>

              <div className="rounded-lg border border-[#252e3a] bg-[#0f1318] p-4">
                <div className="mb-3 text-[12px] font-bold text-[#e2e8f0]">📋 Setup Guide</div>
                <div className="space-y-2.5 text-[11px] text-[#8899aa]">
                  <div>
                    <div className="mb-1 text-[#00d4ff]">✓ Download Template</div>
                    <p>Get a sample file with correct column structure</p>
                  </div>
                  <div>
                    <div className="mb-1 text-[#00d4ff]">✓ Required Fields</div>
                    <p>Date, Site Code, Description, and Amount (Received or Spent)</p>
                  </div>
                  <div>
                    <div className="mb-1 text-[#00d4ff]">✓ Expense Head</div>
                    <p>Required for Debit (spent) entries only</p>
                  </div>
                  <div>
                    <div className="mb-1 text-[#00d4ff]">✓ Job Code</div>
                    <p>Must belong to the specified site</p>
                  </div>
                </div>
                <button
                  onClick={downloadTemplate}
                  className="mt-4 w-full rounded-lg border border-[#252e3a] px-3 py-2.5 text-[11px] font-semibold text-[#00d4ff] hover:bg-[#00d4ff]/10 transition"
                >
                  📥 Download Template
                </button>
              </div>
            </div>
          )}

          {importTab === 'preview' && (
            <div className="space-y-3">
              <div>
                <h3 className="mb-2 text-[14px] font-bold text-[#e2e8f0]">Preview Imported Data</h3>
                <p className="text-[12px] text-[#8899aa]">Review your data before importing. {importData.length} rows will be imported.</p>
              </div>
              <div className="max-h-[400px] overflow-x-auto rounded-lg border border-[#252e3a]">
                <table className="w-full text-[10px]">
                  <thead className="bg-[#0f1318] sticky top-0">
                    <tr>
                      <th className="border-b border-[#252e3a] px-2 py-2 text-left text-[#8899aa]">Date</th>
                      <th className="border-b border-[#252e3a] px-2 py-2 text-left text-[#8899aa]">Site</th>
                      <th className="border-b border-[#252e3a] px-2 py-2 text-left text-[#8899aa]">Description</th>
                      <th className="border-b border-[#252e3a] px-2 py-2 text-left text-[#8899aa]">Head</th>
                      <th className="border-b border-[#252e3a] px-2 py-2 text-right text-[#8899aa]">Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {importData.slice(0, 20).map((row, i) => (
                      <tr key={i} className="border-b border-[#252e3a] hover:bg-[#0f1318]/50">
                        <td className="px-2 py-1.5 text-[#8899aa]">{row.date}</td>
                        <td className="px-2 py-1.5 text-[#e2e8f0]">{row.site}</td>
                        <td className="px-2 py-1.5 text-[#e2e8f0] max-w-[150px] truncate">{row.description}</td>
                        <td className="px-2 py-1.5 text-[#8899aa]">{row.head || '—'}</td>
                        <td className="px-2 py-1.5 text-right font-mono text-[#e2e8f0]">
                          {row.received ? `₹${Number(row.received).toLocaleString('en-IN')}` : row.spent ? `-₹${Number(row.spent).toLocaleString('en-IN')}` : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {importData.length > 20 && <p className="text-[11px] text-[#8899aa]">... and {importData.length - 20} more rows</p>}
            </div>
          )}

          {importTab === 'status' && importResult && (
            <div className="space-y-4">
              <div>
                <h3 className="mb-2 text-[14px] font-bold text-[#e2e8f0]">Import Results</h3>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="rounded-lg bg-[#0f1318] p-4 text-center">
                  <div className="text-[32px] font-bold text-[#00d4ff]">{importResult.success}</div>
                  <div className="mt-1 text-[11px] text-[#8899aa] uppercase tracking-wider">Successfully Imported</div>
                </div>
                <div className="rounded-lg bg-[#0f1318] p-4 text-center">
                  <div className="text-[32px] font-bold text-[#ff3d3d]">{importResult.failed}</div>
                  <div className="mt-1 text-[11px] text-[#8899aa] uppercase tracking-wider">Failed Rows</div>
                </div>
              </div>
              {importResult.errors.length > 0 && (
                <div className="rounded-lg border border-[#ff3d3d]/30 bg-[#ff3d3d]/5 p-3">
                  <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-[#ff3d3d]">❌ Errors</div>
                  <div className="max-h-[300px] space-y-1 overflow-y-auto text-[10px] text-[#ff3d3d]">
                    {importResult.errors.map((err, i) => (
                      <div key={i}>• {err}</div>
                    ))}
                    {importResult.failed > 10 && <div className="mt-2 text-[#8899aa]">... and {importResult.failed - 10} more errors</div>}
                  </div>
                </div>
              )}
            </div>
          )}

          <DialogFooter className="mt-6 border-t border-[#252e3a] pt-4">
            {importTab === 'upload' && (
              <>
                <button onClick={() => setImportMode(false)} className="vc-btn-ghost">Cancel</button>
                <button onClick={() => importData.length > 0 && setImportTab('preview')} disabled={!importData.length} className="vc-btn-primary disabled:opacity-50">Next</button>
              </>
            )}
            {importTab === 'preview' && (
              <>
                <button onClick={() => setImportTab('upload')} className="vc-btn-ghost">Back</button>
                <button onClick={confirmImport} disabled={importBusy} className="vc-btn-primary flex items-center gap-1.5 disabled:opacity-50">
                  {importBusy && <Loader2 size={12} className="animate-spin" />}
                  {importBusy ? 'Importing...' : 'Import'}
                </button>
              </>
            )}
            {importTab === 'status' && (
              <button onClick={() => setImportMode(false)} className="vc-btn-primary">Done</button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
