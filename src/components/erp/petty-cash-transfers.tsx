'use client';
/**
 * HO → site fund allocations (FinCashTransfer).
 *   HoFundAllocations       HO's "Fund Allocations" tab: allocate, list, cancel, export.
 *   SitePendingAllocations  the site's "Pending from Head Office" panel: accept or reject.
 * Nothing is posted to either cash book until the site accepts.
 */
import { useState, useEffect, useCallback, useMemo } from 'react';
import { Send, Plus, Loader2, Download, FileText, Check, X, Ban, Truck } from 'lucide-react';
import { toast } from 'sonner';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { getCurrentUserEmail } from '@/lib/current-user';
import { checkAmount, checkDate, checkText, TEXT_MAX } from '@/lib/field-rules';
import { FieldError, fieldBorderError } from '@/components/ui/field-error';
import { downloadExcel, downloadPDF } from './report-utils';
import { HO_MODES } from '@/lib/ho-petty-cash';
import { day, inRange, type DayRange } from './petty-cash-period';

export interface Transfer {
  id: number; transferNo: string; date: string; amount: number; paymentMode: string; status: string; note: string | null;
  createdBy: string | null; decidedBy: string | null; decidedAt: string | null; rejectReason: string | null; createdAt: string;
  bookId: number; bookName: string; siteId: number | null; siteCode: string | null; siteName: string | null; hoSite: string | null;
  hoVoucherNo: string | null; siteVoucherNo: string | null;
  waitingFor?: string[]; // HO only: who can accept a pending allocation
}
export interface TransferBook { id: number; code: string; name: string; siteCode: string; siteName: string; hoSite: string | null; managers: string[] }

export const PENDING = 'Pending';
const STATUSES = ['Pending', 'Accepted', 'Rejected', 'Cancelled'] as const;
const STATUS_TONE: Record<string, string> = {
  Pending: 'bg-[#f5a623]/15 text-[#f5a623]', Accepted: 'bg-[#4ade80]/15 text-[#4ade80]',
  Rejected: 'bg-[#ff3d3d]/15 text-[#ff3d3d]', Cancelled: 'bg-[#252e3a] text-[#8899aa]',
};

