'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { FileCheck2, Download, Upload, CheckCircle2, AlertTriangle, ExternalLink } from 'lucide-react';
import { toast } from 'sonner';
import { finApi, PageHeader, Modal, Spinner, StatusBadge, inputCls, labelCls, btnPrimary, btnGhost, thCls, tableWrap, inr, fmtDate, todayISO, lastMonth } from './_fin-ui';
import { ExportButton } from './_import-export';
import { notifyFinanceDataChanged } from '@/store/erp-store';

interface Summary {
  outward: { count: number; b2bCount: number; b2cCount: number; taxable: number; igst: number; cgst: number; sgst: number; cess: number; outputTax: number };
  inward: { count: number; taxable: number; itc: number };
  netPayable: number;
  payments: { count: number; paidCash: number; itcUtilised: number; interestAndFees: number };
  balanceDue: number;
}
interface ReturnRow { returnType: string; period: string; status: string; arn: string | null; filedDate: string | null; filedBy: string | null; notes: string | null }
interface Outward { source: string; invoiceNo: string; date: string; ctin: string | null; party: string; pos: string | null; rate: number; taxable: number; igst: number; cgst: number; sgst: number; cess: number; value: number }
interface PeriodData { companyGstin: string; summary: Summary; outward: Outward[]; inward: any[]; returns: ReturnRow[] }

const DUE: Record<string, string> = { 'GSTR-1': '11th', 'GSTR-3B': '20th' };

