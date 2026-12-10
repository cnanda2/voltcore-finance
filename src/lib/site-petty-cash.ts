/**
 * Site Petty Cash — a site's cash book. Each entry is money received at the
 * site (from HO / a manager) or money spent there, against a job of that site.
 * Entries live in FinPettyCash, tagged linkedType = SITE_BOOK, so the Finance
 * dashboard's petty-cash in/out totals include them.
 */

export const SITE_BOOK = 'SiteCashBook'
export const RECEIVED = 'Credit' // money into the site's cash
export const SPENT = 'Debit' // money paid out from it
export const RECEIPT_HEAD = 'Amount Received'

/** Expense heads used by site cash books (order = the voucher-code order on site sheets). */
export const EXPENSE_HEADS = [
  'Safety Theme Celebration', 'Travel Expenses', 'Advance', 'Treat', 'Food & Snacks', 'Fuel Expenses',
  'Room Rent', 'Medical Expenses', 'Repair & Maintenance', 'Miscellaneous', 'Puja Expenses',
  'Stationery Expenses', 'Site Purchase', 'Mobile/TV Recharge', 'Guest House & Maintenance',
  'Electricity Bill', 'Diesel',
] as const

export const PAYMENT_MODES = ['Cash', 'UPI', 'RTGS', 'NEFT', 'Cheque'] as const

const isOneOf = (list: readonly string[], v: unknown) => list.find(x => x.toLowerCase() === String(v ?? '').trim().toLowerCase())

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

  let category: string = RECEIPT_HEAD
  let jobCode: string | null = null
  if (type === SPENT) {
    const head = isOneOf(EXPENSE_HEADS, input.category)
    if (!head) return { error: 'Choose an expense head' } as const
    category = head
    jobCode = String(input.jobCode ?? '').trim() || null
    if (!jobCode) return { error: 'Choose the job this expense is for' } as const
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

/** Running balance per site, in date order (ties by entry order). */
export function withRunningBalance<T extends BookRow>(rows: T[]): (T & { balance: number })[] {
  const sorted = [...rows].sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime() || a.id - b.id)
  const bal = new Map<number, number>()
  return sorted.map(r => {
    const key = r.siteId ?? 0
    const next = Math.round(((bal.get(key) ?? 0) + (r.type === RECEIVED ? r.amount : -r.amount)) * 100) / 100
    bal.set(key, next)
    return { ...r, balance: next }
  })
}
