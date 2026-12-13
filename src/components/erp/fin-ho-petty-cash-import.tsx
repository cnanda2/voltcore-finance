'use client';
import { useMemo, useRef, useState } from 'react';
import { ArrowLeft, Upload, FileSpreadsheet, Download, CheckCircle2, AlertTriangle, Loader2, ArrowLeftRight, Eye, ListChecks } from 'lucide-react';
import { toast } from 'sonner';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { getCurrentUserEmail } from '@/lib/current-user';
import { HO_MODES, DEBIT, CREDIT } from '@/lib/ho-petty-cash';
import {
  HO_FIELDS, readHoWorkbook, guessHoColumns, extractHoRows, hoOpeningMismatches, generateHoExcelFile,
  type HoSheet, type HoColumnMap, type HoFieldKey, type HoSheetRow,
} from '@/lib/ho-petty-cash-excel';

type Step = 'upload' | 'map' | 'preview' | 'status';
interface Job { id: number; jobCode: string; description?: string | null; po?: { poNo: string } | null }
interface Built { row: HoSheetRow | null; label: string; issue: string | null; entry: Record<string, unknown> }
interface Failure { where: string; error: string }

const STEPS: { key: Step; label: string; Icon: typeof Upload }[] = [
  { key: 'upload', label: 'Upload', Icon: Upload },
  { key: 'map', label: 'Map', Icon: ArrowLeftRight },
  { key: 'preview', label: 'Preview', Icon: Eye },
  { key: 'status', label: 'Status', Icon: ListChecks },
];
const CHUNK = 400;

const inr = (n: number) => '₹' + (n ?? 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });

