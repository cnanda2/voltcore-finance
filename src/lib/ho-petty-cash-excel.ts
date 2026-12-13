import * as XLSX from 'xlsx';
import { Workbook } from 'exceljs';
import { toIsoDate } from '@/lib/site-petty-cash-excel';

/**
 * Reads the head-office petty-cash workbook — the "Ho Expenses Personal 24-25
 * (All Month)" layout with one sheet per month, an "Opening Balance" line above
 * the header, and columns SL. No. / Date / Category / Site / Account type /
 * MODE / Description / Debit / Credit / Balance / Remark's — and writes exports
 * back in the same shape.
 */

export interface HoSheet {
  name: string;
  headers: string[];
  rows: unknown[][];
  firstRow: number;
  opening: number | null;
}

export const HO_FIELDS = [
  { key: 'slNo', label: 'SL. No.', required: false },
  { key: 'date', label: 'Date', required: true },
  { key: 'category', label: 'Category', required: false },
  { key: 'site', label: 'Site', required: false },
  { key: 'jobCode', label: 'Job Code', required: false },
  { key: 'referenceNo', label: 'PO Number', required: false },
  { key: 'accountType', label: 'Account type', required: true },
  { key: 'mode', label: 'Mode', required: false },
  { key: 'description', label: 'Description', required: true },
  { key: 'debit', label: 'Debit (paid out)', required: false },
  { key: 'credit', label: 'Credit (received)', required: false },
  { key: 'remarks', label: 'Remarks', required: false },
] as const;
export type HoFieldKey = (typeof HO_FIELDS)[number]['key'];
export type HoColumnMap = Partial<Record<HoFieldKey, string>>;

const norm = (v: unknown) => String(v ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

const HEADER_ALIASES: Record<HoFieldKey, string[]> = {
  slNo: ['slno', 'sl', 'serialno', 'sno', 'srno'],
  date: ['date', 'entrydate', 'voucherdate'],
  category: ['category', 'group', 'sitecategory', 'unit'],
  site: ['site', 'sitecode', 'siteplace'],
  jobCode: ['jobcode', 'job', 'jobno', 'jobnumber'],
  referenceNo: ['ponumber', 'pono', 'po', 'purchaseorder', 'purchaseorderno', 'wonumber', 'wono', 'workorder'],
  accountType: ['accounttype', 'head', 'expensehead', 'accounthead', 'type', 'account'],
  mode: ['mode', 'paymentmode', 'payment'],
  description: ['description', 'particulars', 'narration', 'details'],
  debit: ['debit', 'dr', 'spent', 'paid', 'payment', 'expense'],
  credit: ['credit', 'cr', 'received', 'receipt', 'income'],
  remarks: ['remarks', 'remark', 'note', 'notes'],
};

/** Reads every month sheet in the workbook (lookup/pivot sheets are skipped). */
export async function readHoWorkbook(file: File): Promise<HoSheet[]> {
  const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
  const sheets: HoSheet[] = [];
  for (const name of wb.SheetNames) {
    const rows = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[name], { header: 1, raw: true, defval: '' });
    const h = rows.slice(0, 15).findIndex(r =>
      r.some(c => norm(c) === 'date') &&
      r.some(c => [...HEADER_ALIASES.debit, ...HEADER_ALIASES.credit].includes(norm(c))),
    );
    if (h < 0) continue;
    const openingRow = rows.slice(0, h).find(r => norm(r[0]).startsWith('openingbalance'));
    const openingValue = openingRow?.slice(1).find(c => c !== '' && Number.isFinite(Number(c)));
    sheets.push({
      name: name.trim(),
      headers: rows[h].map(c => String(c ?? '').trim()),
      rows: rows.slice(h + 1),
      firstRow: h + 2,
      opening: openingValue === undefined ? null : Number(openingValue),
    });
  }
  return sheets;
}

/** Best-guess column for each field, from the header names. */
export function guessHoColumns(headers: string[]): HoColumnMap {
  const map: HoColumnMap = {};
  for (const f of HO_FIELDS) {
    const hit = headers.find(h => HEADER_ALIASES[f.key].includes(norm(h)));
    if (hit) map[f.key] = hit;
  }
  return map;
}

const amount = (v: unknown) => {
  const n = Number(String(v ?? '').replace(/[₹,\s]/g, ''));
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 0;
};

export interface HoSheetRow {
  sheet: string;
  rowNo: number;
  slNo: string;
  date: string | null;
  rawDate: string;
  category: string;
  site: string;
  jobCode: string;
  referenceNo: string;
  accountType: string;
  mode: string;
  description: string;
  debit: number;
  credit: number;
  remarks: string;
}

