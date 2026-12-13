import * as XLSX from 'xlsx';
import { Workbook } from 'exceljs';
import { EXPENSE_HEADS } from '@/lib/site-petty-cash';

/**
 * Reads site cash-book workbooks for import. Handles the ERP's own export/template
 * and site sheets kept by hand (one sheet per month, an "Opening Balance" line above
 * the header row, Debit/Credit columns, Excel or dd.mm.yyyy dates, a lookup sheet).
 */

export interface SheetData { name: string; headers: string[]; rows: unknown[][]; firstRow: number; opening: number | null }

export const FIELDS = [
  { key: 'date', label: 'Date', required: true },
  { key: 'head', label: 'Expense head', required: false },
  { key: 'spent', label: 'Spent (Debit)', required: false },
  { key: 'received', label: 'Received (Credit)', required: false },
  { key: 'description', label: 'Description / paid to', required: true },
  { key: 'job', label: 'Job code', required: false },
  { key: 'jobDetails', label: 'Job details (for new jobs)', required: false },
  { key: 'poWoNo', label: 'PO / WO No', required: false },
  { key: 'mode', label: 'Payment mode', required: false },
  { key: 'remarks', label: 'Remarks', required: false },
  { key: 'site', label: 'Site code (Master Setup › Sites)', required: false },
] as const;
export type FieldKey = (typeof FIELDS)[number]['key'];
export type ColumnMap = Partial<Record<FieldKey, string>>;

