/**
 * Site Petty Cash — a site's cash book. Each entry is money received at the
 * site (from HO / a manager) or money spent there, against a job of that site.
 * Entries live in FinCashEntry, in the site's own FinCashBook, linked to the
 * expense head (FinCashHead), Job Master and the PO — see src/lib/cash-book.ts.
 * The Finance dashboard's petty-cash in/out totals include them.
 */

import { type FieldErrors, TEXT_MAX, checkAmount, checkDate, checkText, compact, maxMessage } from './field-rules'

export const RECEIVED = 'Credit' // money into the site's cash
export const SPENT = 'Debit' // money paid out from it
export const RECEIPT_HEAD = 'Amount Received'

/** Expense heads used by site cash books (order = the voucher-code order on site sheets). */
export const EXPENSE_HEADS = [
  'Safety Theme Celebration', 'Travel Expenses', 'Advance', 'Treat', 'Food & Snacks', 'Fuel Expenses',
  'Room Rent', 'Medical Expenses', 'Repair & Maintenance', 'Miscellaneous', 'Puja Expenses',
  'Stationery Expenses', 'Site Purchase', 'Mobile/TV Recharge', 'Guest House & Maintenance',
  'Electricity Bill', 'Diesel',
  // Heads from the client's expense-report letter (item 6). Appended so the
  // voucher codes of the heads above stay the same.
  'Folding Expenses', 'Vehicle Expenses', 'Labour Expenses', 'Material Expenses', 'Other Expenses',
] as const

export const PAYMENT_MODES = ['Cash', 'UPI', 'RTGS', 'NEFT', 'Cheque'] as const

const isOneOf = (list: readonly string[], v: unknown) => list.find(x => x.toLowerCase() === String(v ?? '').trim().toLowerCase())

export type SiteField = 'siteId' | 'date' | 'category' | 'jobCode' | 'amount' | 'paymentMode' | 'description' | 'referenceNo' | 'remarks'

/**
 * Field-level rules for the site entry form. `jobs` are the Job Master rows with
 * their siteId, so a job from another site is caught before saving. A spent entry
 * needs a job only when the site has jobs; sites without any (the workshop, a new
 * site) can still record expenses.
 */
export function validateSiteForm(f: {
  siteId: unknown; date: unknown; type: unknown; category: unknown; jobCode: unknown; amount: unknown;
  paymentMode: unknown; description: unknown; referenceNo?: unknown; remarks?: unknown
}, jobs: { jobCode: string; siteId: number }[]): FieldErrors<SiteField> {
  const spent = f.type === SPENT
  const job = String(f.jobCode ?? '').trim()
  const jobAtSite = job ? jobs.some(j => j.jobCode === job && j.siteId === Number(f.siteId)) : true
  const siteHasJobs = jobs.some(j => j.siteId === Number(f.siteId))
  return compact<SiteField>({
    siteId: Number(f.siteId) > 0 ? undefined : 'Select a site',
    date: checkDate(f.date),
    category: spent ? (isOneOf(EXPENSE_HEADS, f.category) ? undefined : 'Choose an expense head') : undefined,
    jobCode: spent && !job && siteHasJobs ? 'Choose the job this expense is for' : !jobAtSite ? 'This job does not belong to the selected site' : undefined,
    amount: checkAmount(f.amount),
    paymentMode: isOneOf(PAYMENT_MODES, f.paymentMode) ? undefined : 'Choose a payment mode',
    description: checkText(f.description, {
      required: spent ? 'Enter who was paid or what was bought' : 'Enter who the money was received from',
      max: TEXT_MAX.description,
    }),
    referenceNo: checkText(f.referenceNo, { max: TEXT_MAX.reference }),
    remarks: checkText(f.remarks, { max: TEXT_MAX.remarks }),
  })
}

export interface EntryInput {
  siteId?: unknown; date?: unknown; type?: unknown; category?: unknown; amount?: unknown; paymentMode?: unknown
  description?: unknown; jobCode?: unknown; referenceNo?: unknown; remarks?: unknown
}

