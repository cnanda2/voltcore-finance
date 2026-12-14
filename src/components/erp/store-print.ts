// Store document printing — shared utility for Site Store Management.
// Every public function takes the data record + CompanyProfile and either
// opens a print window (openPrintWindow) or returns an HTML string.
// All user values MUST pass through esc() before going into the page.

import type { CompanyProfile } from '@/hooks/use-company-profile';

export const esc = (s: any): string =>
  String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export const fmtDate = (d: any): string =>
  !d ? '—' : new Date(d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
export const num = (n: any, dec = 2): string =>
  (Number(n) || 0).toLocaleString('en-IN', { minimumFractionDigits: dec, maximumFractionDigits: dec });
export const inr = (n: any): string => '₹' + num(n);

function header(profile: CompanyProfile, docTitle: string): string {
  const logo = profile.logoUrl
    ? `<img src="${profile.logoUrl}" alt="Logo" style="height:40px;max-width:120px;object-fit:contain"/>`
    : `<div style="width:40px;height:40px;background:#ffb300;color:#2d1600;display:flex;align-items:center;justify-content:center;border-radius:4px;font-weight:bold;font-size:18px">V</div>`;
  const name = esc(profile.name || 'VoltCore Engineering Pvt Ltd');
  const tag = esc(profile.tagline || 'HEAVY FABRICATION & ENGINEERING');
  const addr = esc(profile.address || '');
  const gst = profile.gstin ? ` · GSTIN: ${esc(profile.gstin)}` : '';
  const pan = profile.pan ? ` · PAN: ${esc(profile.pan)}` : '';
  return `<div style="display:flex;justify-content:space-between;align-items:flex-start;border-bottom:2px solid #ffb300;padding-bottom:8px;margin-bottom:12px">
    <div style="display:flex;align-items:center;gap:10px">
      ${logo}
      <div>
        <div style="font-size:20px;font-weight:700;color:#ffb300;line-height:1.1">${name}</div>
        <div style="font-size:10px;font-weight:600;letter-spacing:.5px;text-transform:uppercase;color:#544435">${tag}</div>
        <div style="font-size:11px;color:#544435;margin-top:3px">${addr}${gst}${pan}</div>
      </div>
    </div>
    <div style="font-size:18px;font-weight:700;text-transform:uppercase;letter-spacing:1px;text-align:right;color:#191c1e">${esc(docTitle)}</div>
  </div>`;
}

function metaGrid(pairs: [string, string][]): string {
  const rows = pairs.map(([k, v]) =>
    `<div><span style="color:#877363;font-size:10px">${esc(k)}: </span><span style="font-weight:600;font-size:11px">${v}</span></div>`
  ).join('');
  return `<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:4px 16px;margin-bottom:12px">${rows}</div>`;
}

function sigRow(labels: string[]): string {
  const boxes = labels.map(l =>
    `<div style="flex:1;padding:28px 10px 6px;border-right:1px solid #ddd;text-align:center;font-size:11px;color:#544435;border-top:1px solid #191c1e;margin-top:4px">${esc(l)}</div>`
  ).join('');
  return `<div style="display:flex;gap:0;margin-top:20px;border-top:1px solid #eceef0;padding-top:12px">${boxes}</div>`;
}

function tHead(cols: string[]): string {
  return '<thead><tr>' + cols.map(c =>
    `<th style="font-size:10px;font-weight:600;text-transform:uppercase;letter-spacing:.4px;color:#544435;text-align:left;padding:7px 8px;background:#f0f1f2;border-bottom:1px solid #d0d3d6">${esc(c)}</th>`
  ).join('') + '</tr></thead>';
}

function tCell(v: string, right = false, bold = false): string {
  return `<td style="font-size:11px;padding:6px 8px;border-bottom:1px solid #eceef0;vertical-align:top${right ? ';text-align:right;font-variant-numeric:tabular-nums' : ''}${bold ? ';font-weight:700' : ''}">${v}</td>`;
}

function footer(profile: CompanyProfile): string {
  const note = esc(profile.footerNote || 'This is a system-generated document. E. & O.E.');
  const date = new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
  return `<div style="font-size:10px;color:#877363;text-align:center;margin-top:14px;border-top:1px solid #eceef0;padding-top:6px">${note} · Printed on ${esc(date)}</div>`;
}

function shell(title: string, body: string, profile: CompanyProfile, landscape: boolean): string {
  const w = landscape ? '297mm' : '210mm';
  const h = landscape ? '210mm' : '297mm';
  const page = landscape ? 'A4 landscape' : 'A4 portrait';
  return `<!DOCTYPE html><html lang="en"><head>
<meta charset="utf-8"/><title>${esc(title)}</title>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet"/>
<style>
  *{box-sizing:border-box;margin:0;padding:0}
  body{font-family:'Inter',sans-serif;background:#f7f9fb;color:#191c1e;-webkit-font-smoothing:antialiased}
  .a4{width:${w};min-height:${h};padding:12mm 14mm;margin:16px auto;background:white;box-shadow:0 2px 8px rgba(0,0,0,.1)}
  table{width:100%;border-collapse:collapse}
  @media print{body{background:white}.no-print{display:none!important}.a4{margin:0;box-shadow:none;padding:8mm 10mm}@page{size:${page};margin:0}}
</style></head>
<body>
<div class="a4">
  ${header(profile, title)}
  ${body}
  ${footer(profile)}
</div>
<div style="text-align:center;margin:16px" class="no-print">
  <button onclick="window.print()" style="padding:8px 20px;background:#ffb300;color:#2d1600;border:none;border-radius:6px;font-size:13px;font-weight:600;cursor:pointer">Print / Save PDF</button>
  <button onclick="window.close()" style="padding:8px 16px;background:#e0e3e5;border:none;border-radius:6px;font-size:13px;cursor:pointer;color:#191c1e;margin-left:8px">Close</button>
</div>
</body></html>`;
}

export function openPrintWindow(title: string, body: string, profile: CompanyProfile, opts?: { landscape?: boolean }) {
  const win = window.open('', '_blank');
  if (!win) { alert('Allow pop-ups to print this document.'); return; }
  win.document.write(shell(title, body, profile, opts?.landscape ?? false));
  win.document.close();
}

// ── GRN Slip ───────────────────────────────────────────────────────────
export function printGrn(r: any, profile: CompanyProfile) {
  const lines = r.lines ?? [];
  const totalAccepted = lines.reduce((s: number, l: any) => s + (Number(l.qtyAccepted) || 0), 0);
  const totalValue = lines.reduce((s: number, l: any) => s + (Number(l.amount) || 0), 0);
  const rows = lines.map((l: any) => `<tr>
    ${tCell(esc(l.item?.sku || l.itemId))}
    ${tCell(esc(l.item?.name || '—'))}
    ${tCell(esc(l.materialCategory || '—'))}
    ${tCell(num(l.qtyReceived, 0), true)}
    ${tCell(num(l.qtyAccepted ?? l.qtyReceived, 0), true)}
    ${tCell(num(l.qtyRejected ?? 0, 0), true)}
    ${tCell(esc(l.inspectionStatus || '—'))}
    ${tCell(inr(l.rate), true)}
    ${tCell(inr(l.amount), true, true)}
  </tr>`).join('');
  const body = `
  ${metaGrid([
    ['GRN No', esc(r.grnNo)], ['Date', fmtDate(r.grnDate)], ['Time', esc(r.timeOfReceipt || '—')],
    ['Site', esc(r.site?.siteCode || '—')], ['PO No', esc(r.po?.poNo || '—')], ['Store Location', esc(r.storeLocation || '—')],
    ['Vendor / Supplier', esc(r.vendorName || r.po?.vendorName || '—')], ['Challan No', esc(r.dcNo || '—')], ['Invoice No', esc(r.invoiceNo || '—')],
    ['Gate Entry No', esc(r.gateEntryNo || '—')], ['Vehicle No', esc(r.vehicleNo || '—')], ['LR / Transporter', esc(r.lrDetails || '—')],
    ['Project', esc(r.projectName || '—')], ['Received By', esc(r.receivedBy || '—')], ['Remarks', esc(r.remarks || '—')],
  ])}
  <table>${tHead(['Item Code', 'Description', 'Category', 'Received', 'Accepted', 'Rejected', 'Inspection', 'Rate (₹)', 'Amount (₹)'])}<tbody>${rows}</tbody>
    <tfoot><tr>
      ${tCell('<strong>Totals</strong>', false, true)}${tCell('')}${tCell('')}
      ${tCell(num(lines.reduce((s: number, l: any) => s + (Number(l.qtyReceived) || 0), 0), 0), true, true)}
      ${tCell(num(totalAccepted, 0), true, true)}${tCell('')}${tCell('')}${tCell('')}
      ${tCell(inr(totalValue), true, true)}
    </tr></tfoot>
  </table>
  ${sigRow(['Received by / Store Keeper', 'Quality Inspection', 'Store-in-Charge'])}`;
  openPrintWindow(`GRN: ${r.grnNo}`, body, profile);
}

// ── Material Receipt slip (flat GRN lines from Inventory › Material Receipt) ──
// Every line sharing the GRN number prints on one slip.
export function printMaterialReceipt(grnNo: string, lines: any[], profile: CompanyProfile) {
  const first = lines[0] ?? {};
  const totalQty = lines.reduce((s, l) => s + (Number(l.qtyReceived) || 0), 0);
  const totalValue = lines.reduce((s, l) => s + (Number(l.value) || 0), 0);
  const rows = lines.map((l, i) => `<tr>
    ${tCell(String(i + 1))}
    ${tCell(esc(l.itemName || '—'))}
    ${tCell(esc(l.poRef || '—'))}
    ${tCell(num(l.qtyPO, 2), true)}
    ${tCell(num(l.qtyReceived, 2), true)}
    ${tCell(esc(l.unit || ''))}
    ${tCell(inr(l.rate), true)}
    ${tCell(inr(l.value), true, true)}
  </tr>`).join('');
  const body = `
  ${metaGrid([
    ['GRN No', esc(grnNo)], ['Date', fmtDate(first.grnDate)], ['PO Ref', esc(first.poRef || '—')],
    ['Job Code', esc(first.jobCode || '—')], ['Site', esc(first.siteCode || '—')], ['Lines', String(lines.length)],
  ])}
  <table>${tHead(['#', 'Item', 'PO Ref', 'PO Qty', 'Received', 'Unit', 'Rate (₹)', 'Value (₹)'])}<tbody>${rows}</tbody>
    <tfoot><tr>
      ${tCell('<strong>Totals</strong>', false, true)}${tCell('')}${tCell('')}${tCell('')}
      ${tCell(num(totalQty, 2), true, true)}${tCell('')}${tCell('')}
      ${tCell(inr(totalValue), true, true)}
    </tr></tfoot>
  </table>
  ${sigRow(['Received by / Store Keeper', 'Quality Inspection', 'Store-in-Charge'])}`;
  openPrintWindow(`GRN: ${grnNo}`, body, profile);
}

// ── MRS Slip ───────────────────────────────────────────────────────────
export function printMrs(r: any, profile: CompanyProfile, stockIndex?: Record<string, { balance: number; unit: string }>) {
  const lines = r.lines ?? [];
  const rows = lines.map((l: any) => {
    const stock = stockIndex?.[l.item?.sku || ''];
    return `<tr>
      ${tCell(esc(l.item?.sku || l.itemId))}
      ${tCell(esc(l.item?.name || '—'))}
      ${tCell(num(l.qtyRequested, 0), true)}
      ${tCell(stock ? `${num(stock.balance, 0)} ${esc(stock.unit)}` : '—', true)}
    </tr>`;
  }).join('');
  const body = `
  ${metaGrid([
    ['MRS No', esc(r.mrsNo)], ['Date', fmtDate(r.mrsDate)], ['Required By', fmtDate(r.requiredByDate)],
    ['Site', esc(r.site?.siteCode || '—')], ['Requested By', esc(r.requestedBy || '—')], ['Department', esc(r.department || '—')],
    ['Reason', esc(r.reasonForRequirement || '—')], ['Purpose', esc(r.purpose || '—')], ['Status', esc(r.status || '—')],
  ])}
  <table>${tHead(['Item Code', 'Description', 'Requested Qty', 'Current Stock'])}<tbody>${rows}</tbody></table>
  ${sigRow(['Requested By', 'Approved By', 'Store-in-Charge'])}`;
  openPrintWindow(`MRS: ${r.mrsNo}`, body, profile);
}

// ── Material Issue Slip ────────────────────────────────────────────────
export function printIssue(issue: any, mrs: any, profile: CompanyProfile) {
  const lines = issue.lines ?? [];
  const totalAmt = lines.reduce((s: number, l: any) => s + (Number(l.amount) || 0), 0);
  const rows = lines.map((l: any) => `<tr>
    ${tCell(esc(l.item?.sku || l.itemId))}
    ${tCell(esc(l.item?.name || '—'))}
    ${tCell(num(l.qty, 0), true)}
    ${tCell(inr(l.rate), true)}
    ${tCell(inr(l.amount), true, true)}
  </tr>`).join('');
  const sigImg = issue.receiverSignature
    ? `<img src="${issue.receiverSignature}" alt="Signature" style="height:50px;max-width:150px"/>`
    : '&nbsp;';
  const body = `
  ${metaGrid([
    ['Issue No', esc(issue.issueNo)], ['Issue Date', fmtDate(issue.issueDate)], ['MRS No', esc(mrs?.mrsNo || '—')],
    ['Site', esc(issue.site?.siteCode || '—')], ['Issued To', esc(issue.issuedTo || '—')], ['Contractor', esc(issue.contractorName || '—')],
    ['Issued By', esc(issue.issuedBy || '—')], ['', ''], ['', ''],
  ])}
  <table>${tHead(['Item Code', 'Description', 'Qty Issued', 'Rate (₹)', 'Amount (₹)'])}<tbody>${rows}</tbody>
    <tfoot><tr>${tCell('')}${tCell('')}${tCell('')}${tCell('<strong>Total:</strong>', true, true)}${tCell(inr(totalAmt), true, true)}</tr></tfoot>
  </table>
  <div style="display:flex;gap:0;margin-top:20px;border-top:1px solid #eceef0;padding-top:12px">
    <div style="flex:1;padding:8px 10px 6px;border-right:1px solid #ddd;text-align:center;font-size:11px;color:#544435">Issued By<br><strong>${esc(issue.issuedBy || '—')}</strong></div>
    <div style="flex:1;padding:8px 10px 6px;border-right:1px solid #ddd;text-align:center;font-size:11px;color:#544435">Received By<br>${sigImg}<br><strong>${esc(issue.issuedTo || '—')}</strong></div>
    <div style="flex:1;padding:8px 10px 6px;text-align:center;font-size:11px;color:#544435">Store-in-Charge<br>&nbsp;</div>
  </div>`;
  openPrintWindow(`Issue Slip: ${issue.issueNo}`, body, profile);
}

// ── Return Slip ────────────────────────────────────────────────────────
export function printReturn(r: any, profile: CompanyProfile) {
  const lines = r.lines ?? [];
  const rows = lines.map((l: any) => `<tr>
    ${tCell(esc(l.item?.sku || l.itemId))}
    ${tCell(esc(l.item?.name || '—'))}
    ${tCell(num(l.qty, 0), true)}
    ${tCell(esc(l.condition || '—'))}
  </tr>`).join('');
  const isSite = r.returnType !== 'Supplier';
  const body = `
  ${metaGrid([
    ['Return No', esc(r.returnNo)], ['Date', fmtDate(r.returnDate)], ['Type', esc(isSite ? 'From Site (unused material)' : 'Return to Supplier')],
    ['Site', esc(r.site?.siteCode || '—')], isSite ? ['Returned By', esc(r.returnedBy || '—')] : ['Supplier', esc(r.vendorName || '—')],
    ['Received By', esc(r.receivedBy || '—')],
    isSite ? ['Remarks', esc(r.remarks || '—')] : ['Supplier Doc No', esc(r.supplierDocNo || '—')],
    isSite ? ['', ''] : ['Authorized By', esc(r.authorizedBy || '—')],
    ['', ''],
  ])}
  <table>${tHead(['Item Code', 'Description', 'Qty', 'Condition'])}<tbody>${rows}</tbody></table>
  ${sigRow(isSite ? ['Returned By', 'Received By (Store)', 'Store-in-Charge'] : ['Authorized By', 'Received By (Supplier)', 'Store-in-Charge'])}`;
  openPrintWindow(`Return Note: ${r.returnNo}`, body, profile);
}

// ── Gate Pass ─────────────────────────────────────────────────────────
export function printGatePass(r: any, profile: CompanyProfile) {
  const isReturnable = ['Returnable'].includes(r.type || '');
  const oneCopy = (copyLabel: string) => `
    <div style="border:1px solid #d0d3d6;border-radius:4px;padding:10px 12px;margin-bottom:4px">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
        <div style="font-size:11px;font-weight:600;color:#877363">${esc(copyLabel)}</div>
        ${isReturnable ? `<div style="background:#fff3e0;color:#e65100;border:1px solid #ffb300;border-radius:4px;padding:3px 10px;font-size:11px;font-weight:700">RETURNABLE</div>` : ''}
      </div>
      ${metaGrid([
        ['GP No', esc(r.gatePassNo)], ['Date', fmtDate(r.gatePassDate)], ['Type', esc(r.type || '—')],
        ['Site', esc(r.site?.siteCode || '—')], ['Item Code', esc(r.itemCode || '—')], ['Qty', esc(String(r.qty ?? '—'))],
        ['Vehicle No', esc(r.vehicleNo || '—')], ['Driver', esc(r.driverName || '—')], ['Purpose', esc(r.purpose || '—')],
        ['Authorized By', esc(r.authorizedBy || '—')], r.outwardGpNo ? ['Outward GP No', esc(r.outwardGpNo)] : ['', ''],
        r.outwardDate ? ['Outward Date', fmtDate(r.outwardDate)] : ['', ''],
      ])}
      <div style="font-size:12px;font-weight:600;margin-bottom:6px">Material: ${esc(r.itemDescription || '—')}</div>
      ${sigRow(['Authorized By', 'Security / Gate', 'Driver / Receiver'])}
    </div>`;
  const body = oneCopy('Office Copy') + `<div style="border-top:2px dashed #d0d3d6;text-align:center;font-size:9px;color:#aaa;margin:4px 0">✂ Cut here</div>` + oneCopy('Security Copy');
  openPrintWindow(`Gate Pass: ${r.gatePassNo}`, body, profile);
}

// ── Physical Verification Sheet ────────────────────────────────────────
export function printPvSheet(r: any, profile: CompanyProfile) {
  const lines = r.lines ?? [];
  const rows = lines.map((l: any) => {
    const variance = Number(l.variance ?? (Number(l.physicalQty) - Number(l.bookQty)));
    const flag = variance !== 0 ? `<strong style="color:#c62828">${variance > 0 ? '+' : ''}${num(variance, 0)}</strong>` : `<span style="color:#2e7d32">${num(variance, 0)}</span>`;
    return `<tr>
      ${tCell(esc(l.item?.sku || l.itemId))}
      ${tCell(esc(l.item?.name || '—'))}
      ${tCell(num(l.bookQty, 0), true)}
      ${tCell(num(l.physicalQty, 0), true)}
      ${tCell(flag, true)}
      ${tCell(esc(l.remarks || '—'))}
    </tr>`;
  }).join('');
  const varCount = lines.filter((l: any) => (Number(l.variance ?? (Number(l.physicalQty) - Number(l.bookQty)))) !== 0).length;
  const body = `
  ${metaGrid([
    ['Verification No', esc(r.verificationNo)], ['Date', fmtDate(r.verificationDate)], ['Type', esc(r.type || '—')],
    ['Site', esc(r.site?.siteCode || '—')], ['Verified By', esc(r.verifiedBy || '—')], ['Items with Variance', String(varCount)],
  ])}
  <table>${tHead(['Item Code', 'Description', 'Book Qty', 'Physical Qty', 'Variance', 'Remarks / Action'])}<tbody>${rows}</tbody></table>
  ${sigRow(['Verified By', 'Store-in-Charge', 'Site Manager'])}`;
  openPrintWindow(`Physical Verification: ${r.verificationNo}`, body, profile);
}

// ── Scrap Entry Slip ───────────────────────────────────────────────────
export function printScrapSlip(r: any, profile: CompanyProfile) {
  const body = `
  ${metaGrid([
    ['Scrap No', esc(r.scrapNo)], ['Date', fmtDate(r.scrapDate)], ['Type', esc(r.scrapType || '—')],
    ['Site', esc(r.site?.siteCode || '—')], ['Location', esc(r.location || '—')], ['Related Item', esc(r.item?.sku || '—')],
    ['Qty', `${esc(String(r.qty || 0))} ${esc(r.unit || '')}`], ['Est. Value', inr(r.estimatedValue)], ['Disposal Status', esc(r.disposalStatus || '—')],
    ['Disposed To', esc(r.disposedTo || '—')], ['Remarks', esc(r.remarks || '—')], ['', ''],
  ])}
  <div style="margin:12px 0;padding:10px;border:1px solid #d0d3d6;border-radius:4px;font-size:12px;font-weight:600">${esc(r.description || '—')}</div>
  ${sigRow(['Recorded By', 'Site Manager', 'Store-in-Charge'])}`;
  openPrintWindow(`Scrap Entry: ${r.scrapNo}`, body, profile);
}

// ── Stock Register — Index ─────────────────────────────────────────────
export function printStockIndex(index: any[], profile: CompanyProfile) {
  const rows = index.map(i => `<tr>
    ${tCell(`<strong>${esc(i.itemCode)}</strong>`)}
    ${tCell(esc(i.itemName))}
    ${tCell(esc(i.unit))}
    ${tCell(num(i.totalIn, 0), true)}
    ${tCell(num(i.totalOut, 0), true)}
    ${tCell(num(i.returnedToSupplier, 0), true)}
    ${tCell(`<strong>${num(i.balance, 0)}</strong>`, true, true)}
    ${tCell(num(i.reorderLevel, 0), true)}
    ${tCell(i.belowMin ? `<span style="background:#ffebee;color:#c62828;padding:2px 8px;border-radius:10px;font-size:10px;font-weight:600">Below Min</span>` : `<span style="background:#e8f5e9;color:#2e7d32;padding:2px 8px;border-radius:10px;font-size:10px;font-weight:600">OK</span>`)}
  </tr>`).join('');
  const body = `
  <div style="font-size:12px;color:#544435;margin-bottom:10px">As on ${new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })} · ${index.length} item(s)</div>
  <table>${tHead(['Item Code', 'Description', 'Unit', 'Total In', 'Total Out', 'Returned to Supplier', 'Balance', 'Min Stock', 'Status'])}<tbody>${rows}</tbody></table>`;
  openPrintWindow('Stock Register — Index', body, profile, { landscape: true });
}

// ── Stock Register — Item Card ─────────────────────────────────────────
export function printStockCard(data: any, profile: CompanyProfile) {
  const entries = data.entries ?? [];
  const rows = entries.map((e: any) => `<tr>
    ${tCell(fmtDate(e.date))}
    ${tCell(`${esc(e.referenceNo)} <span style="color:#877363;font-size:10px">${esc(e.referenceType)}</span>`)}
    ${tCell(esc(e.poNo || '—'))}
    ${tCell(esc(e.jobCode || '—'))}
    ${tCell(esc(e.siteCode || '—'))}
    ${tCell(esc(e.location || '—'))}
    ${tCell(num(e.opening, 0), true)}
    ${tCell(e.received > 0 ? `<span style="color:#2e7d32">+${num(e.received, 0)}</span>` : '—', true)}
    ${tCell(e.issued > 0 ? `<span style="color:#c62828">-${num(e.issued, 0)}</span>` : '—', true)}
    ${tCell(e.returnedToSupplier > 0 ? `<span style="color:#e65100">-${num(e.returnedToSupplier, 0)}</span>` : '—', true)}
    ${tCell(`<strong>${num(e.closing, 0)}</strong>`, true, true)}
  </tr>`).join('');
  const totals = data.totals || {};
  const body = `
  ${metaGrid([
    ['Item Code', esc(data.item?.itemCode || '—')], ['Description', esc(data.item?.name || '—')], ['Unit', esc(data.item?.unit || '—')],
    ['Closing Balance', `<strong>${num(totals.balance, 0)}</strong>`], ['Min Stock', num(data.reorderLevel, 0)],
    ['Status', data.belowMin ? `<span style="color:#c62828;font-weight:700">Below Minimum</span>` : `<span style="color:#2e7d32;font-weight:700">OK</span>`],
  ])}
  <table>${tHead(['Date', 'Reference', 'PO No', 'Job Code', 'Site', 'Location', 'Opening', 'Received', 'Issued', 'Ret. to Supplier', 'Closing'])}<tbody>${rows}</tbody>
    <tfoot><tr>
      ${tCell('<strong>Totals</strong>', false, true)}${tCell('')}${tCell('')}${tCell('')}${tCell('')}${tCell('')}${tCell('')}
      ${tCell(`<strong style="color:#2e7d32">+${num(totals.received, 0)}</strong>`, true, true)}
      ${tCell(`<strong style="color:#c62828">-${num(totals.issued, 0)}</strong>`, true, true)}
      ${tCell(`<strong style="color:#e65100">-${num(totals.returnedToSupplier ?? 0, 0)}</strong>`, true, true)}
      ${tCell(`<strong>${num(totals.balance, 0)}</strong>`, true, true)}
    </tr></tfoot>
  </table>`;
  openPrintWindow(`Stock Card: ${data.item?.itemCode}`, body, profile, { landscape: true });
}

// ── Monthly Store Report ───────────────────────────────────────────────
export function printMonthlyReport(data: any, siteName: string, month: string, profile: CompanyProfile) {
  const s = data.summary;
  const fmtMonth = new Date(month + '-01').toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });

  function kv(k: string, v: any): string {
    return `<tr>${tCell(esc(k))}${tCell(`<strong>${esc(String(v ?? '—'))}</strong>`, true)}</tr>`;
  }

  function section(title: string, kvPairs: [string, any][]): string {
    const rows = kvPairs.map(([k, v]) => kv(k, v)).join('');
    return `<div style="break-inside:avoid;margin-bottom:12px">
      <div style="font-size:11px;font-weight:700;color:#191c1e;border-bottom:1px solid #d0d3d6;margin-bottom:6px;padding-bottom:4px">${esc(title)}</div>
      <table style="width:100%;border-collapse:collapse">${rows}</table>
    </div>`;
  }

  const breakdowns = [
    { title: 'GRN Summary', data: s.recentGrns ?? [], cols: ['GRN No', 'Date', 'Vendor', 'Value'], keys: ['grnNo', 'grnDate', 'vendorName', 'totalValue'] },
    { title: 'Issue Summary', data: s.recentIssues ?? [], cols: ['Issue No', 'Date', 'Issued To', 'Value'], keys: ['issueNo', 'issueDate', 'issuedTo', 'totalValue'] },
    { title: 'Below Min Stock Items', data: s.belowMinStock ?? [], cols: ['Item Code', 'Name', 'Balance', 'Min Stock'], keys: ['itemCode', 'itemName', 'balance', 'reorderLevel'] },
    { title: 'Slow / Non-Moving Items (90 days)', data: s.slowMovingItems ?? [], cols: ['Item Code', 'Name', 'Balance', 'Days Since Issue'], keys: ['itemCode', 'itemName', 'balance', 'daysSinceIssue'] },
    { title: 'Gate Pass Register', data: s.gatePassList ?? [], cols: ['GP No', 'Date', 'Type', 'Material', 'Authorized By', 'Status'], keys: ['gatePassNo', 'gatePassDate', 'type', 'itemDescription', 'authorizedBy', 'status'] },
    { title: 'Physical Verifications', data: s.physicalVerificationList ?? [], cols: ['Ref No', 'Date', 'Type', 'Verified By', 'Variances'], keys: ['verificationNo', 'verificationDate', 'type', 'verifiedBy', 'varianceCount'] },
    { title: 'Scrap Register', data: s.scrapList ?? [], cols: ['Scrap No', 'Date', 'Material', 'Type', 'Qty', 'Est. Value', 'Status'], keys: ['scrapNo', 'scrapDate', 'description', 'scrapType', 'qty', 'estimatedValue', 'disposalStatus'] },
  ];

  function breakdownTable(title: string, rows: any[], cols: string[], keys: string[]): string {
    if (!rows.length) return '';
    const headerRow = tHead(cols);
    const dataRows = rows.map(row => '<tr>' + keys.map(k => tCell(esc(String(row[k] ?? '—')))).join('') + '</tr>').join('');
    return `<div style="margin-bottom:12px;break-inside:avoid">
      <div style="font-size:11px;font-weight:700;color:#191c1e;border-bottom:1px solid #d0d3d6;margin-bottom:4px;padding-bottom:4px">${esc(title)}</div>
      <table>${headerRow}<tbody>${dataRows}</tbody></table>
    </div>`;
  }

  const body = `
  <div style="font-size:14px;font-weight:600;margin-bottom:12px">${esc(siteName)} · ${esc(fmtMonth)}</div>
  <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:12px">
    <div style="border:1px solid #d0d3d6;border-radius:4px;padding:10px">
      <div style="font-size:9px;font-weight:700;text-transform:uppercase;color:#877363;margin-bottom:6px">Material Movement</div>
      <table>${[
        ['Received (GRN)', inr(s.materialReceived?.value) + ' — ' + (s.materialReceived?.count) + ' GRN(s)'],
        ['Issued', inr(s.materialIssued?.value) + ' — ' + (s.materialIssued?.count) + ' slip(s)'],
        ['Returned from Site', s.materialReturned?.count + ' note(s)'],
        ['Returned to Supplier', (s.returnsToSupplier?.count ?? 0) + ' — ' + inr(s.returnsToSupplier?.value)],
        ['Scrap Generated', (s.scrap?.qty ?? s.scrap?.count) + ' units · ' + inr(s.scrap?.value)],
      ].map(([k, v]) => kv(k, v)).join('')}</table>
    </div>
    <div style="border:1px solid #d0d3d6;border-radius:4px;padding:10px">
      <div style="font-size:9px;font-weight:700;text-transform:uppercase;color:#877363;margin-bottom:6px">Stock Valuation</div>
      <table>${[
        ['Opening Stock', inr(s.stockValue?.opening)],
        ['Add: Receipts', inr(s.stockValue?.received)],
        ['Add: Site Returns', inr(s.stockValue?.returned)],
        ['Less: Issues', inr(s.stockValue?.issued)],
        ['Less: Supplier Returns', inr(s.stockValue?.returnedToSupplier)],
        ['Closing Stock', inr(s.stockValue?.closing)],
      ].map(([k, v]) => kv(k, v)).join('')}</table>
    </div>
    <div style="border:1px solid #d0d3d6;border-radius:4px;padding:10px">
      <div style="font-size:9px;font-weight:700;text-transform:uppercase;color:#877363;margin-bottom:6px">MRS &amp; Tools</div>
      <table>${[
        ['MRS Pending', s.mrs?.pending ?? 0],
        ['MRS Approved / Issued', s.mrs?.approved ?? 0],
        ['MRS Rejected', s.mrs?.rejected ?? 0],
        ['Tools Issued', s.tools?.issued ?? 0],
        ['Tools Available', s.tools?.available ?? 0],
        ['Calibration Due', s.calibrationDueItems?.length ?? 0],
        ['Gate Passes (Open)', (s.gatePasses?.count ?? 0) + ' (' + (s.gatePasses?.open ?? 0) + ' open)'],
        ['PV Variances', s.physicalVerification?.itemsWithVariance ?? 0],
      ].map(([k, v]) => kv(k, String(v))).join('')}</table>
    </div>
  </div>
  ${breakdowns.map(b => breakdownTable(b.title, b.data, b.cols, b.keys)).join('')}`;

  openPrintWindow(`Monthly Store Report — ${fmtMonth}`, body, profile, { landscape: true });
}

