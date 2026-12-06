'use client';

import { useState, useEffect, useMemo, useCallback } from 'react';
import { Plus, Trash2, RefreshCw, FileText } from 'lucide-react';
import { toast } from 'sonner';
import SiteJobDropdown from './_site-job-dropdown';
import { SearchableSelect } from './_form-controls';
import { inputCls, labelCls, todayISO, inr } from './_gl-voucher-register';
import { getCurrentUserEmail } from '@/lib/current-user';
import { notifyFinanceDataChanged } from '@/store/erp-store';

interface Party { id: number; name: string; partyType?: string; gstin?: string | null; }
interface TaxCode { id: number; code: string; description: string; cgstRate: number; sgstRate: number; igstRate: number; cessRate: number; status: string; }
interface Line { key: number; itemId: string; description: string; quantity: string; rate: string; }
interface MasterItem { id: number; itemCode: string; name: string; specification: string | null; uom: string; rate: number; isActive?: boolean; }

const descOf = (m: MasterItem) => `${m.name}${m.specification ? ' — ' + m.specification : ''}`;
interface RecentLine { description: string; quantity: number | null; rate: number | null; amount: number | null; }
interface Recent {
  id: number; no: string; party: string; date: string; amount: number; tax: number; total: number; status: string;
  dueDate: string | null; site: string | null; jobCode: string | null; ref: string | null; taxCodeId: number | null;
  settled: number; narration: string | null; lines: RecentLine[];
}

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

const blankLine = (): Line => ({ key: Date.now() + Math.random(), itemId: '', description: '', quantity: '1', rate: '' });
const addDays = (iso: string, days: number) => { const d = new Date(iso); d.setDate(d.getDate() + days); return d.toISOString().slice(0, 10); };

// Quick Sales stores its items only inside the description, as
// "<narration> — <item> × <qty> @ <rate>; <item> × <qty> @ <rate>". Split it back into lines.
const ITEM_RE = /^(.*) × ([\d.]+) @ ([\d.]+)$/;
function splitSalesDescription(text: string | null | undefined): { narration: string | null; lines: RecentLine[] } {
  if (!text) return { narration: null, lines: [] };
  const parts = text.split('; ');
  if (!parts.every(p => ITEM_RE.test(p))) return { narration: text, lines: [] };
  const lines = parts.map(p => {
    const [, d, q, r] = p.match(ITEM_RE)!;
    return { description: d, quantity: Number(q), rate: Number(r), amount: Math.round(Number(q) * Number(r) * 100) / 100 };
  });
  return { narration: null, lines };
}

const fmtD = (iso: string | null) => iso ? new Date(iso).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';

