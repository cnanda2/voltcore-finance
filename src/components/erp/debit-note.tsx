'use client';

import { useState, useEffect, useMemo } from 'react';
import { FilePlus } from 'lucide-react';
import { toast } from 'sonner';
import GlVoucherRegister, { inputCls, labelCls, todayISO, inr } from './_gl-voucher-register';
import SiteJobDropdown from './_site-job-dropdown';
import { SearchableSelect } from './_form-controls';
import { primaryOf, tallyHeadOf } from '@/lib/tally-groups';
import { getCurrentUserEmail } from '@/lib/current-user';

interface Account { accountCode: string; name: string; group: string; type: string; isActive: boolean; }
interface Party { id: number; name: string; partyType?: string; gstin?: string | null; }
interface TaxCode { id: number; code: string; description: string; cgstRate: number; sgstRate: number; igstRate: number; cessRate: number; status: string; }

export default function DebitNote() {
  return (
    <GlVoucherRegister
      type="Debit Note"
      title="Debit Note"
      subtitle="Debit a vendor for returns or short supply — Dr Vendor Payable, Cr Purchase Returns"
      icon={FilePlus}
      accent="#f5a623"
      newLabel="New Debit Note"
      renderForm={(close, saved) => <DebitNoteForm onClose={close} onSaved={saved} />}
    />
  );
}

