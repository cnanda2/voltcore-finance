'use client';

import { useState, useEffect, useCallback, useMemo } from 'react';
import { FolderTree, Plus, Pencil, Trash2, RefreshCw, AlertCircle, Lock, Search } from 'lucide-react';
import { toast } from 'sonner';
import { PRIMARY_GROUPS, type PrimaryGroup } from '@/lib/tally-groups';
import { fetchAccountGroups, type BuiltinAccountGroup, type CustomAccountGroup } from '@/lib/account-groups-client';
import { getCurrentUserEmail } from '@/lib/current-user';
import { notifyFinanceDataChanged } from '@/store/erp-store';

const PRIMARY_COLOR: Record<PrimaryGroup, string> = {
  Assets: '#00d4ff', Liabilities: '#ff3d3d', Capital: '#a78bfa', Income: '#00e676', Expenses: '#f5a623',
};

interface Row { key: string; name: string; parent: PrimaryGroup; builtin: boolean; accountCount: number; description: string | null; custom?: CustomAccountGroup; }

export default function AccountGroups() {
  const [builtin, setBuiltin] = useState<BuiltinAccountGroup[]>([]);
  const [custom, setCustom] = useState<CustomAccountGroup[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<CustomAccountGroup | 'new' | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await fetchAccountGroups();
      setBuiltin(data.builtin);
      setCustom(data.custom);
      setError('');
    } catch (e: any) { setError(e?.message || 'Failed to load account groups'); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const sections = useMemo(() => {
    const q = search.trim().toLowerCase();
    return PRIMARY_GROUPS.map(primary => {
      const rows: Row[] = [
        ...builtin.filter(g => g.parent === primary).map(g => ({ key: `b:${g.name}`, name: g.name, parent: primary, builtin: true, accountCount: g.accountCount, description: g.description })),
        ...custom.filter(g => g.parent === primary).map(g => ({ key: `c:${g.id}`, name: g.name, parent: primary, builtin: false, accountCount: g.accountCount, description: g.description, custom: g })),
      ].filter(r => !q || r.name.toLowerCase().includes(q));
      const direct = builtin.find(g => g.name === primary)?.accountCount || 0;
      return { primary, rows, direct };
    });
  }, [builtin, custom, search]);

  const remove = async (g: CustomAccountGroup) => {
    if (!confirm(`Delete group "${g.name}"?`)) return;
    try {
      const j = await fetch(`/api/fin/account-groups?id=${g.id}`, { method: 'DELETE', headers: { 'x-actor-email': getCurrentUserEmail() } }).then(r => r.json());
      if (j.success) { toast.success('Group deleted'); await load(); notifyFinanceDataChanged(); }
      else toast.error(j.error || 'Delete failed');
    } catch { toast.error('Network error'); }
  };

  if (loading) return <div className="flex items-center justify-center h-64"><div className="w-8 h-8 border-2 border-[#f5a623]/30 border-t-[#f5a623] rounded-full animate-spin" /></div>;
  if (error) return (
    <div className="p-6 text-center text-[#ff3d3d]">
      <AlertCircle size={32} className="mx-auto mb-2" />
      <p>{error}</p>
      <button className="vc-btn-primary mt-3" onClick={load}>Retry</button>
    </div>
  );

  return (
    <div className="p-4">
      <div className="flex items-center justify-between mb-5">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 bg-[#f5a623]/10 rounded-xl flex items-center justify-center"><FolderTree size={18} className="text-[#f5a623]" /></div>
          <div>
            <h2 className="text-[16px] font-bold text-[#e2e8f0]">Account Groups</h2>
            <p className="text-[11px] text-[#5a6878]">Tally-style list of groups. Built-in heads are fixed; add your own under any primary group.</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={load} className="p-1.5 text-[#5a6878] hover:text-[#e2e8f0]" title="Refresh"><RefreshCw size={14} /></button>
          <button onClick={() => setEditing('new')} className="flex items-center gap-1.5 px-3 py-2 bg-[#f5a623] text-black text-[12px] font-bold rounded-lg hover:bg-[#e09612]"><Plus size={13} /> New Group</button>
        </div>
      </div>

      <div className="flex items-center gap-2 mb-3 max-w-xs bg-[#0a0d12] border border-[#252e3a] rounded-lg px-3 py-2">
        <Search size={12} className="text-[#5a6878]" />
        <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search groups..." className="flex-1 bg-transparent text-[12px] text-[#e2e8f0] placeholder:text-[#5a6878] focus:outline-none" />
      </div>

      <div className="bg-[#161c24] border border-[#252e3a] rounded-xl overflow-hidden">
        <table className="w-full text-[11px]">
          <thead><tr className="border-b border-[#252e3a] bg-[#0a0d12]">
            {['Group', 'Under', 'Type', 'Accounts', ''].map(h => (
              <th key={h} className="text-left px-3 py-3 text-[#8899aa] font-semibold uppercase tracking-wider text-[9px]">{h}</th>
            ))}
          </tr></thead>
          <tbody className="divide-y divide-[#1a2028]">
            {sections.map(({ primary, rows, direct }) => (
              <PrimarySection key={primary} primary={primary} rows={rows} direct={direct} onEdit={g => setEditing(g)} onDelete={remove} />
            ))}
          </tbody>
        </table>
      </div>

      {editing && (
        <GroupForm
          target={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={async () => { setEditing(null); await load(); notifyFinanceDataChanged(); }}
        />
      )}
    </div>
  );
}

function PrimarySection({ primary, rows, direct, onEdit, onDelete }: {
  primary: PrimaryGroup; rows: Row[]; direct: number;
  onEdit: (g: CustomAccountGroup) => void; onDelete: (g: CustomAccountGroup) => void;
}) {
  const color = PRIMARY_COLOR[primary];
  return (
    <>
      <tr className="bg-[#0f1318]">
        <td className="py-2.5 px-3 font-bold" style={{ color }}>{primary}</td>
        <td className="py-2.5 px-3 text-[#5a6878]">Primary</td>
        <td className="py-2.5 px-3"><span className="inline-flex items-center gap-1 text-[9px] text-[#5a6878]"><Lock size={9} /> Built-in</span></td>
        <td className="py-2.5 px-3 font-mono text-[#8899aa]">{direct}</td>
        <td />
      </tr>
      {rows.map(r => (
        <tr key={r.key} className="hover:bg-[#141920]">
          <td className="py-2 px-3 pl-8 text-[#e2e8f0]">
            {r.name}
            {r.description && !r.builtin && <div className="text-[9px] text-[#5a6878]">{r.description}</div>}
          </td>
          <td className="py-2 px-3" style={{ color }}>{primary}</td>
          <td className="py-2 px-3">
            {r.builtin
              ? <span className="inline-flex items-center gap-1 text-[9px] text-[#5a6878]"><Lock size={9} /> Built-in</span>
              : <span className="text-[9px] px-1.5 py-0.5 rounded bg-[#f5a623]/15 text-[#f5a623] font-semibold">Custom</span>}
          </td>
          <td className="py-2 px-3 font-mono text-[#8899aa]">{r.accountCount}</td>
          <td className="py-2 px-3">
            {r.custom && (
              <div className="flex items-center gap-1 justify-end">
                <button onClick={() => onEdit(r.custom!)} className="p-1 rounded text-[#5a6878] hover:text-[#f5a623] hover:bg-[#f5a623]/10" title="Edit"><Pencil size={12} /></button>
                <button
                  onClick={() => onDelete(r.custom!)}
                  disabled={r.accountCount > 0}
                  className="p-1 rounded text-[#5a6878] hover:text-[#ff3d3d] hover:bg-[#ff3d3d]/10 disabled:opacity-30 disabled:hover:text-[#5a6878] disabled:hover:bg-transparent"
                  title={r.accountCount > 0 ? 'In use by accounts — move them first' : 'Delete'}
                ><Trash2 size={12} /></button>
              </div>
            )}
          </td>
        </tr>
      ))}
    </>
  );
}

function GroupForm({ target, onClose, onSaved }: { target: CustomAccountGroup | null; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(target?.name ?? '');
  const [parent, setParent] = useState<string>(target?.parent ?? 'Capital');
  const [description, setDescription] = useState(target?.description ?? '');
  const [saving, setSaving] = useState(false);

  const save = async () => {
    if (!name.trim()) { toast.error('Group name is required'); return; }
    setSaving(true);
    try {
      const j = await fetch('/api/fin/account-groups', {
        method: target ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: target?.id, name, parent, description, actor: getCurrentUserEmail() }),
      }).then(r => r.json());
      if (j.success) { toast.success(target ? 'Group updated' : 'Group created'); onSaved(); }
      else toast.error(j.error || 'Save failed');
    } catch { toast.error('Network error'); }
    finally { setSaving(false); }
  };

  const inp = 'w-full bg-[#0d1117] border border-[#2e3a48] rounded-lg px-3 py-2 text-[12px] text-[#e2e8f0] outline-none focus:border-[#f5a623]/60 placeholder:text-[#5a6878]';
  const lbl = 'block text-[10px] font-semibold text-[#5a6878] uppercase tracking-wider mb-1';
  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-4">
      <div className="bg-[#161c24] border border-[#f5a623]/25 rounded-xl p-4 max-w-md w-full">
        <h4 className="text-[13px] font-bold text-[#e2e8f0] mb-3">{target ? 'Edit Group' : 'New Group'}</h4>
        <div className="space-y-3">
          <div><label className={lbl}>Group Name</label><input className={inp} value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Partner's Capital" autoFocus /></div>
          <div>
            <label className={lbl}>Under (Primary Group)</label>
            <select className={inp} value={parent} onChange={e => setParent(e.target.value)}>
              {PRIMARY_GROUPS.map(p => <option key={p} value={p}>{p}</option>)}
            </select>
          </div>
          <div><label className={lbl}>Description</label><input className={inp} value={description} onChange={e => setDescription(e.target.value)} placeholder="Optional" /></div>
          {target && target.accountCount > 0 && name.trim() !== target.name && (
            <p className="text-[10px] text-[#f5a623]">Renaming also moves the {target.accountCount} account(s) in this group to the new name.</p>
          )}
        </div>
        <div className="flex justify-end gap-2 mt-4">
          <button onClick={onClose} className="px-3 py-1.5 text-[11px] text-[#8899aa] border border-[#252e3a] rounded-lg">Cancel</button>
          <button onClick={save} disabled={saving} className="px-4 py-1.5 bg-[#f5a623] text-black text-[11px] font-bold rounded-lg disabled:opacity-50">{saving ? 'Saving…' : 'Save'}</button>
        </div>
      </div>
    </div>
  );
}