function RecordView({ r, mode, accent, partyLabel, taxCode, onBack }: {
  r: Recent; mode: 'sales' | 'purchase'; accent: string; partyLabel: string; taxCode: TaxCode | null; onBack: () => void;
}) {
  const balance = Math.round((r.total - r.settled) * 100) / 100;
  const field = (label: string, value: React.ReactNode) => (
    <div><div className={labelCls}>{label}</div><div className="text-[12px] text-[#e2e8f0] break-words">{value || '—'}</div></div>
  );
  return (
    <div className="bg-[#161c24] border border-[#252e3a] rounded-xl p-4 space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <FileText size={15} style={{ color: accent }} />
          <span className="font-mono text-[13px] font-semibold text-[#e2e8f0]">{r.no}</span>
          <span className="text-[9px] px-2 py-0.5 rounded-full bg-[#252e3a] text-[#8899aa]">{r.status}</span>
        </div>
        <button onClick={onBack} className="flex items-center gap-1 px-4 py-2 text-black text-[12px] font-bold rounded-lg hover:opacity-90" style={{ background: accent }}>
          <Plus size={13} /> New {mode === 'sales' ? 'Invoice' : 'Bill'}
        </button>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <div className="col-span-2">{field(partyLabel, r.party)}</div>
        {field(mode === 'sales' ? 'Invoice Date' : 'Bill Date', fmtD(r.date))}
        {field('Due Date', fmtD(r.dueDate))}
        <div className="col-span-2">{field('Site', r.site)}</div>
        {field('Job Code', r.jobCode)}
        {field(mode === 'sales' ? 'Customer Ref' : 'Supplier Bill No.', r.ref)}
      </div>

      <div className="border border-[#252e3a] rounded-lg overflow-hidden">
        <table className="w-full text-[11px]">
          <thead><tr className="bg-[#0a0d12] border-b border-[#252e3a]">
            {['Item / Description', 'Qty', 'Rate (₹)', 'Amount'].map((h, i) => <th key={h} className={`px-3 py-2 text-[#8899aa] font-semibold uppercase tracking-wider text-[9px] ${i ? 'text-right' : 'text-left'}`}>{h}</th>)}
          </tr></thead>
          <tbody className="divide-y divide-[#1a2028]">
            {r.lines.map((l, i) => (
              <tr key={i}>
                <td className="px-3 py-2 text-[#e2e8f0]">{l.description || '—'}</td>
                <td className="px-3 py-2 text-right font-mono text-[#8899aa]">{l.quantity ?? '—'}</td>
                <td className="px-3 py-2 text-right font-mono text-[#8899aa]">{l.rate != null ? inr(l.rate) : '—'}</td>
                <td className="px-3 py-2 text-right font-mono text-[#e2e8f0]">{l.amount != null ? inr(l.amount) : '—'}</td>
              </tr>
            ))}
            {r.lines.length === 0 && <tr><td colSpan={4} className="px-3 py-4 text-center text-[#5a6878]">No item lines recorded — see the narration below.</td></tr>}
          </tbody>
        </table>
      </div>

      {r.narration && field('Narration', r.narration)}

      <div className="flex justify-end">
        <div className="text-right text-[11px] space-y-0.5">
          <div className="text-[#8899aa]">Subtotal <span className="font-mono text-[#e2e8f0] ml-2">{inr(r.amount)}</span></div>
          <div className="text-[#8899aa]">GST {taxCode ? `(${taxCode.code})` : ''} <span className="font-mono text-[#e2e8f0] ml-2">{inr(r.tax)}</span></div>
          <div className="text-[14px] font-bold" style={{ color: accent }}>Total <span className="font-mono ml-2">{inr(r.total)}</span></div>
          <div className="text-[#8899aa] pt-1">{mode === 'sales' ? 'Received' : 'Paid'} <span className="font-mono text-[#e2e8f0] ml-2">{inr(r.settled)}</span></div>
          <div className="text-[#8899aa]">Balance <span className="font-mono text-[#ffab40] ml-2">{inr(balance)}</span></div>
        </div>
      </div>
      <p className="text-[10px] text-[#5a6878]">Posted records are read-only here. To change or settle it, open it in {mode === 'sales' ? 'Accounts Receivable' : 'Accounts Payable'}.</p>
    </div>
  );
}

/**
 * Direct sales / purchase voucher: party + items + GST → one AR invoice or AP
 * bill, which the existing AR/AP endpoints post to the GL. Skips the
 * SO→Invoice and PR→PO workflows.
 */
