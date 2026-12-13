'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Upload, FileSpreadsheet, Download, CheckCircle2, AlertTriangle, Loader2, ArrowLeftRight, Eye, ListChecks } from 'lucide-react';
import { toast } from 'sonner';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { getCurrentUserEmail } from '@/lib/current-user';
import { EXPENSE_HEADS, PAYMENT_MODES, RECEIVED, SPENT, RECEIPT_HEAD } from '@/lib/site-petty-cash';
import {
  FIELDS, readWorkbook, guessColumns, extractRows, matchHead, openingMismatches, generateExcelFile,
  type SheetData, type ColumnMap, type FieldKey, type SheetRow, type Lookup,
} from '@/lib/site-petty-cash-excel';

interface Site { id: number; siteCode: string; name: string }
interface Job { id: number; jobCode: string; siteId: number; description?: string | null }
type Step = 'upload' | 'map' | 'preview' | 'status';
interface Built { row: SheetRow | null; label: string; issue: string | null; entry: Record<string, unknown> }
interface Failure { where: string; error: string }

const STEPS: { key: Step; label: string; Icon: typeof Upload }[] = [
  { key: 'upload', label: 'Upload', Icon: Upload },
  { key: 'map', label: 'Map', Icon: ArrowLeftRight },
  { key: 'preview', label: 'Preview', Icon: Eye },
  { key: 'status', label: 'Status', Icon: ListChecks },
];
const CHUNK = 200;
const NEW_JOB = '__new__';
const NEW_SITE = '__newsite__';
const PENDING_SITE_ID = -1;
interface NewSite { name: string; code: string; customerId: string; startDate: string; endDate: string }
const blankNewSite: NewSite = { name: '', code: '', customerId: '', startDate: '', endDate: '' };
/** 31 March closing the Indian financial year that contains the date. */
const fyEnd = (iso: string) => { const [y, m] = iso.split('-').map(Number); return `${m >= 4 ? y + 1 : y}-03-31`; };
const inr = (n: number) => '₹' + (n ?? 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const isReceiptHead = (h: string) => h.toLowerCase().replace(/[^a-z]/g, '') === 'amountreceived';

export default function SitePettyCashImport({ open, onClose, sites, jobs, onImported, onJobsChanged, allSites }: {
  open: boolean; onClose: () => void; sites: Site[]; jobs: Job[]; onImported: () => void; onJobsChanged: () => Promise<void>;
  /** The user may write to every site, so a site created here is theirs to import into. */
  allSites: boolean;
}) {
  const [step, setStep] = useState<Step>('upload');
  const [fileName, setFileName] = useState('');
  const [sheets, setSheets] = useState<SheetData[]>([]);
  const [lookup, setLookup] = useState<Lookup | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const [columns, setColumns] = useState<ColumnMap>({});
  const [siteId, setSiteId] = useState('');
  const [newSite, setNewSite] = useState<NewSite>(blankNewSite);
  const [customers, setCustomers] = useState<{ id: number; name: string }[]>([]);
  const [jobMap, setJobMap] = useState<Record<string, string>>({});
  const [headMap, setHeadMap] = useState<Record<string, string>>({});
  const [blankMode, setBlankMode] = useState('Cash');
  const [addOpening, setAddOpening] = useState(true);
  const [drag, setDrag] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [result, setResult] = useState<{ created: number; skipped: number; failures: Failure[]; warnings: string[] } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const reset = () => {
    setStep('upload'); setFileName(''); setSheets([]); setLookup(null); setNewSite(blankNewSite); setChosen([]); setColumns({}); setJobMap({}); setHeadMap({});
    setBlankMode('Cash'); setAddOpening(true); setBusy(false); setProgress(0); setResult(null);
  };
  const close = () => { if (busy) return; reset(); onClose(); };

  const creatingSite = siteId === NEW_SITE;
  const site = creatingSite ? { id: PENDING_SITE_ID, siteCode: newSite.code.trim(), name: newSite.name.trim() } : sites.find(s => String(s.id) === siteId);

  useEffect(() => {
    if (!creatingSite || customers.length) return;
    fetch('/api/fin/parties').then(r => r.json()).then(j => {
      if (!j.success) throw new Error(j.error);
      setCustomers((j.data ?? []).filter((p: any) => p.partyType === 'Customer').map((p: any) => ({ id: p.id, name: p.name })));
    }).catch(() => toast.error('Could not load customers'));
  }, [creatingSite, customers.length]);
  const siteJobs = useMemo(() => jobs.filter(j => String(j.siteId) === siteId), [jobs, siteId]);
  const siteByCode = useMemo(() => new Map(sites.map(s => [s.siteCode.toLowerCase(), s])), [sites]);
  const chosenSheets = useMemo(() => sheets.filter(s => chosen.includes(s.name)), [sheets, chosen]);
  const headers = useMemo(() => [...new Set(chosenSheets.flatMap(s => s.headers.filter(Boolean)))], [chosenSheets]);
  const rows = useMemo(() => extractRows(chosenSheets, columns), [chosenSheets, columns]);

  const sheetJobs = useMemo(() => {
    const m = new Map<string, { n: number; details: string }>();
    for (const j of lookup?.jobs ?? []) m.set(j.code, { n: 0, details: j.details });
    for (const r of rows) if (r.job) {
      const cur = m.get(r.job) ?? { n: 0, details: '' };
      m.set(r.job, { n: cur.n + 1, details: cur.details || r.jobDetails });
    }
    return [...m.entries()];
  }, [rows, lookup]);
  const lookupSiteCodes = useMemo(() => new Set([lookup?.site ?? '', ...(lookup?.siteCodes ?? [])].map(c => c.toLowerCase()).filter(Boolean)), [lookup]);
  const lookupPo = useMemo(() => new Map((lookup?.jobs ?? []).filter(j => j.po && j.po.toUpperCase() !== 'NA').map(j => [j.code, j.po])), [lookup]);
  const jobByCode = useMemo(() => new Map(jobs.map(j => [j.jobCode.toLowerCase(), j])), [jobs]);
  // Sheet job code → ERP job code, or NEW_JOB to create it in Job Master at import time.
  // Codes the ERP already has at this site map to themselves; codes it has nowhere default to NEW_JOB.
  const effectiveJobMap = useMemo(() => Object.fromEntries(sheetJobs.map(([code]) => {
    if (jobMap[code] !== undefined) return [code, jobMap[code]];
    const existing = jobByCode.get(code.toLowerCase());
    if (existing) return [code, String(existing.siteId) === siteId ? existing.jobCode : ''];
    return [code, siteId ? NEW_JOB : ''];
  })), [sheetJobs, jobMap, jobByCode, siteId]);

  /**
   * Adds the NEW_JOB codes to Master Setup › Jobs through the Job Master import (Job Code, Site Code, PO No., Description),
   * so they get the same rules as jobs imported there: the PO is linked when a PO with that number exists, else shown as NA.
   * Returns the codes that were not created, with the reason.
   */
  const createNewJobs = async (codes: string[], siteCode: string) => {
    const failed = new Map<string, string>();
    const records = codes.map(code => ({
      jobCode: code, siteCode, poNo: lookupPo.get(code) || undefined,
      description: sheetJobs.find(([c]) => c === code)?.[1].details || undefined, status: 'Active',
    }));
    const res = await fetch('/api/fin/jobs/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-actor-email': getCurrentUserEmail() },
      body: JSON.stringify({ records }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json.success) {
      for (const code of codes) failed.set(code, `Job Master import failed: ${json.error || res.status}`);
      return failed;
    }
    const check = await fetch('/api/fin/jobs').then(r => r.json()).catch(() => ({}));
    const atSite = new Set(((check.data ?? []) as { jobCode: string; site?: { siteCode: string } }[]).filter(j => j.site?.siteCode === siteCode).map(j => j.jobCode));
    for (const code of codes) if (!atSite.has(code)) failed.set(code, `Job ${code} was not added to Job Master for ${siteCode}`);
    await onJobsChanged();
    return failed;
  };
  const unknownHeads = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of rows) if (r.spent && !r.received && !matchHead(r.head) && !isReceiptHead(r.head)) m.set(r.head, (m.get(r.head) ?? 0) + 1);
    return [...m.entries()];
  }, [rows]);

  const openingSheet = chosenSheets[0];
  const openingAmount = openingSheet?.opening && openingSheet.opening > 0 ? openingSheet.opening : 0;
  const mismatches = useMemo(() => openingMismatches(chosenSheets, rows), [chosenSheets, rows]);

  const built: Built[] = useMemo(() => {
    const list: Built[] = rows.map(r => {
      const isReceipt = r.received > 0 && !r.spent;
      const label = `${r.sheet} · row ${r.rowNo}`;
      const head = isReceipt ? RECEIPT_HEAD : matchHead(r.head) ?? headMap[r.head] ?? '';
      // A Site Code that is an ERP site goes there; the workbook's own site code (from its Validation sheet) means the site chosen here.
      const code = r.site.toLowerCase();
      const rowSite = !code ? site : siteByCode.get(code) ?? (site && (site.siteCode.toLowerCase() === code || lookupSiteCodes.has(code)) ? site : undefined);
      const mapped = r.job ? effectiveJobMap[r.job] ?? '' : '';
      const jobCode = mapped === NEW_JOB ? r.job : mapped;
      let issue: string | null = null;
      if (r.spent && r.received) issue = 'Has both a spent and a received amount';
      else if (!r.date) issue = r.rawDate ? `Date "${r.rawDate}" not recognised` : 'No date';
      else if (!rowSite) issue = r.site ? `Site code ${r.site} is not in Master Setup › Sites` : 'Choose the site';
      else if (!isReceipt && !head) issue = r.head ? `Map head "${r.head}"` : 'No expense head';
      else if (!isReceipt && !jobCode) issue = r.job ? `Map job ${r.job}` : 'No job code';
      return {
        row: r, label, issue,
        entry: {
          siteId: rowSite?.id, date: r.date, type: isReceipt ? RECEIVED : SPENT, category: head, amount: isReceipt ? r.received : r.spent,
          paymentMode: r.mode || blankMode, description: r.description || (isReceipt ? 'Amount received' : head),
          jobCode: jobCode || undefined, referenceNo: (r.poWoNo && r.poWoNo.toUpperCase() !== 'NA' ? r.poWoNo : lookupPo.get(r.job)) || undefined, remarks: r.remarks || undefined,
        },
      };
    });
    if (addOpening && openingAmount && site) {
      const first = rows.find(r => r.sheet === openingSheet.name && r.date);
      list.unshift({
        row: null, label: `${openingSheet.name} · opening balance`, issue: first ? null : 'No dated row to date the opening balance by',
        entry: { siteId: site.id, date: first?.date, type: RECEIVED, category: RECEIPT_HEAD, amount: openingAmount, paymentMode: 'Cash', description: `Opening balance b/f (${openingSheet.name})` },
      });
    }
    return list;
  }, [rows, headMap, effectiveJobMap, lookupPo, lookupSiteCodes, site, siteByCode, blankMode, addOpening, openingAmount, openingSheet]);

  const ready = built.filter(b => !b.issue);
  const totalIn = ready.filter(b => b.entry.type === RECEIVED).reduce((t, b) => t + Number(b.entry.amount), 0);
  const totalOut = ready.filter(b => b.entry.type === SPENT).reduce((t, b) => t + Number(b.entry.amount), 0);
  const blankModes = rows.filter(r => !r.mode).length;
  const mapMissing = [
    !siteId && 'choose the site',
    creatingSite && !newSite.name.trim() && 'enter the new site name',
    creatingSite && !newSite.code.trim() && 'enter the new site code',
    creatingSite && sites.some(s => s.siteCode.toLowerCase() === newSite.code.trim().toLowerCase()) && 'use a site code that is not already in Site Master',
    creatingSite && !newSite.customerId && 'choose the customer for the new site',
    creatingSite && (!newSite.startDate || !newSite.endDate) && 'enter the new site start and end dates',
    creatingSite && newSite.startDate && newSite.endDate && newSite.endDate < newSite.startDate && 'end the new site on or after its start date',
    !columns.date && 'map the Date column',
    !columns.description && 'map the Description column',
    !columns.spent && !columns.received && 'map a Spent or Received column',
  ].filter(Boolean) as string[];

  const loadFile = async (file: File) => {
    if (!/\.(xlsx|xls|csv)$/i.test(file.name)) { toast.error('Choose an .xlsx, .xls or .csv file'); return; }
    try {
      const { sheets: found, lookup: lk } = await readWorkbook(file);
      if (!found.length) { toast.error('No sheet with a Date column and a Debit/Credit (or Spent/Received) column was found'); return; }
      setFileName(file.name);
      setLookup(lk);
      setSheets(found);
      setChosen(found.map(s => s.name));
      setColumns(guessColumns(found[0].headers));
      setJobMap({}); setHeadMap({});
      const keys = lk ? [lk.site, ...lk.siteCodes].map(k => k.toLowerCase()).filter(Boolean) : [];
      const fromLookup = sites.find(s => keys.includes(s.siteCode.toLowerCase()) || keys.includes(s.name.toLowerCase()));
      const dates = extractRows(found, guessColumns(found[0].headers)).map(r => r.date).filter((d): d is string => !!d).sort();
      if (fromLookup) setSiteId(String(fromLookup.id));
      else if (lk && (lk.site || lk.siteCodes.length) && allSites) {
        setSiteId(NEW_SITE);
        setNewSite({ name: lk.site, code: lk.siteCodes[0] ?? lk.site, customerId: '', startDate: dates[0] ?? '', endDate: dates[0] ? fyEnd(dates.at(-1)!) : '' });
      } else if (!siteId && sites.length === 1) setSiteId(String(sites[0].id));
      setStep('map');
    } catch (e: any) {
      toast.error(`Could not read the file: ${e.message || 'unknown error'}`);
    } finally {
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const chooseSite = (id: string) => {
    setSiteId(id);
    setJobMap({});
  };

  const downloadTemplate = async () => {
    try {
      await generateExcelFile([{
        date: new Date().toLocaleDateString('en-CA'), voucherNo: '', siteCode: site?.siteCode ?? sites[0]?.siteCode ?? '', category: 'Fuel Expenses',
        jobCode: siteJobs[0]?.jobCode ?? '', referenceNo: 'NA', paymentMode: 'Cash', description: 'Diesel for site vehicle', spent: 1000, balance: 0, remarks: '',
      }], 'site-petty-cash-import-template.xlsx');
    } catch {
      toast.error('Could not create the template');
    }
  };

  const runImport = async () => {
    if (!ready.length) { toast.error('No rows are ready to import'); return; }
    setBusy(true); setProgress(0);
    const failures: Failure[] = built.filter(b => b.issue).map(b => ({ where: b.label, error: b.issue! }));
    const warnings: string[] = [];
    let created = 0;
    let skipped = 0;
    const since = new Date().toISOString();
    let toSend = ready;
    let realSiteId = site?.id ?? 0;
    try {
      if (creatingSite) {
        const res = await fetch('/api/fin/sites', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-actor-email': getCurrentUserEmail() },
          body: JSON.stringify({ siteCode: newSite.code.trim(), name: newSite.name.trim(), customerId: Number(newSite.customerId), startDate: newSite.startDate, endDate: newSite.endDate, status: 'Active' }),
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok || !json.success) throw new Error(`Site ${newSite.code} was not created in Site Master: ${json.error || res.status}. Nothing was imported`);
        realSiteId = json.data.id;
        toSend = toSend.map(b => (b.entry.siteId === PENDING_SITE_ID ? { ...b, entry: { ...b.entry, siteId: realSiteId } } : b));
        toast.success(`Created site ${newSite.code} in Site Master`);
      }
      const newCodes = [...new Set([...ready.map(b => b.row?.job), ...(lookup?.jobs ?? []).map(j => j.code)].filter((c): c is string => !!c && effectiveJobMap[c] === NEW_JOB))];
      if (newCodes.length) {
        const jobFailures = await createNewJobs(newCodes, creatingSite ? newSite.code.trim() : site!.siteCode);
        for (const code of newCodes) if (!jobFailures.has(code)) setJobMap(m => ({ ...m, [code]: code }));
        toSend = toSend.filter(b => {
          const reason = b.row?.job ? jobFailures.get(b.row.job) : undefined;
          if (reason) failures.push({ where: b.label, error: reason });
          return !reason;
        });
        const made = newCodes.length - jobFailures.size;
        if (made) toast.success(`Created ${made} job${made === 1 ? '' : 's'} in Job Master for ${site?.siteCode}`);
      }
      for (let i = 0; i < toSend.length; i += CHUNK) {
        const batch = toSend.slice(i, i + CHUNK);
        const res = await fetch('/api/fin/site-petty-cash', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-actor-email': getCurrentUserEmail() },
          body: JSON.stringify({ entries: batch.map(b => b.entry), since, actor: getCurrentUserEmail() }),
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok || !json.success) throw new Error(json.error || `Import failed (${res.status})`);
        created += json.created;
        for (const r of json.results as { index: number; ok: boolean; duplicate?: boolean; error?: string }[]) {
          if (r.duplicate) skipped++;
          else if (!r.ok) failures.push({ where: batch[r.index].label, error: r.error || 'Not saved' });
        }
        warnings.push(...(json.warnings ?? []));
        setProgress(Math.min(i + CHUNK, toSend.length));
      }
    } catch (e: any) {
      failures.push({ where: 'Import stopped', error: `${e.message}. Rows after ${created} saved entries were not sent.` });
    } finally {
      setResult({ created, skipped, failures, warnings: [...new Set(warnings)] });
      setBusy(false);
      setStep('status');
      if (created) { toast.success(`Imported ${created} entries`); onImported(); }
    }
  };

  const canOpen = (s: Step) => s === 'upload' || (s === 'map' && sheets.length > 0) || (s === 'preview' && sheets.length > 0 && !mapMissing.length) || (s === 'status' && !!result);
  const sel = 'vc-input text-[12px] w-full';
  const th = 'text-left py-2 px-3 text-[#5a6878] font-semibold uppercase tracking-wider text-[9px] whitespace-nowrap';
  const panel = 'rounded-xl border border-[#252e3a] bg-[#0f1318]';

  return (
    <Dialog open={open} onOpenChange={o => { if (!o) close(); }}>
      <DialogContent aria-describedby={undefined} className="max-h-[92vh] overflow-y-auto border-[#252e3a] bg-[#161c24] text-[#e2e8f0] sm:max-w-6xl">
        <DialogTitle className="sr-only">Import site petty cash</DialogTitle>
        <div className="flex items-center gap-4">
          <button onClick={close} className="flex items-center gap-1.5 text-[13px] font-semibold text-[#8899aa] hover:text-[#e2e8f0]"><ArrowLeft size={15} /> Data Import</button>
          <div className="mx-auto flex gap-1">
            {STEPS.map(({ key, label, Icon }) => (
              <button key={key} onClick={() => canOpen(key) && !busy && setStep(key)} disabled={!canOpen(key) || busy}
                className={`flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-[12px] font-semibold ${step === key ? 'bg-[#f5a623]/15 text-[#f5a623]' : 'text-[#8899aa] hover:text-[#e2e8f0] disabled:opacity-40 disabled:hover:text-[#8899aa]'}`}>
                <Icon size={13} />{label}
              </button>
            ))}
          </div>
          <div className="w-[110px]" />
        </div>

        {step === 'upload' && (
          <div className="grid gap-5 lg:grid-cols-[1fr_300px]">
            <div>
              <div className="mb-4 text-center">
                <h3 className="text-[20px] font-bold text-[#e2e8f0]">Import Excel Spreadsheet</h3>
                <p className="mt-1 text-[12px] text-[#8899aa]">Upload a site cash book to begin the mapping process. We support .xlsx and .csv formats.</p>
              </div>
              <div
                onDragEnter={e => { e.preventDefault(); setDrag(true); }} onDragOver={e => { e.preventDefault(); setDrag(true); }}
                onDragLeave={e => { e.preventDefault(); setDrag(false); }}
                onDrop={e => { e.preventDefault(); setDrag(false); const f = e.dataTransfer.files?.[0]; if (f) loadFile(f); }}
                onClick={() => fileRef.current?.click()}
                className={`flex min-h-[300px] cursor-pointer flex-col items-center justify-center rounded-xl border p-10 text-center transition ${drag ? 'border-[#f5a623] bg-[#f5a623]/5' : 'border-[#252e3a] hover:border-[#f5a623]/50'}`}>
                <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-xl bg-[#f5a623]/15"><FileSpreadsheet size={26} className="text-[#f5a623]" /></div>
                <div className="text-[14px] font-semibold text-[#e2e8f0]">Drag and drop file here</div>
                <div className="mb-4 mt-1 text-[12px] text-[#8899aa]">or click to browse from your computer</div>
                <span className="vc-btn-primary flex items-center gap-1.5 px-5 py-2"><Upload size={14} /> Select File</span>
                {fileName && <div className="mt-4 text-[11px] text-[#8899aa]">Last read: {fileName}</div>}
              </div>
              <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv" className="hidden" onChange={e => { const f = e.target.files?.[0]; if (f) loadFile(f); }} />
            </div>
            <div className={`${panel} h-fit p-4`}>
              <div className="text-[13px] font-semibold text-[#e2e8f0]">Setup Guide</div>
              <p className="mt-1 text-[11px] text-[#8899aa]">Ensure your data is structured correctly to minimise errors during the mapping phase.</p>
              <button onClick={downloadTemplate} className="mt-3 flex w-full items-center justify-between rounded-lg border border-[#252e3a] px-3 py-2.5 text-[12px] font-semibold text-[#e2e8f0] hover:border-[#f5a623]/50">
                <span className="flex items-center gap-2"><FileSpreadsheet size={14} /> Download Template</span><Download size={14} />
              </button>
              <ul className="mt-4 space-y-2.5 text-[11px] text-[#8899aa]">
                {[
                  'Date, Description and an amount (Spent/Debit or Received/Credit) are required for every row',
                  'Column headers on one row; an "Opening Balance" line above them is fine',
                  'Monthly sheets in one workbook are read together; lookup sheets are skipped',
                  'Dates as Excel dates or dd.mm.yyyy',
                  'Job codes and expense heads that differ from the ERP are matched in the Map step',
                ].map(t => <li key={t} className="flex gap-2"><CheckCircle2 size={13} className="mt-0.5 shrink-0 text-[#22c55e]" />{t}</li>)}
              </ul>
            </div>
          </div>
        )}

        {step === 'map' && (
          <div className="space-y-4">
            <div>
              <h3 className="text-[16px] font-bold text-[#e2e8f0]">Map columns</h3>
              <p className="text-[12px] text-[#8899aa]">{fileName} · {rows.length} rows with an amount in {chosenSheets.length} of {sheets.length} sheet{sheets.length === 1 ? '' : 's'}</p>
            </div>
            {lookup && (() => {
              const odd = lookup.heads.filter(h => !matchHead(h.name) && !isReceiptHead(h.name));
              const keys = [lookup.site, ...lookup.siteCodes].map(k => k.toLowerCase()).filter(Boolean);
              const siteFound = sites.some(s => keys.includes(s.siteCode.toLowerCase()) || keys.includes(s.name.toLowerCase()));
              return (
                <div className={`${panel} space-y-1.5 p-4 text-[11px]`}>
                  <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[#e2e8f0]"><CheckCircle2 size={13} className="text-[#22c55e]" /> Using the &quot;{lookup.sheet}&quot; sheet as the master list</div>
                  <div className="text-[#8899aa]">
                    Site <span className="text-[#e2e8f0]">{lookup.site || '—'}</span>{lookup.siteCodes.length > 0 && <> · site code <span className="font-mono text-[#e2e8f0]">{lookup.siteCodes.join(', ')}</span></>}
                    {!siteFound && <span className="text-[#f5a623]"> — not in Site Master; choose the ERP site below</span>}
                  </div>
                  <div className="text-[#8899aa]">{lookup.jobs.length} job codes with details and PO · {lookup.heads.length} account types · modes {lookup.modes.join(', ') || '—'}</div>
                  {odd.length > 0 && <div className="text-[#f5a623]">Not ERP expense heads: {odd.map(h => `${h.name}${h.code ? ` (${h.code})` : ''}`).join(', ')}. Rows using them will ask for a head.</div>}
                </div>
              );
            })()}
            <div className="grid gap-4 lg:grid-cols-2">
              <div className={`${panel} space-y-3 p-4`}>
                <div>
                  <label className="mb-1 block text-[10px] font-semibold uppercase text-[#8899aa]">Import into site *</label>
                  <select value={siteId} onChange={e => chooseSite(e.target.value)} className={sel}>
                    <option value="">Select site</option>
                    <option value={NEW_SITE} disabled={!allSites}>+ Create new site in Master Setup › Sites{lookup?.siteCodes[0] ? ` (${lookup.siteCodes[0]} from ${lookup.sheet})` : ''}{allSites ? '' : ' — needs an all-sites Site Manager'}</option>
                    {sites.map(s => <option key={s.id} value={String(s.id)}>{s.siteCode} — {s.name}</option>)}
                  </select>
                  <p className="mt-1 text-[10px] text-[#5a6878]">Rows with a blank Site Code{lookup?.siteCodes[0] ? ` or ${lookup.siteCodes[0]}` : ''} go into this site. Job Code, PO No., Site Code and Job Details then come from Master Setup.</p>
                  {!allSites && lookup && !sites.some(s => lookupSiteCodes.has(s.siteCode.toLowerCase())) && <p className="mt-1 text-[10px] text-[#f5a623]">{lookup.siteCodes[0] || lookup.site} is not in Master Setup › Sites. Ask an Admin to add it there and make you its Site Manager, then import into it.</p>}
                  {creatingSite && (
                    <div className="mt-2 grid grid-cols-2 gap-2 rounded-lg border border-[#f5a623]/30 bg-[#f5a623]/5 p-3">
                      <div className="col-span-2 text-[10px] text-[#f5a623]">Created in Master Setup › Sites when you import, before its jobs and entries.</div>
                      <div><label className="mb-1 block text-[10px] font-semibold uppercase text-[#8899aa]">Site code *</label><input value={newSite.code} onChange={e => setNewSite({ ...newSite, code: e.target.value })} className={sel} /></div>
                      <div><label className="mb-1 block text-[10px] font-semibold uppercase text-[#8899aa]">Site name *</label><input value={newSite.name} onChange={e => setNewSite({ ...newSite, name: e.target.value })} className={sel} /></div>
                      <div className="col-span-2"><label className="mb-1 block text-[10px] font-semibold uppercase text-[#8899aa]">Customer (Clients) *</label>
                        <select value={newSite.customerId} onChange={e => setNewSite({ ...newSite, customerId: e.target.value })} className={sel}>
                          <option value="">{customers.length ? 'Select customer' : 'Loading customers…'}</option>
                          {customers.map(c => <option key={c.id} value={String(c.id)}>{c.name}</option>)}
                        </select></div>
                      <div><label className="mb-1 block text-[10px] font-semibold uppercase text-[#8899aa]">Start date *</label><input type="date" value={newSite.startDate} onChange={e => setNewSite({ ...newSite, startDate: e.target.value })} className={sel} /></div>
                      <div><label className="mb-1 block text-[10px] font-semibold uppercase text-[#8899aa]">End date *</label><input type="date" value={newSite.endDate} onChange={e => setNewSite({ ...newSite, endDate: e.target.value })} className={sel} /></div>
                    </div>
                  )}
                </div>
                <div>
                  <div className="mb-1 text-[10px] font-semibold uppercase text-[#8899aa]">Sheets</div>
                  <div className="space-y-1">
                    {sheets.map(s => {
                      const n = rows.filter(r => r.sheet === s.name).length;
                      return (
                        <label key={s.name} className="flex items-center gap-2 text-[12px]">
                          <input type="checkbox" checked={chosen.includes(s.name)} onChange={e => setChosen(e.target.checked ? sheets.filter(x => x.name === s.name || chosen.includes(x.name)).map(x => x.name) : chosen.filter(c => c !== s.name))} />
                          <span className="text-[#e2e8f0]">{s.name}</span>
                          <span className="text-[#5a6878]">{chosen.includes(s.name) ? `${n} rows` : 'skipped'}{s.opening !== null ? ` · opening ${inr(s.opening)}` : ''}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
                {blankModes > 0 && (
                  <div>
                    <label className="mb-1 block text-[10px] font-semibold uppercase text-[#8899aa]">{blankModes} row{blankModes === 1 ? ' has' : 's have'} no payment mode — record as</label>
                    <select value={blankMode} onChange={e => setBlankMode(e.target.value)} className={sel}>{PAYMENT_MODES.map(m => <option key={m}>{m}</option>)}</select>
                  </div>
                )}
              </div>

              <div className={panel}>
                <table className="w-full text-[11px]">
                  <thead><tr><th className={th}>ERP field</th><th className={th}>Column in your sheet</th><th className={th}>First value</th></tr></thead>
                  <tbody className="divide-y divide-[#1a2028]">
                    {FIELDS.map(f => {
                      const first = rows[0];
                      const sample = first ? String((first as unknown as Record<string, unknown>)[f.key] ?? '') : '';
                      return (
                        <tr key={f.key}>
                          <td className="px-3 py-1.5 text-[#e2e8f0]">{f.label}{f.required && <span className="text-[#f5a623]"> *</span>}</td>
                          <td className="px-3 py-1.5">
                            <select value={columns[f.key] ?? ''} onChange={e => setColumns({ ...columns, [f.key]: e.target.value || undefined } as ColumnMap)} className={sel}>
                              <option value="">— not used —</option>
                              {headers.map(h => <option key={h} value={h}>{h}</option>)}
                            </select>
                          </td>
                          <td className="max-w-[160px] truncate px-3 py-1.5 font-mono text-[#8899aa]" title={sample}>{columns[f.key as FieldKey] ? (f.key === 'date' ? first?.date ?? first?.rawDate : sample) || '—' : ''}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            {(sheetJobs.length > 0 || unknownHeads.length > 0) && (
              <div className="grid gap-4 lg:grid-cols-2">
                {sheetJobs.length > 0 && (
                  <div className={panel}>
                    <div className="border-b border-[#252e3a] px-4 py-2.5 text-[12px] font-semibold">Job codes <span className="font-normal text-[#5a6878]">— match each to an ERP job of {site?.siteCode ?? 'the site'}</span></div>
                    <table className="w-full text-[11px]">
                      <tbody className="divide-y divide-[#1a2028]">
                        {sheetJobs.map(([code, { n, details }]) => {
                          const existing = jobByCode.get(code.toLowerCase());
                          const elsewhere = existing && String(existing.siteId) !== siteId ? sites.find(s => s.id === existing.siteId)?.siteCode ?? 'another site' : null;
                          return (
                            <tr key={code}>
                              <td className="px-3 py-1.5">
                                <div className="font-mono text-[#e2e8f0]">{code}<span className="ml-2 font-sans text-[#5a6878]">{n ? `${n} rows` : 'in Validation, no rows yet'}</span></div>
                                {(details || lookupPo.get(code)) && <div className="text-[10px] text-[#5a6878]">{details}{lookupPo.get(code) ? ` · PO ${lookupPo.get(code)}` : ''}</div>}
                              </td>
                              <td className="w-[55%] px-3 py-1.5">
                                <select value={effectiveJobMap[code] ?? ''} onChange={e => setJobMap({ ...jobMap, [code]: e.target.value })} className={sel} disabled={!siteId}>
                                  <option value="">{siteId ? 'Select ERP job' : 'Choose the site first'}</option>
                                  {!existing && <option value={NEW_JOB}>+ Create new job {code} in Job Master</option>}
                                  {siteJobs.map(j => <option key={j.id} value={j.jobCode}>{j.jobCode}{j.description ? ` — ${j.description}` : ''}</option>)}
                                </select>
                                {effectiveJobMap[code] === NEW_JOB && <div className="mt-1 text-[10px] text-[#f5a623]">Created for {site?.siteCode} when you import{details ? `, as “${details}”` : ''}</div>}
                                {elsewhere && <div className="mt-1 text-[10px] text-[#ff3d3d]">This code is already a job at {elsewhere}; choose that site or another job.</div>}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
                {unknownHeads.length > 0 && (
                  <div className={panel}>
                    <div className="border-b border-[#252e3a] px-4 py-2.5 text-[12px] font-semibold">Expense heads <span className="font-normal text-[#5a6878]">— not recognised, choose the ERP head</span></div>
                    <table className="w-full text-[11px]">
                      <tbody className="divide-y divide-[#1a2028]">
                        {unknownHeads.map(([head, n]) => (
                          <tr key={head || '(blank)'}>
                            <td className="px-3 py-1.5 text-[#e2e8f0]">{head || '(blank)'}<span className="ml-2 text-[#5a6878]">{n} rows</span></td>
                            <td className="w-[55%] px-3 py-1.5">
                              <select value={headMap[head] ?? ''} onChange={e => setHeadMap({ ...headMap, [head]: e.target.value })} className={sel}>
                                <option value="">Select head</option>{EXPENSE_HEADS.map(h => <option key={h}>{h}</option>)}
                              </select>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {step === 'preview' && (
          <div className="space-y-4">
            <div>
              <h3 className="text-[16px] font-bold text-[#e2e8f0]">Preview</h3>
              <p className="text-[12px] text-[#8899aa]">Into {site ? `${site.siteCode} — ${site.name}` : 'the chosen site'}. Each entry gets a new ERP voucher number.</p>
            </div>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              {[['Ready', String(ready.length)], ['Need attention', String(built.length - ready.length)], ['Received', inr(totalIn)], ['Spent', inr(totalOut)]].map(([k, v]) => (
                <div key={k} className={`${panel} px-4 py-3`}><div className="text-[10px] font-semibold uppercase tracking-wider text-[#8899aa]">{k}</div><div className={`mt-1 font-mono text-[18px] font-bold ${k === 'Need attention' && v !== '0' ? 'text-[#ff3d3d]' : 'text-[#e2e8f0]'}`}>{v}</div></div>
              ))}
            </div>
            {openingAmount > 0 && (
              <label className="flex items-center gap-2 text-[12px] text-[#e2e8f0]">
                <input type="checkbox" checked={addOpening} onChange={e => setAddOpening(e.target.checked)} />
                Add {openingSheet.name}&apos;s opening balance of {inr(openingAmount)} as the first receipt
              </label>
            )}
            {mismatches.length > 0 && (
              <div className="rounded-xl border border-[#f5a623]/30 bg-[#f5a623]/5 p-3 text-[11px] text-[#f5a623]">
                <div className="mb-1 flex items-center gap-1.5 font-semibold"><AlertTriangle size={13} /> Opening balances in the sheet don&apos;t follow on</div>
                {mismatches.map(m => <div key={m.sheet}>{m.sheet} says {inr(m.stated)}, but the previous sheet closes at {inr(m.expected)}. The ERP keeps its own running balance from the rows.</div>)}
              </div>
            )}
            <div className={`${panel} max-h-[380px] overflow-auto`}>
              <table className="w-full min-w-max text-[11px]">
                <thead className="sticky top-0 bg-[#0f1318]"><tr>{['Row', 'Voucher (auto)', 'Date', 'Head', 'Job', 'PO / WO No', 'Mode', 'Description'].map(h => <th key={h} className={th}>{h}</th>)}<th className={`${th} text-right`}>Received</th><th className={`${th} text-right`}>Spent</th><th className={th}>Status</th></tr></thead>
                <tbody className="divide-y divide-[#1a2028]">
                  {[...built].sort((a, b) => Number(!a.issue) - Number(!b.issue)).slice(0, 300).map(b => (
                    <tr key={b.label}>
                      <td className="whitespace-nowrap px-3 py-1.5 text-[#5a6878]">{b.label}</td>
                      <td className="whitespace-nowrap px-3 py-1.5 font-mono text-[#5a6878]">{b.issue ? '—' : `SPC/${sites.find(s => s.id === b.entry.siteId)?.siteCode ?? ''}/${String(b.entry.date ?? '').slice(0, 4)}/####`}</td>
                      <td className="whitespace-nowrap px-3 py-1.5 font-mono text-[#8899aa]">{String(b.entry.date ?? b.row?.rawDate ?? '')}</td>
                      <td className="whitespace-nowrap px-3 py-1.5 text-[#e2e8f0]">{String(b.entry.category || b.row?.head || '')}</td>
                      <td className="whitespace-nowrap px-3 py-1.5 font-mono text-[#8899aa]">{String(b.entry.jobCode ?? b.row?.job ?? '')}</td>
                      <td className="whitespace-nowrap px-3 py-1.5 font-mono text-[#8899aa]">{String(b.entry.referenceNo ?? '')}</td>
                      <td className="px-3 py-1.5 text-[#8899aa]">{String(b.entry.paymentMode)}</td>
                      <td className="max-w-[240px] truncate px-3 py-1.5 text-[#e2e8f0]" title={String(b.entry.description)}>{String(b.entry.description)}</td>
                      <td className="px-3 py-1.5 text-right font-mono text-[#e2e8f0]">{b.entry.type === RECEIVED ? inr(Number(b.entry.amount)) : ''}</td>
                      <td className="px-3 py-1.5 text-right font-mono text-[#e2e8f0]">{b.entry.type === SPENT ? inr(Number(b.entry.amount)) : ''}</td>
                      <td className={`whitespace-nowrap px-3 py-1.5 ${b.issue ? 'text-[#ff3d3d]' : 'text-[#22c55e]'}`}>{b.issue ?? 'Ready'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {built.length > 300 && <p className="text-[11px] text-[#5a6878]">Showing 300 of {built.length} rows; rows that need attention are listed first.</p>}
            {busy && <div className="text-[12px] text-[#8899aa]">Imported {progress} of {ready.length}…</div>}
          </div>
        )}

        {step === 'status' && result && (
          <div className="space-y-4">
            <h3 className="text-[16px] font-bold text-[#e2e8f0]">Import results</h3>
            <div className="grid grid-cols-3 gap-3">
              <div className={`${panel} p-4 text-center`}><div className="text-[30px] font-bold text-[#22c55e]">{result.created}</div><div className="text-[11px] uppercase tracking-wider text-[#8899aa]">Entries imported</div></div>
              <div className={`${panel} p-4 text-center`}><div className="text-[30px] font-bold text-[#8899aa]">{result.skipped}</div><div className="text-[11px] uppercase tracking-wider text-[#8899aa]">Already in cash book (skipped)</div></div>
              <div className={`${panel} p-4 text-center`}><div className={`text-[30px] font-bold ${result.failures.length ? 'text-[#ff3d3d]' : 'text-[#8899aa]'}`}>{result.failures.length}</div><div className="text-[11px] uppercase tracking-wider text-[#8899aa]">Rows not imported</div></div>
            </div>
            {result.warnings.map(w => <div key={w} className="rounded-xl border border-[#f5a623]/30 bg-[#f5a623]/5 p-3 text-[11px] text-[#f5a623]">{w}</div>)}
            {result.failures.length > 0 && (
              <div className={`${panel} max-h-[300px] overflow-auto p-3 text-[11px]`}>
                {result.failures.map((f, i) => <div key={i} className="py-0.5"><span className="text-[#8899aa]">{f.where}:</span> <span className="text-[#ff3d3d]">{f.error}</span></div>)}
              </div>
            )}
          </div>
        )}

        <div className="mt-2 flex justify-end gap-2 border-t border-[#252e3a] pt-4">
          {step === 'map' && <>
            <button onClick={() => setStep('upload')} className="vc-btn-ghost">Back</button>
            <button onClick={() => setStep('preview')} disabled={mapMissing.length > 0} title={mapMissing.length ? `To continue: ${mapMissing.join(', ')}` : ''} className="vc-btn-primary disabled:opacity-50">Next: Preview</button>
          </>}
          {step === 'preview' && <>
            <button onClick={() => setStep('map')} disabled={busy} className="vc-btn-ghost">Back</button>
            <button onClick={runImport} disabled={busy || !ready.length} className="vc-btn-primary flex items-center gap-1.5 disabled:opacity-50">
              {busy && <Loader2 size={13} className="animate-spin" />}{busy ? `Importing ${progress}/${ready.length}` : `Import ${ready.length} entries`}
            </button>
          </>}
          {step === 'status' && <>
            <button onClick={reset} className="vc-btn-ghost">Import another file</button>
            <button onClick={close} className="vc-btn-primary">Done</button>
          </>}
          {step === 'upload' && <button onClick={close} className="vc-btn-ghost">Cancel</button>}
        </div>
        {step === 'map' && mapMissing.length > 0 && <p className="-mt-2 text-right text-[11px] text-[#f5a623]">To continue: {mapMissing.join(', ')}</p>}
      </DialogContent>
    </Dialog>
  );
}
