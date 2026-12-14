'use client';
import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  FileText, Plus, Pencil, Trash2, Search, Link, Loader2, CheckCircle, Calendar, X as XIcon,
  TrendingUp, TrendingDown, Clock, Users, Award, BarChart3, ChevronDown, ChevronRight, Upload, RefreshCw,
} from 'lucide-react';
import { toast } from 'sonner';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import {
  AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle,
  AlertDialogDescription, AlertDialogFooter, AlertDialogAction, AlertDialogCancel,
} from '@/components/ui/alert-dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { useTableControls, SearchInput, PaginationBar, SortableTh } from './_table-controls';
import { ExportButton, type ExportColumn } from './_import-export';
import { useContractors } from './_contractor-master';
import { useIsAdmin, useApprovedTaxCodes, ADMIN_ONLY } from './_po-admin';
import ImportWizard, { type ImportField } from './_import-wizard';
import { readJsonSafe } from '@/lib/safe-json';
import { evaluateVendors, recommendVendor as pickRecommended, lowestCompliantPrice, allocateAllToVendor, summariseAllocation, OPEN_FOR_BIDS, canAwardRfq, livePos, MANUAL_TRANSITIONS, type Allocation } from '@/lib/rfq-evaluation';

interface Vendor { id: number; name: string; }
interface ItemCategory { id: number; code: string; name: string; }
interface MasterItem {
  id: number; itemCode: string; name: string; specification: string | null;
  uom: string; rate: number; categoryId: number | null;
  category?: { id: number; code: string; name: string } | null;
}
interface RFQLineItem { id: number; description: string; qty: number; unit: string; categoryId?: number | ''; itemId?: number; awardedVendorId?: number | null; awardedPoId?: number | null; }
const descOf = (m: MasterItem) => `${m.name}${m.specification ? ' — ' + m.specification : ''}`;
interface VendorBid { vendorId: number; lineItemId: number; unitPrice: number; leadTime: number; notes: string; compliant: boolean; }
interface RFQ { id: number; rfqNo: string; description: string; issueDate: string; responseDeadline: string; project: string; notes: string; status: string; vendorIds?: number[]; lineItems: RFQLineItem[]; bids: VendorBid[]; purchaseOrders?: { id: number; poNo: string; status: string; vendorName?: string; totalAmount?: number }[]; awardNote?: string | null; }

const RFQ_COLUMNS: ExportColumn<RFQ>[] = [
  { header: 'RFQ No', accessor: 'rfqNo' },
  { header: 'Description', accessor: 'description' },
  { header: 'Issue Date', accessor: (r) => r.issueDate?.split('T')[0] ?? '' },
  { header: 'Project', accessor: 'project' },
  { header: 'Vendors Invited', accessor: (r) => vendorIdsOf(r).length },
  { header: 'Responses', accessor: (r) => new Set((r.bids ?? []).map(b => b.vendorId)).size },
  { header: 'Response Deadline', accessor: (r) => r.responseDeadline?.split('T')[0] ?? '' },
  { header: 'Status', accessor: 'status' },
];

const RFQ_IMPORT_FIELDS: ImportField[] = [
  { key: 'rfqNo', label: 'RFQ No', required: true },
  { key: 'description', label: 'Description' },
  { key: 'issueDate', label: 'Issue Date', type: 'date' },
  { key: 'responseDeadline', label: 'Response Deadline', type: 'date' },
  { key: 'project', label: 'Project' },
  { key: 'status', label: 'Status' },
];
const RFQ_SAMPLE_ROW = { rfqNo: 'RFQ-2026-001', description: 'Safety equipment procurement', issueDate: '2026-01-10', responseDeadline: '2026-01-25', project: 'Godda Unit 5', status: 'Draft' };

const UNITS = ['Nos', 'Mtr', 'Kg', 'Set', 'Lot'];
const STATUSES = ['All', 'Draft', 'Sent', 'Responses Received', 'Awarded', 'Cancelled'];
const STATUS_STYLES: Record<string, string> = {
  Draft: 'bg-[#5a6878]/15 text-[#5a6878]',
  Sent: 'bg-[#00d4ff]/15 text-[#00d4ff]',
  'Responses Received': 'bg-[#f5a623]/15 text-[#f5a623]',
  Awarded: 'bg-[#00e676]/15 text-[#00e676]',
  Cancelled: 'bg-[#ff3d3d]/15 text-[#ff3d3d]',
};

