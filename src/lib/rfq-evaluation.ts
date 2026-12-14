// Shared RFQ bid evaluation, used by RFQ Management, Quotation Comparison and
// the award endpoint so all three agree on totals and on the recommended vendor.
//
// Rules:
//  - A bid "prices" a line when its unit price is > 0.
//  - Only compliant, priced bids count towards a line's lowest price.
//  - A vendor is only recommended when it has a compliant price for EVERY line
//    (a vendor quoting 1 of 5 items is not "cheapest"). Among those, the lowest
//    total wins. If no vendor quoted everything, there is no recommendation.

export interface EvalLine { id: number; qty: number }
export interface EvalBid {
  vendorId: number
  lineItemId: number
  unitPrice: number
  leadTime?: number | null
  compliant?: boolean | null
}

export interface VendorEvaluation {
  vendorId: number
  totalLines: number
  /** Lines this vendor priced (unit price > 0). */
  pricedLines: number
  /** Lines this vendor priced with a compliant bid. */
  compliantLines: number
  /** Priced and compliant on every line. */
  fullCoverage: boolean
  /** Σ qty × unit price over the lines this vendor priced. */
  total: number
  /** Longest lead time over the priced lines, in days. */
  maxLeadTime: number
}

const isPriced = (b: EvalBid) => Number.isFinite(Number(b.unitPrice)) && Number(b.unitPrice) > 0
const isCompliant = (b: EvalBid) => b.compliant !== false
const round2 = (n: number) => Math.round(n * 100) / 100

export function evaluateVendor(vendorId: number, lines: EvalLine[], bids: EvalBid[]): VendorEvaluation {
  const mine = bids.filter(b => Number(b.vendorId) === vendorId && isPriced(b))
  let total = 0, priced = 0, compliant = 0, maxLeadTime = 0
  for (const line of lines) {
    const bid = mine.find(b => Number(b.lineItemId) === line.id)
    if (!bid) continue
    priced++
    if (isCompliant(bid)) compliant++
    total += Number(bid.unitPrice) * (Number(line.qty) || 0)
    maxLeadTime = Math.max(maxLeadTime, Number(bid.leadTime) || 0)
  }
  return {
    vendorId,
    totalLines: lines.length,
    pricedLines: priced,
    compliantLines: compliant,
    fullCoverage: lines.length > 0 && compliant === lines.length,
    total: round2(total),
    maxLeadTime,
  }
}

/** Evaluations for the given vendors (default: every vendor with a priced bid), sorted by id. */
export function evaluateVendors(lines: EvalLine[], bids: EvalBid[], vendorIds?: number[]): VendorEvaluation[] {
  const ids = vendorIds ?? [...new Set(bids.filter(isPriced).map(b => Number(b.vendorId)))]
  return [...new Set(ids)].sort((a, b) => a - b).map(v => evaluateVendor(v, lines, bids))
}

/** Lowest total among vendors that quoted every line compliantly; null if none did. */
export function recommendVendor(evals: VendorEvaluation[]): number | null {
  let best: VendorEvaluation | null = null
  for (const e of evals) {
    if (!e.fullCoverage) continue
    if (!best || e.total < best.total || (e.total === best.total && e.maxLeadTime < best.maxLeadTime)) best = e
  }
  return best?.vendorId ?? null
}

/** Lowest compliant unit price for a line, or null when no compliant priced bid exists. */
export function lowestCompliantPrice(lineItemId: number, bids: EvalBid[]): number | null {
  const prices = bids
    .filter(b => Number(b.lineItemId) === lineItemId && isPriced(b) && isCompliant(b))
    .map(b => Number(b.unitPrice))
  return prices.length ? Math.min(...prices) : null
}

// ── Award allocation ───────────────────────────────────────────────────────
//
// Management decides who wins each line: either one vendor for the whole RFQ
// ("best fit") or a vendor per line ("line-wise"). Nothing here picks a vendor;
// it only prices the choice that was made. One PO is raised per vendor chosen.

export interface Allocation { lineItemId: number; vendorId: number }

export interface VendorAllocationSummary {
  vendorId: number
  lineItemIds: number[]
  subtotal: number
  freight: number
  tax: number
  total: number
  /** Allocated lines whose bid is marked non-compliant. */
  nonCompliant: number
}

