'use client';
import { useState, useMemo, useEffect, useCallback } from 'react';
import { MapPin, Plus, Pencil, Trash2, Loader2, Download, Upload, AlertTriangle, LayoutDashboard, BookOpen, Wallet, Eye, BarChart3, Lock } from 'lucide-react';
import { toast } from 'sonner';
import { useTheme } from 'next-themes';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter, AlertDialogAction, AlertDialogCancel } from '@/components/ui/alert-dialog';
import { useTableControls, SearchInput, PaginationBar, ColumnMenuTh } from './_table-controls';
import { getCurrentUserEmail } from '@/lib/current-user';
import { EXPENSE_HEADS, PAYMENT_MODES, RECEIVED, SPENT, RECEIPT_HEAD, validateSiteForm, type SiteField } from '@/lib/site-petty-cash';
import { firstInvalid, type FieldErrors } from '@/lib/field-rules';
import { FieldError, fieldBorderError } from '@/components/ui/field-error';
import { generateExcelFile } from '@/lib/site-petty-cash-excel';
import SitePettyCashImport from './fin-site-petty-cash-import';
import PettyCashAnalytics, { type CashRow, type Breakdown } from './petty-cash-analytics';
import { CashAttachmentsField, uploadCashAttachments } from './cash-attachments-field';
import { ALL_TIME, PeriodControl, inRange, openingBefore, periodLabel, periodRange, periodSlug, type Period } from './petty-cash-period';
import { PENDING, SitePendingAllocations, useCashTransfers } from './petty-cash-transfers';
import PettyCashReport, { type ReportRow } from './petty-cash-report';

/**
 * Site Petty Cash — each site's cash book: money received at the site and
 * money spent there against its jobs, with a running cash-in-hand balance,
 * and a dashboard of where the cash went (by month, head, job, mode, person).
 * The Site Manager has full access for their site(s); Finance and others who
 * may view petty cash see it read-only (the API enforces the same rule).
 */

interface Site { id: number; siteCode: string; name: string }
interface Job { id: number; jobCode: string; siteId: number; description?: string | null; site?: { siteCode: string; name: string } | null; po?: { poNo: string } | null; parent?: { jobCode: string } | null }
interface Entry {
  id: number; voucherNo: string; date: string; type: string; category: string | null; amount: number; paymentMode: string | null;
  description: string; siteId: number | null; jobCode: string | null; referenceNo: string | null; remarks: string | null;
  balance: number; site: Site | null; transferNo: string | null;
}
interface FormState { id?: number; voucherNo?: string; siteId: string; date: string; type: string; category: string; jobCode: string; referenceNo: string; paymentMode: string; amount: string; description: string; remarks: string }

const ALL = 'all';
type ColKey = 'type' | 'head' | 'job' | 'po' | 'site' | 'details' | 'mode';
const NO_COL_FILTER: Record<ColKey, string[]> = { type: [], head: [], job: [], po: [], site: [], details: [], mode: [] };
const BLANK = '(Blank)';
/** Order the fields appear in the entry form: a failed save focuses the first of these that is wrong. */
const SITE_FIELD_ORDER: SiteField[] = ['siteId', 'date', 'category', 'jobCode', 'referenceNo', 'paymentMode', 'amount', 'description', 'remarks'];

