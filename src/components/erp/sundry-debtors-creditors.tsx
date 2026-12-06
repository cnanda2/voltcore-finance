'use client';

import { useState, useEffect, useCallback, useMemo } from 'react';
import { Users, AlertCircle, Search } from 'lucide-react';
import TallyImportBar from './_tally-import-bar';
import { fetchLatestTallyImport, inr, type TallyImport, type SundryRecord } from '@/lib/tally-report-client';
import { AddVoucherMenu, VoucherModal } from './_day-book-sources';

type Source = 'erp' | 'tally';
type ErpRow = SundryRecord & { documents: number };
const ACCENT = '#00e676';

type Tab = 'debtors' | 'creditors';

export default function SundryDebtorsCreditors() {
  const [debtors, setDebtors] = useState<TallyImport<SundryRecord> | null>(null);
  const [creditors, setCreditors] = useState<TallyImport<SundryRecord> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<Tab>('debtors');
  const [search, setSearch] = useState('');
  const [erp, setErp] = useState<{ debtors: ErpRow[]; creditors: ErpRow[] }>({ debtors: [], creditors: [] });
  const [picked, setPicked] = useState<Source | null>(null);
  const [adding, setAdding] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [d, c, e] = await Promise.all([
        fetchLatestTallyImport<SundryRecord>('SundryDebtors'),
        fetchLatestTallyImport<SundryRecord>('SundryCreditors'),
        fetch('/api/fin/sundry-balances', { cache: 'no-store' }).then(r => r.json()),
      ]);
      if (!e.success) throw new Error(e.error || 'Failed to load ERP party balances');
      setDebtors(d); setCreditors(c); setErp(e.data); setError('');
    } catch (e: any) { setError(e?.message || 'Failed to load'); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const current = tab === 'debtors' ? debtors : creditors;
  const erpRows = tab === 'debtors' ? erp.debtors : erp.creditors;
  // ERP and Tally hold the same parties, so show one source at a time (default: ERP once it has data).
  const source: Source = picked ?? (erp.debtors.length || erp.creditors.length || !(debtors || creditors) ? 'erp' : 'tally');
  const sourceRows: (SundryRecord & { documents?: number })[] = source === 'erp' ? erpRows : (current?.records ?? []);

  const rows = useMemo(() => sourceRows
    .map((r, i) => ({ key: i, name: r.name, debit: Number(r.debit) || 0, credit: Number(r.credit) || 0, documents: r.documents, closing: (Number(r.debit) || 0) - (Number(r.credit) || 0) }))
    .filter(r => r.closing !== 0)
    .sort((a, b) => Math.abs(b.closing) - Math.abs(a.closing)),
  [sourceRows]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return q ? rows.filter(r => r.name.toLowerCase().includes(q)) : rows;
  }, [rows, search]);

  const net = visible.reduce((s, r) => s + r.closing, 0);
  const dc = (n: number) => `${inr(Math.abs(n))} ${n >= 0 ? 'Dr' : 'Cr'}`;

  if (loading) return <div className="flex items-center justify-center h-64"><div className="w-8 h-8 border-2 border-[#00e676]/30 border-t-[#00e676] rounded-full animate-spin" /></div>;
  if (error) return (
    <div className="p-6 text-center text-[#ff3d3d]">
      <AlertCircle size={32} className="mx-auto mb-2" /><p>{error}</p>
      <button className="vc-btn-primary mt-3" onClick={load}>Retry</button>
    </div>
  );

  const label = tab === 'debtors' ? 'Sundry Debtors' : 'Sundry Creditors';
  return (
    <div className="p-4">
      <div className="flex items-center gap-3 mb-4">
        <div className="w-9 h-9 bg-[#00e676]/10 rounded-xl flex items-center justify-center"><Users size={18} className="text-[#00e676]" /></div>
        <div>
          <h2 className="text-[16px] font-bold text-[#e2e8f0]">Sundry Debtors &amp; Creditors</h2>
          <p className="text-[11px] text-[#5a6878]">Party-wise closing balances from ERP invoices, bills, receipts and payments, or the Tally group summary import</p>
        </div>
        <div className="ml-auto flex items-center gap-2">
          <div className="flex items-center bg-[#0a0d12] border border-[#252e3a] rounded-lg p-0.5">
            {([['erp', 'ERP', erpRows.length], ['tally', 'Tally import', current?.records.length ?? 0]] as const).map(([k, l, n]) => (
              <button key={k} onClick={() => setPicked(k)} className="px-2.5 py-1 rounded-md text-[10px] font-semibold"
                style={source === k ? { background: `${ACCENT}26`, color: ACCENT } : { color: '#8899aa' }}>
                {l} <span className="font-mono opacity-60 ml-0.5">{n}</span>
              </button>
            ))}
          </div>
          <AddVoucherMenu accent={ACCENT} salesOnly onAdd={() => setAdding(true)} label={tab === 'debtors' ? 'Sales Voucher' : 'Purchase Voucher'} />
        </div>
      </div>
      {adding && <VoucherModal mode={tab === 'debtors' ? 'sales' : 'purchase'} onClose={() => setAdding(false)} onSaved={() => { setAdding(false); load(); }} />}

      <div className="flex items-center gap-1.5 mb-3">
        {([['debtors', 'Sundry Debtors', debtors], ['creditors', 'Sundry Creditors', creditors]] as const).map(([k, l, d]) => (
          <button key={k} onClick={() => { setTab(k); setSearch(''); }} className={`px-3 py-1.5 rounded-lg text-[11px] font-semibold ${tab === k ? 'bg-[#00e676]/15 text-[#00e676]' : 'text-[#8899aa] hover:text-[#e2e8f0]'}`}>
            {l} <span className="text-[#5a6878] font-mono ml-1">{source === 'erp' ? (k === 'debtors' ? erp.debtors.length : erp.creditors.length) : d?.records.length ?? 0}</span>
          </button>
        ))}
      </div>

      {source === 'tally' && <TallyImportBar
        key={tab}
        type={tab === 'debtors' ? 'SundryDebtors' : 'SundryCreditors'}
        label={label}
        current={current}
        onImported={load}
        onRefresh={load}
      />}

      <div className="flex items-center gap-2 mb-3 max-w-xs bg-[#0a0d12] border border-[#252e3a] rounded-lg px-3 py-2">
        <Search size={12} className="text-[#5a6878]" />
        <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search party..." className="flex-1 bg-transparent text-[12px] text-[#e2e8f0] placeholder:text-[#5a6878] focus:outline-none" />
      </div>

      <div className="bg-[#161c24] border border-[#252e3a] rounded-xl overflow-hidden">
        <div className="overflow-x-auto max-h-[60vh] overflow-y-auto">
          <table className="w-full text-[11px]">
            <thead className="sticky top-0"><tr className="border-b border-[#252e3a] bg-[#0a0d12]">
              <th className="text-left px-3 py-3 text-[#8899aa] font-semibold uppercase tracking-wider text-[9px] w-12">#</th>
              <th className="text-left px-3 py-3 text-[#8899aa] font-semibold uppercase tracking-wider text-[9px]">Particulars</th>
              {source === 'erp' && <>
                <th className="text-right px-3 py-3 text-[#8899aa] font-semibold uppercase tracking-wider text-[9px]">Documents</th>
                <th className="text-right px-3 py-3 text-[#8899aa] font-semibold uppercase tracking-wider text-[9px]">Debit</th>
                <th className="text-right px-3 py-3 text-[#8899aa] font-semibold uppercase tracking-wider text-[9px]">Credit</th>
              </>}
              <th className="text-right px-3 py-3 text-[#8899aa] font-semibold uppercase tracking-wider text-[9px]">Closing Balance</th>
            </tr></thead>
            <tbody className="divide-y divide-[#1a2028]">
              {visible.map((r, i) => (
                <tr key={r.key} className="hover:bg-[#141920]">
                  <td className="py-2 px-3 text-[#5a6878] font-mono">{i + 1}</td>
                  <td className="py-2 px-3 text-[#e2e8f0] font-medium">{r.name}</td>
                  {source === 'erp' && <>
                    <td className="py-2 px-3 text-right font-mono text-[#5a6878]">{r.documents ?? ''}</td>
                    <td className="py-2 px-3 text-right font-mono text-[#e2e8f0]">{r.debit ? inr(r.debit) : ''}</td>
                    <td className="py-2 px-3 text-right font-mono text-[#e2e8f0]">{r.credit ? inr(r.credit) : ''}</td>
                  </>}
                  <td className={`py-2 px-3 text-right font-mono ${r.closing >= 0 ? 'text-[#00d4ff]' : 'text-[#f5a623]'}`}>{dc(r.closing)}</td>
                </tr>
              ))}
              {visible.length === 0 && (
                <tr><td colSpan={source === 'erp' ? 6 : 3} className="py-12 text-center text-[#5a6878]">
                  {rows.length > 0 ? 'No parties match the search.'
                    : source === 'erp' ? `No open ${tab === 'debtors' ? 'customer invoices' : 'vendor bills'} in the ERP. Switch to Tally import to see an imported group summary.`
                    : `No ${label} imported yet. In Tally open Group Summary → ${label} → Export → Excel, then import it above.`}
                </td></tr>
              )}
            </tbody>
            {visible.length > 0 && (
              <tfoot className="sticky bottom-0"><tr className="border-t-2 border-[#2e3a48] bg-[#0f1318] font-bold">
                <td />
                <td className="py-2.5 px-3 text-[#e2e8f0]">Grand Total ({visible.length} parties)</td>
                {source === 'erp' && <>
                  <td className="py-2.5 px-3 text-right font-mono text-[#5a6878]">{visible.reduce((s, r) => s + (r.documents || 0), 0)}</td>
                  <td className="py-2.5 px-3 text-right font-mono text-[#e2e8f0]">{inr(visible.reduce((s, r) => s + r.debit, 0))}</td>
                  <td className="py-2.5 px-3 text-right font-mono text-[#e2e8f0]">{inr(visible.reduce((s, r) => s + r.credit, 0))}</td>
                </>}
                <td className="py-2.5 px-3 text-right font-mono text-[#e2e8f0]">{dc(net)}</td>
              </tr></tfoot>
            )}
          </table>
        </div>
      </div>
    </div>
  );
}