// ── Simple register prints (single record) ─────────────────────────────
export function printToolRow(r: any, profile: CompanyProfile) {
  const logs = r.logs ?? [];
  const rows = logs.map((l: any) => `<tr>
    ${tCell(fmtDate(l.issueDate))}
    ${tCell(esc(l.issuedTo || '—'))}
    ${tCell(fmtDate(l.returnDate))}
    ${tCell(esc(l.condition || '—'))}
    ${tCell(esc(l.remarks || '—'))}
  </tr>`).join('');
  const body = `
  ${metaGrid([
    ['Tool Code', esc(r.toolCode)], ['Name', esc(r.name)], ['Category', esc(r.category || '—')],
    ['Site', esc(r.site?.siteCode || '—')], ['Status', esc(r.status || '—')], ['Calibration Due', fmtDate(r.calibrationDueDate)],
    ['Remarks', esc(r.remarks || '—')], ['', ''], ['', ''],
  ])}
  ${logs.length ? `<div style="font-size:11px;font-weight:600;margin-bottom:6px">Issue Log</div>
  <table>${tHead(['Issue Date', 'Issued To', 'Return Date', 'Condition', 'Remarks'])}<tbody>${rows}</tbody></table>` : ''}
  ${sigRow(['Store-in-Charge', 'Site Manager'])}`;
  openPrintWindow(`Tool: ${r.toolCode} — ${r.name}`, body, profile);
}