export interface AllocationSummary {
  byVendor: VendorAllocationSummary[]
  grandTotal: number
  /** Lines with no vendor chosen (they will not go on any PO). */
  unallocated: number[]
  /** Allocations pointing at a vendor with no priced bid on that line. */
  invalid: Allocation[]
}

/** Best fit: every line the vendor priced goes to that vendor. */
export function allocateAllToVendor(lines: EvalLine[], bids: EvalBid[], vendorId: number): Allocation[] {
  return lines
    .filter(l => bids.some(b => Number(b.vendorId) === vendorId && Number(b.lineItemId) === l.id && isPriced(b)))
    .map(l => ({ lineItemId: l.id, vendorId }))
}

/**
 * Prices an allocation. Tax is charged on subtotal + freight, matching how the
 * award endpoint builds each PO.
 */
export function summariseAllocation(
  lines: EvalLine[],
  bids: EvalBid[],
  allocations: Allocation[],
  freightByVendor: Record<number, number> = {},
  taxPercent = 0,
): AllocationSummary {
  const groups = new Map<number, VendorAllocationSummary>()
  const allocated = new Set<number>()
  const invalid: Allocation[] = []
  for (const a of allocations) {
    const line = lines.find(l => l.id === a.lineItemId)
    const bid = bids.find(b => Number(b.vendorId) === a.vendorId && Number(b.lineItemId) === a.lineItemId && isPriced(b))
    if (!line || !bid || allocated.has(a.lineItemId)) { invalid.push(a); continue }
    allocated.add(a.lineItemId)
    let g = groups.get(a.vendorId)
    if (!g) { g = { vendorId: a.vendorId, lineItemIds: [], subtotal: 0, freight: 0, tax: 0, total: 0, nonCompliant: 0 }; groups.set(a.vendorId, g) }
    g.lineItemIds.push(a.lineItemId)
    g.subtotal += Number(bid.unitPrice) * (Number(line.qty) || 0)
    if (!isCompliant(bid)) g.nonCompliant++
  }
  const byVendor = [...groups.values()].sort((a, b) => a.vendorId - b.vendorId).map(g => {
    const subtotal = round2(g.subtotal)
    const freight = round2(Math.max(0, Number(freightByVendor[g.vendorId]) || 0))
    const tax = round2((subtotal + freight) * (Number(taxPercent) || 0) / 100)
    return { ...g, subtotal, freight, tax, total: round2(subtotal + freight + tax) }
  })
  return {
    byVendor,
    grandTotal: round2(byVendor.reduce((s, g) => s + g.total, 0)),
    unallocated: lines.filter(l => !allocated.has(l.id)).map(l => l.id),
    invalid,
  }
}

// ── Status workflow ────────────────────────────────────────────────────────

export const RFQ_STATUSES = ['Draft', 'Sent', 'Responses Received', 'Awarded', 'Cancelled'] as const
export type RfqStatus = typeof RFQ_STATUSES[number]

/**
 * Manual status changes allowed through the edit endpoint. "Responses Received"
 * is set by recording a bid and "Awarded" only by the award endpoint (which also
 * raises the PO), so neither can be chosen by hand.
 */
export const MANUAL_TRANSITIONS: Record<string, string[]> = {
  Draft: ['Sent', 'Cancelled'],
  Sent: ['Cancelled'],
  'Responses Received': ['Cancelled'],
  Awarded: [],
  Cancelled: ['Draft'],
}

/** Statuses in which vendor responses can still be recorded. */
export const OPEN_FOR_BIDS = ['Draft', 'Sent', 'Responses Received']
/** Statuses from which an RFQ can be awarded. */
export const AWARDABLE = ['Sent', 'Responses Received']

/** PO statuses that no longer hold an award: the RFQ can be awarded again. */
export const DEAD_PO_STATUSES = ['Cancelled', 'Rejected']

/** POs raised from an RFQ that still stand (not cancelled or rejected). */
export const livePos = <T extends { status?: string | null }>(pos: T[]): T[] =>
  pos.filter(p => !DEAD_PO_STATUSES.includes(String(p.status ?? '')))

/**
 * Whether an RFQ can be awarded now, given how many of its POs still stand.
 * An RFQ marked Awarded with no live PO (awarded under the old flow without a
 * PO, or whose PO was cancelled, rejected or deleted) stays awardable so a PO
 * can still be raised.
 */
export const canAwardRfq = (status: string, livePoCount: number): boolean =>
  livePoCount === 0 && (AWARDABLE.includes(status) || status === 'Awarded')
