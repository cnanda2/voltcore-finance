'use client';

import { useState, useEffect, useCallback, useMemo, Fragment, type ReactNode } from 'react';
import { FolderTree, Plus, Pencil, Trash2, RefreshCw, AlertCircle, Lock, Search, ChevronRight, ChevronDown } from 'lucide-react';
import { toast } from 'sonner';
import { TALLY_TREE, natureOf, isPrimary, type PrimaryGroup } from '@/lib/tally-groups';
import { fetchAccountGroups, type BuiltinAccountGroup, type BucketCount, type CustomAccountGroup } from '@/lib/account-groups-client';
import { getCurrentUserEmail } from '@/lib/current-user';
import { notifyFinanceDataChanged } from '@/store/erp-store';

const NATURE_COLOR: Record<PrimaryGroup, string> = {
  Assets: '#00d4ff', Liabilities: '#ff3d3d', Capital: '#a78bfa', Income: '#00e676', Expenses: '#f5a623',
};
const PL_NATURES = new Set<PrimaryGroup>(['Income', 'Expenses']);

// One row of Tally's "List of Groups" tree.
interface Node {
  key: string;
  name: string;
  under: string | null;
  nature: PrimaryGroup | null;
  kind: 'builtin' | 'custom' | 'legacy';
  count: number;   // ledgers directly on this group
  total: number;   // ledgers in this group and everything below it
  custom?: CustomAccountGroup;
  children: Node[];
}

function withTotals(n: Omit<Node, 'total'> & { children: Node[] }): Node {
  return { ...n, total: n.count + n.children.reduce((s, c) => s + c.total, 0) };
}

function buildTree(builtin: BuiltinAccountGroup[], buckets: BucketCount[], custom: CustomAccountGroup[]) {
  const countOf = new Map(builtin.map(g => [g.name, g.accountCount]));
  const customUnder = (parent: string): Node[] => custom
    .filter(c => c.parent === parent)
    .map(c => withTotals({ key: `c:${c.id}`, name: c.name, under: c.parent, nature: c.nature, kind: 'custom', count: c.accountCount, custom: c, children: [] }));

  const builtinNode = (g: (typeof TALLY_TREE)[number]): Node => withTotals({
    key: `b:${g.name}`, name: g.name, under: g.under, nature: g.nature, kind: 'builtin', count: countOf.get(g.name) || 0,
    children: [...TALLY_TREE.filter(s => s.under === g.name).map(builtinNode), ...customUnder(g.name)],
  });

  // Legacy custom groups (saved under a bare nature bucket) and ledgers parked on a bucket.
  const legacy = (pl: boolean): Node[] => buckets
    .filter(b => PL_NATURES.has(b.name) === pl)
    .map(b => withTotals({ key: `l:${b.name}`, name: b.name, under: null, nature: b.name, kind: 'legacy', count: b.accountCount, children: customUnder(b.name) }))
    .filter(n => n.total > 0 || n.children.length > 0);

  const primaries = TALLY_TREE.filter(g => g.under === null);
  return [
    { band: 'Balance Sheet', nodes: [...primaries.filter(g => !g.pl).map(builtinNode), ...legacy(false)] },
    { band: 'Profit & Loss', nodes: [...primaries.filter(g => g.pl).map(builtinNode), ...legacy(true)] },
  ];
}

// Keep nodes whose name matches, plus every ancestor of a match.
function filterTree(nodes: Node[], q: string): Node[] {
  if (!q) return nodes;
  return nodes.flatMap(n => {
    if (n.name.toLowerCase().includes(q)) return [n];
    const kids = filterTree(n.children, q);
    return kids.length ? [{ ...n, children: kids }] : [];
  });
}

