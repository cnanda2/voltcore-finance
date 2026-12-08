// Receipt, invoice-match and total breakdown rules for a purchase order.
// Pure functions: shared by the screens and the API.

export interface MatchLine { quantity: number; unitRate: number; receivedQty?: number | null; taxPercent?: number | null }
export interface MatchPo {
  totalAmount: number
  subtotal?: number | null
  taxAmount?: number | null
  items?: MatchLine[]
  accountsPayables?: { amount: number; status: string }[]
}

export const round2 = (n: number) => Math.round(n * 100) / 100
const lineSum = (po: MatchPo) => round2((po.items || []).reduce((s, i) => s + i.quantity * i.unitRate, 0))

/** Bills in these states are not yet (or no longer) a claim against the PO. */
export const UNBILLED_STATUSES = ['Draft', 'Rejected', 'Cancelled']

/**
 * What the PO total is made of. `consistent` is false when the stored total is
 * below the lines plus tax (the amount was edited later) — show the total only.
 */
export function poBreakdown(po: MatchPo) {
  const total = round2(po.totalAmount || 0)
  const lines = lineSum(po)
  let tax = po.taxAmount || 0
  // Older POs carry the tax only on their lines.
  if (!tax && !po.subtotal) {
    const onLines = round2((po.items || []).reduce((s, i) => s + (i.quantity * i.unitRate * (i.taxPercent || 0)) / 100, 0))
    if (onLines > 0 && Math.abs(lines + onLines - total) < 1) tax = onLines
  }
  const goods = po.items?.length ? lines : po.subtotal || round2(total - tax)
  const charges = round2(total - goods - tax)
  const base = total - tax
  return {
    goods,
    tax,
    charges: charges > 0.01 ? charges : 0,
    total,
    gstRate: tax > 0 && base > 0 ? round2((tax / base) * 100) : 0,
    consistent: charges > -1,
  }
}

export type ReceiptState = 'No lines' | 'Pending' | 'Partial' | 'Full'

export function receiptState(po: MatchPo): ReceiptState {
  const items = po.items || []
  if (!items.length) return 'No lines'
  if (items.every(i => (i.receivedQty || 0) >= i.quantity)) return 'Full'
  return items.some(i => (i.receivedQty || 0) > 0) ? 'Partial' : 'Pending'
}

export type MatchState = 'Not billed' | 'No lines to match' | 'Billed before receipt' | 'Part billed' | 'Over-billed' | 'Matched'

/** Billed value (before tax) against the value actually received. */
export function invoiceMatch(po: MatchPo): { state: MatchState; billed: number; expected: number } {
  const billed = round2((po.accountsPayables || []).filter(b => !UNBILLED_STATUSES.includes(b.status)).reduce((s, b) => s + b.amount, 0))
  const full = receiptState(po) === 'Full'
  const received = (po.items || []).reduce((s, i) => s + Math.min(i.receivedQty || 0, i.quantity) * i.unitRate, 0)
  // Freight and other charges are billed once everything has arrived.
  const expected = round2(received + (full ? poBreakdown(po).charges : 0))
  const state: MatchState = billed <= 0 ? 'Not billed'
    : !po.items?.length ? 'No lines to match'
    : expected <= 0 ? 'Billed before receipt'
    : billed > expected + 1 ? 'Over-billed'
    : full && billed >= expected - 1 ? 'Matched'
    : 'Part billed'
  return { state, billed, expected }
}
