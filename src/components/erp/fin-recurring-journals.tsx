'use client';

import { useState, useEffect, useCallback } from 'react';
import { Repeat, Plus, Pencil, Trash2, Play, Pause, PlayCircle, AlertTriangle } from 'lucide-react';
import { toast } from 'sonner';
import SiteJobDropdown from './_site-job-dropdown';
import { finApi, PageHeader, Modal, Spinner, StatusBadge, inputCls, labelCls, btnPrimary, btnGhost, thCls, tableWrap, inr, fmtDate, todayISO } from './_fin-ui';
import type { JournalTemplate } from './fin-journal-templates';
import { notifyFinanceDataChanged, useERPStore } from '@/store/erp-store';

interface Recurring {
  id: number; name: string; templateId: number; siteId: number; jobCode: string; poNo: string;
  frequency: string; startDate: string; endDate: string | null; nextRunDate: string; generateAs: string;
  status: string; runCount: number; lastRunAt: string | null; lastEntryNo: string | null; lastError: string | null;
  amount: number; site: { siteCode: string; name: string } | null; template: { id: number; name: string; voucherType: string; isActive: boolean };
}

const FREQUENCIES = ['Weekly', 'Monthly', 'Quarterly', 'Half-Yearly', 'Yearly'];
const iso = (d: string | null) => d ? d.slice(0, 10) : '';

