'use client';

import { useState, useMemo, Fragment } from 'react';
import { BarChart3, AlertCircle, ChevronRight, ChevronDown } from 'lucide-react';
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Cell } from 'recharts';
import TallyImportBar from './_tally-import-bar';
import { parseTallyDate, finYearOf, rowGroup, isoDay, inr, type DayBookRecord } from '@/lib/tally-report-client';
import { useDayBookSources, SourceToggle, SourceBadge, AddVoucherMenu, VoucherModal } from './_day-book-sources';

const FY_MONTHS = ['April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December', 'January', 'February', 'March'];
const BAR = '#00d4ff';
const CURRENT = '#f5a623';

const lakh = (n: number) => `₹${(n / 100000).toLocaleString('en-IN', { maximumFractionDigits: 1 })}L`;

/** Tally-style Sales Register: monthly Dr / Cr / closing on sales vouchers — ERP-posted plus the Tally Day Book import. */
export default function SalesRegister() {
  const { tally: data, records, counts, loading, error, load, source, setSource } = useDayBookSources();
  const [fy, setFy] = useState('');
  const [adding, setAdding] = useState(false);
  const [openMonth, setOpenMonth] = useState<string | null>(null);

  // Sales vouchers credit the sales ledger; credit notes (returns) debit it.
  const sales = useMemo(() => records
    .filter(r => rowGroup(r) === 'sales')
    .map(r => ({ ...r, d: parseTallyDate(r.date), amount: Number(r.debit) || Number(r.credit) || 0, isReturn: /credit note/i.test(r.vchType || '') }))
    .filter(r => r.d && r.amount > 0) as (DayBookRecord & { d: Date; amount: number; isReturn: boolean })[],
  [records]);

  const years = useMemo(() => [...new Set(sales.map(r => finYearOf(r.d)))].sort().reverse(), [sales]);
  // Chosen FY, falling back to the latest one that has vouchers.
  const activeFy = years.includes(fy) ? fy : (years[0] ?? '');

  const now = new Date();
  const currentKey = finYearOf(now) === activeFy ? FY_MONTHS[(now.getMonth() + 9) % 12] : null;

  const months = useMemo(() => {
    const perMonth = FY_MONTHS.map((month, i) => {
      const inMonth = sales.filter(r => finYearOf(r.d) === activeFy && (r.d.getMonth() + 9) % 12 === i)
        .sort((a, b) => a.d.getTime() - b.d.getTime());
      const debit = inMonth.filter(r => r.isReturn).reduce((s, r) => s + r.amount, 0);
      const credit = inMonth.filter(r => !r.isReturn).reduce((s, r) => s + r.amount, 0);
      return { month, short: month.slice(0, 3), debit, credit, vouchers: inMonth.length, rows: inMonth };
    });
    // Running closing balance (sales less returns) month by month.
    return perMonth.map((m, i) => ({ ...m, closing: perMonth.slice(0, i + 1).reduce((s, x) => s + x.credit - x.debit, 0) }));
  }, [sales, activeFy]);

  const totalDebit = months.reduce((s, m) => s + m.debit, 0);
  const totalCredit = months.reduce((s, m) => s + m.credit, 0);

  if (loading) return <div className="flex items-center justify-center h-64"><div className="w-8 h-8 border-2 border-[#00d4ff]/30 border-t-[#00d4ff] rounded-full animate-spin" /></div>;
  if (error) return (
    <div className="p-6 text-center text-[#ff3d3d]">
      <AlertCircle size={32} className="mx-auto mb-2" /><p>{error}</p>
      <button className="vc-btn-primary mt-3" onClick={load}>Retry</button>
    </div>
  );

  return (
    <div className="p-4">
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 bg-[#00d4ff]/10 rounded-xl flex items-center justify-center"><BarChart3 size={18} className="text-[#00d4ff]" /></div>
          <div>
            <h2 className="text-[16px] font-bold text-[#e2e8f0]">Sales Register</h2>
            <p className="text-[11px] text-[#5a6878]">Month-wise sales vouchers posted in the ERP, plus the Tally Day Book import. Click a month to see its vouchers.</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
        <SourceToggle source={source} setSource={setSource} counts={counts} accent={BAR} />
        <AddVoucherMenu accent={BAR} salesOnly onAdd={() => setAdding(true)} />
        {years.length > 0 && (
          <select value={activeFy} onChange={e => setFy(e.target.value)} className="bg-[#0a0d12] border border-[#252e3a] rounded-lg px-3 py-2 text-[12px] text-[#e2e8f0]">
            {years.map(y => <option key={y} value={y}>FY {y}</option>)}
          </select>
        )}
        </div>
      </div>
      {adding && <VoucherModal mode="sales" onClose={() => setAdding(false)} onSaved={() => { setAdding(false); load(); }} />}

      <TallyImportBar type="DayBook" label="Day Book" current={data} onImported={load} onRefresh={load} />

      {sales.length === 0 ? (
        <div className="bg-[#161c24] border border-[#252e3a] rounded-xl py-14 text-center text-[12px] text-[#5a6878]">
          No sales vouchers yet. Add one with + Sales Voucher, or export the Day Book from Tally (Display → Day Book → Export → Excel) and import it above.
        </div>
      ) : (
        <>
          <div className="bg-[#161c24] border border-[#252e3a] rounded-xl p-4 mb-4">
            <div className="text-[11px] font-semibold text-[#8899aa] mb-2">Monthly sales (credit), FY {activeFy}</div>
            <div className="h-[220px]">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={months} margin={{ top: 8, right: 8, left: 0, bottom: 0 }} barCategoryGap="30%">
                  <CartesianGrid vertical={false} stroke="#252e3a" strokeOpacity={0.5} />
                  <XAxis dataKey="short" tick={{ fill: '#8899aa', fontSize: 10 }} axisLine={{ stroke: '#252e3a' }} tickLine={false} />
                  <YAxis tickFormatter={lakh} tick={{ fill: '#8899aa', fontSize: 10 }} axisLine={false} tickLine={false} width={56} />
                  <Tooltip
                    cursor={{ fill: '#ffffff', fillOpacity: 0.04 }}
                    contentStyle={{ background: '#0f1318', border: '1px solid #2e3a48', borderRadius: 8, fontSize: 11 }}
                    labelStyle={{ color: '#e2e8f0', fontWeight: 600 }}
                    itemStyle={{ color: '#e2e8f0' }}
                    labelFormatter={(_, p) => p?.[0]?.payload?.month ?? ''}
                    formatter={(v: number) => [inr(v), 'Sales']}
                  />
                  <Bar dataKey="credit" radius={[4, 4, 0, 0]} maxBarSize={28}>
                    {months.map(m => <Cell key={m.month} fill={m.month === currentKey ? CURRENT : BAR} />)}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
            {currentKey && <div className="text-[10px] text-[#5a6878] mt-1"><span className="inline-block w-2 h-2 rounded-sm mr-1 align-middle" style={{ background: CURRENT }} />Current month</div>}
          </div>

          <div className="bg-[#161c24] border border-[#252e3a] rounded-xl overflow-hidden">
            <table className="w-full text-[11px]">
              <thead><tr className="border-b border-[#252e3a] bg-[#0a0d12]">
                {['Particulars', 'Vouchers', 'Debit', 'Credit', 'Closing Balance'].map((h, i) => (
                  <th key={h} className={`px-3 py-3 text-[#8899aa] font-semibold uppercase tracking-wider text-[9px] ${i ? 'text-right' : 'text-left'}`}>{h}</th>
                ))}
              </tr></thead>
              <tbody className="divide-y divide-[#1a2028]">
                {months.map(m => {
                  const current = m.month === currentKey;
                  const expanded = openMonth === m.month;
                  return (
                    <Fragment key={m.month}>
                    <tr onClick={() => m.vouchers && setOpenMonth(expanded ? null : m.month)} className={`${current ? 'bg-[#f5a623]/10' : 'hover:bg-[#141920]'} ${m.vouchers ? 'cursor-pointer' : ''}`}>
                      <td className={`py-2 px-3 font-semibold ${current ? 'text-[#f5a623]' : 'text-[#e2e8f0]'}`}>
                        <span className="inline-flex items-center gap-1">
                          {m.vouchers ? (expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />) : <span className="w-3" />}{m.month}
                        </span>
                      </td>
                      <td className="py-2 px-3 text-right font-mono text-[#5a6878]">{m.vouchers || ''}</td>
                      <td className="py-2 px-3 text-right font-mono text-[#e2e8f0]">{m.debit ? inr(m.debit) : ''}</td>
                      <td className="py-2 px-3 text-right font-mono text-[#e2e8f0]">{m.credit ? inr(m.credit) : ''}</td>
                      <td className="py-2 px-3 text-right font-mono text-[#8899aa]">{m.closing ? `${inr(Math.abs(m.closing))} ${m.closing >= 0 ? 'Cr' : 'Dr'}` : ''}</td>
                    </tr>
                    {expanded && <tr><td colSpan={5} className="p-0 bg-[#0f1318]"><MonthVouchers rows={m.rows} /></td></tr>}
                    </Fragment>
                  );
                })}
              </tbody>
              <tfoot><tr className="border-t-2 border-[#2e3a48] bg-[#0f1318] font-bold">
                <td className="py-2.5 px-3 text-[#e2e8f0]">Grand Total</td>
                <td className="py-2.5 px-3 text-right font-mono text-[#5a6878]">{months.reduce((s, m) => s + m.vouchers, 0)}</td>
                <td className="py-2.5 px-3 text-right font-mono text-[#e2e8f0]">{inr(totalDebit)}</td>
                <td className="py-2.5 px-3 text-right font-mono text-[#e2e8f0]">{inr(totalCredit)}</td>
                <td className="py-2.5 px-3 text-right font-mono text-[#00d4ff]">{inr(Math.abs(totalCredit - totalDebit))} {totalCredit - totalDebit >= 0 ? 'Cr' : 'Dr'}</td>
              </tr></tfoot>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

type SalesRow = DayBookRecord & { d: Date; amount: number; isReturn: boolean };

/** A month's vouchers, as Tally shows them when you drill into the register. */
function MonthVouchers({ rows }: { rows: SalesRow[] }) {
  return (
    <table className="w-full text-[10.5px]">
      <thead><tr className="border-b border-[#1a2028]">
        {['Date', 'Particulars', 'Vch Type', 'Vch No.', 'Source', 'Debit', 'Credit'].map((h, i) => (
          <th key={h} className={`px-3 py-2 text-[#5a6878] font-semibold uppercase tracking-wider text-[8.5px] ${i >= 5 ? 'text-right' : 'text-left'} ${i === 0 ? 'pl-8' : ''}`}>{h}</th>
        ))}
      </tr></thead>
      <tbody className="divide-y divide-[#1a2028]">
        {rows.map((r, i) => (
          <tr key={i}>
            <td className="py-1.5 px-3 pl-8 text-[#8899aa] whitespace-nowrap">{isoDay(r.d)}</td>
            <td className="py-1.5 px-3 text-[#e2e8f0]" title={r.narration || undefined}>{r.particulars}</td>
            <td className="py-1.5 px-3 text-[#8899aa]">{r.vchType || '—'}</td>
            <td className="py-1.5 px-3 font-mono text-[#8899aa]">{r.vchNo || '—'}</td>
            <td className="py-1.5 px-3"><SourceBadge source={r.source} /></td>
            <td className="py-1.5 px-3 text-right font-mono text-[#e2e8f0]">{r.isReturn ? inr(r.amount) : ''}</td>
            <td className="py-1.5 px-3 text-right font-mono text-[#e2e8f0]">{r.isReturn ? '' : inr(r.amount)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
