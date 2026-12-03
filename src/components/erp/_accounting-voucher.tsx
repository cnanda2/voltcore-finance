'use client';

import { useState, useEffect } from 'react';
import {
  Loader2, Plus, X, FileText, Send, CreditCard, Receipt, ArrowRightLeft, TrendingUp, TrendingDown, FileMinus, FilePlus,
} from 'lucide-react';
import { toast } from 'sonner';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { getCurrentUserEmail } from '@/lib/current-user';

export interface VoucherAccount { id: number; accountCode: string; name: string }
interface Site { id: number; name: string; siteCode: string }
interface VLine { id: number; account: string; description: string; debit: number; credit: number }

const VOUCHER_TYPES = [
  { value: 'Journal', label: 'Journal', icon: FileText },
  { value: 'Payment', label: 'Payment', icon: CreditCard },
  { value: 'Receipt', label: 'Receipt', icon: Receipt },
  { value: 'Contra', label: 'Contra', icon: ArrowRightLeft },
  { value: 'Sales', label: 'Sales', icon: TrendingUp },
  { value: 'Purchase', label: 'Purchase', icon: TrendingDown },
  { value: 'Credit Note', label: 'Credit Note', icon: FileMinus },
  { value: 'Debit Note', label: 'Debit Note', icon: FilePlus },
];

