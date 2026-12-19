'use client';
import { useState, useMemo, useEffect, useCallback } from 'react';
import { Building, Plus, Pencil, Trash2, Loader2, Download, Upload, LayoutDashboard, BookOpen, Wallet, Eye, AlertTriangle, ArrowDownLeft, ArrowUpRight, Send, BarChart3, Lock } from 'lucide-react';
import { toast } from 'sonner';
import { useTheme } from 'next-themes';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter, AlertDialogAction, AlertDialogCancel } from '@/components/ui/alert-dialog';
import { useTableControls, SearchInput, PaginationBar, ColumnMenuTh, SortableTh } from './_table-controls';
import { getCurrentUserEmail } from '@/lib/current-user';
import { HO_ACCOUNT_TYPES, HO_MODES, DEBIT, CREDIT, validateHoForm, type HoField } from '@/lib/ho-petty-cash';
import { firstInvalid, type FieldErrors } from '@/lib/field-rules';
import { FieldError, fieldBorderError } from '@/components/ui/field-error';
import { generateHoExcelFile } from '@/lib/ho-petty-cash-excel';
import HoPettyCashImport from './fin-ho-petty-cash-import';
import PettyCashAnalytics, { type CashRow, type Breakdown } from './petty-cash-analytics';
import { CashAttachmentsField, uploadCashAttachments } from './cash-attachments-field';
import { ALL_TIME, PeriodControl, inRange, openingBefore, periodLabel, periodRange, periodSlug, type Period } from './petty-cash-period';
import { HoFundAllocations, PENDING, useCashTransfers } from './petty-cash-transfers';
import PettyCashReport, { type ReportRow } from './petty-cash-report';

/**
 * HO Petty Cash — the head-office cash book from the "Ho Expenses Personal"
 * workbook: movements under a Category (HO / BALCO / HILTI / …), a Site, an
 * Account type, a Mode, a Description, with Debit (paid out) and Credit
 * (received) and a running balance. Dashboard: received vs paid by month,
 * spend by account type and category, and by payment mode.
 */

interface Entry {
  id: number; voucherNo: string; date: string; category: string; site: string; accountType: string;
  mode: string; description: string; debit: number; credit: number; amount: number; type: string;
  jobCode: string; poNo: string; balance: number; remarks: string; transferNo: string;
}
interface Job { id: number; jobCode: string; siteId: number; description?: string | null; po?: { poNo: string } | null }
interface FormState {
  id?: number; voucherNo?: string; date: string; type: string; category: string; site: string; accountType: string;
  mode: string; description: string; amount: string; jobCode: string; referenceNo: string; remarks: string;
}

const ALL = 'all';
const BLANK = '(Blank)';
/** Order the fields appear in the entry form: a failed save focuses the first of these that is wrong. */
const HO_FIELD_ORDER: HoField[] = ['date', 'amount', 'referenceNo', 'accountType', 'mode', 'description', 'remarks'];
type ColKey = 'category' | 'site' | 'job' | 'po' | 'accountType' | 'mode';
const NO_COL_FILTER: Record<ColKey, string[]> = { category: [], site: [], job: [], po: [], accountType: [], mode: [] };