/** Checks an entry and returns the columns to save, or the first problem. */
export async function checkEntry(db: any, input: EntryInput) {
  const siteId = Number(input.siteId)
  if (!Number.isInteger(siteId) || siteId <= 0) return { error: 'Select a site' } as const
  const site = await db.finSite.findUnique({ where: { id: siteId }, select: { id: true, siteCode: true } })
  if (!site) return { error: 'Site not found' } as const

  const date = new Date(String(input.date ?? ''))
  if (!input.date || Number.isNaN(date.getTime())) return { error: 'A valid date is required' } as const
  if (date.getTime() > Date.now() + 86_400_000) return { error: 'Date cannot be in the future' } as const

  const type = input.type === RECEIVED || input.type === SPENT ? input.type : null
  if (!type) return { error: 'Choose whether money was received or spent' } as const

  const amount = Math.round(Number(input.amount) * 100) / 100
  if (!Number.isFinite(amount) || amount <= 0) return { error: 'Amount must be more than zero' } as const

  const paymentMode = isOneOf(PAYMENT_MODES, input.paymentMode)
  if (!paymentMode) return { error: `Payment mode must be one of ${PAYMENT_MODES.join(', ')}` } as const

  const description = String(input.description ?? '').trim()
  if (!description) return { error: type === RECEIVED ? 'Enter who the money was received from' : 'Enter who was paid or what was bought' } as const
  if (description.length > TEXT_MAX.description) return { error: maxMessage(TEXT_MAX.description) } as const
  if (String(input.remarks ?? '').trim().length > TEXT_MAX.remarks) return { error: `Remarks ${maxMessage(TEXT_MAX.remarks).toLowerCase()}` } as const
  if (String(input.referenceNo ?? '').trim().length > TEXT_MAX.reference) return { error: `PO number ${maxMessage(TEXT_MAX.reference).toLowerCase()}` } as const

  let category: string = RECEIPT_HEAD
  let jobCode: string | null = null
  if (type === SPENT) {
    const head = isOneOf(EXPENSE_HEADS, input.category)
    if (!head) return { error: 'Choose an expense head' } as const
    category = head
    jobCode = String(input.jobCode ?? '').trim() || null
    if (!jobCode && (await db.finJob.count({ where: { siteId: site.id } })) > 0) return { error: 'Choose the job this expense is for' } as const
  } else if (String(input.jobCode ?? '').trim()) {
    jobCode = String(input.jobCode).trim()
  }
  if (jobCode) {
    const job = await db.finJob.findUnique({ where: { jobCode }, select: { siteId: true } })
    if (!job) return { error: `Job ${jobCode} not found` } as const
    if (job.siteId !== site.id) return { error: `Job ${jobCode} does not belong to this site` } as const
  }

  return {
    site,
    data: {
      siteId: site.id, date, type, category, amount, paymentMode, description, jobCode,
      referenceNo: String(input.referenceNo ?? '').trim() || null,
      remarks: String(input.remarks ?? '').trim() || null,
    },
  } as const
}

export interface BookRow { id: number; siteId: number | null; date: Date | string; type: string; amount: number }

/**
 * Running balance per site, in date order (ties by entry order). `openings` is
 * each site book's opening balance (FinCashBook.openingBalance, by siteId): a
 * book started at go-live begins from the cash in hand that day, not from zero.
 */
export function withRunningBalance<T extends BookRow>(rows: T[], openings: Map<number, number> = new Map()): (T & { balance: number })[] {
  const sorted = [...rows].sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime() || a.id - b.id)
  const bal = new Map<number, number>(openings)
  return sorted.map(r => {
    const key = r.siteId ?? 0
    const next = Math.round(((bal.get(key) ?? 0) + (r.type === RECEIVED ? r.amount : -r.amount)) * 100) / 100
    bal.set(key, next)
    return { ...r, balance: next }
  })
}
