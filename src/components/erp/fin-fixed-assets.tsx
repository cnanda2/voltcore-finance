'use client';

import { useState, useEffect, useCallback, useMemo } from 'react';
import { Building, Plus, Pencil, Trash2, Calculator, LogOut, Search, ListOrdered } from 'lucide-react';
import { toast } from 'sonner';
import {
  finApi, useFinAccounts, useFinSites, AccountPicker, guessAccount, PageHeader, Modal, Spinner, StatusBadge,
  inputCls, labelCls, btnPrimary, btnGhost, thCls, tableWrap, inr, fmtDate, todayISO, lastMonth, type FinAccountOpt, type FinSiteOpt,
} from './_fin-ui';
import { ExportButton, type ExportColumn } from './_import-export';
import { notifyFinanceDataChanged } from '@/store/erp-store';

interface Asset {
  id: number; assetCode: string; name: string; category: string; serialNo: string | null; acquisitionDate: string;
  cost: number; salvageValue: number; usefulLife: number; depreciationMethod: string; siteId: number | null;
  custodian: string | null; jobCode: string | null; status: string; assetAccountCode: string; accumulatedAccountCode: string | null;
  openingAccumulated: number; disposedDate: string | null; disposalAmount: number | null; disposalEntryNo: string | null;
  accumulated: number; bookValue: number; lastDepreciatedPeriod: string | null; depreciationCount: number;
  site: { siteCode: string; name: string } | null;
}
interface PreviewRow { assetId: number; assetCode: string; name: string; amount: number; accumulatedBefore: number; bookValueAfter: number; skipped?: string; siteId: number | null }

const COLUMNS: ExportColumn<Asset>[] = [
  { header: 'Code', accessor: 'assetCode' }, { header: 'Name', accessor: 'name' }, { header: 'Category', accessor: 'category' },
  { header: 'Acquired', accessor: r => r.acquisitionDate.slice(0, 10) }, { header: 'Cost', accessor: 'cost' }, { header: 'Salvage', accessor: 'salvageValue' },
  { header: 'Life (yrs)', accessor: 'usefulLife' }, { header: 'Method', accessor: 'depreciationMethod' }, { header: 'Accumulated Dep.', accessor: 'accumulated' },
  { header: 'Book Value', accessor: 'bookValue' }, { header: 'Site', accessor: r => r.site?.siteCode || '' }, { header: 'Status', accessor: 'status' },
];

