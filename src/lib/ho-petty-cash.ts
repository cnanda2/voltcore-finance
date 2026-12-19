/**
 * HO Petty Cash — the head-office cash book, kept the way the "Ho Expenses
 * Personal 24-25 (All Month)" workbook keeps it: one row per movement with a
 * Category (HO / BALCO / HILTI / …), a Site (OFFICE / WORKSHOP / GAP / …), an
 * Account Type (the expense head), a payment Mode, a Description, a Debit
 * (paid out) or Credit (received), and a running Balance.
 *
 * Entries live in FinCashEntry (the HO book in FinCashBook); Category and
 * Site link to Master Setup › Sites, Account Type to FinCashHead, Job Code to
 * Job Master — see src/lib/cash-book.ts.
 */

import { type FieldErrors, MAX_AMOUNT, TEXT_MAX, checkAmount, checkDate, checkText, compact, maxMessage } from './field-rules'

export const DEBIT = 'Debit' // money paid out of the HO float
export const CREDIT = 'Credit' // money received into the HO float

/** The top-level groupings used in the workbook's Category column. */
export const HO_CATEGORIES = [
  'HO', 'BALCO', 'HILTI', 'VEDANTA', 'WORKSHOP', 'ADITYA ALUMINIUM LAPANGA',
  'UNITED', 'MACON', 'VR MOVERS',
] as const

/** The workbook's Account Type (expense head) list. Free text is still accepted. */
export const HO_ACCOUNT_TYPES = [
  'RECEIPT', 'PAYMENT', 'SITE FUND', 'ADVANCE', 'SALARY', 'SITE PURCHASE', 'FUEL EXPENSES',
  'ROOM RENT', 'FOOD & SNACKES', 'TRAVEL EXPENSES', 'MEDICAL EXPENSES', 'REPAIR & MAINTENANCE',
  'MISCELLANEOUS', 'PUJA EXPENSES', 'STATIONERY EXPENSES', 'TOOLS AND TACKLES',
  'MOBILE/TV RECHARGE', 'GUEST HOUSE AND MAINTENANCE', 'GROCERY', 'CYLINDER', 'ELECTRICITY BILL',
  'HIRING CHARGE', 'TREAT', 'GIFTS', 'Personal', 'ASSET', 'SHUTDOWN PURPOSE', 'BALANCE',
] as const

/** Payment modes seen across the workbook; more can be typed on an entry. */
export const HO_MODES = ['CASH', 'ONLINE', 'UPI', 'RTGS', 'NEFT', 'CHEQUE'] as const

export interface HoEntryInput {
  date?: unknown
  type?: unknown
  amount?: unknown
  accountType?: unknown
  category?: unknown
  site?: unknown
  mode?: unknown
  description?: unknown
  jobCode?: unknown
  referenceNo?: unknown
  remarks?: unknown
}

export interface HoRecord {
  date: Date
  type: string
  amount: number
  description: string
  category: string // account type (FinCashHead name)
  costCenter: string // HO Category: a Master Setup site code or name ('' = none)
  department: string // HO Site: a Master Setup site code or name ('' = none)
  paymentMode: string
  jobCode: string | null
  referenceNo: string | null // PO number, synced from Job Master when the job has a PO
  remarks: string | null
}

const clean = (v: unknown) => String(v ?? '').trim()

export type HoField = 'date' | 'amount' | 'accountType' | 'description' | 'mode' | 'referenceNo' | 'remarks'

/** Field-level rules for the HO entry form; the same limits checkHoEntry enforces on the server. */
export function validateHoForm(f: {
  date: unknown; amount: unknown; accountType: unknown; description: unknown; mode: unknown; referenceNo?: unknown; remarks?: unknown
}): FieldErrors<HoField> {
  return compact<HoField>({
    date: checkDate(f.date),
    amount: checkAmount(f.amount),
    accountType: checkText(f.accountType, { required: 'Choose or enter an account type' }),
    description: checkText(f.description, { required: 'Enter who was paid or what was received', max: TEXT_MAX.description }),
    mode: checkText(f.mode, { required: 'Choose a payment mode', max: 30 }),
    referenceNo: checkText(f.referenceNo, { max: TEXT_MAX.reference }),
    remarks: checkText(f.remarks, { max: TEXT_MAX.remarks }),
  })
}