const inr = (n: number) => '₹' + (n ?? 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const day = (v: string) => String(v).slice(0, 10);
const todayStr = () => new Date().toLocaleDateString('en-CA');
const signed = (e: Entry) => e.credit - e.debit;
const blankForm = (): FormState => ({
  date: todayStr(), type: DEBIT, category: 'HO', site: 'OFFICE', accountType: '', mode: 'CASH',
  description: '', amount: '', jobCode: '', referenceNo: '', remarks: '',
});

/** Newest first by default; ties by entry order, so the running balance reads bottom-up. */
const NEWEST_FIRST = { key: 'date', dir: 'desc' as const, accessor: (e: Entry) => `${e.date}|${String(e.id).padStart(10, '0')}` };
const withValue = (list: readonly string[], value: string) => (value && !list.some(v => v.toLowerCase() === value.toLowerCase()) ? [value, ...list] : list);

async function api(method: string, body?: unknown, query = '') {
  const res = await fetch(`/api/fin/ho-petty-cash${query}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'x-actor-email': getCurrentUserEmail() },
    body: body === undefined ? undefined : JSON.stringify({ ...(body as object), actor: getCurrentUserEmail() }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.success) throw new Error(json.error || `Request failed (${res.status})`);
  return json;
}

/** The voucher number at the top of the entry form: the saved one when editing, the next free one for a new entry. */
function VoucherBanner({ voucherNo, saved, transfer }: { voucherNo: string; saved: boolean; transfer?: boolean }) {
  const failed = voucherNo === 'unavailable';
  return (
    <div className="col-span-2 flex items-center justify-between rounded-lg border border-[#f5a623]/40 bg-[#f5a623]/5 px-3 py-2">
      <span className="text-[10px] font-semibold uppercase tracking-wider text-[#8899aa]">{transfer ? 'Fund transfer No' : 'Voucher No'}</span>
      <span className="flex items-baseline gap-2">
        <span data-testid="next-voucher" className="font-mono text-[15px] font-bold text-[#f5a623]">{failed ? '—' : voucherNo || '…'}</span>
        <span className="text-[10px] text-[#5a6878]">{saved ? 'saved' : failed ? 'assigned when you save' : 'next number · confirmed on save'}</span>
      </span>
    </div>
  );
}

function Tile({ label, value, tone, note }: { label: string; value: string; tone?: 'bad'; note?: string }) {
  return (
    <div className="vc-panel px-4 py-3">
      <div className="text-[10px] font-semibold uppercase tracking-wider text-[#8899aa]">{label}</div>
      <div className={`mt-1 font-mono text-[20px] font-bold ${tone === 'bad' ? 'text-[#ff3d3d]' : 'text-[#e2e8f0]'}`}>{value}</div>
      {note && <div className={`mt-0.5 flex items-center gap-1 text-[10px] ${tone === 'bad' ? 'text-[#ff3d3d]' : 'text-[#5a6878]'}`}>{tone === 'bad' && <AlertTriangle size={10} />}{note}</div>}
    </div>
  );
}

export default function FinHoPettyCash() {
  const { resolvedTheme } = useTheme();
  const [entries, setEntries] = useState<Entry[]>([]);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [masterSites, setMasterSites] = useState<string[]>([]);
  const [canWrite, setCanWrite] = useState(false);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<'dashboard' | 'book' | 'allocations' | 'report'>('dashboard');
  const [categoryFilter, setCategoryFilter] = useState(ALL);
  const [siteFilter, setSiteFilter] = useState(ALL);
  const [colFilter, setColFilter] = useState<Record<ColKey, string[]>>(NO_COL_FILTER);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [bulkConfirm, setBulkConfirm] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [periodSel, setPeriodSel] = useState<Period>(ALL_TIME);
  const [groupBy, setGroupBy] = useState<'week' | 'month' | 'year'>('month');
  const [nextVoucher, setNextVoucher] = useState('');
  const transfers = useCashTransfers();
  const [form, setForm] = useState<FormState | null>(null);
  const [busy, setBusy] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Entry | null>(null);
  const [importMode, setImportMode] = useState(false);
  const [docs, setDocs] = useState<File[]>([]); // documents picked for a new entry; uploaded once it is saved
  const [touched, setTouched] = useState<string[]>([]); // fields the user has left; their errors show straight away
  const [submitted, setSubmitted] = useState(false); // after a Save attempt every error shows

  const load = useCallback(async () => {
    try {
      const [book, jobRes, siteRes] = await Promise.all([
        fetch('/api/fin/ho-petty-cash', { headers: { 'x-actor-email': getCurrentUserEmail() } }).then(r => r.json()),
        fetch('/api/fin/jobs').then(r => r.json()).catch(() => ({ success: false })),
        fetch('/api/fin/sites').then(r => r.json()).catch(() => ({ success: false })),
      ]);
      if (!book.success) throw new Error(book.error || 'Could not load the HO cash book');
      setEntries(book.data || []);
      setCanWrite(!!book.canWrite);
      setJobs(jobRes.success ? jobRes.data || [] : []);
      // Category and Site are Master Setup › Sites; entries store the link, the form picks by name.
      setMasterSites(siteRes.success ? (siteRes.data || []).filter((x: any) => x.status !== 'Inactive').map((x: any) => x.name as string).sort() : []);
      if (!siteRes.success) toast.error('Could not load Master Setup sites');
    } catch (e: any) {
      setEntries([]);
      toast.error(e.message || 'Could not load HO petty cash');
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const categories = useMemo(() => [...new Set(entries.map(e => e.category).filter(Boolean))].sort(), [entries]);
  const sites = useMemo(() => [...new Set(entries.map(e => e.site).filter(Boolean))].sort(), [entries]);
  const jobMaster = useMemo(() => new Map(jobs.map(j => [j.jobCode, { poNo: j.po?.poNo || '', details: j.description || '' }])), [jobs]);
  const poFor = (e: Entry) => (e.jobCode ? jobMaster.get(e.jobCode)?.poNo : '') || e.poNo || '';
  const byCatSite = useMemo(
    () => entries.filter(e => (categoryFilter === ALL || e.category === categoryFilter) && (siteFilter === ALL || e.site === siteFilter)),
    [entries, categoryFilter, siteFilter],
  );
  const range = useMemo(() => periodRange(periodSel), [periodSel]);
  const period = useMemo(() => byCatSite.filter(e => inRange(e.date, range)), [byCatSite, range]);
  const opening = useMemo(() => openingBefore(byCatSite, range, signed), [byCatSite, range]);
  const inTransit = transfers.transfers.filter(t => t.status === PENDING).reduce((n, t) => n + t.amount, 0);
  const received = period.reduce((t, e) => t + e.credit, 0);
  const paid = period.reduce((t, e) => t + e.debit, 0);
  const closing = Math.round((opening + received - paid) * 100) / 100;
  const receiptRows = period.filter(e => e.credit > 0).length;
  const paymentRows = period.filter(e => e.debit > 0).length;

  // The period's entries in the shape the analytics dashboard reads.
  const cashRows = useMemo<CashRow[]>(() => period.map(e => ({
    id: e.id, date: e.date, voucher: e.voucherNo, received: e.credit, spent: e.debit, balance: e.balance, book: '',
    head: e.accountType || '', mode: e.mode || '', description: e.description,
    meta: { category: e.category || 'HO', site: e.site || '', job: e.jobCode || '', po: poFor(e) },
  })), [period, jobMaster]);
  const breakdowns: Breakdown[] = [
    { title: 'Paid out by category', of: r => r.meta.category },
    { title: 'Paid out by site', of: r => r.meta.site || 'No site' },
    { title: 'Paid out by job code', of: r => r.meta.job || 'No job', sub: code => jobMaster.get(code)?.details || undefined, hint: 'Job Master' },
  ];

  const colValue = (e: Entry, k: ColKey) => {
    if (k === 'job') return e.jobCode || BLANK;
    if (k === 'po') return poFor(e) || BLANK;
    return (k === 'category' ? e.category : k === 'site' ? e.site : k === 'accountType' ? e.accountType : e.mode) || BLANK;
  };
  const colOptions = useMemo(
    () => Object.fromEntries((Object.keys(NO_COL_FILTER) as ColKey[]).map(k =>
      [k, [...new Set(period.map(e => colValue(e, k)))].sort((a, b) => (a === BLANK ? 1 : b === BLANK ? -1 : a.localeCompare(b)))])) as Record<ColKey, string[]>,
    [period, jobMaster],
  );
  const bookRows = useMemo(
    () => period.filter(e => (Object.keys(colFilter) as ColKey[]).every(k => !colFilter[k].length || colFilter[k].includes(colValue(e, k)))),
    [period, colFilter, jobMaster],
  );

  const tc = useTableControls(bookRows, e => `${e.voucherNo} ${e.description} ${e.category} ${e.site} ${e.accountType} ${e.mode} ${e.jobCode} ${poFor(e)} ${e.remarks}`, 25, NEWEST_FIRST);
  const selectable = canWrite ? tc.filtered.filter(e => !e.transferNo) : [];
  const chosen = entries.filter(e => selected.has(e.id));
  const allChosen = selectable.length > 0 && selectable.every(e => selected.has(e.id));
  const toggle = (id: number) => setSelected(prev => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const toggleAll = () => setSelected(allChosen ? new Set() : new Set(selectable.map(e => e.id)));
  const setCol = (k: ColKey) => (values: string[]) => setColFilter(f => ({ ...f, [k]: values }));
  const colFiltered = Object.values(colFilter).some(v => v.length > 0) || !!tc.search;
  const clearFilters = () => { setColFilter(NO_COL_FILTER); setCategoryFilter(ALL); setSiteFilter(ALL); setPeriodSel(ALL_TIME); tc.setSearch(''); tc.resetSort(); };
  const viewReceived = tc.filtered.reduce((t, e) => t + e.credit, 0);
  const viewPaid = tc.filtered.reduce((t, e) => t + e.debit, 0);
  const viewOpening = opening;
  const viewClosing = Math.round((viewOpening + viewReceived - viewPaid) * 100) / 100;
  // Field rules run on every change; a field's message shows once it was left or Save was pressed.
  const errors: FieldErrors<HoField> = useMemo(() => (form ? validateHoForm(form) : {}), [form]);
  const showErr = (f: HoField) => ((submitted || touched.includes(f)) ? errors[f] : undefined);
  const touch = (f: string) => setTouched(t => (t.includes(f) ? t : [...t, f]));
  const resetValidation = () => { setTouched([]); setSubmitted(false); };

  // The voucher number a new entry will get, shown while the form is open; the save confirms it.
  // A new SITE FUND payment to a site with its own cash book is sent there as an allocation (the server decides; this is the hint).
  const siteFundTo = form && !form.id && form.type === DEBIT && form.accountType.trim().toUpperCase() === 'SITE FUND' && form.site
    ? transfers.books.find(b => [b.hoSite, b.siteName, b.siteCode].some(v => v && v.toLowerCase() === form.site.toLowerCase())) : undefined;
  // ... and then gets a fund transfer number (FT/...), not an HPC voucher.
  const newEntryKey = form && !form.id ? `${form.date}|${siteFundTo ? 'FT' : 'HPC'}` : '';
  useEffect(() => {
    setNextVoucher('');
    if (!newEntryKey) return;
    const [date, series] = newEntryKey.split('|');
    let live = true;
    const url = series === 'FT' ? `/api/fin/cash-transfers?nextVoucher=${encodeURIComponent(date)}` : `/api/fin/ho-petty-cash?nextVoucher=${encodeURIComponent(date)}`;
    fetch(url, { headers: { 'x-actor-email': getCurrentUserEmail() } }).then(r => r.json())
      .then(j => { if (live) setNextVoucher(j.voucherNo || 'unavailable'); })
      .catch(() => { if (live) setNextVoucher('unavailable'); });
    return () => { live = false; };
  }, [newEntryKey]);

  const openCreate = () => { setDocs([]); resetValidation(); setForm(blankForm()); };
  const openEdit = (e: Entry) => { setDocs([]); resetValidation(); setForm({
    id: e.id, voucherNo: e.voucherNo, date: day(e.date), type: e.type, category: e.category, site: e.site, accountType: e.accountType,
    mode: e.mode, description: e.description, amount: String(e.amount), jobCode: e.jobCode || '',
    referenceNo: poFor(e), remarks: e.remarks || '',
  }); };

  const save = async () => {
    if (!form) return;
    setSubmitted(true);
    const bad = firstInvalid(errors, HO_FIELD_ORDER);
    if (bad) {
      toast.error('Check the highlighted fields');
      document.querySelector<HTMLElement>(`[data-field="${bad}"]`)?.focus();
      return;
    }
    setBusy(true);
    try {
      const body = { ...form, amount: Number(form.amount) };
      const res = await api(form.id ? 'PUT' : 'POST', body);
      if (res.transfer) {
        // SITE FUND to a site with its own cash book became an allocation to that site.
        const t = res.transfer;
        toast.success(`${inr(t.amount)} sent to ${t.siteCode} Site Petty Cash as ${t.transferNo}. Both books are updated when ${t.siteCode} accepts — see Fund Allocations.`, { duration: 8000 });
        if (docs.length) toast.error('Documents were not attached: attach them to the HO entry once the site accepts');
        setForm(null);
        setDocs([]);
        await Promise.all([load(), transfers.reload()]);
        return;
      }
      const entryId: number | undefined = form.id ?? res.data?.id;
      const failed = !form.id && docs.length && entryId ? await uploadCashAttachments(entryId, docs) : 0;
      toast.success(form.id ? 'Entry updated' : `Entry ${res.data?.voucherNo} saved`);
      if (failed) toast.error(`${failed} document${failed === 1 ? '' : 's'} could not be attached — add them from Edit`);
      setForm(null);
      setDocs([]);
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

  const removeSelected = async () => {
    const ids = chosen.map(e => e.id);
    if (!ids.length) return;
    setBulkBusy(true);
    try {
      const res = await api('DELETE', undefined, `?ids=${ids.join(',')}`);
      toast.success(`Deleted ${res.deleted ?? ids.length} entr${(res.deleted ?? ids.length) === 1 ? 'y' : 'ies'}`);
      if (res.locked) toast.error(`${res.locked} entr${res.locked === 1 ? 'y was' : 'ies were'} posted by a fund transfer and kept`);
      setSelected(new Set());
      setBulkConfirm(false);
      await load();
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBulkBusy(false);
    }
  };

  const exportExcel = async () => {
    const rowsToExport = tc.filtered;
    if (!rowsToExport.length) { toast.error('Nothing to export for this selection'); return; }
    try {
      const filename = `ho-petty-cash-${categoryFilter === ALL ? 'all' : categoryFilter.replace(/\s+/g, '-').toLowerCase()}-${periodSlug(periodSel)}.xlsx`;
      await generateHoExcelFile(
        rowsToExport.map(e => ({
          date: day(e.date), voucherNo: e.voucherNo, category: e.category, site: e.site,
          jobCode: e.jobCode, referenceNo: poFor(e), accountType: e.accountType,
          mode: e.mode, description: e.description, debit: e.debit, credit: e.credit, balance: e.balance, remarks: e.remarks,
        })),
        filename,
      );
      toast.success('Export downloaded');
    } catch (e: any) {
      toast.error(e.message || 'Export failed');
    }
  };

  if (loading) return <div className="flex h-64 items-center justify-center"><Loader2 className="animate-spin text-[#f5a623]" size={24} /></div>;

  const openingRow = (
    <tr className="bg-[#0f1318]/50"><td colSpan={canWrite ? 12 : 11} className="px-3 py-2 font-semibold text-[#8899aa]">Opening balance</td><td className={`px-3 py-2 text-right font-mono ${opening < 0 ? 'text-[#ff3d3d]' : 'text-[#e2e8f0]'}`}>{inr(opening)}</td><td colSpan={2} /></tr>
  );
  const sel = 'bg-[#0f1318] border border-[#252e3a] rounded-lg px-2.5 py-1.5 text-[11px] text-[#e2e8f0] focus:border-[#f5a623] focus:outline-none';
  const inp = 'vc-input text-[12px] w-full';
  const lbl = 'block text-[10px] font-semibold text-[#8899aa] uppercase mb-1';
  const th = 'text-left py-2 px-3 text-[#5a6878] font-semibold uppercase tracking-wider text-[9px] whitespace-nowrap';
  const periodName = periodLabel(periodSel);
  const scopeName = [categoryFilter === ALL ? 'All categories' : categoryFilter, siteFilter === ALL ? 'all sites' : siteFilter].join(' · ');
  const reportRows: ReportRow[] = period.filter(e => e.debit > 0).map(e => ({
    id: e.id, date: e.date, voucherNo: e.voucherNo, head: e.accountType, amount: e.debit,
    job: e.jobCode, po: poFor(e), place: [e.category, e.site].filter(Boolean).join(' / '), description: e.description,
  }));
  // The opening balance row sits where the period starts: top when oldest first, bottom when newest first.
  const dateSorted = tc.sort.key === 'date';
  const openingAtTop = !!range.start && dateSorted && tc.sort.dir === 'asc' && tc.page === 1;
  const openingAtBottom = !!range.start && dateSorted && tc.sort.dir === 'desc' && tc.page === tc.totalPages;
  const accountTypeOptions = withValue(HO_ACCOUNT_TYPES, form?.accountType || '');
  const siteOptions = withValue(masterSites, form?.site || '');
  const categoryOptions = withValue(masterSites, form?.category || '');
  const modeOptions = withValue(HO_MODES, form?.mode || 'CASH');
  const formJob = form?.jobCode ? jobMaster.get(form.jobCode) : undefined;

  return (
    <div className="space-y-4 p-6">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#f5a623]/10"><Building size={18} className="text-[#f5a623]" /></div>
        <div>
          <h2 className="text-[16px] font-bold text-[#e2e8f0]">HO Petty Cash</h2>
          <p className="text-[11px] text-[#5a6878]">Petty Cash › HO Petty Cash</p>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <select value={categoryFilter} onChange={e => setCategoryFilter(e.target.value)} className={sel} aria-label="Category">
            <option value={ALL}>All categories</option>
            {categories.map(c => <option key={c} value={c}>{c}</option>)}
          </select>
          <select value={siteFilter} onChange={e => setSiteFilter(e.target.value)} className={sel} aria-label="Site">
            <option value={ALL}>All sites</option>
            {sites.map(s => <option key={s} value={s}>{s}</option>)}
          </select>
          <PeriodControl value={periodSel} onChange={setPeriodSel} className={sel} />
          <div className="flex rounded-lg border border-[#252e3a] p-0.5">
            {([['dashboard', 'Dashboard', LayoutDashboard], ['book', 'Cash Book', BookOpen], ['allocations', 'Fund Allocations', Send], ['report', 'Report', BarChart3]] as const).map(([key, label, Icon]) => (
              <button key={key} onClick={() => setTab(key)} className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] ${tab === key ? 'bg-[#f5a623]/15 text-[#f5a623]' : 'text-[#8899aa] hover:text-[#e2e8f0]'}`}><Icon size={12} />{label}</button>
            ))}
          </div>
          {canWrite
            ? <button onClick={openCreate} className="vc-btn-primary flex items-center gap-1.5"><Plus size={13} /> New Entry</button>
            : <span className="vc-badge flex items-center gap-1 bg-[#252e3a] text-[#8899aa]" title="You have read-only access to HO petty cash"><Eye size={11} /> Read only</span>}
          {canWrite && <button onClick={() => setImportMode(true)} className="vc-btn-ghost flex items-center gap-1.5" title="Import from Excel"><Upload size={13} /> Import</button>}
          <button onClick={exportExcel} className="vc-btn-ghost flex items-center gap-1.5"><Download size={13} /> Export</button>
        </div>
      </div>

      {tab === 'book' && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Tile label={`Opening balance · ${periodName}`} value={inr(opening)} tone={opening < 0 ? 'bad' : undefined} note={range.start ? 'Cash in hand at period start' : 'Start of the cash book'} />
          <Tile label="Received" value={inr(received)} note={`${receiptRows} receipt${receiptRows === 1 ? '' : 's'}`} />
          <Tile label="Paid out" value={inr(paid)} note={`${paymentRows} payment${paymentRows === 1 ? '' : 's'}`} />
          <Tile label="Closing balance" value={inr(closing)} tone={closing < 0 ? 'bad' : undefined} note={closing < 0 ? 'Overspent — more paid out than received' : inTransit > 0 ? `Cash in hand · ${inr(inTransit)} allocated to sites, in transit` : 'Cash in hand'} />
        </div>
      )}

      {tab === 'allocations' && (
        <HoFundAllocations transfers={transfers.transfers} books={transfers.books} canAllocate={transfers.canAllocate} range={range} periodName={periodName} reload={transfers.reload} />
      )}

      {tab === 'report' && (
        <PettyCashReport rows={reportRows} title="HO Petty Cash — expenses by head" scope={scopeName} periodName={periodName} placeLabel="Category / Site"
          fileBase={`ho-petty-cash-report-${periodSlug(periodSel)}`} />
      )}

      {tab === 'dashboard' && (entries.length === 0 ? (
        <div className="vc-panel flex min-h-[260px] flex-col items-center justify-center gap-2 text-[12px] text-[#5a6878]">
          <Wallet size={22} className="text-[#5a6878]" />
          {canWrite ? <>No HO petty cash entries yet. Use <span className="text-[#f5a623]">New Entry</span> or <span className="text-[#f5a623]">Import</span> to bring in the workbook.</> : 'No HO petty cash entries yet.'}
        </div>
      ) : (
        <PettyCashAnalytics
          rows={cashRows} opening={opening} groupBy={groupBy} onGroupBy={setGroupBy} periodName={periodName}
          scopeName={scopeName}
          spentLabel="Paid out" headLabel="Account type" breakdowns={breakdowns} dark={resolvedTheme !== 'light'}
          subset={categoryFilter === ALL && siteFilter === ALL ? undefined : [categoryFilter === ALL ? '' : `category ${categoryFilter}`, siteFilter === ALL ? '' : `site ${siteFilter}`].filter(Boolean).join(', ')}
        />
      ))}

      {tab === 'book' && (
        <div className="vc-panel">
          <div className="vc-panel-header">
            <BookOpen size={15} className="text-[#f5a623]" />
            <span className="text-[12px] font-semibold text-[#e2e8f0]">Cash Book · {periodName}</span>
            <span className="vc-badge ml-auto bg-[#252e3a] text-[#8899aa]">{tc.total}</span>
            <div className="ml-2"><SearchInput value={tc.search} onChange={tc.setSearch} placeholder="Search voucher, description, job, PO..." /></div>
            {canWrite && chosen.length > 0 && (
              <button onClick={() => setBulkConfirm(true)} className="vc-btn-danger ml-2 flex items-center gap-1.5"><Trash2 size={13} /> Delete selected ({chosen.length})</button>
            )}
            {colFiltered && <button onClick={clearFilters} className="vc-btn-ghost ml-2 text-[11px]">Clear filters</button>}
          </div>
          <div className="overflow-x-auto"><div className="max-h-[560px] overflow-y-auto">
            <table className="w-full min-w-max text-[11px]">
              <thead className="sticky top-0 z-10"><tr className="bg-[#0f1318]">
                {canWrite && <th className={`${th} w-8`}><input type="checkbox" aria-label="Select all entries" checked={allChosen} ref={el => { if (el) el.indeterminate = chosen.length > 0 && !allChosen; }} onChange={toggleAll} disabled={!selectable.length} /></th>}
                <SortableTh label="Date" sortKey="date" accessor={e => e.date} sort={tc.sort} toggleSort={tc.toggleSort} />
                <SortableTh label="Voucher" sortKey="voucher" accessor={e => e.voucherNo} sort={tc.sort} toggleSort={tc.toggleSort} />
                <ColumnMenuTh<Entry> label="Category" sortKey="category" accessor={e => e.category} sort={tc.sort} setSortTo={tc.setSortTo} options={colOptions.category} selected={colFilter.category} onFilter={setCol('category')} />
                <ColumnMenuTh<Entry> label="Site" sortKey="site" accessor={e => e.site} sort={tc.sort} setSortTo={tc.setSortTo} options={colOptions.site} selected={colFilter.site} onFilter={setCol('site')} />
                <ColumnMenuTh<Entry> label="Job Code" sortKey="job" accessor={e => e.jobCode || ''} sort={tc.sort} setSortTo={tc.setSortTo} options={colOptions.job} selected={colFilter.job} onFilter={setCol('job')} />
                <ColumnMenuTh<Entry> label="PO No" sortKey="po" accessor={e => poFor(e)} sort={tc.sort} setSortTo={tc.setSortTo} options={colOptions.po} selected={colFilter.po} onFilter={setCol('po')} />
                <ColumnMenuTh<Entry> label="Account Type" sortKey="accountType" accessor={e => e.accountType} sort={tc.sort} setSortTo={tc.setSortTo} options={colOptions.accountType} selected={colFilter.accountType} onFilter={setCol('accountType')} />
                <ColumnMenuTh<Entry> label="Mode" sortKey="mode" accessor={e => e.mode} sort={tc.sort} setSortTo={tc.setSortTo} options={colOptions.mode} selected={colFilter.mode} onFilter={setCol('mode')} />
                <SortableTh label="Description" sortKey="description" accessor={e => e.description} sort={tc.sort} toggleSort={tc.toggleSort} />
                <SortableTh label="Debit" sortKey="debit" accessor={e => e.debit} sort={tc.sort} toggleSort={tc.toggleSort} align="right" />
                <SortableTh label="Credit" sortKey="credit" accessor={e => e.credit} sort={tc.sort} toggleSort={tc.toggleSort} align="right" />
                <SortableTh label="Balance" sortKey="balance" accessor={e => e.balance} sort={tc.sort} toggleSort={tc.toggleSort} align="right" />
                <SortableTh label="Remarks" sortKey="remarks" accessor={e => e.remarks} sort={tc.sort} toggleSort={tc.toggleSort} />
                <th className={th}></th>
              </tr></thead>
              <tbody className="divide-y divide-[#1a2028]">
                {openingAtTop && openingRow}
                {tc.pageItems.map(e => (
                  <tr key={e.id} className={`hover:bg-[#141920] ${selected.has(e.id) ? 'bg-[#f5a623]/5' : ''}`}>
                    {canWrite && <td className="px-3 py-2">{!e.transferNo && <input type="checkbox" aria-label={`Select ${e.voucherNo}`} checked={selected.has(e.id)} onChange={() => toggle(e.id)} />}</td>}
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-[#8899aa]">{day(e.date)}</td>
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-[#f5a623]">{e.voucherNo}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-[#e2e8f0]">{e.category}</td>
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-[#8899aa]">{e.site}</td>
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-[#8899aa]" title={e.jobCode ? jobMaster.get(e.jobCode)?.details : ''}>{e.jobCode || '—'}</td>
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-[#8899aa]">{poFor(e) || '—'}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-[#e2e8f0]">{e.accountType}</td>
                    <td className="px-3 py-2 text-[#8899aa]">{e.mode}</td>
                    <td className="max-w-[320px] truncate px-3 py-2 text-[#e2e8f0]" title={e.description}>{e.description}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-right font-mono text-[#ff8a65]">{e.debit ? inr(e.debit) : ''}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-right font-mono text-[#4ade80]">{e.credit ? inr(e.credit) : ''}</td>
                    <td className={`whitespace-nowrap px-3 py-2 text-right font-mono ${e.balance < 0 ? 'text-[#ff3d3d]' : 'text-[#8899aa]'}`}>{inr(e.balance)}</td>
                    <td className="max-w-[220px] truncate px-3 py-2 text-[#5a6878]" title={e.remarks || ''}>{e.remarks || ''}</td>
                    <td className="px-3 py-2">{canWrite && e.transferNo ? (
                      <span title={`Posted by fund transfer ${e.transferNo} — cancel or reverse the transfer instead`} className="flex items-center gap-1 text-[10px] text-[#5a6878]"><Lock size={11} />{e.transferNo}</span>
                    ) : canWrite && <div className="flex gap-1">
                      <button title="Edit" onClick={() => openEdit(e)} className="rounded p-1 text-[#5a6878] hover:bg-[#00d4ff]/10 hover:text-[#00d4ff]"><Pencil size={13} /></button>
                      <button title="Delete" onClick={() => setDeleteTarget(e)} className="rounded p-1 text-[#5a6878] hover:bg-[#ff3d3d]/10 hover:text-[#ff3d3d]"><Trash2 size={13} /></button>
                    </div>}</td>
                  </tr>
                ))}
                {openingAtBottom && openingRow}
                {tc.pageItems.length === 0 && <tr><td colSpan={canWrite ? 15 : 14} className="py-8 text-center text-[#5a6878]">{entries.length ? 'No entries match this selection' : 'No HO petty cash entries yet'}</td></tr>}
              </tbody>
              {tc.filtered.length > 0 && (
                <tfoot><tr className="border-t border-[#252e3a] bg-[#0f1318] font-semibold">
                  <td colSpan={canWrite ? 10 : 9} className="px-3 py-2 text-[#8899aa]">Total · {periodName}</td>
                  <td className="px-3 py-2 text-right font-mono text-[#e2e8f0]">{inr(viewPaid)}</td>
                  <td className="px-3 py-2 text-right font-mono text-[#e2e8f0]">{inr(viewReceived)}</td>
                  <td className={`px-3 py-2 text-right font-mono ${viewClosing < 0 ? 'text-[#ff3d3d]' : 'text-[#e2e8f0]'}`}>{inr(viewClosing)}</td>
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
          <DialogHeader><DialogTitle>{form?.id ? 'Edit entry' : 'New HO petty cash entry'}</DialogTitle></DialogHeader>
          {form && (
            <div className="grid grid-cols-2 gap-3">
              <VoucherBanner voucherNo={form.id ? form.voucherNo || '' : nextVoucher} saved={!!form.id} transfer={!!siteFundTo} />
              <div className="col-span-2 flex rounded-lg border border-[#252e3a] p-0.5">
                {[[DEBIT, 'Paid out (Debit)', ArrowUpRight], [CREDIT, 'Received (Credit)', ArrowDownLeft]].map(([v, label, Icon]: any) => (
                  <button key={v} type="button" onClick={() => setForm({ ...form, type: v })} className={`flex flex-1 items-center justify-center gap-1.5 rounded-md py-1.5 text-[12px] ${form.type === v ? 'bg-[#f5a623]/15 text-[#f5a623]' : 'text-[#8899aa]'}`}><Icon size={12} />{label}</button>
                ))}
              </div>
              <div><label className={lbl}>Date *</label><input data-field="date" type="date" max={todayStr()} value={form.date} onChange={e => setForm({ ...form, date: e.target.value })} onBlur={() => touch('date')} className={`${inp} ${fieldBorderError(showErr('date'))}`} /><FieldError message={showErr('date')} /></div>
              <div><label className={lbl}>Amount (₹) *</label><input data-field="amount" type="number" min="0" step="0.01" inputMode="decimal" value={form.amount} onChange={e => setForm({ ...form, amount: e.target.value })} onBlur={() => touch('amount')} className={`${inp} ${fieldBorderError(showErr('amount'))}`} /><FieldError message={showErr('amount')} /></div>
              <div><label className={lbl}>Category <span className="normal-case text-[#5a6878]">· Master Setup › Sites</span></label>
                <select value={form.category} onChange={e => setForm({ ...form, category: e.target.value })} className={inp}>
                  <option value="">—</option>
                  {categoryOptions.map(c => <option key={c} value={c}>{c}</option>)}
                </select></div>
              <div><label className={lbl}>Site <span className="normal-case text-[#5a6878]">· Master Setup › Sites</span></label>
                <select value={form.site} onChange={e => setForm({ ...form, site: e.target.value })} className={inp}>
                  <option value="">—</option>
                  {siteOptions.map(s => <option key={s} value={s}>{s}</option>)}
                </select></div>
              {siteFundTo && (
                <div className="col-span-2 rounded-lg border border-[#00d4ff]/40 bg-[#00d4ff]/5 px-3 py-2 text-[11px] text-[#8899aa]">
                  SITE FUND to <span className="font-semibold text-[#e2e8f0]">{siteFundTo.name}</span> goes to its Site Petty Cash as a fund allocation (FT number on save).
                  {siteFundTo.managers.length
                    ? ' It shows there at once as pending; HO and site balances change when the site accepts.'
                    : <span className="text-[#ff8a65]"> This site has no Site Manager to accept it yet, so it cannot be saved — assign one in Finance Access Control.</span>}
                </div>
              )}
              <div><label className={lbl}>Job Code <span className="normal-case text-[#5a6878]">· Job Master</span></label>
                <select value={form.jobCode} onChange={e => {
                  const code = e.target.value;
                  const po = code ? jobMaster.get(code)?.poNo || '' : '';
                  setForm({ ...form, jobCode: code, referenceNo: po || (code ? '' : form.referenceNo) });
                }} className={inp}>
                  <option value="">No job</option>
                  {jobs.map(j => <option key={j.id} value={j.jobCode}>{j.jobCode}{j.description ? ` - ${j.description}` : ''}{j.po?.poNo ? ` · PO ${j.po.poNo}` : ''}</option>)}
                </select></div>
              <div><label className={lbl}>PO Number {formJob?.poNo && <span className="normal-case text-[#5a6878]">· from Job Master</span>}</label>
                <input data-field="referenceNo" value={formJob?.poNo || form.referenceNo} readOnly={!!formJob?.poNo} onChange={e => setForm({ ...form, referenceNo: e.target.value })} onBlur={() => touch('referenceNo')} placeholder={form.jobCode ? 'NA — this job has no PO' : 'Optional'} className={`${inp} ${formJob?.poNo ? 'opacity-70' : ''} ${fieldBorderError(showErr('referenceNo'))}`} /><FieldError message={showErr('referenceNo')} /></div>
              <div><label className={lbl}>Account type *</label>
                <select data-field="accountType" value={form.accountType} onChange={e => setForm({ ...form, accountType: e.target.value })} onBlur={() => touch('accountType')} className={`${inp} ${fieldBorderError(showErr('accountType'))}`}>
                  <option value="">Select account type</option>
                  {accountTypeOptions.map(a => <option key={a} value={a}>{a}</option>)}
                </select><FieldError message={showErr('accountType')} /></div>
              <div><label className={lbl}>Mode *</label>
                <select data-field="mode" value={form.mode} onChange={e => setForm({ ...form, mode: e.target.value })} onBlur={() => touch('mode')} className={`${inp} ${fieldBorderError(showErr('mode'))}`}>
                  {modeOptions.map(m => <option key={m} value={m}>{m}</option>)}
                </select><FieldError message={showErr('mode')} /></div>
              <div className="col-span-2"><label className={lbl}>{form.type === CREDIT ? 'Received from *' : 'Paid to / purpose *'}</label>
                <input data-field="description" value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} onBlur={() => touch('description')} placeholder={form.type === CREDIT ? 'e.g. From Sudhir Sir' : 'e.g. Diesel for Innova'} className={`${inp} ${fieldBorderError(showErr('description'))}`} /><FieldError message={showErr('description')} /></div>
              <div className="col-span-2"><label className={lbl}>Remarks</label><input data-field="remarks" value={form.remarks} onChange={e => setForm({ ...form, remarks: e.target.value })} onBlur={() => touch('remarks')} className={`${inp} ${fieldBorderError(showErr('remarks'))}`} /><FieldError message={showErr('remarks')} /></div>
              <div className="col-span-2"><CashAttachmentsField entryId={form.id} pending={docs} onPendingChange={setDocs} /></div>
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
            <AlertDialogDescription className="text-[#8899aa]">{deleteTarget?.description} — {deleteTarget ? inr(deleteTarget.amount) : ''}. The HO balance is recalculated without it.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="vc-btn-ghost">Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={remove} className="vc-btn-danger">Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={bulkConfirm} onOpenChange={o => { if (!o && !bulkBusy) setBulkConfirm(false); }}>
        <AlertDialogContent className="border-[#252e3a] bg-[#161c24] text-[#e2e8f0]">
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {chosen.length} selected entr{chosen.length === 1 ? 'y' : 'ies'}?</AlertDialogTitle>
            <AlertDialogDescription className="text-[#8899aa]">
              {inr(chosen.reduce((t, e) => t + e.credit, 0))} received and {inr(chosen.reduce((t, e) => t + e.debit, 0))} paid out.
              The HO balance is recalculated without them. This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="vc-btn-ghost" disabled={bulkBusy}>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={e => { e.preventDefault(); removeSelected(); }} disabled={bulkBusy} className="vc-btn-danger flex items-center gap-1.5">{bulkBusy && <Loader2 size={13} className="animate-spin" />}Delete {chosen.length}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <HoPettyCashImport open={importMode} onClose={() => setImportMode(false)} onImported={load} jobs={jobs} />
    </div>
  );
}
