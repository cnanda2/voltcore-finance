'use client';

import { useState, useEffect, useCallback, useMemo } from 'react';
import { ArrowDownCircle, Plus, Pencil, Trash2, Loader2, Send, Save, CircleDot, FileText, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { getCurrentUserEmail } from '@/lib/current-user';
import {
  AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle,
  AlertDialogDescription, AlertDialogFooter, AlertDialogAction, AlertDialogCancel,
} from '@/components/ui/alert-dialog';
import { useERPStore } from '@/store/erp-store';
import { useTableControls, PaginationBar, SortableTh } from './_table-controls';
import { ExportButton, type ExportColumn } from './_import-export';
import ImportWizard, { type ImportField } from './_import-wizard';
import { FormField, SearchableSelect, DatalistField, useFormValidation, required } from './_form-controls';
import { FilterBar, FilterSelect, type ListFilters } from './_list-filter-bar';
import { StatusBadge } from './_status-badge';

interface ARRecord {
  id: number; invoiceNo: string; client: string; clientCode: string | null;
  invoiceRef?: string | null; description: string | null; amount: number; tax: number; totalAmount: number;
  taxCodeId?: number | null; cgstAmount?: number; sgstAmount?: number; igstAmount?: number; cessAmount?: number;
  invoiceDate?: string | null; dueDate: string; receivedDate: string | null; status: string;
  receivedAmount: number; tdsAmount: number; deductionType: string | null; otherDeduction: number;
  siteId: number | null; partyId: number | null; jobCode: string | null;
  poNo: string | null; costCenter: string | null; department: string | null; projectManager: string | null;
  site?: { name: string; siteCode: string } | null;
  workOrderNo?: string | null; workOrder?: { workOrderNo: string; customerId: number; siteId: number; jobCode: string } | null;
}

interface LineItem { id: number; description: string; glAccount: string; quantity: number; unitPrice: number; }
interface SiteRef { id: number; name: string; siteCode: string; }
interface PartyRef { id: number; name: string; partyType?: string; }
interface JobRef { id: number; jobCode: string; description: string | null; siteId: number | null; siteName: string; }
interface TaxCodeOption { id: number; code: string; description: string; cgstRate: number; sgstRate: number; igstRate: number; cessRate: number; status: string; }
interface WorkOrderRef { id: number; workOrderNo: string; customerId: number; siteId: number; jobCode: string; customer: { name: string }; }

interface FormData {
  invoiceNo: string; client: string; clientCode: string; invoiceRef: string;
  description: string; invoiceDate: string; dueDate: string; totalAmount: number; status: string; taxCodeId: string;
  receivedAmount: number; tdsAmount: number; deductionType: string; otherDeduction: number;
  siteId: string; partyId: string; jobCode: string;
  poNo: string; workOrderNo: string; costCenter: string; department: string; projectManager: string;
}

const DEDUCTION_OPTIONS = ['Retention', 'Liquidated Damages', 'Advance Recovery', 'Discount', 'Freight', 'Other'];

const AR_COLUMNS: ExportColumn<ARRecord>[] = [
  { header: 'Invoice No', accessor: 'invoiceNo' },
  { header: 'Client', accessor: 'client' },
  { header: 'Client Code', accessor: 'clientCode' },
  { header: 'Invoice Ref', accessor: 'invoiceRef' },
  { header: 'Description', accessor: 'description' },
  { header: 'Site Code', accessor: (r) => r.site?.siteCode ?? '' },
  { header: 'Job Code', accessor: 'jobCode' },
  { header: 'Customer Work Order', accessor: (r) => r.workOrder?.workOrderNo || r.workOrderNo || '' },
  { header: 'Legacy PO Ref', accessor: 'poNo' },
  { header: 'Cost Center', accessor: 'costCenter' },
  { header: 'Department', accessor: 'department' },
  { header: 'Project Manager', accessor: 'projectManager' },
  { header: 'Amount', accessor: 'amount' },
  { header: 'Tax', accessor: 'tax' },
  { header: 'Total Amount', accessor: 'totalAmount' },
  { header: 'Received Amount', accessor: 'receivedAmount' },
  { header: 'TDS Amount', accessor: 'tdsAmount' },
  { header: 'Deduction Type', accessor: 'deductionType' },
  { header: 'Other Deduction', accessor: 'otherDeduction' },
  { header: 'Due Date', accessor: (r) => r.dueDate?.split('T')[0] ?? '' },
  { header: 'Received Date', accessor: (r) => r.receivedDate?.split('T')[0] ?? '' },
  { header: 'Status', accessor: 'status' },
];

const AR_IMPORT_FIELDS: ImportField[] = [
  { key: 'invoiceNo', label: 'Invoice No', required: true },
  { key: 'client', label: 'Client', required: true },
  { key: 'clientCode', label: 'Client Code' },
  { key: 'invoiceRef', label: 'Invoice Ref' },
  { key: 'description', label: 'Description' },
  { key: 'siteCode', label: 'Site Code', required: true },
  { key: 'jobCode', label: 'Job Code', required: true },
  { key: 'workOrderNo', label: 'Customer Work Order No' },
  { key: 'poNo', label: 'Legacy PO Reference' },
  { key: 'costCenter', label: 'Cost Center' },
  { key: 'department', label: 'Department' },
  { key: 'projectManager', label: 'Project Manager' },
  { key: 'amount', label: 'Amount', type: 'number' },
  { key: 'tax', label: 'Tax', type: 'number' },
  { key: 'totalAmount', label: 'Total Amount', type: 'number' },
  { key: 'receivedAmount', label: 'Received Amount', type: 'number' },
  { key: 'tdsAmount', label: 'TDS Amount', type: 'number' },
  { key: 'deductionType', label: 'Deduction Type' },
  { key: 'otherDeduction', label: 'Other Deduction', type: 'number' },
  { key: 'dueDate', label: 'Due Date', required: true, type: 'date' },
  { key: 'status', label: 'Status' },
];
const AR_SAMPLE_ROW = { invoiceNo: 'AR/2024-25/001', client: 'NTPC Ltd', clientCode: 'NTPC-001', invoiceRef: 'REF-001', description: 'Electrical panel installation', siteCode: 'SIT-001', jobCode: 'JOB-2026-001', workOrderNo: 'WO/2026/0001', costCenter: 'CC-SIT-001', department: 'Projects', projectManager: 'R. Sharma', amount: 4500000, tax: 810000, totalAmount: 5310000, receivedAmount: 6000000, tdsAmount: 100000, deductionType: 'Retention', otherDeduction: 50000, dueDate: '2025-02-15', status: 'Partially Received' };

const EMPTY_FORM: FormData = { invoiceNo: '', client: '', clientCode: '', invoiceRef: '', description: '', invoiceDate: new Date().toISOString().slice(0, 10), dueDate: '', totalAmount: 0, status: 'Pending', taxCodeId: '', receivedAmount: 0, tdsAmount: 0, deductionType: '', otherDeduction: 0, siteId: '', partyId: '', jobCode: '', poNo: 'NA', workOrderNo: '', costCenter: '', department: '', projectManager: '' };
const NEW_LINE = (): LineItem => ({ id: Date.now() + Math.random(), description: '', glAccount: '', quantity: 1, unitPrice: 0 });

export default function AccountsReceivable() {
  const [records, setRecords] = useState<ARRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState<'list' | 'form'>('list');
  const [editTarget, setEditTarget] = useState<ARRecord | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<ARRecord | null>(null);
  const [form, setForm] = useState<FormData>(EMPTY_FORM);
  const [lines, setLines] = useState<LineItem[]>([{ id: 1, description: '', glAccount: '', quantity: 1, unitPrice: 0 }]);
  const [submitting, setSubmitting] = useState(false);
  const [statusFilter, setStatusFilter] = useState('all');
  const [filters, setFilters] = useState<ListFilters>({});
  const [reportTab, setReportTab] = useState<'invoices' | 'outstanding' | 'ageing'>('invoices');
  const [importOpen, setImportOpen] = useState(false);
  const [sites, setSites] = useState<SiteRef[]>([]);
  const [parties, setParties] = useState<PartyRef[]>([]);
  const [jobs, setJobs] = useState<JobRef[]>([]);
  const [taxCodes, setTaxCodes] = useState<TaxCodeOption[]>([]);
  const [workOrders, setWorkOrders] = useState<WorkOrderRef[]>([]);
  const { triggerCreate } = useERPStore();

  useEffect(() => {
    fetch('/api/fin/sites').then(r => r.json()).then(j => { if (j.success) setSites(j.data); }).catch(() => {});
    fetch('/api/fin/parties').then(r => r.json()).then(j => { if (j.success) setParties(j.data.filter((party: PartyRef) => party.partyType === 'Customer')); }).catch(() => {});
    fetch('/api/fin/jobs').then(r => r.json()).then(j => { if (j.success) setJobs(j.data.map((x: any) => ({ id: x.id, jobCode: x.jobCode, description: x.description ?? null, siteId: x.siteId ?? null, siteName: x.site?.name ?? '' }))); }).catch(() => {});
    fetch('/api/fin/work-orders').then(r => r.json()).then(j => {
      if (j.success && Array.isArray(j.data)) setWorkOrders(j.data);
      else toast.error(j.error || 'Failed to load customer Work Orders');
    }).catch(() => toast.error('Failed to load customer Work Orders'));
    fetch('/api/fin/tax-codes', { headers: { 'x-actor-email': getCurrentUserEmail() } }).then(r => r.json()).then(j => {
      if (j.success && Array.isArray(j.data)) setTaxCodes(j.data.filter((code: TaxCodeOption) => code.status === 'Approved'));
      else toast.error(j.error || 'Failed to load approved GST tax codes');
    }).catch(() => toast.error('Failed to load approved GST tax codes'));
  }, []);

  const statuses = useMemo(() => [...new Set(records.map(r => r.status).filter(Boolean))], [records]);
  const setFilter = (key: keyof ListFilters, value: string) => setFilters((p) => ({ ...p, [key]: value }));
  // Dropdown filters hold exact master values, so match exactly — a substring
  // match made "SITE-1" also return SITE-10, SITE-11, …
  const dimFiltered = useMemo(() => {
    const eq = (a: string | null | undefined, b: string) => (a || '').trim().toLowerCase() === b.trim().toLowerCase();
    let rows = records;
    if (filters.site) rows = rows.filter(r => eq(r.site?.siteCode, filters.site!));
    if (filters.jobCode) rows = rows.filter(r => eq(r.jobCode, filters.jobCode!));
    if (filters.poNo) rows = rows.filter(r => eq(r.poNo, filters.poNo!));
    if (filters.costCenter) rows = rows.filter(r => eq(r.costCenter, filters.costCenter!));
    if (filters.department) rows = rows.filter(r => eq(r.department, filters.department!));
    return rows;
  }, [records, filters]);
  const statusFiltered = useMemo(
    () => statusFilter === 'all' ? dimFiltered : dimFiltered.filter(r => r.status === statusFilter),
    [dimFiltered, statusFilter]
  );
  const filterOptions = useMemo(() => {
    const uniq = (vals: (string | null | undefined)[]) => [...new Set(vals.map(v => (v || '').trim()).filter(v => v && v !== 'NA'))].sort();
    const site = sites.find(x => x.siteCode === filters.site);
    return {
      sites: sites.map(x => ({ value: x.siteCode, label: x.siteCode, sublabel: x.name })),
      // Only jobs of the chosen site, so the two filters can't contradict each other.
      jobs: jobs.filter(j => !site || j.siteId === site.id).map(j => ({ value: j.jobCode, label: j.jobCode, sublabel: j.siteName || j.description || '' })),
      poNos: uniq(records.map(r => r.poNo)).map(v => ({ value: v, label: v })),
      costCenters: uniq(records.map(r => r.costCenter)),
      departments: uniq(records.map(r => r.department)),
    };
  }, [sites, jobs, records, filters.site]);
  const setSiteFilter = (key: keyof ListFilters, value: string) => {
    if (key !== 'site') return setFilter(key, value);
    const site = sites.find(x => x.siteCode === value);
    const job = jobs.find(j => j.jobCode === filters.jobCode);
    setFilters(p => ({ ...p, site: value, jobCode: site && job && job.siteId !== site.id ? '' : p.jobCode }));
  };
  const tc = useTableControls(statusFiltered, (r) => `${r.invoiceNo} ${r.client} ${r.clientCode ?? ''} ${r.description ?? ''} ${r.status}`);

  const fetchData = useCallback(async () => {
    try {
      setLoading(true);
      const res = await fetch('/api/accounts-receivable');
      const json = await res.json();
      if (!res.ok || !json.success || !Array.isArray(json.data)) throw new Error(json.error || 'Failed to load Accounts Receivable');
      setRecords(json.data);
    } catch (error) {
      setRecords([]);
      toast.error(error instanceof Error ? error.message : 'Failed to load Accounts Receivable');
    }
    finally { setLoading(false); }
  }, []);

  useEffect(() => { fetchData(); }, [fetchData]);

  const { errors: formErrors, validate: validateForm, clearError, setErrors: setFormErrors } = useFormValidation<FormData>({
    invoiceNo: () => undefined, // generated by the server on save
    client: required('Client'),
    dueDate: required('Due Date'),
    siteId: required('Site Code'),
    jobCode: required('Job Code'),
    workOrderNo: (value) => (!editTarget && !value) ? 'Customer Work Order is required' : undefined,
  });
  const setField = <K extends keyof FormData>(key: K, value: FormData[K]) => { setForm(p => ({ ...p, [key]: value })); clearError(key); };

  const pickJob = (code: string) => {
    const job = jobs.find(j => j.jobCode === code);
    setForm(p => ({ ...p, jobCode: code, siteId: job?.siteId ? String(job.siteId) : p.siteId }));
    if (code) clearError('jobCode');
  };

  const openCreate = useCallback(() => { setEditTarget(null); setForm({ ...EMPTY_FORM, invoiceNo: '' }); setFormErrors({}); setLines([{ id: 1, description: '', glAccount: '', quantity: 1, unitPrice: 0 }]); setView('form'); }, []);

  useEffect(() => { if (triggerCreate > 0) openCreate(); }, [triggerCreate, openCreate]);

  const openEdit = (r: ARRecord) => {
    setEditTarget(r);
    setForm({ invoiceNo: r.invoiceNo, client: r.client, clientCode: r.clientCode || '', invoiceRef: r.invoiceRef || '', description: r.description || '', invoiceDate: (r.invoiceDate || r.dueDate)?.split('T')[0] || '', dueDate: r.dueDate?.split('T')[0] || '', totalAmount: r.totalAmount, status: r.status, taxCodeId: r.taxCodeId ? String(r.taxCodeId) : '', receivedAmount: r.receivedAmount || 0, tdsAmount: r.tdsAmount || 0, deductionType: r.deductionType || '', otherDeduction: r.otherDeduction || 0, siteId: r.siteId ? String(r.siteId) : '', partyId: r.partyId ? String(r.partyId) : '', jobCode: r.jobCode || '', poNo: r.poNo || 'NA', workOrderNo: r.workOrder?.workOrderNo || r.workOrderNo || '', costCenter: r.costCenter || '', department: r.department || '', projectManager: r.projectManager || '' });
    setFormErrors({});
    setLines([{ id: 1, description: r.description || '', glAccount: '', quantity: 1, unitPrice: r.amount }]);
    setView('form');
  };

  const addLine = () => setLines(prev => [...prev, NEW_LINE()]);
  const removeLine = (i: number) => setLines(prev => prev.length <= 1 ? prev : prev.filter((_, idx) => idx !== i));
  const updateLine = (i: number, field: keyof LineItem, value: string | number) => setLines(prev => { const u = [...prev]; u[i] = { ...u[i], [field]: value }; return u; });
  const lineTotal = lines.reduce((s, l) => s + (l.quantity * l.unitPrice), 0);

  const subtotal = lineTotal || form.totalAmount || 0;
  const selectedTaxCode = taxCodes.find(code => String(code.id) === form.taxCodeId);
  const taxAmount = (rate: number) => Math.round((subtotal * rate / 100 + Number.EPSILON) * 100) / 100;
  const gst = selectedTaxCode
    ? taxAmount(selectedTaxCode.cgstRate) + taxAmount(selectedTaxCode.sgstRate) + taxAmount(selectedTaxCode.igstRate) + taxAmount(selectedTaxCode.cessRate)
    : 0;
  const grandTotal = subtotal + gst;

  const handleSubmit = async (status: string) => {
    if (!validateForm(form)) { toast.error('Please fix the highlighted fields'); return; }
    if ((Number(form.otherDeduction) || 0) > 0 && !form.deductionType) { toast.error('Deduction Type is required if other deduction is applied'); return; }
    setSubmitting(true);
    const amount = subtotal;
    try {
      const method = editTarget ? 'PUT' : 'POST';
      const payload = {
        invoiceNo: form.invoiceNo, client: form.client, clientCode: form.clientCode,
        invoiceRef: form.invoiceRef, description: form.description,
        amount, taxCodeId: form.taxCodeId ? Number(form.taxCodeId) : null, tax: gst, totalAmount: grandTotal, invoiceDate: form.invoiceDate ? new Date(form.invoiceDate) : null, dueDate: new Date(form.dueDate), status,
        receivedAmount: Number(form.receivedAmount) || 0,
        tdsAmount: Number(form.tdsAmount) || 0,
        deductionType: form.deductionType || null,
        otherDeduction: Number(form.otherDeduction) || 0,
        siteId: form.siteId ? Number(form.siteId) : null,
        partyId: form.partyId ? Number(form.partyId) : null,
        jobCode: form.jobCode || null,
        poNo: form.poNo || 'NA',
        workOrderNo: form.workOrderNo || null,
        costCenter: form.costCenter || null,
        department: form.department || null,
        projectManager: form.projectManager || null,
        lines: lines
          .filter(l => l.description || l.glAccount || l.unitPrice || l.quantity > 1)
          .map(l => ({ description: l.description, glAccount: l.glAccount, quantity: l.quantity, unitPrice: l.unitPrice })),
        actor: getCurrentUserEmail(),
      };
      const body = editTarget ? { id: editTarget.id, ...payload } : payload;
      const res = await fetch('/api/accounts-receivable', { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const json = await res.json();
      if (json.success) { toast.success(editTarget ? 'Invoice updated' : status === 'Pending' ? 'Saved as draft' : 'Invoice created'); setView('list'); await fetchData(); }
      else { toast.error(json.error || 'Operation failed'); }
    } catch { toast.error('Network error'); }
    finally { setSubmitting(false); }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    try {
      const res = await fetch(`/api/accounts-receivable?id=${deleteTarget.id}`, { method: 'DELETE', headers: { 'x-actor-email': getCurrentUserEmail() } });
      const json = await res.json();
      if (json.success) { toast.success('Record deleted'); setDeleteOpen(false); await fetchData(); }
      else { toast.error(json.error || 'Delete failed'); }
    } catch { toast.error('Network error'); }
  };

  const outstandingOf = (r: ARRecord) => Math.max(0, (r.totalAmount || 0) - (r.receivedAmount || 0) - (r.tdsAmount || 0) - (r.otherDeduction || 0));
  const today = new Date();
  const daysOverdue = (r: ARRecord) => { const d = new Date(r.dueDate); return Math.max(0, Math.floor((today.getTime() - d.getTime()) / 86400000)); };

  // Customer Outstanding report: group by client
  const customerOutstanding = useMemo(() => {
    const map = new Map<string, { client: string; clientCode: string | null; raised: number; received: number; deductions: number; outstanding: number; invoices: number }>();
    for (const r of dimFiltered) {
      const key = r.client || 'Unassigned';
      const entry = map.get(key) || { client: r.client, clientCode: r.clientCode, raised: 0, received: 0, deductions: 0, outstanding: 0, invoices: 0 };
      entry.raised += r.totalAmount || 0;
      entry.received += r.receivedAmount || 0;
      entry.deductions += (r.tdsAmount || 0) + (r.otherDeduction || 0);
      entry.outstanding += outstandingOf(r);
      entry.invoices += 1;
      map.set(key, entry);
    }
    return [...map.values()];
  }, [dimFiltered]);

  // Collection Ageing report: buckets 0-30 / 31-60 / 61-90 / 90+ by due date
  const ageingBuckets = useMemo(() => {
    const buckets = [
      { label: '0 - 30 Days', range: [0, 30] as const, color: '#00e676', rows: [] as { invoiceNo: string; client: string; dueDate: string; amount: number }[] },
      { label: '31 - 60 Days', range: [31, 60] as const, color: '#ffab40', rows: [] as { invoiceNo: string; client: string; dueDate: string; amount: number }[] },
      { label: '61 - 90 Days', range: [61, 90] as const, color: '#f5a623', rows: [] as { invoiceNo: string; client: string; dueDate: string; amount: number }[] },
      { label: '90+ Days', range: [91, Infinity] as const, color: '#ff3d3d', rows: [] as { invoiceNo: string; client: string; dueDate: string; amount: number }[] },
    ];
    for (const r of dimFiltered) {
      const out = outstandingOf(r);
      if (out <= 0) continue;
      const days = daysOverdue(r);
      const b = buckets.find(b => days >= b.range[0] && days <= b.range[1]);
      if (b) b.rows.push({ invoiceNo: r.invoiceNo, client: r.client, dueDate: r.dueDate?.split('T')[0] ?? '', amount: out });
    }
    return buckets;
  }, [dimFiltered]);

  if (loading) return <div className="flex items-center justify-center h-64"><Loader2 className="animate-spin text-[#f5a623]" size={24} /></div>;

  if (importOpen) {
    return (
      <ImportWizard
        title="Accounts Receivable"
        fields={AR_IMPORT_FIELDS}
        keyField="invoiceNo"
        existingKeys={new Set(records.map(r => r.invoiceNo))}
        commitEndpoint="/api/accounts-receivable/import"
        sampleRow={AR_SAMPLE_ROW}
        onClose={() => setImportOpen(false)}
        onImported={fetchData}
      />
    );
  }

  // ═══════════════════════════════════════════════════════
  // FORM VIEW — invoice-style full page (new + edit)
  // ═══════════════════════════════════════════════════════
  if (view === 'form') {
    return (
      <div className="space-y-5 p-6">
        {/* Header */}
        <div className="flex items-start justify-between">
          <div>
            <div className="text-[11px] text-[#f5a623] mb-1"><button onClick={() => setView('list')} className="hover:underline">Accounts Receivable</button><span className="text-[#5a6878]">{' > '}</span><span className="text-[#e2e8f0]">{editTarget ? `Edit ${editTarget.invoiceNo}` : 'New Invoice'}</span></div>
            <h2 className="text-[24px] font-bold text-[#e2e8f0]" style={{ fontFamily: "'Barlow Condensed', sans-serif" }}>{editTarget ? 'Edit AR Invoice' : 'Raise AR Invoice'}</h2>
            <p className="text-[11px] text-[#5a6878] mt-0.5">{editTarget ? 'Update client invoice details and line allocations.' : 'Raise a receivable invoice against a client.'}</p>
          </div>
          <div className="flex items-center gap-2">
            <button onClick={() => handleSubmit('Pending')} disabled={submitting} className="px-4 py-2 rounded-lg border border-[#f5a623] text-[#f5a623] text-[12px] font-semibold hover:bg-[#f5a623]/10 disabled:opacity-50 flex items-center gap-1.5"><Save size={13} /> Save Draft</button>
            <button onClick={() => handleSubmit(editTarget ? form.status : 'Pending')} disabled={submitting} className="px-4 py-2 rounded-lg bg-[#f5a623] text-[#0a0d12] text-[12px] font-semibold hover:bg-[#e8991a] disabled:opacity-50 flex items-center gap-1.5">{submitting ? <Loader2 size={13} className="animate-spin" /> : <Send size={13} />} {editTarget ? 'Update Invoice' : 'Submit Invoice'}</button>
          </div>
        </div>

        {/* Invoice totals */}
        <div className="grid grid-cols-3 gap-3">
          <div className="bg-[#161c24] border border-[#252e3a] rounded-xl p-4 flex items-center justify-between"><span className="text-[9px] uppercase tracking-[1.5px] text-[#5a6878] font-semibold">Subtotal</span><span className="text-[14px] font-bold text-[#e2e8f0] font-mono">&#8377;{(subtotal ?? 0).toLocaleString('en-IN')}</span></div>
          <div className="bg-[#161c24] border border-[#252e3a] rounded-xl p-4 flex items-center justify-between"><span className="text-[9px] uppercase tracking-[1.5px] text-[#5a6878] font-semibold">GST (approved code)</span><span className="text-[14px] font-bold text-[#ffab40] font-mono">&#8377;{(gst ?? 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}</span></div>
          <div className="bg-[#161c24] border border-[#252e3a] rounded-xl p-4 flex items-center justify-between"><span className="text-[9px] uppercase tracking-[1.5px] text-[#5a6878] font-semibold">Grand Total</span><span className="text-[14px] font-bold text-[#00e676] font-mono">&#8377;{(grandTotal ?? 0).toLocaleString('en-IN', { maximumFractionDigits: 0 })}</span></div>
        </div>

        {/* Invoice Details */}
        <div className="bg-[#161c24] border border-[#252e3a] rounded-xl p-5 space-y-5">
          <div className="grid grid-cols-2 gap-4">
            <FormField label="Client (Linked)">
              <SearchableSelect
                value={form.partyId}
                onChange={v => { const party = parties.find(p => String(p.id) === v); setForm(p => ({ ...p, partyId: v, client: party?.name || p.client, workOrderNo: '' })); clearError('workOrderNo'); }}
                options={parties.map(p => ({ value: String(p.id), label: p.name }))}
                placeholder={form.client || 'Select client...'}
              />
            </FormField>
            <FormField label="Client Name" required error={formErrors.client} hint="Free-text fallback if not in the party master">
              <input value={form.client} onChange={e => setField('client', e.target.value)} placeholder="Client name" className="w-full bg-[#0a0d12] border border-[#252e3a] rounded-lg px-3 py-2.5 text-[12px] text-[#e2e8f0] placeholder:text-[#5a6878] focus:border-[#f5a623] focus:outline-none" />
            </FormField>
          </div>
          <FormField label="Approved GST Tax Code" hint="Rates and ledger treatment come from the approved Finance setup; blank means no GST is calculated.">
            <select value={form.taxCodeId} onChange={e => setField('taxCodeId', e.target.value)} className="w-full bg-[#0a0d12] border border-[#252e3a] rounded-lg px-3 py-2.5 text-[12px] text-[#e2e8f0] focus:border-[#f5a623] focus:outline-none">
              <option value="">No GST tax code</option>
              {taxCodes.map(code => <option key={code.id} value={code.id}>{code.code} — {code.description} ({code.cgstRate + code.sgstRate + code.igstRate + code.cessRate}%)</option>)}
            </select>
          </FormField>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <FormField label="Site Code" required error={formErrors.siteId}>
              <SearchableSelect
                value={form.siteId}
                onChange={v => { setForm(p => ({ ...p, siteId: v, workOrderNo: '' })); clearError('siteId'); clearError('workOrderNo'); }}
                options={sites.map(s => ({ value: String(s.id), label: s.name, sublabel: s.siteCode }))}
                placeholder="— Select site —"
              />
            </FormField>
            <FormField label="Job Code" required error={formErrors.jobCode} hint="Auto-fills the site">
              <SearchableSelect
                value={form.jobCode}
                onChange={pickJob}
                options={jobs.map(job => ({ value: job.jobCode, label: job.jobCode, sublabel: job.description || job.siteName || '' }))}
                placeholder="— Select job —"
              />
            </FormField>
            <FormField label="Customer Work Order" required={!editTarget} error={formErrors.workOrderNo}>
              <select value={form.workOrderNo} onChange={event => {
                const workOrder = workOrders.find(item => item.workOrderNo === event.target.value);
                const customer = parties.find(party => party.id === workOrder?.customerId);
                setForm(current => ({
                  ...current,
                  workOrderNo: workOrder?.workOrderNo || '',
                  partyId: customer ? String(customer.id) : current.partyId,
                  client: customer?.name || current.client,
                  siteId: workOrder ? String(workOrder.siteId) : current.siteId,
                  jobCode: workOrder?.jobCode || current.jobCode,
                }));
                clearError('workOrderNo');
              }} className="w-full bg-[#0a0d12] border border-[#252e3a] rounded-lg px-3 py-2.5 text-[12px] text-[#e2e8f0]">
                <option value="">{editTarget ? 'Legacy invoice — no customer Work Order' : 'Select customer Work Order'}</option>
                {workOrders.filter(order =>
                  (!form.partyId || order.customerId === Number(form.partyId)) &&
                  (!form.siteId || order.siteId === Number(form.siteId)) &&
                  (!form.jobCode || order.jobCode === form.jobCode)
                ).map(order => <option key={order.id} value={order.workOrderNo}>{order.workOrderNo} — {order.customer.name}</option>)}
              </select>
            </FormField>
            <FormField label="Client Code">
              <input value={form.clientCode} onChange={e => setField('clientCode', e.target.value)} placeholder="CL-0000" className="w-full bg-[#0a0d12] border border-[#252e3a] rounded-lg px-3 py-2.5 text-[12px] text-[#e2e8f0] placeholder:text-[#5a6878] focus:border-[#f5a623] focus:outline-none" />
            </FormField>
          </div>
          <div className="grid grid-cols-2 lg:grid-cols-3 gap-4">
            <FormField label="Cost Center" error={formErrors.costCenter}>
              <input value={form.costCenter} onChange={e => setField('costCenter', e.target.value)} placeholder="e.g. CC-SITE-001" className="w-full bg-[#0a0d12] border border-[#252e3a] rounded-lg px-3 py-2.5 text-[12px] text-[#e2e8f0] placeholder:text-[#5a6878] focus:border-[#f5a623] focus:outline-none" />
            </FormField>
            <FormField label="Department" error={formErrors.department}>
              <input value={form.department} onChange={e => setField('department', e.target.value)} placeholder="e.g. Projects" className="w-full bg-[#0a0d12] border border-[#252e3a] rounded-lg px-3 py-2.5 text-[12px] text-[#e2e8f0] placeholder:text-[#5a6878] focus:border-[#f5a623] focus:outline-none" />
            </FormField>
            <FormField label="Project Manager" error={formErrors.projectManager}>
              <input value={form.projectManager} onChange={e => setField('projectManager', e.target.value)} placeholder="Project manager" className="w-full bg-[#0a0d12] border border-[#252e3a] rounded-lg px-3 py-2.5 text-[12px] text-[#e2e8f0] placeholder:text-[#5a6878] focus:border-[#f5a623] focus:outline-none" />
            </FormField>
          </div>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <FormField label="Invoice No" hint="Generated automatically when you save">
              <input value={form.invoiceNo} readOnly placeholder="Auto-generated on save" className="w-full bg-[#0a0d12] border border-[#252e3a] rounded-lg px-3 py-2.5 text-[12px] text-[#e2e8f0] opacity-60 placeholder:text-[#5a6878] focus:border-[#f5a623] focus:outline-none" />
            </FormField>
            <FormField label="Invoice Date" hint="Revenue is booked on this date">
              <input type="date" value={form.invoiceDate} onChange={e => setField('invoiceDate', e.target.value)} className="w-full bg-[#0a0d12] border border-[#252e3a] rounded-lg px-3 py-2.5 text-[12px] text-[#e2e8f0] focus:border-[#f5a623] focus:outline-none" />
            </FormField>
            <FormField label="Due Date" required error={formErrors.dueDate}>
              <input type="date" value={form.dueDate} onChange={e => setField('dueDate', e.target.value)} className="w-full bg-[#0a0d12] border border-[#252e3a] rounded-lg px-3 py-2.5 text-[12px] text-[#e2e8f0] focus:border-[#f5a623] focus:outline-none" />
            </FormField>
            <FormField label="Invoice Ref">
              <input value={form.invoiceRef} onChange={e => setField('invoiceRef', e.target.value)} placeholder="REF-XXXX" className="w-full bg-[#0a0d12] border border-[#252e3a] rounded-lg px-3 py-2.5 text-[12px] text-[#e2e8f0] placeholder:text-[#5a6878] focus:border-[#f5a623] focus:outline-none" />
            </FormField>
          </div>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <FormField label="Description" className="lg:col-span-3">
              <DatalistField id="ar-description" value={form.description} onChange={v => setField('description', v)} options={[...new Set(records.map(r => r.description).filter(Boolean) as string[])]} placeholder="Work description..." />
            </FormField>
            <FormField label="Status">
              <select value={form.status} onChange={e => setField('status', e.target.value)} className="w-full bg-[#0a0d12] border border-[#252e3a] rounded-lg px-3 py-2.5 text-[12px] text-[#e2e8f0] focus:border-[#f5a623] focus:outline-none appearance-none"><option value="Pending">Pending</option><option value="Received">Received</option><option value="Partially Received">Partially Received</option><option value="Overdue">Overdue</option></select>
            </FormField>
          </div>
        </div>

        {/* Payment & Deductions */}
        <div className="bg-[#161c24] border border-[#252e3a] rounded-xl p-5 space-y-5">
          <div className="flex items-center justify-between">
            <h3 className="text-[13px] font-semibold text-[#e2e8f0]">Payment Collection & Deductions</h3>
            <div className="flex items-center gap-4 text-[11px] text-[#5a6878]">
              <span className="flex items-center gap-1.5"><CircleDot size={12} className="text-[#00e676]" /> Received</span>
              <span className="flex items-center gap-1.5"><CircleDot size={12} className="text-[#00d4ff]" /> TDS / Deduction</span>
              <span className="flex items-center gap-1.5"><CircleDot size={12} className="text-[#ff3d3d]" /> Outstanding</span>
            </div>
          </div>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <FormField label="Received Amount" hint="Payments collected so far (₹)">
              <input type="number" value={form.receivedAmount || ''} onChange={e => setField('receivedAmount', Number(e.target.value) || 0)} placeholder="0.00" className="w-full bg-[#0a0d12] border border-[#252e3a] rounded-lg px-3 py-2.5 text-[12px] text-[#e2e8f0] placeholder:text-[#5a6878] font-mono focus:border-[#f5a623] focus:outline-none" />
            </FormField>
            <FormField label="TDS Amount" hint="TDS deducted by client (₹)">
              <input type="number" value={form.tdsAmount || ''} onChange={e => setField('tdsAmount', Number(e.target.value) || 0)} placeholder="0.00" className="w-full bg-[#0a0d12] border border-[#252e3a] rounded-lg px-3 py-2.5 text-[12px] text-[#e2e8f0] placeholder:text-[#5a6878] font-mono focus:border-[#f5a623] focus:outline-none" />
            </FormField>
            <FormField label="Other Deduction Type" hint="Required if other deduction applied">
              <select value={form.deductionType} onChange={e => setField('deductionType', e.target.value)} className="w-full bg-[#0a0d12] border border-[#252e3a] rounded-lg px-3 py-2.5 text-[12px] text-[#e2e8f0] focus:border-[#f5a623] focus:outline-none appearance-none"><option value="">— Select —</option>{DEDUCTION_OPTIONS.map(o => <option key={o} value={o}>{o}</option>)}</select>
            </FormField>
            <FormField label="Other Deduction Amount" hint="Deduction amount (₹)">
              <input type="number" value={form.otherDeduction || ''} onChange={e => setField('otherDeduction', Number(e.target.value) || 0)} placeholder="0.00" className="w-full bg-[#0a0d12] border border-[#252e3a] rounded-lg px-3 py-2.5 text-[12px] text-[#e2e8f0] placeholder:text-[#5a6878] font-mono focus:border-[#f5a623] focus:outline-none" />
            </FormField>
          </div>
          <div className="grid grid-cols-4 gap-3">
            <div className="bg-[#0a0d12] border border-[#252e3a] rounded-xl p-3 text-center"><span className="text-[9px] uppercase tracking-[1.5px] text-[#5a6878] font-semibold block mb-1">Invoice Raised</span><span className="text-[14px] font-bold text-[#e2e8f0] font-mono">&#8377;{(grandTotal ?? 0).toLocaleString('en-IN', { maximumFractionDigits: 0 })}</span></div>
            <div className="bg-[#0a0d12] border border-[#252e3a] rounded-xl p-3 text-center"><span className="text-[9px] uppercase tracking-[1.5px] text-[#00e676] font-semibold block mb-1">Received</span><span className="text-[14px] font-bold text-[#00e676] font-mono">&#8377;{((Number(form.receivedAmount) || 0)).toLocaleString('en-IN', { maximumFractionDigits: 0 })}</span></div>
            <div className="bg-[#0a0d12] border border-[#252e3a] rounded-xl p-3 text-center"><span className="text-[9px] uppercase tracking-[1.5px] text-[#00d4ff] font-semibold block mb-1">TDS + Deductions</span><span className="text-[14px] font-bold text-[#00d4ff] font-mono">&#8377;{((Number(form.tdsAmount) || 0) + (Number(form.otherDeduction) || 0)).toLocaleString('en-IN', { maximumFractionDigits: 0 })}</span></div>
            <div className="bg-[#0a0d12] border border-[#252e3a] rounded-xl p-3 text-center"><span className="text-[9px] uppercase tracking-[1.5px] text-[#ff3d3d] font-semibold block mb-1">Outstanding</span><span className="text-[14px] font-bold text-[#ff3d3d] font-mono">&#8377;{Math.max(0, (grandTotal ?? 0) - (Number(form.receivedAmount) || 0) - (Number(form.tdsAmount) || 0) - (Number(form.otherDeduction) || 0)).toLocaleString('en-IN', { maximumFractionDigits: 0 })}</span></div>
          </div>
        </div>

        {/* Line Items */}
        <div className="bg-[#161c24] border border-[#252e3a] rounded-xl overflow-hidden">
          <div className="flex items-center justify-between px-5 py-3 border-b border-[#252e3a]">
            <h3 className="text-[13px] font-semibold text-[#e2e8f0]">Line Item Allocations</h3>
            <button onClick={addLine} className="flex items-center gap-1.5 text-[#f5a623] text-[12px] font-semibold hover:text-[#e8991a] transition-colors"><Plus size={14} className="border border-[#f5a623] rounded-full" /> ADD LINE</button>
          </div>
          <div className="overflow-x-auto"><table className="w-full text-[11px]"><thead><tr className="border-b border-[#252e3a] bg-[#0a0d12]">
            <th className="text-left py-3 px-4 text-[#5a6878] font-semibold uppercase tracking-wider text-[9px] w-[40%]">Description</th>
            <th className="text-left py-3 px-4 text-[#5a6878] font-semibold uppercase tracking-wider text-[9px] w-[23%]">GL Account</th>
            <th className="text-right py-3 px-4 text-[#5a6878] font-semibold uppercase tracking-wider text-[9px] w-[12%]">Qty</th>
            <th className="text-right py-3 px-4 text-[#5a6878] font-semibold uppercase tracking-wider text-[9px] w-[15%]">Unit Price</th>
            <th className="text-right py-3 px-4 text-[#5a6878] font-semibold uppercase tracking-wider text-[9px] w-[15%]">Amount</th>
            <th className="w-[5%]"></th>
          </tr></thead><tbody>
            {lines.map((line, i) => (
              <tr key={line.id} className="border-b border-[#1a2028] hover:bg-[#141920]">
                <td className="py-3 px-4"><input value={line.description} onChange={e => updateLine(i, 'description', e.target.value)} placeholder="Item description..." className="w-full bg-transparent border-b border-[#252e3a] pb-1 text-[12px] text-[#e2e8f0] placeholder:text-[#5a6878] focus:border-[#f5a623] focus:outline-none" /></td>
                <td className="py-3 px-4"><input value={line.glAccount} onChange={e => updateLine(i, 'glAccount', e.target.value)} placeholder="4100 - Service Revenue" className="w-full bg-transparent border-b border-[#252e3a] pb-1 text-[12px] text-[#e2e8f0] placeholder:text-[#5a6878] focus:border-[#f5a623] focus:outline-none" /></td>
                <td className="py-3 px-4"><input type="number" value={line.quantity || ''} onChange={e => updateLine(i, 'quantity', Number(e.target.value) || 0)} className="w-full bg-transparent border-b border-[#252e3a] pb-1 text-[13px] text-right text-[#e2e8f0] font-mono focus:border-[#f5a623] focus:outline-none" /></td>
                <td className="py-3 px-4"><input type="number" value={line.unitPrice || ''} onChange={e => updateLine(i, 'unitPrice', Number(e.target.value) || 0)} placeholder="0.00" className="w-full bg-transparent border-b border-[#252e3a] pb-1 text-[13px] text-right text-[#e2e8f0] font-mono focus:border-[#f5a623] focus:outline-none" /></td>
                <td className="py-3 px-4 text-right text-[13px] text-[#8899aa] font-mono">&#8377;{((line.quantity ?? 0) * (line.unitPrice ?? 0)).toLocaleString('en-IN')}</td>
                <td className="py-3 px-4 text-center"><button onClick={() => removeLine(i)} className="p-1.5 rounded text-[#5a6878] hover:text-[#ff3d3d] hover:bg-[#ff3d3d]/10"><Trash2 size={14} /></button></td>
              </tr>
            ))}
            <tr className="bg-[#0a0d12] border-t border-[#252e3a]">
              <td colSpan={4} className="py-3 px-4 text-right"><span className="text-[10px] uppercase tracking-[1.5px] text-[#5a6878] font-semibold">Subtotal</span></td>
              <td className="py-3 px-4 text-right"><span className="text-[14px] font-bold text-[#e2e8f0] font-mono">&#8377;{(subtotal ?? 0).toLocaleString('en-IN')}</span></td>
              <td></td>
            </tr>
          </tbody></table></div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between px-4 py-3 bg-[#161c24] border border-[#252e3a] rounded-xl">
          <span className="text-[12px] font-semibold text-[#e2e8f0]">Grand Total: <span className="text-[#f5a623]">&#8377;{(grandTotal ?? 0).toLocaleString('en-IN', { maximumFractionDigits: 0 })}</span></span>
          <div className="flex items-center gap-4 text-[11px] text-[#5a6878]">
            <div className="flex items-center gap-1.5"><CircleDot size={12} className={selectedTaxCode ? 'text-[#00e676]' : 'text-[#f5a623]'} />
              {selectedTaxCode ? `GST calculated using ${selectedTaxCode.code}` : 'No approved GST tax code selected'}
            </div>
          </div>
        </div>
      </div>
    );
  }

  // ═══════════════════════════════════════════════════════
  // LIST VIEW
  // ═══════════════════════════════════════════════════════
  const totalPending = records.filter(r => r.status === 'Pending' || r.status === 'Partially Received').reduce((s, r) => s + r.totalAmount, 0);
  const totalReceived = records.filter(r => r.status === 'Received').reduce((s, r) => s + r.totalAmount, 0);
  const totalOverdue = records.filter(r => r.status === 'Overdue').reduce((s, r) => s + r.totalAmount, 0);

  return (
    <div className="space-y-4 p-6">
      <FilterBar
        filters={filters}
        setFilter={setSiteFilter}
        options={filterOptions}
        search={tc.search}
        setSearch={tc.setSearch}
        searchPlaceholder="Search invoice, client..."
        extra={<FilterSelect label="Status" value={statusFilter === 'all' ? '' : statusFilter} onChange={v => setStatusFilter(v || 'all')} options={statuses.map(x => ({ value: x, label: x }))} placeholder="All status" />}
        extraActive={statusFilter !== 'all'}
        onClearExtra={() => setStatusFilter('all')}
      />
      <div className="grid grid-cols-3 gap-3">
        <div className="vc-stat-card relative overflow-hidden"><div className="absolute top-0 left-0 right-0 h-[3px] bg-[#ffab40]" /><div className="text-[10px] uppercase tracking-[1.5px] text-[#5a6878] font-semibold mb-1">Pending</div><div className="text-[20px] font-bold text-[#ffab40]" style={{ fontFamily: "'Barlow Condensed', sans-serif" }}>₹{(totalPending / 100000).toFixed(2)} L</div></div>
        <div className="vc-stat-card relative overflow-hidden"><div className="absolute top-0 left-0 right-0 h-[3px] bg-[#00e676]" /><div className="text-[10px] uppercase tracking-[1.5px] text-[#5a6878] font-semibold mb-1">Received</div><div className="text-[20px] font-bold text-[#00e676]" style={{ fontFamily: "'Barlow Condensed', sans-serif" }}>₹{(totalReceived / 100000).toFixed(2)} L</div></div>
        <div className="vc-stat-card relative overflow-hidden"><div className="absolute top-0 left-0 right-0 h-[3px] bg-[#ff3d3d]" /><div className="text-[10px] uppercase tracking-[1.5px] text-[#5a6878] font-semibold mb-1">Overdue</div><div className="text-[20px] font-bold text-[#ff3d3d]" style={{ fontFamily: "'Barlow Condensed', sans-serif" }}>₹{(totalOverdue / 100000).toFixed(2)} L</div></div>
      </div>

      <div className="flex items-center gap-1.5">
        {([
          { key: 'invoices', label: 'Invoices' },
          { key: 'outstanding', label: 'Customer Outstanding' },
          { key: 'ageing', label: 'Collection Ageing' },
        ] as const).map(t => (
          <button key={t.key} onClick={() => setReportTab(t.key)} className={`px-3.5 py-1.5 rounded-lg text-[11px] font-semibold transition-colors ${reportTab === t.key ? 'bg-[#f5a623] text-[#0a0d12]' : 'bg-[#161c24] border border-[#252e3a] text-[#8899aa] hover:text-[#e2e8f0]'}`}>{t.label}</button>
        ))}
      </div>

      {reportTab === 'outstanding' && (
        <div className="vc-panel">
          <div className="vc-panel-header">
            <FileText size={15} className="text-[#f5a623]" />
            <span className="text-[12px] font-semibold text-[#e2e8f0]">Customer Outstanding</span>
            <span className="text-[11px] text-[#5a6878] ml-1">Invoice Raised vs Received vs Balance</span>
            <ExportButton records={customerOutstanding} columns={[{ header: 'Client', accessor: 'client' }, { header: 'Client Code', accessor: 'clientCode' }, { header: 'Invoices', accessor: 'invoices' }, { header: 'Invoice Raised', accessor: 'raised' }, { header: 'Received', accessor: 'received' }, { header: 'TDS + Deductions', accessor: 'deductions' }, { header: 'Outstanding Balance', accessor: 'outstanding' }]} filename="customer-outstanding" />
          </div>
          <div className="overflow-x-auto"><table className="w-full text-[11px]">
            <thead><tr className="bg-[#0f1318] border-b border-[#252e3a]">
              {['Client', 'Code', 'Invoices', 'Invoice Raised', 'Received', 'TDS + Deductions', 'Outstanding Balance'].map(h => <th key={h} className="text-left py-2.5 px-3 text-[#5a6878] font-semibold uppercase tracking-wider text-[9px]">{h}</th>)}
            </tr></thead>
            <tbody className="divide-y divide-[#1a2028]">
              {customerOutstanding.map((c, i) => (
                <tr key={i} className="hover:bg-[#141920] transition-colors">
                  <td className="py-2.5 px-3 text-[#e2e8f0] font-medium">{c.client}</td>
                  <td className="py-2.5 px-3 text-[#8899aa] font-mono">{c.clientCode || '—'}</td>
                  <td className="py-2.5 px-3 text-[#8899aa]">{c.invoices}</td>
                  <td className="py-2.5 px-3 text-[#e2e8f0] font-mono">₹{(c.raised).toLocaleString('en-IN')}</td>
                  <td className="py-2.5 px-3 text-[#00e676] font-mono">₹{(c.received).toLocaleString('en-IN')}</td>
                  <td className="py-2.5 px-3 text-[#00d4ff] font-mono">₹{(c.deductions).toLocaleString('en-IN')}</td>
                  <td className="py-2.5 px-3 text-[#ff3d3d] font-mono font-medium">₹{(c.outstanding).toLocaleString('en-IN')}</td>
                </tr>
              ))}
              {customerOutstanding.length === 0 && <tr><td colSpan={7} className="py-10 text-center text-[#5a6878]">No records found.</td></tr>}
            </tbody>
          </table></div>
        </div>
      )}

      {reportTab === 'ageing' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
          {ageingBuckets.map(b => (
            <div key={b.label} className="vc-panel">
              <div className="vc-panel-header">
                <span className="w-2 h-2 rounded-full" style={{ background: b.color }} />
                <span className="text-[12px] font-semibold text-[#e2e8f0]">{b.label}</span>
                <span className="vc-badge bg-[#252e3a] text-[#8899aa] ml-auto">{b.rows.length} Invoices</span>
              </div>
              <div className="overflow-x-auto"><table className="w-full text-[11px]">
                <thead><tr className="bg-[#0f1318] border-b border-[#252e3a]">
                  {['Invoice No', 'Client', 'Due Date', 'Outstanding'].map(h => <th key={h} className="text-left py-2.5 px-3 text-[#5a6878] font-semibold uppercase tracking-wider text-[9px]">{h}</th>)}
                </tr></thead>
                <tbody className="divide-y divide-[#1a2028]">
                  {b.rows.map((row, i) => (
                    <tr key={i} className="hover:bg-[#141920] transition-colors">
                      <td className="py-2.5 px-3 text-[#f5a623] font-mono font-medium">{row.invoiceNo}</td>
                      <td className="py-2.5 px-3 text-[#e2e8f0]">{row.client}</td>
                      <td className="py-2.5 px-3 text-[#8899aa] font-mono">{row.dueDate}</td>
                      <td className="py-2.5 px-3 text-[#ff3d3d] font-mono font-medium">₹{(row.amount).toLocaleString('en-IN')}</td>
                    </tr>
                  ))}
                  {b.rows.length === 0 && <tr><td colSpan={4} className="py-6 text-center text-[#5a6878]">No outstanding invoices in this bucket.</td></tr>}
                </tbody>
              </table></div>
            </div>
          ))}
        </div>
      )}

      {reportTab === 'invoices' && (
      <div className="vc-panel">
        <div className="vc-panel-header">
          <ArrowDownCircle size={15} className="text-[#f5a623]" />
          <span className="text-[12px] font-semibold text-[#e2e8f0]">Accounts Receivable</span>
          <span className="vc-badge bg-[#252e3a] text-[#8899aa] ml-auto">{tc.total === records.length ? `${records.length} Invoices` : `${tc.total} of ${records.length} Invoices`}</span>
          <div className="flex items-center gap-2 ml-2">
            <button onClick={() => setImportOpen(true)} className="vc-btn-ghost flex items-center gap-1.5 text-[11px]"><Upload size={13} /> Import</button>
            <ExportButton records={tc.filtered} columns={AR_COLUMNS} filename="accounts-receivable" />
          </div>
          <button onClick={openCreate} className="vc-btn-primary flex items-center gap-1.5 ml-2"><Plus size={13} /> New Invoice</button>
        </div>
        <div className="overflow-x-auto"><div className="max-h-[480px] overflow-y-auto">
          <table className="w-full text-[11px]">
            <thead className="sticky top-0 z-10"><tr className="bg-[#0f1318]">
              <SortableTh label="Invoice No" sortKey="invoiceNo" accessor={(r: ARRecord) => r.invoiceNo} sort={tc.sort} toggleSort={tc.toggleSort} />
              <SortableTh label="Client" sortKey="client" accessor={(r: ARRecord) => r.client} sort={tc.sort} toggleSort={tc.toggleSort} />
              <SortableTh label="Site" sortKey="site" accessor={(r: ARRecord) => r.site?.siteCode} sort={tc.sort} toggleSort={tc.toggleSort} />
              <SortableTh label="Job Code" sortKey="jobCode" accessor={(r: ARRecord) => r.jobCode} sort={tc.sort} toggleSort={tc.toggleSort} />
              <SortableTh label="Customer Work Order" sortKey="workOrderNo" accessor={(r: ARRecord) => r.workOrder?.workOrderNo || r.workOrderNo} sort={tc.sort} toggleSort={tc.toggleSort} />
              <SortableTh label="Legacy PO Ref" sortKey="poNo" accessor={(r: ARRecord) => r.poNo} sort={tc.sort} toggleSort={tc.toggleSort} />
              <SortableTh label="Cost Center" sortKey="costCenter" accessor={(r: ARRecord) => r.costCenter} sort={tc.sort} toggleSort={tc.toggleSort} />
              <SortableTh label="Dept" sortKey="department" accessor={(r: ARRecord) => r.department} sort={tc.sort} toggleSort={tc.toggleSort} />
              <SortableTh label="PM" sortKey="projectManager" accessor={(r: ARRecord) => r.projectManager} sort={tc.sort} toggleSort={tc.toggleSort} />
              <SortableTh label="Amount" sortKey="amount" accessor={(r: ARRecord) => r.amount} sort={tc.sort} toggleSort={tc.toggleSort} align="right" />
              <SortableTh label="Tax" sortKey="tax" accessor={(r: ARRecord) => r.tax} sort={tc.sort} toggleSort={tc.toggleSort} align="right" />
              <SortableTh label="Total" sortKey="totalAmount" accessor={(r: ARRecord) => r.totalAmount} sort={tc.sort} toggleSort={tc.toggleSort} align="right" />
              <SortableTh label="Received" sortKey="receivedAmount" accessor={(r: ARRecord) => r.receivedAmount} sort={tc.sort} toggleSort={tc.toggleSort} align="right" />
              <SortableTh label="Outstanding" sortKey="outstanding" accessor={(r: ARRecord) => outstandingOf(r)} sort={tc.sort} toggleSort={tc.toggleSort} align="right" />
              <SortableTh label="Due Date" sortKey="dueDate" accessor={(r: ARRecord) => r.dueDate} sort={tc.sort} toggleSort={tc.toggleSort} />
              <SortableTh label="Status" sortKey="status" accessor={(r: ARRecord) => r.status} sort={tc.sort} toggleSort={tc.toggleSort} />
              <th className="py-2 px-3">Actions</th>
            </tr></thead>
            <tbody className="divide-y divide-[#1a2028]">
              {tc.pageItems.map(r => (
                <tr key={r.id} className="hover:bg-[#141920] transition-colors">
                  <td className="py-2.5 px-3 text-[#f5a623] font-mono font-medium">{r.invoiceNo}</td>
                  <td className="py-2.5 px-3 text-[#e2e8f0]">{r.client}</td>
                  <td className="py-2.5 px-3 text-[#8899aa] font-mono">{r.site?.siteCode || '—'}</td>
                  <td className="py-2.5 px-3 text-[#8899aa] font-mono">{r.jobCode || '—'}</td>
                  <td className="py-2.5 px-3 text-[#00d4ff] font-mono">{r.workOrder?.workOrderNo || r.workOrderNo || '—'}</td>
                  <td className="py-2.5 px-3 text-[#8899aa] font-mono">{r.poNo || '—'}</td>
                  <td className="py-2.5 px-3 text-[#8899aa] font-mono">{r.costCenter || '—'}</td>
                  <td className="py-2.5 px-3 text-[#8899aa]">{r.department || '—'}</td>
                  <td className="py-2.5 px-3 text-[#8899aa]">{r.projectManager || '—'}</td>
                  <td className="py-2.5 px-3 text-[#8899aa] font-mono">₹{(r.amount ?? 0).toLocaleString('en-IN')}</td>
                  <td className="py-2.5 px-3 text-[#8899aa] font-mono">₹{(r.tax ?? 0).toLocaleString('en-IN')}</td>
                  <td className="py-2.5 px-3 text-[#e2e8f0] font-mono font-medium">₹{(r.totalAmount ?? 0).toLocaleString('en-IN')}</td>
                  <td className="py-2.5 px-3 text-[#00e676] font-mono">₹{(r.receivedAmount ?? 0).toLocaleString('en-IN')}</td>
                  <td className="py-2.5 px-3 text-[#ff3d3d] font-mono font-medium">₹{(outstandingOf(r)).toLocaleString('en-IN')}</td>
                  <td className="py-2.5 px-3 text-[#8899aa] font-mono">{r.dueDate?.split('T')[0]}</td>
                  <td className="py-2.5 px-3"><StatusBadge status={r.status} /></td>
                  <td className="py-2.5 px-3"><div className="flex items-center gap-1">
                    <button onClick={() => openEdit(r)} className="p-1 rounded text-[#5a6878] hover:text-[#00d4ff] hover:bg-[#00d4ff]/10"><Pencil size={13} /></button>
                    <button onClick={() => { setDeleteTarget(r); setDeleteOpen(true); }} className="p-1 rounded text-[#5a6878] hover:text-[#ff3d3d] hover:bg-[#ff3d3d]/10"><Trash2 size={13} /></button>
                  </div></td>
                </tr>
              ))}
              {tc.pageItems.length === 0 && <tr><td colSpan={17} className="py-10 text-center text-[#5a6878]">No records found.</td></tr>}
            </tbody>
          </table>
        </div><PaginationBar page={tc.page} totalPages={tc.totalPages} pageSize={tc.pageSize} setPage={tc.setPage} setPageSize={tc.setPageSize} from={tc.from} to={tc.to} total={tc.total} /></div>
      </div>
      )}

      <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <AlertDialogContent className="bg-[#161c24] border-[#252e3a] text-[#e2e8f0]">
          <AlertDialogHeader><AlertDialogTitle className="text-[#ff3d3d]">Delete Invoice</AlertDialogTitle><AlertDialogDescription className="text-[#8899aa]">Delete <strong className="text-[#f5a623]">{deleteTarget?.invoiceNo}</strong> from {deleteTarget?.client}?</AlertDialogDescription></AlertDialogHeader>
          <AlertDialogFooter><AlertDialogCancel className="vc-btn-ghost">Cancel</AlertDialogCancel><AlertDialogAction onClick={handleDelete} className="bg-[#ff3d3d] hover:bg-[#cc2020] text-white rounded-lg">Delete</AlertDialogAction></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