const inr = (n: number) => `₹${(n ?? 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const todayISO = () => new Date().toISOString().slice(0, 10);
const blankLines = (): VLine[] => [
  { id: Date.now(), account: '', description: '', debit: 0, credit: 0 },
  { id: Date.now() + 1, account: '', description: '', debit: 0, credit: 0 },
];

/**
 * Tally-style accounting voucher composer. Posts a balanced, multi-line
 * voucher (Journal / Payment / Receipt / Contra / Sales / Purchase) to
 * /api/journal-entries. Shared by the Ledger and Journal Entries screens so
 * both entry points produce identical vouchers.
 */
export default function VoucherDialog({ open, onOpenChange, accounts, onSaved }: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  accounts: VoucherAccount[];
  onSaved?: () => void;
}) {
  const [vType, setVType] = useState('Journal');
  const [vDate, setVDate] = useState(todayISO());
  const [vSite, setVSite] = useState<number>(0);
  const [vJob, setVJob] = useState('');
  const [vPo, setVPo] = useState('NA');
  const [vRef, setVRef] = useState('');
  const [vDesc, setVDesc] = useState('');
  const [vLines, setVLines] = useState<VLine[]>(blankLines());
  const [vSaving, setVSaving] = useState(false);
  const [vError, setVError] = useState('');
  const [sites, setSites] = useState<Site[]>([]);

  useEffect(() => {
    if (!open) return;
    setVType('Journal'); setVDate(todayISO()); setVJob(''); setVPo('NA'); setVRef(''); setVDesc('');
    setVLines(blankLines()); setVError('');
    fetch('/api/fin/sites').then(r => r.json()).then(j => {
      if (j.success && Array.isArray(j.data)) {
        setSites(j.data);
        setVSite(j.data[0]?.id ?? 0);
      }
    }).catch(() => {});
  }, [open]);

  const vTotals = vLines.reduce((a, l) => ({ debit: a.debit + (l.debit || 0), credit: a.credit + (l.credit || 0) }), { debit: 0, credit: 0 });
  const vBalanced = Math.abs(vTotals.debit - vTotals.credit) < 0.01;

  const updateVLine = (i: number, patch: Partial<VLine>) => {
    setVLines(prev => prev.map((l, idx) => (idx === i ? { ...l, ...patch } : l)));
  };

  const saveVoucher = async () => {
    const active = vLines.filter(l => l.debit > 0 || l.credit > 0);
    if (!vDate) return setVError('Date is required');
    if (!vSite) return setVError('Select a site');
    if (!vJob.trim()) return setVError('Job code is required');
    if (!vPo.trim()) return setVError('Enter a PO number or NA');
    if (active.length < 2) return setVError('At least two lines with an amount are required');
    if (active.some(l => !l.account)) return setVError('Every line with an amount must have an account');
    if (!vBalanced) return setVError(`Voucher is unbalanced by ${inr(Math.abs(vTotals.debit - vTotals.credit))}`);
    setVError('');
    setVSaving(true);
    try {
      const res = await fetch('/api/journal-entries', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          actor: getCurrentUserEmail(),
          date: new Date(vDate),
          voucherType: vType,
          siteId: vSite,
          jobCode: vJob.trim(),
          poNo: vPo.trim(),
          reference: vRef.trim() || null,
          description: vDesc.trim() || null,
          lines: active.map(l => ({ account: l.account, debit: l.debit, credit: l.credit, description: l.description || vDesc || null })),
        }),
      });
      const json = await res.json();
      if (json.success) {
        toast.success(`${vType} voucher saved as draft`);
        onOpenChange(false);
        onSaved?.();
      } else setVError(json.error || 'Save failed');
    } catch { setVError('Network error'); }
    finally { setVSaving(false); }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent aria-describedby={undefined} className="bg-[#161c24] border-[#252e3a] text-[#e2e8f0] sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle className="text-[#f5a623] flex items-center gap-2"><FileText size={15} /> New Accounting Voucher</DialogTitle>
        </DialogHeader>

        <div className="flex flex-wrap gap-1.5">
          {VOUCHER_TYPES.map(v => {
            const Icon = v.icon;
            return (
              <button key={v.value} onClick={() => setVType(v.value)}
                className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold border transition-colors ${vType === v.value ? 'bg-[#f5a623]/20 text-[#f5a623] border-[#f5a623]/40' : 'text-[#8899aa] border-[#252e3a] hover:text-[#e2e8f0]'}`}>
                <Icon size={12} /> {v.label}
              </button>
            );
          })}
        </div>

        {vError && (
          <div className="px-3 py-2 rounded-lg bg-[#ff3d3d]/10 border border-[#ff3d3d]/30 text-[#ff3d3d] text-[11px]">{vError}</div>
        )}

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div>
            <label className="text-[9px] uppercase tracking-[1.5px] text-[#5a6878] font-bold mb-1 block">Date *</label>
            <input type="date" value={vDate} onChange={e => setVDate(e.target.value)} className="vc-input" />
          </div>
          <div>
            <label className="text-[9px] uppercase tracking-[1.5px] text-[#5a6878] font-bold mb-1 block">Site *</label>
            <select value={vSite} onChange={e => setVSite(Number(e.target.value))} className="vc-input appearance-none">
              <option value={0}>Select site...</option>
              {sites.map(site => <option key={site.id} value={site.id}>{site.name}</option>)}
            </select>
          </div>
          <div>
            <label className="text-[9px] uppercase tracking-[1.5px] text-[#5a6878] font-bold mb-1 block">Job Code *</label>
            <input value={vJob} onChange={e => setVJob(e.target.value)} className="vc-input" placeholder="Valid job code" />
          </div>
          <div>
            <label className="text-[9px] uppercase tracking-[1.5px] text-[#5a6878] font-bold mb-1 block">PO No / NA *</label>
            <input value={vPo} onChange={e => setVPo(e.target.value)} className="vc-input" placeholder="NA" />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="text-[9px] uppercase tracking-[1.5px] text-[#5a6878] font-bold mb-1 block">Reference</label>
            <input value={vRef} onChange={e => setVRef(e.target.value)} className="vc-input" placeholder="Bill / cheque no (optional)" />
          </div>
          <div>
            <label className="text-[9px] uppercase tracking-[1.5px] text-[#5a6878] font-bold mb-1 block">Narration</label>
            <input value={vDesc} onChange={e => setVDesc(e.target.value)} className="vc-input" placeholder="Being ..." />
          </div>
        </div>

        <div className="rounded-lg border border-[#252e3a] overflow-hidden">
          <table className="w-full text-[11px]">
            <thead className="bg-[#0f1318]">
              <tr>
                <th className="text-left py-2 px-3 text-[#5a6878] font-semibold uppercase tracking-wider text-[9px] w-[40%]">Account</th>
                <th className="text-left py-2 px-2 text-[#5a6878] font-semibold uppercase tracking-wider text-[9px]">Narration</th>
                <th className="text-right py-2 px-3 text-[#5a6878] font-semibold uppercase tracking-wider text-[9px] w-[15%]">Debit</th>
                <th className="text-right py-2 px-3 text-[#5a6878] font-semibold uppercase tracking-wider text-[9px] w-[15%]">Credit</th>
                <th className="w-[28px]" />
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1a2028]">
              {vLines.map((l, i) => (
                <tr key={l.id}>
                  <td className="py-1.5 px-3">
                    <select value={l.account} onChange={e => updateVLine(i, { account: e.target.value })}
                      className="w-full bg-transparent border-b border-[#252e3a] pb-1 text-[12px] text-[#e2e8f0] focus:border-[#f5a623] focus:outline-none appearance-none">
                      <option value="" className="bg-[#161c24]">Select account...</option>
                      {accounts.map(a => <option key={a.id} value={a.accountCode} className="bg-[#161c24]">{a.accountCode} — {a.name}</option>)}
                    </select>
                  </td>
                  <td className="py-1.5 px-2">
                    <input value={l.description} onChange={e => updateVLine(i, { description: e.target.value })}
                      className="w-full bg-transparent text-[11px] text-[#8899aa] focus:outline-none" placeholder="Line detail" />
                  </td>
                  <td className="py-1.5 px-3">
                    <input type="number" min="0" step="0.01" value={l.debit || ''} onChange={e => updateVLine(i, { debit: Number(e.target.value) || 0 })}
                      className="w-full bg-transparent border-b border-[#252e3a] pb-1 text-right font-mono text-[13px] text-[#00e676] focus:border-[#f5a623] focus:outline-none" placeholder="0" />
                  </td>
                  <td className="py-1.5 px-3">
                    <input type="number" min="0" step="0.01" value={l.credit || ''} onChange={e => updateVLine(i, { credit: Number(e.target.value) || 0 })}
                      className="w-full bg-transparent border-b border-[#252e3a] pb-1 text-right font-mono text-[13px] text-[#ff3d3d] focus:border-[#f5a623] focus:outline-none" placeholder="0" />
                  </td>
                  <td className="py-1.5 text-center">
                    {vLines.length > 1 && <button onClick={() => setVLines(prev => prev.filter((_, idx) => idx !== i))} className="p-1 rounded text-[#5a6878] hover:text-[#ff3d3d]"><X size={12} /></button>}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="bg-[#0a0d12] border-t border-[#252e3a]">
                <td colSpan={2} className="py-2 px-3 text-right text-[10px] uppercase tracking-wider text-[#5a6878] font-semibold">Total</td>
                <td className="py-2 px-3 text-right font-mono font-bold text-[#00e676]">{inr(vTotals.debit)}</td>
                <td className="py-2 px-3 text-right font-mono font-bold text-[#ff3d3d]">{inr(vTotals.credit)}</td>
                <td />
              </tr>
            </tfoot>
          </table>
        </div>

        <div className="flex items-center justify-between">
          <button onClick={() => setVLines(prev => [...prev, { id: Date.now(), account: '', description: '', debit: 0, credit: 0 }])}
            className="vc-btn-ghost flex items-center gap-1.5 text-[11px]"><Plus size={12} /> Add Line</button>
          <span className={`text-[11px] font-semibold ${vBalanced ? 'text-[#00e676]' : 'text-[#ff3d3d]'}`}>
            {vBalanced ? 'Balanced' : `Difference ${inr(Math.abs(vTotals.debit - vTotals.credit))}`}
          </span>
        </div>

        <DialogFooter>
          <button onClick={() => onOpenChange(false)} className="vc-btn-ghost">Cancel</button>
          <button onClick={saveVoucher} disabled={vSaving} className="vc-btn-primary flex items-center gap-1.5 disabled:opacity-50">
            {vSaving ? <Loader2 size={13} className="animate-spin" /> : <Send size={13} />} Save Draft
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}