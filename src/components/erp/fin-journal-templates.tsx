'use client';

import { useState, useEffect, useCallback } from 'react';
import { FileStack, Plus, Pencil, Trash2, Search } from 'lucide-react';
import { toast } from 'sonner';
import {
  finApi, useFinAccounts, AccountPicker, PageHeader, Modal, Spinner, StatusBadge,
  inputCls, labelCls, btnPrimary, btnGhost, thCls, tableWrap, inr, type FinAccountOpt,
} from './_fin-ui';

export interface TemplateLine { account: string; description: string; debit: string; credit: string }
export interface JournalTemplate {
  id: number; name: string; voucherType: string; narration: string | null; isActive: boolean;
  lines: { account: string; description: string | null; debit: number; credit: number }[];
  totals: { debit: number; credit: number; balanced: boolean }; recurringCount: number; createdBy: string | null;
}

const VOUCHER_TYPES = ['Journal', 'Payment', 'Receipt', 'Contra'];
const blank = (): TemplateLine => ({ account: '', description: '', debit: '', credit: '' });

export function JournalLinesEditor({ lines, setLines, accounts }: { lines: TemplateLine[]; setLines: (l: TemplateLine[]) => void; accounts: FinAccountOpt[] }) {
  const set = (i: number, patch: Partial<TemplateLine>) => setLines(lines.map((l, j) => j === i ? { ...l, ...patch } : l));
  const dr = lines.reduce((s, l) => s + (Number(l.debit) || 0), 0);
  const cr = lines.reduce((s, l) => s + (Number(l.credit) || 0), 0);
  const diff = Math.round((dr - cr) * 100) / 100;
  return (
    <div className="border border-[#252e3a] rounded-lg overflow-visible">
      <table className="w-full text-[11px]">
        <thead><tr className="bg-[#0a0d12] border-b border-[#252e3a]">{['Account', 'Line narration', 'Debit', 'Credit', ''].map(h => <th key={h} className={thCls}>{h}</th>)}</tr></thead>
        <tbody className="divide-y divide-[#1a2028]">
          {lines.map((l, i) => (
            <tr key={i}>
              <td className="p-1.5 min-w-[220px]"><AccountPicker accounts={accounts} value={l.account} onChange={v => set(i, { account: v })} /></td>
              <td className="p-1.5"><input className={inputCls} value={l.description} onChange={e => set(i, { description: e.target.value })} placeholder="Optional" /></td>
              <td className="p-1.5 w-28"><input type="number" min="0" step="0.01" className={inputCls} value={l.debit} onChange={e => set(i, { debit: e.target.value, credit: e.target.value ? '' : l.credit })} /></td>
              <td className="p-1.5 w-28"><input type="number" min="0" step="0.01" className={inputCls} value={l.credit} onChange={e => set(i, { credit: e.target.value, debit: e.target.value ? '' : l.debit })} /></td>
              <td className="p-1.5 w-8">{lines.length > 2 && <button onClick={() => setLines(lines.filter((_, j) => j !== i))} className="p-1 text-[#5a6878] hover:text-[#ff3d3d]"><Trash2 size={12} /></button>}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="border-t border-[#252e3a] bg-[#0a0d12]">
            <td className="p-2"><button onClick={() => setLines([...lines, blank()])} className="flex items-center gap-1 text-[11px] text-[#8899aa] hover:text-[#e2e8f0]"><Plus size={12} /> Add line</button></td>
            <td className="p-2 text-right text-[10px] text-[#5a6878]">{dr === 0 && cr === 0 ? 'No amounts — filled in each time it is used' : diff === 0 ? 'Balanced' : <span className="text-[#ff3d3d]">Difference {inr(Math.abs(diff))}</span>}</td>
            <td className="p-2 font-mono text-[#00e676]">{inr(dr)}</td>
            <td className="p-2 font-mono text-[#ff3d3d]">{inr(cr)}</td>
            <td />
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

export default function FinJournalTemplates() {
  const { accounts } = useFinAccounts();
  const [rows, setRows] = useState<JournalTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<JournalTemplate | 'new' | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const j = await finApi<JournalTemplate[]>('/api/fin/journal-templates');
      if (j.success && j.data) setRows(j.data); else toast.error(j.error || 'Failed to load templates');
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const remove = async (t: JournalTemplate) => {
    if (!confirm(`Delete template "${t.name}"?`)) return;
    const j = await finApi(`/api/fin/journal-templates?id=${t.id}`, 'DELETE');
    if (j.success) { toast.success('Template deleted'); load(); } else toast.error(j.error || 'Delete failed');
  };
  const toggle = async (t: JournalTemplate) => {
    const j = await finApi('/api/fin/journal-templates', 'PUT', { id: t.id, isActive: !t.isActive });
    if (j.success) load(); else toast.error(j.error || 'Update failed');
  };

  const nameOf = (code: string) => accounts.find(a => a.accountCode === code)?.name || code;
  const shown = rows.filter(r => !search.trim() || r.name.toLowerCase().includes(search.trim().toLowerCase()));

  return (
    <div className="p-4">
      <PageHeader icon={FileStack} title="Journal Templates" subtitle="Save journal layouts you post often. Load them in Create Journal Entry, or schedule them as recurring journals." onRefresh={load}>
        <button onClick={() => setEditing('new')} className={btnPrimary}><Plus size={13} /> New Template</button>
      </PageHeader>

      <div className="flex items-center gap-2 mb-3 max-w-xs bg-[#0a0d12] border border-[#252e3a] rounded-lg px-3 py-2">
        <Search size={12} className="text-[#5a6878]" />
        <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search templates..." className="flex-1 bg-transparent text-[12px] text-[#e2e8f0] placeholder:text-[#5a6878] focus:outline-none" />
      </div>

      {loading ? <Spinner /> : (
        <div className={tableWrap}>
          <table className="w-full text-[11px]">
            <thead><tr className="bg-[#0a0d12] border-b border-[#252e3a]">{['Template', 'Type', 'Lines', 'Amount', 'Recurring', 'Status', ''].map(h => <th key={h} className={thCls}>{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-[#1a2028]">
              {shown.map(t => (
                <tr key={t.id} className="hover:bg-[#141920]">
                  <td className="px-3 py-2"><div className="text-[#e2e8f0] font-medium">{t.name}</div>{t.narration && <div className="text-[10px] text-[#5a6878]">{t.narration}</div>}</td>
                  <td className="px-3 py-2 text-[#8899aa]">{t.voucherType}</td>
                  <td className="px-3 py-2 text-[#8899aa]">
                    {t.lines.map((l, i) => <div key={i} className="whitespace-nowrap"><span className={l.debit ? 'text-[#00e676]' : l.credit ? 'text-[#ff3d3d]' : 'text-[#5a6878]'}>{l.debit ? 'Dr' : l.credit ? 'Cr' : '··'}</span> {l.account} {nameOf(l.account)}</div>)}
                  </td>
                  <td className="px-3 py-2 font-mono text-[#e2e8f0]">{t.totals.debit ? inr(t.totals.debit) : <span className="text-[#5a6878]">Blank</span>}</td>
                  <td className="px-3 py-2 text-[#8899aa]">{t.recurringCount || '—'}</td>
                  <td className="px-3 py-2"><button onClick={() => toggle(t)} title="Click to toggle"><StatusBadge status={t.isActive ? 'Active' : 'Draft'} /></button></td>
                  <td className="px-3 py-2">
                    <div className="flex items-center gap-1 justify-end">
                      <button onClick={() => setEditing(t)} className="p-1 rounded text-[#5a6878] hover:text-[#f5a623]" title="Edit"><Pencil size={12} /></button>
                      <button onClick={() => remove(t)} className="p-1 rounded text-[#5a6878] hover:text-[#ff3d3d]" title="Delete"><Trash2 size={12} /></button>
                    </div>
                  </td>
                </tr>
              ))}
              {shown.length === 0 && <tr><td colSpan={7} className="px-3 py-10 text-center text-[#5a6878]">{rows.length ? 'No templates match.' : 'No templates yet. Create one here, or use "Save as template" in Create Journal Entry.'}</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {editing && <TemplateForm target={editing === 'new' ? null : editing} accounts={accounts} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); load(); }} />}
    </div>
  );
}

function TemplateForm({ target, accounts, onClose, onSaved }: { target: JournalTemplate | null; accounts: FinAccountOpt[]; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(target?.name ?? '');
  const [voucherType, setVoucherType] = useState(target?.voucherType ?? 'Journal');
  const [narration, setNarration] = useState(target?.narration ?? '');
  const [lines, setLines] = useState<TemplateLine[]>(target?.lines.length
    ? target.lines.map(l => ({ account: l.account, description: l.description || '', debit: l.debit ? String(l.debit) : '', credit: l.credit ? String(l.credit) : '' }))
    : [blank(), blank()]);
  const [saving, setSaving] = useState(false);

  const save = async () => {
    setSaving(true);
    const body = { id: target?.id, name, voucherType, narration, lines: lines.map(l => ({ account: l.account, description: l.description, debit: Number(l.debit) || 0, credit: Number(l.credit) || 0 })) };
    const j = await finApi('/api/fin/journal-templates', target ? 'PUT' : 'POST', body);
    setSaving(false);
    if (j.success) { toast.success(target ? 'Template updated' : 'Template created'); onSaved(); } else toast.error(j.error || 'Save failed');
  };

  return (
    <Modal wide title={target ? `Edit Template — ${target.name}` : 'New Journal Template'} onClose={onClose}
      footer={<><button onClick={onClose} className={btnGhost}>Cancel</button><button onClick={save} disabled={saving} className={btnPrimary}>{saving ? 'Saving…' : 'Save Template'}</button></>}>
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        <div className="md:col-span-2"><label className={labelCls}>Template name</label><input className={inputCls} value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Monthly office rent" autoFocus /></div>
        <div><label className={labelCls}>Voucher type</label><select className={inputCls} value={voucherType} onChange={e => setVoucherType(e.target.value)}>{VOUCHER_TYPES.map(v => <option key={v}>{v}</option>)}</select></div>
      </div>
      <div><label className={labelCls}>Narration</label><input className={inputCls} value={narration} onChange={e => setNarration(e.target.value)} placeholder="Used as the journal narration" /></div>
      <JournalLinesEditor lines={lines} setLines={setLines} accounts={accounts} />
      <p className="text-[10px] text-[#5a6878]">Leave amounts blank to fill them in each time, or enter balanced amounts so the template can be used for recurring journals.{target?.recurringCount ? ` Changes apply to the ${target.recurringCount} recurring journal(s) using it from their next run.` : ''}</p>
    </Modal>
  );
}