export default function HoPettyCashImport({ open, onClose, onImported, jobs }: {
  open: boolean; onClose: () => void; onImported: () => void; jobs: Job[];
}) {
  const [step, setStep] = useState<Step>('upload');
  const [fileName, setFileName] = useState('');
  const [sheets, setSheets] = useState<HoSheet[]>([]);
  const [chosen, setChosen] = useState<string[]>([]);
  const [columns, setColumns] = useState<HoColumnMap>({});
  const [blankMode, setBlankMode] = useState('CASH');
  const [drag, setDrag] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [result, setResult] = useState<{ created: number; skipped: number; failures: Failure[] } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const reset = () => {
    setStep('upload'); setFileName(''); setSheets([]); setChosen([]); setColumns({});
    setBlankMode('CASH'); setBusy(false); setProgress(0); setResult(null);
  };
  const close = () => { if (busy) return; reset(); onClose(); };

  const chosenSheets = useMemo(() => sheets.filter(s => chosen.includes(s.name)), [sheets, chosen]);
  const headers = useMemo(() => [...new Set(chosenSheets.flatMap(s => s.headers.filter(Boolean)))], [chosenSheets]);
  const rows = useMemo(() => extractHoRows(chosenSheets, columns), [chosenSheets, columns]);
  const mismatches = useMemo(() => hoOpeningMismatches(chosenSheets, rows), [chosenSheets, rows]);
  const jobMaster = useMemo(() => new Map(jobs.map(j => [j.jobCode, { poNo: j.po?.poNo || '', details: j.description || '' }])), [jobs]);
  const unknownJobs = useMemo(
    () => [...new Set(rows.map(r => r.jobCode).filter(c => c && !jobMaster.has(c)))],
    [rows, jobMaster],
  );

  const built: Built[] = useMemo(() => rows.map(r => {
    const isReceipt = r.credit > 0 && !r.debit;
    const label = `${r.sheet} · row ${r.rowNo}`;
    let issue: string | null = null;
    if (r.debit && r.credit) issue = 'Has both a Debit and a Credit amount';
    else if (!r.date) issue = r.rawDate ? `Date "${r.rawDate}" not recognised` : 'No date';
    else if (!r.accountType) issue = 'No account type';
    else if (!r.description) issue = 'No description';
    return {
      row: r, label, issue,
      entry: {
        date: r.date, type: isReceipt ? CREDIT : DEBIT, amount: isReceipt ? r.credit : r.debit,
        accountType: r.accountType, category: r.category || 'HO', site: r.site || 'OFFICE',
        mode: r.mode || blankMode, description: r.description,
        jobCode: r.jobCode || undefined,
        referenceNo: ((r.jobCode ? jobMaster.get(r.jobCode)?.poNo : '') || r.referenceNo) || undefined,
        remarks: r.remarks || undefined,
      },
    };
  }), [rows, blankMode, jobMaster]);

  const ready = built.filter(b => !b.issue);
  const totalIn = ready.filter(b => b.entry.type === CREDIT).reduce((t, b) => t + Number(b.entry.amount), 0);
  const totalOut = ready.filter(b => b.entry.type === DEBIT).reduce((t, b) => t + Number(b.entry.amount), 0);
  const blankModes = rows.filter(r => !r.mode).length;
  const mapMissing = [
    !columns.date && 'map the Date column',
    !columns.description && 'map the Description column',
    !columns.accountType && 'map the Account type column',
    !columns.debit && !columns.credit && 'map a Debit or Credit column',
  ].filter(Boolean) as string[];

  const loadFile = async (file: File) => {
    if (!/\.(xlsx|xls|csv)$/i.test(file.name)) { toast.error('Choose an .xlsx, .xls or .csv file'); return; }
    try {
      const found = await readHoWorkbook(file);
      if (!found.length) { toast.error('No sheet with a Date column and a Debit/Credit column was found'); return; }
      setFileName(file.name);
      setSheets(found);
      setChosen(found.map(s => s.name));
      setColumns(guessHoColumns(found[0].headers));
      setStep('map');
    } catch (e: any) {
      toast.error(`Could not read the file: ${e.message || 'unknown error'}`);
    } finally {
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const downloadTemplate = async () => {
    try {
      await generateHoExcelFile([{
        date: new Date().toLocaleDateString('en-CA'), voucherNo: '', category: 'HO', site: 'OFFICE',
        accountType: 'FUEL EXPENSES', mode: 'CASH', description: 'Diesel for office vehicle', debit: 1000, credit: 0, balance: 0, remarks: '',
      }], 'ho-petty-cash-import-template.xlsx');
    } catch {
      toast.error('Could not create the template');
    }
  };

  const runImport = async () => {
    if (!ready.length) { toast.error('No rows are ready to import'); return; }
    setBusy(true); setProgress(0);
    const failures: Failure[] = built.filter(b => b.issue).map(b => ({ where: b.label, error: b.issue! }));
    let created = 0;
    let skipped = 0;
    const since = new Date().toISOString();
    try {
      for (let i = 0; i < ready.length; i += CHUNK) {
        const batch = ready.slice(i, i + CHUNK);
        const res = await fetch('/api/fin/ho-petty-cash', {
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
        setProgress(Math.min(i + CHUNK, ready.length));
      }
    } catch (e: any) {
      failures.push({ where: 'Import stopped', error: `${e.message}. Rows after ${created} saved entries were not sent.` });
    } finally {
      setResult({ created, skipped, failures });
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
        <DialogTitle className="sr-only">Import HO petty cash</DialogTitle>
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
                <p className="mt-1 text-[12px] text-[#8899aa]">Upload a HO petty-cash workbook to begin the mapping process. We support .xlsx and .csv formats.</p>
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
              <p className="mt-1 text-[11px] text-[#8899aa]">The Ho Expenses Personal 24-25 (All Month) layout is read as-is — one sheet per month, with an Opening Balance line above the header.</p>
              <button onClick={downloadTemplate} className="mt-3 flex w-full items-center justify-between rounded-lg border border-[#252e3a] px-3 py-2.5 text-[12px] font-semibold text-[#e2e8f0] hover:border-[#f5a623]/50">
                <span className="flex items-center gap-2"><FileSpreadsheet size={14} /> Download Template</span><Download size={14} />
              </button>
              <ul className="mt-4 space-y-2.5 text-[11px] text-[#8899aa]">
                {[
                  'Columns: SL. No., Date, Category, Site, Account type, MODE, Description, Debit, Credit, Balance, Remark\'s',
                  'Date, Description, Account type and a Debit or Credit amount are required on every row',
                  'Monthly sheets in one workbook are read together; lookup and pivot sheets are skipped',
                  'Dates as Excel dates or dd.mm.yyyy',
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
            <div className="grid gap-4 lg:grid-cols-2">
              <div className={`${panel} space-y-3 p-4`}>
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
                    <label className="mb-1 block text-[10px] font-semibold uppercase text-[#8899aa]">{blankModes} row{blankModes === 1 ? ' has' : 's have'} no mode — record as</label>
                    <select value={blankMode} onChange={e => setBlankMode(e.target.value)} className={sel}>{HO_MODES.map(m => <option key={m}>{m}</option>)}</select>
                  </div>
                )}
                {unknownJobs.length > 0 && (
                  <p className="text-[10px] text-[#f5a623]">Not in Job Master: {unknownJobs.slice(0, 6).join(', ')}{unknownJobs.length > 6 ? ` +${unknownJobs.length - 6}` : ''}. Their PO is taken from the sheet; add them in Master Setup › Jobs to sync.</p>
                )}
                <p className="text-[10px] text-[#5a6878]">Each row becomes a FinPettyCash entry tagged HO Book, with a new HPC voucher number. Job Code and PO Number come from Job Master when the code is known, otherwise from the sheet. Re-importing the same file skips rows already in the book.</p>
              </div>

              <div className={panel}>
                <table className="w-full text-[11px]">
                  <thead><tr><th className={th}>ERP field</th><th className={th}>Column in your sheet</th><th className={th}>First value</th></tr></thead>
                  <tbody className="divide-y divide-[#1a2028]">
                    {HO_FIELDS.map(f => {
                      const first = rows[0];
                      const sample = first ? String((first as unknown as Record<string, unknown>)[f.key] ?? '') : '';
                      return (
                        <tr key={f.key}>
                          <td className="px-3 py-1.5 text-[#e2e8f0]">{f.label}{f.required && <span className="text-[#f5a623]"> *</span>}</td>
                          <td className="px-3 py-1.5">
                            <select value={columns[f.key] ?? ''} onChange={e => setColumns({ ...columns, [f.key]: e.target.value || undefined } as HoColumnMap)} className={sel}>
                              <option value="">— not used —</option>
                              {headers.map(h => <option key={h} value={h}>{h}</option>)}
                            </select>
                          </td>
                          <td className="max-w-[160px] truncate px-3 py-1.5 font-mono text-[#8899aa]" title={sample}>{columns[f.key as HoFieldKey] ? (f.key === 'date' ? first?.date ?? first?.rawDate : sample) || '—' : ''}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {step === 'preview' && (
          <div className="space-y-4">
            <div>
              <h3 className="text-[16px] font-bold text-[#e2e8f0]">Preview</h3>
              <p className="text-[12px] text-[#8899aa]">Each entry gets a new HPC voucher number and joins the HO cash book.</p>
            </div>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              {[['Ready', String(ready.length)], ['Need attention', String(built.length - ready.length)], ['Received', inr(totalIn)], ['Paid out', inr(totalOut)]].map(([k, v]) => (
                <div key={k} className={`${panel} px-4 py-3`}><div className="text-[10px] font-semibold uppercase tracking-wider text-[#8899aa]">{k}</div><div className={`mt-1 font-mono text-[18px] font-bold ${k === 'Need attention' && v !== '0' ? 'text-[#ff3d3d]' : 'text-[#e2e8f0]'}`}>{v}</div></div>
              ))}
            </div>
            {mismatches.length > 0 && (
              <div className="rounded-xl border border-[#f5a623]/30 bg-[#f5a623]/5 p-3 text-[11px] text-[#f5a623]">
                <div className="mb-1 flex items-center gap-1.5 font-semibold"><AlertTriangle size={13} /> Opening balances in the sheet don&apos;t follow on</div>
                {mismatches.map(m => <div key={m.sheet}>{m.sheet} says {inr(m.stated)}, but the previous sheet closes at {inr(m.expected)}. The ERP keeps its own running balance from the rows.</div>)}
              </div>
            )}
            <div className={`${panel} max-h-[380px] overflow-auto`}>
              <table className="w-full min-w-max text-[11px]">
                <thead className="sticky top-0 bg-[#0f1318]"><tr>{['Row', 'Voucher (auto)', 'Date', 'Category', 'Site', 'Job Code', 'PO No', 'Account Type', 'Mode', 'Description'].map(h => <th key={h} className={th}>{h}</th>)}<th className={`${th} text-right`}>Debit</th><th className={`${th} text-right`}>Credit</th><th className={th}>Status</th></tr></thead>
                <tbody className="divide-y divide-[#1a2028]">
                  {[...built].sort((a, b) => Number(!a.issue) - Number(!b.issue)).slice(0, 300).map(b => (
                    <tr key={b.label}>
                      <td className="whitespace-nowrap px-3 py-1.5 text-[#5a6878]">{b.label}</td>
                      <td className="whitespace-nowrap px-3 py-1.5 font-mono text-[#5a6878]">{b.issue ? '—' : `HPC/${String(b.entry.date ?? '').slice(0, 4)}/#####`}</td>
                      <td className="whitespace-nowrap px-3 py-1.5 font-mono text-[#8899aa]">{String(b.entry.date ?? b.row?.rawDate ?? '')}</td>
                      <td className="whitespace-nowrap px-3 py-1.5 text-[#e2e8f0]">{String(b.entry.category ?? '')}</td>
                      <td className="whitespace-nowrap px-3 py-1.5 text-[#8899aa]">{String(b.entry.site ?? '')}</td>
                      <td className="whitespace-nowrap px-3 py-1.5 font-mono text-[#8899aa]" title={b.row?.jobCode ? jobMaster.get(b.row.jobCode)?.details : ''}>{String(b.entry.jobCode ?? '') || '—'}</td>
                      <td className="whitespace-nowrap px-3 py-1.5 font-mono text-[#8899aa]">{String(b.entry.referenceNo ?? '') || '—'}</td>
                      <td className="whitespace-nowrap px-3 py-1.5 text-[#e2e8f0]">{String(b.entry.accountType ?? '')}</td>
                      <td className="px-3 py-1.5 text-[#8899aa]">{String(b.entry.mode)}</td>
                      <td className="max-w-[240px] truncate px-3 py-1.5 text-[#e2e8f0]" title={String(b.entry.description)}>{String(b.entry.description)}</td>
                      <td className="px-3 py-1.5 text-right font-mono text-[#ff8a65]">{b.entry.type === DEBIT ? inr(Number(b.entry.amount)) : ''}</td>
                      <td className="px-3 py-1.5 text-right font-mono text-[#4ade80]">{b.entry.type === CREDIT ? inr(Number(b.entry.amount)) : ''}</td>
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
