'use client';

import { useState, useEffect, useMemo } from 'react';
import { ArrowRightLeft } from 'lucide-react';
import { toast } from 'sonner';
import GlVoucherRegister, { inputCls, labelCls, todayISO } from './_gl-voucher-register';
import SiteJobDropdown from './_site-job-dropdown';
import { SearchableSelect } from './_form-controls';
import { primaryOf, tallyHeadOf } from '@/lib/tally-groups';
import { getCurrentUserEmail } from '@/lib/current-user';

interface Account { accountCode: string; name: string; group: string; type: string; isActive: boolean; }
const CASH_BANK_HEADS = new Set(['Bank Accounts', 'Cash-in-Hand', 'Bank OD A/c', 'Bank OCC A/c']);

export default function ContraVoucher() {
  return (
    <GlVoucherRegister
      type="Contra"
      title="Contra Voucher"
      subtitle="Bank ↔ cash and bank ↔ bank transfers, posted straight to the GL"
      icon={ArrowRightLeft}
      accent="#00d4ff"
      newLabel="New Contra"
      renderForm={(close, saved) => <ContraForm onClose={close} onSaved={saved} />}
    />
  );
}

function ContraForm({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [site, setSite] = useState<{ siteId: number | null; jobId: number | null }>({ siteId: null, jobId: null });
  const [jobCode, setJobCode] = useState<string | null>(null);
  const [f, setF] = useState({ date: todayISO(), fromAccount: '', toAccount: '', amount: '', narration: '' });
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    fetch('/api/coa').then(r => r.json()).then(j => {
      if (j.success) setAccounts(j.data);
      else toast.error(j.error || 'Failed to load accounts');
    }).catch(() => toast.error('Failed to load accounts'));
  }, []);

  const options = useMemo(() => accounts
    .filter(a => a.isActive && CASH_BANK_HEADS.has(tallyHeadOf(a.group, a.name, primaryOf(a.group, a.type)) || ''))
    .map(a => ({ value: a.accountCode, label: a.name, sublabel: `${a.accountCode} · ${tallyHeadOf(a.group, a.name, primaryOf(a.group, a.type))}` })),
  [accounts]);

  const save = async () => {
    if (!site.siteId) { toast.error('Select a site'); return; }
    if (!f.fromAccount || !f.toAccount) { toast.error('Select both accounts'); return; }
    if (f.fromAccount === f.toAccount) { toast.error('Source and destination must differ'); return; }
    if (!(Number(f.amount) > 0)) { toast.error('Enter a positive amount'); return; }
    setSaving(true);
    try {
      const j = await fetch('/api/fin/vouchers', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'Contra', ...f, amount: Number(f.amount), siteId: site.siteId, jobCode, actor: getCurrentUserEmail() }),
      }).then(r => r.json());
      if (j.success) { toast.success(`Contra ${j.data.voucherNo} posted`); onSaved(); }
      else toast.error(j.error || 'Failed to post');
    } catch { toast.error('Network error'); }
    finally { setSaving(false); }
  };

  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-4">
      <div className="bg-[#161c24] border border-[#00d4ff]/25 rounded-xl p-4 max-w-lg w-full max-h-[90vh] overflow-y-auto">
        <h4 className="text-[13px] font-bold text-[#e2e8f0] mb-3">New Contra Voucher</h4>
        {options.length < 2 && accounts.length > 0 && (
          <p className="text-[10px] text-[#f5a623] mb-3">Fewer than two bank/cash accounts exist in the Chart of Accounts. Add them under Bank Accounts or Cash-in-Hand first.</p>
        )}
        <div className="grid grid-cols-2 gap-3">
          <div><label className={labelCls}>Date</label><input type="date" className={inputCls} value={f.date} onChange={e => setF(x => ({ ...x, date: e.target.value }))} /></div>
          <div><label className={labelCls}>Amount (₹)</label><input type="number" min="0" step="0.01" className={inputCls} value={f.amount} onChange={e => setF(x => ({ ...x, amount: e.target.value }))} /></div>
          <div><label className={labelCls}>From (Cr)</label><SearchableSelect value={f.fromAccount} onChange={v => setF(x => ({ ...x, fromAccount: v }))} options={options} placeholder="Source account" /></div>
          <div><label className={labelCls}>To (Dr)</label><SearchableSelect value={f.toAccount} onChange={v => setF(x => ({ ...x, toAccount: v }))} options={options.filter(o => o.value !== f.fromAccount)} placeholder="Destination account" /></div>
          <div className="col-span-2"><SiteJobDropdown value={site} requireSite onChange={(siteId, jobId, code) => { setSite({ siteId, jobId }); setJobCode(code); }} /></div>
          <div className="col-span-2"><label className={labelCls}>Narration</label><input className={inputCls} value={f.narration} onChange={e => setF(x => ({ ...x, narration: e.target.value }))} placeholder="e.g. Cash withdrawn for site payments" /></div>
        </div>
        <div className="flex justify-end gap-2 mt-4">
          <button onClick={onClose} className="px-3 py-1.5 text-[11px] text-[#8899aa] border border-[#252e3a] rounded-lg">Cancel</button>
          <button onClick={save} disabled={saving} className="px-4 py-1.5 bg-[#00d4ff] text-black text-[11px] font-bold rounded-lg disabled:opacity-50">{saving ? 'Posting…' : 'Post Contra'}</button>
        </div>
      </div>
    </div>
  );
}