function DebitNoteForm({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [parties, setParties] = useState<Party[]>([]);
  const [taxCodes, setTaxCodes] = useState<TaxCode[]>([]);
  const [site, setSite] = useState<{ siteId: number | null; jobId: number | null }>({ siteId: null, jobId: null });
  const [jobCode, setJobCode] = useState<string | null>(null);
  const [f, setF] = useState({ date: todayISO(), vendor: '', billRef: '', amount: '', taxCodeId: '', creditAccount: '', reason: '' });
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    fetch('/api/coa').then(r => r.json()).then(j => { if (j.success) setAccounts(j.data); }).catch(() => toast.error('Failed to load accounts'));
    fetch('/api/fin/parties').then(r => r.json()).then(j => { if (j.success) setParties(j.data); }).catch(() => toast.error('Failed to load vendors'));
    fetch('/api/fin/tax-codes', { headers: { 'x-actor-email': getCurrentUserEmail() } }).then(r => r.json()).then(j => {
      if (j.success && Array.isArray(j.data)) setTaxCodes(j.data.filter((t: TaxCode) => t.status === 'Approved'));
    }).catch(() => {});
  }, []);

  const vendorOptions = useMemo(() => {
    const vendors = parties.filter(p => p.partyType === 'Vendor');
    return (vendors.length ? vendors : parties).map(p => ({ value: p.name, label: p.name, sublabel: p.gstin || undefined }));
  }, [parties]);

  // Credit side: purchase / expense heads, purchase-returns ledgers first.
  const creditOptions = useMemo(() => accounts
    .filter(a => a.isActive && primaryOf(a.group, a.type) === 'Expenses')
    .sort((a, b) => Number(/return/i.test(b.name)) - Number(/return/i.test(a.name)))
    .map(a => ({ value: a.accountCode, label: a.name, sublabel: `${a.accountCode} · ${tallyHeadOf(a.group, a.name, 'Expenses') || 'Expenses'}` })),
  [accounts]);

  useEffect(() => {
    if (!f.creditAccount && creditOptions.length) {
      const preferred = creditOptions.find(o => /purchase return/i.test(o.label)) || creditOptions[0];
      setF(x => ({ ...x, creditAccount: preferred.value }));
    }
  }, [creditOptions, f.creditAccount]);

  const taxCode = taxCodes.find(t => String(t.id) === f.taxCodeId);
  const amount = Number(f.amount) || 0;
  const tax = taxCode ? Math.round(amount * (taxCode.cgstRate + taxCode.sgstRate + taxCode.igstRate + taxCode.cessRate)) / 100 : 0;

  const save = async () => {
    if (!site.siteId) { toast.error('Select a site'); return; }
    if (!f.vendor) { toast.error('Select a vendor'); return; }
    if (!(amount > 0)) { toast.error('Enter a positive amount'); return; }
    if (!f.creditAccount) { toast.error('Select the account to credit'); return; }
    if (!f.reason.trim()) { toast.error('Enter a reason'); return; }
    setSaving(true);
    try {
      const j = await fetch('/api/fin/vouchers', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'Debit Note', ...f, amount, taxCodeId: f.taxCodeId || null, siteId: site.siteId, jobCode, actor: getCurrentUserEmail() }),
      }).then(r => r.json());
      if (j.success) { toast.success(`Debit note ${j.data.voucherNo} posted`); onSaved(); }
      else toast.error(j.error || 'Failed to post');
    } catch { toast.error('Network error'); }
    finally { setSaving(false); }
  };

  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-4">
      <div className="bg-[#161c24] border border-[#f5a623]/25 rounded-xl p-4 max-w-lg w-full max-h-[90vh] overflow-y-auto">
        <h4 className="text-[13px] font-bold text-[#e2e8f0] mb-3">New Debit Note</h4>
        <div className="grid grid-cols-2 gap-3">
          <div><label className={labelCls}>Date</label><input type="date" className={inputCls} value={f.date} onChange={e => setF(x => ({ ...x, date: e.target.value }))} /></div>
          <div><label className={labelCls}>Against Bill No.</label><input className={inputCls} value={f.billRef} onChange={e => setF(x => ({ ...x, billRef: e.target.value }))} placeholder="Optional" /></div>
          <div className="col-span-2"><label className={labelCls}>Vendor</label><SearchableSelect value={f.vendor} onChange={v => setF(x => ({ ...x, vendor: v }))} options={vendorOptions} placeholder="Select vendor" /></div>
          <div><label className={labelCls}>Taxable Amount (₹)</label><input type="number" min="0" step="0.01" className={inputCls} value={f.amount} onChange={e => setF(x => ({ ...x, amount: e.target.value }))} /></div>
          <div>
            <label className={labelCls}>GST Reversal</label>
            <select className={inputCls} value={f.taxCodeId} onChange={e => setF(x => ({ ...x, taxCodeId: e.target.value }))}>
              <option value="">No GST</option>
              {taxCodes.map(t => <option key={t.id} value={t.id}>{t.code} ({t.cgstRate + t.sgstRate + t.igstRate + t.cessRate}%)</option>)}
            </select>
          </div>
          <div className="col-span-2"><label className={labelCls}>Credit Account</label><SearchableSelect value={f.creditAccount} onChange={v => setF(x => ({ ...x, creditAccount: v }))} options={creditOptions} placeholder="Purchase returns / expense ledger" clearable={false} /></div>
          <div className="col-span-2"><SiteJobDropdown value={site} requireSite onChange={(siteId, jobId, code) => { setSite({ siteId, jobId }); setJobCode(code); }} /></div>
          <div className="col-span-2"><label className={labelCls}>Reason</label><input className={inputCls} value={f.reason} onChange={e => setF(x => ({ ...x, reason: e.target.value }))} placeholder="e.g. Damaged cable drums returned" /></div>
        </div>
        <div className="mt-3 bg-[#0a0d12] border border-[#252e3a] rounded-lg p-3 text-[11px] space-y-1">
          <div className="flex justify-between"><span className="text-[#00d4ff]">Dr Vendor Payable</span><span className="font-mono text-[#e2e8f0]">{inr(amount + tax)}</span></div>
          <div className="flex justify-between"><span className="text-[#f5a623]">Cr {creditOptions.find(o => o.value === f.creditAccount)?.label || 'Credit account'}</span><span className="font-mono text-[#e2e8f0]">{inr(amount)}</span></div>
          {tax > 0 && <div className="flex justify-between"><span className="text-[#f5a623]">Cr Input GST</span><span className="font-mono text-[#e2e8f0]">{inr(tax)}</span></div>}
        </div>
        <div className="flex justify-end gap-2 mt-4">
          <button onClick={onClose} className="px-3 py-1.5 text-[11px] text-[#8899aa] border border-[#252e3a] rounded-lg">Cancel</button>
          <button onClick={save} disabled={saving} className="px-4 py-1.5 bg-[#f5a623] text-black text-[11px] font-bold rounded-lg disabled:opacity-50">{saving ? 'Posting…' : 'Post Debit Note'}</button>
        </div>
      </div>
    </div>
  );
}