function daysUntil(dateStr: string): number {
  const d = new Date(dateStr); const now = new Date();
  return Math.ceil((d.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
}

function deadlineColor(days: number): string {
  if (days > 14) return 'text-[#00e676]'; if (days >= 7) return 'text-[#f5a623]'; return 'text-[#ff3d3d]';
}

function totalBid(vendorId: number, items: RFQLineItem[], bids: VendorBid[]): number {
  return (bids ?? []).filter(b => b.vendorId === vendorId).reduce((s, b) => s + b.unitPrice * ((items ?? []).find(i => i.id === b.lineItemId)?.qty ?? 1), 0);
}

function vendorIdsOf(r: any): number[] {
  if (Array.isArray(r.vendorIds)) return r.vendorIds;
  const fromBids = new Set((r.bids ?? []).map((b: any) => b.vendorId));
  return [...fromBids].filter((v): v is number => typeof v === 'number');
}

function mergeRfq(prev: RFQ, next: any): RFQ {
  return {
    ...prev,
    ...next,
    lineItems: Array.isArray(next?.lineItems) ? next.lineItems : prev.lineItems,
    bids: Array.isArray(next?.bids) ? next.bids : prev.bids,
  };
}

/** PUT/POST JSON and return the parsed body alongside the response. */
async function sendJson(url: string, method: string, body: unknown): Promise<{ res: Response; json: any }> {
  const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { res, json: await readJsonSafe(res) };
}

function EMPTY_LINE(): RFQLineItem { return { id: Date.now(), description: '', qty: 1, unit: 'Nos' }; }

function formatINR(n: number): string {
  return '\u20B9' + n.toLocaleString('en-IN', { maximumFractionDigits: 0 });
}

export default function ProcurementRFQ() {
  const [rfqs, setRfqs] = useState<RFQ[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState('All');
  const [formOpen, setFormOpen] = useState(false);
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailRfq, setDetailRfq] = useState<RFQ | null>(null);
  const [editTarget, setEditTarget] = useState<RFQ | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<RFQ | null>(null);
  const [poConfirmOpen, setPoConfirmOpen] = useState(false);
  const [poVendorId, setPoVendorId] = useState<number | null>(null);
  const [poJobCode, setPoJobCode] = useState('');
  const [poTaxCodeId, setPoTaxCodeId] = useState('');
  const isAdmin = useIsAdmin();
  const taxCodes = useApprovedTaxCodes();
  const poTaxPercent = taxCodes.find(c => String(c.id) === poTaxCodeId)?.rate ?? 0;
  // Award decision belongs to management: best fit (one vendor) or line-wise
  // (a vendor per line → one PO per vendor). Nothing is pre-selected.
  const [poMode, setPoMode] = useState<'single' | 'line'>('single');
  const [poLineChoice, setPoLineChoice] = useState<Record<number, number>>({});
  const [poFreight, setPoFreight] = useState<Record<number, number>>({});
  const [poAwardNote, setPoAwardNote] = useState('');
  const [poCreating, setPoCreating] = useState(false);
  const [activeVendorTab, setActiveVendorTab] = useState<number | null>(null);
  const [vendorBidsEdit, setVendorBidsEdit] = useState<VendorBid[]>([]);
  const [savingVendorBids, setSavingVendorBids] = useState(false);
  const [detailTab, setDetailTab] = useState<'bids' | 'compare'>('bids');
  const [importOpen, setImportOpen] = useState(false);

  // Contractors come from the Contractors Management master — this module
  // only invites them, it never creates one.
  const { contractors } = useContractors();
  const vendorList: Vendor[] = useMemo(() => contractors.map(c => ({ id: c.id, name: c.name })), [contractors]);
  const vendorName = useCallback(
    (id: number) => vendorList.find(v => v.id === id)?.name ?? `Vendor #${id}`,
    [vendorList],
  );

  const fetchRfqs = useCallback(async () => {
    try {
      setLoading(true); setError(null);
      const res = await fetch('/api/procurement/rfqs');
      const json = await readJsonSafe(res);
      if (res.ok && json.success) setRfqs(json.data ?? []);
      else setError(json.error || 'Failed to load RFQs');
    } catch { setError('Failed to load RFQs'); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { fetchRfqs(); }, [fetchRfqs]);

  // Item Setup (Item Code Generator) — categories and items drive the Description pickers.
  const [itemCategories, setItemCategories] = useState<ItemCategory[]>([]);
  const [masterItems, setMasterItems] = useState<MasterItem[]>([]);
  // Projects / Jobs (WBS) from setup for the Project picker.
  const [projects, setProjects] = useState<Array<{ id: string | number; code: string; name: string }>>([]);
  const [jobs, setJobs] = useState<Array<{ id: number; jobCode: string; description: string | null; siteId: number }>>([]);
  useEffect(() => {
    fetch('/api/fin/item-categories').then(r => readJsonSafe(r)).then(j => { if (j.success) setItemCategories(j.data ?? []); });
    fetch('/api/fin/items').then(r => readJsonSafe(r)).then(j => { if (j.success) setMasterItems(j.data ?? []); });
    fetch('/api/projects').then(r => readJsonSafe(r)).then(j => { if (j.success) setProjects(j.data ?? []); });
    fetch('/api/fin/jobs').then(r => readJsonSafe(r)).then(j => { if (j.success) setJobs(j.data ?? []); });
  }, []);

  const filtered = rfqs.filter(r => statusFilter === 'All' || r.status === statusFilter);
  const tc = useTableControls(filtered, (r) => r.rfqNo + ' ' + r.description + ' ' + r.project + ' ' + r.status);

  const [form, setForm] = useState({ rfqNo: '', description: '', issueDate: new Date().toISOString().split('T')[0], responseDeadline: '', project: '', notes: '', descCategory: '' as number | '' });
  const [formVendors, setFormVendors] = useState<number[]>([]);
  const [formLines, setFormLines] = useState<RFQLineItem[]>([EMPTY_LINE()]);
  const [formSearch, setFormSearch] = useState('');

  const unitOptions = useMemo(
    () => [...new Set([...UNITS, ...masterItems.map(m => m.uom).filter(Boolean)])],
    [masterItems],
  );

  const descValueFor = (d: string) => {
    const matched = masterItems.find(m => descOf(m) === d);
    return matched ? String(matched.id) : d ? `custom:${d}` : '';
  };
  const lineValue = (it: RFQLineItem) => (it.itemId ? String(it.itemId) : descValueFor(it.description));
  const applyItemToLine = (idx: number, raw: string) => {
    const m = masterItems.find(x => String(x.id) === raw);
    if (!m) return; // "(existing)" option — keep the current text
    const n = [...formLines];
    n[idx] = { ...n[idx], itemId: m.id, categoryId: m.categoryId ?? '', description: descOf(m), unit: m.uom || n[idx].unit };
    setFormLines(n);
  };

  const summary = useMemo(() => ({
    total: rfqs.length, sent: rfqs.filter(r => r.status === 'Sent').length,
    responded: rfqs.filter(r => r.status === 'Responses Received').length,
    awarded: rfqs.filter(r => r.status === 'Awarded').length,
    draft: rfqs.filter(r => r.status === 'Draft').length,
  }), [rfqs]);

  const statusCounts = useMemo(() => {
    const counts: Record<string, number> = { All: rfqs.length };
    for (const s of STATUSES) if (s !== 'All') counts[s] = rfqs.filter(r => r.status === s).length;
    return counts;
  }, [rfqs]);

  // The RFQ No is assigned by the server on save (RFQ-<year>-NNN).
  const openCreate = () => {
    setEditTarget(null);
    setForm({ rfqNo: '', description: '', issueDate: new Date().toISOString().split('T')[0], responseDeadline: '', project: '', notes: '', descCategory: '' });
    setFormVendors([]); setFormLines([EMPTY_LINE()]); setFormSearch(''); setFormOpen(true);
  };

  const openEdit = (r: RFQ) => {
    setEditTarget(r);
    setForm({ rfqNo: r.rfqNo, description: r.description ?? '', issueDate: r.issueDate?.split('T')[0] ?? '', responseDeadline: r.responseDeadline?.split('T')[0] ?? '', project: r.project ?? '', notes: r.notes ?? '', descCategory: '' });
    setFormVendors([...vendorIdsOf(r)]); setFormLines((r.lineItems ?? []).map(li => ({ ...li }))); setFormSearch(''); setFormOpen(true);
  };

  const saveForm = async () => {
    if (!form.description || !form.issueDate || !form.responseDeadline || !form.project) { toast.error('Fill required fields'); return; }
    if (new Date(form.responseDeadline) < new Date(form.issueDate)) { toast.error('Response deadline cannot be before the issue date'); return; }
    if (formVendors.length === 0) { toast.error('Invite at least one vendor'); return; }
    if (!formLines.some(l => l.description.trim())) { toast.error('Add at least one line item'); return; }
    const badQty = formLines.find(l => l.description.trim() && !(Number(l.qty) > 0));
    if (badQty) { toast.error(`Quantity for "${badQty.description}" must be greater than zero`); return; }
    const { rfqNo: _rfqNo, descCategory: _descCategory, ...fields } = form;
    const body = { ...fields, vendorIds: formVendors, lineItems: formLines };
    try {
      if (editTarget) {
        let { json } = await sendJson('/api/procurement/rfqs/' + editTarget.id, 'PUT', body);
        // Removing a quoted line or un-inviting a vendor who responded deletes bids: confirm first.
        if (!json.success && json.code === 'BIDS_WOULD_BE_DROPPED') {
          if (!window.confirm(`${json.error}\n\nSave anyway and delete those bids?`)) return;
          ({ json } = await sendJson('/api/procurement/rfqs/' + editTarget.id, 'PUT', { ...body, confirmDropBids: true }));
        }
        if (json.success) { setRfqs(prev => prev.map(r => r.id === editTarget.id ? mergeRfq(r, json.data) : r)); toast.success('RFQ updated'); setFormOpen(false); }
        else toast.error(json.error || 'Failed to update RFQ');
      } else {
        const { json } = await sendJson('/api/procurement/rfqs', 'POST', body);
        if (json.success) { setRfqs(prev => [json.data, ...prev]); toast.success(`${json.data.rfqNo} created`); setFormOpen(false); }
        else toast.error(json.error || 'Failed to create RFQ');
      }
    } catch {
      toast.error(editTarget ? 'Failed to update RFQ' : 'Failed to create RFQ');
    }
  };

  const deleteRfq = () => {
    if (!deleteTarget) return;
    fetch('/api/procurement/rfqs/' + deleteTarget.id, { method: 'DELETE' })
      .then(res => res.json())
      .then(json => { if (json.success) { setRfqs(prev => prev.filter(r => r.id !== deleteTarget.id)); setDeleteOpen(false); toast.success('RFQ deleted'); } else toast.error(json.error || 'Failed to delete RFQ'); })
      .catch(() => toast.error('Failed to delete RFQ'));
  };

  const openDetail = (r: RFQ) => {
    setDetailRfq(r);
    const ids = vendorIdsOf(r);
    setActiveVendorTab(ids.length > 0 ? ids[0] : null);
    setVendorBidsEdit((r.bids ?? []).filter(b => b.vendorId === (ids[0] ?? 0)));
    setDetailTab('bids');
    setDetailOpen(true);
  };

  const openVendorTab = (vid: number) => {
    setActiveVendorTab(vid);
    setVendorBidsEdit((detailRfq?.bids ?? []).filter(b => b.vendorId === vid));
  };

  const updateBid = (lineItemId: number, field: keyof VendorBid, value: string | number | boolean) => {
    if (!activeVendorTab) return;
    setVendorBidsEdit(prev => {
      const idx = prev.findIndex(b => b.lineItemId === lineItemId);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = { ...next[idx], [field]: value } as VendorBid;
        return next;
      }
      const base: VendorBid = { vendorId: activeVendorTab, lineItemId, unitPrice: 0, leadTime: 0, notes: '', compliant: true };
      return [...prev, { ...base, [field]: value } as VendorBid];
    });
  };

  const saveVendorBids = async () => {
    if (!detailRfq || activeVendorTab === null || savingVendorBids) return;
    const saved = vendorBidsEdit.filter(b => Number.isFinite(b.unitPrice) && b.unitPrice > 0);
    if (saved.length === 0) { toast.error('Enter a unit price for at least one line item'); return; }
    if (saved.some(b => !Number.isInteger(b.leadTime) || b.leadTime < 0)) {
      toast.error('Enter a whole-number lead time of 0 or more days for each priced item');
      return;
    }

    setSavingVendorBids(true);
    try {
      const payload = { vendorBidVendorId: activeVendorTab, bids: saved };
      let { res, json } = await sendJson('/api/procurement/rfqs/' + detailRfq.id, 'PUT', payload);
      if (!json.success && json.code === 'PAST_DEADLINE') {
        if (!window.confirm(`The response deadline (${detailRfq.responseDeadline?.split('T')[0]}) has passed. Record this late response anyway?`)) return;
        ({ res, json } = await sendJson('/api/procurement/rfqs/' + detailRfq.id, 'PUT', { ...payload, allowLate: true }));
      }
      if (!res.ok || !json.success) {
        toast.error(json.error || `Failed to save bids (HTTP ${res.status})`);
        return;
      }
      const merged = mergeRfq(detailRfq, json.data);
      setRfqs(prev => prev.map(r => r.id === merged.id ? merged : r));
      setDetailRfq(merged);
      setVendorBidsEdit((merged.bids ?? []).filter(b => b.vendorId === activeVendorTab));
      toast.success('Bids saved for ' + vendorName(activeVendorTab));
    } catch {
      toast.error('Network error while saving bids');
    } finally {
      setSavingVendorBids(false);
    }
  };

  const canAward = (r: RFQ): boolean => canAwardRfq(r.status, livePos(r.purchaseOrders ?? []).length);

  // Shared evaluation (src/lib/rfq-evaluation.ts): a vendor is only recommended
  // when it priced every line with a compliant bid.
  const evaluationsOf = (r: RFQ) => evaluateVendors(r.lineItems ?? [], r.bids ?? [], vendorIdsOf(r));
  const recommendVendor = (r: RFQ): number | null => pickRecommended(evaluationsOf(r));

  const handleCreatePO = () => {
    if (!detailRfq) return;
    if (!isAdmin) { toast.error(ADMIN_ONLY); return; }
    const responded = evaluationsOf(detailRfq).filter(e => e.pricedLines > 0);
    if (!responded.length) { toast.error('No priced vendor responses to create a PO from'); return; }
    setPoMode('single');
    setPoVendorId(null);
    setPoLineChoice({});
    setPoFreight({});
    setPoAwardNote('');
    setPoJobCode(prev => prev || jobs[0]?.jobCode || '');
    setPoConfirmOpen(true);
  };

  // Awards the RFQ and raises one PO per chosen vendor in one server
  // transaction (POST /api/procurement/rfqs/:id/award).
  const confirmCreatePO = async () => {
    if (!detailRfq || !poSummary.byVendor.length) return;
    const job = jobs.find(j => j.jobCode === poJobCode);
    if (!job) { toast.error('Select the destination job for this PO'); return; }
    setPoCreating(true);
    try {
      const { json } = await sendJson(`/api/procurement/rfqs/${detailRfq.id}/award`, 'POST', {
        allocations: poAllocations,
        freightByVendor: Object.fromEntries(poSummary.byVendor.map(g => [g.vendorId, g.freight])),
        siteId: Number(job.siteId),
        jobCode: job.jobCode,
        taxCodeId: poTaxCodeId ? Number(poTaxCodeId) : null,
        awardNote: poAwardNote,
      });
      if (!json.success) { toast.error(json.error || 'Failed to create PO'); return; }
      const merged = mergeRfq(detailRfq, json.data.rfq);
      setRfqs(prev => prev.map(r => r.id === detailRfq.id ? merged : r));
      setDetailRfq(merged);
      setPoConfirmOpen(false);
      const created: { poNo: string }[] = json.data.pos ?? [];
      const left: string[] = json.data.unallocatedLines ?? [];
      toast.success(`${created.length} PO${created.length > 1 ? 's' : ''} created (${created.map(p => p.poNo).join(', ')}), sent for approval${left.length ? `. ${left.length} line${left.length > 1 ? 's' : ''} not awarded` : ''}`);
    } catch {
      toast.error('Network error');
    } finally {
      setPoCreating(false);
    }
  };

  // Manual status changes (Mark as Sent / Cancel / Reopen); the server enforces the workflow.
  const changeStatus = async (r: RFQ, status: string, label: string) => {
    if (status === 'Cancelled' && !window.confirm(`Cancel ${r.rfqNo}? Vendor responses are kept, but it cannot be awarded until reopened.`)) return;
    try {
      const { json } = await sendJson('/api/procurement/rfqs/' + r.id, 'PUT', { status });
      if (!json.success) { toast.error(json.error || 'Failed to update status'); return; }
      const merged = mergeRfq(r, json.data);
      setRfqs(prev => prev.map(x => x.id === merged.id ? merged : x));
      if (detailRfq?.id === merged.id) setDetailRfq(merged);
      toast.success(`${r.rfqNo} ${label}`);
    } catch {
      toast.error('Failed to update status');
    }
  };

  // Only real contractors from the master can be invited; legacy placeholder
  // vendors stay visible only if an existing RFQ already has them selected.
  const filteredVendors = [
    ...vendorList,
    // Keep an invited vendor that has since left the master visible so it can be removed.
    ...formVendors.filter(id => !vendorList.some(v => v.id === id)).map(id => ({ id, name: vendorName(id) })),
  ].filter(v => v.name.toLowerCase().includes(formSearch.toLowerCase()));
  const daysRemaining = detailRfq ? daysUntil(detailRfq.responseDeadline) : 0;
  const recommendId = detailRfq ? recommendVendor(detailRfq) : null;
  const detailEvals = detailRfq ? evaluationsOf(detailRfq) : [];
  const bidsOpen = detailRfq ? OPEN_FOR_BIDS.includes(detailRfq.status) : false;
  const poAllocations: Allocation[] = !detailRfq ? [] : poMode === 'single'
    ? (poVendorId ? allocateAllToVendor(detailRfq.lineItems ?? [], detailRfq.bids ?? [], poVendorId) : [])
    : Object.entries(poLineChoice).map(([lineId, vendorId]) => ({ lineItemId: Number(lineId), vendorId }));
  const poSummary = summariseAllocation(detailRfq?.lineItems ?? [], detailRfq?.bids ?? [], poAllocations, poFreight, poTaxPercent);

  if (importOpen) {
    return (
      <ImportWizard
        title="RFQs"
        fields={RFQ_IMPORT_FIELDS}
        keyField="rfqNo"
        existingKeys={new Set(rfqs.map(r => r.rfqNo))}
        commitEndpoint="/api/procurement/rfq/import"
        sampleRow={RFQ_SAMPLE_ROW}
        onClose={() => setImportOpen(false)}
        onImported={() => window.location.reload()}
      />
    );
  }

  const loadingView = (
    <div className="space-y-4 p-6">
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">{[0, 1, 2, 3, 4].map(i => <Skeleton key={i} className="h-[88px] rounded-xl bg-[#161c24] border border-[#252e3a]" />)}</div>
      <Skeleton className="h-72 rounded-xl bg-[#161c24] border border-[#252e3a]" />
    </div>
  );
  if (loading) return loadingView;
  if (error) return (
    <div className="flex flex-col items-center justify-center h-64 gap-3">
      <div className="text-[#ff3d3d] text-[13px] font-medium">{error}</div>
      <button onClick={fetchRfqs} className="vc-btn-ghost inline-flex items-center gap-1.5 text-[11px]"><RefreshCw size={13} /> Retry</button>
    </div>
  );

  return (
    <div className="space-y-4 p-6">
      {/* KPI Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        {[
          { label: 'Total RFQs', value: summary.total, color: 'text-[#e2e8f0]', bg: 'bg-[#f5a623]/10', icon: FileText, border: 'border-[#f5a623]/20' },
          { label: 'Draft', value: summary.draft, color: 'text-[#5a6878]', bg: 'bg-[#5a6878]/10', icon: Clock, border: 'border-[#5a6878]/20' },
          { label: 'Sent', value: summary.sent, color: 'text-[#00d4ff]', bg: 'bg-[#00d4ff]/10', icon: TrendingUp, border: 'border-[#00d4ff]/20' },
          { label: 'Responses In', value: summary.responded, color: 'text-[#f5a623]', bg: 'bg-[#f5a623]/10', icon: Users, border: 'border-[#f5a623]/20' },
          { label: 'Awarded', value: summary.awarded, color: 'text-[#00e676]', bg: 'bg-[#00e676]/10', icon: Award, border: 'border-[#00e676]/20' },
        ].map(card => {
          const Icon = card.icon;
          return (
            <div key={card.label} className={'bg-[#0f1318] border ' + card.border + ' rounded-xl p-4'}>
              <div className="flex items-center gap-3">
                <div className={'w-9 h-9 ' + card.bg + ' rounded-lg flex items-center justify-center'}><Icon size={16} className={card.color} /></div>
                <div>
                  <div className={'text-[18px] font-bold ' + card.color} style={{ fontFamily: "'Barlow Condensed', sans-serif" }}>{card.value}</div>
                  <div className="text-[9px] text-[#5a6878] uppercase tracking-wider">{card.label}</div>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Main Table */}
      <div className="vc-panel">
        <div className="vc-panel-header">
          <FileText size={15} className="text-[#f5a623]" />
          <span className="text-[12px] font-semibold text-[#e2e8f0]">RFQ Management</span>
          <span className="text-[10px] text-[#5a6878] hidden md:inline ml-2">&middot; click <span className="text-[#00e676] font-semibold">Bids</span> on a row to record a vendor response</span>
          <span className="vc-badge bg-[#252e3a] text-[#8899aa] ml-auto">{tc.total}</span>
          <div className="ml-2"><SearchInput value={tc.search} onChange={tc.setSearch} placeholder="Search RFQs..." /></div>
          <button onClick={() => setImportOpen(true)} className="vc-btn-ghost flex items-center gap-1.5 text-[11px]"><Upload size={13} /> Import</button><ExportButton records={rfqs} columns={RFQ_COLUMNS} filename="purchase-rfq" />
          <button onClick={openCreate} className="vc-btn-primary flex items-center gap-1.5 ml-2"><Plus size={13} /> New RFQ</button>
        </div>
        <div className="flex gap-1.5 px-3 py-2 border-b border-[#252e3a] flex-wrap">
          {STATUSES.map(s => (
            <button key={s} onClick={() => setStatusFilter(s)}
              className={'px-3 py-1 rounded-lg text-[10px] font-semibold uppercase tracking-[1px] transition-all inline-flex items-center gap-1.5 ' + (statusFilter === s ? 'bg-[#f5a623] text-[#0f1318]' : 'bg-[#252e3a] text-[#8899aa] hover:text-[#e2e8f0]')}>{s}<span className={'text-[9px] font-mono ' + (statusFilter === s ? 'text-[#0f1318]/70' : 'text-[#5a6878]')}>{statusCounts[s] ?? 0}</span></button>
          ))}
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-[11px]">
            <thead className="sticky top-0 z-10"><tr className="bg-[#0f1318]">
              <SortableTh label="RFQ#" sortKey="rfqNo" accessor={(r: RFQ) => r.rfqNo} sort={tc.sort} toggleSort={tc.toggleSort} />
              <SortableTh label="Description" sortKey="description" accessor={(r: RFQ) => r.description} sort={tc.sort} toggleSort={tc.toggleSort} />
              <SortableTh label="Vendors" sortKey="vendors" accessor={(r: RFQ) => vendorIdsOf(r).length} sort={tc.sort} toggleSort={tc.toggleSort} />
              <SortableTh label="Responses" sortKey="responses" accessor={(r: RFQ) => [...new Set((r.bids ?? []).map(b => b.vendorId))].length} sort={tc.sort} toggleSort={tc.toggleSort} />
              <SortableTh label="Deadline" sortKey="deadline" accessor={(r: RFQ) => new Date(r.responseDeadline).getTime()} sort={tc.sort} toggleSort={tc.toggleSort} />
              <SortableTh label="Status" sortKey="status" accessor={(r: RFQ) => r.status} sort={tc.sort} toggleSort={tc.toggleSort} />
              <th className="py-2 px-3"></th>
            </tr></thead>
            <tbody className="divide-y divide-[#1a2028]">
              {tc.pageItems.map(r => {
                const dd = daysUntil(r.responseDeadline);
                const responded = [...new Set((r.bids ?? []).map(b => b.vendorId))].length;
                return (
                  <tr key={r.id} className="hover:bg-[#141920]">
                    <td className="py-2.5 px-3"><button onClick={() => openDetail(r)} className="text-[#f5a623] font-mono font-medium hover:underline">{r.rfqNo}</button></td>
                    <td className="py-2.5 px-3 text-[#e2e8f0] max-w-[200px] truncate">{r.description}</td>
                    <td className="py-2.5 px-3 text-[#8899aa] font-mono">{vendorIdsOf(r).length}</td>
                    <td className="py-2.5 px-3">
                      <span className={'inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-medium ' + (responded > 0 ? 'bg-[#f5a623]/15 text-[#f5a623]' : 'bg-[#5a6878]/15 text-[#5a6878]')}>
                        {responded} / {vendorIdsOf(r).length}
                      </span>
                    </td>
                    <td className="py-2.5 px-3">
                      <span className={'font-mono inline-flex items-center gap-1 ' + deadlineColor(dd)}>
                        <Calendar size={11} />{r.responseDeadline?.split('T')[0]} {dd <= 0 ? '(Overdue)' : '(' + dd + 'd)'}
                      </span>
                    </td>
                    <td className="py-2.5 px-3"><span className={'inline-block px-2 py-0.5 rounded text-[10px] font-medium ' + (STATUS_STYLES[r.status] || '')}>{r.status}</span></td>
                    <td className="py-2.5 px-3"><div className="flex items-center gap-1">
                      <button onClick={() => openDetail(r)} title="Record vendor responses" className="px-2 py-0.5 rounded text-[10px] font-semibold text-[#00e676] bg-[#00e676]/10 hover:bg-[#00e676]/20 border border-[#00e676]/30">Bids</button>
                      <button onClick={() => openEdit(r)} title="Edit RFQ" className="p-1 rounded text-[#5a6878] hover:text-[#00d4ff] hover:bg-[#00d4ff]/10"><Pencil size={13} /></button>
                      <button onClick={() => { setDeleteTarget(r); setDeleteOpen(true); }} title="Delete RFQ" className="p-1 rounded text-[#5a6878] hover:text-[#ff3d3d] hover:bg-[#ff3d3d]/10"><Trash2 size={13} /></button>
                    </div></td>
                  </tr>
                );
              })}
              {tc.pageItems.length === 0 && <tr><td colSpan={7} className="py-10 text-center"><FileText size={28} className="mx-auto text-[#2a3542] mb-2" /><div className="text-[12px] text-[#8899aa] font-medium">No RFQs found</div><div className="text-[10px] text-[#5a6878] mt-0.5">{statusFilter === 'All' ? 'Create the first RFQ to start collecting quotes.' : `No ${statusFilter} RFQs — try another filter or create a new one.`}</div><button onClick={openCreate} className="vc-btn-primary inline-flex items-center gap-1.5 mt-3 mx-auto text-[11px]"><Plus size={13} /> New RFQ</button></td></tr>}
            </tbody>
          </table>
          <PaginationBar page={tc.page} totalPages={tc.totalPages} pageSize={tc.pageSize} setPage={tc.setPage} setPageSize={tc.setPageSize} from={tc.from} to={tc.to} total={tc.total} />
        </div>
      </div>

      {/* Create / Edit Dialog */}
      <Dialog open={formOpen} onOpenChange={setFormOpen}>
        <DialogContent aria-describedby={undefined} className="bg-[#161c24] border-[#252e3a] text-[#e2e8f0] w-[52.5vw] sm:max-w-[52.5vw] max-h-[90vh] overflow-y-auto">
          <DialogHeader><DialogTitle>{editTarget ? 'Edit' : 'New'} RFQ</DialogTitle></DialogHeader>
          <div className="grid grid-cols-2 gap-4 py-4">
            <div><label className="block text-[11px] font-semibold text-[#8899aa] mb-1">RFQ No</label>{editTarget ? <select value={String(editTarget.id)} onChange={e => { const r = rfqs.find(x => x.id === Number(e.target.value)); if (r && r.id !== editTarget.id && window.confirm('Discard unsaved changes on this RFQ?')) openEdit(r); }} className="vc-input appearance-none">{rfqs.map(r => <option key={r.id} value={r.id}>{r.rfqNo} — {r.description}</option>)}</select> : <input value="Assigned on save (RFQ-YYYY-NNN)" readOnly className="vc-input opacity-60" />}</div>
            <div><label className="block text-[11px] font-semibold text-[#8899aa] mb-1">Issue Date</label><input type="date" value={form.issueDate} onChange={e => setForm({...form, issueDate: e.target.value})} className="vc-input" /></div>
            <div className="col-span-2"><label className="block text-[11px] font-semibold text-[#8899aa] mb-1">Description</label>
              <div className="flex gap-2">
                <select value={form.descCategory} onChange={e => setForm({...form, descCategory: e.target.value ? Number(e.target.value) : ''})} className="vc-input !w-[120px] appearance-none">
                  <option value="">All categories</option>
                  {itemCategories.map(c => <option key={c.id} value={c.id}>{c.code}</option>)}
                </select>
                <select value={descValueFor(form.description)} onChange={e => {
                  const v = e.target.value;
                  if (!v) { setForm({...form, description: ''}); return; }
                  const m = masterItems.find(x => String(x.id) === v);
                  setForm({...form, description: m ? descOf(m) : form.description, descCategory: m?.categoryId ?? form.descCategory});
                }} className="vc-input flex-1 appearance-none">
                  <option value="">Select from Item Setup…</option>
                  {masterItems.filter(m => !form.descCategory || m.categoryId === Number(form.descCategory)).map(m => <option key={m.id} value={String(m.id)}>{descOf(m)}</option>)}
                  {form.description && !masterItems.some(m => descOf(m) === form.description) && <option value={`custom:${form.description}`}>{form.description} (existing)</option>}
                </select>
              </div>
            </div>
            <div><label className="block text-[11px] font-semibold text-[#8899aa] mb-1">Response Deadline</label><input type="date" value={form.responseDeadline} onChange={e => setForm({...form, responseDeadline: e.target.value})} className="vc-input" /></div>
            <div><label className="block text-[11px] font-semibold text-[#8899aa] mb-1">Project</label>
              <select value={form.project} onChange={e => setForm({...form, project: e.target.value})} required
                className="vc-input appearance-none">
                <option value="">Select project or job…</option>
                <optgroup label="Projects">
                  {projects.map(p => <option key={p.id} value={`${p.code} — ${p.name}`}>{p.code} — {p.name}</option>)}
                </optgroup>
                <optgroup label="Jobs / WBS">
                  {jobs.map(j => <option key={j.id} value={`${j.jobCode} — ${j.description ?? ''}`}>{j.jobCode} — {j.description ?? ''}</option>)}
                </optgroup>
                {form.project && !projects.some(p => `${p.code} — ${p.name}` === form.project) && !jobs.some(j => `${j.jobCode} — ${j.description ?? ''}` === form.project) && (
                  <option value={form.project}>{form.project} (existing)</option>
                )}
              </select>
            </div>
            <div className="col-span-2"><label className="block text-[11px] font-semibold text-[#8899aa] mb-1">Notes</label><textarea value={form.notes} onChange={e => setForm({...form, notes: e.target.value})} className="vc-input" rows={3} /></div>
          </div>
          {/* Vendor Selection */}
          <div className="border-t border-[#252e3a] pt-4">
            <label className="block text-[11px] font-semibold text-[#8899aa] mb-2">Invite Vendors ({formVendors.length} selected)</label>
            <div className="flex gap-2 mb-2"><input value={formSearch} onChange={e => setFormSearch(e.target.value)} placeholder="Search vendors..." className="vc-input flex-1" /></div>
            <div className="flex flex-wrap gap-1.5 max-h-[120px] overflow-y-auto">
              {filteredVendors.map(v => (
                <button key={v.id} onClick={() => setFormVendors(p => p.includes(v.id) ? p.filter(x => x !== v.id) : [...p, v.id])}
                  className={'px-2.5 py-1 rounded text-[10px] font-medium transition-all ' + (formVendors.includes(v.id) ? 'bg-[#f5a623] text-[#0a0d12]' : 'bg-[#252e3a] text-[#8899aa] hover:text-[#e2e8f0]')}>
                  {v.name}
                </button>
              ))}
            </div>
          </div>
          {/* Line Items */}
          <div className="border-t border-[#252e3a] pt-4">
            <label className="block text-[11px] font-semibold text-[#8899aa] mb-2">Line Items ({formLines.length})</label>
            <div className="overflow-x-auto border border-[#252e3a] rounded-lg">
              <table className="w-full text-[11px]">
                <thead><tr className="bg-[#0a0d12]">
                  <th className="text-left py-2 px-3 text-[#5a6878] text-[9px] uppercase w-1/2">Description</th>
                  <th className="text-left py-2 px-3 text-[#5a6878] text-[9px] uppercase w-[60px]">Qty</th>
                  <th className="text-left py-2 px-3 text-[#5a6878] text-[9px] uppercase w-[70px]">Unit</th>
                  <th className="w-8" />
                </tr></thead>
                <tbody className="divide-y divide-[#1a2028]">
                  {formLines.map((it, idx) => (
                    <tr key={it.id} className="hover:bg-[#141920]">
                      <td className="py-1.5 px-3">
                        <div className="flex gap-1.5">
                          <select value={it.categoryId ?? ''} onChange={e => { const n = [...formLines]; n[idx] = {...n[idx], categoryId: e.target.value ? Number(e.target.value) : ''}; setFormLines(n); }} className="bg-[#0a0d12] border border-[#252e3a] rounded px-1.5 py-1 text-[10px] text-[#e2e8f0] w-[90px] appearance-none focus:border-[#f5a623] focus:outline-none">
                            <option value="">All categories</option>
                            {itemCategories.map(c => <option key={c.id} value={c.id}>{c.code}</option>)}
                          </select>
                          <select value={lineValue(it)} onChange={e => applyItemToLine(idx, e.target.value)} className="bg-[#0a0d12] border border-[#252e3a] rounded px-2 py-1 text-[11px] text-[#e2e8f0] flex-1 min-w-0 appearance-none focus:border-[#f5a623] focus:outline-none">
                            <option value="">Select from Item Setup…</option>
                            {masterItems.filter(m => !it.categoryId || m.categoryId === Number(it.categoryId)).map(m => <option key={m.id} value={String(m.id)}>{descOf(m)}</option>)}
                            {it.description && !masterItems.some(m => descOf(m) === it.description) && <option value={`custom:${it.description}`}>{it.description} (existing)</option>}
                          </select>
                        </div>
                      </td>
                      <td className="py-1.5 px-3"><input type="number" min="0" step="any" value={it.qty} onChange={e => { const n = [...formLines]; n[idx] = {...n[idx], qty: Number(e.target.value)}; setFormLines(n); }} className="bg-[#0a0d12] border border-[#252e3a] rounded px-2 py-1 text-[11px] text-[#e2e8f0] w-[70px] focus:border-[#f5a623] focus:outline-none" /></td>
                       <td className="py-1.5 px-3"><select value={it.unit} onChange={e => { const n = [...formLines]; n[idx] = {...n[idx], unit: e.target.value}; setFormLines(n); }} className="bg-[#0a0d12] border border-[#252e3a] rounded px-2 py-1 text-[11px] text-[#e2e8f0] w-[60px] appearance-none focus:border-[#f5a623] focus:outline-none">{unitOptions.map(u => <option key={u} value={u}>{u}</option>)}</select></td>
                      <td className="py-1.5 px-3"><button onClick={() => { if (formLines.length > 1) setFormLines(p => p.filter((_, i) => i !== idx)); }} className="p-1 rounded text-[#5a6878] hover:text-[#ff3d3d]"><XIcon size={11} /></button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <button onClick={() => setFormLines(p => [...p, EMPTY_LINE()])} className="mt-2 text-[10px] text-[#f5a623] hover:underline flex items-center gap-1"><Plus size={11} /> Add Item</button>
          </div>
          <div className="mt-3 border-t border-[#252e3a] pt-3 text-[10px] text-[#5a6878] flex items-center gap-1.5">
            <Users size={12} className="text-[#f5a623]" />
            Vendor responses (prices &amp; lead times) are recorded in the RFQ detail &rarr; <span className="text-[#f5a623] font-semibold">Vendor Bids</span>. This form only sets up the RFQ and its line items.
          </div>
          <DialogFooter>
            {editTarget && (
              <button onClick={() => { setFormOpen(false); openDetail(editTarget); }} className="vc-btn-ghost flex items-center gap-1.5 sm:mr-auto"><Users size={13} /> Record Vendor Responses</button>
            )}
            <button onClick={() => setFormOpen(false)} className="vc-btn-ghost">Cancel</button>
            <button onClick={saveForm} className="vc-btn-primary">{editTarget ? 'Update' : 'Create'}</button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Detail Dialog */}
      {detailRfq && (
        <Dialog open={detailOpen} onOpenChange={setDetailOpen}>
          <DialogContent aria-describedby={undefined} className="bg-[#161c24] border-[#252e3a] text-[#e2e8f0] sm:max-w-6xl max-h-[95vh] overflow-y-auto">
            <DialogHeader>
              <div className="flex items-center justify-between">
                <DialogTitle className="text-[#f5a623]" style={{ fontFamily: "'Barlow Condensed', sans-serif" }}>{detailRfq.rfqNo} — {detailRfq.project}</DialogTitle>
                <span className={'inline-flex items-center gap-1 px-2.5 py-1 rounded text-[10px] font-semibold ' + (STATUS_STYLES[detailRfq.status] || '')}>{detailRfq.status}</span>
                <div className="flex items-center gap-2">
                  {(detailRfq.purchaseOrders ?? []).map(po => (
                    <span key={po.id} className="px-2 py-0.5 rounded text-[10px] font-semibold bg-[#00e676]/15 text-[#00e676]">PO {po.poNo} · {po.status}</span>
                  ))}
                  {(MANUAL_TRANSITIONS[detailRfq.status] ?? []).includes('Sent') && (
                    <button onClick={() => changeStatus(detailRfq, 'Sent', 'marked as Sent')} className="px-3 py-1 rounded-lg bg-[#00d4ff] text-[#0a0d12] text-[10px] font-bold hover:bg-[#00b8e6] transition-all">Mark as Sent</button>
                  )}
                  {(MANUAL_TRANSITIONS[detailRfq.status] ?? []).includes('Cancelled') && (
                    <button onClick={() => changeStatus(detailRfq, 'Cancelled', 'cancelled')} className="px-3 py-1 rounded-lg border border-[#ff3d3d]/40 text-[#ff3d3d] text-[10px] font-bold hover:bg-[#ff3d3d]/10 transition-all">Cancel RFQ</button>
                  )}
                  {(MANUAL_TRANSITIONS[detailRfq.status] ?? []).includes('Draft') && (
                    <button onClick={() => changeStatus(detailRfq, 'Draft', 'reopened as Draft')} className="px-3 py-1 rounded-lg border border-[#252e3a] text-[#8899aa] text-[10px] font-bold hover:text-[#e2e8f0] transition-all">Reopen</button>
                  )}
                </div>
              </div>
            </DialogHeader>
            {/* Tab Navigation — kept at the top so it is always visible */}
            <div className="flex gap-0.5 border-b border-[#252e3a] mt-3">
              <button onClick={() => setDetailTab('bids')}
                className={'px-4 py-2 text-[11px] font-medium transition-all border-b-2 ' + (detailTab === 'bids' ? 'border-[#f5a623] text-[#f5a623]' : 'border-transparent text-[#5a6878] hover:text-[#e2e8f0]')}>
                <Users size={13} className="inline mr-1.5" />Vendor Bids
              </button>
              <button onClick={() => setDetailTab('compare')}
                className={'px-4 py-2 text-[11px] font-medium transition-all border-b-2 ' + (detailTab === 'compare' ? 'border-[#f5a623] text-[#f5a623]' : 'border-transparent text-[#5a6878] hover:text-[#e2e8f0]')}>
                <BarChart3 size={13} className="inline mr-1.5" />Bid Comparison
              </button>
            </div>
            <div className="space-y-4 py-4">
              {/* RFQ Info */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="bg-[#0a0d12] rounded-lg p-3 border border-[#1a2028]">
                  <div className="text-[9px] uppercase tracking-wider text-[#5a6878] font-semibold mb-1">Description</div>
                  <div className="text-[11px] text-[#e2e8f0]">{detailRfq.description}</div>
                </div>
                <div className="bg-[#0a0d12] rounded-lg p-3 border border-[#1a2028]">
                  <div className="text-[9px] uppercase tracking-wider text-[#5a6878] font-semibold mb-1">Issue Date</div>
                  <div className="text-[11px] text-[#e2e8f0]">{detailRfq.issueDate?.split('T')[0]}</div>
                </div>
                <div className="bg-[#0a0d12] rounded-lg p-3 border border-[#1a2028]">
                  <div className="text-[9px] uppercase tracking-wider text-[#5a6878] font-semibold mb-1">Deadline</div>
                  <div className={'text-[11px] font-semibold ' + deadlineColor(daysRemaining)}>
                    {detailRfq.responseDeadline?.split('T')[0]} ({daysRemaining > 0 ? daysRemaining + 'd left' : daysRemaining === 0 ? 'Today' : Math.abs(daysRemaining) + 'd overdue'})
                  </div>
                </div>
                <div className="bg-[#0a0d12] rounded-lg p-3 border border-[#1a2028]">
                  <div className="text-[9px] uppercase tracking-wider text-[#5a6878] font-semibold mb-1">Line Items</div>
                  <div className="text-[11px] text-[#e2e8f0]">{(detailRfq.lineItems ?? []).length} items</div>
                </div>
                <div className="col-span-2 bg-[#0a0d12] rounded-lg p-3 border border-[#1a2028]">
                  <div className="text-[9px] uppercase tracking-wider text-[#5a6878] font-semibold mb-1">Notes</div>
                  <div className="text-[11px] text-[#e2e8f0]">{detailRfq.notes || '\u2014'}</div>
                </div>
                <div className="col-span-2 bg-[#0a0d12] rounded-lg p-3 border border-[#1a2028]">
                  <div className="text-[9px] uppercase tracking-wider text-[#5a6878] font-semibold mb-1">Invited Vendors</div>
                  <div className="flex flex-wrap gap-1.5">
                    {vendorIdsOf(detailRfq).map(vid => {
                      const hasBid = (detailRfq.bids ?? []).some(b => b.vendorId === vid);
                      return (
                        <span key={vid} className={'inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-medium ' + (hasBid ? 'bg-[#00e676]/15 text-[#00e676]' : 'bg-[#5a6878]/15 text-[#5a6878]')}>
                          {vendorName(vid)} {hasBid ? <CheckCircle size={10} /> : <Clock size={10} />}
                        </span>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Tab: Vendor Bids */}
              {detailTab === 'bids' && (
                <div>
                  {/* Vendor Tabs */}
                  <div className="flex gap-1 mb-3 flex-wrap">
                    {vendorIdsOf(detailRfq).map(vid => {
                      const hasBid = (detailRfq.bids ?? []).some(b => b.vendorId === vid);
                      const isActive = activeVendorTab === vid;
                      return (
                         <button key={vid} onClick={() => openVendorTab(vid)}
                           className={'px-3 py-1.5 rounded-lg text-[10px] font-medium transition-all flex items-center gap-1.5 ' + (isActive ? 'bg-[#f5a623] text-[#0a0d12]' : hasBid ? 'bg-[#00e676]/15 text-[#00e676]' : 'bg-[#252e3a] text-[#8899aa] hover:text-[#e2e8f0]')}>
                           {vendorName(vid)} {hasBid && <CheckCircle size={10} />}{vid === recommendId && <span className={'text-[8px] uppercase font-bold px-1 py-0.5 rounded ' + (isActive ? 'bg-[#0a0d12] text-[#f5a623]' : 'bg-[#00e676] text-[#0a0d12]')}>Best</span>}
                         </button>
                      );
                    })}
                  </div>

                  {/* Bid Entry Table */}
                  {activeVendorTab && (
                    <div className="border border-[#252e3a] rounded-lg overflow-hidden">
                      <div className="overflow-x-auto">
                      <table className="w-full text-[11px]">
                        <thead><tr className="bg-[#0a0d12]">
                          <th className="text-left py-2 px-3 text-[#5a6878] text-[9px] uppercase font-semibold w-2/5">Line Item</th>
                          <th className="text-center py-2 px-3 text-[#5a6878] text-[9px] uppercase font-semibold w-[80px]">Qty</th>
                          <th className="text-center py-2 px-3 text-[#5a6878] text-[9px] uppercase font-semibold w-[100px]">Unit Price</th>
                          <th className="text-center py-2 px-3 text-[#5a6878] text-[9px] uppercase font-semibold w-[100px]">Line Total</th>
                          <th className="text-center py-2 px-3 text-[#5a6878] text-[9px] uppercase font-semibold w-[70px]">Lead (d)</th>
                          <th className="text-center py-2 px-3 text-[#5a6878] text-[9px] uppercase font-semibold w-[60px]">Compliant</th>
                        </tr></thead>
                        <tbody className="divide-y divide-[#1a2028]">
                          {(detailRfq.lineItems ?? []).map(li => {
                            const bid = vendorBidsEdit.find(b => b.lineItemId === li.id);
                            const minPrice = lowestCompliantPrice(li.id, detailRfq.bids ?? []);
                            const isMin = bid ? minPrice !== null && bid.unitPrice === minPrice && bid.compliant !== false : false;
                            return (
                              <tr key={li.id} className="hover:bg-[#141920]">
                                <td className="py-2 px-3 text-[#e2e8f0]">{li.description}</td>
                                <td className="py-2 px-3 text-center text-[#8899aa] font-mono">{li.qty} {li.unit}</td>
                                <td className="py-2 px-3">
                                  <div className="relative inline-block w-full">
                                    <input type="number" min="0" disabled={!bidsOpen} value={bid?.unitPrice ?? ''} onChange={e => updateBid(li.id, 'unitPrice', Number(e.target.value))}
                                      className={'w-full bg-[#0a0d12] border rounded px-2 py-1 text-[11px] text-[#e2e8f0] text-center font-mono focus:outline-none ' + (isMin ? 'border-[#00e676]' : 'border-[#252e3a] focus:border-[#f5a623]')} />
                                    {isMin && <span className="absolute -top-1.5 -right-1 text-[#00e676]"><Award size={10} /></span>}
                                  </div>
                                </td>
                                <td className="py-2 px-3 text-center text-[#e2e8f0] font-mono font-medium">
                                  {bid ? formatINR(bid.unitPrice * li.qty) : '\u2014'}
                                </td>
                                <td className="py-2 px-3"><input type="number" min="0" step="1" disabled={!bidsOpen} value={bid?.leadTime ?? ''} onChange={e => updateBid(li.id, 'leadTime', Number(e.target.value))} className="w-full bg-[#0a0d12] border border-[#252e3a] rounded px-2 py-1 text-[11px] text-[#e2e8f0] text-center font-mono focus:border-[#f5a623] focus:outline-none" /></td>
                                <td className="py-2 px-3 text-center">
                                  <input type="checkbox" disabled={!bidsOpen} checked={bid?.compliant ?? true} onChange={e => updateBid(li.id, 'compliant', e.target.checked)} className="accent-[#f5a623]" />
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                      </div>
                    </div>
                  )}

                  {/* Bid actions */}
                  {activeVendorTab && (
                    <div className="flex items-center justify-between mt-3">
                      <div className="flex gap-2 items-center">
                        {!bidsOpen && <span className="text-[10px] text-[#5a6878]">Responses are closed on a {detailRfq.status} RFQ.</span>}
                        <button onClick={saveVendorBids} disabled={savingVendorBids || !bidsOpen} className="px-4 py-1.5 rounded-lg bg-[#f5a623] text-[#0a0d12] text-[11px] font-bold flex items-center gap-1.5 hover:bg-[#e8991a] transition-all disabled:opacity-50 disabled:cursor-not-allowed">
                          {savingVendorBids ? <Loader2 size={13} className="animate-spin" /> : <CheckCircle size={13} />} {savingVendorBids ? 'Saving…' : `Save ${vendorName(activeVendorTab)} Bids`}
                        </button>
                      </div>
                      <div className="text-[11px] text-[#8899aa]">
                        Vendor Total: <span className="text-[#f5a623] font-bold font-mono">{formatINR(totalBid(activeVendorTab, detailRfq.lineItems, vendorBidsEdit))}</span>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Tab: Bid Comparison */}
              {detailTab === 'compare' && (
                <div>
                  {(() => {
                    const responded = vendorIdsOf(detailRfq).filter(v => (detailRfq.bids ?? []).some(b => b.vendorId === v));
                    if (responded.length === 0) return <div className="text-center py-8 text-[#5a6878] text-[12px]">No vendor responses yet. Enter bids in the Vendor Bids tab first.</div>;
                    return (
                      <div className="overflow-x-auto border border-[#252e3a] rounded-lg">
                        <table className="w-full text-[11px]">
                          <thead><tr className="bg-[#0a0d12]">
                            <th className="text-left py-2 px-3 text-[#5a6878] text-[9px] uppercase font-semibold">Line Item</th>
                            <th className="text-center py-2 px-3 text-[#5a6878] text-[9px] uppercase font-semibold">Qty</th>
                            {responded.map(vid => {
                              const isRec = vid === recommendId;
                              const ev = detailEvals.find(e => e.vendorId === vid);
                              return (
                                <th key={vid} className={'text-center py-2 px-3 text-[9px] uppercase font-semibold ' + (isRec ? 'text-[#00e676]' : 'text-[#5a6878]')}>
                                  <div className="flex items-center justify-center gap-1">
                                    {vendorName(vid)} {isRec && <Award size={11} className="text-[#00e676]" />}
                                  </div>
                                  {ev && !ev.fullCoverage && <div className="text-[8px] normal-case text-[#f5a623]">{ev.compliantLines}/{ev.totalLines} lines compliant</div>}
                                </th>
                              );
                            })}
                            <th className="text-center py-2 px-3 text-[#5a6878] text-[9px] uppercase font-semibold w-[80px]">Best Price</th>
                            {(detailRfq.purchaseOrders ?? []).length > 0 && <th className="text-left py-2 px-3 text-[#5a6878] text-[9px] uppercase font-semibold">Awarded to</th>}
                          </tr></thead>
                          <tbody className="divide-y divide-[#1a2028]">
                            {(detailRfq.lineItems ?? []).map(li => {
                              const minPrice = lowestCompliantPrice(li.id, detailRfq.bids ?? []);
                              return (
                                <tr key={li.id} className="hover:bg-[#141920]">
                                  <td className="py-2 px-3 text-[#e2e8f0]">{li.description}</td>
                                  <td className="py-2 px-3 text-center text-[#8899aa] font-mono">{li.qty} {li.unit}</td>
                                  {responded.map(vid => {
                                    const bid = (detailRfq.bids ?? []).find(b => b.vendorId === vid && b.lineItemId === li.id);
                                    const isMin = !!bid && minPrice !== null && bid.unitPrice === minPrice && bid.compliant !== false;
                                    const isRec = vid === recommendId;
                                    return (
                                      <td key={vid} className={'py-2 px-3 text-center font-mono ' + (isMin ? 'text-[#00e676] font-bold' : isRec ? 'text-[#e2e8f0]' : 'text-[#8899aa]')}>
                                        {bid ? formatINR(bid.unitPrice) : <span className="text-[#ff3d3d]">No bid</span>}
                                        {bid && bid.compliant === false && <span className="block text-[8px] text-[#ff3d3d]">non-compliant</span>}
                                        {isMin && <Award size={10} className="inline ml-1 text-[#00e676]" />}
                                      </td>
                                    );
                                  })}
                                  <td className="py-2 px-3 text-center font-mono font-bold text-[#00e676]">{minPrice !== null ? formatINR(minPrice) : '\u2014'}</td>
                                  {(detailRfq.purchaseOrders ?? []).length > 0 && (
                                    <td className="py-2 px-3 text-[10px]">{li.awardedVendorId ? <span className="text-[#a78bfa] font-semibold">{vendorName(li.awardedVendorId)}</span> : <span className="text-[#5a6878]">not awarded</span>}</td>
                                  )}
                                </tr>
                              );
                            })}
                          </tbody>
                          <tfoot>
                            <tr className="bg-[#0a0d12]">
                              <td className="py-2.5 px-3 text-[#5a6878] text-[10px] font-semibold uppercase">Grand Total</td>
                              <td />
                              {responded.map(vid => {
                                const total = detailEvals.find(e => e.vendorId === vid)?.total ?? 0;
                                const isRec = vid === recommendId;
                                return (
                                  <td key={vid} className={'py-2.5 px-3 text-center font-mono font-bold text-[13px] ' + (isRec ? 'text-[#00e676]' : 'text-[#e2e8f0]')} style={{ fontFamily: "'Barlow Condensed', sans-serif" }}>
                                    {formatINR(total)}
                                    {isRec && <div className="text-[8px] uppercase tracking-wider text-[#00e676]">Lowest full quote</div>}
                                  </td>
                                );
                              })}
                              <td className="py-2.5 px-3 text-center font-mono font-bold text-[13px] text-[#00e676]" style={{ fontFamily: "'Barlow Condensed', sans-serif" }}>
                                {recommendId !== null ? formatINR(detailEvals.find(e => e.vendorId === recommendId)?.total ?? 0) : '\u2014'}
                              </td>
                              {(detailRfq.purchaseOrders ?? []).length > 0 && <td />}
                            </tr>
                          </tfoot>
                        </table>
                      </div>
                    );
                  })()}

                  {/* Award Action */}
                  {recommendId === null && detailEvals.some(e => e.pricedLines > 0) && (
                    <div className="mt-3 text-[10px] text-[#f5a623]">No vendor has a compliant price for every line item. You can award one vendor (only the lines they priced go on the PO) or award line-wise across vendors.</div>
                  )}
                  {detailRfq.awardNote && (detailRfq.purchaseOrders ?? []).length > 0 && (
                    <div className="mt-3 text-[10px] text-[#8899aa]"><span className="uppercase tracking-wider text-[#5a6878] font-semibold mr-2">Award note</span>{detailRfq.awardNote}</div>
                  )}
                  {canAward(detailRfq) && detailEvals.some(e => e.pricedLines > 0) && (
                    <div className="flex justify-end mt-4">
                      <button onClick={handleCreatePO}
                        className="px-5 py-2 rounded-lg bg-[#00e676] text-[#0a0d12] font-bold text-[12px] flex items-center gap-1.5 hover:bg-[#00b85c] transition-all">
                        <Award size={14} /> Award &amp; Create PO…
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
            <DialogFooter>
              <button onClick={() => setDetailOpen(false)} className="vc-btn-ghost">Close</button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      {/* Award / PO Confirmation Dialog */}
      <AlertDialog open={poConfirmOpen} onOpenChange={setPoConfirmOpen}>
        <AlertDialogContent className="bg-[#161c24] border-[#252e3a] text-[#e2e8f0] sm:max-w-2xl max-h-[90vh] overflow-y-auto">
          <AlertDialogHeader>
            <AlertDialogTitle className="text-[#00e676] flex items-center gap-2"><Award size={16} /> Award {detailRfq?.rfqNo}</AlertDialogTitle>
            <AlertDialogDescription className="text-[#8899aa]">Choose one vendor for the whole RFQ, or a vendor for each line. One PO is raised per vendor.</AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-3">
            <div className="flex rounded-lg border border-[#252e3a] overflow-hidden w-fit">
              {([['single', 'Best fit — one vendor'], ['line', 'Line-wise — vendor per line']] as const).map(([mode, label]) => (
                <button key={mode} type="button" onClick={() => { setPoMode(mode); setPoVendorId(null); setPoLineChoice({}); setPoFreight({}); }}
                  className={'px-3 py-1.5 text-[11px] font-semibold transition-colors ' + (poMode === mode ? 'bg-[#a78bfa] text-[#0a0d12]' : 'text-[#8899aa] hover:text-[#e2e8f0]')}>{label}</button>
              ))}
            </div>

            {poMode === 'single' ? (
              <div className="bg-[#0a0d12] rounded-lg p-3 border border-[#1a2028]">
                <div className="text-[10px] text-[#5a6878] font-semibold uppercase tracking-wider mb-1">Vendor</div>
                <select value={poVendorId ?? ''} onChange={e => setPoVendorId(Number(e.target.value) || null)}
                  className="w-full bg-[#0d1117] border border-[#252e3a] rounded px-2 py-1.5 text-[12px] text-[#f5a623] font-semibold focus:border-[#f5a623] focus:outline-none">
                  <option value="">Select vendor…</option>
                  {detailEvals.filter(e => e.pricedLines > 0).map(e => (
                    <option key={e.vendorId} value={e.vendorId}>
                      {vendorName(e.vendorId)} · {formatINR(e.total)} · {e.pricedLines}/{e.totalLines} lines{e.vendorId === recommendId ? ' (lowest full quote)' : ''}
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <div className="bg-[#0a0d12] rounded-lg p-3 border border-[#1a2028]">
                <div className="text-[10px] text-[#5a6878] font-semibold uppercase tracking-wider mb-2">Vendor per line</div>
                {(detailRfq?.lineItems ?? []).map(li => {
                  const priced = (detailRfq?.bids ?? []).filter(b => b.lineItemId === li.id && b.unitPrice > 0);
                  const minPrice = lowestCompliantPrice(li.id, detailRfq?.bids ?? []);
                  return (
                    <div key={li.id} className="flex items-center justify-between gap-3 py-1 text-[11px]">
                      <span className="text-[#e2e8f0] flex-1 truncate">{li.description} <span className="text-[#5a6878]">· {li.qty} {li.unit}</span></span>
                      <select value={poLineChoice[li.id] ?? ''} disabled={!priced.length}
                        onChange={e => setPoLineChoice(prev => { const n = { ...prev }; const v = Number(e.target.value); if (v) n[li.id] = v; else delete n[li.id]; return n; })}
                        className="w-[240px] bg-[#0d1117] border border-[#252e3a] rounded px-2 py-1 text-[11px] text-[#e2e8f0] focus:border-[#a78bfa] focus:outline-none disabled:opacity-50">
                        <option value="">{priced.length ? 'Not awarded' : 'No quotes'}</option>
                        {priced.map(b => (
                          <option key={b.vendorId} value={b.vendorId}>
                            {vendorName(b.vendorId)} · {formatINR(b.unitPrice)}{b.compliant === false ? ' · non-compliant' : ''}{minPrice !== null && b.unitPrice === minPrice && b.compliant !== false ? ' · lowest' : ''}
                          </option>
                        ))}
                      </select>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="grid grid-cols-2 gap-3">
              <div className="bg-[#0a0d12] rounded-lg p-3 border border-[#1a2028]">
                <div className="text-[10px] text-[#5a6878] font-semibold uppercase tracking-wider mb-1">Destination Job *</div>
                <select value={poJobCode} onChange={e => setPoJobCode(e.target.value)}
                  className="w-full bg-[#0d1117] border border-[#252e3a] rounded px-2 py-1.5 text-[12px] text-[#e2e8f0] focus:border-[#f5a623] focus:outline-none">
                  <option value="">Select job…</option>
                  {jobs.map(j => <option key={j.id} value={j.jobCode}>{j.jobCode}{j.description ? ` — ${j.description}` : ''}</option>)}
                </select>
                {jobs.length === 0 && <div className="text-[10px] text-[#ff3d3d] mt-1.5">No jobs configured — add one under Master Setup › Jobs before raising a PO.</div>}
              </div>
              <div className="bg-[#0a0d12] rounded-lg p-3 border border-[#1a2028]">
                <div className="text-[10px] text-[#5a6878] font-semibold uppercase tracking-wider mb-1">GST tax code</div>
                <select value={poTaxCodeId} onChange={e => setPoTaxCodeId(e.target.value)}
                  className="w-full bg-[#0d1117] border border-[#252e3a] rounded px-2 py-1.5 text-[12px] text-[#e2e8f0] focus:border-[#f5a623] focus:outline-none">
                  <option value="">No GST</option>
                  {taxCodes.map(c => <option key={c.id} value={c.id}>{c.code} ({c.rate}%)</option>)}
                </select>
                {taxCodes.length === 0 && <div className="text-[10px] text-[#f5a623] mt-1">No approved tax codes yet — approve one in Finance to charge GST.</div>}
              </div>
            </div>

            {poSummary.byVendor.length > 0 && (
              <div className="bg-[#0a0d12] rounded-lg p-3 border border-[#1a2028] space-y-2">
                <div className="text-[10px] text-[#5a6878] font-semibold uppercase tracking-wider">{poSummary.byVendor.length} PO{poSummary.byVendor.length > 1 ? 's' : ''} will be raised</div>
                {poSummary.byVendor.map(g => (
                  <div key={g.vendorId} className="border border-[#1a2028] rounded p-2 text-[11px]">
                    <div className="flex items-center justify-between mb-1">
                      <span className="text-[#f5a623] font-semibold">{vendorName(g.vendorId)}</span>
                      <span className="text-[#5a6878]">{g.lineItemIds.length} line{g.lineItemIds.length > 1 ? 's' : ''}{g.nonCompliant ? <span className="text-[#ff3d3d]"> · {g.nonCompliant} non-compliant</span> : null}</span>
                    </div>
                    <div className="flex items-center justify-between"><span className="text-[#8899aa]">Subtotal</span><span className="font-mono text-[#e2e8f0]">{formatINR(g.subtotal)}</span></div>
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-[#8899aa]">Freight (₹)</span>
                      <input type="number" min={0} value={poFreight[g.vendorId] ?? ''} placeholder="0"
                        onChange={e => setPoFreight(prev => ({ ...prev, [g.vendorId]: e.target.value === '' ? 0 : Math.max(0, Number(e.target.value)) }))}
                        className="w-24 bg-[#0d1117] border border-[#252e3a] rounded px-2 py-0.5 text-[11px] text-right font-mono text-[#e2e8f0] focus:border-[#a78bfa] focus:outline-none" />
                    </div>
                    <div className="flex items-center justify-between"><span className="text-[#8899aa]">GST ({poTaxPercent}%)</span><span className="font-mono text-[#e2e8f0]">{formatINR(g.tax)}</span></div>
                    <div className="flex items-center justify-between border-t border-[#252e3a] mt-1 pt-1"><span className="text-[#e2e8f0] font-semibold">PO Total</span><span className="font-mono font-bold text-[#e2e8f0]">{formatINR(g.total)}</span></div>
                  </div>
                ))}
                <div className="flex items-center justify-between pt-1">
                  <span className="text-[12px] text-[#e2e8f0] font-semibold">Total</span>
                  <span className="text-[16px] text-[#00e676] font-bold font-mono" style={{ fontFamily: "'Barlow Condensed', sans-serif" }}>{formatINR(poSummary.grandTotal)}</span>
                </div>
                {poSummary.unallocated.length > 0 && <div className="text-[10px] text-[#f5a623]">{poSummary.unallocated.length} line(s) not awarded: they will not go on any PO.</div>}
              </div>
            )}

            <div className="bg-[#0a0d12] rounded-lg p-3 border border-[#1a2028]">
              <div className="text-[10px] text-[#5a6878] font-semibold uppercase tracking-wider mb-1">Award note (management decision)</div>
              <textarea rows={2} value={poAwardNote} onChange={e => setPoAwardNote(e.target.value)} placeholder="Reason for this award, e.g. shorter lead time on line 3"
                className="w-full bg-[#0d1117] border border-[#252e3a] rounded px-2 py-1.5 text-[12px] text-[#e2e8f0] focus:border-[#f5a623] focus:outline-none" />
            </div>
            <div className="text-[11px] text-[#5a6878]">This marks the RFQ as <strong className="text-[#00e676]">Awarded</strong> and raises the Purchase Order(s) for approval.</div>
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel className="vc-btn-ghost">Cancel</AlertDialogCancel>
            <button type="button" onClick={confirmCreatePO} disabled={poCreating || !poJobCode || !poSummary.byVendor.length} className="px-4 py-2 bg-[#00e676] hover:bg-[#00b85c] text-[#0f1318] rounded-lg text-[12px] font-semibold flex items-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed">{poCreating ? <Loader2 size={14} className="animate-spin" /> : <CheckCircle size={14} />} {poCreating ? 'Creating…' : `Confirm & raise ${poSummary.byVendor.length || ''} PO${poSummary.byVendor.length === 1 ? '' : 's'}`}</button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Delete Confirmation */}
      <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <AlertDialogContent className="bg-[#161c24] border-[#252e3a] text-[#e2e8f0]">
          <AlertDialogHeader>
            <AlertDialogTitle className="text-[#ff3d3d]">Delete RFQ</AlertDialogTitle>
            <AlertDialogDescription className="text-[#8899aa]">
              Delete <strong className="text-[#f5a623]">{deleteTarget?.rfqNo}</strong> - {deleteTarget?.description}? This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="vc-btn-ghost">Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={deleteRfq} className="bg-[#ff3d3d] hover:bg-[#cc2020] text-white rounded-lg">Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
