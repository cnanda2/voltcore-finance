'use client';

import { useState, useEffect, useMemo } from 'react';
import { BarChart3, Trophy, Check, Loader2, ShoppingCart, Truck, Clock, ShieldCheck, Layers, User, RefreshCw, Info } from 'lucide-react';
import { toast } from 'sonner';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { ExportButton, type ExportColumn } from './_import-export';
import { remapDanglingBids } from '@/lib/rfq-bid-repair';
import { getCurrentUserEmail } from '@/lib/current-user';
import { useIsAdmin, useApprovedTaxCodes, ADMIN_ONLY } from './_po-admin';
import {
  evaluateVendors, recommendVendor, lowestCompliantPrice, allocateAllToVendor, summariseAllocation,
  canAwardRfq, livePos, type VendorEvaluation, type Allocation,
} from '@/lib/rfq-evaluation';

interface LineItem { id: number; description: string; qty: number; unit: string; awardedVendorId?: number | null; awardedPoId?: number | null; }
interface Bid { id?: number; vendorId: number; lineItemId: number; unitPrice: number; leadTime: number; notes?: string | null; compliant?: boolean; }
interface RfqPo { id: number; poNo: string; status: string; vendorName?: string; totalAmount?: number; }
interface RFQ { id: number; rfqNo: string; description: string; project: string; status: string; vendorIds: number[]; awardNote?: string | null; lineItems: LineItem[]; bids: Bid[]; purchaseOrders: RfqPo[]; }

type AwardMode = 'single' | 'line';

const RFQ_COLUMNS: ExportColumn<RFQ>[] = [
  { header: 'RFQ No', accessor: 'rfqNo' },
  { header: 'Description', accessor: 'description' },
  { header: 'Project', accessor: 'project' },
  { header: 'Bids', accessor: (r) => r.bids.length },
  { header: 'Status', accessor: 'status' },
  { header: 'POs', accessor: (r) => r.purchaseOrders.map(p => p.poNo).join(', ') },
];

interface MatrixCell { bid?: Bid; isLowest: boolean; }
interface MatrixRow { item: LineItem; vendors: Record<number, MatrixCell>; }

// Totals, lowest-price markers and the full-quote hint come from the shared
// evaluation (src/lib/rfq-evaluation.ts), so this screen agrees with RFQ Management.
// While the RFQ is open for award, only invited vendors are compared (the award
// endpoint refuses anyone else); once POs exist, every recorded bid is shown.
function buildMatrix(rfq: RFQ | null, invitedOnly: boolean): { vendors: number[]; rows: MatrixRow[]; evals: Record<number, VendorEvaluation>; recommended: number | null } {
  if (!rfq) return { vendors: [], rows: [], evals: {}, recommended: null };
  const bids = invitedOnly ? rfq.bids.filter(b => rfq.vendorIds.includes(b.vendorId)) : rfq.bids;
  const evalList = evaluateVendors(rfq.lineItems, bids).filter(e => e.pricedLines > 0);
  const vendors = evalList.map(e => e.vendorId);
  const rows: MatrixRow[] = rfq.lineItems.map(item => {
    const min = lowestCompliantPrice(item.id, bids);
    const cells: Record<number, MatrixCell> = {};
    for (const v of vendors) {
      const bid = bids.find(b => b.lineItemId === item.id && b.vendorId === v && b.unitPrice > 0);
      cells[v] = { bid, isLowest: !!bid && min !== null && bid.compliant !== false && bid.unitPrice === min };
    }
    return { item, vendors: cells };
  });
  return { vendors, rows, evals: Object.fromEntries(evalList.map(e => [e.vendorId, e])), recommended: recommendVendor(evalList) };
}

// Share of the RFQ's lines this vendor quoted compliantly. This is a fact from
// the bids, not a vendor-performance rating.
function compliantCoverage(e: VendorEvaluation | undefined): number {
  if (!e || !e.totalLines) return 0;
  return Math.round((e.compliantLines / e.totalLines) * 100);
}

const inr = (n: number) => '₹' + (Math.round((n || 0) * 100) / 100).toLocaleString('en-IN');

// Today as YYYY-MM-DD in the user's own time zone (toISOString is UTC, which is
// still yesterday in India before 05:30).
const localToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const NOT_AWARDABLE: Record<string, string> = {
  Draft: 'This RFQ is still a Draft. Send it to vendors in RFQ Management before awarding.',
  Cancelled: 'This RFQ is Cancelled. Reopen it in RFQ Management to award it.',
};

