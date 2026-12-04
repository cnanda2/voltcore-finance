'use client';

import { useState, useEffect, useCallback, useMemo } from 'react';
import { BookOpen, AlertCircle, Search } from 'lucide-react';
import TallyImportBar from './_tally-import-bar';
import {
  fetchLatestTallyImport, parseTallyDate, isPurchaseRow, isoDay, inr,
  type TallyImport, type DayBookRecord,
} from '@/lib/tally-report-client';

type Tab = 'sales' | 'purchases' | 'all';

export default function DayBook() {
  const [data, setData] = useState<TallyImport<DayBookRecord> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<Tab>('sales');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [search, setSearch] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try { setData(await fetchLatestTallyImport<DayBookRecord>('DayBook')); setError(''); }
    catch (e: any) { setError(e?.message || 'Failed to load'); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const rows = useMemo(() => (data?.records ?? []).map((r, i) => {
    const d = parseTallyDate(r.date);
    return { ...r, key: i, iso: d ? isoDay(d) : '', debit: Number(r.debit) || 0, credit: Number(r.credit) || 0, purchase: isPurchaseRow(r) };
  }), [data]);

  const counts = useMemo(() => ({ sales: rows.filter(r => !r.purchase).length, purchases: rows.filter(r => r.purchase).length, all: rows.length }), [rows]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter(r =>
      (tab === 'all' || (tab === 'purchases') === r.purchase)
      && (!from || (r.iso && r.iso >= from))
      && (!to || (r.iso && r.iso <= to))
      && (!q || `${r.particulars} ${r.vchNo} ${r.vchType}`.toLowerCase().includes(q)),
    );
  }, [rows, tab, from, to, search]);

  const totalDebit = visible.reduce((s, r) => s + r.debit, 0);
  const totalCredit = visible.reduce((s, r) => s + r.credit, 0);

  if (loading) return <div className="flex items-center justify-center h-64"><div className="w-8 h-8 border-2 border-[#a78bfa]/30 border-t-[#a78bfa] rounded-full animate-spin" /></div>;
  if (error) return (
    <div className="p-6 text-center text-[#ff3d3d]">
      <AlertCircle size={32} className="mx-auto mb-2" /><p>{error}</p>
      <button className="vc-btn-primary mt-3" onClick={load}>Retry</button>
    </div>
  );

  const dateInput = 'bg-[#0a0d12] border border-[#252e3a] rounded-lg px-2.5 py-1.5 text-[11px] text-[#e2e8f0]';
  return (
    <div className="p-4">
      <div className="flex items-center gap-3 mb-4">
        <div className="w-9 h-9 bg-[#a78bfa]/10 rounded-xl flex items-center justify-center"><BookOpen size={18} className="text-[#a78bfa]" /></div>
        <div>
          <h2 className="text-[16px] font-bold text-[#e2e8f0]">Day Book</h2>
          <p className="text-[11px] text-[#5a6878]">Voucher-by-voucher listing from the Tally Day Book export</p>
        </div>
      </div>

      <TallyImportBar type="DayBook" label="Day Book" current={data} onImported={load} onRefresh={load} />

      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div className="flex items-center gap-1.5">
          {([['sales', 'Sales'], ['purchases', 'Purchases'], ['all', 'All']] as const).map(([k, label]) => (
            <button key={k} onClick={() => setTab(k)} className={`px-3 py-1.5 rounded-lg text-[11px] font-semibold ${tab === k ? 'bg-[#a78bfa]/15 text-[#a78bfa]' : 'text-[#8899aa] hover:text-[#e2e8f0]'}`}>
              {label} <span className="text-[#5a6878] font-mono ml-1">{counts[k]}</span>
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-2 bg-[#0a0d12] border border-[#252e3a] rounded-lg px-2.5 py-1.5">
            <Search size={11} className="text-[#5a6878]" />
            <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Party / voucher no." className="bg-transparent text-[11px] text-[#e2e8f0] placeholder:text-[#5a6878] focus:outline-none w-36" />
          </div>
          <input type="date" value={from} onChange={e => setFrom(e.target.value)} className={dateInput} title="From" />
          <span className="text-[#5a6878] text-[11px]">to</span>
          <input type="date" value={to} onChange={e => setTo(e.target.value)} className={dateInput} title="To" />
          {(from || to) && <button onClick={() => { setFrom(''); setTo(''); }} className="text-[10px] text-[#8899aa] hover:text-[#e2e8f0]">Clear</button>}
        </div>
      </div>

      <div className="bg-[#161c24] border border-[#252e3a] rounded-xl overflow-hidden">
        <div className="overflow-x-auto max-h-[60vh] overflow-y-auto">
          <table className="w-full text-[11px]">
            <thead className="sticky top-0"><tr className="border-b border-[#252e3a] bg-[#0a0d12]">
              {['Date', 'Particulars', 'Vch Type', 'Vch No.', 'Debit', 'Credit'].map((h, i) => (
                <th key={h} className={`px-3 py-3 text-[#8899aa] font-semibold uppercase tracking-wider text-[9px] ${i >= 4 ? 'text-right' : 'text-left'}`}>{h}</th>
              ))}
            </tr></thead>
            <tbody className="divide-y divide-[#1a2028]">
              {visible.map(r => (
                <tr key={r.key} className="hover:bg-[#141920]">
                  <td className="py-2 px-3 text-[#8899aa] whitespace-nowrap">{r.iso || r.date}</td>
                  <td className="py-2 px-3 text-[#e2e8f0] font-medium">{r.particulars}</td>
                  <td className="py-2 px-3 text-[#8899aa]">{r.vchType || '—'}</td>
                  <td className="py-2 px-3 font-mono text-[#8899aa]">{r.vchNo || '—'}</td>
                  <td className="py-2 px-3 text-right font-mono text-[#e2e8f0]">{r.debit ? inr(r.debit) : ''}</td>
                  <td className="py-2 px-3 text-right font-mono text-[#e2e8f0]">{r.credit ? inr(r.credit) : ''}</td>
                </tr>
              ))}
              {visible.length === 0 && (
                <tr><td colSpan={6} className="py-12 text-center text-[#5a6878]">
                  {rows.length === 0 ? 'No Day Book imported yet. Export it from Tally as Excel and import it above.' : 'No vouchers match the filters.'}
                </td></tr>
              )}
            </tbody>
            {visible.length > 0 && (
              <tfoot className="sticky bottom-0"><tr className="border-t-2 border-[#2e3a48] bg-[#0f1318] font-bold">
                <td colSpan={4} className="py-2.5 px-3 text-[#e2e8f0]">Total ({visible.length} vouchers)</td>
                <td className="py-2.5 px-3 text-right font-mono text-[#e2e8f0]">{inr(totalDebit)}</td>
                <td className="py-2.5 px-3 text-right font-mono text-[#e2e8f0]">{inr(totalCredit)}</td>
              </tr></tfoot>
            )}
          </table>
        </div>
      </div>
    </div>
  );
}
