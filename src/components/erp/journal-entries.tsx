'use client';

import { useState, useEffect, useCallback, useMemo } from 'react';
import {
  FileText, Loader2, Trash2, Search, Filter, Send, CheckCircle2, XCircle, History, Plus, RefreshCw,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle,
  AlertDialogDescription, AlertDialogFooter, AlertDialogAction, AlertDialogCancel,
} from '@/components/ui/alert-dialog';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { ExportButton, type ExportColumn } from './_import-export';
import VoucherDialog from './_accounting-voucher';
import { getCurrentUserEmail } from '@/lib/current-user';

interface LineRow {
  id: number; entryId: number; entryNo: string; date: string; account: string;
  accountName: string | null; debit: number; credit: number;
  description: string | null; reference: string | null;
  voucherType: string | null; status: string;
}

interface Voucher {
  entryId: number; entryNo: string; date: string; voucherType: string | null;
  status: string; description: string | null; reference: string | null;
  lines: LineRow[]; debit: number; credit: number;
}

interface ApprovalLog { id: number; status: string; action: string; makerId: string | null; checkerId: string | null; comments: string | null; createdAt: string; }

const VOUCHER_TYPES = ['Journal', 'Payment', 'Receipt', 'Contra', 'Sales', 'Purchase', 'Credit Note', 'Debit Note'];
const STATUSES = ['Draft', 'Pending', 'Posted', 'Rejected', 'Reversed'];

