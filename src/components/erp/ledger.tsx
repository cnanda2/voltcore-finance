'use client';

import { Fragment, useState, useEffect, useCallback, useMemo } from 'react';
import {
  BookOpen, Plus, Pencil, Trash2, Loader2, Search, Wallet, TrendingUp, TrendingDown,
  Scale, ChevronRight, ChevronDown, FileText, Landmark, Calculator, Layers, RefreshCw, Check, Filter,
} from 'lucide-react';
import { Popover, PopoverTrigger, PopoverContent } from '@/components/ui/popover';
import { toast } from 'sonner';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import {
  AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle,
  AlertDialogDescription, AlertDialogFooter, AlertDialogAction, AlertDialogCancel,
} from '@/components/ui/alert-dialog';
import { ExportButton, type ExportColumn } from './_import-export';
import VoucherDialog from './_accounting-voucher';
import { PRIMARY_GROUPS, TALLY_SUBGROUPS, primaryOf, isPrimary, tallyHeadOf, allGroups, type PrimaryGroup } from '@/lib/tally-groups';
import { getCurrentUserEmail } from '@/lib/current-user';
import { fetchAccountGroups } from '@/lib/account-groups-client';

/* ────────────────────────── Types ────────────────────────── */

interface AccountRow {
  id: number;
  source: string;
  accountCode: string;
  name: string;
  group: string | null;
  type: string | null;
  parentAccount: string | null;
  status: string;
  opening: number;
  debit: number;
  credit: number;
  closing: number;
  balanceType: string;
}

interface GroupRow {
  group: string;
  opening: number;
  debit: number;
  credit: number;
  closing: number;
  count: number;
}

interface Summary {
  assets: number;
  liabilities: number;
  capital: number;
  income: number;
  expenses: number;
  netProfit: number;
  totalDebit: number;
  totalCredit: number;
}

interface ViewData {
  from: string | null;
  to: string | null;
  accounts: AccountRow[];
  groups: GroupRow[];
  summary: Summary;
}

interface VoucherRow {
  entryId: number;
  entryNo: string;
  date: string;
  voucherType: string | null;
  status: string;
  description: string | null;
  reference: string | null;
  debit: number;
  credit: number;
  balance: number;
  balanceType: string;
}

interface DrillData {
  account: { id: number; accountCode: string; name: string; group: string | null; type: string | null; parentAccount: string | null };
  opening: number;
  vouchers: VoucherRow[];
  closing: number;
  balanceType: string;
  debitTotal: number;
  creditTotal: number;
}

/* ────────────────────────── Constants ────────────────────────── */

const TYPES = ['Asset', 'Liability', 'Equity', 'Income', 'Expense'];
const TYPE_BY_PRIMARY: Record<PrimaryGroup, string> = { Assets: 'Asset', Liabilities: 'Liability', Capital: 'Equity', Income: 'Income', Expenses: 'Expense' };

// Group accents are emitted as inline styles (icon colours, stat strips), so
// they must be theme tokens rather than raw neon hex — an inline style bypasses
// the light-mode override layer, leaving neon-on-light. The chart-* tokens
// resolve to the vivid neon set in dark mode and the deeper professional set in
// light mode, matching the rest of the app.
const GROUP_META: Record<PrimaryGroup, { color: string; icon: typeof Wallet }> = {
  Assets: { color: 'var(--chart-2)', icon: Wallet },
  Liabilities: { color: 'var(--chart-5)', icon: Scale },
  Capital: { color: 'var(--chart-4)', icon: Landmark },
  Income: { color: 'var(--chart-3)', icon: TrendingUp },
  Expenses: { color: 'var(--chart-1)', icon: TrendingDown },
};

const VOUCHER_BADGE: Record<string, string> = {
  Payment: 'bg-[#ff3d3d]/15 text-[#ff3d3d]',
  Receipt: 'bg-[#00e676]/15 text-[#00e676]',
  Journal: 'bg-[#00d4ff]/15 text-[#00d4ff]',
  Contra: 'bg-[#a78bfa]/15 text-[#a78bfa]',
  Sales: 'bg-[#00e676]/15 text-[#00e676]',
  Purchase: 'bg-[#f5a623]/15 text-[#f5a623]',
  'Credit Note': 'bg-[#f5a623]/15 text-[#f5a623]',
  'Debit Note': 'bg-[#a78bfa]/15 text-[#a78bfa]',
};

const LEDGER_COLUMNS: ExportColumn<AccountRow>[] = [
  { header: 'Code', accessor: 'accountCode' },
  { header: 'Account Name', accessor: 'name' },
  { header: 'Group', accessor: 'group' },
  { header: 'Type', accessor: 'type' },
  { header: 'Opening', accessor: 'opening' },
  { header: 'Debit', accessor: 'debit' },
  { header: 'Credit', accessor: 'credit' },
  { header: 'Closing', accessor: 'closing' },
  { header: 'Dr/Cr', accessor: 'balanceType' },
];