export default function FinFixedAssets() {
  const { accounts } = useFinAccounts();
  const sites = useFinSites();
  const [rows, setRows] = useState<Asset[]>([]);
  const [categories, setCategories] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('Active');
  const [editing, setEditing] = useState<Asset | 'new' | null>(null);
  const [runOpen, setRunOpen] = useState(false);
  const [disposing, setDisposing] = useState<Asset | null>(null);
  const [schedule, setSchedule] = useState<Asset | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const j = await finApi<Asset[]>('/api/fin/fixed-assets');
      if (j.success && j.data) { setRows(j.data); setCategories(j.categories || []); } else toast.error(j.error || 'Failed to load fixed assets');
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter(r => (status === 'all' || r.status === status) && (!q || `${r.assetCode} ${r.name} ${r.category} ${r.serialNo || ''}`.toLowerCase().includes(q)));
  }, [rows, search, status]);
  const totals = shown.reduce((s, r) => ({ cost: s.cost + r.cost, acc: s.acc + r.accumulated, book: s.book + r.bookValue }), { cost: 0, acc: 0, book: 0 });

  const remove = async (a: Asset) => {
    if (!confirm(`Delete ${a.assetCode} — ${a.name}?`)) return;
    const j = await finApi(`/api/fin/fixed-assets?id=${a.id}`, 'DELETE');
    if (j.success) { toast.success('Asset deleted'); load(); } else toast.error(j.error || 'Delete failed');
  };

  return (
    <div className="p-4">
      <PageHeader icon={Building} title="Fixed Assets" subtitle="Fixed asset register with monthly depreciation and disposal, posted to the general ledger." onRefresh={load}>
        <ExportButton records={shown} columns={COLUMNS} filename="fixed-assets" />
        <button onClick={() => setRunOpen(true)} className={btnGhost}><Calculator size={13} /> Run Depreciation</button>
        <button onClick={() => setEditing('new')} className={btnPrimary}><Plus size={13} /> New Asset</button>
      </PageHeader>

      <div className="grid grid-cols-3 gap-2 mb-3">
        {[['Cost', totals.cost, '#e2e8f0'], ['Accumulated depreciation', totals.acc, '#ff7a45'], ['Net book value', totals.book, '#00e676']].map(([l, v, c]) => (
          <div key={l as string} className="vc-stat-card"><div className="text-[9px] uppercase tracking-wider text-[#5a6878] font-semibold">{l}</div><div className="text-[16px] font-bold font-mono" style={{ color: c as string }}>{inr(v as number)}</div></div>
        ))}
      </div>

      <div className="flex items-center gap-2 mb-3 flex-wrap">
        <div className="flex items-center gap-2 w-64 bg-[#0a0d12] border border-[#252e3a] rounded-lg px-3 py-2">
          <Search size={12} className="text-[#5a6878]" />
          <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search code, name, serial…" className="flex-1 bg-transparent text-[12px] text-[#e2e8f0] placeholder:text-[#5a6878] focus:outline-none" />
        </div>
        {['Active', 'Disposed', 'Retired', 'all'].map(s => (
          <button key={s} onClick={() => setStatus(s)} className={`px-2.5 py-1 rounded-lg text-[11px] ${status === s ? 'bg-[#f5a623]/15 text-[#f5a623] font-semibold' : 'text-[#8899aa] hover:text-[#e2e8f0]'}`}>{s === 'all' ? 'All' : s}</button>
        ))}
      </div>

      {loading ? <Spinner /> : (
        <div className={tableWrap}>
          <table className="w-full text-[11px]">
            <thead><tr className="bg-[#0a0d12] border-b border-[#252e3a]">{['Code', 'Asset', 'Category', 'Acquired', 'Cost', 'Method / Life', 'Accum. Dep.', 'Book Value', 'Last run', 'Site', 'Status', ''].map(h => <th key={h} className={thCls}>{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-[#1a2028]">
              {shown.map(a => (
                <tr key={a.id} className="hover:bg-[#141920]">
                  <td className="px-3 py-2 font-mono text-[#f5a623]">{a.assetCode}</td>
                  <td className="px-3 py-2"><div className="text-[#e2e8f0]">{a.name}</div>{a.serialNo && <div className="text-[9px] text-[#5a6878]">S/N {a.serialNo}</div>}</td>
                  <td className="px-3 py-2 text-[#8899aa]">{a.category}</td>
                  <td className="px-3 py-2 text-[#8899aa] whitespace-nowrap">{fmtDate(a.acquisitionDate)}</td>
                  <td className="px-3 py-2 font-mono text-[#e2e8f0]">{inr(a.cost)}</td>
                  <td className="px-3 py-2 text-[#8899aa] whitespace-nowrap">{a.depreciationMethod === 'Straight Line' ? 'SLM' : 'WDV (DDB)'} · {a.usefulLife}y</td>
                  <td className="px-3 py-2 font-mono text-[#ff7a45]">{inr(a.accumulated)}</td>
                  <td className="px-3 py-2 font-mono text-[#00e676] font-semibold">{inr(a.bookValue)}</td>
                  <td className="px-3 py-2 text-[#8899aa] font-mono">{a.lastDepreciatedPeriod || '—'}</td>
                  <td className="px-3 py-2 text-[#8899aa]">{a.site?.siteCode || '—'}</td>
                  <td className="px-3 py-2"><StatusBadge status={a.status} /></td>
                  <td className="px-3 py-2">
                    <div className="flex items-center gap-1 justify-end">
                      <button onClick={() => setSchedule(a)} className="p-1 rounded text-[#5a6878] hover:text-[#00d4ff]" title="Depreciation schedule"><ListOrdered size={12} /></button>
                      {a.status === 'Active' && <>
                        <button onClick={() => setEditing(a)} className="p-1 rounded text-[#5a6878] hover:text-[#f5a623]" title="Edit"><Pencil size={12} /></button>
                        <button onClick={() => setDisposing(a)} className="p-1 rounded text-[#5a6878] hover:text-[#a78bfa]" title="Dispose / sell"><LogOut size={12} /></button>
                      </>}
                      {a.depreciationCount === 0 && a.status !== 'Disposed' && <button onClick={() => remove(a)} className="p-1 rounded text-[#5a6878] hover:text-[#ff3d3d]" title="Delete"><Trash2 size={12} /></button>}
                    </div>
                  </td>
                </tr>
              ))}
              {shown.length === 0 && <tr><td colSpan={12} className="px-3 py-10 text-center text-[#5a6878]">{rows.length ? 'No assets match.' : 'No fixed assets registered yet.'}</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {editing && <AssetForm target={editing === 'new' ? null : editing} categories={categories} accounts={accounts} sites={sites} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); notifyFinanceDataChanged(); load(); }} />}
      {runOpen && <DepreciationRun accounts={accounts} sites={sites} onClose={() => setRunOpen(false)} onPosted={() => { setRunOpen(false); notifyFinanceDataChanged(); load(); }} />}
      {disposing && <DisposeForm asset={disposing} accounts={accounts} sites={sites} onClose={() => setDisposing(null)} onSaved={() => { setDisposing(null); notifyFinanceDataChanged(); load(); }} />}
      {schedule && <ScheduleView asset={schedule} onClose={() => setSchedule(null)} />}
    </div>
  );
}

function AssetForm({ target, categories, accounts, sites, onClose, onSaved }: { target: Asset | null; categories: string[]; accounts: FinAccountOpt[]; sites: FinSiteOpt[]; onClose: () => void; onSaved: () => void }) {
  const locked = !!target && target.depreciationCount > 0;
  const [f, setF] = useState({
    name: target?.name ?? '', category: target?.category ?? categories[0] ?? '', serialNo: target?.serialNo ?? '',
    acquisitionDate: target?.acquisitionDate.slice(0, 10) ?? todayISO(), cost: String(target?.cost ?? ''), salvageValue: String(target?.salvageValue ?? '0'),
    usefulLife: String(target?.usefulLife ?? '5'), depreciationMethod: target?.depreciationMethod ?? 'Straight Line',
    openingAccumulated: String(target?.openingAccumulated ?? '0'), assetAccountCode: target?.assetAccountCode ?? '1006',
    siteId: target?.siteId ? String(target.siteId) : '', custodian: target?.custodian ?? '', jobCode: target?.jobCode ?? '',
  });
  const [postAcq, setPostAcq] = useState(false);
  const [creditAccount, setCreditAccount] = useState('');
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true);
    const j = await finApi('/api/fin/fixed-assets', target ? 'PUT' : 'POST', {
      id: target?.id, ...f, siteId: f.siteId ? Number(f.siteId) : null,
      ...(postAcq && !target ? { postAcquisition: { creditAccountCode: creditAccount } } : {}),
    });
    setSaving(false);
    if (j.success) { toast.success(target ? 'Asset updated' : `Asset ${j.data.assetCode} registered`); onSaved(); } else toast.error(j.error || 'Save failed');
  };
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  return (
    <Modal wide title={target ? `Edit ${target.assetCode}` : 'Register Fixed Asset'} onClose={onClose}
      footer={<><button onClick={onClose} className={btnGhost}>Cancel</button><button onClick={save} disabled={saving} className={btnPrimary}>{saving ? 'Saving…' : 'Save'}</button></>}>
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        <div className="md:col-span-2"><label className={labelCls}>Asset name</label><input className={inputCls} value={f.name} onChange={set('name')} autoFocus /></div>
        <div><label className={labelCls}>Category</label><input list="fa-cats" className={inputCls} value={f.category} onChange={set('category')} /><datalist id="fa-cats">{categories.map(c => <option key={c} value={c} />)}</datalist></div>
        <div><label className={labelCls}>Serial no.</label><input className={inputCls} value={f.serialNo} onChange={set('serialNo')} /></div>
        <div><label className={labelCls}>Custodian</label><input className={inputCls} value={f.custodian} onChange={set('custodian')} /></div>
        <div><label className={labelCls}>Site</label><select className={inputCls} value={f.siteId} onChange={set('siteId')}><option value="">— None —</option>{sites.map(s => <option key={s.id} value={s.id}>{s.siteCode} — {s.name}</option>)}</select></div>
      </div>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <div><label className={labelCls}>Acquisition date</label><input type="date" className={inputCls} value={f.acquisitionDate} onChange={set('acquisitionDate')} disabled={locked} /></div>
        <div><label className={labelCls}>Cost (₹)</label><input type="number" min="0" step="0.01" className={inputCls} value={f.cost} onChange={set('cost')} disabled={locked} /></div>
        <div><label className={labelCls}>Salvage value (₹)</label><input type="number" min="0" step="0.01" className={inputCls} value={f.salvageValue} onChange={set('salvageValue')} disabled={locked} /></div>
        <div><label className={labelCls}>Useful life (years)</label><input type="number" min="1" className={inputCls} value={f.usefulLife} onChange={set('usefulLife')} disabled={locked} /></div>
        <div><label className={labelCls}>Method</label><select className={inputCls} value={f.depreciationMethod} onChange={set('depreciationMethod')} disabled={locked}><option value="Straight Line">Straight Line (SLM)</option><option value="Double Declining">Written Down Value (double declining)</option></select></div>
        <div><label className={labelCls}>Dep. already booked (₹)</label><input type="number" min="0" step="0.01" className={inputCls} value={f.openingAccumulated} onChange={set('openingAccumulated')} disabled={locked} title="Accumulated depreciation booked before this asset was registered here" /></div>
        <div className="col-span-2"><label className={labelCls}>Asset GL account</label><AccountPicker accounts={accounts} value={f.assetAccountCode} onChange={v => setF({ ...f, assetAccountCode: v })} filter={a => a.type === 'Asset'} /></div>
      </div>
      {locked && <p className="text-[10px] text-[#f5a623]">Depreciation has been posted, so cost, life, method and dates are locked.</p>}
      {!target && (
        <div className="rounded-lg border border-[#252e3a] p-3 space-y-2">
          <label className="flex items-center gap-2 text-[11px] text-[#e2e8f0]"><input type="checkbox" className="accent-[#f5a623]" checked={postAcq} onChange={e => setPostAcq(e.target.checked)} /> Also post the purchase to the GL (Dr asset account)</label>
          {postAcq && <div><label className={labelCls}>Credit account (bank, vendor payable, CWIP…)</label><AccountPicker accounts={accounts} value={creditAccount} onChange={setCreditAccount} /></div>}
          {!postAcq && <p className="text-[10px] text-[#5a6878]">Leave unticked if the purchase was already booked through a purchase bill or journal.</p>}
        </div>
      )}
    </Modal>
  );
}

function DepreciationRun({ accounts, sites, onClose, onPosted }: { accounts: FinAccountOpt[]; sites: FinSiteOpt[]; onClose: () => void; onPosted: () => void }) {
  const [period, setPeriod] = useState(lastMonth());
  const [rows, setRows] = useState<PreviewRow[]>([]);
  const [total, setTotal] = useState(0);
  const [expenseSel, setExpense] = useState('');
  const [accumSel, setAccum] = useState('');
  // Pre-select likely accounts by name until the user picks.
  const expense = expenseSel || guessAccount(accounts, /depreciation/i, ['Expense']);
  const accum = accumSel || guessAccount(accounts, /accumulated|provision for dep/i, ['Asset', 'Liability']);
  const [defaultSite, setDefaultSite] = useState('');
  const [posting, setPosting] = useState(false);

  useEffect(() => {
    finApi<{ rows: PreviewRow[]; total: number }>(`/api/fin/fixed-assets/depreciation?period=${period}`).then(j => {
      if (j.success && j.data) { setRows(j.data.rows); setTotal(j.data.total); } else toast.error(j.error || 'Preview failed');
    });
  }, [period]);

  const charged = rows.filter(r => r.amount > 0);
  const needsSite = charged.some(r => !r.siteId);
  const post = async () => {
    setPosting(true);
    const j = await finApi('/api/fin/fixed-assets/depreciation', 'POST', { period, expenseAccountCode: expense, accumulatedAccountCode: accum, defaultSiteId: defaultSite ? Number(defaultSite) : null });
    setPosting(false);
    if (j.success) { toast.success(`Depreciation of ${inr(j.data.total)} posted (${j.data.entries.map((e: any) => e.entryNo).join(', ')})`); onPosted(); } else toast.error(j.error || 'Posting failed');
  };

  return (
    <Modal wide title="Run Monthly Depreciation" onClose={onClose}
      footer={<><button onClick={onClose} className={btnGhost}>Cancel</button><button onClick={post} disabled={posting || !charged.length} className={btnPrimary}>{posting ? 'Posting…' : `Post ${inr(total)}`}</button></>}>
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        <div><label className={labelCls}>Month</label><input type="month" className={inputCls} value={period} max={lastMonth()} onChange={e => setPeriod(e.target.value)} /></div>
        <div><label className={labelCls}>Depreciation expense account</label><AccountPicker accounts={accounts} value={expense} onChange={setExpense} filter={a => a.type === 'Expense'} /></div>
        <div><label className={labelCls}>Accumulated depreciation account</label><AccountPicker accounts={accounts} value={accum} onChange={setAccum} filter={a => a.type === 'Asset' || a.type === 'Liability'} /></div>
      </div>
      {needsSite && <div><label className={labelCls}>Site for assets without one</label><select className={inputCls} value={defaultSite} onChange={e => setDefaultSite(e.target.value)}><option value="">— Select —</option>{sites.map(s => <option key={s.id} value={s.id}>{s.siteCode} — {s.name}</option>)}</select></div>}
      <div className="border border-[#252e3a] rounded-lg overflow-x-auto max-h-[320px]">
        <table className="w-full text-[11px]">
          <thead className="sticky top-0 bg-[#0a0d12]"><tr>{['Asset', 'Accum. before', 'This month', 'Book value after', 'Note'].map(h => <th key={h} className={thCls}>{h}</th>)}</tr></thead>
          <tbody className="divide-y divide-[#1a2028]">
            {rows.map(r => (
              <tr key={r.assetId} className={r.amount ? '' : 'opacity-50'}>
                <td className="px-3 py-1.5 text-[#e2e8f0]"><span className="font-mono text-[#f5a623]">{r.assetCode}</span> {r.name}</td>
                <td className="px-3 py-1.5 font-mono text-[#8899aa]">{inr(r.accumulatedBefore)}</td>
                <td className="px-3 py-1.5 font-mono text-[#ff7a45] font-semibold">{r.amount ? inr(r.amount) : '—'}</td>
                <td className="px-3 py-1.5 font-mono text-[#e2e8f0]">{inr(r.bookValueAfter)}</td>
                <td className="px-3 py-1.5 text-[10px] text-[#5a6878]">{r.skipped || ''}</td>
              </tr>
            ))}
            {rows.length === 0 && <tr><td colSpan={5} className="px-3 py-6 text-center text-[#5a6878]">No active assets.</td></tr>}
          </tbody>
        </table>
      </div>
      <p className="text-[10px] text-[#5a6878]">Posts one journal per site, dated the last day of the month: Dr depreciation expense / Cr accumulated depreciation. A full month is charged in the month of purchase. Run months in order. The run is blocked if the month is in a locked period.</p>
    </Modal>
  );
}

function DisposeForm({ asset, accounts, sites, onClose, onSaved }: { asset: Asset; accounts: FinAccountOpt[]; sites: FinSiteOpt[]; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ date: todayISO(), saleAmount: '0', bankAccountCode: '1002', gainLossAccountCode: '', accumulatedAccountCode: asset.accumulatedAccountCode || '', siteId: '' });
  const [saving, setSaving] = useState(false);
  const gainLossAccountCode = f.gainLossAccountCode || guessAccount(accounts, /(profit|loss|gain).*(sale|disposal)|disposal/i, ['Income', 'Expense']);
  const result = Math.round(((Number(f.saleAmount) || 0) + asset.accumulated - asset.cost) * 100) / 100;
  const save = async () => {
    if (!confirm(`Dispose ${asset.assetCode}? This posts the disposal journal and cannot be edited afterwards.`)) return;
    setSaving(true);
    const j = await finApi('/api/fin/fixed-assets/dispose', 'POST', { id: asset.id, ...f, gainLossAccountCode, saleAmount: Number(f.saleAmount) || 0, siteId: f.siteId ? Number(f.siteId) : null });
    setSaving(false);
    if (j.success) { toast.success(`${asset.assetCode} disposed`); onSaved(); } else toast.error(j.error || 'Disposal failed');
  };
  return (
    <Modal title={`Dispose ${asset.assetCode} — ${asset.name}`} onClose={onClose}
      footer={<><button onClick={onClose} className={btnGhost}>Cancel</button><button onClick={save} disabled={saving} className={btnPrimary}>{saving ? 'Posting…' : 'Post Disposal'}</button></>}>
      <div className="grid grid-cols-3 gap-2 text-[11px]">
        <div className="rounded-lg bg-[#0a0d12] border border-[#252e3a] p-2"><div className="text-[9px] uppercase text-[#5a6878]">Cost</div><div className="font-mono text-[#e2e8f0]">{inr(asset.cost)}</div></div>
        <div className="rounded-lg bg-[#0a0d12] border border-[#252e3a] p-2"><div className="text-[9px] uppercase text-[#5a6878]">Accum. dep.</div><div className="font-mono text-[#ff7a45]">{inr(asset.accumulated)}</div></div>
        <div className="rounded-lg bg-[#0a0d12] border border-[#252e3a] p-2"><div className="text-[9px] uppercase text-[#5a6878]">Book value</div><div className="font-mono text-[#00e676]">{inr(asset.bookValue)}</div></div>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div><label className={labelCls}>Disposal date</label><input type="date" className={inputCls} value={f.date} onChange={e => setF({ ...f, date: e.target.value })} /></div>
        <div><label className={labelCls}>Sale proceeds (₹, 0 if scrapped)</label><input type="number" min="0" step="0.01" className={inputCls} value={f.saleAmount} onChange={e => setF({ ...f, saleAmount: e.target.value })} /></div>
      </div>
      {Number(f.saleAmount) > 0 && <div><label className={labelCls}>Proceeds received in</label><AccountPicker accounts={accounts} value={f.bankAccountCode} onChange={v => setF({ ...f, bankAccountCode: v })} filter={a => a.type === 'Asset'} /></div>}
      {!asset.accumulatedAccountCode && asset.accumulated > 0 && <div><label className={labelCls}>Accumulated depreciation account</label><AccountPicker accounts={accounts} value={f.accumulatedAccountCode} onChange={v => setF({ ...f, accumulatedAccountCode: v })} /></div>}
      <div><label className={labelCls}>{result >= 0 ? `Gain on disposal ${inr(result)} — credit to` : `Loss on disposal ${inr(-result)} — debit to`}</label><AccountPicker accounts={accounts} value={gainLossAccountCode} onChange={v => setF({ ...f, gainLossAccountCode: v })} filter={a => a.type === 'Income' || a.type === 'Expense'} /></div>
      {!asset.siteId && <div><label className={labelCls}>Book under site</label><select className={inputCls} value={f.siteId} onChange={e => setF({ ...f, siteId: e.target.value })}><option value="">— Select —</option>{sites.map(s => <option key={s.id} value={s.id}>{s.siteCode} — {s.name}</option>)}</select></div>}
    </Modal>
  );
}

function ScheduleView({ asset, onClose }: { asset: Asset; onClose: () => void }) {
  const [lines, setLines] = useState<{ period: string; amount: number; bookValue: number; journalEntryNo: string | null }[] | null>(null);
  useEffect(() => {
    finApi<{ schedule: any[] }>(`/api/fin/fixed-assets?id=${asset.id}`).then(j => { if (j.success && j.data) setLines(j.data.schedule); else toast.error(j.error || 'Failed to load schedule'); });
  }, [asset.id]);
  return (
    <Modal title={`Depreciation schedule — ${asset.assetCode} ${asset.name}`} onClose={onClose}>
      {!lines ? <Spinner /> : (
        <div className="border border-[#252e3a] rounded-lg overflow-hidden">
          <table className="w-full text-[11px]">
            <thead className="bg-[#0a0d12]"><tr>{['Month', 'Depreciation', 'Book value', 'Journal'].map(h => <th key={h} className={thCls}>{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-[#1a2028]">
              {asset.openingAccumulated > 0 && <tr><td className="px-3 py-1.5 text-[#8899aa]">Opening</td><td className="px-3 py-1.5 font-mono text-[#ff7a45]">{inr(asset.openingAccumulated)}</td><td className="px-3 py-1.5 font-mono text-[#e2e8f0]">{inr(asset.cost - asset.openingAccumulated)}</td><td /></tr>}
              {lines.map(l => (
                <tr key={l.period}><td className="px-3 py-1.5 font-mono text-[#8899aa]">{l.period}</td><td className="px-3 py-1.5 font-mono text-[#ff7a45]">{inr(l.amount)}</td><td className="px-3 py-1.5 font-mono text-[#e2e8f0]">{inr(l.bookValue)}</td><td className="px-3 py-1.5 font-mono text-[#5a6878]">{l.journalEntryNo || '—'}</td></tr>
              ))}
              {lines.length === 0 && asset.openingAccumulated === 0 && <tr><td colSpan={4} className="px-3 py-6 text-center text-[#5a6878]">No depreciation posted yet.</td></tr>}
              {asset.disposedDate && <tr><td className="px-3 py-1.5 text-[#ff3d3d]">Disposed {fmtDate(asset.disposedDate)}</td><td colSpan={2} className="px-3 py-1.5 text-[#8899aa]">Proceeds {inr(asset.disposalAmount || 0)}</td><td className="px-3 py-1.5 font-mono text-[#5a6878]">{asset.disposalEntryNo}</td></tr>}
            </tbody>
          </table>
        </div>
      )}
    </Modal>
  );
}