export default function AccountGroups() {
  const [builtin, setBuiltin] = useState<BuiltinAccountGroup[]>([]);
  const [buckets, setBuckets] = useState<BucketCount[]>([]);
  const [custom, setCustom] = useState<CustomAccountGroup[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<CustomAccountGroup | 'new' | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await fetchAccountGroups();
      setBuiltin(data.builtin);
      setBuckets(data.buckets || []);
      setCustom(data.custom);
      setError('');
    } catch (e: any) { setError(e?.message || 'Failed to load account groups'); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const q = search.trim().toLowerCase();
  const bands = useMemo(
    () => buildTree(builtin, buckets, custom).map(b => ({ ...b, nodes: filterTree(b.nodes, q) })),
    [builtin, buckets, custom, q],
  );
  const toggle = (key: string) => setCollapsed(prev => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });
  const allParents = useMemo(() => {
    const keys: string[] = [];
    const walk = (ns: Node[]) => ns.forEach(n => { if (n.children.length) keys.push(n.key); walk(n.children); });
    bands.forEach(b => walk(b.nodes));
    return keys;
  }, [bands]);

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

  const renderNode = (n: Node, depth: number): ReactNode => {
    const open = !!q || !collapsed.has(n.key);
    const color = n.nature ? NATURE_COLOR[n.nature] : '#8899aa';
    const isPrimaryRow = depth === 0;
    return (
      <Fragment key={n.key}>
        <tr className={isPrimaryRow ? 'bg-[#0f1318] hover:bg-[#141920]' : 'hover:bg-[#141920]'}>
          <td className="py-2 px-3" style={{ paddingLeft: 12 + depth * 20 }}>
            <div className="flex items-center gap-1.5">
              {n.children.length > 0 ? (
                <button onClick={() => toggle(n.key)} className="text-[#5a6878] hover:text-[#e2e8f0]" title={open ? 'Collapse' : 'Expand'}>
                  {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                </button>
              ) : <span className="w-3" />}
              <span
                className={isPrimaryRow ? 'font-bold' : n.kind === 'custom' ? 'text-[#e2e8f0]' : 'text-[#c8d3df]'}
                style={isPrimaryRow ? { color } : undefined}
              >{n.kind === 'legacy' ? `${n.name} (not under a Tally group)` : n.name}</span>
            </div>
            {n.custom?.description && <div className="text-[9px] text-[#5a6878]" style={{ paddingLeft: 18 }}>{n.custom.description}</div>}
          </td>
          <td className="py-2 px-3 text-[#8899aa]">{n.kind === 'legacy' ? '—' : n.under ?? <span className="text-[#5a6878]">Primary</span>}</td>
          <td className="py-2 px-3" style={{ color }}>{n.nature ?? '—'}</td>
          <td className="py-2 px-3">
            {n.kind === 'custom'
              ? <span className="text-[9px] px-1.5 py-0.5 rounded bg-[#f5a623]/15 text-[#f5a623] font-semibold">Custom</span>
              : n.kind === 'legacy'
                ? <span className="text-[9px] text-[#5a6878]">Legacy</span>
                : <span className="inline-flex items-center gap-1 text-[9px] text-[#5a6878]"><Lock size={9} /> Built-in</span>}
          </td>
          <td className="py-2 px-3 font-mono text-[#8899aa]">
            {n.count}
            {n.children.length > 0 && n.total !== n.count && <span className="ml-1.5 text-[9px] text-[#5a6878]">({n.total} total)</span>}
          </td>
          <td className="py-2 px-3">
            {n.custom && (
              <div className="flex items-center gap-1 justify-end">
                <button onClick={() => setEditing(n.custom!)} className="p-1 rounded text-[#5a6878] hover:text-[#f5a623] hover:bg-[#f5a623]/10" title="Edit"><Pencil size={12} /></button>
                <button
                  onClick={() => remove(n.custom!)}
                  disabled={n.custom.accountCount > 0}
                  className="p-1 rounded text-[#5a6878] hover:text-[#ff3d3d] hover:bg-[#ff3d3d]/10 disabled:opacity-30 disabled:hover:text-[#5a6878] disabled:hover:bg-transparent"
                  title={n.custom.accountCount > 0 ? 'In use by accounts — move them first' : 'Delete'}
                ><Trash2 size={12} /></button>
              </div>
            )}
          </td>
        </tr>
        {open && n.children.map(c => renderNode(c, depth + 1))}
      </Fragment>
    );
  };

  return (
    <div className="p-4">
      <div className="flex items-center justify-between mb-5">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 bg-[#f5a623]/10 rounded-xl flex items-center justify-center"><FolderTree size={18} className="text-[#f5a623]" /></div>
          <div>
            <h2 className="text-[16px] font-bold text-[#e2e8f0]">Account Groups</h2>
            <p className="text-[11px] text-[#5a6878]">List of Groups as in Tally: 15 primary groups and 13 sub-groups are built in. Add your own under any of them.</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={load} className="p-1.5 text-[#5a6878] hover:text-[#e2e8f0]" title="Refresh"><RefreshCw size={14} /></button>
          <button onClick={() => setEditing('new')} className="flex items-center gap-1.5 px-3 py-2 bg-[#f5a623] text-black text-[12px] font-bold rounded-lg hover:bg-[#e09612]"><Plus size={13} /> New Group</button>
        </div>
      </div>

      <div className="flex items-center gap-3 mb-3">
        <div className="flex items-center gap-2 max-w-xs flex-1 bg-[#0a0d12] border border-[#252e3a] rounded-lg px-3 py-2">
          <Search size={12} className="text-[#5a6878]" />
          <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search groups..." className="flex-1 bg-transparent text-[12px] text-[#e2e8f0] placeholder:text-[#5a6878] focus:outline-none" />
        </div>
        <button onClick={() => setCollapsed(new Set())} className="text-[11px] text-[#8899aa] hover:text-[#e2e8f0]">Expand all</button>
        <button onClick={() => setCollapsed(new Set(allParents))} className="text-[11px] text-[#8899aa] hover:text-[#e2e8f0]">Collapse all</button>
      </div>

      <div className="bg-[#161c24] border border-[#252e3a] rounded-xl overflow-hidden">
        <table className="w-full text-[11px]">
          <thead><tr className="border-b border-[#252e3a] bg-[#0a0d12]">
            {['Group', 'Under', 'Nature', 'Type', 'Ledgers', ''].map(h => (
              <th key={h} className="text-left px-3 py-3 text-[#8899aa] font-semibold uppercase tracking-wider text-[9px]">{h}</th>
            ))}
          </tr></thead>
          <tbody className="divide-y divide-[#1a2028]">
            {bands.map(b => (
              <Fragment key={b.band}>
                <tr className="bg-[#0a0d12]">
                  <td colSpan={6} className="px-3 py-2 text-[10px] font-bold uppercase tracking-wider text-[#5a6878]">{b.band}</td>
                </tr>
                {b.nodes.length === 0
                  ? <tr><td colSpan={6} className="px-3 py-3 text-[#5a6878]">No matching groups</td></tr>
                  : b.nodes.map(n => renderNode(n, 0))}
              </Fragment>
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

// Tally groups in tree order, sub-groups listed right after their primary.
function underOptions(pl: boolean) {
  const out: { name: string; depth: number }[] = [];
  for (const p of TALLY_TREE.filter(g => g.under === null && g.pl === pl)) {
    out.push({ name: p.name, depth: 0 });
    for (const s of TALLY_TREE.filter(g => g.under === p.name)) out.push({ name: s.name, depth: 1 });
  }
  return out;
}

function GroupForm({ target, onClose, onSaved }: {
  target: CustomAccountGroup | null; onClose: () => void; onSaved: () => void;
}) {
  const legacyParent = !!target && isPrimary(target.parent);
  const [name, setName] = useState(target?.name ?? '');
  const [parent, setParent] = useState<string>(target ? (legacyParent ? '' : target.parent) : 'Capital Account');
  const [description, setDescription] = useState(target?.description ?? '');
  const [saving, setSaving] = useState(false);
  const nature = parent ? natureOf(parent) : null;

  const save = async () => {
    if (!name.trim()) { toast.error('Group name is required'); return; }
    if (!parent) { toast.error('Choose the Tally group this sits under'); return; }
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
            <label className={lbl}>Under</label>
            <select className={inp} value={parent} onChange={e => setParent(e.target.value)}>
              {!parent && <option value="" disabled>Select a Tally group…</option>}
              {([['Balance Sheet', false], ['Profit & Loss', true]] as const).map(([label, pl]) => (
                <optgroup key={label} label={label}>
                  {underOptions(pl).map(o => (
                    <option key={o.name} value={o.name}>{o.depth ? '    ' : ''}{o.name}</option>
                  ))}
                </optgroup>
              ))}
            </select>
            {legacyParent && !parent && (
              <p className="text-[10px] text-[#f5a623] mt-1">This group was saved under "{target!.parent}". Choose the Tally group it belongs to.</p>
            )}
            {nature && <p className="text-[10px] text-[#5a6878] mt-1">Nature: <span style={{ color: NATURE_COLOR[nature] }}>{nature}</span></p>}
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
