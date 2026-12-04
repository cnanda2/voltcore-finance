'use client';

import { useState, useEffect, useCallback } from 'react';
import { Plus, RefreshCw, AlertCircle, Undo2 } from 'lucide-react';
import { toast } from 'sonner';
import { useTableControls, SearchInput, PaginationBar } from './_table-controls';
import { getCurrentUserEmail } from '@/lib/current-user';
import { notifyFinanceDataChanged } from '@/store/erp-store';

export interface GlVoucher {
  id: number; entryNo: string; entryDate: string; reference: string | null; description: string | null;
  status: string; totalDebit: number; jobCode: string | null;
  site: { name: string; siteCode: string } | null;
  lines: { id: number; debit: number; credit: number; account: { accountCode: string; name: string } }[];
}

export const inr = (n: number) => `₹${(n ?? 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** List + reverse for the standalone GL vouchers served by /api/fin/vouchers. */
export default function GlVoucherRegister({ type, title, subtitle, icon: Icon, accent, newLabel, renderForm }: {
  type: 'Contra' | 'Debit Note';
  title: string;
  subtitle: string;
  icon: React.ElementType;
  accent: string;
  newLabel: string;
  renderForm: (close: () => void, saved: () => void) => React.ReactNode;
}) {
  const [rows, setRows] = useState<GlVoucher[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [formOpen, setFormOpen] = useState(false);

  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      const j = await fetch(`/api/fin/vouchers?type=${encodeURIComponent(type)}`, { cache: 'no-store' }).then(r => r.json());
      if (j.success) { setRows(j.data); setError(''); } else setError(j.error || 'Failed to load vouchers');
    } catch { setError('Network error'); }
    finally { setLoading(false); }
  }, [type]);
  useEffect(() => { fetchData(); }, [fetchData]);

  const tc = useTableControls(rows, r => `${r.reference} ${r.entryNo} ${r.description} ${r.site?.siteCode} ${r.lines.map(l => l.account.name).join(' ')}`);
  const live = rows.filter(r => r.status === 'Posted');
  const total = live.reduce((s, r) => s + r.totalDebit, 0);

  const reverse = async (v: GlVoucher) => {
    const reason = prompt(`Reverse ${v.reference}? Enter a reason:`);
    if (!reason?.trim()) return;
    try {
      const j = await fetch('/api/fin/vouchers', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'reverse', id: v.id, reason, actor: getCurrentUserEmail() }),
      }).then(r => r.json());
      if (j.success) { toast.success(`Reversed — ${j.data.reversalEntryNo}`); await fetchData(); notifyFinanceDataChanged(); }
      else toast.error(j.error || 'Reversal failed');
    } catch { toast.error('Network error'); }
  };

  if (loading) return <div className="flex items-center justify-center h-64"><div className="w-8 h-8 border-2 rounded-full animate-spin" style={{ borderColor: `${accent}4d`, borderTopColor: accent }} /></div>;
  if (error) return (
    <div className="p-6 text-center text-[#ff3d3d]">
      <AlertCircle size={32} className="mx-auto mb-2" />
      <p>{error}</p>
      <button className="vc-btn-primary mt-3" onClick={fetchData}>Retry</button>
    </div>
  );

  return (
    <div className="p-4">
      <div className="flex items-center justify-between mb-5">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl flex items-center justify-center" style={{ background: `${accent}1a` }}><Icon size={18} style={{ color: accent }} /></div>
          <div>
            <h2 className="text-[16px] font-bold text-[#e2e8f0]">{title}</h2>
            <p className="text-[11px] text-[#5a6878]">{subtitle}</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={fetchData} className="p-1.5 text-[#5a6878] hover:text-[#e2e8f0]" title="Refresh"><RefreshCw size={14} /></button>
          <button onClick={() => setFormOpen(true)} className="flex items-center gap-1.5 px-3 py-2 text-black text-[12px] font-bold rounded-lg" style={{ background: accent }}><Plus size={13} /> {newLabel}</button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-4 mb-4 max-w-xl">
        <div className="bg-[#161c24] border border-[#252e3a] rounded-xl p-4">
          <div className="text-[10px] uppercase tracking-wider text-[#5a6878] font-semibold">Posted Vouchers</div>
          <div className="text-[20px] font-bold text-[#e2e8f0] font-mono">{live.length}</div>
        </div>
        <div className="bg-[#161c24] border border-[#252e3a] rounded-xl p-4">
          <div className="text-[10px] uppercase tracking-wider text-[#5a6878] font-semibold">Total Value</div>
          <div className="text-[20px] font-bold font-mono" style={{ color: accent }}>{inr(total)}</div>
        </div>
      </div>

      <div className="flex items-center gap-2 mb-3"><SearchInput value={tc.search} onChange={tc.setSearch} /></div>

      <div className="bg-[#161c24] border border-[#252e3a] rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-[11px]">
            <thead><tr className="border-b border-[#252e3a] bg-[#0a0d12]">
              {['Voucher No', 'Date', 'Particulars', 'Dr / Cr', 'Amount', 'Site', 'Status', ''].map(h => (
                <th key={h} className="text-left px-3 py-3 text-[#8899aa] font-semibold uppercase tracking-wider text-[9px]">{h}</th>
              ))}
            </tr></thead>
            <tbody className="divide-y divide-[#1a2028]">
              {tc.pageItems.map(v => (
                <tr key={v.id} className="hover:bg-[#141920] align-top">
                  <td className="py-2.5 px-3"><div className="font-mono font-semibold" style={{ color: accent }}>{v.reference}</div><div className="text-[9px] text-[#5a6878] font-mono">{v.entryNo}</div></td>
                  <td className="py-2.5 px-3 text-[#8899aa] whitespace-nowrap">{v.entryDate?.split('T')[0]}</td>
                  <td className="py-2.5 px-3 text-[#e2e8f0] max-w-[280px]">{v.description}</td>
                  <td className="py-2.5 px-3">
                    {v.lines.map(l => (
                      <div key={l.id} className="text-[10px] whitespace-nowrap">
                        <span className={l.debit > 0 ? 'text-[#00d4ff]' : 'text-[#f5a623]'}>{l.debit > 0 ? 'Dr' : 'Cr'}</span>{' '}
                        <span className="text-[#8899aa]">{l.account.name}</span>{' '}
                        <span className="font-mono text-[#5a6878]">{inr(l.debit || l.credit)}</span>
                      </div>
                    ))}
                  </td>
                  <td className="py-2.5 px-3 font-mono font-bold text-[#e2e8f0] whitespace-nowrap">{inr(v.totalDebit)}</td>
                  <td className="py-2.5 px-3 text-[#a78bfa]">{v.site?.siteCode || '—'}{v.jobCode && <div className="text-[9px] text-[#5a6878]">{v.jobCode}</div>}</td>
                  <td className="py-2.5 px-3">
                    <span className={`text-[9px] px-1.5 py-0.5 rounded font-semibold ${v.status === 'Posted' ? 'bg-[#00e676]/15 text-[#00e676]' : 'bg-[#5a6878]/15 text-[#8899aa]'}`}>{v.status}</span>
                  </td>
                  <td className="py-2.5 px-3">
                    {v.status === 'Posted' && <button onClick={() => reverse(v)} className="p-1 rounded text-[#5a6878] hover:text-[#ff3d3d] hover:bg-[#ff3d3d]/10" title="Reverse"><Undo2 size={12} /></button>}
                  </td>
                </tr>
              ))}
              {tc.pageItems.length === 0 && <tr><td colSpan={8} className="py-10 text-center text-[#5a6878]">No {type.toLowerCase()} vouchers yet.</td></tr>}
            </tbody>
          </table>
        </div>
        <div className="p-2 border-t border-[#252e3a]"><PaginationBar {...tc} /></div>
      </div>

      {formOpen && renderForm(() => setFormOpen(false), async () => { setFormOpen(false); await fetchData(); notifyFinanceDataChanged(); })}
    </div>
  );
}

export const inputCls = 'w-full bg-[#0d1117] border border-[#2e3a48] rounded-lg px-3 py-2 text-[12px] text-[#e2e8f0] outline-none focus:border-[#f5a623]/60 placeholder:text-[#5a6878]';
export const labelCls = 'block text-[10px] font-semibold text-[#5a6878] uppercase tracking-wider mb-1';
export const todayISO = () => new Date().toISOString().slice(0, 10);