const inr = (n: number) => '₹' + (n ?? 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const rs = (n: number) => 'Rs. ' + (n ?? 0).toLocaleString('en-IN', { maximumFractionDigits: 2 }); // jsPDF's fonts have no ₹
const todayStr = () => new Date().toLocaleDateString('en-CA');
const when = (v: string | null) => (v ? new Date(v).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '');

async function call(method: string, body?: unknown, query = '') {
  const res = await fetch(`/api/fin/cash-transfers${query}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'x-actor-email': getCurrentUserEmail() },
    body: body === undefined ? undefined : JSON.stringify({ ...(body as object), actor: getCurrentUserEmail() }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.success) throw new Error(json.error || `Request failed (${res.status})`);
  return json;
}

/** Allocations the user may see, plus (for HO) the site books to allocate to. */
export function useCashTransfers() {
  const [transfers, setTransfers] = useState<Transfer[]>([]);
  const [books, setBooks] = useState<TransferBook[]>([]);
  const [canAllocate, setCanAllocate] = useState(false);
  const [decideSites, setDecideSites] = useState<'all' | string[]>([]);
  const apply = useCallback((json: any) => {
    setTransfers(json.data || []);
    setBooks(json.books || []);
    setCanAllocate(!!json.canAllocate);
    setDecideSites(json.decideSites === 'all' ? 'all' : Array.isArray(json.decideSites) ? json.decideSites : []);
  }, []);
  const failed = useCallback((e: any) => {
    setTransfers([]);
    setBooks([]);
    // A login without petty cash access simply has no allocations to show.
    if (!/access/i.test(e?.message || '')) toast.error(e?.message || 'Could not load fund allocations');
  }, []);
  const reload = useCallback(() => call('GET').then(apply, failed), [apply, failed]);
  useEffect(() => {
    let live = true;
    call('GET').then(j => { if (live) apply(j); }, e => { if (live) failed(e); });
    return () => { live = false; };
  }, [apply, failed]);
  const canDecide = useCallback((siteCode: string | null) => decideSites === 'all' || (!!siteCode && decideSites.includes(siteCode)), [decideSites]);
  return { transfers, books, canAllocate, canDecide, reload };
}

function StatusBadge({ status }: { status: string }) {
  return <span className={`vc-badge ${STATUS_TONE[status] ?? 'bg-[#252e3a] text-[#8899aa]'}`}>{status}</span>;
}

interface AllocForm { bookId: string; amount: string; date: string; paymentMode: string; note: string }

export function HoFundAllocations({ transfers, books, canAllocate, range, periodName, reload, onPosted }: {
  transfers: Transfer[]; books: TransferBook[]; canAllocate: boolean; range: DayRange; periodName: string;
  reload: () => Promise<void>; onPosted?: () => void;
}) {
  const [status, setStatus] = useState<string>('all');
  const [form, setForm] = useState<AllocForm | null>(null);
  const [nextNo, setNextNo] = useState('');
  const [busy, setBusy] = useState(false);
  const [submitted, setSubmitted] = useState(false);

  const inPeriod = useMemo(() => transfers.filter(t => inRange(t.date, range)), [transfers, range]);
  const rows = useMemo(() => inPeriod.filter(t => status === 'all' || t.status === status), [inPeriod, status]);
  const sum = (s: string) => inPeriod.filter(t => t.status === s).reduce((n, t) => n + t.amount, 0);
  const count = (s: string) => inPeriod.filter(t => t.status === s).length;

  // The transfer number the allocation will get; shown as soon as the form opens and kept up to date with the date.
  const formDate = form?.date;
  useEffect(() => {
    if (!formDate) return;
    let live = true;
    call('GET', undefined, `?nextVoucher=${encodeURIComponent(formDate)}`).then(j => { if (live) setNextNo(j.voucherNo || ''); }).catch(() => { if (live) setNextNo(''); });
    return () => { live = false; };
  }, [formDate]);

  const errors = form ? {
    bookId: form.bookId ? undefined : 'Choose the site cash book',
    amount: checkAmount(form.amount),
    date: checkDate(form.date),
    note: checkText(form.note, { max: TEXT_MAX.remarks }),
  } : {};
  const err = (k: keyof AllocForm) => (submitted ? (errors as Record<string, string | undefined>)[k] : undefined);

  const save = async () => {
    if (!form) return;
    setSubmitted(true);
    if (Object.values(errors).some(Boolean)) { toast.error('Check the highlighted fields'); return; }
    setBusy(true);
    try {
      const res = await call('POST', { bookId: Number(form.bookId), amount: Number(form.amount), date: form.date, paymentMode: form.paymentMode, note: form.note });
      toast.success(`Allocation ${res.data.transferNo} sent to ${res.data.siteCode} — waiting for the site to accept`);
      setForm(null);
      await reload();
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  };

  const cancel = async (t: Transfer) => {
    if (!window.confirm(`Cancel allocation ${t.transferNo} of ${inr(t.amount)} to ${t.siteCode}?`)) return;
    try {
      await call('PATCH', { id: t.id, action: 'cancel' });
      toast.success(`Allocation ${t.transferNo} cancelled`);
      await reload();
      onPosted?.();
    } catch (e: any) {
      toast.error(e.message);
    }
  };

  const headers = ['Transfer No', 'Date', 'Site', 'Cash book', 'Amount', 'Mode', 'Status', 'Note', 'Decided by', 'Decided at', 'Reject reason', 'HO voucher', 'Site voucher'];
  const asRow = (t: Transfer, money: (n: number) => string | number) => [
    t.transferNo, day(t.date), t.siteCode ?? '', t.bookName, money(t.amount), t.paymentMode, t.status, t.note ?? '',
    t.decidedBy ?? '', when(t.decidedAt), t.rejectReason ?? '', t.hoVoucherNo ?? '', t.siteVoucherNo ?? '',
  ];
  const fileBase = `fund-allocations-${status === 'all' ? 'all' : status.toLowerCase()}`;
  const exportExcel = () => (rows.length ? downloadExcel(rows.map(t => asRow(t, n => n)), headers, `${fileBase}.xlsx`, 'Fund Allocations', { statusColumn: 7, numericColumns: [5] }) : toast.error('Nothing to export'));
  const exportPdf = () => (rows.length ? downloadPDF(rows.map(t => asRow(t, rs)), headers, `${fileBase}.pdf`, `Fund Allocations · ${periodName}${status === 'all' ? '' : ` · ${status}`}`) : toast.error('Nothing to export'));

  const sel = 'bg-[#0f1318] border border-[#252e3a] rounded-lg px-2.5 py-1.5 text-[11px] text-[#e2e8f0] focus:border-[#f5a623] focus:outline-none';
  const inp = 'vc-input text-[12px] w-full';
  const lbl = 'block text-[10px] font-semibold text-[#8899aa] uppercase mb-1';
  const th = 'text-left py-2 px-3 text-[#5a6878] font-semibold uppercase tracking-wider text-[9px] whitespace-nowrap';

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[['In transit (pending)', sum('Pending'), count('Pending'), 'Not yet in either balance'], ['Accepted', sum('Accepted'), count('Accepted'), 'Posted to HO and site books'], ['Rejected', sum('Rejected'), count('Rejected'), 'Nothing posted'], ['Cancelled', sum('Cancelled'), count('Cancelled'), 'Withdrawn by HO']].map(([label, value, n, note]) => (
          <div key={label as string} className="vc-panel px-4 py-3">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-[#8899aa]">{label}</div>
            <div className="mt-1 font-mono text-[20px] font-bold text-[#e2e8f0]">{inr(value as number)}</div>
            <div className="mt-0.5 text-[10px] text-[#5a6878]">{n} allocation{n === 1 ? '' : 's'} · {note}</div>
          </div>
        ))}
      </div>

      <div className="vc-panel">
        <div className="vc-panel-header flex-wrap">
          <Send size={15} className="text-[#f5a623]" />
          <span className="text-[12px] font-semibold text-[#e2e8f0]">Fund Allocations · {periodName}</span>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <div className="flex rounded-lg border border-[#252e3a] p-0.5">
              {['all', ...STATUSES].map(s => (
                <button key={s} onClick={() => setStatus(s)} className={`rounded-md px-2.5 py-1 text-[11px] ${status === s ? 'bg-[#f5a623]/15 text-[#f5a623]' : 'text-[#8899aa] hover:text-[#e2e8f0]'}`}>{s === 'all' ? 'All' : s}</button>
              ))}
            </div>
            <button onClick={exportExcel} className="vc-btn-ghost flex items-center gap-1.5"><Download size={13} /> Excel</button>
            <button onClick={exportPdf} className="vc-btn-ghost flex items-center gap-1.5"><FileText size={13} /> PDF</button>
            {canAllocate && <button onClick={() => { setSubmitted(false); setNextNo(''); setForm({ bookId: books.length === 1 ? String(books[0].id) : '', amount: '', date: todayStr(), paymentMode: 'CASH', note: '' }); }} className="vc-btn-primary flex items-center gap-1.5"><Plus size={13} /> New allocation</button>}
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-max text-[11px]">
            <thead><tr className="bg-[#0f1318]">
              {['Transfer No', 'Date', 'Site', 'Amount', 'Status', 'Note', 'Decided', 'Vouchers', ''].map(h => <th key={h} className={`${th} ${h === 'Amount' ? 'text-right' : ''}`}>{h}</th>)}
            </tr></thead>
            <tbody className="divide-y divide-[#1a2028]">
              {rows.map(t => (
                <tr key={t.id} className="hover:bg-[#141920]">
                  <td className="whitespace-nowrap px-3 py-2 font-mono text-[#f5a623]">{t.transferNo}</td>
                  <td className="whitespace-nowrap px-3 py-2 font-mono text-[#8899aa]">{day(t.date)}</td>
                  <td className="whitespace-nowrap px-3 py-2 text-[#e2e8f0]" title={t.bookName}>{t.siteCode} — {t.bookName.replace(/ cash book$/i, '') || t.siteName}</td>
                  <td className="whitespace-nowrap px-3 py-2 text-right font-mono text-[#e2e8f0]">{inr(t.amount)}</td>
                  <td className="px-3 py-2"><StatusBadge status={t.status} /></td>
                  <td className="max-w-[240px] truncate px-3 py-2 text-[#8899aa]" title={t.rejectReason ? `Rejected: ${t.rejectReason}` : t.note ?? ''}>
                    {t.rejectReason ? <span className="text-[#ff8a65]">Rejected: {t.rejectReason}</span> : t.note || ''}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-[#8899aa]">{t.decidedAt ? <>{t.decidedBy}<div className="text-[10px] text-[#5a6878]">{when(t.decidedAt)}</div></> : t.status === PENDING && t.waitingFor ? (
                    t.waitingFor.length
                      ? <span className="text-[10px]" title={t.waitingFor.join(', ')}>Waiting for {t.siteCode} Site Manager<div className="max-w-[220px] truncate text-[#5a6878]">{t.waitingFor.join(', ')}</div></span>
                      : <span className="text-[10px] text-[#ff8a65]">Nobody at {t.siteCode} can accept — cancel it</span>
                  ) : '—'}</td>
                  <td className="whitespace-nowrap px-3 py-2 font-mono text-[10px] text-[#8899aa]">{t.hoVoucherNo ? <>{t.hoVoucherNo}<div>{t.siteVoucherNo}</div></> : '—'}</td>
                  <td className="px-3 py-2">{canAllocate && t.status === PENDING && (
                    <button onClick={() => cancel(t)} title="Cancel this allocation" className="flex items-center gap-1 rounded px-1.5 py-1 text-[11px] text-[#5a6878] hover:bg-[#ff3d3d]/10 hover:text-[#ff3d3d]"><Ban size={12} /> Cancel</button>
                  )}</td>
                </tr>
              ))}
              {rows.length === 0 && <tr><td colSpan={9} className="py-8 text-center text-[#5a6878]">{transfers.length ? 'No allocations match this selection' : canAllocate ? 'No allocations yet. Use New allocation to send cash to a site.' : 'No allocations yet'}</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      <Dialog open={!!form} onOpenChange={o => { if (!o) setForm(null); }}>
        <DialogContent aria-describedby={undefined} className="border-[#252e3a] bg-[#161c24] text-[#e2e8f0] sm:max-w-lg">
          <DialogHeader><DialogTitle>New fund allocation</DialogTitle></DialogHeader>
          {form && (
            <div className="grid grid-cols-2 gap-3">
              <div className="col-span-2 rounded-lg border border-[#252e3a] bg-[#0f1318] px-3 py-2 text-[11px] text-[#8899aa]">
                Transfer No: <span className="font-mono text-[#f5a623]">{nextNo || '…'}</span> <span className="text-[#5a6878]">· confirmed on save</span>
              </div>
              <div className="col-span-2"><label className={lbl}>Site cash book *</label>
                <select value={form.bookId} onChange={e => setForm({ ...form, bookId: e.target.value })} className={`${inp} ${fieldBorderError(err('bookId'))}`}>
                  <option value="">Select site</option>
                  {books.map(b => <option key={b.id} value={String(b.id)} disabled={!b.managers.length}>{b.siteCode} — {b.name}{b.hoSite && b.hoSite !== b.siteCode ? ` (HO site ${b.hoSite})` : ''}{b.managers.length ? '' : ' · no Site Manager to accept'}</option>)}
                </select><FieldError message={err('bookId')} />
                {books.length === 0 && <p className="mt-1 text-[10px] text-[#5a6878]">No site cash books yet — a site gets one with its first entry or from the site users script.</p>}
              </div>
              <div><label className={lbl}>Amount (₹) *</label><input type="number" min="0" step="0.01" inputMode="decimal" value={form.amount} onChange={e => setForm({ ...form, amount: e.target.value })} className={`${inp} ${fieldBorderError(err('amount'))}`} /><FieldError message={err('amount')} /></div>
              <div><label className={lbl}>Date *</label><input type="date" max={todayStr()} value={form.date} onChange={e => setForm({ ...form, date: e.target.value })} className={`${inp} ${fieldBorderError(err('date'))}`} /><FieldError message={err('date')} /></div>
              <div><label className={lbl}>Mode *</label>
                <select value={form.paymentMode} onChange={e => setForm({ ...form, paymentMode: e.target.value })} className={inp}>
                  {HO_MODES.map(m => <option key={m} value={m}>{m}</option>)}
                </select></div>
              <div><label className={lbl}>Note</label><input value={form.note} onChange={e => setForm({ ...form, note: e.target.value })} placeholder="e.g. For December labour advances" className={`${inp} ${fieldBorderError(err('note'))}`} /><FieldError message={err('note')} /></div>
              <p className="col-span-2 text-[10px] text-[#5a6878]">The site&apos;s Site Manager is notified. HO and site balances change only when they accept; until then the amount shows as in transit.</p>
            </div>
          )}
          <DialogFooter>
            <button onClick={() => setForm(null)} className="vc-btn-ghost">Cancel</button>
            <button onClick={save} disabled={busy} className="vc-btn-primary flex items-center gap-1.5 disabled:opacity-50">{busy && <Loader2 size={13} className="animate-spin" />}Send allocation</button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function SitePendingAllocations({ pending, canDecide, onDone }: {
  pending: Transfer[]; canDecide: (siteCode: string | null) => boolean; onDone: () => Promise<void> | void;
}) {
  const [busyId, setBusyId] = useState<number | null>(null);
  const [rejecting, setRejecting] = useState<Transfer | null>(null);
  const [reason, setReason] = useState('');
  if (!pending.length) return null;

  const decide = async (t: Transfer, action: 'accept' | 'reject', why?: string) => {
    setBusyId(t.id);
    try {
      const res = await call('PATCH', { id: t.id, action, reason: why });
      toast.success(action === 'accept' ? `${inr(t.amount)} accepted — recorded as ${res.data.siteVoucherNo}` : `Allocation ${t.transferNo} rejected`);
      setRejecting(null);
      setReason('');
      await onDone();
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="vc-panel border-[#f5a623]/40">
      <div className="vc-panel-header">
        <Truck size={15} className="text-[#f5a623]" />
        <span className="text-[12px] font-semibold text-[#e2e8f0]">Pending from Head Office</span>
        <span className="vc-badge ml-auto bg-[#f5a623]/15 text-[#f5a623]">{pending.length} · {inr(pending.reduce((n, t) => n + t.amount, 0))}</span>
      </div>
      <div className="divide-y divide-[#1a2028]">
        {pending.map(t => (
          <div key={t.id} className="flex flex-wrap items-center gap-3 px-4 py-3 text-[12px]">
            <div className="min-w-0 flex-1">
              <div className="text-[#e2e8f0]">Head Office has allocated <span className="font-mono font-bold text-[#f5a623]">{inr(t.amount)}</span> to {t.siteCode} Site Petty Cash. Do you want to Accept or Reject this amount?</div>
              <div className="mt-0.5 text-[10px] text-[#5a6878]">{t.transferNo} · {day(t.date)}{t.createdBy ? ` · by ${t.createdBy}` : ''}{t.note ? ` · ${t.note}` : ''}</div>
            </div>
            {canDecide(t.siteCode) && (t.createdBy || '').toLowerCase() !== getCurrentUserEmail().toLowerCase() ? (
              <div className="flex gap-2">
                <button disabled={busyId === t.id} onClick={() => decide(t, 'accept')} className="vc-btn-primary flex items-center gap-1.5 disabled:opacity-50">{busyId === t.id ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />} Accept</button>
                <button disabled={busyId === t.id} onClick={() => { setReason(''); setRejecting(t); }} className="vc-btn-danger flex items-center gap-1.5 disabled:opacity-50"><X size={13} /> Reject</button>
              </div>
            ) : <span className="text-[10px] text-[#5a6878]">{canDecide(t.siteCode) ? 'You made this allocation — the site\'s Site Manager accepts it' : 'Waiting for the site\'s Site Manager'}</span>}
          </div>
        ))}
      </div>

      <Dialog open={!!rejecting} onOpenChange={o => { if (!o) setRejecting(null); }}>
        <DialogContent aria-describedby={undefined} className="border-[#252e3a] bg-[#161c24] text-[#e2e8f0] sm:max-w-md">
          <DialogHeader><DialogTitle>Reject {rejecting ? inr(rejecting.amount) : ''} from Head Office?</DialogTitle></DialogHeader>
          <div>
            <label className="mb-1 block text-[10px] font-semibold uppercase text-[#8899aa]">Reason *</label>
            <textarea value={reason} onChange={e => setReason(e.target.value)} rows={3} maxLength={TEXT_MAX.remarks} placeholder="e.g. Amount not received in cash" className="vc-input w-full text-[12px]" />
            <p className="mt-1 text-[10px] text-[#5a6878]">Head Office sees this reason. Nothing is posted to either cash book.</p>
          </div>
          <DialogFooter>
            <button onClick={() => setRejecting(null)} className="vc-btn-ghost">Back</button>
            <button disabled={!reason.trim() || busyId !== null} onClick={() => rejecting && decide(rejecting, 'reject', reason.trim())} className="vc-btn-danger flex items-center gap-1.5 disabled:opacity-50">{busyId !== null && <Loader2 size={13} className="animate-spin" />}Reject</button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