export default function GstReturns({ initialTab = 'summary' }: { initialTab?: 'summary' | 'gstr1' | 'gstr2b' | 'history' }) {
  const [period, setPeriod] = useState(lastMonth());
  const [data, setData] = useState<PeriodData | null>(null);
  const [history, setHistory] = useState<ReturnRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<'summary' | 'gstr1' | 'gstr2b' | 'history'>(initialTab);
  const [filing, setFiling] = useState<ReturnRow | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [p, h] = await Promise.all([finApi<PeriodData>(`/api/fin/gst/returns?period=${period}`), finApi<ReturnRow[]>('/api/fin/gst/returns')]);
      if (p.success && p.data) setData(p.data); else { setData(null); toast.error(p.error || 'Failed to load GST data'); }
      if (h.success && h.data) setHistory(h.data);
    } finally {
      setLoading(false);
    }
  }, [period]);
  useEffect(() => { load(); }, [load]);

  const downloadJson = async () => {
    const res = await fetch(`/api/fin/gst/gstr1-json?period=${period}`, { cache: 'no-store' });
    if (!res.ok) { const j = await res.json().catch(() => ({})); toast.error(j.error || 'Could not build GSTR-1 JSON'); return; }
    const blob = await res.blob();
    const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') || '')?.[1] || `GSTR1_${period}.json`;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    URL.revokeObjectURL(a.href);
    toast.success('GSTR-1 JSON downloaded — upload it in the GST portal (Returns › GSTR-1 › Prepare offline)');
  };

  const setStatus = async (r: ReturnRow, status: 'Draft' | 'Ready') => {
    const notes = r.status === 'Filed' ? prompt('Reason for re-opening this filed return:') : r.notes;
    if (r.status === 'Filed' && !notes) return;
    const j = await finApi('/api/fin/gst/returns', 'PUT', { returnType: r.returnType, period, status, notes });
    if (j.success) { toast.success(`${r.returnType} marked ${status}`); load(); } else toast.error(j.error || 'Update failed');
  };

  const s = data?.summary;
  return (
    <div className="p-4">
      <PageHeader icon={FileCheck2} title="GST Returns & Filing" subtitle="Prepare GSTR-1 / GSTR-3B from posted invoices and bills, export GSTR-1 JSON for the portal, reconcile GSTR-2B and track filing." onRefresh={load}>
        <div className="flex items-center gap-1.5"><span className="text-[10px] uppercase text-[#5a6878] font-semibold">Period</span><input type="month" className={`${inputCls} w-[150px]`} value={period} max={todayISO().slice(0, 7)} onChange={e => setPeriod(e.target.value)} /></div>
      </PageHeader>

      {data && !data.companyGstin && (
        <div className="flex items-center gap-2 mb-3 px-3 py-2 rounded-lg border border-[#f5a623]/40 bg-[#f5a623]/10 text-[11px] text-[#f5a623]"><AlertTriangle size={13} /> Company GSTIN is not set — add it in Settings (GST) before exporting GSTR-1.</div>
      )}

      <div className="flex gap-1 mb-3">
        {([['summary', 'Summary & Filing'], ['gstr1', 'GSTR-1 Invoices'], ['gstr2b', 'GSTR-2B Reconciliation'], ['history', 'Filing History']] as const).map(([k, l]) => (
          <button key={k} onClick={() => setTab(k)} className={`px-3 py-1.5 rounded-lg text-[11px] font-semibold ${tab === k ? 'bg-[#f5a623]/15 text-[#f5a623]' : 'text-[#8899aa] hover:text-[#e2e8f0]'}`}>{l}</button>
        ))}
      </div>

      {loading ? <Spinner /> : !data || !s ? null : tab === 'summary' ? (
        <div className="space-y-3">
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-2">
            {[
              ['Outward taxable', s.outward.taxable, '#e2e8f0'], ['Output tax', s.outward.outputTax, '#ff7a45'], ['ITC available', s.inward.itc, '#00d4ff'],
              ['Net payable', s.netPayable, '#f5a623'], ['Balance still due', s.balanceDue, s.balanceDue > 0 ? '#ff3d3d' : '#00e676'],
            ].map(([l, v, c]) => (
              <div key={l as string} className="vc-stat-card"><div className="text-[9px] uppercase tracking-wider text-[#5a6878] font-semibold">{l}</div><div className="text-[15px] font-bold font-mono" style={{ color: c as string }}>{inr(v as number)}</div></div>
            ))}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            <div className="bg-[#161c24] border border-[#252e3a] rounded-xl p-3 text-[11px] space-y-1.5">
              <div className="text-[12px] font-semibold text-[#e2e8f0] mb-1">Tax break-up</div>
              {[['Invoices', `${s.outward.count} (${s.outward.b2bCount} B2B · ${s.outward.b2cCount} B2C)`], ['IGST', inr(s.outward.igst)], ['CGST', inr(s.outward.cgst)], ['SGST', inr(s.outward.sgst)], ['Cess', inr(s.outward.cess)],
                ['Purchase bills with ITC', String(s.inward.count)], ['Paid in cash (challans)', inr(s.payments.paidCash)], ['ITC utilised', inr(s.payments.itcUtilised)], ['Interest / late fee', inr(s.payments.interestAndFees)]].map(([k, v]) => (
                <div key={k} className="flex justify-between"><span className="text-[#8899aa]">{k}</span><span className="font-mono text-[#e2e8f0]">{v}</span></div>
              ))}
            </div>
            <div className="bg-[#161c24] border border-[#252e3a] rounded-xl overflow-hidden">
              <table className="w-full text-[11px]">
                <thead><tr className="bg-[#0a0d12] border-b border-[#252e3a]">{['Return', 'Due', 'Status', 'ARN / Filed', ''].map(h => <th key={h} className={thCls}>{h}</th>)}</tr></thead>
                <tbody className="divide-y divide-[#1a2028]">
                  {data.returns.map(r => (
                    <tr key={r.returnType}>
                      <td className="px-3 py-2.5 font-semibold text-[#e2e8f0]">{r.returnType}</td>
                      <td className="px-3 py-2.5 text-[#8899aa]">{DUE[r.returnType]} of next month</td>
                      <td className="px-3 py-2.5"><StatusBadge status={r.status} /></td>
                      <td className="px-3 py-2.5 text-[#8899aa]">{r.arn ? <><div className="font-mono text-[#e2e8f0]">{r.arn}</div><div className="text-[9px]">{fmtDate(r.filedDate)}</div></> : '—'}</td>
                      <td className="px-3 py-2.5">
                        <div className="flex gap-1 justify-end flex-wrap">
                          {r.returnType === 'GSTR-1' && <button onClick={downloadJson} className="text-[10px] px-2 py-1 rounded border border-[#252e3a] text-[#00d4ff] hover:bg-[#00d4ff]/10 flex items-center gap-1"><Download size={10} /> JSON</button>}
                          {r.status === 'Draft' && <button onClick={() => setStatus(r, 'Ready')} className="text-[10px] px-2 py-1 rounded border border-[#252e3a] text-[#8899aa] hover:text-[#e2e8f0]">Mark ready</button>}
                          {r.status !== 'Filed' && <button onClick={() => setFiling(r)} className="text-[10px] px-2 py-1 rounded bg-[#00e676]/15 text-[#00e676] font-semibold flex items-center gap-1"><CheckCircle2 size={10} /> Record filing</button>}
                          {r.status === 'Filed' && <button onClick={() => setStatus(r, 'Draft')} className="text-[10px] px-2 py-1 rounded border border-[#252e3a] text-[#8899aa] hover:text-[#e2e8f0]">Re-open</button>}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="px-3 py-2 border-t border-[#252e3a] text-[10px] text-[#5a6878] flex items-center gap-1">
                Filing is done on the GST portal; record the ARN here afterwards.
                <a href="https://www.gst.gov.in" target="_blank" rel="noopener noreferrer" className="text-[#00d4ff] inline-flex items-center gap-0.5 hover:underline">gst.gov.in <ExternalLink size={9} /></a>
              </div>
            </div>
          </div>
        </div>
      ) : tab === 'gstr1' ? (
        <>
          <div className="flex justify-end gap-2 mb-2">
            <ExportButton records={data.outward} filename={`gstr1-${period}`} columns={[
              { header: 'Source', accessor: 'source' }, { header: 'Invoice No', accessor: 'invoiceNo' }, { header: 'Date', accessor: r => String(r.date).slice(0, 10) },
              { header: 'GSTIN', accessor: r => r.ctin || 'Unregistered' }, { header: 'Party', accessor: 'party' }, { header: 'POS', accessor: r => r.pos || '' }, { header: 'Rate %', accessor: 'rate' },
              { header: 'Taxable', accessor: 'taxable' }, { header: 'IGST', accessor: 'igst' }, { header: 'CGST', accessor: 'cgst' }, { header: 'SGST', accessor: 'sgst' }, { header: 'Cess', accessor: 'cess' }, { header: 'Invoice Value', accessor: 'value' },
            ]} />
            <button onClick={downloadJson} className={btnPrimary}><Download size={13} /> GSTR-1 JSON</button>
          </div>
          <div className={tableWrap}>
            <table className="w-full text-[11px]">
              <thead><tr className="bg-[#0a0d12] border-b border-[#252e3a]">{['Invoice', 'Date', 'Customer', 'GSTIN', 'POS', 'Rate', 'Taxable', 'IGST', 'CGST', 'SGST', 'Value', 'Section'].map(h => <th key={h} className={thCls}>{h}</th>)}</tr></thead>
              <tbody className="divide-y divide-[#1a2028]">
                {data.outward.map(d => (
                  <tr key={`${d.source}-${d.invoiceNo}`}>
                    <td className="px-3 py-1.5 font-mono text-[#f5a623]">{d.invoiceNo}<div className="text-[9px] text-[#5a6878] font-sans">{d.source}</div></td>
                    <td className="px-3 py-1.5 text-[#8899aa] whitespace-nowrap">{fmtDate(d.date)}</td>
                    <td className="px-3 py-1.5 text-[#e2e8f0]">{d.party}</td>
                    <td className="px-3 py-1.5 font-mono text-[10px] text-[#8899aa]">{d.ctin || <span className="text-[#5a6878]">Unregistered</span>}</td>
                    <td className="px-3 py-1.5 text-[#8899aa]">{d.pos || '—'}</td>
                    <td className="px-3 py-1.5 text-[#8899aa]">{d.rate}%</td>
                    {[d.taxable, d.igst, d.cgst, d.sgst, d.value].map((v, i) => <td key={i} className="px-3 py-1.5 font-mono text-[#e2e8f0] whitespace-nowrap">{inr(v)}</td>)}
                    <td className="px-3 py-1.5 text-[10px] text-[#8899aa]">{d.ctin ? 'B2B' : (d.pos && data.companyGstin && d.pos !== data.companyGstin.slice(0, 2) && d.value > 100000) ? 'B2CL' : 'B2CS'}</td>
                  </tr>
                ))}
                {data.outward.length === 0 && <tr><td colSpan={12} className="px-3 py-10 text-center text-[#5a6878]">No outward invoices in {period}.</td></tr>}
              </tbody>
            </table>
          </div>
          <p className="text-[10px] text-[#5a6878] mt-2">Includes Finance invoices with an approved tax code and Sales tax invoices (not Draft / Cancelled). Credit notes, exports, nil-rated and amendment tables are not included in the JSON — add them in the portal if needed.</p>
        </>
      ) : tab === 'gstr2b' ? (
        <Gstr2b period={period} />
      ) : (
        <div className={tableWrap}>
          <table className="w-full text-[11px]">
            <thead><tr className="bg-[#0a0d12] border-b border-[#252e3a]">{['Period', 'Return', 'Status', 'ARN', 'Filed on', 'By', 'Notes'].map(h => <th key={h} className={thCls}>{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-[#1a2028]">
              {history.map(r => (
                <tr key={`${r.period}-${r.returnType}`} className="hover:bg-[#141920] cursor-pointer" onClick={() => { setPeriod(r.period); setTab('summary'); }}>
                  <td className="px-3 py-2 font-mono text-[#e2e8f0]">{r.period}</td><td className="px-3 py-2 text-[#e2e8f0]">{r.returnType}</td><td className="px-3 py-2"><StatusBadge status={r.status} /></td>
                  <td className="px-3 py-2 font-mono text-[#8899aa]">{r.arn || '—'}</td><td className="px-3 py-2 text-[#8899aa]">{fmtDate(r.filedDate)}</td><td className="px-3 py-2 text-[#8899aa]">{r.filedBy || '—'}</td><td className="px-3 py-2 text-[#8899aa]">{r.notes || ''}</td>
                </tr>
              ))}
              {history.length === 0 && <tr><td colSpan={7} className="px-3 py-10 text-center text-[#5a6878]">No returns tracked yet.</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {filing && <FilingForm row={filing} period={period} onClose={() => setFiling(null)} onSaved={() => { setFiling(null); notifyFinanceDataChanged(); load(); }} />}
    </div>
  );
}

function FilingForm({ row, period, onClose, onSaved }: { row: ReturnRow; period: string; onClose: () => void; onSaved: () => void }) {
  const [arn, setArn] = useState('');
  const [filedDate, setFiledDate] = useState(todayISO());
  const [lockBooks, setLockBooks] = useState(row.returnType === 'GSTR-3B');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true);
    const j = await finApi('/api/fin/gst/returns', 'PUT', { returnType: row.returnType, period, status: 'Filed', arn, filedDate, lockBooks, notes });
    setSaving(false);
    if (j.success) { toast.success(`${row.returnType} for ${period} recorded as filed`); onSaved(); } else toast.error(j.error || 'Save failed');
  };
  return (
    <Modal title={`Record filing — ${row.returnType} ${period}`} onClose={onClose}
      footer={<><button onClick={onClose} className={btnGhost}>Cancel</button><button onClick={save} disabled={saving} className={btnPrimary}>{saving ? 'Saving…' : 'Mark as Filed'}</button></>}>
      <p className="text-[11px] text-[#8899aa]">File the return on the GST portal first, then enter the acknowledgement reference number (ARN) it shows.</p>
      <div className="grid grid-cols-2 gap-3">
        <div><label className={labelCls}>ARN</label><input className={inputCls} value={arn} onChange={e => setArn(e.target.value.toUpperCase())} placeholder="e.g. AA2212260123456" autoFocus /></div>
        <div><label className={labelCls}>Filed on</label><input type="date" className={inputCls} value={filedDate} max={todayISO()} onChange={e => setFiledDate(e.target.value)} /></div>
      </div>
      <div><label className={labelCls}>Notes</label><input className={inputCls} value={notes} onChange={e => setNotes(e.target.value)} placeholder="Optional" /></div>
      <label className="flex items-start gap-2 text-[11px] text-[#e2e8f0]">
        <input type="checkbox" className="accent-[#f5a623] mt-0.5" checked={lockBooks} onChange={e => setLockBooks(e.target.checked)} />
        <span>Lock the books up to the end of {period} so the filed figures can't change <span className="text-[#5a6878]">(needs approver rights; only moves the lock date forward)</span></span>
      </label>
    </Modal>
  );
}

function Gstr2b({ period }: { period: string }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<any>(null);
  const [view, setView] = useState<'mismatched' | 'onlyInPortal' | 'onlyInBooks' | 'matched' | 'booksWithoutGstin'>('mismatched');
  useEffect(() => { setResult(null); }, [period]);

  const upload = async (file: File) => {
    setBusy(true);
    try {
      const data = JSON.parse(await file.text());
      const j = await finApi('/api/fin/gst/gstr2b', 'POST', { period, data });
      if (j.success) setResult(j.data); else toast.error(j.error || 'Reconciliation failed');
    } catch { toast.error('That file is not valid JSON'); }
    finally { setBusy(false); if (fileRef.current) fileRef.current.value = ''; }
  };

  const LABELS = { mismatched: 'Amount mismatch', onlyInPortal: 'In 2B, not in books', onlyInBooks: 'In books, not in 2B', matched: 'Matched', booksWithoutGstin: 'Bills missing GSTIN / invoice no.' } as const;
  const list: any[] = result ? result[view] : [];
  return (
    <div className="space-y-3">
      <div className="bg-[#161c24] border border-[#252e3a] rounded-xl p-4 flex items-center gap-3 flex-wrap">
        <div className="text-[11px] text-[#8899aa] flex-1 min-w-[260px]">Download GSTR-2B for <span className="text-[#e2e8f0] font-semibold">{period}</span> from the GST portal (Returns › GSTR-2B › Download JSON) and upload it here. Invoices are matched to ITC-eligible purchase bills by supplier GSTIN + supplier invoice number.</div>
        <input ref={fileRef} type="file" accept=".json,application/json" className="hidden" onChange={e => e.target.files?.[0] && upload(e.target.files[0])} />
        <button onClick={() => fileRef.current?.click()} disabled={busy} className={btnPrimary}><Upload size={13} /> {busy ? 'Matching…' : 'Upload GSTR-2B JSON'}</button>
      </div>
      {result && (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
            <div className="vc-stat-card"><div className="text-[9px] uppercase text-[#5a6878] font-semibold">ITC as per 2B</div><div className="text-[15px] font-bold font-mono text-[#00d4ff]">{inr(result.totals.portalTax)}</div></div>
            <div className="vc-stat-card"><div className="text-[9px] uppercase text-[#5a6878] font-semibold">ITC as per books</div><div className="text-[15px] font-bold font-mono text-[#e2e8f0]">{inr(result.totals.booksTax)}</div></div>
            <div className="vc-stat-card"><div className="text-[9px] uppercase text-[#5a6878] font-semibold">Matched ITC</div><div className="text-[15px] font-bold font-mono text-[#00e676]">{inr(result.totals.matchedTax)}</div></div>
            <div className="vc-stat-card"><div className="text-[9px] uppercase text-[#5a6878] font-semibold">Difference</div><div className="text-[15px] font-bold font-mono text-[#f5a623]">{inr(result.totals.portalTax - result.totals.booksTax)}</div></div>
          </div>
          <div className="flex gap-1 flex-wrap">
            {(Object.keys(LABELS) as (keyof typeof LABELS)[]).map(k => (
              <button key={k} onClick={() => setView(k)} className={`px-2.5 py-1 rounded-lg text-[11px] ${view === k ? 'bg-[#f5a623]/15 text-[#f5a623] font-semibold' : 'text-[#8899aa] hover:text-[#e2e8f0]'}`}>{LABELS[k]} ({result[k].length})</button>
            ))}
          </div>
          <div className={tableWrap}>
            <table className="w-full text-[11px]">
              <thead><tr className="bg-[#0a0d12] border-b border-[#252e3a]">{(view === 'onlyInPortal' ? ['Supplier', 'GSTIN', 'Invoice', 'Date', 'Taxable', 'Tax'] : view === 'onlyInBooks' || view === 'booksWithoutGstin' ? ['Bill', 'Vendor', 'GSTIN', 'Supplier inv.', 'Taxable', 'Tax'] : ['Supplier', 'GSTIN', 'Invoice', 'Bill', 'Tax (2B)', 'Tax (books)', 'Diff']).map(h => <th key={h} className={thCls}>{h}</th>)}</tr></thead>
              <tbody className="divide-y divide-[#1a2028]">
                {list.map((r, i) => view === 'onlyInPortal' ? (
                  <tr key={i}><td className="px-3 py-1.5 text-[#e2e8f0]">{r.supplier}</td><td className="px-3 py-1.5 font-mono text-[10px] text-[#8899aa]">{r.ctin}</td><td className="px-3 py-1.5 font-mono text-[#e2e8f0]">{r.invoiceNo}</td><td className="px-3 py-1.5 text-[#8899aa]">{r.date}</td><td className="px-3 py-1.5 font-mono">{inr(r.taxable)}</td><td className="px-3 py-1.5 font-mono text-[#00d4ff]">{inr(r.tax)}</td></tr>
                ) : view === 'onlyInBooks' || view === 'booksWithoutGstin' ? (
                  <tr key={i}><td className="px-3 py-1.5 font-mono text-[#f5a623]">{r.billNo}</td><td className="px-3 py-1.5 text-[#e2e8f0]">{r.vendor}</td><td className="px-3 py-1.5 font-mono text-[10px] text-[#8899aa]">{r.gstin || <span className="text-[#ff3d3d]">missing</span>}</td><td className="px-3 py-1.5 font-mono text-[#8899aa]">{r.supplierInvoiceNo || <span className="text-[#ff3d3d]">missing</span>}</td><td className="px-3 py-1.5 font-mono">{inr(r.taxable)}</td><td className="px-3 py-1.5 font-mono text-[#e2e8f0]">{inr(r.tax)}</td></tr>
                ) : (
                  <tr key={i}><td className="px-3 py-1.5 text-[#e2e8f0]">{r.supplier}</td><td className="px-3 py-1.5 font-mono text-[10px] text-[#8899aa]">{r.gstin}</td><td className="px-3 py-1.5 font-mono text-[#e2e8f0]">{r.invoiceNo}</td><td className="px-3 py-1.5 font-mono text-[#f5a623]">{r.billNo}</td><td className="px-3 py-1.5 font-mono">{inr(r.portalTax)}</td><td className="px-3 py-1.5 font-mono">{inr(r.booksTax)}</td><td className={`px-3 py-1.5 font-mono ${Math.abs(r.taxDiff) > 1 ? 'text-[#ff3d3d]' : 'text-[#00e676]'}`}>{inr(r.taxDiff)}</td></tr>
                ))}
                {list.length === 0 && <tr><td colSpan={7} className="px-3 py-8 text-center text-[#5a6878]">Nothing here.</td></tr>}
              </tbody>
            </table>
          </div>
          <p className="text-[10px] text-[#5a6878]">"In 2B, not in books": supplier filed but the bill isn't booked or ITC isn't reviewed. "In books, not in 2B": ITC you claimed that the supplier hasn't reported yet — follow up before claiming it in GSTR-3B.</p>
        </>
      )}
    </div>
  );
}