const inr = (n: number) => '₹' + (n ?? 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const day = (v: string) => String(v).slice(0, 10);
const todayStr = () => new Date().toLocaleDateString('en-CA');
const signed = (e: Entry) => (e.type === RECEIVED ? e.amount : -e.amount);
const blankForm = (siteId: string): FormState => ({ siteId, date: todayStr(), type: SPENT, category: '', jobCode: '', referenceNo: '', paymentMode: 'Cash', amount: '', description: '', remarks: '' });

/** Newest first by default; ties by entry order, so the running balance reads bottom-up. */
const NEWEST_FIRST = { key: 'date', dir: 'desc' as const, accessor: (e: Entry) => `${day(e.date)}|${String(e.id).padStart(10, '0')}` };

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

export default function FinSitePettyCash() {
  const { resolvedTheme } = useTheme();
  const [entries, setEntries] = useState<Entry[]>([]);
  const [sites, setSites] = useState<Site[]>([]);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<'dashboard' | 'book' | 'report'>('dashboard');
  const [siteFilter, setSiteFilter] = useState(ALL);
  const [periodSel, setPeriodSel] = useState<Period>(ALL_TIME);
  const [groupBy, setGroupBy] = useState<'week' | 'month' | 'year'>('month');
  const [nextVoucher, setNextVoucher] = useState('');
  const transfers = useCashTransfers();
  const [form, setForm] = useState<FormState | null>(null);
  const [busy, setBusy] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Entry | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [bulkConfirm, setBulkConfirm] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [colFilter, setColFilter] = useState<Record<ColKey, string[]>>(NO_COL_FILTER);
  const [entrySites, setEntrySites] = useState<'all' | string[]>([]);
  const [openings, setOpenings] = useState<{ siteId: number; amount: number; date: string | null }[]>([]); // book opening balances (go-live)
  const [importMode, setImportMode] = useState(false);
  const [docs, setDocs] = useState<File[]>([]); // documents picked for a new entry; uploaded once it is saved
  const [touched, setTouched] = useState<string[]>([]); // fields the user has left; their errors show straight away
  const [submitted, setSubmitted] = useState(false); // after a Save attempt every error shows

  const load = useCallback(async () => {
    try {
      const [book, siteRes, jobRes] = await Promise.all([
        fetch('/api/fin/site-petty-cash', { headers: { 'x-actor-email': getCurrentUserEmail() } }).then(r => r.json()),
        fetch('/api/fin/sites').then(r => r.json()),
        fetch('/api/fin/jobs').then(r => r.json()),
      ]);
      if (!book.success) throw new Error(book.error || 'Could not load the cash book');
      setEntries(book.data || []);
      setOpenings(Array.isArray(book.openings) ? book.openings : []);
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
  // Job Code → PO No. and Job Details as kept in Master Setup › Jobs (PO-wise).
  const jobMaster = useMemo(() => new Map(jobs.map(j => [j.jobCode, { poNo: j.po?.poNo || '', details: j.description || '', siteCode: j.site?.siteCode || '' }])), [jobs]);
  /** A sub-job with no PO of its own runs under the PO of the nearest parent job that has one. */
  const parentPo = useMemo(() => {
    const byCode = new Map(jobs.map(j => [j.jobCode, j]));
    return (code: string) => {
      const seen = new Set<string>();
      let job = byCode.get(code);
      while (job && !job.po?.poNo && !seen.has(job.jobCode)) { seen.add(job.jobCode); job = job.parent ? byCode.get(job.parent.jobCode) : undefined; }
      return job?.po?.poNo || '';
    };
  }, [jobs]);
  /** PO No. for an entry: the job's linked PO in Job Master, else the PO typed or imported on the entry, else the parent job's PO, else NA. */
  const poFor = (e: { jobCode: string | null; referenceNo: string | null }) => (e.jobCode && jobMaster.get(e.jobCode)?.poNo) || e.referenceNo || (e.jobCode && parentPo(e.jobCode)) || 'NA';
  const siteRows = useMemo(() => (siteFilter === ALL ? entries : entries.filter(e => String(e.siteId) === siteFilter)), [entries, siteFilter]);

  const range = useMemo(() => periodRange(periodSel), [periodSel]);
  const period = useMemo(() => siteRows.filter(e => inRange(e.date, range)), [siteRows, range]);
  // Cash in hand when the book started (go-live), plus everything dated before the period.
  const bookOpening = useMemo(
    () => openings.filter(o => siteFilter === ALL || String(o.siteId) === siteFilter).reduce((n, o) => n + o.amount, 0),
    [openings, siteFilter],
  );
  const opening = useMemo(() => Math.round((bookOpening + openingBefore(siteRows, range, signed)) * 100) / 100, [bookOpening, siteRows, range]);
  // HO allocations waiting for this site's answer: shown as in transit, not yet in the balance.
  const pending = useMemo(
    () => transfers.transfers.filter(t => t.status === PENDING && (siteFilter === ALL || String(t.siteId) === siteFilter)),
    [transfers.transfers, siteFilter],
  );
  const inTransit = pending.reduce((n, t) => n + t.amount, 0);
  const received = period.filter(e => e.type === RECEIVED).reduce((t, e) => t + e.amount, 0);
  const spentRows = period.filter(e => e.type === SPENT);
  const spent = spentRows.reduce((t, e) => t + e.amount, 0);
  const closing = Math.round((opening + received - spent) * 100) / 100;

  // The period's entries in the shape the analytics dashboard reads.
  const multiSiteRows = new Set(period.map(e => e.siteId)).size > 1;
  const cashRows = useMemo<CashRow[]>(() => period.map(e => ({
    id: e.id, date: e.date, voucher: e.voucherNo,
    received: e.type === RECEIVED ? e.amount : 0, spent: e.type === SPENT ? e.amount : 0, balance: e.balance,
    book: multiSiteRows ? e.site?.siteCode || '' : '', head: e.category || '', mode: e.paymentMode || '', description: e.description,
    meta: { job: e.jobCode || '', po: e.jobCode || e.referenceNo ? poFor(e) : '', site: e.site?.siteCode || '' },
  })), [period, multiSiteRows, jobMaster]);
  const breakdowns: Breakdown[] = [
    { title: 'Spend by job code', of: r => r.meta.job || 'No job', sub: code => jobDesc.get(code) || undefined, hint: 'Job Master' },
    { title: 'Spend by PO / WO', of: r => r.meta.po || 'No PO', empty: 'No PO-tagged spending' },
    ...(multiSiteRows ? [{ title: 'Spend by site', of: (r: CashRow) => r.meta.site || 'No site', sub: (code: string) => sites.find(s => s.siteCode === code)?.name }] : []),
    { title: 'Advances by person', of: r => (r.head === 'Advance' ? r.description.trim().toUpperCase() : ''), limit: 10, empty: 'No advances in this period' },
  ];

  // Cash-book column filters (on top of the site / period filters and the search box).
  const colValue = (e: Entry, k: ColKey) => (k === 'type' ? (e.type === RECEIVED ? 'Received' : 'Spent') : k === 'head' ? e.category || '' : k === 'job' ? e.jobCode || '' : k === 'po' ? (e.jobCode || e.referenceNo ? poFor(e) : '') : k === 'site' ? e.site?.siteCode || '' : k === 'details' ? (e.jobCode && jobDesc.get(e.jobCode)) || '' : e.paymentMode || '') || BLANK;
  const colOptions = useMemo(() => Object.fromEntries((Object.keys(NO_COL_FILTER) as ColKey[]).map(k => [k, [...new Set(period.map(e => colValue(e, k)))].sort((a, b) => (a === BLANK ? 1 : b === BLANK ? -1 : a.localeCompare(b)))])) as Record<ColKey, string[]>, [period, jobMaster, jobDesc]);
  const bookRows = useMemo(() => period.filter(e => (Object.keys(colFilter) as ColKey[]).every(k => !colFilter[k].length || colFilter[k].includes(colValue(e, k)))), [period, colFilter, jobMaster, jobDesc]);
  const colFiltered = Object.values(colFilter).some(v => v.length > 0);
  const setCol = (k: ColKey) => (values: string[]) => setColFilter(f => ({ ...f, [k]: values }));
  const tc = useTableControls(bookRows, e => `${e.voucherNo} ${e.description} ${e.category ?? ''} ${e.jobCode ?? ''} ${e.referenceNo ?? ''} ${e.remarks ?? ''} ${e.paymentMode ?? ''}`, 25, NEWEST_FIRST);

  // Field rules run on every change; a field's message shows once it was left or Save was pressed.
  const errors: FieldErrors<SiteField> = useMemo(() => (form ? validateSiteForm(form, jobs) : {}), [form, jobs]);
  const showErr = (f: SiteField) => ((submitted || touched.includes(f)) ? errors[f] : undefined);
  const touch = (f: string) => setTouched(t => (t.includes(f) ? t : [...t, f]));
  const resetValidation = () => { setTouched([]); setSubmitted(false); };

  // The voucher number a new entry will get, shown while the form is open; the save confirms it.
  const newEntryKey = form && !form.id && form.siteId ? `${form.date}|${form.siteId}` : '';
  useEffect(() => {
    setNextVoucher('');
    if (!newEntryKey) return;
    const [date, siteId] = newEntryKey.split('|');
    let live = true;
    api('GET', undefined, `?nextVoucher=${encodeURIComponent(date)}&siteId=${siteId}`)
      .then(j => { if (live) setNextVoucher(j.voucherNo || 'unavailable'); })
      .catch(() => { if (live) setNextVoucher('unavailable'); });
    return () => { live = false; };
  }, [newEntryKey]);

  const openCreate = () => {
    setDocs([]);
    resetValidation();
    setForm(blankForm(writableSites.some(s => String(s.id) === siteFilter) ? siteFilter : writableSites.length === 1 ? String(writableSites[0].id) : ''));
  };
  const openEdit = (e: Entry) => { setDocs([]); resetValidation(); setForm({
    id: e.id, voucherNo: e.voucherNo, siteId: String(e.siteId ?? ''), date: day(e.date), type: e.type, category: e.type === SPENT ? e.category || '' : '', jobCode: e.jobCode || '',
    referenceNo: e.referenceNo || (e.jobCode ? parentPo(e.jobCode) : ''), paymentMode: e.paymentMode || 'Cash', amount: String(e.amount), description: e.description, remarks: e.remarks || '',
  }); };

  const save = async () => {
    if (!form) return;
    setSubmitted(true);
    const bad = firstInvalid(errors, SITE_FIELD_ORDER);
    if (bad) {
      toast.error('Check the highlighted fields');
      document.querySelector<HTMLElement>(`[data-field="${bad}"]`)?.focus();
      return;
    }
    setBusy(true);
    try {
      const body = {
        ...form, siteId: Number(form.siteId), amount: Number(form.amount), category: form.type === RECEIVED ? RECEIPT_HEAD : form.category,
        referenceNo: (form.jobCode && jobMaster.get(form.jobCode)?.poNo) || form.referenceNo,
      };
      const res = await api(form.id ? 'PUT' : 'POST', body);
      const entryId: number | undefined = form.id ?? res.data?.id;
      const failed = !form.id && docs.length && entryId ? await uploadCashAttachments(entryId, docs) : 0;
      toast.success(form.id ? 'Entry updated' : `Entry ${res.data?.voucherNo} saved`);
      if (failed) toast.error(`${failed} document${failed === 1 ? '' : 's'} could not be attached — add them from Edit`);
      if (res.warning) toast.warning(res.warning);
      setForm(null);
      setDocs([]);
      await load();
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  };

  // Only rows this user may change can be selected; the selection follows the current filters and search.
  const selectable = tc.filtered.filter(e => canWrite(e.site?.siteCode) && !e.transferNo);
  const chosen = selectable.filter(e => selected.has(e.id));
  const allChosen = selectable.length > 0 && chosen.length === selectable.length;
  const toggle = (id: number) => setSelected(prev => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const toggleAll = () => setSelected(allChosen ? new Set() : new Set(selectable.map(e => e.id)));

  const removeSelected = async () => {
    const ids = chosen.map(e => e.id);
    if (!ids.length) return;
    setBulkBusy(true);
    let deleted = 0;
    const errors: string[] = [];
    try {
      for (let i = 0; i < ids.length; i += 500) {
        const res = await api('DELETE', undefined, `?ids=${ids.slice(i, i + 500).join(',')}`);
        deleted += res.deleted;
        for (const r of res.results as { id: number; ok: boolean; error?: string }[]) if (!r.ok) errors.push(r.error || 'Not deleted');
      }
    } catch (e: any) {
      errors.push(e.message);
    } finally {
      if (deleted) toast.success(`Deleted ${deleted} entr${deleted === 1 ? 'y' : 'ies'}`);
      if (errors.length) toast.error(`${errors.length} not deleted: ${[...new Set(errors)].join('; ')}`);
      setSelected(new Set());
      setBulkConfirm(false);
      setBulkBusy(false);
      await load();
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
      const filename = `site-petty-cash-${siteFilter === ALL ? 'all-sites' : sites.find(s => String(s.id) === siteFilter)?.siteCode}-${periodSlug(periodSel)}.xlsx`;
      await generateExcelFile(
        period.map(e => ({
          date: day(e.date),
          voucherNo: e.voucherNo,
          siteCode: e.site?.siteCode ?? undefined,
          category: e.category ?? undefined,
          jobCode: e.jobCode ?? undefined,
          jobDescription: e.jobCode ? jobDesc.get(e.jobCode) : undefined,
          referenceNo: poFor(e),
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

  if (loading) return <div className="flex h-64 items-center justify-center"><Loader2 className="animate-spin text-[#f5a623]" size={24} /></div>;

  const sel = 'bg-[#0f1318] border border-[#252e3a] rounded-lg px-2.5 py-1.5 text-[11px] text-[#e2e8f0] focus:border-[#f5a623] focus:outline-none';
  const inp = 'vc-input text-[12px] w-full';
  const lbl = 'block text-[10px] font-semibold text-[#8899aa] uppercase mb-1';
  const th = 'text-left py-2 px-3 text-[#5a6878] font-semibold uppercase tracking-wider text-[9px] whitespace-nowrap';
  // With no site chosen yet, every job the user may book to is offered; picking one fills in its site.
  const formJobs = form ? jobs.filter(j => (form.siteId ? String(j.siteId) === form.siteId : writableSites.some(s => s.id === j.siteId))) : [];
  const onlySite = writableSites.length === 1 && form?.siteId === String(writableSites[0].id);
  const pickJob = (code: string) => {
    if (!form) return;
    const job = jobs.find(j => j.jobCode === code);
    setForm({ ...form, jobCode: code, siteId: job ? String(job.siteId) : form.siteId, referenceNo: code ? parentPo(code) : '' });
  };
  const periodName = periodLabel(periodSel);
  const multiSite = siteFilter === ALL && new Set(entries.map(e => e.siteId)).size > 1;
  const scopeName = siteFilter === ALL ? 'All sites' : sites.find(s => String(s.id) === siteFilter)?.name || 'Site';
  const reportRows: ReportRow[] = spentRows.map(e => ({
    id: e.id, date: e.date, voucherNo: e.voucherNo, head: e.category || '', amount: e.amount,
    job: e.jobCode || '', po: e.jobCode || e.referenceNo ? poFor(e) : '', place: e.site?.siteCode || '', description: e.description,
  }));
  // The opening balance row sits where the period starts: top when oldest first, bottom when newest first.
  const showOpening = (!!range.start || bookOpening !== 0) && !multiSite && tc.sort.key === 'date' && !colFiltered && !tc.search;
  const openingAtTop = showOpening && tc.sort.dir === 'asc' && tc.page === 1;
  const openingAtBottom = showOpening && tc.sort.dir === 'desc' && tc.page === tc.totalPages;
  const openingRow = (
    <tr className="bg-[#0f1318]/50"><td colSpan={readOnly ? 9 : 10} className="px-3 py-2 font-semibold text-[#8899aa]">Opening balance</td><td className={`px-3 py-2 text-right font-mono ${opening < 0 ? 'text-[#ff3d3d]' : 'text-[#e2e8f0]'}`}>{inr(opening)}</td><td colSpan={2} /></tr>
  );

  return (
    <div className="space-y-4 p-6">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#f5a623]/10"><MapPin size={18} className="text-[#f5a623]" /></div>
        <div>
          <h2 className="text-[16px] font-bold text-[#e2e8f0]">Site Petty Cash</h2>
          <p className="text-[11px] text-[#5a6878]">Petty Cash › Site Petty Cash</p>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <select value={siteFilter} onChange={e => setSiteFilter(e.target.value)} disabled={sites.length === 1 && entrySites !== 'all'} className={sel} aria-label="Site">
            {(sites.length !== 1 || entrySites === 'all') && <option value={ALL}>All sites</option>}
            {sites.map(s => <option key={s.id} value={String(s.id)}>{s.siteCode} — {s.name}</option>)}
          </select>
          <PeriodControl value={periodSel} onChange={setPeriodSel} className={sel} />
          <div className="flex rounded-lg border border-[#252e3a] p-0.5">
            {([['dashboard', 'Dashboard', LayoutDashboard], ['book', 'Cash Book', BookOpen], ['report', 'Report', BarChart3]] as const).map(([key, label, Icon]) => (
              <button key={key} onClick={() => setTab(key)} className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] ${tab === key ? 'bg-[#f5a623]/15 text-[#f5a623]' : 'text-[#8899aa] hover:text-[#e2e8f0]'}`}><Icon size={12} />{label}</button>
            ))}
          </div>
          {readOnly
            ? <span className="vc-badge flex items-center gap-1 bg-[#252e3a] text-[#8899aa]" title="Entries are made by the Site Manager"><Eye size={11} /> Read only</span>
            : <button onClick={openCreate} className="vc-btn-primary flex items-center gap-1.5"><Plus size={13} /> New Entry</button>}
          {!readOnly && <button onClick={() => setImportMode(true)} className="vc-btn-ghost flex items-center gap-1.5" title="Import from Excel"><Upload size={13} /> Import</button>}
          <button onClick={exportExcel} className="vc-btn-ghost flex items-center gap-1.5"><Download size={13} /> Export</button>        </div>
      </div>

      <SitePendingAllocations pending={pending} canDecide={transfers.canDecide} onDone={async () => { await Promise.all([transfers.reload(), load()]); }} />

      {tab === 'book' && (
        <div className={`grid grid-cols-2 gap-3 ${inTransit > 0 ? 'lg:grid-cols-5' : 'lg:grid-cols-4'}`}>
          <Tile label={`Opening balance · ${periodName}`} value={inr(opening)} tone={opening < 0 ? 'bad' : undefined} note={range.start ? 'Cash in hand at period start' : bookOpening ? 'Cash in hand at go-live' : 'Start of the cash book'} />
          <Tile label="Received" value={inr(received)} note={`${period.filter(e => e.type === RECEIVED).length} receipts`} />
          <Tile label="Spent" value={inr(spent)} note={`${spentRows.length} payments`} />
          <Tile label="Closing balance" value={inr(closing)} tone={closing < 0 ? 'bad' : undefined} note={closing < 0 ? 'Overspent — more paid out than received' : 'Cash in hand'} />
          {inTransit > 0 && <Tile label="In transit from HO" value={inr(inTransit)} note={`${pending.length} allocation${pending.length === 1 ? '' : 's'} waiting to be accepted`} />}
        </div>
      )}

      {tab === 'report' && (
        <PettyCashReport rows={reportRows} title="Site Petty Cash — expenses by head" scope={scopeName} periodName={periodName} placeLabel="Site"
          fileBase={`site-petty-cash-report-${siteFilter === ALL ? 'all-sites' : sites.find(s => String(s.id) === siteFilter)?.siteCode}-${periodSlug(periodSel)}`} />
      )}

      {tab === 'dashboard' && (entries.length === 0 ? (
        <div className="vc-panel flex min-h-[260px] flex-col items-center justify-center gap-2 text-[12px] text-[#5a6878]">
          <Wallet size={22} className="text-[#5a6878]" />
          {readOnly ? 'No site petty cash entries yet. Site Managers record them; they will show here.' : <>No site petty cash entries yet. Use <span className="text-[#f5a623]">New Entry</span> to record money received or spent at a site.</>}
        </div>
      ) : (
        <PettyCashAnalytics
          rows={cashRows} opening={opening} groupBy={groupBy} onGroupBy={setGroupBy} periodName={periodName}
          scopeName={siteFilter === ALL ? 'All sites' : sites.find(s => String(s.id) === siteFilter)?.name || 'Site'}
          spentLabel="Spent" headLabel="Expense head" breakdowns={breakdowns} dark={resolvedTheme !== 'light'}
        />
      ))}

      {tab === 'book' && (
        <div className="vc-panel">
          <div className="vc-panel-header">
            <BookOpen size={15} className="text-[#f5a623]" />
            <span className="text-[12px] font-semibold text-[#e2e8f0]">Cash Book · {periodName}</span>
            <span className="vc-badge ml-auto bg-[#252e3a] text-[#8899aa]">{tc.total}</span>
            <div className="ml-2"><SearchInput value={tc.search} onChange={tc.setSearch} placeholder="Search description, head, job..." /></div>
            {chosen.length > 0 && (
              <button onClick={() => setBulkConfirm(true)} className="vc-btn-danger ml-2 flex items-center gap-1.5"><Trash2 size={13} /> Delete selected ({chosen.length})</button>
            )}
          </div>
          {(colFiltered || tc.search || !tc.isDefaultSort) && (
            <div className="flex flex-wrap items-center gap-2 border-b border-[#252e3a] px-4 py-1.5 text-[10px] text-[#5a6878]">
              <span>Showing {tc.total} of {period.length} entries{!tc.isDefaultSort ? ' · sorted' : ''}</span>
              <button onClick={() => { setColFilter(NO_COL_FILTER); tc.setSearch(''); tc.resetSort(); }} className="text-[11px] text-[#f5a623] hover:underline">Clear filters &amp; sort</button>
            </div>
          )}
          <div className="overflow-x-auto"><div className="max-h-[560px] overflow-y-auto">
            <table className="w-full min-w-max text-[11px]">
              <thead className="sticky top-0 z-10"><tr className="bg-[#0f1318]">
                {!readOnly && <th className={`${th} w-8`}><input type="checkbox" aria-label="Select all entries you can change" checked={allChosen} ref={el => { if (el) el.indeterminate = chosen.length > 0 && !allChosen; }} onChange={toggleAll} disabled={!selectable.length} /></th>}
                {([
                  ['date', 'Date', e => e.date],
                  ['voucher', 'Voucher', e => e.voucherNo],
                  ['head', 'Head', e => e.category || null, 'head'],
                  ['job', 'Job Code', e => e.jobCode || null, 'job'],
                  ['po', 'PO No', e => (e.jobCode || e.referenceNo ? poFor(e) : null), 'po'],
                  ['site', 'Site Code', e => e.site?.siteCode || null, 'site'],
                  ['details', 'Job Details', e => (e.jobCode && jobDesc.get(e.jobCode)) || null, 'details'],
                  ['mode', 'Mode', e => e.paymentMode || null, 'mode'],
                  ['description', 'Description', e => e.description],
                  ['received', 'Received', e => (e.type === RECEIVED ? e.amount : null), 'type', 'right'],
                  ['spent', 'Spent', e => (e.type === SPENT ? e.amount : null), 'type', 'right'],
                  ['balance', 'Balance', e => e.balance, undefined, 'right'],
                  ['remarks', 'Remarks', e => e.remarks || null],
                ] as [string, string, (e: Entry) => unknown, ColKey?, 'right'?][]).map(([key, label, accessor, fk, align]) => (
                  <ColumnMenuTh<Entry> key={key} label={label} sortKey={key} accessor={accessor} sort={tc.sort} setSortTo={tc.setSortTo} align={align}
                    options={fk ? colOptions[fk] : undefined} selected={fk ? colFilter[fk] : undefined} onFilter={fk ? setCol(fk) : undefined} />
                ))}
                <th className={th}></th>
              </tr></thead>
              <tbody className="divide-y divide-[#1a2028]">
                {openingAtTop && openingRow}
                {tc.pageItems.map(e => (
                  <tr key={e.id} className={`hover:bg-[#141920] ${selected.has(e.id) ? 'bg-[#f5a623]/5' : ''}`}>
                    {!readOnly && <td className="px-3 py-2">{canWrite(e.site?.siteCode) && !e.transferNo && <input type="checkbox" aria-label={`Select ${e.voucherNo}`} checked={selected.has(e.id)} onChange={() => toggle(e.id)} />}</td>}
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-[#8899aa]">{day(e.date)}</td>
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-[#f5a623]">{e.voucherNo}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-[#e2e8f0]">{e.category}</td>
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-[#8899aa]">{e.jobCode || '—'}</td>
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-[#8899aa]">{e.jobCode || e.referenceNo ? poFor(e) : '—'}</td>
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-[#8899aa]">{e.site?.siteCode || '—'}</td>
                    <td className="max-w-[200px] truncate px-3 py-2 text-[#8899aa]" title={e.jobCode ? jobDesc.get(e.jobCode) : ''}>{(e.jobCode && jobDesc.get(e.jobCode)) || '—'}</td>
                    <td className="px-3 py-2 text-[#8899aa]">{e.paymentMode}</td>
                    <td className="max-w-[260px] truncate px-3 py-2 text-[#e2e8f0]" title={e.description}>{e.description}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-right font-mono text-[#e2e8f0]">{e.type === RECEIVED ? inr(e.amount) : ''}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-right font-mono text-[#e2e8f0]">{e.type === SPENT ? inr(e.amount) : ''}</td>
                    <td className={`whitespace-nowrap px-3 py-2 text-right font-mono ${e.balance < 0 ? 'text-[#ff3d3d]' : 'text-[#8899aa]'}`}>{inr(e.balance)}</td>
                    <td className="max-w-[200px] truncate px-3 py-2 text-[#5a6878]" title={e.remarks || ''}>{e.remarks || ''}</td>
                    <td className="px-3 py-2">{e.transferNo ? (
                      <span title={`Posted when you accepted HO fund transfer ${e.transferNo} — it cannot be edited or deleted`} className="flex items-center gap-1 text-[10px] text-[#5a6878]"><Lock size={11} />{e.transferNo}</span>
                    ) : canWrite(e.site?.siteCode) && <div className="flex gap-1">
                      <button title="Edit" onClick={() => openEdit(e)} className="rounded p-1 text-[#5a6878] hover:bg-[#00d4ff]/10 hover:text-[#00d4ff]"><Pencil size={13} /></button>
                      <button title="Delete" onClick={() => setDeleteTarget(e)} className="rounded p-1 text-[#5a6878] hover:bg-[#ff3d3d]/10 hover:text-[#ff3d3d]"><Trash2 size={13} /></button>
                    </div>}</td>
                  </tr>
                ))}
                {openingAtBottom && openingRow}
                {tc.pageItems.length === 0 && <tr><td colSpan={readOnly ? 14 : 15} className="py-8 text-center text-[#5a6878]">{entries.length ? 'No entries match this selection' : 'No site petty cash entries yet'}</td></tr>}
              </tbody>
              {tc.filtered.length > 0 && (
                <tfoot><tr className="border-t border-[#252e3a] bg-[#0f1318] font-semibold">
                  <td colSpan={readOnly ? 9 : 10} className="px-3 py-2 text-[#8899aa]">Total · {periodName}{colFiltered || tc.search ? ' · filtered' : ''}</td>
                  <td className="px-3 py-2 text-right font-mono text-[#e2e8f0]">{inr(tc.filtered.filter(e => e.type === RECEIVED).reduce((t, e) => t + e.amount, 0))}</td>
                  <td className="px-3 py-2 text-right font-mono text-[#e2e8f0]">{inr(tc.filtered.filter(e => e.type === SPENT).reduce((t, e) => t + e.amount, 0))}</td>
                  <td className={`px-3 py-2 text-right font-mono ${closing < 0 && !colFiltered && !tc.search ? 'text-[#ff3d3d]' : 'text-[#e2e8f0]'}`} title={colFiltered || tc.search ? 'Closing balance applies to the whole cash book, not a filtered view' : ''}>{colFiltered || tc.search ? '—' : inr(closing)}</td>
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
              <div className="col-span-2 flex items-center justify-between rounded-lg border border-[#f5a623]/40 bg-[#f5a623]/5 px-3 py-2">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-[#8899aa]">Voucher No</span>
                <span className="flex items-baseline gap-2">
                  <span data-testid="next-voucher" className="font-mono text-[15px] font-bold text-[#f5a623]">
                    {form.id ? form.voucherNo : !form.siteId ? 'SPC/…' : nextVoucher === 'unavailable' ? '—' : nextVoucher || '…'}
                  </span>
                  <span className="text-[10px] text-[#5a6878]">
                    {form.id ? 'saved' : !form.siteId ? 'choose the site — each site has its own series' : nextVoucher === 'unavailable' ? 'assigned when you save' : 'next number · confirmed on save'}
                  </span>
                </span>
              </div>
              <div className="col-span-2 flex rounded-lg border border-[#252e3a] p-0.5">
                {[[SPENT, 'Money spent'], [RECEIVED, 'Money received']].map(([v, label]) => (
                  <button key={v} type="button" onClick={() => setForm({ ...form, type: v })} className={`flex-1 rounded-md py-1.5 text-[12px] ${form.type === v ? 'bg-[#f5a623]/15 text-[#f5a623]' : 'text-[#8899aa]'}`}>{label}</button>
                ))}
              </div>
              <div><label className={lbl}>Site * {onlySite && <span className="normal-case text-[#5a6878]">· from your login</span>}</label>
                <select data-field="siteId" value={form.siteId} disabled={onlySite} onChange={e => setForm({ ...form, siteId: e.target.value, jobCode: '', referenceNo: form.jobCode ? '' : form.referenceNo })} onBlur={() => touch('siteId')} className={`${inp} ${onlySite ? 'opacity-70' : ''} ${fieldBorderError(showErr('siteId'))}`}>
                  <option value="">Select site</option>{writableSites.map(s => <option key={s.id} value={String(s.id)}>{s.siteCode} — {s.name}</option>)}
                </select><FieldError message={showErr('siteId')} /></div>
              <div><label className={lbl}>Date *</label><input data-field="date" type="date" max={todayStr()} value={form.date} onChange={e => setForm({ ...form, date: e.target.value })} onBlur={() => touch('date')} className={`${inp} ${fieldBorderError(showErr('date'))}`} /><FieldError message={showErr('date')} /></div>
              {form.type === SPENT && (
                <div><label className={lbl}>Expense head *</label>
                  <select data-field="category" value={form.category} onChange={e => setForm({ ...form, category: e.target.value })} onBlur={() => touch('category')} className={`${inp} ${fieldBorderError(showErr('category'))}`}>
                    <option value="">Select head</option>{EXPENSE_HEADS.map((h, i) => <option key={h} value={h}>{String(i + 2).padStart(2, '0')} · {h}</option>)}
                  </select><FieldError message={showErr('category')} /></div>
              )}
              <div><label className={lbl}>Job code {form.type === SPENT && form.siteId && jobs.some(j => String(j.siteId) === form.siteId) ? '*' : '(optional)'}</label>
                <select data-field="jobCode" value={form.jobCode} onChange={e => pickJob(e.target.value)} onBlur={() => touch('jobCode')} className={`${inp} ${fieldBorderError(showErr('jobCode'))}`}>
                  <option value="">{formJobs.length ? 'Select job' : form.siteId ? 'No jobs at this site' : 'No jobs at your sites'}</option>
                  {formJobs.map(j => <option key={j.id} value={j.jobCode}>{j.jobCode}{form.siteId ? '' : ` · ${j.site?.siteCode ?? ''}`}{j.description ? ` — ${j.description}` : ''}</option>)}
                </select><FieldError message={showErr('jobCode')} /></div>
              {(() => {
                const m = form.jobCode ? jobMaster.get(form.jobCode) : undefined;
                const site = writableSites.find(s => String(s.id) === form.siteId);
                const fromParent = !m?.poNo && !!form.jobCode && !!form.referenceNo && form.referenceNo === parentPo(form.jobCode);
                return <>
                  <div><label className={lbl}>PO No {m?.poNo && <span className="normal-case text-[#5a6878]">· from Job Master</span>}{fromParent && <span className="normal-case text-[#5a6878]">· from the parent job</span>}</label>
                    <input data-field="referenceNo" value={m?.poNo || form.referenceNo} readOnly={!!m?.poNo} onChange={e => setForm({ ...form, referenceNo: e.target.value })} onBlur={() => touch('referenceNo')} placeholder={form.jobCode ? 'NA — no PO linked to this job' : 'NA'} className={`${inp} ${m?.poNo ? 'opacity-70' : ''} ${fieldBorderError(showErr('referenceNo'))}`} /><FieldError message={showErr('referenceNo')} /></div>
                  <div><label className={lbl}>Site Code</label><input value={site?.siteCode ?? ''} readOnly placeholder="From the site" className={`${inp} opacity-70`} /></div>
                  <div className="col-span-2"><label className={lbl}>Job Details <span className="normal-case text-[#5a6878]">· from Job Master</span></label><input value={m?.details ?? ''} readOnly placeholder={form.jobCode ? 'No description in Job Master' : 'Choose a job code'} className={`${inp} opacity-70`} /></div>
                </>;
              })()}
              <div><label className={lbl}>Payment mode *</label>
                <select data-field="paymentMode" value={form.paymentMode} onChange={e => setForm({ ...form, paymentMode: e.target.value })} onBlur={() => touch('paymentMode')} className={`${inp} ${fieldBorderError(showErr('paymentMode'))}`}>{PAYMENT_MODES.map(m => <option key={m} value={m}>{m}</option>)}</select><FieldError message={showErr('paymentMode')} /></div>
              <div><label className={lbl}>Amount (₹) *</label><input data-field="amount" type="number" min="0" step="0.01" inputMode="decimal" value={form.amount} onChange={e => setForm({ ...form, amount: e.target.value })} onBlur={() => touch('amount')} className={`${inp} ${fieldBorderError(showErr('amount'))}`} /><FieldError message={showErr('amount')} /></div>
              <div className="col-span-2"><label className={lbl}>{form.type === RECEIVED ? 'Received from *' : 'Paid to / purpose *'}</label>
                <input data-field="description" value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} onBlur={() => touch('description')} placeholder={form.type === RECEIVED ? 'e.g. From site manager' : 'e.g. Worker name, or what was bought'} className={`${inp} ${fieldBorderError(showErr('description'))}`} /><FieldError message={showErr('description')} /></div>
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

      <AlertDialog open={bulkConfirm} onOpenChange={o => { if (!o && !bulkBusy) setBulkConfirm(false); }}>
        <AlertDialogContent className="border-[#252e3a] bg-[#161c24] text-[#e2e8f0]">
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {chosen.length} selected entr{chosen.length === 1 ? 'y' : 'ies'}?</AlertDialogTitle>
            <AlertDialogDescription className="text-[#8899aa]">
              {inr(chosen.filter(e => e.type === RECEIVED).reduce((t, e) => t + e.amount, 0))} received and {inr(chosen.filter(e => e.type === SPENT).reduce((t, e) => t + e.amount, 0))} spent, across {new Set(chosen.map(e => e.site?.siteCode)).size} site(s). Balances are recalculated without them. This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="vc-btn-ghost" disabled={bulkBusy}>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={e => { e.preventDefault(); removeSelected(); }} disabled={bulkBusy} className="vc-btn-danger flex items-center gap-1.5">{bulkBusy && <Loader2 size={13} className="animate-spin" />}Delete {chosen.length}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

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

      <SitePettyCashImport open={importMode} onClose={() => setImportMode(false)} sites={writableSites} jobs={jobs} onImported={load} onJobsChanged={load} allSites={entrySites === 'all'} />
    </div>
  );
}