export default function RfqComparisonMatrix() {
  const [rfqs, setRfqs] = useState<RFQ[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [vendorNames, setVendorNames] = useState<Record<number, string>>({});
  const [sites, setSites] = useState<{ id: number; name: string }[]>([]);
  const [jobs, setJobs] = useState<{ id: number; jobCode: string; siteId: number }[]>([]);

  // Management's award decision. Nothing is pre-selected: the green "lowest"
  // marks are hints only.
  const [awardMode, setAwardMode] = useState<AwardMode>('single');
  const [selectedVendor, setSelectedVendor] = useState<number | null>(null); // best fit
  const [lineChoice, setLineChoice] = useState<Record<number, number>>({});  // line-wise: lineId → vendorId
  const [freightByVendor, setFreightByVendor] = useState<Record<number, number>>({});

  // Generate PO dialog
  const [poOpen, setPoOpen] = useState(false);
  const [poSaving, setPoSaving] = useState(false);
  const [poForm, setPoForm] = useState({
    siteId: '', jobCode: '', costCenter: '', department: '',
    projectManager: '', date: localToday(),
    paymentTerms: 'Net 30', taxCodeId: '', instructions: '', awardNote: '',
  });

  const isAdmin = useIsAdmin();
  const taxCodes = useApprovedTaxCodes();

  const fetchData = async () => {
    setLoading(true);
    try {
      const [rfqRes, vendRes, siteRes, jobRes] = await Promise.all([
        fetch('/api/procurement/rfqs').then(r => r.json()).catch(() => null),
        fetch('/api/fin/vendors').then(r => r.json()).catch(() => null),
        fetch('/api/fin/sites').then(r => r.json()).catch(() => null),
        fetch('/api/fin/jobs').then(r => r.json()).catch(() => null),
      ]);
      if (!rfqRes?.success || !vendRes?.success || !siteRes?.success || !jobRes?.success) toast.error(rfqRes?.error || 'Some comparison data failed to load');
      if (vendRes?.success) setVendorNames(Object.fromEntries((vendRes.data || []).map((v: { id: number; name: string }) => [v.id, v.name])));
      if (siteRes?.success) setSites((siteRes.data || []).map((s: { id: number; name: string }) => ({ id: s.id, name: s.name })));
      if (jobRes?.success) setJobs((jobRes.data || []).map((j: { id: number; jobCode: string; siteId: number }) => ({ id: j.id, jobCode: j.jobCode, siteId: j.siteId })));
      if (rfqRes?.success) {
        const mapped: RFQ[] = (rfqRes.data || []).map((r: any) => toRfq(r));
        // Bids recorded before line-item ids were stabilised point at ids this RFQ
        // no longer owns; re-link them so the matrix and the PO payload get prices.
        mapped.forEach(r => remapDanglingBids(r.lineItems, r.bids));
        setRfqs(mapped);
        // Keep the current RFQ on refresh if it still exists.
        setSelectedId(prev => (prev !== null && mapped.some(r => r.id === prev)) ? prev : mapped[0]?.id ?? null);
      }
    } catch { toast.error('Failed to load the quotation comparison'); }
    finally { setLoading(false); }
  };

  useEffect(() => { fetchData(); }, []);

  const selected = rfqs.find(r => r.id === selectedId) || null;
  const isAwarded = selected?.status === 'Awarded';
  const pos = selected?.purchaseOrders ?? [];
  // A cancelled or rejected PO no longer holds the award: the RFQ can be awarded again.
  const hasPo = livePos(pos).length > 0;
  const canAward = !!selected && canAwardRfq(selected.status, livePos(pos).length);
  const matrix = useMemo(() => buildMatrix(selected, canAward), [selected, canAward]);
  const fullQuoteHint = matrix.recommended; // lowest full compliant quote — information only
  const uninvitedBidders = selected && canAward
    ? [...new Set(selected.bids.filter(b => !selected.vendorIds.includes(b.vendorId)).map(b => b.vendorId))]
    : [];
  const taxPercent = taxCodes.find(c => String(c.id) === poForm.taxCodeId)?.rate ?? 0;

  // The allocation management has chosen so far.
  const allocations: Allocation[] = useMemo(() => {
    if (!selected) return [];
    if (awardMode === 'single') return selectedVendor !== null ? allocateAllToVendor(selected.lineItems, selected.bids, selectedVendor) : [];
    return Object.entries(lineChoice).map(([lineId, vendorId]) => ({ lineItemId: Number(lineId), vendorId }));
  }, [selected, awardMode, selectedVendor, lineChoice]);
  const summary = useMemo(
    () => summariseAllocation(selected?.lineItems ?? [], selected?.bids ?? [], allocations, freightByVendor, taxPercent),
    [selected, allocations, freightByVendor, taxPercent],
  );
  const chosenPreTax = summary.byVendor.reduce((s, g) => s + g.subtotal, 0);
  const hintPreTax = fullQuoteHint !== null ? matrix.evals[fullQuoteHint]?.total ?? 0 : 0;

  const vName = (v: number) => vendorNames[v] || `Vendor ${v}`;
  const siteJobs = jobs.filter(j => !poForm.siteId || j.siteId === Number(poForm.siteId));

  const resetDecision = () => { setSelectedVendor(null); setLineChoice({}); setFreightByVendor({}); };
  const pickLine = (lineId: number, vendorId: number) => {
    if (!canAward || awardMode !== 'line') return;
    setLineChoice(prev => {
      const next = { ...prev };
      if (next[lineId] === vendorId) delete next[lineId]; // click again to clear
      else next[lineId] = vendorId;
      return next;
    });
  };

  const openPoDialog = () => {
    if (!selected) return;
    if (!isAdmin) { toast.error(ADMIN_ONLY); return; }
    if (!summary.byVendor.length) { toast.error(awardMode === 'single' ? 'Select a supplier first' : 'Choose a vendor for at least one line'); return; }
    setPoForm(f => {
      const siteId = f.siteId || (sites[0]?.id ? String(sites[0].id) : '');
      // The default job must belong to the default site, or the award is refused.
      const jobsForSite = jobs.filter(j => !siteId || j.siteId === Number(siteId));
      const jobCode = jobsForSite.some(j => j.jobCode === f.jobCode) ? f.jobCode : (jobsForSite[0]?.jobCode || '');
      return {
        ...f, siteId, jobCode,
        date: f.date || localToday(),
        instructions: f.instructions || `Against ${selected.rfqNo} — deliver to site.`,
      };
    });
    setPoOpen(true);
  };

  const generatePOs = async () => {
    if (!selected || !summary.byVendor.length) return;
    if (!poForm.siteId || !poForm.jobCode) { toast.error('Site and Job Code are required'); return; }
    setPoSaving(true);
    try {
      // One server transaction: one PO per chosen vendor (linked by rfqId),
      // each line marked with its winner, and the RFQ marked Awarded.
      const res = await fetch(`/api/procurement/rfqs/${selected.id}/award`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-actor-email': getCurrentUserEmail() },
        body: JSON.stringify({
          actor: getCurrentUserEmail(),
          allocations,
          freightByVendor: Object.fromEntries(summary.byVendor.map(g => [g.vendorId, g.freight])),
          siteId: Number(poForm.siteId),
          jobCode: poForm.jobCode,
          costCenter: poForm.costCenter,
          department: poForm.department,
          projectManager: poForm.projectManager,
          date: poForm.date,
          paymentTerms: poForm.paymentTerms,
          instructions: poForm.instructions,
          taxCodeId: poForm.taxCodeId ? Number(poForm.taxCodeId) : null,
          awardNote: poForm.awardNote,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!json?.success) {
        toast.error(json?.error || 'Failed to create PO');
        // Someone else awarded it meanwhile: reload so the screen shows their PO.
        if (res.status === 409) { setPoOpen(false); resetDecision(); fetchData(); }
        return;
      }
      const updated = toRfq(json.data.rfq);
      remapDanglingBids(updated.lineItems, updated.bids);
      setRfqs(prev => prev.map(r => r.id === selected.id ? updated : r));
      setPoOpen(false);
      resetDecision();
      const created: RfqPo[] = json.data.pos ?? [];
      const left: string[] = json.data.unallocatedLines ?? [];
      toast.success(`${created.length} PO${created.length > 1 ? 's' : ''} created (${created.map(p => p.poNo).join(', ')}), sent for approval${left.length ? `. ${left.length} line${left.length > 1 ? 's' : ''} not awarded` : ''}`);
    } catch {
      toast.error('Network error');
    } finally {
      setPoSaving(false);
    }
  };

  if (loading) return <div className="flex items-center justify-center h-64"><div className="w-8 h-8 border-2 border-[#00d4ff]/30 border-t-[#00d4ff] rounded-full animate-spin" /></div>;

  const inputCls = 'w-full bg-[#0a0d12] border border-[#252e3a] rounded-lg px-3 py-2 text-[12px] text-[#e2e8f0] placeholder:text-[#5a6878] focus:border-[#a78bfa] focus:outline-none transition-colors';
  const lbl = 'text-[9px] uppercase tracking-wider text-[#5a6878] font-semibold mb-1.5 block';
  const nonCompliantPicked = summary.byVendor.reduce((s, g) => s + g.nonCompliant, 0);

  return (
    <div className="p-4">
      <div className="flex items-center justify-between mb-5">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 bg-[#a78bfa]/10 rounded-xl flex items-center justify-center"><BarChart3 size={18} className="text-[#a78bfa]" /></div>
          <div>
            <h2 className="text-[16px] font-bold text-[#e2e8f0]">Quotation Comparison</h2>
            <p className="text-[11px] text-[#5a6878]">Compare vendor bids line-by-line · award one vendor (best fit) or a vendor per line</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={fetchData} className="p-1.5 text-[#5a6878] hover:text-[#e2e8f0]" title="Refresh"><RefreshCw size={14} /></button>
          <ExportButton records={rfqs} columns={RFQ_COLUMNS} filename="rfq-comparison" />
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-4 gap-4">
        {/* RFQ selector */}
        <div className="lg:col-span-1 bg-[#161c24] border border-[#252e3a] rounded-xl p-3">
          <h4 className="text-[10px] font-bold uppercase tracking-wider text-[#5a6878] mb-2">Select RFQ</h4>
          <div className="space-y-1.5">
            {rfqs.map(r => (
              <button key={r.id} onClick={() => { setSelectedId(r.id); resetDecision(); }} className={`w-full text-left px-3 py-2 rounded-lg border transition-colors ${selectedId === r.id ? 'bg-[#a78bfa]/10 border-[#a78bfa]/40' : 'bg-[#0d1117] border-[#252e3a] hover:border-[#a78bfa]/30'}`}>
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold text-[#e2e8f0]">{r.rfqNo}</span>
                  <span className="text-[9px] px-1.5 py-0.5 rounded bg-[#252e3a] text-[#8899aa]">{r.bids.length} bids</span>
                </div>
                <div className="text-[9px] text-[#5a6878] truncate mt-0.5">{r.description}</div>
                <div className="text-[9px] text-[#a78bfa] mt-0.5">{r.project} · {r.status}{r.purchaseOrders.length > 1 ? ` · ${r.purchaseOrders.length} POs` : ''}</div>
              </button>
            ))}
            {rfqs.length === 0 && <div className="text-[11px] text-[#5a6878] py-4 text-center">No RFQs yet — create one from Purchase Requisition (Convert to RFQ) or RFQ Management.</div>}
          </div>
        </div>

        {/* Matrix + award panel */}
        <div className="lg:col-span-3 space-y-4">
          <div className="bg-[#161c24] border border-[#252e3a] rounded-xl overflow-hidden">
            {!selected ? (
              <div className="p-10 text-center text-[#5a6878] text-[12px]">Select an RFQ to compare bids.</div>
            ) : (
              <>
                <div className="px-4 py-3 border-b border-[#252e3a] flex items-center justify-between gap-3 flex-wrap">
                  <div>
                    <h3 className="text-[13px] font-bold text-[#e2e8f0]">{selected.rfqNo} — {selected.description}</h3>
                    <p className="text-[10px] text-[#5a6878]">{selected.project} · {selected.lineItems.length} line items</p>
                  </div>
                  <div className="flex items-center gap-2 flex-wrap justify-end">
                    {pos.map(p => (
                      <span key={p.id} title={p.vendorName}
                        className={`flex items-center gap-1.5 text-[11px] font-bold px-3 py-1.5 rounded-lg ${livePos([p]).length ? 'text-[#00e676] bg-[#00e676]/10' : 'text-[#5a6878] bg-[#252e3a]/60 line-through'}`}>
                        <ShieldCheck size={13} /> {p.poNo}{p.vendorName ? ` · ${p.vendorName}` : ''} · {p.status}
                      </span>
                    ))}
                    {!hasPo && isAwarded && (
                      <span className="flex items-center gap-1.5 text-[11px] font-bold text-[#f5a623] bg-[#f5a623]/10 px-3 py-1.5 rounded-lg">
                        <Clock size={13} /> {pos.length ? 'PO cancelled or rejected · award again' : 'Awarded · PO pending'}
                      </span>
                    )}
                    {!hasPo && fullQuoteHint && <div className="flex items-center gap-1.5 text-[11px] font-bold text-[#f5a623] bg-[#f5a623]/10 px-3 py-1.5 rounded-lg" title="Lowest total among vendors who quoted every line compliantly — information only"><Trophy size={13} /> Lowest full quote: {vName(fullQuoteHint)}</div>}
                  </div>
                </div>

                {!canAward && !hasPo && NOT_AWARDABLE[selected.status] && (
                  <div className="px-4 py-2.5 border-b border-[#252e3a] flex items-center gap-2 text-[11px] text-[#f5a623]"><Info size={13} /> {NOT_AWARDABLE[selected.status]}</div>
                )}
                {uninvitedBidders.length > 0 && (
                  <div className="px-4 py-2.5 border-b border-[#252e3a] flex items-center gap-2 text-[11px] text-[#f5a623]">
                    <Info size={13} /> Bids from {uninvitedBidders.map(vName).join(', ')} are hidden: {uninvitedBidders.length > 1 ? 'they were' : 'this vendor was'} not invited to this RFQ. Invite them in RFQ Management to compare and award.
                  </div>
                )}

                {/* Award mode switch */}
                {canAward && matrix.vendors.length > 0 && (
                  <div className="px-4 py-2.5 border-b border-[#252e3a] flex items-center gap-3 flex-wrap">
                    <span className="text-[9px] uppercase tracking-wider text-[#5a6878] font-semibold">Award</span>
                    <div className="flex rounded-lg border border-[#252e3a] overflow-hidden">
                      {([['single', 'Best fit — one vendor', User], ['line', 'Line-wise — vendor per line', Layers]] as const).map(([mode, label, Icon]) => (
                        <button key={mode} onClick={() => { setAwardMode(mode); resetDecision(); }}
                          className={`px-3 py-1.5 text-[11px] font-semibold flex items-center gap-1.5 transition-colors ${awardMode === mode ? 'bg-[#a78bfa] text-[#0a0d12]' : 'text-[#8899aa] hover:text-[#e2e8f0]'}`}>
                          <Icon size={12} /> {label}
                        </button>
                      ))}
                    </div>
                    <span className="text-[10px] text-[#5a6878]">
                      {awardMode === 'single' ? 'Pick a supplier card below.' : 'Click a price in each row to award that line. Green marks the lowest compliant price, for reference.'}
                    </span>
                  </div>
                )}

                <div className="overflow-x-auto">
                  <table className="w-full text-[11px]">
                    <thead><tr className="border-b border-[#252e3a] bg-[#0a0d12]">
                      <th className="text-left py-3 px-4 text-[#8899aa] font-semibold uppercase tracking-wider text-[9px]">Line Item</th>
                      {matrix.vendors.map((v, vi) => (
                        <th key={`v-${vi}`} className="text-right px-3 py-3 text-[10px] font-bold text-[#e2e8f0]">
                          {vName(v)}
                          {!matrix.evals[v]?.fullCoverage && <div className="text-[8px] font-normal text-[#f5a623]">{matrix.evals[v]?.compliantLines}/{matrix.evals[v]?.totalLines} lines compliant</div>}
                        </th>
                      ))}
                      {(awardMode === 'line' || hasPo) && <th className="text-left px-3 py-3 text-[#8899aa] font-semibold uppercase tracking-wider text-[9px]">Awarded to</th>}
                    </tr></thead>
                    <tbody className="divide-y divide-[#1a2028]">
                      {matrix.rows.map(row => {
                        const awardedTo = row.item.awardedVendorId ?? null;
                        const chosen = awardMode === 'line' ? lineChoice[row.item.id] ?? null : (selectedVendor !== null && row.vendors[selectedVendor]?.bid ? selectedVendor : null);
                        return (
                          <tr key={row.item.id} className="hover:bg-[#141920]">
                            <td className="py-2.5 px-4">
                              <div className="text-[#e2e8f0] font-semibold">{row.item.description}</div>
                              <div className="text-[9px] text-[#5a6878]">Qty {row.item.qty} {row.item.unit}</div>
                            </td>
                            {matrix.vendors.map((v, vi) => {
                              const c = row.vendors[v];
                              const isChosen = !hasPo && chosen === v;
                              const isAwardedCell = awardedTo === v;
                              const clickable = !!c.bid && canAward && awardMode === 'line';
                              return (
                                <td key={`v-${vi}`} className="px-2 py-1.5 text-right">
                                  {c.bid ? (
                                    <button type="button" disabled={!clickable} onClick={() => pickLine(row.item.id, v)}
                                      className={`w-full text-right rounded-md px-2 py-1 border transition-colors ${isChosen || isAwardedCell ? 'border-[#a78bfa] bg-[#a78bfa]/10' : 'border-transparent'} ${clickable ? 'cursor-pointer hover:border-[#a78bfa]/50' : 'cursor-default'}`}>
                                      <span className={`font-mono text-[11px] font-bold ${c.isLowest ? 'text-[#00e676]' : 'text-[#e2e8f0]'}`}>
                                        {c.isLowest && <Check size={10} className="inline mr-0.5" />}₹{(c.bid.unitPrice || 0).toLocaleString('en-IN')}
                                      </span>
                                      <div className="text-[8px] text-[#5a6878]">
                                        {c.bid.leadTime}d lead{c.bid.compliant === false && <span className="text-[#ff3d3d]"> · non-compliant</span>}
                                        {(isChosen || isAwardedCell) && <span className="text-[#a78bfa] font-bold"> · {isAwardedCell ? 'AWARDED' : 'SELECTED'}</span>}
                                      </div>
                                    </button>
                                  ) : <span className="text-[#2e3a48] px-2">—</span>}
                                </td>
                              );
                            })}
                            {(awardMode === 'line' || hasPo) && (
                              <td className="px-3 py-2.5 text-[10px]">
                                {hasPo
                                  ? (awardedTo !== null ? <span className="text-[#a78bfa] font-semibold">{vName(awardedTo)}</span> : <span className="text-[#5a6878]">not awarded</span>)
                                  : (chosen !== null ? <span className="text-[#a78bfa] font-semibold">{vName(chosen)}</span> : <span className="text-[#5a6878]">not awarded</span>)}
                              </td>
                            )}
                          </tr>
                        );
                      })}
                      <tr className="bg-[#0a0d12] border-t border-[#252e3a]">
                        <td className="py-3 px-4 text-[10px] font-bold uppercase tracking-wider text-[#5a6878]">Total if awarded all (qty × rate)</td>
                        {matrix.vendors.map((v, vi) => (
                          <td key={`v-${vi}`} className={`px-3 py-3 text-right font-mono text-[12px] font-bold ${fullQuoteHint === v ? 'text-[#00e676]' : 'text-[#e2e8f0]'}`}>{inr(matrix.evals[v]?.total || 0)}</td>
                        ))}
                        {(awardMode === 'line' || hasPo) && <td />}
                      </tr>
                    </tbody>
                  </table>
                </div>
                {matrix.vendors.length === 0 && <div className="p-8 text-center text-[#5a6878] text-[11px]">No bids recorded for this RFQ yet — record responses in RFQ Management.</div>}
                {hasPo && selected.awardNote && <div className="px-4 py-2.5 border-t border-[#252e3a] text-[10px] text-[#8899aa]"><span className="uppercase tracking-wider text-[#5a6878] font-semibold mr-2">Award note</span>{selected.awardNote}</div>}
              </>
            )}
          </div>

          {/* Best fit — supplier cards */}
          {selected && matrix.vendors.length > 0 && canAward && awardMode === 'single' && (
            <div className="bg-[#161c24] border border-[#252e3a] rounded-xl p-4">
              <div className="flex items-center justify-between mb-3">
                <h4 className="text-[10px] font-bold uppercase tracking-wider text-[#5a6878]">Select Supplier</h4>
                <button onClick={openPoDialog} disabled={selectedVendor === null}
                  title={selectedVendor === null ? 'Select a supplier first' : undefined}
                  className="px-4 py-1.5 rounded-lg bg-[#f5a623] text-[#0a0d12] text-[11px] font-bold hover:bg-[#e8991a] transition-all flex items-center gap-1.5 disabled:opacity-40 disabled:cursor-not-allowed">
                  <ShoppingCart size={13} /> Generate PO
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {matrix.vendors.map((v, vi) => {
                  const ev = matrix.evals[v];
                  const score = compliantCoverage(ev);
                  const note = selected.bids.find(b => b.vendorId === v && b.notes)?.notes;
                  const leadDays = ev?.maxLeadTime ?? 0;
                  const isSel = selectedVendor === v;
                  return (
                    <button key={`v-${vi}`} onClick={() => setSelectedVendor(isSel ? null : v)}
                      className={`text-left bg-[#0d1117] rounded-xl p-3.5 border transition-all ${isSel ? 'border-[#a78bfa] bg-[#a78bfa]/5 ring-1 ring-[#a78bfa]/40' : 'border-[#252e3a] hover:border-[#a78bfa]/40'}`}>
                      <div className="flex items-center justify-between mb-2">
                        <span className="text-[12px] font-bold text-[#e2e8f0]">{vName(v)}</span>
                        {isSel ? (
                          <span className="flex items-center gap-1 text-[9px] font-bold text-[#0a0d12] bg-[#a78bfa] px-2 py-0.5 rounded"><Check size={10} /> SELECTED</span>
                        ) : fullQuoteHint === v ? (
                          <span className="flex items-center gap-1 text-[9px] font-bold text-[#f5a623] bg-[#f5a623]/15 px-2 py-0.5 rounded"><Trophy size={10} /> LOWEST FULL QUOTE</span>
                        ) : null}
                      </div>
                      <div className="flex items-center gap-3 text-[9px] text-[#5a6878] mb-2">
                        <span className="flex items-center gap-1" title="Share of RFQ lines this vendor quoted compliantly"><ShieldCheck size={10} className={score >= 100 ? 'text-[#00e676]' : score >= 50 ? 'text-[#f5a623]' : 'text-[#ff3d3d]'} /> {score}% lines covered</span>
                        <span className="flex items-center gap-1"><Clock size={10} /> {leadDays ? `${leadDays}d lead` : 'lead —'}</span>
                        {note && <span className="flex items-center gap-1 truncate" title={note}><Truck size={10} /> {note.length > 18 ? `${note.slice(0, 18)}…` : note}</span>}
                      </div>
                      <div className="flex items-center justify-between">
                        <span className={`text-[9px] ${ev?.fullCoverage ? 'text-[#5a6878]' : 'text-[#f5a623]'}`}>{ev?.pricedLines ?? 0} of {selected.lineItems.length} items quoted{ev && ev.compliantLines < ev.pricedLines ? ` · ${ev.pricedLines - ev.compliantLines} non-compliant` : ''}</span>
                        <span className="font-mono text-[13px] font-bold text-[#f5a623]">{inr(ev?.total || 0)}</span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Line-wise — award summary */}
          {selected && matrix.vendors.length > 0 && canAward && awardMode === 'line' && (
            <div className="bg-[#161c24] border border-[#252e3a] rounded-xl p-4">
              <div className="flex items-center justify-between mb-3 gap-3 flex-wrap">
                <div>
                  <h4 className="text-[10px] font-bold uppercase tracking-wider text-[#5a6878]">Line-wise award</h4>
                  <p className="text-[10px] text-[#5a6878] mt-0.5">
                    {selected.lineItems.length - summary.unallocated.length} of {selected.lineItems.length} lines awarded
                    {summary.unallocated.length > 0 && <span className="text-[#f5a623]"> · {summary.unallocated.length} not awarded (left off every PO)</span>}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {Object.keys(lineChoice).length > 0 && <button onClick={() => setLineChoice({})} className="px-3 py-1.5 rounded-lg border border-[#252e3a] text-[#8899aa] text-[11px] hover:text-[#e2e8f0]">Clear</button>}
                  <button onClick={openPoDialog} disabled={!summary.byVendor.length}
                    className="px-4 py-1.5 rounded-lg bg-[#f5a623] text-[#0a0d12] text-[11px] font-bold hover:bg-[#e8991a] transition-all flex items-center gap-1.5 disabled:opacity-40 disabled:cursor-not-allowed">
                    <ShoppingCart size={13} /> Generate {summary.byVendor.length || ''} PO{summary.byVendor.length === 1 ? '' : 's'}
                  </button>
                </div>
              </div>
              {summary.byVendor.length === 0 ? (
                <div className="text-[11px] text-[#5a6878] py-3 text-center">No lines awarded yet — click a price in the matrix above.</div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  {summary.byVendor.map(g => (
                    <div key={g.vendorId} className="bg-[#0d1117] rounded-xl p-3.5 border border-[#a78bfa]/30">
                      <div className="flex items-center justify-between mb-1.5">
                        <span className="text-[12px] font-bold text-[#e2e8f0]">{vName(g.vendorId)}</span>
                        <span className="text-[9px] text-[#a78bfa] font-bold">1 PO</span>
                      </div>
                      <div className="text-[9px] text-[#5a6878] mb-2">
                        {g.lineItemIds.length} line{g.lineItemIds.length > 1 ? 's' : ''}: {g.lineItemIds.map(id => selected.lineItems.find(l => l.id === id)?.description).join(', ')}
                        {g.nonCompliant > 0 && <span className="text-[#ff3d3d]"> · {g.nonCompliant} non-compliant</span>}
                      </div>
                      <div className="flex items-center justify-between text-[10px]"><span className="text-[#5a6878]">Subtotal</span><span className="font-mono text-[#e2e8f0]">{inr(g.subtotal)}</span></div>
                    </div>
                  ))}
                </div>
              )}
              {summary.byVendor.length > 0 && (
                <div className="mt-3 flex items-center justify-end gap-4 text-[11px] flex-wrap">
                  {fullQuoteHint !== null && summary.unallocated.length === 0 && (
                    <span className="text-[#5a6878]">
                      vs lowest full quote ({vName(fullQuoteHint)}): {' '}
                      <span className={chosenPreTax <= hintPreTax ? 'text-[#00e676] font-semibold' : 'text-[#f5a623] font-semibold'}>
                        {chosenPreTax <= hintPreTax ? `${inr(hintPreTax - chosenPreTax)} lower` : `${inr(chosenPreTax - hintPreTax)} higher`}
                      </span>
                    </span>
                  )}
                  <span className="text-[#8899aa]">Chosen subtotal <span className="font-mono font-bold text-[#f5a623] text-[13px]">{inr(chosenPreTax)}</span></span>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Generate PO(s) — shared order configuration, per-vendor freight, checklist */}
      <Dialog open={poOpen} onOpenChange={setPoOpen}>
        <DialogContent aria-describedby={undefined} className="bg-[#161c24] border border-[#252e3a] text-[#e2e8f0] sm:max-w-3xl max-h-[90vh] overflow-y-auto">
          <DialogHeader className="border-b border-[#252e3a] pb-4">
            <DialogTitle className="text-[#f5a623] text-[16px]" style={{ fontFamily: "'Barlow Condensed', sans-serif" }}>
              Final Order Configuration — {summary.byVendor.length} PO{summary.byVendor.length === 1 ? '' : 's'}
            </DialogTitle>
            <p className="text-[11px] text-[#5a6878] mt-1">{selected?.rfqNo} · {summary.byVendor.map(g => vName(g.vendorId)).join(', ')} · {inr(summary.grandTotal)}</p>
          </DialogHeader>
          <div className="space-y-5 py-4">
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
              <div>
                <label className={lbl}>Destination Site *</label>
                <select value={poForm.siteId} onChange={e => setPoForm({ ...poForm, siteId: e.target.value, jobCode: '' })} className={inputCls}>
                  <option value="">Select site…</option>
                  {sites.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
              </div>
              <div>
                <label className={lbl}>Job Code *</label>
                <select value={poForm.jobCode} onChange={e => setPoForm({ ...poForm, jobCode: e.target.value })} className={inputCls}>
                  <option value="">Select job…</option>
                  {siteJobs.map(j => <option key={j.id} value={j.jobCode}>{j.jobCode}</option>)}
                </select>
              </div>
              <div>
                <label className={lbl}>PO Date</label>
                <input type="date" value={poForm.date} onChange={e => setPoForm({ ...poForm, date: e.target.value })} className={inputCls} />
              </div>
              <div>
                <label className={lbl}>Cost Center</label>
                <input value={poForm.costCenter} onChange={e => setPoForm({ ...poForm, costCenter: e.target.value })} className={inputCls} placeholder="CC-PROJ" />
              </div>
              <div>
                <label className={lbl}>Department</label>
                <input value={poForm.department} onChange={e => setPoForm({ ...poForm, department: e.target.value })} className={inputCls} />
              </div>
              <div>
                <label className={lbl}>Project Manager</label>
                <input value={poForm.projectManager} onChange={e => setPoForm({ ...poForm, projectManager: e.target.value })} className={inputCls} placeholder="Name" />
              </div>
              <div>
                <label className={lbl}>Payment Terms</label>
                <select value={poForm.paymentTerms} onChange={e => setPoForm({ ...poForm, paymentTerms: e.target.value })} className={inputCls}>
                  <option>Net 30</option><option>Net 45</option><option>Net 60</option><option>50% Advance</option><option>On Delivery</option>
                </select>
              </div>
              <div>
                <label className={lbl}>GST tax code</label>
                <select value={poForm.taxCodeId} onChange={e => setPoForm({ ...poForm, taxCodeId: e.target.value })} className={inputCls}>
                  <option value="">No GST</option>
                  {taxCodes.map(c => <option key={c.id} value={c.id}>{c.code} ({c.rate}%)</option>)}
                </select>
                {taxCodes.length === 0 && <div className="text-[10px] text-[#f5a623] mt-1">No approved tax codes yet — approve one in Finance to charge GST.</div>}
              </div>
            </div>
            <div>
              <label className={lbl}>Delivery / Special Instructions</label>
              <textarea rows={2} value={poForm.instructions} onChange={e => setPoForm({ ...poForm, instructions: e.target.value })} className={inputCls} placeholder="Deliver to Gate… site contact…" />
            </div>
            <div>
              <label className={lbl}>Award note (management decision)</label>
              <textarea rows={2} value={poForm.awardNote} onChange={e => setPoForm({ ...poForm, awardNote: e.target.value })} className={inputCls} placeholder="e.g. Line 3 to V2 despite higher price: shorter lead time" />
            </div>

            {/* Financial summary — one block per PO, freight per vendor */}
            <div className="bg-[#0a0d12] rounded-lg p-4 border border-[#1a2028]">
              <div className="text-[9px] uppercase tracking-wider text-[#5a6878] font-semibold mb-3">Financial Summary</div>
              <div className="space-y-3">
                {summary.byVendor.map(g => (
                  <div key={g.vendorId} className="border border-[#1a2028] rounded-lg p-3">
                    <div className="flex items-center justify-between mb-2">
                      <span className="text-[12px] font-bold text-[#e2e8f0]">{vName(g.vendorId)}</span>
                      <span className="text-[10px] text-[#5a6878]">{g.lineItemIds.length} line{g.lineItemIds.length > 1 ? 's' : ''}</span>
                    </div>
                    <div className="space-y-1 text-[11px]">
                      <div className="flex justify-between"><span className="text-[#8899aa]">Subtotal</span><span className="font-mono text-[#e2e8f0]">{inr(g.subtotal)}</span></div>
                      <div className="flex justify-between items-center gap-3">
                        <span className="text-[#8899aa]">Freight &amp; Handling (₹)</span>
                        <input type="number" min={0} value={freightByVendor[g.vendorId] ?? ''} placeholder="0"
                          onChange={e => setFreightByVendor(prev => ({ ...prev, [g.vendorId]: e.target.value === '' ? 0 : Math.max(0, Number(e.target.value)) }))}
                          className="w-28 bg-[#0d1117] border border-[#252e3a] rounded px-2 py-1 text-[11px] text-right font-mono text-[#e2e8f0] focus:border-[#a78bfa] focus:outline-none" />
                      </div>
                      <div className="flex justify-between"><span className="text-[#8899aa]">GST ({taxPercent}%)</span><span className="font-mono text-[#e2e8f0]">{inr(g.tax)}</span></div>
                      <div className="flex justify-between border-t border-[#252e3a] pt-1 mt-1"><span className="font-semibold text-[#e2e8f0]">PO Total</span><span className="font-mono font-bold text-[#e2e8f0]">{inr(g.total)}</span></div>
                    </div>
                  </div>
                ))}
                <div className="flex justify-between border-t border-[#252e3a] pt-2"><span className="text-[11px] font-bold text-[#f5a623] uppercase tracking-wider">Total across {summary.byVendor.length} PO{summary.byVendor.length === 1 ? '' : 's'}</span><span className="font-mono text-[14px] font-bold text-[#f5a623]">{inr(summary.grandTotal)}</span></div>
              </div>
            </div>

            {/* Checklist */}
            <div className="bg-[#0a0d12] rounded-lg p-4 border border-[#1a2028]">
              <div className="text-[9px] uppercase tracking-wider text-[#5a6878] font-semibold mb-2.5">Workbench Checklist</div>
              <div className="space-y-1.5 text-[11px]">
                {[
                  { ok: !!poForm.siteId && !!poForm.jobCode, label: 'Site & job code assigned' },
                  { ok: summary.unallocated.length === 0, label: summary.unallocated.length === 0 ? `All ${selected?.lineItems.length || 0} lines awarded` : `${summary.unallocated.length} line(s) not awarded: they will not go on any PO` },
                  { ok: nonCompliantPicked === 0, label: nonCompliantPicked === 0 ? 'All awarded lines are compliant' : `${nonCompliantPicked} awarded line(s) are marked non-compliant` },
                ].map(c => (
                  <div key={c.label} className="flex items-center gap-2">
                    <Check size={12} className={c.ok ? 'text-[#00e676]' : 'text-[#2e3a48]'} />
                    <span className={c.ok ? 'text-[#e2e8f0]' : 'text-[#f5a623]'}>{c.label}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
          <DialogFooter className="border-t border-[#252e3a] pt-4">
            <button onClick={() => setPoOpen(false)} className="h-9 px-4 rounded-lg border border-[#252e3a] text-[#8899aa] hover:text-[#e2e8f0] transition-all text-[11px] font-medium">Cancel</button>
            <button onClick={generatePOs} disabled={poSaving || !summary.byVendor.length}
              className="h-9 px-4 rounded-lg bg-[#f5a623] text-[#0a0d12] hover:bg-[#e8991a] transition-all text-[11px] font-bold flex items-center gap-1.5 disabled:opacity-50">
              {poSaving ? <Loader2 size={13} className="animate-spin" /> : <ShoppingCart size={13} />} Dispatch {summary.byVendor.length} PO{summary.byVendor.length === 1 ? '' : 's'}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function toRfq(r: any): RFQ {
  return {
    id: r.id, rfqNo: r.rfqNo, description: r.description || '', project: r.project || '', status: r.status || '',
    vendorIds: r.vendorIds || [], awardNote: r.awardNote ?? null, purchaseOrders: r.purchaseOrders || [],
    lineItems: (r.lineItems || [])
      .map((li: LineItem) => ({ id: li.id, description: li.description, qty: li.qty, unit: li.unit, awardedVendorId: li.awardedVendorId ?? null, awardedPoId: li.awardedPoId ?? null }))
      .sort((a: LineItem, b: LineItem) => a.id - b.id),
    bids: (r.bids || []).map((b: Bid) => ({ id: b.id, vendorId: b.vendorId, lineItemId: b.lineItemId, unitPrice: b.unitPrice, leadTime: b.leadTime, notes: b.notes, compliant: b.compliant })),
  };
}
