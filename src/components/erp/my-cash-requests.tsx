'use client';
import { useState, useEffect, useMemo } from 'react';
import { HandCoins, Plus, RefreshCw, AlertTriangle, Trash2, Pencil, Eye, Check, Loader2, Search } from 'lucide-react';
import { toast } from 'sonner';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';

const STATUSES = ['Pending', 'Approved', 'Disbursed', 'Rejected'] as const;

const statusBadge = (s: string) =>
  s === 'Pending' ? 'bg-[#ffab40]/15 text-[#ffab40]'
  : s === 'Approved' ? 'bg-[#00d4ff]/15 text-[#00d4ff]'
  : s === 'Disbursed' ? 'bg-[#00e676]/15 text-[#00e676]'
  : s === 'Rejected' ? 'bg-[#ff3d3d]/15 text-[#ff3d3d]'
  : 'bg-[#5a6878]/15 text-[#5a6878]';

const fmtINR = (n: number) => `₹${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const ymd = (d?: string | null) => (d ? String(d).split('T')[0] : '');

const EMPTY_FORM = { amount: '', purpose: '', siteId: '', neededBy: '', expenseType: '', jobCode: '', poId: '' };
type Form = typeof EMPTY_FORM;

interface JobOpt { id: number; jobCode: string; description: string | null; siteId: number; poId: number | null }
interface PoOpt { id: number; poNo: string; siteId: number; jobCode: string | null; vendorName: string }
interface CashRequest {
  id: number; requestNo: string; createdAt: string; amount: number; purpose: string; status: string;
  expenseType: string | null; jobCode: string | null; poId: number | null; siteId: number | null;
  neededBy: string | null; approvedAt: string | null; approvedBy: string | null; rejectedReason: string | null;
  site: { id: number; name: string; siteCode: string } | null; po: { id: number; poNo: string } | null;
}

const Label = ({ children }: { children: React.ReactNode }) => (
  <label className="text-[9px] uppercase tracking-[1.5px] text-[#5a6878] font-bold mb-1 block">{children}</label>
);

export default function MyCashRequests() {
  const [requests, setRequests] = useState<CashRequest[]>([]);
  const [sites, setSites] = useState<{ id: number; name: string; siteCode: string }[]>([]);
  const [jobs, setJobs] = useState<JobOpt[]>([]);
  const [pos, setPos] = useState<PoOpt[]>([]);
  const [expenseHeads, setExpenseHeads] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [hasEmployee, setHasEmployee] = useState(true);
  const [formOpen, setFormOpen] = useState(false);
  const [editId, setEditId] = useState<number | null>(null);
  const [viewing, setViewing] = useState<CashRequest | null>(null);
  const [deleting, setDeleting] = useState<CashRequest | null>(null);
  const [form, setForm] = useState<Form>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');

  const fetchData = async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/employee-self/cash-requests').then(r => r.json());
      if (res.success) {
        setRequests(res.data.requests);
        setSites(res.data.sites);
        setJobs(res.data.jobs || []);
        setPos(res.data.pos || []);
        setExpenseHeads(res.data.expenseHeads || []);
      } else if (res.error?.includes('Not linked')) setHasEmployee(false);
      else toast.error(res.error);
    } catch { toast.error('Failed to load cash requests'); }
    finally { setLoading(false); }
  };

  useEffect(() => { fetchData(); }, []);

  const kpis = useMemo(() => {
    const sum = (s: string) => requests.filter(r => r.status === s).reduce((t, r) => t + Number(r.amount || 0), 0);
    return {
      pending: requests.filter(r => r.status === 'Pending').length,
      pendingAmount: sum('Pending'),
      approved: requests.filter(r => r.status === 'Approved').length,
      approvedAmount: sum('Approved'),
      disbursed: requests.filter(r => r.status === 'Disbursed').length,
      disbursedAmount: sum('Disbursed'),
      rejected: requests.filter(r => r.status === 'Rejected').length,
    };
  }, [requests]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return requests.filter(r =>
      (!statusFilter || r.status === statusFilter) &&
      (!q || [r.requestNo, r.purpose, r.expenseType, r.jobCode, r.po?.poNo, r.site?.name]
        .some(v => v && String(v).toLowerCase().includes(q))));
  }, [requests, search, statusFilter]);

  const openNew = () => { setEditId(null); setForm(EMPTY_FORM); setFormOpen(true); };
  const openEdit = (r: CashRequest) => {
    setEditId(r.id);
    setForm({
      amount: String(r.amount ?? ''),
      purpose: r.purpose || '',
      siteId: r.siteId ? String(r.siteId) : '',
      neededBy: ymd(r.neededBy),
      expenseType: r.expenseType || '',
      jobCode: r.jobCode || '',
      poId: r.poId ? String(r.poId) : '',
    });
    setFormOpen(true);
  };

  const save = async () => {
    if (!form.expenseType) return toast.error('Select the type of expense');
    if (!form.amount || Number(form.amount) <= 0) return toast.error('Enter an amount greater than zero');
    if (!form.purpose.trim()) return toast.error('Purpose is required');
    setSaving(true);
    try {
      const res = await fetch('/api/employee-self/cash-requests', {
        method: editId ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(editId ? { id: editId } : {}),
          amount: Number(form.amount),
          purpose: form.purpose,
          siteId: form.siteId || null,
          jobCode: form.jobCode || null,
          poId: form.poId || null,
          expenseType: form.expenseType,
          neededBy: form.neededBy || null,
        }),
      }).then(r => r.json());
      if (!res.success) return toast.error(res.error || 'Failed to save request');
      toast.success(editId ? `Request ${res.data.requestNo} updated` : `Request ${res.data.requestNo} submitted for approval`);
      setFormOpen(false);
      setEditId(null);
      setForm(EMPTY_FORM);
      fetchData();
    } catch { toast.error('Failed to save request'); }
    finally { setSaving(false); }
  };

  const withdraw = async () => {
    if (!deleting) return;
    try {
      const res = await fetch(`/api/employee-self/cash-requests?id=${deleting.id}`, { method: 'DELETE' }).then(x => x.json());
      if (!res.success) return toast.error(res.error || 'Failed to withdraw');
      toast.success(`Request ${deleting.requestNo} withdrawn`);
      setDeleting(null);
      fetchData();
    } catch { toast.error('Failed to withdraw'); }
  };

  if (!hasEmployee) return (
    <div className="p-6 text-center">
      <AlertTriangle size={32} className="mx-auto text-[#f5a623] mb-3" />
      <p className="text-[13px] font-semibold text-[#e2e8f0] mb-1">Employee profile not linked</p>
      <p className="text-[11px] text-[#5a6878]">Contact your administrator to link your account.</p>
    </div>
  );

  if (loading) return <div className="flex items-center justify-center h-64"><Loader2 className="animate-spin text-[#f5a623]" size={24} /></div>;

  // Cascade: site → jobs on that site → POs on that site (narrowed to the job when one is picked).
  const siteJobs = form.siteId ? jobs.filter(j => j.siteId === Number(form.siteId)) : [];
  const pickedJob = siteJobs.find(j => j.jobCode === form.jobCode);
  const sitePos = form.siteId
    ? pos.filter(p => p.siteId === Number(form.siteId)
        && (!form.jobCode || p.jobCode === form.jobCode || pickedJob?.poId === p.id))
    : [];
  const onSite = (siteId: string) => setForm(f => ({ ...f, siteId, jobCode: '', poId: '' }));
  const onJob = (jobCode: string) => {
    const job = siteJobs.find(j => j.jobCode === jobCode);
    // A job with a PO pre-selects it; the employee can still change it.
    setForm(f => ({ ...f, jobCode, poId: job?.poId ? String(job.poId) : '' }));
  };

  const iconBtn = 'p-1 rounded text-[#5a6878] disabled:opacity-50';

  return (
    <div className="space-y-4 p-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 bg-[#2dd4bf]/10 rounded-xl flex items-center justify-center"><HandCoins size={18} className="text-[#2dd4bf]" /></div>
          <div>
            <h2 className="text-[16px] font-bold text-[#e2e8f0]">My Cash Requests</h2>
            <p className="text-[11px] text-[#5a6878]">Raise petty cash requests — edit or withdraw them until finance acts on them</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={fetchData} className="vc-btn-ghost p-2" title="Refresh"><RefreshCw size={13} /></button>
          <button onClick={openNew} className="flex items-center gap-1.5 px-3 py-2 bg-[#f5a623] text-black text-[12px] font-bold rounded-lg hover:bg-[#e8991a]"><Plus size={13} /> New Request</button>
        </div>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="vc-stat-card"><div className="text-[10px] uppercase tracking-[1.5px] text-[#5a6878] font-semibold mb-1">Pending</div><div className="text-[20px] font-bold text-[#ffab40]">{kpis.pending}</div><div className="text-[10px] text-[#5a6878] font-mono">{fmtINR(kpis.pendingAmount)}</div></div>
        <div className="vc-stat-card"><div className="text-[10px] uppercase tracking-[1.5px] text-[#5a6878] font-semibold mb-1">Approved</div><div className="text-[20px] font-bold text-[#00d4ff]">{kpis.approved}</div><div className="text-[10px] text-[#5a6878] font-mono">{fmtINR(kpis.approvedAmount)} to collect</div></div>
        <div className="vc-stat-card"><div className="text-[10px] uppercase tracking-[1.5px] text-[#5a6878] font-semibold mb-1">Disbursed</div><div className="text-[20px] font-bold text-[#00e676]">{kpis.disbursed}</div><div className="text-[10px] text-[#5a6878] font-mono">{fmtINR(kpis.disbursedAmount)}</div></div>
        <div className="vc-stat-card"><div className="text-[10px] uppercase tracking-[1.5px] text-[#5a6878] font-semibold mb-1">Rejected</div><div className="text-[20px] font-bold text-[#ff3d3d]">{kpis.rejected}</div><div className="text-[10px] text-[#5a6878]">of {requests.length} total</div></div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[200px] max-w-sm">
          <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[#5a6878]" />
          <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search request, purpose, job, PO…" className="vc-input pl-8" />
        </div>
        <select value={statusFilter} onChange={e => setStatusFilter(e.target.value)} className="vc-input appearance-none w-auto">
          <option value="">All statuses</option>
          {STATUSES.map(s => <option key={s} value={s}>{s}</option>)}
        </select>
      </div>

      <div className="vc-panel overflow-x-auto">
        <table className="w-full text-[11px]">
          <thead><tr className="bg-[#0f1318]">
            {['Request', 'Date', 'Site', 'Job / PO', 'Expense Type', 'Amount', 'Purpose', 'Needed By', 'Status', 'Actions'].map(h => (
              <th key={h} className={`py-2.5 px-3 text-[#5a6878] font-semibold uppercase tracking-wider text-[9px] ${h === 'Amount' ? 'text-right' : 'text-left'}`}>{h}</th>
            ))}
          </tr></thead>
          <tbody className="divide-y divide-[#1a2028]">
            {filtered.map(r => (
              <tr key={r.id} className="hover:bg-[#141920]">
                <td className="py-2.5 px-3 text-[#f5a623] font-mono">{r.requestNo}</td>
                <td className="py-2.5 px-3 text-[#8899aa] font-mono">{ymd(r.createdAt)}</td>
                <td className="py-2.5 px-3 text-[#8899aa]">{r.site?.name || '—'}</td>
                <td className="py-2.5 px-3 font-mono text-[10px] leading-tight">
                  <div className="text-[#e2e8f0]">{r.jobCode || '—'}</div>
                  {r.po && <div className="text-[#5a6878]">{r.po.poNo}</div>}
                </td>
                <td className="py-2.5 px-3 text-[#8899aa] text-[10px]">{r.expenseType || '—'}</td>
                <td className="py-2.5 px-3 text-right font-mono text-[#e2e8f0]">{fmtINR(r.amount)}</td>
                <td className="py-2.5 px-3 text-[#8899aa] max-w-[220px] truncate" title={r.purpose}>{r.purpose}</td>
                <td className="py-2.5 px-3 text-[#8899aa] font-mono">{ymd(r.neededBy) || '—'}</td>
                <td className="py-2.5 px-3">
                  <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold ${statusBadge(r.status)}`}>{r.status}</span>
                  {r.status === 'Rejected' && r.rejectedReason && <span className="block text-[8.5px] text-[#ff3d3d] mt-0.5 max-w-[200px] truncate" title={r.rejectedReason}>{r.rejectedReason}</span>}
                </td>
                <td className="py-2.5 px-3">
                  <div className="flex gap-1">
                    <button onClick={() => setViewing(r)} className={`${iconBtn} hover:text-[#e2e8f0] hover:bg-[#252e3a]`} title="View"><Eye size={13} /></button>
                    {r.status === 'Pending' && (<>
                      <button onClick={() => openEdit(r)} className={`${iconBtn} hover:text-[#f5a623] hover:bg-[#f5a623]/10`} title="Edit"><Pencil size={13} /></button>
                      <button onClick={() => setDeleting(r)} className={`${iconBtn} hover:text-[#ff3d3d] hover:bg-[#ff3d3d]/10`} title="Withdraw"><Trash2 size={13} /></button>
                    </>)}
                  </div>
                </td>
              </tr>
            ))}
            {filtered.length === 0 && (
              <tr><td colSpan={10} className="py-10 text-center text-[#5a6878]">
                {requests.length === 0 ? 'No cash requests yet. Use “New Request” to raise one.' : 'No requests match the filters.'}
              </td></tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="flex items-center gap-1.5 text-[10px] text-[#5a6878]"><AlertTriangle size={11} /> Only Pending requests can be edited or withdrawn. Once finance approves, the cash is disbursed from the site petty cash fund.</div>

      {/* Create / edit */}
      <Dialog open={formOpen} onOpenChange={o => { setFormOpen(o); if (!o) setEditId(null); }}>
        <DialogContent aria-describedby={undefined} className="bg-[#161c24] border-[#252e3a] text-[#e2e8f0] sm:max-w-lg">
          <DialogHeader><DialogTitle className="text-[#f5a623]">{editId ? 'Edit Cash Request' : 'New Cash Request'}</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div><Label>Type of Expense *</Label>
              <select value={form.expenseType} onChange={e => setForm(f => ({ ...f, expenseType: e.target.value }))} className="vc-input appearance-none">
                <option value="">— Select expense type —</option>
                {expenseHeads.map(h => <option key={h} value={h}>{h}</option>)}
              </select></div>
            <div className="grid grid-cols-2 gap-3">
              <div><Label>Amount (₹) *</Label><input type="number" min="1" step="0.01" value={form.amount} onChange={e => setForm(f => ({ ...f, amount: e.target.value }))} className="vc-input" /></div>
              <div><Label>Needed By</Label><input type="date" value={form.neededBy} onChange={e => setForm(f => ({ ...f, neededBy: e.target.value }))} className="vc-input" /></div>
            </div>
            <div><Label>Site</Label>
              <select value={form.siteId} onChange={e => onSite(e.target.value)} className="vc-input appearance-none">
                <option value="">— Not site-specific —</option>
                {sites.map(s => <option key={s.id} value={s.id}>{s.name} ({s.siteCode})</option>)}
              </select></div>
            <div className="grid grid-cols-2 gap-3">
              <div><Label>Job Code</Label>
                <select value={form.jobCode} onChange={e => onJob(e.target.value)} disabled={!form.siteId} className="vc-input appearance-none disabled:opacity-50">
                  <option value="">{!form.siteId ? 'Select a site first' : siteJobs.length ? '— No job —' : 'No active jobs'}</option>
                  {siteJobs.map(j => <option key={j.id} value={j.jobCode}>{j.jobCode}{j.description ? ` — ${j.description}` : ''}</option>)}
                </select></div>
              <div><Label>PO</Label>
                <select value={form.poId} onChange={e => setForm(f => ({ ...f, poId: e.target.value }))} disabled={!form.siteId} className="vc-input appearance-none disabled:opacity-50">
                  <option value="">{!form.siteId ? 'Select a site first' : sitePos.length ? '— No PO —' : 'No open POs'}</option>
                  {sitePos.map(p => <option key={p.id} value={p.id}>{p.poNo} — {p.vendorName}</option>)}
                </select></div>
            </div>
            <div><Label>Purpose *</Label><textarea value={form.purpose} onChange={e => setForm(f => ({ ...f, purpose: e.target.value }))} className="vc-input min-h-[70px]" placeholder="What is the cash needed for?" /></div>
          </div>
          <DialogFooter>
            <button onClick={() => setFormOpen(false)} className="vc-btn-ghost text-[11px]">Cancel</button>
            <button onClick={save} disabled={saving} className="vc-btn-primary flex items-center gap-1.5 disabled:opacity-50">
              {saving ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />} {editId ? 'Save Changes' : 'Submit for Approval'}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* View */}
      <Dialog open={!!viewing} onOpenChange={o => { if (!o) setViewing(null); }}>
        <DialogContent aria-describedby={undefined} className="bg-[#161c24] border-[#252e3a] text-[#e2e8f0] sm:max-w-md">
          <DialogHeader><DialogTitle className="text-[#f5a623] font-mono">{viewing?.requestNo}</DialogTitle></DialogHeader>
          {viewing && (
            <div className="grid grid-cols-2 gap-x-4 gap-y-2.5 text-[11px]">
              {([
                ['Status', <span key="s" className={`px-1.5 py-0.5 rounded text-[9px] font-bold ${statusBadge(viewing.status)}`}>{viewing.status}</span>],
                ['Amount', <span key="a" className="font-mono">{fmtINR(viewing.amount)}</span>],
                ['Type of Expense', viewing.expenseType || '—'],
                ['Raised On', ymd(viewing.createdAt)],
                ['Site', viewing.site ? `${viewing.site.name} (${viewing.site.siteCode})` : '—'],
                ['Needed By', ymd(viewing.neededBy) || '—'],
                ['Job Code', viewing.jobCode || '—'],
                ['PO', viewing.po?.poNo || '—'],
                ...(viewing.approvedAt && viewing.status !== 'Pending'
                  ? [[viewing.status === 'Rejected' ? 'Rejected On' : 'Approved On', ymd(viewing.approvedAt)] as [string, React.ReactNode]]
                  : []),
              ] as [string, React.ReactNode][]).map(([k, v]) => (
                <div key={k}><Label>{k}</Label><div className="text-[#e2e8f0]">{v}</div></div>
              ))}
              <div className="col-span-2"><Label>Purpose</Label><div className="text-[#e2e8f0] whitespace-pre-wrap">{viewing.purpose}</div></div>
              {viewing.status === 'Rejected' && viewing.rejectedReason && (
                <div className="col-span-2"><Label>Rejection Reason</Label><div className="text-[#ff3d3d]">{viewing.rejectedReason}</div></div>
              )}
            </div>
          )}
          <DialogFooter>
            {viewing?.status === 'Pending' && (
              <button onClick={() => { const r = viewing; setViewing(null); openEdit(r); }} className="vc-btn-ghost text-[11px] flex items-center gap-1.5"><Pencil size={12} /> Edit</button>
            )}
            <button onClick={() => setViewing(null)} className="vc-btn-primary">Close</button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Withdraw confirm */}
      <Dialog open={!!deleting} onOpenChange={o => { if (!o) setDeleting(null); }}>
        <DialogContent aria-describedby={undefined} className="bg-[#161c24] border-[#252e3a] text-[#e2e8f0] sm:max-w-sm">
          <DialogHeader><DialogTitle className="text-[#ff3d3d] flex items-center gap-2"><Trash2 size={15} /> Withdraw {deleting?.requestNo}?</DialogTitle></DialogHeader>
          <p className="text-[12px] text-[#8899aa]">The {fmtINR(deleting?.amount || 0)} request for “{deleting?.purpose}” will be removed. This can’t be undone.</p>
          <DialogFooter>
            <button onClick={() => setDeleting(null)} className="vc-btn-ghost text-[11px]">Cancel</button>
            <button onClick={withdraw} className="px-3 py-2 bg-[#ff3d3d] text-white text-[12px] font-bold rounded-lg hover:bg-[#e63535]">Withdraw</button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