const inr = (n: number) => `₹${(n ?? 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const inrL = (n: number) => `₹${(n / 100000).toFixed(2)} L`;

/* Column filters: text columns match by substring; amount columns accept
   `>1000`, `>=1000`, `<500`, `<=500`, `=0`, a range `100-500`, or a plain
   number (substring of the raw value). */
type ColFilters = {
  code: string; name: string; group: string;
  opening: string; debit: string; credit: string; closing: string;
  drcr: string;
};
const EMPTY_COL_FILTERS: ColFilters = { code: '', name: '', group: '', opening: '', debit: '', credit: '', closing: '', drcr: '' };

function matchAmount(value: number, expr: string): boolean {
  const e = expr.replace(/[₹,\s]/g, '');
  if (!e) return true;
  const op = e.match(/^(>=|<=|>|<|=)(-?\d+(?:\.\d+)?)$/);
  if (op) {
    const n = Number(op[2]);
    switch (op[1]) {
      case '>': return value > n;
      case '>=': return value >= n;
      case '<': return value < n;
      case '<=': return value <= n;
      default: return Math.abs(value - n) < 0.005;
    }
  }
  const range = e.match(/^(-?\d+(?:\.\d+)?)-(-?\d+(?:\.\d+)?)$/);
  if (range) {
    const lo = Math.min(Number(range[1]), Number(range[2]));
    const hi = Math.max(Number(range[1]), Number(range[2]));
    return value >= lo && value <= hi;
  }
  return String(value).includes(e);
}

const COL_FILTER_INPUT = 'w-full bg-[#0a0d12] border border-[#252e3a] rounded px-1.5 py-1 text-[10px] text-[#e2e8f0] placeholder:text-[#5a6878] focus:border-[#f5a623] focus:outline-none';

function ColFilterHeader({ label, active, onClear, align = 'left', children }: {
  label: string; active: boolean; onClear: () => void; align?: 'left' | 'right'; children: React.ReactNode;
}) {
  return (
    <th className={`py-2 px-3 font-semibold uppercase tracking-wider text-[9px] whitespace-nowrap ${align === 'right' ? 'text-right' : 'text-left'}`}>
      <Popover>
        <PopoverTrigger asChild>
          <button className={`inline-flex items-center gap-1 uppercase tracking-wider hover:text-[#e2e8f0] ${active ? 'text-[#f5a623]' : 'text-[#5a6878]'}`}>
            {label}
            <Filter size={10} className={active ? 'fill-[#f5a623]' : 'opacity-60'} />
          </button>
        </PopoverTrigger>
        <PopoverContent align={align === 'right' ? 'end' : 'start'} className="w-56 p-2.5 bg-[#161c24] border-[#252e3a] text-[#e2e8f0] normal-case tracking-normal font-normal">
          <div className="flex items-center justify-between mb-2">
            <span className="text-[10px] font-semibold text-[#8899aa] uppercase tracking-wider">Filter {label}</span>
            {active && <button onClick={onClear} className="text-[10px] text-[#f5a623] hover:underline">Clear</button>}
          </div>
          {children}
        </PopoverContent>
      </Popover>
    </th>
  );
}

function OptionList({ options, value, onChange }: { options: string[]; value: string; onChange: (v: string) => void }) {
  return (
    <div className="max-h-56 overflow-y-auto -mx-1">
      {['', ...options].map(o => (
        <button key={o || '__all'} onClick={() => onChange(o)}
          className={`w-full flex items-center gap-2 px-2 py-1 rounded text-[11px] text-left ${value === o ? 'bg-[#f5a623]/15 text-[#f5a623]' : 'text-[#8899aa] hover:bg-[#141920] hover:text-[#e2e8f0]'}`}>
          <Check size={11} className={value === o ? '' : 'invisible'} />
          {o || 'All'}
        </button>
      ))}
    </div>
  );
}

const groupLabel = (a: AccountRow) => tallyHeadOf(a.group, a.name, primaryOf(a.group, a.type)) || primaryOf(a.group, a.type);

function todayISO() {
  return new Date().toISOString().slice(0, 10);
}
function fyStartISO() {
  const now = new Date();
  const y = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
  return `${y}-04-01`;
}

/* ────────────────────────── Component ────────────────────────── */

