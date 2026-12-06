'use client';

import { useState, useEffect, useCallback } from 'react';
import { Landmark, Plus, Undo2 } from 'lucide-react';
import { toast } from 'sonner';
import {
  finApi, useFinAccounts, useFinSites, AccountPicker, guessAccount, PageHeader, Modal, Spinner, StatusBadge,
  inputCls, labelCls, btnPrimary, btnGhost, thCls, tableWrap, inr, fmtDate, todayISO, lastMonth, type FinAccountOpt, type FinSiteOpt,
} from './_fin-ui';
import { ExportButton } from './_import-export';
import { notifyFinanceDataChanged } from '@/store/erp-store';

interface Payment {
  id: number; paymentNo: string; period: string; cpin: string | null; cin: string | null; paymentDate: string;
  igst: number; cgst: number; sgst: number; cess: number; interest: number; lateFee: number; penalty: number; total: number; itcUtilised: number;
  journalEntryNo: string | null; setoffEntryNo: string | null; status: string; notes: string | null;
}
interface Defaults { liabilityAccountCode: string; inputAccountCode: string | null; bankAccountCode: string }

export default function GstPayments() {
  const { accounts } = useFinAccounts();
  const sites = useFinSites();
  const [rows, setRows] = useState<Payment[]>([]);
  const [defaults, setDefaults] = useState<Defaults | null>(null);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const j = await finApi<Payment[]>('/api/fin/gst/payments');
      if (j.success && j.data) { setRows(j.data); setDefaults(j.defaults); } else toast.error(j.error || 'Failed to load GST payments');
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const reverse = async (p: Payment) => {
    const reason = prompt(`Reverse ${p.paymentNo}? Enter a reason:`);
    if (!reason) return;
    const j = await finApi('/api/fin/gst/payments', 'PUT', { id: p.id, action: 'reverse', reason });
    if (j.success) { toast.success('Payment reversed'); notifyFinanceDataChanged(); load(); } else toast.error(j.error || 'Reverse failed');
  };

  return (
    <div className="p-4">
      <PageHeader icon={Landmark} title="GST Payments" subtitle="Record PMT-06 challans and ITC set-off — each posts to the GST liability, input GST and bank ledgers." onRefresh={load}>
        <ExportButton records={rows} filename="gst-payments" columns={[
          { header: 'Payment No', accessor: 'paymentNo' }, { header: 'Period', accessor: 'period' }, { header: 'Date', accessor: r => r.paymentDate.slice(0, 10) },
          { header: 'CPIN', accessor: r => r.cpin || '' }, { header: 'CIN', accessor: r => r.cin || '' }, { header: 'IGST', accessor: 'igst' }, { header: 'CGST', accessor: 'cgst' },
          { header: 'SGST', accessor: 'sgst' }, { header: 'Cess', accessor: 'cess' }, { header: 'Interest', accessor: 'interest' }, { header: 'Late Fee', accessor: 'lateFee' },
          { header: 'Penalty', accessor: 'penalty' }, { header: 'Cash Total', accessor: 'total' }, { header: 'ITC Utilised', accessor: 'itcUtilised' }, { header: 'Status', accessor: 'status' },
        ]} />
        <button onClick={() => setOpen(true)} disabled={!defaults} className={btnPrimary}><Plus size={13} /> Record Payment</button>
      </PageHeader>

      {loading ? <Spinner /> : (
        <div className={tableWrap}>
          <table className="w-full text-[11px]">
            <thead><tr className="bg-[#0a0d12] border-b border-[#252e3a]">{['No.', 'Period', 'Paid on', 'CPIN / CIN', 'IGST', 'CGST', 'SGST', 'Cess', 'Int. / Fee', 'Cash paid', 'ITC set-off', 'Journals', 'Status', ''].map(h => <th key={h} className={thCls}>{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-[#1a2028]">
              {rows.map(p => (
                <tr key={p.id} className={`hover:bg-[#141920] ${p.status === 'Reversed' ? 'opacity-60' : ''}`}>
                  <td className="px-3 py-2 font-mono text-[#f5a623] whitespace-nowrap">{p.paymentNo}</td>
                  <td className="px-3 py-2 font-mono text-[#e2e8f0]">{p.period}</td>
                  <td className="px-3 py-2 text-[#8899aa] whitespace-nowrap">{fmtDate(p.paymentDate)}</td>
                  <td className="px-3 py-2 font-mono text-[10px] text-[#8899aa]">{p.cpin || '—'}<div>{p.cin || ''}</div></td>
                  {[p.igst, p.cgst, p.sgst, p.cess, p.interest + p.lateFee + p.penalty].map((v, i) => <td key={i} className="px-3 py-2 font-mono text-[#8899aa] whitespace-nowrap">{v ? inr(v) : '—'}</td>)}
                  <td className="px-3 py-2 font-mono text-[#e2e8f0] font-semibold whitespace-nowrap">{inr(p.total)}</td>
                  <td className="px-3 py-2 font-mono text-[#00d4ff] whitespace-nowrap">{p.itcUtilised ? inr(p.itcUtilised) : '—'}</td>
                  <td className="px-3 py-2 font-mono text-[10px] text-[#5a6878]">{p.journalEntryNo}<div>{p.setoffEntryNo}</div></td>
                  <td className="px-3 py-2"><StatusBadge status={p.status} /></td>
                  <td className="px-3 py-2">{p.status === 'Posted' && <button onClick={() => reverse(p)} className="p-1 rounded text-[#5a6878] hover:text-[#ff3d3d]" title="Reverse"><Undo2 size={12} /></button>}</td>
                </tr>
              ))}
              {rows.length === 0 && <tr><td colSpan={14} className="px-3 py-10 text-center text-[#5a6878]">No GST payments recorded yet.</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {open && defaults && <PaymentForm defaults={defaults} accounts={accounts} sites={sites} onClose={() => setOpen(false)} onSaved={() => { setOpen(false); notifyFinanceDataChanged(); load(); }} />}
    </div>
  );
}

function PaymentForm({ defaults, accounts, sites, onClose, onSaved }: { defaults: Defaults; accounts: FinAccountOpt[]; sites: FinSiteOpt[]; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({
    period: lastMonth(), paymentDate: todayISO(), cpin: '', cin: '',
    igst: '', cgst: '', sgst: '', cess: '', interest: '', lateFee: '', penalty: '', itcUtilised: '',
    liabilityAccountCode: defaults.liabilityAccountCode, bankAccountCode: defaults.bankAccountCode,
    inputAccountCode: defaults.inputAccountCode || '', expenseAccountCode: '', siteId: '', notes: '',
  });
  const [due, setDue] = useState<{ netPayable: number; balanceDue: number; itc: number } | null>(null);
  const [saving, setSaving] = useState(false);

  const expenseAccountCode = f.expenseAccountCode || guessAccount(accounts, /interest|late fee|penalt/i, ['Expense']);
  useEffect(() => {
    finApi<any>(`/api/fin/gst/returns?period=${f.period}`).then(j => {
      if (j.success && j.data) setDue({ netPayable: j.data.summary.netPayable, balanceDue: j.data.summary.balanceDue, itc: j.data.summary.inward.itc });
      else setDue(null);
    });
  }, [f.period]);

  const num = (k: keyof typeof f) => Number(f[k]) || 0;
  const tax = num('igst') + num('cgst') + num('sgst') + num('cess');
  const fees = num('interest') + num('lateFee') + num('penalty');
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  const save = async () => {
    setSaving(true);
    const j = await finApi('/api/fin/gst/payments', 'POST', { ...f, expenseAccountCode, siteId: f.siteId ? Number(f.siteId) : null });
    setSaving(false);
    if (j.success) { toast.success(`${j.data.paymentNo} recorded and posted`); onSaved(); } else toast.error(j.error || 'Save failed');
  };

  return (
    <Modal wide title="Record GST Payment (PMT-06)" onClose={onClose}
      footer={<><button onClick={onClose} className={btnGhost}>Cancel</button><button onClick={save} disabled={saving} className={btnPrimary}>{saving ? 'Posting…' : `Post ${inr(tax + fees)}${num('itcUtilised') ? ` + ITC ${inr(num('itcUtilised'))}` : ''}`}</button></>}>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <div><label className={labelCls}>Return period</label><input type="month" className={inputCls} value={f.period} onChange={set('period')} /></div>
        <div><label className={labelCls}>Payment date</label><input type="date" className={inputCls} value={f.paymentDate} onChange={set('paymentDate')} /></div>
        <div><label className={labelCls}>CPIN (14 digits)</label><input className={inputCls} value={f.cpin} onChange={set('cpin')} /></div>
        <div><label className={labelCls}>CIN (bank reference)</label><input className={inputCls} value={f.cin} onChange={e => setF({ ...f, cin: e.target.value.toUpperCase() })} /></div>
      </div>
      {due && <div className="text-[11px] text-[#8899aa] px-3 py-2 rounded-lg bg-[#0a0d12] border border-[#252e3a]">For {f.period}: net payable <span className="font-mono text-[#e2e8f0]">{inr(due.netPayable)}</span> · ITC available <span className="font-mono text-[#00d4ff]">{inr(due.itc)}</span> · still due after recorded payments <span className="font-mono text-[#f5a623]">{inr(due.balanceDue)}</span></div>}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        {(['igst', 'cgst', 'sgst', 'cess'] as const).map(k => <div key={k}><label className={labelCls}>{k.toUpperCase()} paid in cash</label><input type="number" min="0" step="0.01" className={inputCls} value={f[k]} onChange={set(k)} /></div>)}
        {(['interest', 'lateFee', 'penalty'] as const).map(k => <div key={k}><label className={labelCls}>{k === 'lateFee' ? 'Late fee' : k[0].toUpperCase() + k.slice(1)}</label><input type="number" min="0" step="0.01" className={inputCls} value={f[k]} onChange={set(k)} /></div>)}
        <div><label className={labelCls}>ITC utilised (set-off)</label><input type="number" min="0" step="0.01" className={inputCls} value={f.itcUtilised} onChange={set('itcUtilised')} /></div>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div><label className={labelCls}>GST liability (output) account</label><AccountPicker accounts={accounts} value={f.liabilityAccountCode} onChange={v => setF({ ...f, liabilityAccountCode: v })} filter={a => a.type === 'Liability'} /></div>
        <div><label className={labelCls}>Paid from (bank)</label><AccountPicker accounts={accounts} value={f.bankAccountCode} onChange={v => setF({ ...f, bankAccountCode: v })} filter={a => a.type === 'Asset'} /></div>
        {num('itcUtilised') > 0 && <div><label className={labelCls}>Input GST (ITC) account</label><AccountPicker accounts={accounts} value={f.inputAccountCode} onChange={v => setF({ ...f, inputAccountCode: v })} filter={a => a.type === 'Asset'} /></div>}
        {fees > 0 && <div><label className={labelCls}>Interest / fee expense account</label><AccountPicker accounts={accounts} value={expenseAccountCode} onChange={v => setF({ ...f, expenseAccountCode: v })} filter={a => a.type === 'Expense'} /></div>}
        <div><label className={labelCls}>Book under site</label><select className={inputCls} value={f.siteId} onChange={set('siteId')}><option value="">— Select site —</option>{sites.map(s => <option key={s.id} value={s.id}>{s.siteCode} — {s.name}</option>)}</select></div>
        <div><label className={labelCls}>Notes</label><input className={inputCls} value={f.notes} onChange={set('notes')} placeholder="Optional" /></div>
      </div>
      <p className="text-[10px] text-[#5a6878]">Posts Dr GST liability (+ Dr expense for interest/fees) / Cr bank for the cash paid, and Dr GST liability / Cr input GST for the ITC set-off.</p>
    </Modal>
  );
}