/** Validates a form/import row and returns the FinPettyCash columns to save. */
export function checkHoEntry(input: HoEntryInput): { error: string } | { data: HoRecord } {
  const date = new Date(String(input.date ?? ''))
  if (!input.date || Number.isNaN(date.getTime())) return { error: 'A valid date is required' }
  if (date.getTime() > Date.now() + 86_400_000) return { error: 'Date cannot be in the future' }

  const type = input.type === DEBIT || input.type === CREDIT ? input.type : null
  if (!type) return { error: 'Choose whether money was paid out (Debit) or received (Credit)' }

  const amount = Math.round(Number(input.amount) * 100) / 100
  if (!Number.isFinite(amount) || amount <= 0) return { error: 'Amount must be more than zero' }
  if (amount > MAX_AMOUNT) return { error: 'Amount is too large' }

  const accountType = clean(input.accountType).toUpperCase()
  if (!accountType) return { error: 'Choose or enter an account type' }

  const description = clean(input.description)
  if (!description) return { error: 'Enter who was paid or what was received' }
  if (description.length > TEXT_MAX.description) return { error: maxMessage(TEXT_MAX.description) }
  if (clean(input.remarks).length > TEXT_MAX.remarks) return { error: `Remarks ${maxMessage(TEXT_MAX.remarks).toLowerCase()}` }
  if (clean(input.referenceNo).length > TEXT_MAX.reference) return { error: `PO number ${maxMessage(TEXT_MAX.reference).toLowerCase()}` }

  const mode = clean(input.mode).toUpperCase() || 'CASH'

  return {
    data: {
      date,
      type,
      amount,
      description,
      category: accountType,
      costCenter: clean(input.category),
      department: clean(input.site),
      paymentMode: mode,
      jobCode: clean(input.jobCode) || null,
      referenceNo: clean(input.referenceNo) || null,
      remarks: clean(input.remarks) || null,
    },
  }
}

export interface HoRow {
  id: number
  voucherNo?: string
  date: Date | string
  type: string
  amount: number
  category: string | null
  costCenter: string | null
  department: string | null
  paymentMode: string | null
  jobCode?: string | null
  referenceNo?: string | null
  description: string
  remarks: string | null
  transferNo?: string | null
}

/** The API/UI shape: one row with its own debit, credit and running balance. */
export interface HoEntry {
  id: number
  voucherNo: string
  date: string
  category: string
  site: string
  accountType: string
  mode: string
  description: string
  debit: number
  credit: number
  amount: number
  type: string
  jobCode: string
  poNo: string
  balance: number
  remarks: string
  transferNo: string // set when an HO fund transfer posted it (locked)
}

const iso = (v: Date | string) => (typeof v === 'string' ? v.slice(0, 10) : v.toISOString().slice(0, 10))

/** Turns FinPettyCash rows into the workbook's columns, with a running balance. */
export function toHoEntries(rows: HoRow[]): HoEntry[] {
  const sorted = [...rows].sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime() || a.id - b.id)
  let balance = 0
  return sorted.map((r) => {
    const isCredit = r.type === CREDIT
    balance = Math.round((balance + (isCredit ? r.amount : -r.amount)) * 100) / 100
    return {
      id: r.id,
      voucherNo: r.voucherNo ?? '',
      date: iso(r.date),
      category: r.costCenter || '',
      site: r.department || '',
      accountType: r.category || '',
      mode: r.paymentMode || 'CASH',
      description: r.description,
      debit: isCredit ? 0 : r.amount,
      credit: isCredit ? r.amount : 0,
      amount: r.amount,
      type: r.type,
      jobCode: r.jobCode || '',
      poNo: r.referenceNo || '',
      balance,
      remarks: r.remarks || '',
      transferNo: r.transferNo || '',
    }
  })
}