export default function Ledger() {
  const [view, setView] = useState<ViewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [from, setFrom] = useState(fyStartISO());
  const [to, setTo] = useState(todayISO());
  const [search, setSearch] = useState('');
  const [groupFilter, setGroupFilter] = useState('all');
  const [colFilters, setColFilters] = useState<ColFilters>(EMPTY_COL_FILTERS);
  const setCol = (k: keyof ColFilters, v: string) => setColFilters(prev => ({ ...prev, [k]: v }));
  const hasColFilters = Object.values(colFilters).some(v => v !== '');
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set(PRIMARY_GROUPS.flatMap(p => TALLY_SUBGROUPS[p].map(s => `s:${p}:${s}`))));

  const [drillOpen, setDrillOpen] = useState(false);
  const [drillLoading, setDrillLoading] = useState(false);
  const [drill, setDrill] = useState<DrillData | null>(null);

  const [summaryOpen, setSummaryOpen] = useState(false);
  const [voucherOpen, setVoucherOpen] = useState(false);

  const [formOpen, setFormOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<AccountRow | null>(null);
  const [form, setForm] = useState({ name: '', group: 'Assets', type: 'Asset', parentId: '' as string, isActive: true });
  const [submitting, setSubmitting] = useState(false);

  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<AccountRow | null>(null);

  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulk, setBulk] = useState({ group: '', type: '', status: '' });
  const [bulkSaving, setBulkSaving] = useState(false);

  const accounts = view?.accounts ?? [];
  const summary = view?.summary;

  const fetchView = useCallback(async () => {
    try {
      setLoading(true);
      // Custom groups must be registered before the tree below is derived.
      const [res] = await Promise.all([
        fetch(`/api/ledger/view?from=${from}&to=${to}`, { cache: 'no-store' }),
        fetchAccountGroups().catch(() => null),
      ]);
      const json = await res.json();
      if (json.success) setView(json.data);
      else toast.error(json.error || 'Failed to load ledger');
    } catch {
      toast.error('Network error while loading ledger');
    } finally {
      setLoading(false);
    }
  }, [from, to]);

  useEffect(() => { fetchView(); }, [fetchView]);

  /* ── Derived: Tally group tree (primary → sub-groups → ledgers) ── */
  const tree = useMemo(() => {
    const agg = (list: AccountRow[]) => list.reduce(
      (s, a) => ({ opening: s.opening + a.opening, debit: s.debit + a.debit, credit: s.credit + a.credit, closing: s.closing + a.closing }),
      { opening: 0, debit: 0, credit: 0, closing: 0 },
    );
    return PRIMARY_GROUPS.map(primary => {
      const inPrimary = accounts.filter(a => primaryOf(a.group, a.type) === primary);
      const subs = TALLY_SUBGROUPS[primary].map(name => {
        const ledgers = inPrimary.filter(a => tallyHeadOf(a.group, a.name, primary) === name);
        return { name, ledgers, totals: agg(ledgers) };
      });
      const direct = inPrimary.filter(a => tallyHeadOf(a.group, a.name, primary) === null);
      return { primary, count: inPrimary.length, total: agg(inPrimary).closing, direct, subs, totals: agg(inPrimary) };
    });
  }, [accounts]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return accounts.filter(a => {
      const matchSearch = q === '' || a.accountCode.toLowerCase().includes(q) || a.name.toLowerCase().includes(q) || (a.parentAccount || '').toLowerCase().includes(q);
      let matchGroup = true;
      if (groupFilter !== 'all') {
        const primary = primaryOf(a.group, a.type);
        matchGroup = isPrimary(groupFilter)
          ? primary === groupFilter
          : tallyHeadOf(a.group, a.name, primary) === groupFilter || a.group === groupFilter;
      }
      if (!matchSearch || !matchGroup) return false;
      const cf = colFilters;
      if (cf.code && !a.accountCode.toLowerCase().includes(cf.code.trim().toLowerCase())) return false;
      if (cf.name && !a.name.toLowerCase().includes(cf.name.trim().toLowerCase())) return false;
      if (cf.group && groupLabel(a) !== cf.group) return false;
      if (cf.drcr && a.balanceType !== cf.drcr) return false;
      return matchAmount(a.opening, cf.opening)
        && matchAmount(a.debit, cf.debit)
        && matchAmount(a.credit, cf.credit)
        && matchAmount(a.closing, cf.closing);
    });
  }, [accounts, search, groupFilter, colFilters]);

  const groupOptions = useMemo(() => Array.from(new Set(accounts.map(groupLabel))).sort(), [accounts]);

  const totals = useMemo(() => filtered.reduce((s, r) => ({ debit: s.debit + r.debit, credit: s.credit + r.credit, closing: s.closing + r.closing }), { debit: 0, credit: 0, closing: 0 }), [filtered]);

  const parentOptions = useMemo(() => accounts.filter(a => a.id !== editTarget?.id).map(a => ({ id: a.id, code: a.accountCode, name: a.name })), [accounts, editTarget]);

  const toggleGroup = (g: string) => {
    setCollapsed(prev => {
      const next = new Set(prev);
      if (next.has(g)) next.delete(g); else next.add(g);
      return next;
    });
  };

  /* ── Account CRUD (FinAccount via /api/coa) ── */
  const openCreate = () => {
    setEditTarget(null);
    const g = groupFilter === 'all' ? 'Assets' : groupFilter;
    setForm({ name: '', group: g, type: TYPE_BY_PRIMARY[primaryOf(g)], parentId: '', isActive: true });
    setFormOpen(true);
  };
  const openEdit = (r: AccountRow) => {
    setEditTarget(r);
    setForm({ name: r.name, group: r.group || 'Assets', type: r.type || 'Asset', parentId: '', isActive: r.status === 'Active' });
    setFormOpen(true);
  };
  const saveAccount = async () => {
    if (!form.name.trim()) { toast.error('Account name is required'); return; }
    setSubmitting(true);
    try {
      const res = await fetch('/api/coa', {
        method: editTarget ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(editTarget
          ? { id: editTarget.id, name: form.name.trim(), group: form.group, type: form.type, isActive: form.isActive }
          : { name: form.name.trim(), group: form.group, type: form.type, parentId: form.parentId ? Number(form.parentId) : null }),
      });
      const json = await res.json();
      if (json.success) {
        toast.success(editTarget ? 'Ledger updated' : 'Ledger created');
        setFormOpen(false);
        await fetchView();
      } else toast.error(json.error || 'Save failed');
    } catch { toast.error('Network error'); }
    finally { setSubmitting(false); }
  };
  const confirmDelete = async () => {
    if (!deleteTarget) return;
    try {
      const res = await fetch(`/api/coa?id=${deleteTarget.id}`, { method: 'DELETE' });
      const json = await res.json();
      if (json.success) { toast.success('Ledger deleted'); setDeleteOpen(false); await fetchView(); }
      else toast.error(json.error || 'Delete failed (may have children or postings)');
    } catch { toast.error('Network error'); }
  };

  /* ── Bulk update (FinAccount via /api/coa/bulk) ── */
  const saveBulk = async () => {
    if (!bulk.group && !bulk.type && !bulk.status) { toast.error('Choose at least one field to change'); return; }
    setBulkSaving(true);
    try {
      const res = await fetch('/api/coa/bulk', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ids: [...selected],
          group: bulk.group || undefined,
          type: bulk.type || undefined,
          isActive: bulk.status ? bulk.status === 'Active' : undefined,
          actor: getCurrentUserEmail(),
        }),
      });
      const json = await res.json();
      if (json.success) {
        toast.success(`${json.data.updated} ledger(s) updated`);
        setBulkOpen(false);
        setSelected(new Set());
        await fetchView();
      } else toast.error(json.error || 'Bulk update failed');
    } catch { toast.error('Network error'); }
    finally { setBulkSaving(false); }
  };

  /* ── Drill ── */
  const openDrill = async (acc: AccountRow) => {
    setDrillOpen(true);
    setDrillLoading(true);
    setDrill(null);
    try {
      const res = await fetch(`/api/ledger/vouchers?code=${encodeURIComponent(acc.accountCode)}&from=${from}&to=${to}`, { cache: 'no-store' });
      const json = await res.json();
      if (json.success) setDrill(json.data);
      else toast.error(json.error || 'Failed to load vouchers');
    } catch { toast.error('Network error'); }
    finally { setDrillLoading(false); }
  };

  if (loading && !view) {
    return <div className="flex items-center justify-center h-64"><Loader2 className="animate-spin text-[#f5a623]" size={24} /></div>;
  }

  const s = summary;
  const netProfit = s?.netProfit ?? 0;

  return (
    <div className="space-y-3 p-4">
      {/* ═══ Command bar ═══ */}
      <div className="flex items-center gap-2 flex-wrap">
        <div className="flex items-center gap-2 mr-2">
          <BookOpen size={16} className="text-[#f5a623]" />
          <span className="text-[14px] font-semibold text-[#e2e8f0]">Ledger</span>
          <span className="vc-badge bg-[#252e3a] text-[#8899aa]">{accounts.length} ledgers</span>
        </div>

        <div className="flex items-center gap-1.5 px-2 py-1.5 rounded-lg bg-[#0a0d12] border border-[#252e3a]">
          <span className="text-[9px] uppercase tracking-wider text-[#5a6878] font-semibold">From</span>
          <input type="date" value={from} onChange={e => setFrom(e.target.value)} className="bg-transparent text-[11px] text-[#e2e8f0] focus:outline-none" />
          <span className="text-[9px] uppercase tracking-wider text-[#5a6878] font-semibold ml-1">To</span>
          <input type="date" value={to} onChange={e => setTo(e.target.value)} className="bg-transparent text-[11px] text-[#e2e8f0] focus:outline-none" />
        </div>

        <button onClick={() => setSummaryOpen(true)} className="vc-btn-ghost flex items-center gap-1.5 text-[11px]"><Calculator size={13} /> Group Summary</button>
        <button onClick={() => setVoucherOpen(true)} className="vc-btn-primary flex items-center gap-1.5 text-[11px]"><Plus size={13} /> New Voucher</button>
        <button onClick={openCreate} className="vc-btn-ghost flex items-center gap-1.5 text-[11px]"><Layers size={13} /> New Ledger</button>
        <div className="ml-auto flex items-center gap-2">
          <button onClick={fetchView} className="vc-btn-ghost flex items-center gap-1.5 text-[11px]"><RefreshCw size={13} /> Refresh</button>
          <ExportButton records={filtered} columns={LEDGER_COLUMNS} filename="ledger" />
        </div>
      </div>

      {/* ═══ KPI strip ═══ */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-2">
        {[
          { label: 'Assets', value: s?.assets ?? 0, color: 'var(--chart-2)', icon: Wallet },
          { label: 'Liabilities', value: s?.liabilities ?? 0, color: 'var(--chart-5)', icon: Scale },
          { label: 'Income', value: s?.income ?? 0, color: 'var(--chart-3)', icon: TrendingUp },
          { label: 'Expenses', value: s?.expenses ?? 0, color: 'var(--chart-1)', icon: TrendingDown },
          { label: 'Net Profit', value: netProfit, color: netProfit >= 0 ? 'var(--chart-3)' : 'var(--chart-5)', icon: Calculator },
        ].map(k => {
          const Icon = k.icon;
          return (
            <div key={k.label} className="vc-stat-card relative overflow-hidden">
              <div className="absolute top-0 left-0 right-0 h-[3px]" style={{ background: k.color }} />
              <div className="flex items-center gap-2 mb-1">
                <Icon size={12} style={{ color: k.color }} />
                <span className="text-[9px] uppercase tracking-[1.5px] text-[#5a6878] font-semibold">{k.label}</span>
              </div>
              <div className="text-[16px] font-bold" style={{ fontFamily: "'Barlow Condensed', sans-serif", color: k.color }}>{inrL(k.value)}</div>
            </div>
          );
        })}
      </div>

      {/* ═══ Two-pane: group tree + ledger table ═══ */}
      <div className="grid grid-cols-1 xl:grid-cols-[240px_1fr] gap-3">
        {/* Group tree */}
        <div className="vc-panel p-0 overflow-hidden">
          <div className="vc-panel-header">
            <Layers size={14} className="text-[#f5a623]" />
            <span className="text-[11px] font-semibold text-[#e2e8f0]">Groups</span>
          </div>
          <div className="max-h-[560px] overflow-y-auto py-1">
            <button onClick={() => setGroupFilter('all')}
              className={`w-full flex items-center gap-2 px-3 py-1.5 text-[11px] text-left ${groupFilter === 'all' ? 'bg-[#f5a623]/15 text-[#f5a623]' : 'text-[#8899aa] hover:bg-[#141920]'}`}>
              <BookOpen size={12} /> All Ledgers
              <span className="ml-auto font-mono text-[10px]">{accounts.length}</span>
            </button>
            {tree.map(node => {
              const meta = GROUP_META[node.primary];
              const Icon = meta.icon;
              const pKey = `p:${node.primary}`;
              const pCollapsed = collapsed.has(pKey);
              const pActive = groupFilter === node.primary;
              return (
                <div key={node.primary}>
                  <div className={`flex items-center gap-1 px-2 py-1.5 cursor-pointer ${pActive ? 'bg-[#f5a623]/10' : 'hover:bg-[#141920]'}`}
                    onClick={() => setGroupFilter(node.primary)}>
                    <button onClick={e => { e.stopPropagation(); toggleGroup(pKey); }} className="text-[#5a6878] hover:text-[#e2e8f0]">
                      {pCollapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                    </button>
                    <Icon size={12} style={{ color: meta.color }} />
                    <span className="text-[11px] font-semibold" style={{ color: pActive ? meta.color : 'var(--vc-text)' }}>{node.primary}</span>
                    <span className="ml-auto font-mono text-[10px] text-[#5a6878]">{node.count}</span>
                  </div>
                  {!pCollapsed && (
                    <>
                      {node.direct.map(a => (
                        <button key={`d-${a.id}`} onClick={() => openDrill(a)} className="w-full flex items-center gap-2 pl-6 pr-3 py-1 text-[11px] text-left text-[#8899aa] hover:bg-[#141920] hover:text-[#e2e8f0]">
                          <span className="font-mono text-[10px] text-[#f5a623]">{a.accountCode}</span>
                          <span className="truncate">{a.name}</span>
                          <span className="ml-auto font-mono text-[10px] text-[#5a6878]">{a.balanceType}</span>
                        </button>
                      ))}
                      {node.subs.map(sub => {
                        const sKey = `s:${node.primary}:${sub.name}`;
                        const sCollapsed = collapsed.has(sKey);
                        const sActive = groupFilter === sub.name;
                        return (
                          <div key={sKey}>
                            <div className={`flex items-center gap-1 pl-4 pr-2 py-1 cursor-pointer ${sActive ? 'bg-[#f5a623]/10' : 'hover:bg-[#141920]'}`}
                              onClick={() => setGroupFilter(sub.name)}>
                              <button onClick={e => { e.stopPropagation(); toggleGroup(sKey); }} className={`text-[#5a6878] ${sub.ledgers.length ? '' : 'opacity-40'}`}>
                                {sCollapsed ? <ChevronRight size={11} /> : <ChevronDown size={11} />}
                              </button>
                              <span className={`text-[10.5px] ${sActive ? 'text-[#f5a623]' : sub.ledgers.length ? 'text-[#8899aa]' : 'text-[#5a6878]'}`}>{sub.name}</span>
                              <span className="ml-auto font-mono text-[9.5px] text-[#5a6878]">{sub.ledgers.length}</span>
                            </div>
                            {!sCollapsed && sub.ledgers.map(a => (
                              <button key={`s-${a.id}`} onClick={() => openDrill(a)} className="w-full flex items-center gap-2 pl-9 pr-3 py-1 text-[10.5px] text-left text-[#8899aa] hover:bg-[#141920] hover:text-[#e2e8f0]">
                                <span className="font-mono text-[9.5px] text-[#f5a623]">{a.accountCode}</span>
                                <span className="truncate">{a.name}</span>
                                <span className="ml-auto font-mono text-[9.5px] text-[#5a6878]">{a.balanceType}</span>
                              </button>
                            ))}
                          </div>
                        );
                      })}
                    </>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Ledger table */}
        <div className="vc-panel p-0 overflow-hidden">
          <div className="px-3 py-2 border-b border-[#252e3a] flex items-center gap-3 flex-wrap">
            <div className="relative w-64">
              <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[#5a6878]" />
              <input value={search} onChange={e => setSearch(e.target.value)}
                placeholder="Search code or account name..."
                className="w-full bg-[#0a0d12] border border-[#252e3a] rounded-lg pl-8 pr-3 py-1.5 text-[11px] text-[#e2e8f0] placeholder:text-[#5a6878] focus:border-[#f5a623] focus:outline-none" />
            </div>
            <span className="text-[10px] text-[#5a6878]">
              Showing <span className="text-[#e2e8f0] font-medium">{filtered.length}</span> of {accounts.length}
            </span>
            {selected.size > 0 && (
              <span className="flex items-center gap-2 px-2 py-1 rounded-lg bg-[#f5a623]/10 border border-[#f5a623]/30">
                <span className="text-[10px] text-[#f5a623] font-semibold">{selected.size} selected</span>
                <button onClick={() => { setBulk({ group: '', type: '', status: '' }); setBulkOpen(true); }} className="text-[10px] font-bold text-black bg-[#f5a623] rounded px-2 py-0.5">Bulk Update</button>
                <button onClick={() => setSelected(new Set())} className="text-[10px] text-[#8899aa] hover:text-[#e2e8f0]">Deselect</button>
              </span>
            )}
            {(search || groupFilter !== 'all' || hasColFilters) && (
              <button onClick={() => { setSearch(''); setGroupFilter('all'); setColFilters(EMPTY_COL_FILTERS); }} className="text-[10px] text-[#f5a623] hover:underline">Clear</button>
            )}
            <div className="ml-auto flex items-center gap-4 text-[10px] font-mono">
              <span className="text-[#5a6878]">Dr <span className="text-[#00e676]">{inr(totals.debit)}</span></span>
              <span className="text-[#5a6878]">Cr <span className="text-[#ff3d3d]">{inr(totals.credit)}</span></span>
            </div>
          </div>

          <div className="overflow-x-auto">
            <div className="max-h-[520px] overflow-y-auto">
              <table className="w-full text-[11px]">
                <thead className="sticky top-0 z-10">
                  <tr className="bg-[#0f1318] border-b border-[#252e3a]">
                    <th className="py-2 pl-3 pr-0 w-6">
                      <input type="checkbox" aria-label="Select all shown ledgers" className="accent-[#f5a623] cursor-pointer"
                        checked={filtered.length > 0 && filtered.every(r => selected.has(r.id))}
                        onChange={e => setSelected(e.target.checked ? new Set(filtered.map(r => r.id)) : new Set())} />
                    </th>
                    <ColFilterHeader label="Code" active={!!colFilters.code} onClear={() => setCol('code', '')}>
                      <input autoFocus value={colFilters.code} onChange={e => setCol('code', e.target.value)} placeholder="Code contains..." className={COL_FILTER_INPUT} />
                    </ColFilterHeader>
                    <ColFilterHeader label="Account Name" active={!!colFilters.name} onClear={() => setCol('name', '')}>
                      <input autoFocus value={colFilters.name} onChange={e => setCol('name', e.target.value)} placeholder="Name contains..." className={COL_FILTER_INPUT} />
                    </ColFilterHeader>
                    <ColFilterHeader label="Group" active={!!colFilters.group} onClear={() => setCol('group', '')}>
                      <OptionList options={groupOptions} value={colFilters.group} onChange={v => setCol('group', v)} />
                    </ColFilterHeader>
                    {([['opening', 'Opening'], ['debit', 'Debit'], ['credit', 'Credit'], ['closing', 'Closing']] as const).map(([k, label]) => (
                      <ColFilterHeader key={k} label={label} align="right" active={!!colFilters[k]} onClear={() => setCol(k, '')}>
                        <input autoFocus value={colFilters[k]} onChange={e => setCol(k, e.target.value)} placeholder="e.g. >1000, <=500, 100-500" className={COL_FILTER_INPUT} />
                        <div className="mt-1.5 text-[9px] text-[#5a6878] leading-snug">Use &gt;, &gt;=, &lt;, &lt;=, = or a range like 1000-5000</div>
                      </ColFilterHeader>
                    ))}
                    <ColFilterHeader label="Dr/Cr" active={!!colFilters.drcr} onClear={() => setCol('drcr', '')}>
                      <OptionList options={['Dr', 'Cr']} value={colFilters.drcr} onChange={v => setCol('drcr', v)} />
                    </ColFilterHeader>
                    <th className="py-2 px-2 text-left">
                      {hasColFilters && (
                        <button onClick={() => setColFilters(EMPTY_COL_FILTERS)} className="text-[9px] text-[#f5a623] hover:underline whitespace-nowrap">Reset</button>
                      )}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1a2028]">
                  {filtered.map(r => (
                    <tr key={r.id} className={`hover:bg-[#141920] transition-colors cursor-pointer ${selected.has(r.id) ? 'bg-[#f5a623]/5' : ''}`} onClick={() => openDrill(r)}>
                      <td className="py-2 pl-3 pr-0" onClick={e => e.stopPropagation()}>
                        <input type="checkbox" aria-label={`Select ${r.name}`} className="accent-[#f5a623] cursor-pointer" checked={selected.has(r.id)}
                          onChange={() => setSelected(prev => { const n = new Set(prev); if (n.has(r.id)) n.delete(r.id); else n.add(r.id); return n; })} />
                      </td>
                      <td className="py-2 px-3 text-[#f5a623] font-mono font-medium whitespace-nowrap">{r.accountCode}</td>
                      <td className="py-2 px-3 text-[#e2e8f0] font-medium">{r.name}</td>
                      <td className="py-2 px-3 font-medium whitespace-nowrap" style={{ color: GROUP_META[primaryOf(r.group, r.type)].color }}>{tallyHeadOf(r.group, r.name, primaryOf(r.group, r.type)) || primaryOf(r.group, r.type)}</td>
                      <td className="py-2 px-3 text-right font-mono text-[#8899aa] whitespace-nowrap">{inr(r.opening)}</td>
                      <td className="py-2 px-3 text-right font-mono text-[#00e676] whitespace-nowrap">{r.debit ? inr(r.debit) : '—'}</td>
                      <td className="py-2 px-3 text-right font-mono text-[#ff3d3d] whitespace-nowrap">{r.credit ? inr(r.credit) : '—'}</td>
                      <td className="py-2 px-3 text-right font-mono text-[#e2e8f0] font-semibold whitespace-nowrap">{inr(r.closing)}</td>
                      <td className="py-2 px-3 whitespace-nowrap">
                        <span className={`vc-badge ${r.balanceType === 'Dr' ? 'bg-[#00d4ff]/15 text-[#00d4ff]' : 'bg-[#a78bfa]/15 text-[#a78bfa]'}`}>{r.balanceType}</span>
                      </td>
                      <td className="py-2 px-2">
                        <div className="flex items-center gap-1">
                          <button onClick={e => { e.stopPropagation(); openEdit(r); }} className="p-1 rounded text-[#5a6878] hover:text-[#00d4ff] hover:bg-[#00d4ff]/10"><Pencil size={12} /></button>
                          <button onClick={e => { e.stopPropagation(); setDeleteTarget(r); setDeleteOpen(true); }} className="p-1 rounded text-[#5a6878] hover:text-[#ff3d3d] hover:bg-[#ff3d3d]/10"><Trash2 size={12} /></button>
                        </div>
                      </td>
                    </tr>
                  ))}
                  {filtered.length === 0 && (
                    <tr><td colSpan={10} className="py-10 text-center text-[#5a6878]">{search || groupFilter !== 'all' || hasColFilters ? 'No ledgers match your filters.' : 'No ledger accounts yet.'}</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
          <div className="px-3 py-2 border-t border-[#252e3a] bg-[#0a0d12] flex items-center justify-between text-[10px] text-[#5a6878]">
            <span>Click a row to view its vouchers</span>
            <span className="font-mono">Net movement <span className="text-[#e2e8f0]">{inr(totals.closing)}</span></span>
          </div>
        </div>
      </div>

      {/* ═══ Drill dialog ═══ */}
      <Dialog open={drillOpen} onOpenChange={setDrillOpen}>
        <DialogContent aria-describedby={undefined} className="bg-[#161c24] border-[#252e3a] text-[#e2e8f0] sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle className="text-[#f5a623] flex items-center gap-2">
              <FileText size={15} />
              {drill ? `${drill.account.accountCode} — ${drill.account.name}` : 'Ledger Vouchers'}
            </DialogTitle>
          </DialogHeader>
          {drillLoading ? (
            <div className="flex items-center justify-center h-40"><Loader2 className="animate-spin text-[#f5a623]" size={22} /></div>
          ) : drill ? (
            <div className="space-y-3">
              <div className="grid grid-cols-3 gap-2 text-[11px]">
                <div className="rounded-lg bg-[#0a0d12] border border-[#252e3a] p-2">
                  <div className="text-[9px] uppercase tracking-wider text-[#5a6878]">Opening</div>
                  <div className="font-mono text-[#e2e8f0]">{inr(drill.opening)}</div>
                </div>
                <div className="rounded-lg bg-[#0a0d12] border border-[#252e3a] p-2">
                  <div className="text-[9px] uppercase tracking-wider text-[#5a6878]">Period Dr / Cr</div>
                  <div className="font-mono"><span className="text-[#00e676]">{inr(drill.debitTotal)}</span> / <span className="text-[#ff3d3d]">{inr(drill.creditTotal)}</span></div>
                </div>
                <div className="rounded-lg bg-[#0a0d12] border border-[#252e3a] p-2">
                  <div className="text-[9px] uppercase tracking-wider text-[#5a6878]">Closing</div>
                  <div className="font-mono text-[#e2e8f0]">{inr(drill.closing)} <span className="text-[10px] text-[#a78bfa]">{drill.balanceType}</span></div>
                </div>
              </div>
              <div className="overflow-auto max-h-[360px] rounded-lg border border-[#252e3a]">
                <table className="w-full text-[10px]">
                  <thead className="sticky top-0 bg-[#0f1318]">
                    <tr>
                      {['Date', 'Voucher', 'Type', 'Narration', 'Debit', 'Credit', 'Balance'].map((h, i) => (
                        <th key={h} className={`py-2 px-2 text-[#5a6878] font-semibold uppercase tracking-wider text-[8px] whitespace-nowrap ${i >= 4 ? 'text-right' : 'text-left'}`}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#1a2028]">
                    {drill.vouchers.map((v, i) => (
                      <tr key={`${v.entryId}-${i}`} className="hover:bg-[#141920]">
                        <td className="py-1.5 px-2 font-mono text-[#8899aa] whitespace-nowrap">{v.date}</td>
                        <td className="py-1.5 px-2 font-mono text-[#f5a623] whitespace-nowrap">{v.entryNo}</td>
                        <td className="py-1.5 px-2"><span className={`vc-badge text-[8px] ${VOUCHER_BADGE[v.voucherType || ''] || 'bg-[#5a6878]/15 text-[#5a6878]'}`}>{v.voucherType || '—'}</span></td>
                        <td className="py-1.5 px-2 text-[#8899aa] max-w-[220px] truncate" title={v.description || ''}>{v.description || '—'}</td>
                        <td className="py-1.5 px-2 text-right font-mono text-[#00e676] whitespace-nowrap">{v.debit ? inr(v.debit) : '—'}</td>
                        <td className="py-1.5 px-2 text-right font-mono text-[#ff3d3d] whitespace-nowrap">{v.credit ? inr(v.credit) : '—'}</td>
                        <td className="py-1.5 px-2 text-right font-mono text-[#e2e8f0] whitespace-nowrap">{inr(v.balance)} <span className="text-[8px] text-[#a78bfa]">{v.balanceType}</span></td>
                      </tr>
                    ))}
                    {drill.vouchers.length === 0 && (
                      <tr><td colSpan={7} className="py-8 text-center text-[#5a6878]">No posted vouchers in this period.</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          ) : (
            <div className="py-8 text-center text-[#5a6878] text-[12px]">No data.</div>
          )}
          <DialogFooter>
            <button onClick={() => setDrillOpen(false)} className="vc-btn-ghost">Close</button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ═══ Group Summary dialog ═══ */}
      <Dialog open={summaryOpen} onOpenChange={setSummaryOpen}>
        <DialogContent aria-describedby={undefined} className="bg-[#161c24] border-[#252e3a] text-[#e2e8f0] sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle className="text-[#f5a623] flex items-center gap-2"><Calculator size={15} /> Group Summary</DialogTitle>
          </DialogHeader>
          <div className="overflow-auto max-h-[420px] rounded-lg border border-[#252e3a]">
            <table className="w-full text-[11px]">
              <thead className="sticky top-0 bg-[#0f1318]">
                <tr>
                  {['Group', 'Ledgers', 'Opening', 'Debit', 'Credit', 'Closing'].map((h, i) => (
                    <th key={h} className={`py-2 px-3 text-[#5a6878] font-semibold uppercase tracking-wider text-[9px] whitespace-nowrap ${i >= 2 ? 'text-right' : 'text-left'}`}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1a2028]">
                {tree.map(node => {
                  const directTotals = node.direct.reduce(
                    (s, a) => ({ opening: s.opening + a.opening, debit: s.debit + a.debit, credit: s.credit + a.credit, closing: s.closing + a.closing }),
                    { opening: 0, debit: 0, credit: 0, closing: 0 },
                  );
                  return (
                    <Fragment key={node.primary}>
                      <tr className="bg-[var(--vc-bg2)]">
                        <td className="py-2 px-3 font-semibold" style={{ color: GROUP_META[node.primary].color }}>{node.primary}</td>
                        <td className="py-2 px-3 font-mono text-[#8899aa]">{node.count}</td>
                        <td className="py-2 px-3 text-right font-mono text-[#8899aa]">{inr(node.totals.opening)}</td>
                        <td className="py-2 px-3 text-right font-mono text-[#00e676]">{inr(node.totals.debit)}</td>
                        <td className="py-2 px-3 text-right font-mono text-[#ff3d3d]">{inr(node.totals.credit)}</td>
                        <td className="py-2 px-3 text-right font-mono text-[#e2e8f0] font-semibold">{inr(node.totals.closing)}</td>
                      </tr>
                      {node.subs.filter(s => s.ledgers.length > 0).map(sub => (
                        <tr key={`${node.primary}-${sub.name}`} className="hover:bg-[#141920]">
                          <td className="py-1.5 px-3 pl-7 text-[10.5px] text-[#8899aa]">{sub.name}</td>
                          <td className="py-1.5 px-3 font-mono text-[#5a6878]">{sub.ledgers.length}</td>
                          <td className="py-1.5 px-3 text-right font-mono text-[#5a6878]">{inr(sub.totals.opening)}</td>
                          <td className="py-1.5 px-3 text-right font-mono text-[#00e676]">{inr(sub.totals.debit)}</td>
                          <td className="py-1.5 px-3 text-right font-mono text-[#ff3d3d]">{inr(sub.totals.credit)}</td>
                          <td className="py-1.5 px-3 text-right font-mono text-[#e2e8f0]">{inr(sub.totals.closing)}</td>
                        </tr>
                      ))}
                      {node.direct.length > 0 && (
                        <tr className="hover:bg-[#141920]">
                          <td className="py-1.5 px-3 pl-7 text-[10.5px] italic text-[#5a6878]">Direct ledgers</td>
                          <td className="py-1.5 px-3 font-mono text-[#5a6878]">{node.direct.length}</td>
                          <td className="py-1.5 px-3 text-right font-mono text-[#5a6878]">{inr(directTotals.opening)}</td>
                          <td className="py-1.5 px-3 text-right font-mono text-[#00e676]">{inr(directTotals.debit)}</td>
                          <td className="py-1.5 px-3 text-right font-mono text-[#ff3d3d]">{inr(directTotals.credit)}</td>
                          <td className="py-1.5 px-3 text-right font-mono text-[#e2e8f0]">{inr(directTotals.closing)}</td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="bg-[#0a0d12] border-t border-[#252e3a]">
                  <td className="py-2 px-3 text-[10px] uppercase tracking-wider text-[#5a6878] font-semibold" colSpan={2}>Summary</td>
                  <td className="py-2 px-3" />
                  <td className="py-2 px-3 text-right font-mono text-[#00e676] font-bold">{inr(s?.totalDebit ?? 0)}</td>
                  <td className="py-2 px-3 text-right font-mono text-[#ff3d3d] font-bold">{inr(s?.totalCredit ?? 0)}</td>
                  <td className="py-2 px-3 text-right font-mono font-bold" style={{ color: netProfit >= 0 ? 'var(--chart-3)' : 'var(--chart-5)' }}>{inr(netProfit)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
          <div className="grid grid-cols-2 gap-2 text-[11px]">
            <div className="rounded-lg bg-[#0a0d12] border border-[#252e3a] p-2 flex justify-between"><span className="text-[#5a6878]">Assets</span><span className="font-mono text-[#00d4ff]">{inr(s?.assets ?? 0)}</span></div>
            <div className="rounded-lg bg-[#0a0d12] border border-[#252e3a] p-2 flex justify-between"><span className="text-[#5a6878]">Liabilities</span><span className="font-mono text-[#ff3d3d]">{inr(s?.liabilities ?? 0)}</span></div>
            <div className="rounded-lg bg-[#0a0d12] border border-[#252e3a] p-2 flex justify-between"><span className="text-[#5a6878]">Income</span><span className="font-mono text-[#00e676]">{inr(s?.income ?? 0)}</span></div>
            <div className="rounded-lg bg-[#0a0d12] border border-[#252e3a] p-2 flex justify-between"><span className="text-[#5a6878]">Expenses</span><span className="font-mono text-[#f5a623]">{inr(s?.expenses ?? 0)}</span></div>
          </div>
          <DialogFooter>
            <button onClick={() => setSummaryOpen(false)} className="vc-btn-ghost">Close</button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ═══ Voucher entry dialog ═══ */}
      <VoucherDialog open={voucherOpen} onOpenChange={setVoucherOpen} accounts={accounts} onSaved={fetchView} />

      {/* ═══ Account form dialog ═══ */}
      <Dialog open={formOpen} onOpenChange={setFormOpen}>
        <DialogContent aria-describedby={undefined} className="bg-[#161c24] border-[#252e3a] text-[#e2e8f0] sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-[#f5a623]">{editTarget ? 'Edit Ledger' : 'New Ledger Account'}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <label className="text-[9px] uppercase tracking-[1.5px] text-[#5a6878] font-bold mb-1 block">Account Name *</label>
              <input value={form.name} onChange={e => setForm(p => ({ ...p, name: e.target.value }))} className="vc-input" placeholder="e.g. Cash" />
            </div>
            <div>
              <label className="text-[9px] uppercase tracking-[1.5px] text-[#5a6878] font-bold mb-1 block">Group (Tally head)</label>
              <div className="rounded-lg border border-[#252e3a] bg-[var(--vc-bg2)] max-h-[190px] overflow-y-auto py-1">
                {PRIMARY_GROUPS.map(p => (
                  <div key={p}>
                    <div className="px-2.5 py-1 text-[9px] uppercase tracking-wider font-bold" style={{ color: GROUP_META[p].color }}>{p}</div>
                    <button type="button"
                      onClick={() => setForm(prev => ({ ...prev, group: p, type: TYPE_BY_PRIMARY[p] }))}
                      className={`w-full flex items-center justify-between px-3 py-1 text-[11px] text-left ${form.group === p ? 'bg-[#f5a623]/15 text-[#f5a623]' : 'text-[#8899aa] hover:bg-[#141920]'}`}>
                      <span>{p} <span className="text-[9px] opacity-70">(primary)</span></span>
                      {form.group === p && <Check size={11} />}
                    </button>
                    {TALLY_SUBGROUPS[p].map(s => (
                      <button type="button" key={s}
                        onClick={() => setForm(prev => ({ ...prev, group: s, type: TYPE_BY_PRIMARY[primaryOf(s)] }))}
                        className={`w-full flex items-center justify-between pl-6 pr-3 py-1 text-[11px] text-left ${form.group === s ? 'bg-[#f5a623]/15 text-[#f5a623]' : 'text-[#8899aa] hover:bg-[#141920]'}`}>
                        <span>{s}</span>
                        {form.group === s && <Check size={11} />}
                      </button>
                    ))}
                  </div>
                ))}
              </div>
            </div>
            <div>
              <label className="text-[9px] uppercase tracking-[1.5px] text-[#5a6878] font-bold mb-1 block">Type (nature)</label>
              <select value={form.type} onChange={e => setForm(p => ({ ...p, type: e.target.value }))} className="vc-input appearance-none">
                {TYPES.map(t => <option key={t} value={t}>{t}</option>)}
              </select>
            </div>
            {!editTarget && (
              <div>
                <label className="text-[9px] uppercase tracking-[1.5px] text-[#5a6878] font-bold mb-1 block">Parent Account</label>
                <select value={form.parentId} onChange={e => setForm(p => ({ ...p, parentId: e.target.value }))} className="vc-input appearance-none">
                  <option value="">— None (top-level) —</option>
                  {parentOptions.map(o => <option key={o.id} value={o.id}>{o.code} — {o.name}</option>)}
                </select>
              </div>
            )}
            {editTarget && (
              <div>
                <label className="text-[9px] uppercase tracking-[1.5px] text-[#5a6878] font-bold mb-1 block">Status</label>
                <select value={form.isActive ? 'Active' : 'Inactive'} onChange={e => setForm(p => ({ ...p, isActive: e.target.value === 'Active' }))} className="vc-input appearance-none">
                  <option value="Active">Active</option>
                  <option value="Inactive">Inactive</option>
                </select>
              </div>
            )}
          </div>
          <DialogFooter>
            <button onClick={() => setFormOpen(false)} className="vc-btn-ghost">Cancel</button>
            <button onClick={saveAccount} disabled={submitting} className="vc-btn-primary flex items-center gap-1.5 disabled:opacity-50">
              {submitting ? <Loader2 size={13} className="animate-spin" /> : <Plus size={13} />}
              {editTarget ? 'Update' : 'Create'}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ═══ Delete dialog ═══ */}
      <Dialog open={bulkOpen} onOpenChange={setBulkOpen}>
        <DialogContent aria-describedby={undefined} className="bg-[#161c24] border-[#252e3a] text-[#e2e8f0] sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-[#f5a623] flex items-center gap-2"><Layers size={15} /> Bulk Update — {selected.size} ledger(s)</DialogTitle>
          </DialogHeader>
          <p className="text-[11px] text-[#5a6878]">Only the fields you set are changed; leave a field on "No change" to keep each ledger's current value.</p>
          <div className="space-y-3">
            {([
              ['Group', 'group', allGroups()],
              ['Type', 'type', TYPES],
              ['Status', 'status', ['Active', 'Inactive']],
            ] as const).map(([label, key, opts]) => (
              <div key={key}>
                <label className="text-[9px] uppercase tracking-[1.5px] text-[#5a6878] font-bold mb-1 block">{label}</label>
                <select value={bulk[key]} onChange={e => setBulk(b => ({ ...b, [key]: e.target.value }))}
                  className="w-full bg-[#0a0d12] border border-[#252e3a] rounded-lg px-3 py-2 text-[12px] text-[#e2e8f0] focus:border-[#f5a623] focus:outline-none">
                  <option value="">No change</option>
                  {opts.map(o => <option key={o} value={o}>{o}</option>)}
                </select>
              </div>
            ))}
          </div>
          <DialogFooter>
            <button onClick={() => setBulkOpen(false)} className="vc-btn-ghost">Cancel</button>
            <button onClick={saveBulk} disabled={bulkSaving} className="vc-btn-primary disabled:opacity-50">{bulkSaving ? 'Updating…' : `Update ${selected.size} ledger(s)`}</button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <AlertDialogContent className="bg-[#161c24] border-[#252e3a] text-[#e2e8f0]">
          <AlertDialogHeader>
            <AlertDialogTitle className="text-[#ff3d3d]">Delete Ledger</AlertDialogTitle>
            <AlertDialogDescription className="text-[#8899aa]">
              Delete <strong className="text-[#f5a623]">{deleteTarget?.accountCode} — {deleteTarget?.name}</strong>? This cannot be undone and fails if the ledger has sub-ledgers or postings.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="vc-btn-ghost">Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={confirmDelete} className="bg-[#ff3d3d] hover:bg-[#cc2020] text-white rounded-lg">Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}