const norm = (v: unknown) => String(v ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

// Header names each field is recognised by, after norm().
const HEADER_ALIASES: Record<FieldKey, string[]> = {
  date: ['date', 'entrydate', 'voucherdate'],
  head: ['head', 'accounttype', 'expensehead', 'category', 'accounthead'],
  spent: ['spent', 'debit', 'dr', 'payment', 'paid'],
  received: ['received', 'credit', 'cr', 'receipt'],
  description: ['description', 'particulars', 'narration', 'paidto'],
  job: ['jobcode', 'job'],
  jobDetails: ['jobdetails', 'jobdescription', 'jobname'],
  poWoNo: ['powono', 'ponumber', 'pono', 'wono', 'referenceno', 'refno'],
  mode: ['mode', 'paymentmode'],
  remarks: ['remarks', 'remark', 'note', 'notes'],
  site: ['sitecode', 'site', 'erpsite', 'erpsitecode'],
};

/** A site sheet's lookup ("Validation") sheet: the site, its job codes with details and PO, account types and modes. */
export interface Lookup {
  sheet: string; site: string; siteCodes: string[];
  jobs: { code: string; details: string; po: string; siteCode: string }[];
  heads: { name: string; code: string }[];
  modes: string[];
}

function readLookup(name: string, rows: unknown[][]): Lookup | null {
  const h = rows.slice(0, 10).findIndex(r => r.some(c => norm(c) === 'accounttype') && r.some(c => norm(c) === 'jobcode') && !r.some(c => norm(c) === 'date'));
  if (h < 0) return null;
  const col = (...keys: string[]) => rows[h].findIndex(c => keys.includes(norm(c)));
  const c = { site: col('site'), head: col('accounttype'), job: col('jobcode'), po: col('pono', 'ponumber'), siteCode: col('sitecode'), details: col('jobdetails'), mode: col('mode'), voucher: col('voucherno', 'voucher') };
  const val = (r: unknown[], i: number) => (i >= 0 ? String(r[i] ?? '').trim() : '');
  const body = rows.slice(h + 1);
  const jobs = new Map<string, Lookup['jobs'][number]>();
  for (const r of body) {
    const code = val(r, c.job);
    if (code && !jobs.has(code)) jobs.set(code, { code, details: val(r, c.details), po: val(r, c.po), siteCode: val(r, c.siteCode) });
  }
  return {
    sheet: name.trim(),
    site: body.map(r => val(r, c.site)).find(Boolean) ?? '',
    siteCodes: [...new Set(body.map(r => val(r, c.siteCode)).filter(Boolean))],
    jobs: [...jobs.values()],
    heads: body.map(r => ({ name: val(r, c.head), code: val(r, c.voucher) })).filter(x => x.name),
    modes: [...new Set(body.map(r => val(r, c.mode)).filter(Boolean))],
  };
}

/** Reads every data sheet, plus the lookup sheet if the workbook has one. */
export async function readWorkbook(file: File): Promise<{ sheets: SheetData[]; lookup: Lookup | null }> {
  const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
  const sheets: SheetData[] = [];
  let lookup: Lookup | null = null;
  for (const name of wb.SheetNames) {
    const rows = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[name], { header: 1, raw: true, defval: '' });
    const asLookup = lookup ? null : readLookup(name, rows);
    if (asLookup) { lookup = asLookup; continue; }
    const h = rows.slice(0, 15).findIndex(r => r.some(c => norm(c) === 'date') && r.some(c => [...HEADER_ALIASES.spent, ...HEADER_ALIASES.received].includes(norm(c))));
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
  return { sheets, lookup };
}

/** Best-guess column for each field, from the header names. */
export function guessColumns(headers: string[]): ColumnMap {
  const map: ColumnMap = {};
  for (const f of FIELDS) {
    const hit = headers.find(h => HEADER_ALIASES[f.key].includes(norm(h)));
    if (hit) map[f.key] = hit;
  }
  return map;
}

/** Excel serial numbers, dd.mm.yyyy / dd/mm/yyyy / dd-mm-yyyy and yyyy-mm-dd → yyyy-mm-dd. */
export function toIsoDate(v: unknown): string | null {
  if (typeof v === 'number' && Number.isFinite(v)) {
    const p = XLSX.SSF.parse_date_code(v);
    return p ? `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}` : null;
  }
  const s = String(v ?? '').trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = s.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2}|\d{4})$/);
  if (m) {
    const y = m[3].length === 2 ? `20${m[3]}` : m[3];
    const iso = `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
    return Number.isNaN(new Date(iso).getTime()) ? null : iso;
  }
  return null;
}

const amount = (v: unknown) => {
  const n = Number(String(v ?? '').replace(/[₹,\s]/g, ''));
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 0;
};

// Spellings seen on site sheets, after norm().
const HEAD_ALIASES: Record<string, string> = {
  foodsnackes: 'Food & Snacks', foodandsnacks: 'Food & Snacks', foodsnacks: 'Food & Snacks',
  guesthouseandmaintenance: 'Guest House & Maintenance', guesthousemaintenance: 'Guest House & Maintenance',
  disel: 'Diesel', deisel: 'Diesel',
  mislenious: 'Miscellaneous', miscellaneous: 'Miscellaneous', misc: 'Miscellaneous',
  repairandmaintenance: 'Repair & Maintenance', repairmaintenance: 'Repair & Maintenance',
  mobilerecharge: 'Mobile/TV Recharge', tvrecharge: 'Mobile/TV Recharge', mobiletvrecharge: 'Mobile/TV Recharge',
  stationery: 'Stationery Expenses', stationary: 'Stationery Expenses', stationaryexpenses: 'Stationery Expenses',
  safetythemecelebration: 'Safety Theme Celebration', fuel: 'Fuel Expenses', travel: 'Travel Expenses', medical: 'Medical Expenses',
};

/** The ERP expense head a sheet's head means, or null when it needs mapping by hand. */
export function matchHead(raw: string): string | null {
  const k = norm(raw);
  if (!k) return null;
  return EXPENSE_HEADS.find(h => norm(h) === k) ?? HEAD_ALIASES[k] ?? null;
}

export interface SheetRow {
  sheet: string; rowNo: number; date: string | null; rawDate: string; head: string; job: string; jobDetails: string; poWoNo: string; mode: string;
  description: string; spent: number; received: number; remarks: string; site: string;
}

/** Rows that carry an amount, read with the chosen column map. Blank and heading-only rows are dropped. */
export function extractRows(sheets: SheetData[], map: ColumnMap): SheetRow[] {
  const out: SheetRow[] = [];
  for (const s of sheets) {
    const idx = Object.fromEntries(FIELDS.map(f => [f.key, map[f.key] ? s.headers.indexOf(map[f.key]!) : -1])) as Record<FieldKey, number>;
    const cell = (r: unknown[], k: FieldKey) => (idx[k] >= 0 ? r[idx[k]] : '');
    s.rows.forEach((r, i) => {
      const spent = amount(cell(r, 'spent'));
      const received = amount(cell(r, 'received'));
      if (!spent && !received) return;
      const text = (k: FieldKey) => String(cell(r, k) ?? '').trim();
      out.push({
        sheet: s.name, rowNo: s.firstRow + i, date: toIsoDate(cell(r, 'date')), rawDate: text('date'),
        head: text('head'), job: text('job'), jobDetails: text('jobDetails'), poWoNo: text('poWoNo'), mode: text('mode'),
        description: text('description'), spent, received, remarks: text('remarks'), site: text('site'),
      });
    });
  }
  return out;
}

/**
 * Where a sheet's stated opening balance differs from the previous sheet's closing
 * (its opening + received − spent), so the user can check the books before importing.
 */
export function openingMismatches(sheets: SheetData[], rows: SheetRow[]) {
  const issues: { sheet: string; stated: number; expected: number }[] = [];
  for (let i = 1; i < sheets.length; i++) {
    const prev = sheets[i - 1];
    if (prev.opening === null || sheets[i].opening === null) continue;
    const moved = rows.filter(r => r.sheet === prev.name).reduce((t, r) => t + r.received - r.spent, 0);
    const expected = Math.round((prev.opening + moved) * 100) / 100;
    if (Math.abs(expected - sheets[i].opening!) > 0.5) issues.push({ sheet: sheets[i].name, stated: sheets[i].opening!, expected });
  }
  return issues;
}

/** Downloads the cash book (or the import template) as a formatted Excel file. */
export async function generateExcelFile(
  data: Array<{
    date: string; voucherNo: string; siteCode?: string; category?: string; jobCode?: string; jobDescription?: string;
    referenceNo?: string; paymentMode?: string; description: string; received?: number; spent?: number; balance: number; remarks?: string;
  }>,
  filename: string,
) {
  const workbook = new Workbook();
  const ws = workbook.addWorksheet('Site Petty Cash');
  ws.columns = [
    { header: 'Date', width: 12 }, { header: 'Voucher', width: 22 }, { header: 'Head', width: 24 }, { header: 'Job Code', width: 22 },
    { header: 'PO No', width: 18 }, { header: 'Site Code', width: 16 }, { header: 'Job Details', width: 28 }, { header: 'Mode', width: 10 },
    { header: 'Description', width: 32 }, { header: 'Received', width: 14 }, { header: 'Spent', width: 14 }, { header: 'Balance', width: 14 },
    { header: 'Remarks', width: 24 },
  ];
  const head = ws.getRow(1);
  head.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  head.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4472C4' } };
  for (const r of data) {
    ws.addRow([r.date, r.voucherNo, r.category, r.jobCode, r.referenceNo, r.siteCode, r.jobDescription, r.paymentMode, r.description, r.received, r.spent, r.balance, r.remarks]);
  }
  for (const col of [10, 11, 12]) ws.getColumn(col).numFmt = '#,##0.00';

  const buffer = await workbook.xlsx.writeBuffer();
  const url = URL.createObjectURL(new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