export function printEquipmentRow(r: any, profile: CompanyProfile) {
  const body = `
  ${metaGrid([
    ['Equipment ID', esc(r.equipmentCode)], ['Name', esc(r.name)], ['Type', esc(r.type || '—')],
    ['Make', esc(r.make || '—')], ['Sr. No', esc(r.srNo || '—')], ['Capacity', esc(r.capacity || '—')],
    ['Site', esc(r.site?.siteCode || '—')], ['Location', esc(r.location || '—')], ['Operator', esc(r.operatorName || '—')],
    ['Validity', fmtDate(r.validityDate)], ['Last Service', fmtDate(r.lastService)], ['Next Service', fmtDate(r.nextService)],
    ['Status', esc(r.status || '—')], ['Remarks', esc(r.remarks || '—')], ['', ''],
  ])}
  ${sigRow(['Operator', 'Store-in-Charge', 'Site Manager'])}`;
  openPrintWindow(`Equipment: ${r.equipmentCode} — ${r.name}`, body, profile);
}

export function printDieselRegister(records: any[], siteName: string, profile: CompanyProfile) {
  const rows = records.map(r => `<tr>
    ${tCell(esc(r.logNo))}
    ${tCell(fmtDate(r.logDate))}
    ${tCell(esc(r.vehicle))}
    ${tCell(esc(r.site?.siteCode || siteName || '—'))}
    ${tCell(num(r.opening, 0), true)}
    ${tCell(num(r.received, 0), true)}
    ${tCell(num(r.consumed, 0), true)}
    ${tCell(`<strong>${num(r.closing, 0)}</strong>`, true, true)}
    ${tCell(esc(r.operatorName || '—'))}
    ${tCell(esc(r.remarks || '—'))}
  </tr>`).join('');
  const totals = records.reduce((s, r) => ({ received: s.received + (Number(r.received) || 0), consumed: s.consumed + (Number(r.consumed) || 0) }), { received: 0, consumed: 0 });
  const body = `
  <table>${tHead(['Log No', 'Date', 'Vehicle / Equipment', 'Site', 'Opening (L)', 'Received (L)', 'Consumed (L)', 'Closing (L)', 'Operator', 'Remarks'])}<tbody>${rows}</tbody>
    <tfoot><tr>
      ${tCell('<strong>Totals</strong>', false, true)}${tCell('')}${tCell('')}${tCell('')}${tCell('')}
      ${tCell(`<strong>+${num(totals.received, 0)}</strong>`, true, true)}
      ${tCell(`<strong>-${num(totals.consumed, 0)}</strong>`, true, true)}
      ${tCell('')}${tCell('')}${tCell('')}
    </tr></tfoot>
  </table>`;
  openPrintWindow('Diesel Register', body, profile, { landscape: true });
}

