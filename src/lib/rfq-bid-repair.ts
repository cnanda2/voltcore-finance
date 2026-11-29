// RFQ bids point at FinRFQLineItem.id. Older versions of
// PUT /api/procurement/rfqs[/:id] recreated line items (fresh ids) while the
// payload kept the caller's original lineItemId, so the stored bids ended up
// dangling. A dangling bid never matches a line item: the quotation comparison
// matrix renders ₹0 for every vendor and "Generate PO" aborts with
// "Selected supplier has no priced bids".

export interface RfqLineItemRef { id: number }
export interface RfqBidRef { id?: number; vendorId: number; lineItemId: number }

/** Line items belonging to an RFQ, ordered by id. */
const orderedItems = <T extends RfqLineItemRef>(lineItems: T[]): T[] =>
  [...lineItems].sort((a, b) => Number(a.id) - Number(b.id));

/**
 * Re-links bids whose lineItemId is not one of this RFQ's line items.
 *
 * Pairing is per vendor, in bid order: each vendor's dangling bids are matched
 * against the line items that vendor has no live bid for (falling back to every
 * line item when the counts do not line up). Returns the same array with the
 * corrected lineItemId so callers can render from it even when persisting fails.
 */
export function remapDanglingBids<T extends RfqBidRef>(
  lineItems: RfqLineItemRef[],
  bids: T[],
): T[] {
  if (!Array.isArray(lineItems) || lineItems.length === 0 || !Array.isArray(bids) || bids.length === 0) return bids;
  const valid = new Set(lineItems.map(li => Number(li.id)));
  const dangling = bids.filter(b => !valid.has(Number(b.lineItemId)));
  if (!dangling.length) return bids;

  const items = orderedItems(lineItems);
  const byVendor = new Map<number, T[]>();
  for (const bid of dangling) {
    const vendorId = Number(bid.vendorId);
    const bucket = byVendor.get(vendorId);
    if (bucket) bucket.push(bid);
    else byVendor.set(vendorId, [bid]);
  }

  for (const [vendorId, list] of byVendor) {
    const covered = new Set(
      bids
        .filter(b => Number(b.vendorId) === vendorId && valid.has(Number(b.lineItemId)))
        .map(b => Number(b.lineItemId)),
    );
    const free = items.filter(li => !covered.has(Number(li.id)));
    const pool = free.length ? free : items;
    if (!pool.length) continue;
    list.sort((a, b) => Number(a.id ?? 0) - Number(b.id ?? 0));
    list.forEach((bid, i) => { bid.lineItemId = Number(pool[i % pool.length].id); });
  }
  return bids;
}

/** True when the RFQ has bids that do not resolve to one of its line items. */
export function hasDanglingBids(rfq: { lineItems?: RfqLineItemRef[]; bids?: RfqBidRef[] }): boolean {
  const items = rfq.lineItems ?? [];
  const bids = rfq.bids ?? [];
  if (!items.length || !bids.length) return false;
  const valid = new Set(items.map(li => Number(li.id)));
  return bids.some(b => !valid.has(Number(b.lineItemId)));
}

/**
 * Read-time repair: remaps dangling bids in place (so the JSON response is
 * already correct) and persists the correction so a later RFQ edit — which only
 * keeps bids whose lineItemId is alive — cannot drop them.
 */
export async function repairDanglingBids<T extends { id: number; lineItems?: RfqLineItemRef[]; bids?: (RfqBidRef & { id: number })[] }>(
  pdb: any,
  rfqs: T[],
): Promise<T[]> {
  if (!Array.isArray(rfqs)) return rfqs;
  for (const rfq of rfqs) {
    if (!hasDanglingBids(rfq)) continue;
    remapDanglingBids(rfq.lineItems ?? [], rfq.bids ?? []);
    for (const bid of rfq.bids ?? []) {
      if (bid.id === undefined) continue;
      try {
        await pdb.finRFQBid.update({ where: { id: bid.id }, data: { lineItemId: Number(bid.lineItemId) } });
      } catch { /* response is already remapped — keep going */ }
    }
  }
  return rfqs;
}