export default function QuickEntry({ mode, onSaved }: { mode: 'sales' | 'purchase'; onSaved?: () => void }) {
  const cfg = MODES[mode];
  const [parties, setParties] = useState<Party[]>([]);
  const [taxCodes, setTaxCodes] = useState<TaxCode[]>([]);
  const [masterItems, setMasterItems] = useState<MasterItem[]>([]);
  const [recent, setRecent] = useState<Recent[]>([]);
  const [site, setSite] = useState<{ siteId: number | null; jobId: number | null }>({ siteId: null, jobId: null });
  const [jobCode, setJobCode] = useState<string | null>(null);
  const [f, setF] = useState({ partyId: '', date: todayISO(), dueDate: addDays(todayISO(), 30), refNo: '', taxCodeId: '', narration: '' });
  const [lines, setLines] = useState<Line[]>([blankLine()]);
  const [saving, setSaving] = useState(false);
  const [viewId, setViewId] = useState<number | null>(null);
  const viewing = recent.find(r => r.id === viewId) ?? null;

  const loadRecent = useCallback(async () => {
    try {
      const j = await fetch(cfg.endpoint, { cache: 'no-store' }).then(r => r.json());
      if (!j.success) return;
      const rows: Recent[] = (j.data as any[]).map(r => {
        const base = {
          id: r.id, amount: r.amount, tax: r.tax, total: r.totalAmount, status: r.status,
          dueDate: r.dueDate ?? null, site: r.site ? [r.site.siteCode, r.site.name].filter(Boolean).join(' — ') : null,
          jobCode: r.jobCode ?? null, ref: r.invoiceRef ?? null, taxCodeId: r.taxCodeId ?? null,
        };
        return mode === 'sales'
          ? { ...base, no: r.invoiceNo, party: r.client, date: r.createdAt, settled: r.receivedAmount || 0, ...splitSalesDescription(r.description) }
          : {
              ...base, no: r.billNo, party: r.vendor, date: r.billDate || r.createdAt, settled: r.paidAmount || 0, narration: r.description ?? null,
              lines: (r.lines || []).map((l: any) => ({ description: l.description || l.itemCode || '', quantity: l.quantity, rate: l.unitPrice, amount: Math.round(l.quantity * l.unitPrice * 100) / 100 })),
            };
      });
      rows.sort((a, b) => b.id - a.id);
      setRecent(rows.slice(0, 10));
    } catch { /* recent list is informational only */ }
  }, [cfg.endpoint, mode]);

  useEffect(() => {
    fetch('/api/fin/parties').then(r => r.json()).then(j => { if (j.success) setParties(j.data); }).catch(() => toast.error('Failed to load parties'));
    fetch('/api/fin/tax-codes', { headers: { 'x-actor-email': getCurrentUserEmail() } }).then(r => r.json()).then(j => {
      if (j.success && Array.isArray(j.data)) setTaxCodes(j.data.filter((t: TaxCode) => t.status === 'Approved'));
    }).catch(() => {});
    fetch('/api/fin/items', { cache: 'no-store' }).then(r => r.json()).then(j => {
      if (j.success && Array.isArray(j.data)) setMasterItems(j.data);
      else toast.error(j.error || 'Failed to load items');
    }).catch(() => toast.error('Failed to load items from Item Code Generator'));
    loadRecent();
  }, [loadRecent]);

  const itemOptions = useMemo(() => masterItems.filter(m => m.isActive !== false).map(m => ({
    value: String(m.id),
    label: descOf(m),
    sublabel: `${m.itemCode} · ${m.uom || 'Nos'}${m.rate ? ` · ₹${m.rate}` : ''}`,
  })), [masterItems]);

  const pickItem = (key: number, raw: string) => {
    const m = masterItems.find(x => String(x.id) === raw);
    setLines(ls => ls.map(l => {
      if (l.key !== key) return l;
      if (!m) return { ...l, itemId: '', description: '' };
      return { ...l, itemId: raw, description: descOf(m), rate: m.rate ? String(m.rate) : l.rate };
    }));
  };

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
    if (items.some(l => !l.description.trim())) { toast.error('Select an item from Item Code Generator on every line'); return; }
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
        onSaved?.();
      } else toast.error(j.error || 'Failed to save');
    } catch { toast.error('Network error'); }
    finally { setSaving(false); }
  };

  return (
    <div className="grid grid-cols-1 xl:grid-cols-[1fr_360px] gap-4">
      {viewing ? (
        <RecordView r={viewing} mode={mode} accent={cfg.accent} partyLabel={cfg.partyLabel}
          taxCode={taxCodes.find(t => t.id === viewing.taxCodeId) ?? null} onBack={() => setViewId(null)} />
      ) : (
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
                  <td className="p-1.5" title="Items are maintained in Master Setup › Item Code Generator"><SearchableSelect value={l.itemId} onChange={v => pickItem(l.key, v)} options={itemOptions} placeholder="Select item (code or name)…" emptyText="No items — add them in Item Code Generator" /></td>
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
      )}

      <div className="bg-[#161c24] border border-[#252e3a] rounded-xl overflow-hidden h-fit">
        <div className="flex items-center justify-between px-4 py-3 border-b border-[#252e3a]">
          <span className="text-[12px] font-semibold text-[#e2e8f0]">Recent {mode === 'sales' ? 'invoices' : 'bills'}</span>
          <button onClick={loadRecent} className="p-1 text-[#5a6878] hover:text-[#e2e8f0]"><RefreshCw size={12} /></button>
        </div>
        <div className="divide-y divide-[#1a2028]">
          {recent.map(r => (
            <button type="button" key={r.id} onClick={() => setViewId(v => v === r.id ? null : r.id)} title="Click to view this record"
              className={`w-full text-left px-4 py-2.5 text-[11px] flex justify-between gap-2 transition-colors border-l-2 ${r.id === viewId ? 'bg-[#1a2028]' : 'border-transparent hover:bg-[#141920]'}`}
              style={r.id === viewId ? { borderLeftColor: cfg.accent } : undefined}>
              <div className="min-w-0"><div className="font-mono text-[#8899aa]">{r.no}</div><div className="text-[#e2e8f0] truncate">{r.party}</div></div>
              <div className="text-right shrink-0"><div className="font-mono font-semibold text-[#e2e8f0]">{inr(r.total)}</div><div className="text-[9px] text-[#5a6878]">{r.status}</div></div>
            </button>
          ))}
          {recent.length === 0 && <div className="px-4 py-6 text-center text-[11px] text-[#5a6878]">None yet.</div>}
        </div>
      </div>
    </div>
  );
}