/** Rows that carry an amount, read with the chosen column map. Blank rows are dropped. */
export function extractHoRows(sheets: HoSheet[], map: HoColumnMap): HoSheetRow[] {
  const out: HoSheetRow[] = [];
  for (const s of sheets) {
    const idx = Object.fromEntries(HO_FIELDS.map(f => [f.key, map[f.key] ? s.headers.indexOf(map[f.key]!) : -1])) as Record<HoFieldKey, number>;
    const cell = (r: unknown[], k: HoFieldKey) => (idx[k] >= 0 ? r[idx[k]] : '');
    s.rows.forEach((r, i) => {
      const debit = amount(cell(r, 'debit'));
      const credit = amount(cell(r, 'credit'));
      if (!debit && !credit) return;
      const text = (k: HoFieldKey) => String(cell(r, k) ?? '').trim();
      out.push({
        sheet: s.name,
        rowNo: s.firstRow + i,
        slNo: text('slNo'),
        date: toIsoDate(cell(r, 'date')),
        rawDate: text('date'),
        category: text('category'),
        site: text('site'),
        jobCode: text('jobCode'),
        referenceNo: text('referenceNo'),
        accountType: text('accountType'),
        mode: text('mode'),
        description: text('description'),
        debit,
        credit,
        remarks: text('remarks'),
      });
    });
  }
  return out;
}

/** Where a month's stated opening differs from the previous month's close. */
export function hoOpeningMismatches(sheets: HoSheet[], rows: HoSheetRow[]) {
  const issues: { sheet: string; stated: number; expected: number }[] = [];
  for (let i = 1; i < sheets.length; i++) {
    const prev = sheets[i - 1];
    if (prev.opening === null || sheets[i].opening === null) continue;
    const moved = rows.filter(r => r.sheet === prev.name).reduce((t, r) => t + r.credit - r.debit, 0);
    const expected = Math.round((prev.opening + moved) * 100) / 100;
    if (Math.abs(expected - sheets[i].opening!) > 0.5) issues.push({ sheet: sheets[i].name, stated: sheets[i].opening!, expected });
  }
  return issues;
}

export interface HoExportRow {
  date: string;
  voucherNo: string;
  category: string;
  site: string;
  jobCode?: string;
  referenceNo?: string;
  accountType: string;
  mode: string;
  description: string;
  debit: number;
  credit: number;
  balance: number;
  remarks?: string;
}

/** Downloads the HO cash book (or the import template) as a formatted Excel file. */
export async function generateHoExcelFile(data: HoExportRow[], filename: string) {
  const workbook = new Workbook();
  const ws = workbook.addWorksheet('HO Petty Cash');
  ws.columns = [
    { header: 'Date', width: 12 }, { header: 'Voucher', width: 18 }, { header: 'Category', width: 26 },
    { header: 'Site', width: 14 }, { header: 'Job Code', width: 16 }, { header: 'PO Number', width: 16 },
    { header: 'Account type', width: 28 }, { header: 'Mode', width: 10 },
    { header: 'Description', width: 40 }, { header: 'Debit', width: 14 }, { header: 'Credit', width: 14 },
    { header: 'Balance', width: 14 }, { header: 'Remarks', width: 26 },
  ];
  const head = ws.getRow(1);
  head.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  head.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF161C24' } };
  head.alignment = { vertical: 'middle' };
  head.height = 20;

  for (const r of data) {
    ws.addRow([r.date, r.voucherNo, r.category, r.site, r.jobCode || '', r.referenceNo || '', r.accountType, r.mode, r.description, r.debit || undefined, r.credit || undefined, r.balance, r.remarks]);
  }
  for (const col of [10, 11, 12]) ws.getColumn(col).numFmt = '#,##0.00';
  ws.getColumn(10).font = { color: { argb: 'FFC0392B' } };
  ws.getColumn(11).font = { color: { argb: 'FF1E7B45' } };
  ws.views = [{ state: 'frozen', ySplit: 1 }];

  const total = ws.addRow(['', '', '', '', '', '', '', '', 'Total', data.reduce((t, r) => t + (r.debit || 0), 0), data.reduce((t, r) => t + (r.credit || 0), 0), '', '']);
  total.font = { bold: true };
  total.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF4E0' } };
  total.getCell(9).alignment = { horizontal: 'right' };

  const buffer = await workbook.xlsx.writeBuffer();
  const url = URL.createObjectURL(new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
