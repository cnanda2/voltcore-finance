'use client';
/**
 * Petty cash expense report, shared by HO and Site Petty Cash: money paid out,
 * totalled by expense head, for the screen's site / category and period, and
 * narrowed by head, job code and PO. Click a head to list its transactions.
 * Excel (exceljs) and PDF (jspdf + autotable) exports carry the same filters.
 * Heads are whatever the entries use; nothing is assumed.
 */
import { useMemo, useState } from 'react';
import { BarChart3, Download, FileText, ChevronRight, ChevronDown } from 'lucide-react';
import { toast } from 'sonner';
import { day } from './petty-cash-period';

export interface ReportRow {
  id: number; date: string; voucherNo: string; head: string; amount: number;
  job: string; po: string; place: string; description: string;
}

const ALL = '';
const NONE = '(none)';
const inr = (n: number) => '₹' + (n ?? 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const rs = (n: number) => 'Rs. ' + (n ?? 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const uniq = (v: string[]) => [...new Set(v.map(x => x || NONE))].sort((a, b) => (a === NONE ? 1 : b === NONE ? -1 : a.localeCompare(b)));

function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export default function PettyCashReport({ rows, title, scope, periodName, placeLabel, fileBase }: {
  rows: ReportRow[]; // already limited to the screen's site / category and period
  title: string; scope: string; periodName: string; placeLabel: string; fileBase: string;
}) {
  const [head, setHead] = useState(ALL);
  const [job, setJob] = useState(ALL);
  const [po, setPo] = useState(ALL);
  const [open, setOpen] = useState<string | null>(null);

  const is = (want: string, v: string) => want === ALL || (v || NONE) === want;
  const filtered = useMemo(() => rows.filter(r => is(head, r.head) && is(job, r.job) && is(po, r.po)), [rows, head, job, po]);
  const byHead = useMemo(() => {
    const m = new Map<string, { head: string; count: number; total: number; rows: ReportRow[] }>();
    for (const r of filtered) {
      const k = r.head || NONE;
      const g = m.get(k) ?? { head: k, count: 0, total: 0, rows: [] };
      g.count++;
      g.total = Math.round((g.total + r.amount) * 100) / 100;
      g.rows.push(r);
      m.set(k, g);
    }
    for (const g of m.values()) g.rows.sort((a, b) => day(b.date).localeCompare(day(a.date)) || b.id - a.id);
    return [...m.values()].sort((a, b) => b.total - a.total);
  }, [filtered]);
  const grand = Math.round(filtered.reduce((t, r) => t + r.amount, 0) * 100) / 100;

  const filterText = [scope, periodName, head && `Head: ${head}`, job && `Job: ${job}`, po && `PO: ${po}`].filter(Boolean).join(' · ');
  const txHeaders = ['Date', 'Voucher', 'Head', placeLabel, 'Job Code', 'PO No', 'Description', 'Amount'];
  const txRow = (r: ReportRow) => [day(r.date), r.voucherNo, r.head, r.place, r.job, r.po, r.description];
  const allTx = byHead.flatMap(g => g.rows);

  const exportExcel = async () => {
    if (!filtered.length) { toast.error('Nothing to export for this selection'); return; }
    try {
      const ExcelJS = (await import('exceljs')).default;
      const wb = new ExcelJS.Workbook();
      const style = (ws: any) => {
        const h = ws.getRow(3);
        h.font = { bold: true, color: { argb: 'FFFFFFFF' } };
        h.eachCell((c: any) => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2E75B6' } }; });
      };
      const sum = wb.addWorksheet('By head');
      sum.addRow([title]).font = { bold: true, size: 13 };
      sum.addRow([filterText]);
      sum.addRow(['Expense Head', 'Entries', 'Total']);
      for (const g of byHead) sum.addRow([g.head, g.count, g.total]);
      sum.addRow(['Grand total', filtered.length, grand]).font = { bold: true };
      sum.columns = [{ width: 32 }, { width: 10 }, { width: 16 }];
      sum.getColumn(3).numFmt = '#,##0.00';
      style(sum);
      const tx = wb.addWorksheet('Transactions');
      tx.addRow([title]).font = { bold: true, size: 13 };
      tx.addRow([filterText]);
      tx.addRow(txHeaders);
      for (const r of allTx) tx.addRow([...txRow(r), r.amount]);
      tx.addRow(['Grand total', '', '', '', '', '', '', grand]).font = { bold: true };
      tx.columns = [{ width: 12 }, { width: 22 }, { width: 24 }, { width: 18 }, { width: 18 }, { width: 18 }, { width: 40 }, { width: 14 }];
      tx.getColumn(8).numFmt = '#,##0.00';
      style(tx);
      const buf = await wb.xlsx.writeBuffer();
      save(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), `${fileBase}.xlsx`);
      toast.success('Report downloaded');
    } catch {
      toast.error('Excel export failed');
    }
  };

  const exportPdf = async () => {
    if (!filtered.length) { toast.error('Nothing to export for this selection'); return; }
    try {
      const { jsPDF } = await import('jspdf');
      const autoTable = (await import('jspdf-autotable')).default;
      const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
      doc.setFontSize(13);
      doc.text(title, 30, 30);
      doc.setFontSize(9);
      doc.text(filterText, 30, 44);
      const head = { fillColor: [22, 28, 36] as [number, number, number], textColor: [255, 255, 255] as [number, number, number], fontStyle: 'bold' as const };
      autoTable(doc, {
        head: [['Expense Head', 'Entries', 'Total']],
        body: [...byHead.map(g => [g.head, String(g.count), rs(g.total)]), ['Grand total', String(filtered.length), rs(grand)]],
        startY: 54, styles: { fontSize: 8, cellPadding: 3 }, headStyles: head, margin: { left: 30, right: 30 },
        columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right' } }, tableWidth: 360,
        didParseCell: (d: any) => { if (d.section === 'body' && d.row.index === byHead.length) d.cell.styles.fontStyle = 'bold'; },
      });
      autoTable(doc, {
        head: [txHeaders],
        body: allTx.map(r => [...txRow(r), rs(r.amount)]),
        startY: (doc as any).lastAutoTable.finalY + 18, styles: { fontSize: 7, cellPadding: 2.5 }, headStyles: head,
        alternateRowStyles: { fillColor: [245, 247, 250] }, margin: { left: 30, right: 30 }, columnStyles: { 7: { halign: 'right' } },
      });
      doc.save(`${fileBase}.pdf`);
      toast.success('Report downloaded');
    } catch {
      toast.error('PDF export failed');
    }
  };

  const sel = 'bg-[#0f1318] border border-[#252e3a] rounded-lg px-2.5 py-1.5 text-[11px] text-[#e2e8f0] focus:border-[#f5a623] focus:outline-none max-w-[220px]';
  const th = 'text-left py-2 px-3 text-[#5a6878] font-semibold uppercase tracking-wider text-[9px] whitespace-nowrap';
  const filters: [string, string, string, (v: string) => void, string[]][] = [
    ['Expense head', 'All expense heads', head, setHead, uniq(rows.map(r => r.head))],
    ['Job code', 'All job codes', job, setJob, uniq(rows.map(r => r.job))],
    ['PO', 'All POs', po, setPo, uniq(rows.map(r => r.po))],
  ];

  return (
    <div className="vc-panel">
      <div className="vc-panel-header flex-wrap">
        <BarChart3 size={15} className="text-[#f5a623]" />
        <span className="text-[12px] font-semibold text-[#e2e8f0]">{title} · {periodName}</span>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {filters.map(([label, allLabel, value, set, options]) => (
            <select key={label} value={value} onChange={e => { set(e.target.value); setOpen(null); }} className={sel} aria-label={label}>
              <option value={ALL}>{allLabel}</option>
              {options.map(o => <option key={o} value={o}>{o}</option>)}
            </select>
          ))}
          {(head || job || po) && <button onClick={() => { setHead(ALL); setJob(ALL); setPo(ALL); }} className="text-[11px] text-[#f5a623] hover:underline">Clear</button>}
          <button onClick={exportExcel} className="vc-btn-ghost flex items-center gap-1.5"><Download size={13} /> Excel</button>
          <button onClick={exportPdf} className="vc-btn-ghost flex items-center gap-1.5"><FileText size={13} /> PDF</button>
        </div>
      </div>
      <div className="px-4 py-1.5 text-[10px] text-[#5a6878]">{scope} · paid out only · click a head to see its transactions</div>
      <div className="overflow-x-auto">
        <table className="w-full text-[11px]">
          <thead><tr className="bg-[#0f1318]"><th className={th}>Expense Head</th><th className={`${th} text-right`}>Entries</th><th className={`${th} text-right`}>Total</th></tr></thead>
          <tbody className="divide-y divide-[#1a2028]">
            {byHead.map(g => (
              <FragmentRows key={g.head} open={open === g.head} onToggle={() => setOpen(open === g.head ? null : g.head)} group={g} placeLabel={placeLabel} />
            ))}
            {byHead.length === 0 && <tr><td colSpan={3} className="py-8 text-center text-[#5a6878]">{rows.length ? 'No expenses match these filters' : 'No expenses in this period'}</td></tr>}
          </tbody>
          {byHead.length > 0 && (
            <tfoot><tr className="border-t border-[#252e3a] bg-[#0f1318] font-semibold">
              <td className="px-3 py-2 text-[#8899aa]">Grand total</td>
              <td className="px-3 py-2 text-right font-mono text-[#e2e8f0]">{filtered.length}</td>
              <td className="px-3 py-2 text-right font-mono text-[#e2e8f0]">{inr(grand)}</td>
            </tr></tfoot>
          )}
        </table>
      </div>
    </div>
  );
}

function FragmentRows({ group, open, onToggle, placeLabel }: {
  group: { head: string; count: number; total: number; rows: ReportRow[] }; open: boolean; onToggle: () => void; placeLabel: string;
}) {
  const th = 'text-left py-1.5 px-2 text-[#5a6878] font-semibold uppercase tracking-wider text-[9px] whitespace-nowrap';
  return (
    <>
      <tr onClick={onToggle} className="cursor-pointer hover:bg-[#141920]" aria-expanded={open}>
        <td className="px-3 py-2 text-[#e2e8f0]"><span className="inline-flex items-center gap-1.5">{open ? <ChevronDown size={12} className="text-[#f5a623]" /> : <ChevronRight size={12} className="text-[#5a6878]" />}{group.head}</span></td>
        <td className="px-3 py-2 text-right font-mono text-[#8899aa]">{group.count}</td>
        <td className="px-3 py-2 text-right font-mono text-[#e2e8f0]">{inr(group.total)}</td>
      </tr>
      {open && (
        <tr><td colSpan={3} className="bg-[#0f1318]/60 px-6 py-2">
          <div className="max-h-[360px] overflow-auto">
            <table className="w-full min-w-max text-[11px]">
              <thead><tr>{['Date', 'Voucher', placeLabel, 'Job Code', 'PO No', 'Description', 'Amount'].map(h => <th key={h} className={`${th} ${h === 'Amount' ? 'text-right' : ''}`}>{h}</th>)}</tr></thead>
              <tbody className="divide-y divide-[#1a2028]">
                {group.rows.map(r => (
                  <tr key={r.id}>
                    <td className="whitespace-nowrap px-2 py-1.5 font-mono text-[#8899aa]">{day(r.date)}</td>
                    <td className="whitespace-nowrap px-2 py-1.5 font-mono text-[#f5a623]">{r.voucherNo}</td>
                    <td className="whitespace-nowrap px-2 py-1.5 text-[#8899aa]">{r.place || '—'}</td>
                    <td className="whitespace-nowrap px-2 py-1.5 font-mono text-[#8899aa]">{r.job || '—'}</td>
                    <td className="whitespace-nowrap px-2 py-1.5 font-mono text-[#8899aa]">{r.po || '—'}</td>
                    <td className="max-w-[360px] truncate px-2 py-1.5 text-[#e2e8f0]" title={r.description}>{r.description}</td>
                    <td className="whitespace-nowrap px-2 py-1.5 text-right font-mono text-[#e2e8f0]">{inr(r.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </td></tr>
      )}
    </>
  );
}
