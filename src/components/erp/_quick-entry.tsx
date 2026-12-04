'use client';

import { useState, useEffect, useMemo, useCallback } from 'react';
import { Plus, Trash2, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import SiteJobDropdown from './_site-job-dropdown';
import { SearchableSelect } from './_form-controls';
import { inputCls, labelCls, todayISO, inr } from './_gl-voucher-register';
import { getCurrentUserEmail } from '@/lib/current-user';
import { notifyFinanceDataChanged } from '@/store/erp-store';

interface Party { id: number; name: string; partyType?: string; gstin?: string | null; }
interface TaxCode { id: number; code: string; description: string; cgstRate: number; sgstRate: number; igstRate: number; cessRate: number; status: string; }
interface Line { key: number; description: string; quantity: string; rate: string; }
interface Recent { id: number; no: string; party: string; date: string; amount: number; tax: number; total: number; status: string; }

const MODES = {
  sales: {
    partyType: 'Customer', partyLabel: 'Customer', endpoint: '/api/accounts-receivable', accent: '#00e676',
    gl: (tax: boolean) => tax ? 'Dr Accounts Receivable · Cr Sales Revenue · Cr Output GST' : 'Dr Accounts Receivable · Cr Sales Revenue',
  },
  purchase: {
    partyType: 'Vendor', partyLabel: 'Vendor', endpoint: '/api/accounts-payable', accent: '#ff7a45',
    gl: (tax: boolean) => tax ? 'Dr Purchases (Inventory) · Dr Input GST · Cr Vendor Payable' : 'Dr Purchases (Inventory) · Cr Vendor Payable',
  },
} as const;

const blankLine = (): Line => ({ key: Date.now() + Math.random(), description: '', quantity: '1', rate: '' });
const addDays = (iso: string, days: number) => { const d = new Date(iso); d.setDate(d.getDate() + days); return d.toISOString().slice(0, 10); };

/**
 * Direct sales / purchase voucher: party + items + GST → one AR invoice or AP
 * bill, which the existing AR/AP endpoints post to the GL. Skips the
 * SO→Invoice and PR→PO workflows.
 */
export default function QuickEntry({ mode }: { mode: 'sales' | 'purchase' }) {
  const cfg = MODES[mode];
  const [parties, setParties] = useState<Party[]>([]);
  const [taxCodes, setTaxCodes] = useState<TaxCode[]>([]);
  const [recent, setRecent] = useState<Recent[]>([]);
  const [site, setSite] = useState<{ siteId: number | null; jobId: number | null }>({ siteId: null, jobId: null });
  const [jobCode, setJobCode] = useState<string | null>(null);
  const [f, setF] = useState({ partyId: '', date: todayISO(), dueDate: addDays(todayISO(), 30), refNo: '', taxCodeId: '', narration: '' });
  const [lines, setLines] = useState<Line[]>([blankLine()]);
  const [saving, setSaving] = useState(false);

  const loadRecent = useCallback(async () => {
    try {
      const j = await fetch(cfg.endpoint, { cache: 'no-store' }).then(r => r.json());
      if (!j.success) return;
      const rows: Recent[] = (j.data as any[]).map(r => mode === 'sales'
        ? { id: r.id, no: r.invoiceNo, party: r.client, date: r.createdAt, amount: r.amount, tax: r.tax, total: r.totalAmount, status: r.status }
        : { id: r.id, no: r.billNo, party: r.vendor, date: r.billDate || r.createdAt, amount: r.amount, tax: r.tax, total: r.totalAmount, status: r.status });
      rows.sort((a, b) => b.id - a.id);
      setRecent(rows.slice(0, 10));
    } catch { /* recent list is informational only */ }
  }, [cfg.endpoint, mode]);

  useEffect(() => {
    fetch('/api/fin/parties').then(r => r.json()).then(j => { if (j.success) setParties(j.data); }).catch(() => toast.error('Failed to load parties'));
    fetch('/api/fin/tax-codes', { headers: { 'x-actor-email': getCurrentUserEmail() } }).then(r => r.json()).then(j => {
      if (j.success && Array.isArray(j.data)) setTaxCodes(j.data.filter((t: TaxCode) => t.status === 'Approved'));
    }).catch(() => {});
    loadRecent();
  }, [loadRecent]);

  const partyOptions = useMemo(() => {
    const typed = parties.filter(p => p.partyType === cfg.partyType);
    return (typed.length ? typed : parties).map(p => ({ value: String(p.id), label: p.name, sublabel: p.gstin || undefined }));
  }, [parties, cfg.partyType]);

  const lineAmount = (l: Line) => (Number(l.quantity) || 0) * (Number(l.rate) || 0);
  const subtotal = Math.round(lines.reduce((s, l) => s + lineAmount(l), 0) * 100) / 100;
  const taxCode = taxCodes.find(t => String(t.id) === f.taxCodeId);
  const taxRate = taxCode ? taxCode.cgstRate + taxCode.sgstRate + taxCode.igstRate + taxCode.cessRate : 0;
  const tax = Math.round(subtotal * taxRate) / 100;

  const setLine = (key: number, patch: Partial<Line>) => setLines(ls => ls.map(l => l.key === key ? { ...l, ...patch } : l));

  const reset = () => {
    setF(x => ({ ...x, refNo: '', narration: '' }));
    setLines([blankLine()]);
  };

  const save = async () => {
    const party = parties.find(p => String(p.id) === f.partyId);
    if (!party) { toast.error(`Select a ${cfg.partyLabel.toLowerCase()}`); return; }
    if (!site.siteId || !jobCode) { toast.error('Select a site and job'); return; }
    const items = lines.filter(l => l.description.trim() || lineAmount(l) > 0);
    if (!items.length || subtotal <= 0) { toast.error('Add at least one item with an amount'); return; }
    if (items.some(l => !l.description.trim())) { toast.error('Every item needs a description'); return; }
    if (!f.dueDate) { toast.error('Select a due date'); return; }
    if (mode === 'purchase' && f.dueDate < f.date) { toast.error('Due date cannot be before the bill date'); return; }

    const itemText = items.map(l => `${l.description.trim()} × ${l.quantity} @ ${l.rate}`).join('; ');
    const description = [f.narration.trim(), itemText].filter(Boolean).join(' — ');
    const common = { partyId: party.id, siteId: site.siteId, jobCode, amount: subtotal, taxCodeId: f.taxCodeId || null, dueDate: f.dueDate, description, actor: getCurrentUserEmail() };
    const body = mode === 'sales'
      ? { ...common, client: party.name, poNo: 'NA', invoiceRef: f.refNo || null }
      : {
          ...common, vendor: party.name, billDate: f.date, invoiceRef: f.refNo || null, poId: 'NA',
          lines: items.map(l => ({ description: l.description.trim(), quantity: Number(l.quantity) || 0, unitPrice: Number(l.rate) || 0 })),
        };

    setSaving(true);
    try {
      const j = await fetch(cfg.endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.json());
      if (j.success) {
        toast.success(`${mode === 'sales' ? 'Invoice' : 'Bill'} ${mode === 'sales' ? j.data.invoiceNo : j.data.billNo} created and posted to GL`);
        reset();
        loadRecent();
        notifyFinanceDataChanged();
      } else toast.error(j.error || 'Failed to save');
    } catch { toast.error('Network error'); }
    finally { setSaving(false); }
  };

  return (
    <div className="grid grid-cols-1 xl:grid-cols-[1fr_360px] gap-4">
      <div className="bg-[#161c24] border border-[#252e3a] rounded-xl p-4 space-y-4">
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <div className="col-span-2"><label className={labelCls}>{cfg.partyLabel}</label><SearchableSelect value={f.partyId} onChange={v => setF(x => ({ ...x, partyId: v }))} options={partyOptions} placeholder={`Select ${cfg.partyLabel.toLowerCase()}`} /></div>
          {mode === 'purchase' && <div><label className={labelCls}>Bill Date</label><input type="date" className={inputCls} value={f.date} onChange={e => setF(x => ({ ...x, date: e.target.value }))} /></div>}
          <div className={mode === 'sales' ? 'col-span-2' : ''}><label className={labelCls}>Due Date</label><input type="date" className={inputCls} value={f.dueDate} onChange={e => setF(x => ({ ...x, dueDate: e.target.value }))} /></div>
          <div className="col-span-2"><SiteJobDropdown value={site} requireSite onChange={(siteId, jobId, code) => { setSite({ siteId, jobId }); setJobCode(code); }} /></div>
          <div><label className={labelCls}>{mode === 'sales' ? 'Customer Ref' : 'Supplier Bill No.'}</label><input className={inputCls} value={f.refNo} onChange={e => setF(x => ({ ...x, refNo: e.target.value }))} placeholder="Optional" /></div>
          <div>
            <label className={labelCls}>GST</label>
            <select className={inputCls} value={f.taxCodeId} onChange={e => setF(x => ({ ...x, taxCodeId: e.target.value }))}>
              <option value="">No GST</option>
              {taxCodes.map(t => <option key={t.id} value={t.id}>{t.code} ({t.cgstRate + t.sgstRate + t.igstRate + t.cessRate}%)</option>)}
            </select>
          </div>
        </div>

        <div className="border border-[#252e3a] rounded-lg overflow-hidden">
          <table className="w-full text-[11px]">
            <thead><tr className="bg-[#0a0d12] border-b border-[#252e3a]">
              {['Item / Description', 'Qty', 'Rate (₹)', 'Amount', ''].map(h => <th key={h} className="text-left px-3 py-2 text-[#8899aa] font-semibold uppercase tracking-wider text-[9px]">{h}</th>)}
            </tr></thead>
            <tbody className="divide-y divide-[#1a2028]">
              {lines.map(l => (
                <tr key={l.key}>
                  <td className="p-1.5"><input className={inputCls} value={l.description} onChange={e => setLine(l.key, { description: e.target.value })} placeholder="e.g. 11kV cable laying" /></td>
                  <td className="p-1.5 w-24"><input type="number" min="0" className={inputCls} value={l.quantity} onChange={e => setLine(l.key, { quantity: e.target.value })} /></td>
                  <td className="p-1.5 w-32"><input type="number" min="0" step="0.01" className={inputCls} value={l.rate} onChange={e => setLine(l.key, { rate: e.target.value })} /></td>
                  <td className="p-1.5 w-32 font-mono text-[#e2e8f0] text-right pr-3">{inr(lineAmount(l))}</td>
                  <td className="p-1.5 w-8">{lines.length > 1 && <button onClick={() => setLines(ls => ls.filter(x => x.key !== l.key))} className="p-1 text-[#5a6878] hover:text-[#ff3d3d]"><Trash2 size={12} /></button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <button onClick={() => setLines(ls => [...ls, blankLine()])} className="w-full flex items-center justify-center gap-1 py-2 text-[11px] text-[#8899aa] hover:text-[#e2e8f0] border-t border-[#252e3a]"><Plus size={12} /> Add item</button>
        </div>

        <div><label className={labelCls}>Narration</label><input className={inputCls} value={f.narration} onChange={e => setF(x => ({ ...x, narration: e.target.value }))} placeholder="Optional" /></div>

        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="text-[10px] text-[#5a6878]">GL: {cfg.gl(tax > 0)}</div>
          <div className="text-right text-[11px] space-y-0.5">
            <div className="text-[#8899aa]">Subtotal <span className="font-mono text-[#e2e8f0] ml-2">{inr(subtotal)}</span></div>
            <div className="text-[#8899aa]">GST {taxRate ? `(${taxRate}%)` : ''} <span className="font-mono text-[#e2e8f0] ml-2">{inr(tax)}</span></div>
            <div className="text-[14px] font-bold" style={{ color: cfg.accent }}>Total <span className="font-mono ml-2">{inr(subtotal + tax)}</span></div>
          </div>
        </div>
        <div className="flex justify-end gap-2">
          <button onClick={reset} className="px-3 py-2 text-[11px] text-[#8899aa] border border-[#252e3a] rounded-lg">Clear</button>
          <button onClick={save} disabled={saving} className="px-4 py-2 text-black text-[12px] font-bold rounded-lg disabled:opacity-50" style={{ background: cfg.accent }}>
            {saving ? 'Saving…' : mode === 'sales' ? 'Save & Post Invoice' : 'Save & Post Bill'}
          </button>
        </div>
      </div>

      <div className="bg-[#161c24] border border-[#252e3a] rounded-xl overflow-hidden h-fit">
        <div className="flex items-center justify-between px-4 py-3 border-b border-[#252e3a]">
          <span className="text-[12px] font-semibold text-[#e2e8f0]">Recent {mode === 'sales' ? 'invoices' : 'bills'}</span>
          <button onClick={loadRecent} className="p-1 text-[#5a6878] hover:text-[#e2e8f0]"><RefreshCw size={12} /></button>
        </div>
        <div className="divide-y divide-[#1a2028]">
          {recent.map(r => (
            <div key={r.id} className="px-4 py-2.5 text-[11px] flex justify-between gap-2">
              <div className="min-w-0"><div className="font-mono text-[#8899aa]">{r.no}</div><div className="text-[#e2e8f0] truncate">{r.party}</div></div>
              <div className="text-right shrink-0"><div className="font-mono font-semibold text-[#e2e8f0]">{inr(r.total)}</div><div className="text-[9px] text-[#5a6878]">{r.status}</div></div>
            </div>
          ))}
          {recent.length === 0 && <div className="px-4 py-6 text-center text-[11px] text-[#5a6878]">None yet.</div>}
        </div>
      </div>
    </div>
  );
}