export default function FinRecurringJournals() {
  const [rows, setRows] = useState<Recurring[]>([]);
  const [templates, setTemplates] = useState<JournalTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<Recurring | 'new' | null>(null);
  const [running, setRunning] = useState(false);
  const setActiveModule = useERPStore(s => s.setActiveModule);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [r, t] = await Promise.all([finApi<Recurring[]>('/api/fin/recurring-journals'), finApi<JournalTemplate[]>('/api/fin/journal-templates')]);
      if (r.success && r.data) setRows(r.data); else toast.error(r.error || 'Failed to load recurring journals');
      if (t.success && t.data) setTemplates(t.data);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const runDue = async (scheduleId?: number) => {
    setRunning(true);
    const j = await finApi('/api/fin/recurring-journals/run', 'POST', { scheduleId });
    setRunning(false);
    if (!j.success) { toast.error(j.error || 'Run failed'); return; }
    const { created, errors } = j.data as { created: { entryNo: string }[]; errors: { schedule: string; error: string }[] };
    if (created.length) toast.success(`${created.length} journal(s) generated: ${created.map(c => c.entryNo).join(', ')}`);
    else if (!errors.length) toast.info('Nothing is due yet');
    errors.forEach(e => toast.error(`${e.schedule}: ${e.error}`));
    if (created.length) notifyFinanceDataChanged();
    load();
  };
  const setState = async (r: Recurring, action: 'pause' | 'resume') => {
    const j = await finApi('/api/fin/recurring-journals', 'PUT', { id: r.id, action });
    if (j.success) load(); else toast.error(j.error || 'Update failed');
  };
  const remove = async (r: Recurring) => {
    if (!confirm(`Delete recurring journal "${r.name}"? Journals it already generated stay in the books.`)) return;
    const j = await finApi(`/api/fin/recurring-journals?id=${r.id}`, 'DELETE');
    if (j.success) { toast.success('Deleted'); load(); } else toast.error(j.error || 'Delete failed');
  };

  // A schedule needs an active template whose amounts are filled in and balanced.
  const usableTemplates = templates.filter(t => t.isActive && t.totals.balanced && t.totals.debit > 0);
  const openTemplates = () => setActiveModule('fin-journal-templates');
  const startNew = () => {
    if (usableTemplates.length) { setEditing('new'); return; }
    toast.error(templates.length
      ? 'None of your journal templates can be scheduled yet — a template needs fixed, balanced amounts and must be active.'
      : 'Create a journal template first. A recurring journal posts a template on a schedule.',
      { action: { label: 'Open Journal Templates', onClick: openTemplates } });
  };

  const due = rows.filter(r => r.status === 'Active' && iso(r.nextRunDate) <= todayISO()).length;

  return (
    <div className="p-4">
      <PageHeader icon={Repeat} title="Recurring Journals" subtitle="Raise a journal from a template on a schedule — rent, depreciation-style accruals, standing allocations." onRefresh={load}>
        <button onClick={() => runDue()} disabled={running || !due} className={btnGhost} title="Generate every journal due up to today"><PlayCircle size={13} /> {running ? 'Running…' : `Run due now${due ? ` (${due})` : ''}`}</button>
        <button onClick={startNew} className={btnPrimary}><Plus size={13} /> New Recurring Journal</button>
      </PageHeader>
      <p className="text-[10px] text-[#5a6878] -mt-2 mb-3">Generated journals go to approval (or stay Draft) like any other journal — they are not posted without a checker. Due journals are also raised daily by the scheduler if it is set up on the server.</p>

      {loading ? <Spinner /> : (
        <div className={tableWrap}>
          <table className="w-full text-[11px]">
            <thead><tr className="bg-[#0a0d12] border-b border-[#252e3a]">{['Name', 'Template', 'Site / Job', 'Every', 'Amount', 'Next run', 'Ends', 'Raised', 'Status', ''].map(h => <th key={h} className={thCls}>{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-[#1a2028]">
              {rows.map(r => (
                <tr key={r.id} className="hover:bg-[#141920]">
                  <td className="px-3 py-2">
                    <div className="text-[#e2e8f0] font-medium">{r.name}</div>
                    <div className="text-[9px] text-[#5a6878]">Creates as {r.generateAs === 'Pending' ? 'Pending approval' : 'Draft'}</div>
                    {r.lastError && <div className="flex items-center gap-1 text-[9px] text-[#ff3d3d] mt-0.5"><AlertTriangle size={9} /> {r.lastError}</div>}
                  </td>
                  <td className="px-3 py-2 text-[#8899aa]">{r.template.name}{!r.template.isActive && <span className="text-[#ff3d3d]"> (inactive)</span>}</td>
                  <td className="px-3 py-2 text-[#8899aa] whitespace-nowrap">{r.site?.siteCode || r.siteId} · {r.jobCode}</td>
                  <td className="px-3 py-2 text-[#8899aa]">{r.frequency}</td>
                  <td className="px-3 py-2 font-mono text-[#e2e8f0]">{inr(r.amount)}</td>
                  <td className={`px-3 py-2 whitespace-nowrap ${r.status === 'Active' && iso(r.nextRunDate) <= todayISO() ? 'text-[#f5a623] font-semibold' : 'text-[#8899aa]'}`}>{r.status === 'Completed' ? '—' : fmtDate(r.nextRunDate)}</td>
                  <td className="px-3 py-2 text-[#8899aa] whitespace-nowrap">{r.endDate ? fmtDate(r.endDate) : 'Never'}</td>
                  <td className="px-3 py-2 text-[#8899aa]">{r.runCount}{r.lastEntryNo && <div className="text-[9px] font-mono text-[#5a6878]">{r.lastEntryNo}</div>}</td>
                  <td className="px-3 py-2"><StatusBadge status={r.status} /></td>
                  <td className="px-3 py-2">
                    <div className="flex items-center gap-1 justify-end">
                      {r.status === 'Active' && iso(r.nextRunDate) <= todayISO() && <button onClick={() => runDue(r.id)} disabled={running} className="p-1 rounded text-[#5a6878] hover:text-[#00e676]" title="Generate now"><Play size={12} /></button>}
                      {r.status === 'Active' && <button onClick={() => setState(r, 'pause')} className="p-1 rounded text-[#5a6878] hover:text-[#f5a623]" title="Pause"><Pause size={12} /></button>}
                      {r.status === 'Paused' && <button onClick={() => setState(r, 'resume')} className="p-1 rounded text-[#5a6878] hover:text-[#00e676]" title="Resume"><PlayCircle size={12} /></button>}
                      <button onClick={() => setEditing(r)} className="p-1 rounded text-[#5a6878] hover:text-[#f5a623]" title="Edit"><Pencil size={12} /></button>
                      <button onClick={() => remove(r)} className="p-1 rounded text-[#5a6878] hover:text-[#ff3d3d]" title="Delete"><Trash2 size={12} /></button>
                    </div>
                  </td>
                </tr>
              ))}
              {rows.length === 0 && <tr><td colSpan={10} className="px-3 py-10 text-center text-[#5a6878]">
                {usableTemplates.length ? 'No recurring journals yet. Click New Recurring Journal to schedule one.' : <>
                  A recurring journal posts a journal template on a schedule, so you need an active template with fixed, balanced amounts first.{' '}
                  <button onClick={openTemplates} className="text-[#f5a623] hover:underline">Open Journal Templates</button>
                </>}
              </td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {editing && <RecurringForm target={editing === 'new' ? null : editing} templates={templates} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); load(); }} />}
    </div>
  );
}

function RecurringForm({ target, templates, onClose, onSaved }: { target: Recurring | null; templates: JournalTemplate[]; onClose: () => void; onSaved: () => void }) {
  const usable = templates.filter(t => t.isActive && t.totals.balanced);
  const [f, setF] = useState({
    name: target?.name ?? '', templateId: String(target?.templateId ?? usable[0]?.id ?? ''), frequency: target?.frequency ?? 'Monthly',
    startDate: iso(target?.startDate ?? null) || todayISO(), endDate: iso(target?.endDate ?? null), poNo: target?.poNo ?? 'NA', generateAs: target?.generateAs ?? 'Pending',
  });
  const [site, setSite] = useState<{ siteId: number | null; jobId: number | null }>({ siteId: target?.siteId ?? null, jobId: null });
  const [jobCode, setJobCode] = useState<string | null>(target?.jobCode ?? null);
  const [saving, setSaving] = useState(false);
  const tpl = templates.find(t => String(t.id) === f.templateId);

  const save = async () => {
    if (!site.siteId || !jobCode) { toast.error('Select a site and job'); return; }
    setSaving(true);
    const j = await finApi('/api/fin/recurring-journals', target ? 'PUT' : 'POST', { id: target?.id, ...f, templateId: Number(f.templateId), siteId: site.siteId, jobCode, endDate: f.endDate || null });
    setSaving(false);
    if (j.success) { toast.success(target ? 'Recurring journal updated' : 'Recurring journal created'); onSaved(); } else toast.error(j.error || 'Save failed');
  };

  return (
    <Modal title={target ? `Edit — ${target.name}` : 'New Recurring Journal'} onClose={onClose}
      footer={<><button onClick={onClose} className={btnGhost}>Cancel</button><button onClick={save} disabled={saving} className={btnPrimary}>{saving ? 'Saving…' : 'Save'}</button></>}>
      <div><label className={labelCls}>Name</label><input className={inputCls} value={f.name} onChange={e => setF({ ...f, name: e.target.value })} placeholder="e.g. Head office rent" autoFocus /></div>
      <div>
        <label className={labelCls}>Template</label>
        <select className={inputCls} value={f.templateId} onChange={e => setF({ ...f, templateId: e.target.value })}>
          {!usable.some(t => String(t.id) === f.templateId) && tpl && <option value={tpl.id}>{tpl.name} (not usable — needs balanced amounts)</option>}
          {usable.map(t => <option key={t.id} value={t.id}>{t.name} — {inr(t.totals.debit)}</option>)}
        </select>
        {!usable.length && <p className="text-[10px] text-[#ff3d3d] mt-1">No template has balanced amounts yet — add amounts to a template first.</p>}
      </div>
      <SiteJobDropdown value={site} requireSite onChange={(siteId, jobId, code) => { setSite({ siteId, jobId }); setJobCode(code); }} />
      {target && <p className="text-[10px] text-[#5a6878] -mt-1">Current: site #{target.siteId}, job {target.jobCode} — reselect to change.</p>}
      <div className="grid grid-cols-2 gap-3">
        <div><label className={labelCls}>PO No / NA</label><input className={inputCls} value={f.poNo} onChange={e => setF({ ...f, poNo: e.target.value })} /></div>
        <div><label className={labelCls}>Repeat every</label><select className={inputCls} value={f.frequency} onChange={e => setF({ ...f, frequency: e.target.value })}>{FREQUENCIES.map(x => <option key={x}>{x}</option>)}</select></div>
        <div><label className={labelCls}>First journal date</label><input type="date" className={inputCls} value={f.startDate} onChange={e => setF({ ...f, startDate: e.target.value })} disabled={!!target && target.runCount > 0} /></div>
        <div><label className={labelCls}>End date (optional)</label><input type="date" className={inputCls} value={f.endDate} onChange={e => setF({ ...f, endDate: e.target.value })} /></div>
      </div>
      <div>
        <label className={labelCls}>Create journals as</label>
        <select className={inputCls} value={f.generateAs} onChange={e => setF({ ...f, generateAs: e.target.value })}>
          <option value="Pending">Pending approval (submitted by you)</option>
          <option value="Draft">Draft (someone submits each one)</option>
        </select>
      </div>
      <p className="text-[10px] text-[#5a6878]">A start date in the past raises the missed journals on the next run (up to 24 at a time). Month-end start dates stay at month-end.</p>
    </Modal>
  );
}
