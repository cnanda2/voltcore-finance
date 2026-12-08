'use client';
import { useState, useMemo, useEffect, useCallback, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { FileText, Plus, Pencil, Trash2, Printer, Loader2, PackageCheck, Link2, Unlink, X, Filter } from 'lucide-react';
import { toast } from 'sonner';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog';
import { AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter, AlertDialogAction, AlertDialogCancel } from '@/components/ui/alert-dialog';
import { useTableControls, SearchInput, PaginationBar } from './_table-controls';
import { useCompanyProfile } from '@/hooks/use-company-profile';
import { useContractors } from './_contractor-master';
import { useIsAdmin, useApprovedTaxCodes, ADMIN_ONLY } from './_po-admin';
import { useERPStore } from '@/store/erp-store';
import { getCurrentUserEmail } from '@/lib/current-user';
import { poBreakdown, receiptState, invoiceMatch, UNBILLED_STATUSES, type ReceiptState, type MatchState } from '@/lib/po-match';

/**
 * PO Register — the register view of Purchase Orders (one list, shared with
 * Purchase Orders, PO Approval, GRN and Purchase Bills). Receipts are recorded
 * as GRNs, so stock and the 3-way match stay in step; bills are matched by
 * linking them to the order.
 */

interface PoLine { id: number; description: string; unitOfMeasure: string; quantity: number; unitRate: number; taxPercent: number; total: number; receivedQty: number }
interface PoGrn { id: number; grnNo: string; grnDate: string; status: string; dcNo: string | null }
interface PoBill { id: number; billNo: string; billDate: string | null; status: string; amount: number; totalAmount: number }
interface PO {
  id: number; poNo: string; vendorName: string; vendorAddress: string | null; siteId: number; jobCode: string | null;
  date: string; orderCompletionDate: string | null; billTo: string | null; descriptionOfWork: string | null;
  termsConditions: string | null; subtotal: number; taxAmount: number; totalAmount: number; status: string;
  site?: { id: number; siteCode: string; name: string; location?: string | null } | null;
  items: PoLine[]; storeGrns: PoGrn[]; accountsPayables: PoBill[];
}
interface Row extends PO { receipt: ReceiptState; match: MatchState; billed: number; expected: number; overdue: boolean; overdueDays: number }

interface SiteMaster { id: number; siteCode: string; name: string; location?: string | null }
interface JobMaster { id: number; jobCode: string; siteId: number; description?: string | null }
interface ItemMaster { id: number; itemCode: string; name: string; specification?: string | null; categoryId?: number | null; uom: string; rate: number }
interface ItemCategory { id: number; code: string; name: string }
interface Bill { id: number; billNo: string; vendor: string; status: string; amount: number; siteId: number | null; poId: number | null }

interface FormLine { key: number; id?: number; description: string; unitOfMeasure: string; quantity: number; unitRate: number; receivedQty: number; categoryId: string }
interface FormState { vendorName: string; siteId: string; jobCode: string; date: string; requiredDate: string; billTo: string; description: string; taxCodeId: string; lines: FormLine[] }

const KEEP_TAX = 'keep';
const UOMS = ['Nos', 'Kg', 'Mtr', 'Ltr', 'Sets', 'Bag', 'Ton', 'Cum', 'Box', 'Lot'];
const CLOSED = ['Closed', 'Cancelled', 'Rejected', 'Completed'];
const RECEIPT_STYLE: Record<ReceiptState, string> = {
  'Full': 'text-[#00e676]', 'Partial': 'text-[#f5a623]', 'Pending': 'text-[#8899aa]', 'No lines': 'text-[#5a6878]',
};
const MATCH_STYLE: Record<MatchState, string> = {
  'Matched': 'bg-[#00e676]/15 text-[#00e676]', 'Part billed': 'bg-[#f5a623]/15 text-[#f5a623]', 'Over-billed': 'bg-[#ff3d3d]/15 text-[#ff3d3d]',
  'Billed before receipt': 'bg-[#ff3d3d]/15 text-[#ff3d3d]', 'Not billed': 'bg-[#252e3a] text-[#8899aa]', 'No lines to match': 'bg-[#252e3a] text-[#5a6878]',
};
const GRN_HANDOFF = 'grn-3way:new-for-po';

const todayStr = () => new Date().toLocaleDateString('en-CA');
const day = (v: string | null | undefined) => (v ? String(v).slice(0, 10) : '');
const inr = (n: number) => '₹' + (n ?? 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const blankLine = (key: number): FormLine => ({ key, description: '', unitOfMeasure: 'Nos', quantity: 0, unitRate: 0, receivedQty: 0, categoryId: '' });

function numToWords(n: number): string {
  if (n === 0) return 'Zero';
  if (n >= 1e9) {
    const rest = Math.round(n) % 1e7;
    return `${numToWords(Math.floor(Math.round(n) / 1e7)).replace(/ Only$/, '')} Crore ${rest ? numToWords(rest) : 'Only'}`;
  }
  const a = ['', 'One ', 'Two ', 'Three ', 'Four ', 'Five ', 'Six ', 'Seven ', 'Eight ', 'Nine ', 'Ten ', 'Eleven ', 'Twelve ', 'Thirteen ', 'Fourteen ', 'Fifteen ', 'Sixteen ', 'Seventeen ', 'Eighteen ', 'Nineteen '];
  const b = ['', '', 'Twenty ', 'Thirty ', 'Forty ', 'Fifty ', 'Sixty ', 'Seventy ', 'Eighty ', 'Ninety '];
  const units = ['', 'Thousand ', 'Lakh ', 'Crore '];
  let s = '', i = 0;
  let x = Math.round(n);
  while (x > 0) {
    const part = x % (i === 0 ? 1000 : 100);
    if (part > 0) {
      let p = '';
      if (i === 0) {
        if (part >= 100) p += a[Math.floor(part / 100)] + 'Hundred ';
        const rem = part % 100;
        if (rem > 0) p += rem < 20 ? a[rem] : b[Math.floor(rem / 10)] + a[rem % 10];
      } else p += part < 20 ? a[part] : b[Math.floor(part / 10)] + a[part % 10];
      s = p + units[i] + s;
    }
    x = i === 0 ? Math.floor(x / 1000) : Math.floor(x / 100);
    i++;
  }
  return s.trim() + ' Only';
}

function toRow(po: PO): Row {
  const receipt = receiptState(po);
  const m = invoiceMatch(po);
  const due = day(po.orderCompletionDate);
  const overdue = !!due && due < todayStr() && receipt !== 'Full' && !CLOSED.includes(po.status);
  return {
    ...po,
    items: po.items || [], storeGrns: po.storeGrns || [], accountsPayables: po.accountsPayables || [],
    receipt, match: m.state, billed: m.billed, expected: m.expected, overdue,
    overdueDays: overdue ? Math.round((Date.parse(todayStr()) - Date.parse(due)) / 864e5) : 0,
  };
}

type ColKey = 'vendor' | 'site' | 'job' | 'total' | 'required' | 'lines' | 'receipt' | 'match' | 'status';

const FILTER_COLS: [ColKey, string][] = [
  ['vendor', 'Vendor'], ['site', 'Site'], ['job', 'Job'], ['total', 'Total Value'], ['required', 'Required By'],
  ['lines', 'Lines'], ['receipt', 'Receipt'], ['match', 'Invoice Match'], ['status', 'Status'],
];
const COL_LABELS: Record<ColKey, string> = Object.fromEntries(FILTER_COLS) as Record<ColKey, string>;
const CATEGORICAL_COLS: ColKey[] = ['vendor', 'site', 'job', 'receipt', 'match', 'status'];

/** Displayed value of a categorical column (matches what the cell renders). */
const catValue = (r: Row, key: ColKey): string => {
  switch (key) {
    case 'vendor': return r.vendorName || '—';
    case 'site': return r.site?.siteCode || '—';
    case 'job': return r.jobCode || '—';
    case 'receipt': return r.receipt;
    case 'match': return r.match;
    case 'status': return r.status;
    default: return '';
  }
};

/** Searchable text for numeric/date columns handled by a free-text filter. */
const colSearchText = (r: Row, key: ColKey): string => {
  switch (key) {
    case 'total': return `${r.totalAmount} ${inr(r.totalAmount)}`;
    case 'required': return `${day(r.orderCompletionDate)}${r.overdue ? ' overdue late' : ''}`;
    case 'lines': return String(r.items.length);
    default: return catValue(r, key);
  }
};

export default function ProcurementPORegister() {
  const profile = useCompanyProfile();
  const isAdmin = useIsAdmin();
  const taxCodes = useApprovedTaxCodes();
  const setActiveModule = useERPStore(s => s.setActiveModule);
  const { optionsWith } = useContractors();

  const [records, setRecords] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [sites, setSites] = useState<SiteMaster[]>([]);
  const [jobs, setJobs] = useState<JobMaster[]>([]);
  const [items, setItems] = useState<ItemMaster[]>([]);
  const [categories, setCategories] = useState<ItemCategory[]>([]);
  const [bills, setBills] = useState<Bill[]>([]);

  const [siteFilter, setSiteFilter] = useState('All');
  const [vendorFilter, setVendorFilter] = useState('All');
  const [statusFilter, setStatusFilter] = useState('All');
  const [overdueOnly, setOverdueOnly] = useState(false);
  const [searchText, setSearchText] = useState('');
  const [colFilters, setColFilters] = useState<Partial<Record<ColKey, string[]>>>({});
  const [colTextFilters, setColTextFilters] = useState<Partial<Record<ColKey, string>>>({});
  const [openCol, setOpenCol] = useState<{ key: ColKey; left: number; bottom: number } | null>(null);

  const [detailId, setDetailId] = useState<number | null>(null);
  const [linkBillId, setLinkBillId] = useState('');
  const [busy, setBusy] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<Row | null>(null);
  const [form, setForm] = useState<FormState | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Row | null>(null);

  const loadPOs = useCallback(async () => {
    try {
      const [poRes, billRes] = await Promise.all([
        fetch('/api/fin/purchase-orders').then(r => r.json()),
        fetch('/api/accounts-payable').then(r => r.json()).catch(() => null),
      ]);
      if (poRes.success && Array.isArray(poRes.data)) setRecords(poRes.data.map(toRow));
      else toast.error(poRes.error || 'Failed to load purchase orders');
      if (billRes?.success && Array.isArray(billRes.data)) setBills(billRes.data);
      else toast.error(billRes?.error || 'Failed to load purchase bills');
    } catch {
      toast.error('Failed to load purchase orders');
    } finally { setLoading(false); }
  }, []);
  useEffect(() => { loadPOs(); }, [loadPOs]);

  useEffect(() => {
    const load = <T,>(url: string, label: string, set: (v: T[]) => void) =>
      fetch(url).then(r => r.json())
        .then(j => { if (j.success && Array.isArray(j.data)) set(j.data); else toast.error(j.error || `Failed to load ${label}`); })
        .catch(() => toast.error(`Failed to load ${label}`));
    load<SiteMaster>('/api/fin/sites', 'sites', setSites);
    load<JobMaster>('/api/fin/jobs', 'jobs', setJobs);
    load<ItemMaster>('/api/fin/items', 'items', setItems);
    load<ItemCategory>('/api/fin/item-categories', 'item categories', setCategories);
  }, []);

  const vendorNames = useMemo(() => [...new Set(records.map(r => r.vendorName).filter(Boolean))].sort(), [records]);
  const siteNames = useMemo(() => [...new Set(records.map(r => r.site?.name).filter(Boolean) as string[])].sort(), [records]);
  const statuses = useMemo(() => [...new Set(records.map(r => r.status))].sort(), [records]);

  const filtered = useMemo(() => {
    let arr = records;
    if (siteFilter !== 'All') arr = arr.filter(r => r.site?.name === siteFilter);
    if (vendorFilter !== 'All') arr = arr.filter(r => r.vendorName === vendorFilter);
    if (statusFilter !== 'All') arr = arr.filter(r => r.status === statusFilter);
    if (overdueOnly) arr = arr.filter(r => r.overdue);
    arr = arr.filter(r => {
      for (const key of CATEGORICAL_COLS) {
        const sel = colFilters[key];
        if (sel && sel.length && !sel.includes(catValue(r, key))) return false;
      }
      for (const key of Object.keys(colTextFilters) as ColKey[]) {
        const t = (colTextFilters[key] || '').trim().toLowerCase();
        if (t && !colSearchText(r, key).toLowerCase().includes(t)) return false;
      }
      return true;
    });
    return arr;
  }, [records, siteFilter, vendorFilter, statusFilter, overdueOnly, colFilters, colTextFilters]);
  const tc = useTableControls(filtered, r => `${r.poNo} ${r.vendorName} ${r.jobCode ?? ''} ${r.site?.name ?? ''}`);
  useEffect(() => { tc.setSearch(searchText); }, [searchText]);

  /* ── per-column header filters ── */
  const distinctValues = (key: ColKey) => [...new Set(records.map(r => catValue(r, key)))].filter(Boolean).sort();
  const toggleColVal = (key: ColKey, v: string) => setColFilters(prev => {
    const cur = new Set(prev[key] || []);
    if (cur.has(v)) cur.delete(v); else cur.add(v);
    return { ...prev, [key]: [...cur] };
  });
  const setColTextFilter = (key: ColKey, v: string) => setColTextFilters(prev => ({ ...prev, [key]: v }));
  const clearCol = (key: ColKey) => {
    setColFilters(prev => ({ ...prev, [key]: [] }));
    setColTextFilters(prev => ({ ...prev, [key]: '' }));
  };
  const colActive = (key: ColKey) =>
    (colFilters[key]?.length ?? 0) > 0 || !!(colTextFilters[key] || '').trim();
  const openColFilter = (key: ColKey, e: MouseEvent<HTMLButtonElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const maxLeft = (typeof window !== 'undefined' ? window.innerWidth : 1280) - 248;
    setOpenCol({ key, left: Math.max(8, Math.min(rect.left, maxLeft)), bottom: rect.bottom });
  };

  const detail = records.find(r => r.id === detailId) || null;
  // Bills that could be matched to the open PO: same vendor, not on another PO, still a claim.
  const linkable = detail ? bills.filter(b => !b.poId && !['Rejected', 'Cancelled'].includes(b.status)
    && b.vendor.trim().toLowerCase() === detail.vendorName.trim().toLowerCase()
    && (!b.siteId || b.siteId === detail.siteId)) : [];

  /* ── receipts and invoice matching ── */
  const recordReceipt = (po: Row) => {
    if (!po.items.length) { toast.error('Add the PO lines first — receipts are recorded against them'); return; }
    sessionStorage.setItem(GRN_HANDOFF, String(po.id));
    setActiveModule('grn-3way-match');
  };

  const setBillPo = async (billId: number, poId: number | null) => {
    setBusy(true);
    try {
      const r = await fetch('/api/accounts-payable', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'x-actor-email': getCurrentUserEmail() },
        body: JSON.stringify({ id: billId, action: 'link-po', poId, actor: getCurrentUserEmail() }),
      });
      const j = await r.json();
      if (!j.success) { toast.error(j.error || 'Failed'); return; }
      toast.success(poId ? 'Bill matched to this PO' : 'Bill unlinked');
      setLinkBillId('');
      await loadPOs();
    } catch { toast.error('Network error'); } finally { setBusy(false); }
  };

  /* ── create / edit (Admin) ── */
  const openCreate = () => {
    if (!isAdmin) { toast.error(ADMIN_ONLY); return; }
    setEditTarget(null);
    const site = sites[0];
    setForm({
      vendorName: '', siteId: site ? String(site.id) : '', jobCode: '', date: todayStr(), requiredDate: '',
      billTo: site?.location || '', description: '', taxCodeId: '', lines: [blankLine(1), blankLine(2)],
    });
    setFormOpen(true);
  };

  const openEdit = (r: Row) => {
    if (!isAdmin) { toast.error(ADMIN_ONLY); return; }
    setEditTarget(r);
    setForm({
      vendorName: r.vendorName, siteId: String(r.siteId), jobCode: r.jobCode || '', date: day(r.date),
      requiredDate: day(r.orderCompletionDate), billTo: r.billTo || '', description: r.descriptionOfWork || '',
      taxCodeId: KEEP_TAX,
      lines: r.items.length
        ? r.items.map((l, i) => ({ key: i + 1, id: l.id, description: l.description, unitOfMeasure: l.unitOfMeasure, quantity: l.quantity, unitRate: l.unitRate, receivedQty: l.receivedQty, categoryId: '' }))
        : [blankLine(1)],
    });
    setFormOpen(true);
  };

  const patchForm = (patch: Partial<FormState>) => setForm(f => (f ? { ...f, ...patch } : f));
  const patchLine = (key: number, patch: Partial<FormLine>) => setForm(f => (f ? { ...f, lines: f.lines.map(l => (l.key === key ? { ...l, ...patch } : l)) } : f));
  const pickItem = (key: number, itemId: string) => {
    const m = items.find(i => String(i.id) === itemId);
    if (!m) return;
    patchLine(key, { description: `${m.name}${m.specification ? ' — ' + m.specification : ''}`, unitOfMeasure: m.uom || 'Nos', unitRate: m.rate || 0 });
  };

  const formTax = form && form.taxCodeId && form.taxCodeId !== KEEP_TAX ? taxCodes.find(c => String(c.id) === form.taxCodeId) : null;
  const keptRate = editTarget?.items[0]?.taxPercent ?? 0;
  const formRate = form?.taxCodeId === KEEP_TAX ? keptRate : formTax?.rate ?? 0;
  const formGoods = form ? form.lines.reduce((s, l) => s + l.quantity * l.unitRate, 0) : 0;
  const formCharges = editTarget ? poBreakdown(editTarget).charges : 0;
  const formTotal = formGoods + formCharges + ((formGoods + formCharges) * formRate) / 100;

  const saveForm = async () => {
    if (!form || busy) return;
    if (!form.vendorName || !form.siteId || !form.jobCode) { toast.error('Vendor, site and job are required'); return; }
    const lines = form.lines.filter(l => l.description.trim() || l.quantity > 0);
    if (!lines.length) { toast.error('Add at least one line'); return; }
    if (lines.some(l => !l.description.trim() || !(l.quantity > 0) || l.unitRate < 0)) { toast.error('Each line needs a description and a quantity above zero'); return; }
    const short = lines.find(l => l.quantity < l.receivedQty);
    if (short) { toast.error(`${short.description}: ${short.receivedQty} already received`); return; }
    const payload: Record<string, unknown> = {
      vendorName: form.vendorName,
      siteId: Number(form.siteId),
      jobCode: form.jobCode,
      date: form.date || todayStr(),
      orderCompletionDate: form.requiredDate || null,
      billTo: form.billTo.trim() || null,
      descriptionOfWork: form.description.trim() || null,
      items: lines.map(l => ({ ...(l.id ? { id: l.id } : {}), description: l.description.trim(), unitOfMeasure: l.unitOfMeasure, quantity: l.quantity, unitRate: l.unitRate })),
    };
    if (form.taxCodeId !== KEEP_TAX) payload.taxCodeId = form.taxCodeId ? Number(form.taxCodeId) : null;
    setBusy(true);
    try {
      const r = await fetch('/api/fin/purchase-orders', {
        method: editTarget ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(editTarget ? { id: editTarget.id, ...payload } : { ...payload, status: 'Draft' }),
      });
      const j = await r.json();
      if (!j.success) { toast.error(j.error || 'Failed to save'); return; }
      toast.success(`PO ${j.data.poNo} ${editTarget ? 'updated' : 'created as Draft — send it for approval in PO Approval'}`);
      setFormOpen(false);
      await loadPOs();
    } catch { toast.error('Network error'); } finally { setBusy(false); }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeleteTarget(null);
    try {
      const r = await fetch(`/api/fin/purchase-orders?id=${target.id}`, { method: 'DELETE' });
      const j = await r.json();
      if (j.success) toast.success(`PO ${target.poNo} deleted`);
      else toast.error(j.error || 'Failed to delete');
    } catch { toast.error('Network error'); }
    await loadPOs();
  };

  /* ── print ── */
  const handlePrint = (r: Row) => {
    const win = window.open('', '_blank');
    if (!win) return;
    const esc = (s: unknown) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const num = (n: number) => (n ?? 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const fmtDate = (d: string | null) => (d ? new Date(d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—');
    const parts = poBreakdown(r);
    // Tax as recorded on the PO (from its approved tax code), never assumed.
    const showParts = parts.consistent && (parts.tax > 0 || parts.charges > 0);
    const companyName = profile.name || 'VoltCore Engineering Pvt Ltd';
    const terms = r.termsConditions ? r.termsConditions.split(/\n| • /).filter(Boolean) : profile.terms;
    const rows = r.items.map((it, i) => `<tr><td>${String(i + 1).padStart(2, '0')}</td><td><b>${esc(it.description)}</b></td><td class="r">${num(it.quantity)}</td><td>${esc(it.unitOfMeasure)}</td><td class="r">${num(it.unitRate)}</td><td class="r">${num(it.quantity * it.unitRate)}</td></tr>`).join('')
      || `<tr><td>01</td><td><b>${esc(r.descriptionOfWork || 'Goods / services as per agreement')}</b></td><td></td><td></td><td></td><td class="r">${num(parts.goods)}</td></tr>`;
    const line = (label: string, value: number) => `<div class="t"><span>${label}</span><span>₹ ${num(value)}</span></div>`;
    win.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>Purchase Order ${esc(r.poNo)}</title><style>
      *{box-sizing:border-box;margin:0;padding:0}body{font-family:'Segoe UI',Arial,sans-serif;background:#eef0f2;color:#191c1e;padding:24px}
      .sheet{max-width:800px;margin:0 auto;background:#fff;padding:36px}
      header{display:flex;justify-content:space-between;margin-bottom:28px}h1{font-size:16px;text-transform:uppercase;letter-spacing:1px;margin-bottom:8px;text-align:right}
      .co{font-size:19px;font-weight:800}.sub{font-size:10px;color:#666;max-width:300px;margin-top:2px}
      table.meta td{font-size:11px;padding:2px 0 2px 16px;text-align:right}table.meta td:last-child{font-weight:700}
      .boxes{display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-bottom:24px}.box{padding:12px;background:#f7f9fb;border:1px solid #dac2af;border-radius:4px;font-size:11px}
      .box h3{font-size:9px;text-transform:uppercase;color:#544435;margin-bottom:6px}.box b{font-size:13px}
      table.items{width:100%;border-collapse:collapse;margin-bottom:18px}table.items th{background:#eceef0;font-size:9px;text-transform:uppercase;text-align:left;padding:8px}
      table.items td{font-size:11px;padding:9px 8px;border-bottom:1px solid #eceef0}.r{text-align:right;font-family:Consolas,monospace}
      .tot{margin-left:auto;width:300px}.t{display:flex;justify-content:space-between;font-size:11px;padding:3px 0;color:#544435}
      .grand{border-top:2px solid #e8891a;margin-top:4px;padding-top:8px;font-size:16px;font-weight:700;color:#191c1e}.words{text-align:right;font-size:9px;font-style:italic;color:#544435;margin-top:4px}
      .lower{display:grid;grid-template-columns:1fr 1fr;gap:32px;margin-top:28px;font-size:10px}.lower ol{padding-left:16px;line-height:1.7;color:#544435}
      .sign{text-align:right;align-self:end}.sign div{border-top:1px solid #191c1e;padding-top:6px;display:inline-block;width:200px}
      @media print{body{background:#fff;padding:0}.sheet{padding:14mm}.no-print{display:none}}
    </style></head><body><div class="sheet">
      <header><div>${profile.logoUrl ? `<img src="${esc(profile.logoUrl)}" style="height:40px;margin-bottom:6px"/>` : ''}<div class="co">${esc(companyName)}</div>
        <div class="sub">${esc(profile.address)}${profile.gstin ? ` · GSTIN ${esc(profile.gstin)}` : ''}${profile.pan ? ` · PAN ${esc(profile.pan)}` : ''}</div></div>
        <div><h1>Purchase Order</h1><table class="meta"><tr><td>PO Number:</td><td>${esc(r.poNo)}</td></tr><tr><td>Date:</td><td>${fmtDate(r.date)}</td></tr>
        <tr><td>Site:</td><td>${esc(r.site ? `${r.site.siteCode} — ${r.site.name}` : '—')}</td></tr><tr><td>Job Code:</td><td>${esc(r.jobCode || '—')}</td></tr>
        <tr><td>Required by:</td><td>${fmtDate(r.orderCompletionDate)}</td></tr></table></div></header>
      <div class="boxes"><div class="box"><h3>Supplier</h3><b>${esc(r.vendorName)}</b><p>${esc(r.vendorAddress || 'Address on file')}</p></div>
        <div class="box"><h3>Deliver to</h3><b>${esc(r.site?.name || '')}</b><p>${esc(r.billTo || r.site?.location || '')}</p></div></div>
      <table class="items"><thead><tr><th>#</th><th>Description</th><th class="r">Qty</th><th>UOM</th><th class="r">Rate (₹)</th><th class="r">Amount (₹)</th></tr></thead><tbody>${rows}</tbody></table>
      <div class="tot">${showParts ? line('Subtotal:', parts.goods) + (parts.charges ? line('Freight &amp; other charges:', parts.charges) : '') + (parts.tax ? line(`GST (${parts.gstRate}%):`, parts.tax) : '') : ''}
        <div class="t grand"><span>Grand Total:</span><span>₹ ${num(parts.total)}</span></div><div class="words">Rupees ${numToWords(parts.total)}</div></div>
      <div class="lower"><div><b>TERMS &amp; CONDITIONS</b><ol>${terms.map(t => `<li>${esc(t)}</li>`).join('')}</ol></div>
        <div class="sign"><div><b>${esc(profile.signatoryLabel)}</b><br/>${esc(companyName)}</div></div></div>
      <p style="margin-top:20px;font-size:9px;color:#666">Document ${esc(r.poNo)} · Status ${esc(r.status)} · computer-generated</p>
    </div><div class="no-print" style="text-align:center;margin:18px"><button onclick="window.print()" style="padding:8px 20px;background:#e8891a;color:#fff;border:0;border-radius:6px;font-weight:600;cursor:pointer">Print / Save PDF</button></div></body></html>`);
    win.document.close();
  };

  if (loading) return <div className="flex items-center justify-center h-64"><Loader2 className="animate-spin text-[#f5a623]" size={24} /></div>;

  const sel = 'bg-[#0f1318] border border-[#252e3a] rounded-lg px-2.5 py-1.5 text-[11px] text-[#e2e8f0] focus:border-[#f5a623] focus:outline-none';
  const inp = 'vc-input text-[12px]';
  const lbl = 'block text-[10px] font-semibold text-[#8899aa] uppercase mb-1';
  const formJobs = form ? jobs.filter(j => !form.siteId || j.siteId === Number(form.siteId)) : [];
  const vendorOptions = optionsWith(form?.vendorName ? [form.vendorName] : []);

  return (
    <div className="space-y-4 p-6">
      <div className="vc-panel">
        <div className="vc-panel-header">
          <FileText size={15} className="text-[#f5a623]" />
          <span className="text-[12px] font-semibold text-[#e2e8f0]" style={{ fontFamily: "'Barlow Condensed', sans-serif" }}>Purchase Order Register</span>
          <span className="vc-badge bg-[#252e3a] text-[#8899aa] ml-auto">{filtered.length}</span>
          <div className="ml-2"><SearchInput value={searchText} onChange={setSearchText} placeholder="Search PO, vendor, job..." /></div>
          {isAdmin && <button onClick={openCreate} className="vc-btn-primary ml-2 flex items-center gap-1.5"><Plus size={13} /> New PO</button>}
        </div>
        <div className="px-3 py-2 flex flex-wrap items-center gap-2 border-b border-[#252e3a]">
          <select value={siteFilter} onChange={e => setSiteFilter(e.target.value)} className={sel}><option value="All">All Sites</option>{siteNames.map(s => <option key={s} value={s}>{s}</option>)}</select>
          <select value={vendorFilter} onChange={e => setVendorFilter(e.target.value)} className={sel}><option value="All">All Vendors</option>{vendorNames.map(v => <option key={v} value={v}>{v}</option>)}</select>
          <select value={statusFilter} onChange={e => setStatusFilter(e.target.value)} className={sel}><option value="All">All Status</option>{statuses.map(s => <option key={s} value={s}>{s}</option>)}</select>
          <label className="flex items-center gap-1.5 text-[11px] text-[#8899aa] cursor-pointer select-none ml-1">
            <input type="checkbox" checked={overdueOnly} onChange={e => setOverdueOnly(e.target.checked)} className="accent-[#ff3d3d] w-3 h-3" /> Overdue Deliveries Only
          </label>
        </div>
        <div className="overflow-x-auto"><div className="max-h-[520px] overflow-y-auto">
          <table className="w-full min-w-max text-[11px]">
            <thead className="sticky top-0 z-10"><tr className="bg-[#0f1318]">
              <th className="text-left py-2 px-3 text-[#5a6878] font-semibold uppercase tracking-wider text-[9px] whitespace-nowrap">PO#</th>
              {FILTER_COLS.map(([key, label]) => (
                <th key={key} className="text-left py-2 px-3 text-[#5a6878] font-semibold uppercase tracking-wider text-[9px] whitespace-nowrap">
                  <button
                    type="button"
                    onClick={e => openColFilter(key, e)}
                    className={`inline-flex items-center gap-1 uppercase tracking-wider transition-colors hover:text-[#f5a623] ${colActive(key) ? 'text-[#f5a623]' : ''}`}
                    title={`Filter by ${label}`}
                  >
                    {label}
                    <Filter size={9} className={colActive(key) ? '' : 'opacity-40'} />
                  </button>
                </th>
              ))}
              <th className="text-left py-2 px-3 text-[#5a6878] font-semibold uppercase tracking-wider text-[9px] whitespace-nowrap"></th>
            </tr></thead>
            <tbody className="divide-y divide-[#1a2028]">
              {tc.pageItems.map(r => (
                <tr key={r.id} className="hover:bg-[#141920]">
                  <td className="py-2.5 px-3"><button onClick={() => { setDetailId(r.id); setLinkBillId(''); }} className="text-[#f5a623] font-mono hover:underline">{r.poNo}</button></td>
                  <td className="py-2.5 px-3 text-[#e2e8f0] whitespace-nowrap">{r.vendorName}</td>
                  <td className="py-2.5 px-3 text-[#8899aa] whitespace-nowrap">{r.site?.siteCode || '—'}</td>
                  <td className="py-2.5 px-3 text-[#8899aa] font-mono">{r.jobCode || '—'}</td>
                  <td className="py-2.5 px-3 text-[#e2e8f0] font-mono whitespace-nowrap">{inr(r.totalAmount)}</td>
                  <td className={`py-2.5 px-3 font-mono whitespace-nowrap ${r.overdue ? 'text-[#ff3d3d]' : 'text-[#8899aa]'}`}>{day(r.orderCompletionDate) || '—'}{r.overdue ? ` (${r.overdueDays}d late)` : ''}</td>
                  <td className="py-2.5 px-3 text-[#8899aa]">{r.items.length}</td>
                  <td className={`py-2.5 px-3 whitespace-nowrap ${RECEIPT_STYLE[r.receipt]}`}>{r.receipt}{r.storeGrns.length ? ` · ${r.storeGrns.length} GRN` : ''}</td>
                  <td className="py-2.5 px-3 whitespace-nowrap"><span className={`vc-badge ${MATCH_STYLE[r.match]}`}>{r.match}</span></td>
                  <td className="py-2.5 px-3 whitespace-nowrap"><span className="vc-badge bg-[#252e3a] text-[#e2e8f0]">{r.status}</span></td>
                  <td className="py-2.5 px-3"><div className="flex gap-1">
                    <button title="Print" onClick={() => handlePrint(r)} className="p-1 rounded text-[#5a6878] hover:text-[#f5a623] hover:bg-[#f5a623]/10"><Printer size={13} /></button>
                    {isAdmin && <button title="Edit" onClick={() => openEdit(r)} className="p-1 rounded text-[#5a6878] hover:text-[#00d4ff] hover:bg-[#00d4ff]/10"><Pencil size={13} /></button>}
                    {isAdmin && <button title="Delete" onClick={() => setDeleteTarget(r)} className="p-1 rounded text-[#5a6878] hover:text-[#ff3d3d] hover:bg-[#ff3d3d]/10"><Trash2 size={13} /></button>}
                  </div></td>
                </tr>
              ))}
              {tc.pageItems.length === 0 && <tr><td colSpan={11} className="py-8 text-center text-[#5a6878]">No purchase orders match the current filters</td></tr>}
            </tbody>
          </table>
        </div>
        <PaginationBar page={tc.page} totalPages={tc.totalPages} pageSize={tc.pageSize} setPage={tc.setPage} setPageSize={tc.setPageSize} from={tc.from} to={tc.to} total={tc.total} /></div>
      </div>

      {/* ── Detail: lines, receipts, invoice matching ── */}
      <Dialog open={!!detail} onOpenChange={o => { if (!o) setDetailId(null); }}>
        <DialogContent aria-describedby={undefined} className="bg-[#161c24] border-[#252e3a] text-[#e2e8f0] sm:max-w-4xl max-h-[90vh] overflow-y-auto">
          <DialogHeader><DialogTitle>{detail?.poNo} — {detail?.vendorName}</DialogTitle></DialogHeader>
          {detail && (
            <div className="space-y-5 text-[11px]">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                {[['Site', detail.site ? `${detail.site.siteCode} — ${detail.site.name}` : '—'], ['Job', detail.jobCode || '—'], ['Status', detail.status],
                  ['Required by', day(detail.orderCompletionDate) || '—'], ['Order date', day(detail.date)], ['Total', inr(detail.totalAmount)],
                  ['Receipt', detail.receipt], ['Deliver to', detail.billTo || detail.site?.location || '—']].map(([k, v]) => (
                  <div key={k}><div className={lbl}>{k}</div><div className="text-[#e2e8f0]">{v}</div></div>
                ))}
              </div>

              <div>
                <div className="flex items-center justify-between mb-2">
                  <span className="text-[12px] font-semibold">Lines and receipts</span>
                  <button onClick={() => recordReceipt(detail)} disabled={detail.receipt === 'Full'} className="vc-btn-primary flex items-center gap-1.5 text-[11px] disabled:opacity-40"><PackageCheck size={13} /> Record receipt (GRN)</button>
                </div>
                <table className="w-full"><thead><tr className="text-[#5a6878] text-[9px] uppercase">
                  <th className="text-left py-1">Item</th><th className="text-right">Ordered</th><th className="text-right">Received</th><th className="text-right">Balance</th><th className="text-right">Rate</th><th className="text-right">Amount</th>
                </tr></thead><tbody className="divide-y divide-[#1a2028]">
                  {detail.items.map(l => (
                    <tr key={l.id}><td className="py-1.5">{l.description}</td><td className="text-right font-mono">{l.quantity} {l.unitOfMeasure}</td>
                      <td className={`text-right font-mono ${l.receivedQty >= l.quantity ? 'text-[#00e676]' : l.receivedQty > 0 ? 'text-[#f5a623]' : ''}`}>{l.receivedQty}</td>
                      <td className="text-right font-mono">{Math.max(0, l.quantity - l.receivedQty)}</td><td className="text-right font-mono">{inr(l.unitRate)}</td><td className="text-right font-mono">{inr(l.quantity * l.unitRate)}</td></tr>
                  ))}
                  {!detail.items.length && <tr><td colSpan={6} className="py-3 text-center text-[#5a6878]">This PO has no lines, so receipts cannot be recorded against it.{isAdmin ? ' Edit it to add lines.' : ''}</td></tr>}
                </tbody></table>
                <div className="mt-2 text-[#8899aa]">Goods receipts: {detail.storeGrns.length
                  ? detail.storeGrns.map(g => `${g.grnNo} (${day(g.grnDate)}, ${g.status})`).join(' · ')
                  : 'none yet'}. Received quantities count from GRNs only — record a receipt to add one.</div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-2">
                  <span className="text-[12px] font-semibold">Invoice matching</span>
                  <span className={`vc-badge ${MATCH_STYLE[detail.match]}`}>{detail.match} · billed {inr(detail.billed)} of {inr(detail.expected)} received (before GST)</span>
                </div>
                <table className="w-full"><thead><tr className="text-[#5a6878] text-[9px] uppercase">
                  <th className="text-left py-1">Bill</th><th className="text-left">Date</th><th className="text-left">Status</th><th className="text-right">Amount</th><th className="text-right">With GST</th><th></th>
                </tr></thead><tbody className="divide-y divide-[#1a2028]">
                  {detail.accountsPayables.map(b => (
                    <tr key={b.id} className={UNBILLED_STATUSES.includes(b.status) ? 'text-[#5a6878]' : ''}>
                      <td className="py-1.5 font-mono">{b.billNo}</td><td>{day(b.billDate) || '—'}</td><td>{b.status}{UNBILLED_STATUSES.includes(b.status) ? ' (not counted)' : ''}</td>
                      <td className="text-right font-mono">{inr(b.amount)}</td><td className="text-right font-mono">{inr(b.totalAmount)}</td>
                      <td className="text-right"><button title="Unlink from this PO" disabled={busy} onClick={() => setBillPo(b.id, null)} className="p-1 rounded text-[#5a6878] hover:text-[#ff3d3d]"><Unlink size={12} /></button></td>
                    </tr>
                  ))}
                  {!detail.accountsPayables.length && <tr><td colSpan={6} className="py-3 text-center text-[#5a6878]">No bills against this PO yet</td></tr>}
                </tbody></table>
                <div className="flex items-center gap-2 mt-2">
                  <select value={linkBillId} onChange={e => setLinkBillId(e.target.value)} className={`${sel} flex-1`}>
                    <option value="">{linkable.length ? `Match a ${detail.vendorName} bill to this PO…` : `No unmatched bills from ${detail.vendorName}`}</option>
                    {linkable.map(b => <option key={b.id} value={b.id}>{b.billNo} · {b.status} · {inr(b.amount)}</option>)}
                  </select>
                  <button disabled={!linkBillId || busy} onClick={() => setBillPo(Number(linkBillId), detail.id)} className="vc-btn-ghost flex items-center gap-1.5 text-[11px] disabled:opacity-40"><Link2 size={12} /> Match</button>
                </div>
              </div>
            </div>
          )}
          <DialogFooter>
            {detail && <button onClick={() => handlePrint(detail)} className="vc-btn-ghost flex items-center gap-1.5"><Printer size={13} /> Print</button>}
            <button onClick={() => setDetailId(null)} className="vc-btn-ghost">Close</button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Create / edit (Admin) ── */}
      <Dialog open={formOpen} onOpenChange={setFormOpen}>
        <DialogContent className="bg-[#161c24] border-[#252e3a] text-[#e2e8f0] sm:max-w-4xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editTarget ? `Edit ${editTarget.poNo}` : 'New Purchase Order'}</DialogTitle>
            <DialogDescription className="text-[#5a6878] text-[11px]">{editTarget ? `Status ${editTarget.status}. Lines already received cannot go below the received quantity.` : 'Saved as Draft with a generated PO number; send it for approval in PO Approval.'}</DialogDescription>
          </DialogHeader>
          {form && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                <div><label className={lbl}>Vendor *</label><select value={form.vendorName} onChange={e => patchForm({ vendorName: e.target.value })} className={inp}><option value="">Select contractor…</option>{vendorOptions.map(v => <option key={v.value} value={v.value}>{v.label}</option>)}</select></div>
                <div><label className={lbl}>Site *</label><select value={form.siteId} onChange={e => { const s = sites.find(x => String(x.id) === e.target.value); patchForm({ siteId: e.target.value, jobCode: '', billTo: form.billTo || s?.location || '' }); }} className={inp}><option value="">Select site…</option>{sites.map(s => <option key={s.id} value={s.id}>{s.siteCode} — {s.name}</option>)}</select></div>
                <div><label className={lbl}>Job *</label><select value={form.jobCode} onChange={e => patchForm({ jobCode: e.target.value })} className={inp}><option value="">Select job…</option>{form.jobCode && !formJobs.some(j => j.jobCode === form.jobCode) && <option value={form.jobCode}>{form.jobCode}</option>}{formJobs.map(j => <option key={j.id} value={j.jobCode}>{j.jobCode}{j.description ? ` — ${j.description}` : ''}</option>)}</select></div>
                <div><label className={lbl}>Order date</label><input type="date" value={form.date} onChange={e => patchForm({ date: e.target.value })} className={inp} /></div>
                <div><label className={lbl}>Required by</label><input type="date" value={form.requiredDate} onChange={e => patchForm({ requiredDate: e.target.value })} className={inp} /></div>
                <div><label className={lbl}>GST tax code</label>
                  <select value={form.taxCodeId} onChange={e => patchForm({ taxCodeId: e.target.value })} className={inp}>
                    {editTarget && <option value={KEEP_TAX}>Keep current GST ({keptRate}%)</option>}
                    <option value="">No GST</option>
                    {taxCodes.map(c => <option key={c.id} value={c.id}>{c.code} ({c.rate}%)</option>)}
                  </select>
                  {taxCodes.length === 0 && <div className="text-[10px] text-[#f5a623] mt-1">No approved tax codes yet — approve one in Finance to charge GST.</div>}
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div><label className={lbl}>Delivery address</label><input value={form.billTo} onChange={e => patchForm({ billTo: e.target.value })} className={inp} /></div>
                <div><label className={lbl}>Description of work</label><input value={form.description} onChange={e => patchForm({ description: e.target.value })} className={inp} /></div>
              </div>

              <table className="w-full text-[11px]"><thead><tr className="text-[#5a6878] text-[9px] uppercase">
                <th className="text-left py-1 w-[110px]">Category</th><th className="text-left">Item / description</th><th className="w-[80px] text-right">Qty</th><th className="w-[80px]">Unit</th><th className="w-[100px] text-right">Rate (₹)</th><th className="w-[100px] text-right">Amount</th><th className="w-6"></th>
              </tr></thead><tbody>
                {form.lines.map(l => (
                  <tr key={l.key}>
                    <td className="py-1 pr-1"><select value={l.categoryId} onChange={e => patchLine(l.key, { categoryId: e.target.value })} className={`${inp} py-1`}><option value="">All</option>{categories.map(c => <option key={c.id} value={c.id}>{c.code}</option>)}</select></td>
                    <td className="pr-1"><div className="flex gap-1">
                      <select value="" onChange={e => pickItem(l.key, e.target.value)} className={`${inp} py-1 w-[34%]`} title="Pick from Item Setup"><option value="">Pick item…</option>{items.filter(m => !l.categoryId || String(m.categoryId) === l.categoryId).map(m => <option key={m.id} value={m.id}>{m.itemCode} {m.name}</option>)}</select>
                      <input value={l.description} onChange={e => patchLine(l.key, { description: e.target.value })} placeholder="Description" className={`${inp} py-1 flex-1`} />
                    </div>{l.receivedQty > 0 && <div className="text-[9px] text-[#f5a623]">{l.receivedQty} received</div>}</td>
                    <td className="pr-1"><input type="number" min={0} step="any" value={l.quantity || ''} onChange={e => patchLine(l.key, { quantity: Math.max(0, Number(e.target.value)) })} className={`${inp} py-1 text-right`} /></td>
                    <td className="pr-1"><select value={l.unitOfMeasure} onChange={e => patchLine(l.key, { unitOfMeasure: e.target.value })} className={`${inp} py-1`}>{[...new Set([l.unitOfMeasure, ...UOMS])].map(u => <option key={u} value={u}>{u}</option>)}</select></td>
                    <td className="pr-1"><input type="number" min={0} step="any" value={l.unitRate || ''} onChange={e => patchLine(l.key, { unitRate: Math.max(0, Number(e.target.value)) })} className={`${inp} py-1 text-right`} /></td>
                    <td className="text-right font-mono">{inr(l.quantity * l.unitRate)}</td>
                    <td className="text-center">{form.lines.length > 1 && l.receivedQty === 0 && <button onClick={() => patchForm({ lines: form.lines.filter(x => x.key !== l.key) })} className="text-[#ff3d3d]"><X size={12} /></button>}</td>
                  </tr>
                ))}
              </tbody></table>
              <div className="flex items-start justify-between">
                <button onClick={() => patchForm({ lines: [...form.lines, blankLine(Math.max(...form.lines.map(x => x.key)) + 1)] })} className="text-[11px] text-[#f5a623] hover:underline flex items-center gap-1"><Plus size={11} /> Add line</button>
                <div className="w-[260px] text-[11px] space-y-1">
                  <div className="flex justify-between"><span className="text-[#8899aa]">Lines</span><span className="font-mono">{inr(formGoods)}</span></div>
                  {formCharges > 0 && <div className="flex justify-between"><span className="text-[#8899aa]">Freight &amp; other charges</span><span className="font-mono">{inr(formCharges)}</span></div>}
                  <div className="flex justify-between"><span className="text-[#8899aa]">GST ({formRate}%)</span><span className="font-mono">{inr(formTotal - formGoods - formCharges)}</span></div>
                  <div className="flex justify-between border-t border-[#252e3a] pt-1 font-bold"><span>Total</span><span className="font-mono">{inr(formTotal)}</span></div>
                </div>
              </div>
            </div>
          )}
          <DialogFooter>
            <button onClick={() => setFormOpen(false)} className="vc-btn-ghost">Cancel</button>
            <button onClick={saveForm} disabled={busy} className="vc-btn-primary flex items-center gap-1.5 disabled:opacity-50">{busy ? <Loader2 size={13} className="animate-spin" /> : <FileText size={13} />} {editTarget ? 'Save changes' : 'Create PO'}</button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!deleteTarget} onOpenChange={o => { if (!o) setDeleteTarget(null); }}>
        <AlertDialogContent className="bg-[#161c24] border-[#252e3a] text-[#e2e8f0]">
          <AlertDialogHeader>
            <AlertDialogTitle className="text-[#ff3d3d]">Delete Purchase Order</AlertDialogTitle>
            <AlertDialogDescription className="text-[#8899aa]">Delete <strong className="text-[#f5a623]">{deleteTarget?.poNo}</strong> for <strong className="text-[#e2e8f0]">{deleteTarget?.vendorName}</strong>? A PO with receipts or bills cannot be deleted.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="vc-btn-ghost">Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={confirmDelete} className="bg-[#ff3d3d] hover:bg-[#cc2020] text-white rounded-lg">Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {openCol && createPortal(
        <>
          <div className="fixed inset-0 z-[90]" onClick={() => setOpenCol(null)} />
          <div
            className="fixed z-[100] w-[240px] max-h-[300px] overflow-y-auto bg-[#161c24] border border-[#252e3a] rounded-lg dark-shadow-lg p-2 text-[11px] text-[#e2e8f0]"
            style={{ top: openCol.bottom + 4, left: openCol.left }}
          >
            <div className="flex items-center justify-between px-1 pb-1.5 border-b border-[#252e3a] mb-1.5">
              <span className="text-[9px] uppercase tracking-wider text-[#5a6878]">{COL_LABELS[openCol.key]}</span>
              <button onClick={() => clearCol(openCol.key)} className="text-[10px] text-[#f5a623] hover:underline">Clear</button>
            </div>
            {CATEGORICAL_COLS.includes(openCol.key) ? (
              <div className="space-y-0.5">
                {distinctValues(openCol.key).map(v => (
                  <label key={v} className="flex items-center gap-2 px-1 py-1 rounded hover:bg-[#1a2028] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={(colFilters[openCol.key] || []).includes(v)}
                      onChange={() => toggleColVal(openCol.key, v)}
                      className="accent-[#f5a623] w-3 h-3"
                    />
                    <span className="truncate">{v}</span>
                  </label>
                ))}
                {distinctValues(openCol.key).length === 0 && <div className="px-1 py-2 text-[#5a6878]">No values</div>}
              </div>
            ) : (
              <input
                autoFocus
                value={colTextFilters[openCol.key] || ''}
                onChange={e => setColTextFilter(openCol.key, e.target.value)}
                placeholder="Filter…"
                className="vc-input text-[11px]"
              />
            )}
          </div>
        </>,
        document.body,
      )}
    </div>
  );
}