const inr = (n: number) => `₹${(n ?? 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const fyStartISO = () => { const n = new Date(); const y = n.getMonth() >= 3 ? n.getFullYear() : n.getFullYear() - 1; return `${y}-04-01`; };

const statusBadge = (s: string) => {
  if (s === 'Posted') return 'bg-[#00e676]/15 text-[#00e676]';
  if (s === 'Pending') return 'bg-[#f5a623]/15 text-[#f5a623]';
  if (s === 'Rejected') return 'bg-[#ff3d3d]/15 text-[#ff3d3d]';
  return 'bg-[#5a6878]/15 text-[#5a6878]'; // Draft / Reversed
};

const voucherBadge = (v: string | null) => {
  if (v === 'Payment') return 'bg-[#ff3d3d]/15 text-[#ff3d3d]';
  if (v === 'Receipt') return 'bg-[#00e676]/15 text-[#00e676]';
  if (v === 'Journal') return 'bg-[#00d4ff]/15 text-[#00d4ff]';
  if (v === 'Contra') return 'bg-[#a78bfa]/15 text-[#a78bfa]';
  if (v === 'Sales') return 'bg-[#00e676]/15 text-[#00e676]';
  if (v === 'Purchase') return 'bg-[#f5a623]/15 text-[#f5a623]';
  if (v === 'Credit Note') return 'bg-[#f5a623]/15 text-[#f5a623]';
  if (v === 'Debit Note') return 'bg-[#a78bfa]/15 text-[#a78bfa]';
  return 'bg-[#5a6878]/15 text-[#5a6878]';
};

const JE_COLUMNS: ExportColumn<LineRow>[] = [
  { header: 'Entry No', accessor: 'entryNo' },
  { header: 'Date', accessor: (r) => r.date?.split('T')[0] ?? '' },
  { header: 'Account', accessor: 'account' },
  { header: 'Account Name', accessor: 'accountName' },
  { header: 'Description', accessor: 'description' },
  { header: 'Reference', accessor: 'reference' },
  { header: 'Voucher Type', accessor: 'voucherType' },
  { header: 'Debit', accessor: 'debit' },
  { header: 'Credit', accessor: 'credit' },
  { header: 'Status', accessor: 'status' },
];

export default function JournalEntries() {
  const [records, setRecords] = useState<LineRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [voucherFilter, setVoucherFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [from, setFrom] = useState(fyStartISO());
  const [to, setTo] = useState('');

  const [voucherOpen, setVoucherOpen] = useState(false);
  const [accounts, setAccounts] = useState<{ id: number; accountCode: string; name: string }[]>([]);

  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Voucher | null>(null);
  const [approvalSubmitting, setApprovalSubmitting] = useState(false);
  const [rejectTarget, setRejectTarget] = useState<Voucher | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [historyTarget, setHistoryTarget] = useState<Voucher | null>(null);
  const [historyLogs, setHistoryLogs] = useState<ApprovalLog[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);

  const fetchData = useCallback(async () => {
    try {
      setLoading(true);
      const res = await fetch('/api/journal-entries', { cache: 'no-store' });
      const json = await res.json();
      setRecords(json.success && Array.isArray(json.data) ? json.data : []);
    } catch { setRecords([]); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => { fetchData(); }, [fetchData]);
  useEffect(() => {
    fetch('/api/ledger', { cache: 'no-store' }).then(r => r.json())
      .then(j => { if (j.success && Array.isArray(j.data)) setAccounts(j.data.map((a: { id: number; accountCode: string; name: string }) => ({ id: a.id, accountCode: a.accountCode, name: a.name }))); })
      .catch(() => {});
  }, []);
  useEffect(() => {
    const onDataChanged = () => fetchData();
    window.addEventListener('finance:data-changed', onDataChanged);
    return () => window.removeEventListener('finance:data-changed', onDataChanged);
  }, [fetchData]);

  /* ── Group flattened lines into vouchers ── */
  const vouchers = useMemo(() => {
    const map = new Map<number, Voucher>();
    for (const r of records) {
      let v = map.get(r.entryId);
      if (!v) {
        v = {
          entryId: r.entryId, entryNo: r.entryNo,
          date: typeof r.date === 'string' ? r.date.split('T')[0] : '',
          voucherType: r.voucherType, status: r.status,
          description: r.description, reference: r.reference, lines: [], debit: 0, credit: 0,
        };
        map.set(r.entryId, v);
      }
      v.lines.push(r);
      v.debit += r.debit;
      v.credit += r.credit;
    }
    return [...map.values()];
  }, [records]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return vouchers.filter(v => {
      const mSearch = q === '' || v.entryNo.toLowerCase().includes(q) || (v.description || '').toLowerCase().includes(q) || (v.reference || '').toLowerCase().includes(q) || v.lines.some(l => (l.accountName || l.account).toLowerCase().includes(q));
      const mV = voucherFilter === 'all' || v.voucherType === voucherFilter;
      const mS = statusFilter === 'all' || v.status === statusFilter;
      const mD = (!from || v.date >= from) && (!to || v.date <= to);
      return mSearch && mV && mS && mD;
    });
  }, [vouchers, search, voucherFilter, statusFilter, from, to]);

  const grouped = useMemo(() => {
    const map = new Map<string, Voucher[]>();
    for (const v of filtered) {
      const arr = map.get(v.date) || [];
      arr.push(v);
      map.set(v.date, arr);
    }
    return [...map.entries()]
      .map(([date, vs]) => ({ date, vouchers: vs.sort((a, b) => b.entryNo.localeCompare(a.entryNo)), debit: vs.reduce((s, x) => s + x.debit, 0), credit: vs.reduce((s, x) => s + x.credit, 0) }))
      .sort((a, b) => (a.date < b.date ? 1 : -1));
  }, [filtered]);

  const totalDebit = filtered.reduce((s, v) => s + v.debit, 0);
  const totalCredit = filtered.reduce((s, v) => s + v.credit, 0);
  const balanced = Math.abs(totalDebit - totalCredit) < 0.01;

  /* ── Actions ── */
  const handleDelete = async () => {
    if (!deleteTarget) return;
    try {
      const r = await fetch(`/api/journal-entries?id=${deleteTarget.lines[0]?.id}`, { method: 'DELETE', headers: { 'x-actor-email': getCurrentUserEmail() } });
      const j = await r.json();
      if (j.success) { toast.success('Voucher deleted'); setDeleteOpen(false); await fetchData(); }
      else toast.error(j.error || 'Failed');
    } catch { toast.error('Network error'); }
  };

  const runApprovalAction = async (entryId: number, action: 'submit' | 'approve' | 'reject', comments?: string) => {
    setApprovalSubmitting(true);
    try {
      const r = await fetch('/api/journal-entries/approve', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: entryId, action, comments, actor: getCurrentUserEmail() }),
      });
      const j = await r.json();
      if (j.success) {
        toast.success(action === 'submit' ? 'Submitted for approval' : action === 'approve' ? 'Voucher posted' : 'Voucher rejected');
        setRejectTarget(null); setRejectReason('');
        await fetchData();
      } else toast.error(j.error || 'Action failed');
    } catch { toast.error('Network error'); }
    finally { setApprovalSubmitting(false); }
  };

  const openHistory = async (v: Voucher) => {
    setHistoryTarget(v);
    setHistoryLoading(true);
    try {
      const res = await fetch(`/api/journal-entries/approve?id=${v.entryId}`);
      const j = await res.json();
      setHistoryLogs(j.success ? j.data : []);
    } catch { setHistoryLogs([]); }
    finally { setHistoryLoading(false); }
  };

  if (loading && records.length === 0) return <div className="flex items-center justify-center h-64"><Loader2 className="animate-spin text-[#f5a623]" size={24} /></div>;

  return (
    <div className="space-y-3 p-4">
      {/* ═══ Command bar ═══ */}
      <div className="flex items-center gap-2 flex-wrap">
        <div className="flex items-center gap-2 mr-2">
          <FileText size={16} className="text-[#f5a623]" />
          <span className="text-[14px] font-semibold text-[#e2e8f0]">Day Book</span>
          <span className="vc-badge bg-[#252e3a] text-[#8899aa]">{filtered.length} vouchers</span>
        </div>

        <div className="flex items-center gap-1.5 px-2 py-1.5 rounded-lg bg-[#0a0d12] border border-[#252e3a]">
          <span className="text-[9px] uppercase tracking-wider text-[#5a6878] font-semibold">From</span>
          <input type="date" value={from} onChange={e => setFrom(e.target.value)} className="bg-transparent text-[11px] text-[#e2e8f0] focus:outline-none" />
          <span className="text-[9px] uppercase tracking-wider text-[#5a6878] font-semibold ml-1">To</span>
          <input type="date" value={to} onChange={e => setTo(e.target.value)} className="bg-transparent text-[11px] text-[#e2e8f0] focus:outline-none" />
        </div>

        <button onClick={() => setVoucherOpen(true)} className="vc-btn-primary flex items-center gap-1.5 text-[11px]"><Plus size={13} /> New Voucher</button>
        <div className="ml-auto flex items-center gap-2">
          <button onClick={fetchData} className="vc-btn-ghost flex items-center gap-1.5 text-[11px]"><RefreshCw size={13} /> Refresh</button>
          <ExportButton records={records} columns={JE_COLUMNS} filename="day-book" />
        </div>
      </div>

      {/* ═══ KPI strip ═══ */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
        {[
          { label: 'Total Debit', value: inr(totalDebit), text: 'text-[#00e676]', bar: 'bg-[#00e676]' },
          { label: 'Total Credit', value: inr(totalCredit), text: 'text-[#ff3d3d]', bar: 'bg-[#ff3d3d]' },
          { label: 'Vouchers', value: String(filtered.length), text: 'text-[#f5a623]', bar: 'bg-[#f5a623]' },
          { label: 'Balance', value: balanced ? 'Balanced' : inr(Math.abs(totalDebit - totalCredit)), text: balanced ? 'text-[#00e676]' : 'text-[#ff3d3d]', bar: balanced ? 'bg-[#00e676]' : 'bg-[#ff3d3d]' },
        ].map(k => (
          <div key={k.label} className="vc-stat-card relative overflow-hidden">
            <div className={`absolute top-0 left-0 right-0 h-[3px] ${k.bar}`} />
            <div className="text-[9px] uppercase tracking-[1.5px] text-[#5a6878] font-semibold mb-1">{k.label}</div>
            <div className={`text-[16px] font-bold ${k.text}`} style={{ fontFamily: "'Barlow Condensed', sans-serif" }}>{k.value}</div>
          </div>
        ))}
      </div>

      {/* ═══ Filter bar ═══ */}
      <div className="vc-panel p-0 overflow-hidden">
        <div className="px-3 py-2 border-b border-[#252e3a] flex items-center gap-3 flex-wrap">
          <div className="relative w-64">
            <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[#5a6878]" />
            <input value={search} onChange={e => setSearch(e.target.value)}
              placeholder="Search voucher no, account, narration..."
              className="w-full bg-[#0a0d12] border border-[#252e3a] rounded-lg pl-8 pr-3 py-1.5 text-[11px] text-[#e2e8f0] placeholder:text-[#5a6878] focus:border-[#f5a623] focus:outline-none" />
          </div>
          <div className="flex items-center gap-1">
            <Filter size={12} className="text-[#5a6878]" />
            {['all', ...VOUCHER_TYPES].map(f => (
              <button key={f} onClick={() => setVoucherFilter(f)}
                className={`px-2 py-1 rounded text-[10px] font-semibold transition-all ${voucherFilter === f ? 'bg-[#f5a623]/20 text-[#f5a623] border border-[#f5a623]/30' : 'text-[#5a6878] hover:text-[#e2e8f0] border border-transparent'}`}>
                {f === 'all' ? 'All Types' : f}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-1">
            {['all', ...STATUSES].map(f => (
              <button key={f} onClick={() => setStatusFilter(f)}
                className={`px-2 py-1 rounded text-[10px] font-semibold transition-all ${statusFilter === f ? 'bg-[#00d4ff]/20 text-[#00d4ff] border border-[#00d4ff]/30' : 'text-[#5a6878] hover:text-[#e2e8f0] border border-transparent'}`}>
                {f === 'all' ? 'All Status' : f}
              </button>
            ))}
          </div>
          {(search || voucherFilter !== 'all' || statusFilter !== 'all') && (
            <button onClick={() => { setSearch(''); setVoucherFilter('all'); setStatusFilter('all'); }} className="text-[10px] text-[#f5a623] hover:underline ml-auto">Clear</button>
          )}
        </div>
      </div>

      {/* ═══ Day Book ═══ */}
      <div className="space-y-3">
        {grouped.map(g => (
          <div key={g.date} className="vc-panel p-0 overflow-hidden">
            <div className="flex items-center gap-3 px-3 py-2 bg-[#0a0d12] border-b border-[#252e3a]">
              <span className="text-[12px] font-semibold text-[#f5a623] font-mono">{g.date || '—'}</span>
              <span className="text-[10px] text-[#5a6878]">{g.vouchers.length} voucher{g.vouchers.length !== 1 ? 's' : ''}</span>
              <div className="ml-auto flex items-center gap-4 text-[10px] font-mono">
                <span className="text-[#5a6878]">Dr <span className="text-[#00e676]">{inr(g.debit)}</span></span>
                <span className="text-[#5a6878]">Cr <span className="text-[#ff3d3d]">{inr(g.credit)}</span></span>
              </div>
            </div>

            <div className="p-2 space-y-2">
              {g.vouchers.map(v => (
                <div key={v.entryId} className="border border-[#252e3a] rounded-lg overflow-hidden">
                  <div className="flex items-center gap-2 px-3 py-1.5 bg-[var(--vc-bg2)] flex-wrap">
                    <span className={`vc-badge text-[9px] ${voucherBadge(v.voucherType)}`}>{v.voucherType || '—'}</span>
                    <span className="text-[11px] font-mono font-medium text-[#f5a623]">{v.entryNo}</span>
                    <span className="text-[11px] text-[#8899aa] truncate max-w-[340px]" title={v.description || ''}>{v.description || '—'}</span>
                    {v.reference && <span className="text-[10px] font-mono text-[#5a6878]">Ref: {v.reference}</span>}
                    <button onClick={() => openHistory(v)} className={`vc-badge ${statusBadge(v.status)} cursor-pointer ml-auto`} title="View approval history"><History size={10} className="mr-1" />{v.status}</button>
                    <div className="flex gap-0.5">
                      {(v.status === 'Draft' || v.status === 'Rejected') && <button onClick={() => runApprovalAction(v.entryId, 'submit')} disabled={approvalSubmitting} className="p-1 rounded text-[#5a6878] hover:text-[#f5a623] hover:bg-[#f5a623]/10 disabled:opacity-50" title="Submit for approval"><Send size={12} /></button>}
                      {v.status === 'Pending' && <>
                        <button onClick={() => runApprovalAction(v.entryId, 'approve')} disabled={approvalSubmitting} className="p-1 rounded text-[#5a6878] hover:text-[#00e676] hover:bg-[#00e676]/10 disabled:opacity-50" title="Approve &amp; Post"><CheckCircle2 size={12} /></button>
                        <button onClick={() => { setRejectTarget(v); setRejectReason(''); }} disabled={approvalSubmitting} className="p-1 rounded text-[#5a6878] hover:text-[#ff3d3d] hover:bg-[#ff3d3d]/10 disabled:opacity-50" title="Reject"><XCircle size={12} /></button>
                      </>}
                      <button onClick={() => { setDeleteTarget(v); setDeleteOpen(true); }} className="p-1 rounded text-[#5a6878] hover:text-[#ff3d3d] hover:bg-[#ff3d3d]/10" title="Delete voucher"><Trash2 size={12} /></button>
                    </div>
                  </div>
                  <table className="w-full text-[11px]">
                    <tbody className="divide-y divide-[var(--vc-border)]">
                      {v.lines.map(l => (
                        <tr key={l.id} className="hover:bg-[#141920]">
                          <td className="py-1.5 px-3 text-[#e2e8f0] w-[45%]">{l.accountName || l.account}</td>
                          <td className="py-1.5 px-3 text-[#5a6878] text-[10px]">{l.description || ''}</td>
                          <td className="py-1.5 px-3 text-right font-mono text-[#00e676] whitespace-nowrap">{l.debit > 0 ? inr(l.debit) : ''}</td>
                          <td className="py-1.5 px-3 text-right font-mono text-[#ff3d3d] whitespace-nowrap">{l.credit > 0 ? inr(l.credit) : ''}</td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr className="bg-[#0a0d12] border-t border-[#252e3a]">
                        <td colSpan={2} className="py-1.5 px-3 text-right text-[9px] uppercase tracking-wider text-[#5a6878] font-semibold">Total</td>
                        <td className="py-1.5 px-3 text-right font-mono font-bold text-[#00e676]">{inr(v.debit)}</td>
                        <td className="py-1.5 px-3 text-right font-mono font-bold text-[#ff3d3d]">{inr(v.credit)}</td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              ))}
            </div>
          </div>
        ))}

        {grouped.length === 0 && (
          <div className="vc-panel py-16 text-center text-[#5a6878] text-[12px]">
            {search || voucherFilter !== 'all' || statusFilter !== 'all' ? 'No vouchers match your filters.' : 'No vouchers in this period — widen the date range or add a voucher.'}
          </div>
        )}
      </div>

      {/* Footer totals */}
      <div className="vc-panel px-4 py-2 flex items-center justify-between bg-[#0a0d12]">
        <span className="text-[11px] text-[#5a6878]">Day Book &middot; {grouped.length} day{grouped.length !== 1 ? 's' : ''} &middot; {filtered.length} vouchers</span>
        <div className="flex items-center gap-6 text-[12px] font-mono">
          <span className="text-[#5a6878]">Dr: <span className="text-[#00e676] font-semibold">{inr(totalDebit)}</span></span>
          <span className="text-[#5a6878]">Cr: <span className="text-[#ff3d3d] font-semibold">{inr(totalCredit)}</span></span>
          <span className={balanced ? 'text-[#00e676]' : 'text-[#ff3d3d]'}>{balanced ? 'Balanced' : `Diff ${inr(Math.abs(totalDebit - totalCredit))}`}</span>
        </div>
      </div>

      {/* ═══ New voucher ═══ */}
      <VoucherDialog open={voucherOpen} onOpenChange={setVoucherOpen} accounts={accounts} onSaved={fetchData} />

      {/* ═══ Delete ═══ */}
      <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <AlertDialogContent className="bg-[#161c24] border-[#252e3a] text-[#e2e8f0]">
          <AlertDialogHeader><AlertDialogTitle className="text-[#ff3d3d]">Delete Voucher</AlertDialogTitle><AlertDialogDescription className="text-[#8899aa]">Delete voucher <strong className="text-[#f5a623]">{deleteTarget?.entryNo}</strong>? This cannot be undone. Posted vouchers cannot be deleted.</AlertDialogDescription></AlertDialogHeader>
          <AlertDialogFooter><AlertDialogCancel className="vc-btn-ghost">Cancel</AlertDialogCancel><AlertDialogAction onClick={handleDelete} className="bg-[#ff3d3d] hover:bg-[#cc2020] text-white rounded-lg">Delete</AlertDialogAction></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* ═══ Reject ═══ */}
      <Dialog open={!!rejectTarget} onOpenChange={(o) => { if (!o) { setRejectTarget(null); setRejectReason(''); } }}>
        <DialogContent aria-describedby={undefined} className="bg-[#161c24] border-[#252e3a] text-[#e2e8f0] sm:max-w-md">
          <DialogHeader><DialogTitle className="text-[#ff3d3d] flex items-center gap-2"><XCircle size={16} /> Reject Voucher {rejectTarget?.entryNo}</DialogTitle></DialogHeader>
          <div><label className="text-[9px] uppercase tracking-[1.5px] text-[#5a6878] font-bold mb-1 block">Reason for Rejection *</label><textarea value={rejectReason} onChange={e => setRejectReason(e.target.value)} className="vc-input min-h-[80px]" placeholder="Explain what needs to be fixed before resubmission..." /></div>
          <DialogFooter>
            <button onClick={() => { setRejectTarget(null); setRejectReason(''); }} className="vc-btn-ghost text-[11px]">Cancel</button>
            <button onClick={() => rejectTarget && runApprovalAction(rejectTarget.entryId, 'reject', rejectReason)} disabled={!rejectReason.trim() || approvalSubmitting} className="bg-[#ff3d3d] hover:bg-[#cc2020] text-white rounded-lg px-4 py-2 text-[11px] font-semibold disabled:opacity-50">{approvalSubmitting ? 'Rejecting...' : 'Reject Voucher'}</button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ═══ History ═══ */}
      <Dialog open={!!historyTarget} onOpenChange={(o) => { if (!o) setHistoryTarget(null); }}>
        <DialogContent aria-describedby={undefined} className="bg-[#161c24] border-[#252e3a] text-[#e2e8f0] sm:max-w-md">
          <DialogHeader><DialogTitle className="text-[#f5a623] flex items-center gap-2"><History size={16} /> Approval History — {historyTarget?.entryNo}</DialogTitle></DialogHeader>
          <div className="space-y-2 max-h-[300px] overflow-y-auto">
            {historyLoading ? <div className="flex justify-center py-6"><Loader2 className="animate-spin text-[#f5a623]" size={20} /></div>
              : historyLogs.length === 0 ? <div className="text-[11px] text-[#5a6878] text-center py-6">No approval history yet</div>
              : historyLogs.map(log => (
                <div key={log.id} className="border border-[#252e3a] rounded-lg p-2.5">
                  <div className="flex items-center justify-between">
                    <span className={`vc-badge ${statusBadge(log.status)}`}>{log.action}</span>
                    <span className="text-[10px] text-[#5a6878]">{new Date(log.createdAt).toLocaleString('en-IN')}</span>
                  </div>
                  <div className="text-[11px] text-[#8899aa] mt-1">{log.makerId || log.checkerId || 'System'}</div>
                  {log.comments && <div className="text-[11px] text-[#e2e8f0] mt-1 italic">&quot;{log.comments}&quot;</div>}
                </div>
              ))}
          </div>
          <DialogFooter><button onClick={() => setHistoryTarget(null)} className="vc-btn-ghost text-[11px]">Close</button></DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}