export function printGasRegister(records: any[], profile: CompanyProfile) {
  const rows = records.map(r => `<tr>
    ${tCell(esc(r.logNo))}
    ${tCell(fmtDate(r.logDate))}
    ${tCell(esc(r.gasType))}
    ${tCell(esc(r.cylinderNo || '—'))}
    ${tCell(esc(r.site?.siteCode || '—'))}
    ${tCell(esc(r.direction))}
    ${tCell(num(r.qty, 0), true)}
    ${tCell(esc(r.issuedTo || '—'))}
    ${tCell(esc(r.condition || '—'))}
    ${tCell(fmtDate(r.emptyReturnDate))}
    ${tCell(esc(r.returnChallanNo || '—'))}
    ${tCell(esc(r.remarks || '—'))}
  </tr>`).join('');
  const body = `<table>${tHead(['Log No', 'Date', 'Gas Type', 'Cyl. No', 'Site', 'Direction', 'Qty', 'Issued To', 'Condition', 'Empty Return', 'Challan No', 'Remarks'])}<tbody>${rows}</tbody></table>`;
  openPrintWindow('Gas Cylinder Register', body, profile, { landscape: true });
}

export function printDailyIssueRegister(records: any[], profile: CompanyProfile) {
  const rows = records.map(r => `<tr>
    ${tCell(esc(r.issueNo))}
    ${tCell(fmtDate(r.issueDate))}
    ${tCell(esc(r.site?.siteCode || '—'))}
    ${tCell(esc(r.itemCode || '—'))}
    ${tCell(esc(r.itemName))}
    ${tCell(`${num(r.qty, 0)} ${esc(r.unit || '')}`, true)}
    ${tCell(esc(r.receiverName))}
    ${tCell(esc(r.mobileNumber || '—'))}
    ${tCell(esc(r.purposeLocation || '—'))}
    ${tCell(r.returned ? `<span style="background:#e8f5e9;color:#2e7d32;padding:2px 6px;border-radius:10px;font-size:10px;font-weight:600">Returned</span>` : `<span style="background:#fff3e0;color:#e65100;padding:2px 6px;border-radius:10px;font-size:10px;font-weight:600">Out</span>`)}
    ${tCell(esc(r.remarks || '—'))}
  </tr>`).join('');
  const body = `<table>${tHead(['Issue No', 'Date', 'Site', 'Item Code', 'Item Name', 'Qty', 'Receiver', 'Mobile', 'Purpose / Location', 'Return', 'Remarks'])}<tbody>${rows}</tbody></table>`;
  openPrintWindow('Daily Issue Register', body, profile, { landscape: true });
}
