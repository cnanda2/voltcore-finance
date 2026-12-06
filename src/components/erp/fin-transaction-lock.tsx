'use client';

import { useState, useEffect, useCallback } from 'react';
import { Lock, Unlock, ShieldCheck, History } from 'lucide-react';
import { toast } from 'sonner';
import { finApi, PageHeader, Spinner, inputCls, labelCls, btnPrimary, btnGhost, thCls, tableWrap, fmtDate, todayISO } from './_fin-ui';
import { notifyFinanceDataChanged } from '@/store/erp-store';

interface HistoryItem { action: 'Lock' | 'Unlock'; lockDate: string | null; previous: string | null; reason: string; by: string; at: string }

const monthEnd = (offset: number) => {
  const d = new Date();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + offset, 0)).toISOString().slice(0, 10);
};

export default function FinTransactionLock() {
  const [lockDate, setLockDate] = useState<string | null>(null);
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [date, setDate] = useState(monthEnd(0));
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const j = await finApi<{ lockDate: string | null; history: HistoryItem[] }>('/api/fin/period-lock');
      if (j.success && j.data) { setLockDate(j.data.lockDate); setHistory(j.data.history); }
      else toast.error(j.error || 'Failed to load transaction lock');
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const save = async (next: string | null) => {
    if (!reason.trim()) { toast.error('Enter a reason — it is kept in the lock history'); return; }
    if (next && next > todayISO()) { toast.error('Lock date cannot be in the future'); return; }
    if (!next && !confirm('Unlock all periods? Back-dated entries will be allowed again.')) return;
    setSaving(true);
    const j = await finApi('/api/fin/period-lock', 'PUT', { lockDate: next, reason });
    setSaving(false);
    if (!j.success) { toast.error(j.error || 'Failed to update lock'); return; }
    toast.success(next ? `Books locked up to ${fmtDate(next)}` : 'All periods unlocked');
    setReason('');
    setLockDate(j.data.lockDate);
    setHistory(j.data.history);
    notifyFinanceDataChanged();
  };

  if (loading) return <Spinner />;

  return (
    <div className="p-4 max-w-4xl">
      <PageHeader icon={Lock} title="Transaction Locking" subtitle="Lock the books up to a date so nothing dated on or before it can be posted, edited or deleted." onRefresh={load} />

      <div className={`rounded-xl border p-4 mb-4 flex items-center gap-4 ${lockDate ? 'border-[#00e676]/30 bg-[#00e676]/5' : 'border-[#252e3a] bg-[#161c24]'}`}>
        {lockDate ? <ShieldCheck size={28} className="text-[#00e676]" /> : <Unlock size={28} className="text-[#5a6878]" />}
        <div>
          <div className="text-[10px] uppercase tracking-wider text-[#5a6878] font-semibold">Current status</div>
          <div className="text-[18px] font-bold text-[#e2e8f0]">{lockDate ? `Locked up to ${fmtDate(lockDate)}` : 'No periods locked'}</div>
          <div className="text-[11px] text-[#8899aa]">
            {lockDate
              ? 'Journals, vouchers, bills, invoices, payments, depreciation and adjustments dated on or before this date are blocked. Reversals dated today are still allowed.'
              : 'Any date can be posted to.'}
          </div>
        </div>
      </div>

      <div className="bg-[#161c24] border border-[#252e3a] rounded-xl p-4 mb-4">
        <div className="grid grid-cols-1 md:grid-cols-[180px_1fr] gap-3">
          <div>
            <label className={labelCls}>Lock books up to</label>
            <input type="date" className={inputCls} value={date} max={todayISO()} onChange={e => setDate(e.target.value)} />
            <div className="flex gap-1 mt-1.5">
              {[['Last month-end', monthEnd(0)], ['Prev. month-end', monthEnd(-1)]].map(([l, v]) => (
                <button key={l} onClick={() => setDate(v)} className="text-[9px] px-1.5 py-0.5 rounded bg-[#252e3a] text-[#8899aa] hover:text-[#e2e8f0]">{l}</button>
              ))}
            </div>
          </div>
          <div>
            <label className={labelCls}>Reason (required)</label>
            <input className={inputCls} value={reason} onChange={e => setReason(e.target.value)} placeholder="e.g. November 2026 books closed after GSTR-3B filing" />
          </div>
        </div>
        <div className="flex justify-end gap-2 mt-3">
          {lockDate && <button onClick={() => save(null)} disabled={saving} className={btnGhost}><Unlock size={13} /> Unlock all</button>}
          {lockDate && date < lockDate && <span className="text-[10px] text-[#f5a623] self-center">This moves the lock back and re-opens {fmtDate(date)} → {fmtDate(lockDate)}.</span>}
          <button onClick={() => save(date)} disabled={saving || !date} className={btnPrimary}><Lock size={13} /> {saving ? 'Saving…' : lockDate && date < lockDate ? 'Re-open to this date' : 'Lock'}</button>
        </div>
        <p className="text-[10px] text-[#5a6878] mt-2">Only users with the GL approve permission can lock or unlock. Marking a GST return as Filed can also lock its month automatically.</p>
      </div>

      <div className="flex items-center gap-2 mb-2"><History size={13} className="text-[#8899aa]" /><span className="text-[12px] font-semibold text-[#e2e8f0]">Lock history</span></div>
      <div className={tableWrap}>
        <table className="w-full text-[11px]">
          <thead><tr className="bg-[#0a0d12] border-b border-[#252e3a]">{['When', 'Action', 'Locked up to', 'Previous', 'By', 'Reason'].map(h => <th key={h} className={thCls}>{h}</th>)}</tr></thead>
          <tbody className="divide-y divide-[#1a2028]">
            {history.map((h, i) => (
              <tr key={i}>
                <td className="px-3 py-2 text-[#8899aa] whitespace-nowrap">{new Date(h.at).toLocaleString('en-IN')}</td>
                <td className="px-3 py-2"><span className={`text-[9px] px-1.5 py-0.5 rounded font-semibold ${h.action === 'Lock' ? 'bg-[#00e676]/15 text-[#00e676]' : 'bg-[#f5a623]/15 text-[#f5a623]'}`}>{h.action}</span></td>
                <td className="px-3 py-2 font-mono text-[#e2e8f0]">{h.lockDate ? fmtDate(h.lockDate) : '— (unlocked)'}</td>
                <td className="px-3 py-2 font-mono text-[#5a6878]">{h.previous ? fmtDate(h.previous) : '—'}</td>
                <td className="px-3 py-2 text-[#8899aa]">{h.by}</td>
                <td className="px-3 py-2 text-[#e2e8f0]">{h.reason}</td>
              </tr>
            ))}
            {history.length === 0 && <tr><td colSpan={6} className="px-3 py-8 text-center text-[#5a6878]">No lock changes yet.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}
