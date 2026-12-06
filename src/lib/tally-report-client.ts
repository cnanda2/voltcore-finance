// Client helpers for the report screens that display a Tally Excel export
// (Day Book, Sales Register, Sundry Debtors / Creditors). Uploads go through
// /api/fin/tally-sync, which parses the sheet and keeps the rows on a
// FinTallySync record; the reports read the latest one without committing it.

export type TallyImportType = 'DayBook' | 'SundryDebtors' | 'SundryCreditors';

export interface TallyImport<R> {
  id: number; fileName: string; createdAt: string; periodFrom: string | null; periodTo: string | null;
  totalRows: number; records: R[];
}

export interface DayBookRecord {
  date: string; particulars: string; vchType: string; vchNo: string; debit: number; credit: number; sheet?: string;
  /** Set on vouchers posted in the ERP (from /api/fin/day-book); absent on Tally-imported rows. */
  source?: 'ERP' | 'Tally'; group?: 'sales' | 'purchase' | 'other'; entryNo?: string; narration?: string | null;
}

/** ERP vouchers (posted journal entries) in Day Book shape. */
export async function fetchErpDayBook(): Promise<DayBookRecord[]> {
  const j = await fetch('/api/fin/day-book', { cache: 'no-store' }).then(r => r.json());
  if (!j.success) throw new Error(j.error || 'Failed to load ERP vouchers');
  return j.data;
}

/** Register a voucher belongs to: ERP rows carry it; Tally rows are sales unless marked purchase. */
export function rowGroup(r: DayBookRecord): 'sales' | 'purchase' | 'other' {
  return r.group ?? (isPurchaseRow(r) ? 'purchase' : 'sales');
}
export interface SundryRecord { name: string; debit: number; credit: number; }

export async function fetchLatestTallyImport<R>(type: TallyImportType): Promise<TallyImport<R> | null> {
  const j = await fetch(`/api/fin/tally-sync?type=${type}`, { cache: 'no-store' }).then(r => r.json());
  if (!j.success) throw new Error(j.error || 'Failed to load Tally import');
  return j.data;
}

export async function uploadTallyFile(type: TallyImportType, file: File): Promise<number> {
  const fd = new FormData();
  fd.append('file', file);
  fd.append('type', type);
  const j = await fetch('/api/fin/tally-sync', { method: 'POST', body: fd }).then(r => r.json());
  if (!j.success) throw new Error(j.error || 'Import failed');
  return j.totalRows as number;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** Tally dates arrive as Excel serials, "1-Apr-26", "01/04/2026" or ISO strings. */
export function parseTallyDate(v: unknown): Date | null {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number' || /^\d+(\.\d+)?$/.test(String(v).trim())) {
    const n = Number(v);
    if (n > 20000 && n < 80000) return new Date(Math.round((n - 25569) * 86400 * 1000));
    return null;
  }
  const s = String(v).trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  m = s.match(/^(\d{1,2})[-\s]([A-Za-z]{3})[A-Za-z]*[-\s](\d{2,4})$/);
  if (m) {
    const mon = MONTHS.indexOf(m[2].toLowerCase());
    if (mon < 0) return null;
    const yr = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    return new Date(yr, mon, Number(m[1]));
  }
  m = s.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})$/);
  if (m) {
    const yr = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    return new Date(yr, Number(m[2]) - 1, Number(m[1]));
  }
  return null;
}

export const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Indian financial year label (Apr–Mar) a date falls in, e.g. "2026-27". */
export function finYearOf(d: Date): string {
  const y = d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1;
  return `${y}-${String(y + 1).slice(-2)}`;
}

export function isPurchaseRow(r: DayBookRecord): boolean {
  return /purchase/i.test(r.vchType || '') || /purchase/i.test(r.sheet || '');
}

export const inr = (n: number) => `₹${(n ?? 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
