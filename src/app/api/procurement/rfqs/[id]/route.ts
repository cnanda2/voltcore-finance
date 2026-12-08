import { NextRequest, NextResponse } from 'next/server'
import { getDbForRequest } from '@/lib/db'
import { MANUAL_TRANSITIONS, OPEN_FOR_BIDS } from '@/lib/rfq-evaluation'

export const dynamic = 'force-dynamic'

const INCLUDE = { lineItems: true, bids: true, purchaseOrders: { select: { id: true, poNo: true, status: true, vendorName: true, totalAmount: true } } }

const fail = (error: string, status = 400, code?: string, extra?: Record<string, unknown>) =>
  NextResponse.json({ success: false, error, ...(code ? { code } : {}), ...(extra ?? {}) }, { status })

/** End of the deadline day, so a bid recorded on the deadline date is on time. */
const deadlinePassed = (deadline: Date) => {
  const end = new Date(deadline)
  end.setUTCHours(23, 59, 59, 999)
  return Date.now() > end.getTime()
}

// PUT /api/procurement/rfqs/:id
//
// Two modes:
//  1. { vendorBidVendorId, bids, allowLate? } — record (replace) one vendor's response.
//  2. RFQ header / line items / invited vendors / manual status change.
//     Edits that would delete recorded bids (removing a line item or un-inviting
//     a vendor who responded) are refused with code BIDS_WOULD_BE_DROPPED until
//     the caller resends with confirmDropBids: true.
export async function PUT(request: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params
    const rfqId = Number(id)
    if (!Number.isInteger(rfqId)) return fail('Invalid id')
    const body = await request.json()
    const { lineItems, bids, vendorIds, vendorBidVendorId, allowLate, confirmDropBids, ...raw } = body
    const pdb = getDbForRequest(request)
    const current = await pdb.finRFQ.findUnique({ where: { id: rfqId }, include: { bids: true, lineItems: { orderBy: { id: 'asc' } } } })
    if (!current) return fail('RFQ not found', 404)

    // ── Mode 1: record one vendor's response ─────────────────────────────
    if (vendorBidVendorId !== undefined) {
      const vendorId = Number(vendorBidVendorId)
      if (!Number.isInteger(vendorId) || vendorId <= 0) return fail('Invalid vendor for RFQ response')
      if (!OPEN_FOR_BIDS.includes(current.status)) return fail(`Responses cannot be recorded on a ${current.status} RFQ`, 409)
      if (!current.vendorIds.includes(vendorId)) return fail('This vendor was not invited to the RFQ — invite them first')
      if (!Array.isArray(bids) || bids.length === 0) return fail('Enter a priced response for at least one line item')
      if (deadlinePassed(current.responseDeadline) && allowLate !== true) {
        return fail('The response deadline has passed', 409, 'PAST_DEADLINE')
      }

      const lineItemRows = await pdb.finRFQLineItem.findMany({ where: { rfqId }, select: { id: true } })
      const lineItemIds = new Set(lineItemRows.map(item => item.id))
      const seen = new Set<number>()
      const bidRows: Array<{ rfqId: number; vendorId: number; lineItemId: number; unitPrice: number; leadTime: number; notes: string | null; compliant: boolean }> = []
      for (const bid of bids) {
        const lineItemId = Number(bid.lineItemId)
        const unitPrice = Number(bid.unitPrice)
        const leadTime = bid.leadTime == null ? 0 : Number(bid.leadTime)
        if (!lineItemIds.has(lineItemId)) return fail('Response contains a line item that does not belong to this RFQ')
        if (seen.has(lineItemId)) return fail('Response contains the same line item twice')
        seen.add(lineItemId)
        if (Number(bid.vendorId) !== vendorId) return fail('Response vendor does not match the selected vendor')
        if (!Number.isFinite(unitPrice) || unitPrice <= 0) return fail('Unit price must be greater than zero')
        if (!Number.isInteger(leadTime) || leadTime < 0) return fail('Lead time must be a non-negative whole number of days')
        bidRows.push({ rfqId, vendorId, lineItemId, unitPrice, leadTime, notes: bid.notes || null, compliant: bid.compliant !== false })
      }

      await pdb.$transaction(async tx => {
        await tx.finRFQBid.deleteMany({ where: { rfqId, vendorId } })
        await tx.finRFQBid.createMany({ data: bidRows })
        if (current.status !== 'Responses Received') {
          await tx.finRFQ.update({ where: { id: rfqId }, data: { status: 'Responses Received' } })
        }
      })
      const record = await pdb.finRFQ.findUnique({ where: { id: rfqId }, include: INCLUDE })
      return NextResponse.json({ success: true, data: record })
    }

    if (bids !== undefined) return fail('Bids are recorded one vendor at a time — send vendorBidVendorId with the bids')

    // ── Mode 2: edit the RFQ ─────────────────────────────────────────────
    const locked = current.status === 'Awarded' || current.status === 'Cancelled'
    const data: any = {}
    if (raw.description !== undefined) data.description = raw.description
    if (raw.issueDate) data.issueDate = new Date(raw.issueDate)
    if (raw.responseDeadline) data.responseDeadline = new Date(raw.responseDeadline)
    if ((data.issueDate && isNaN(data.issueDate.getTime())) || (data.responseDeadline && isNaN(data.responseDeadline.getTime()))) {
      return fail('Invalid issue date or response deadline')
    }
    if (data.issueDate || data.responseDeadline) {
      const effectiveIssue = data.issueDate ?? current.issueDate
      const effectiveDeadline = data.responseDeadline ?? current.responseDeadline
      if (effectiveDeadline < effectiveIssue) return fail('Response deadline cannot be before the issue date')
    }
    if (raw.project !== undefined) data.project = raw.project
    if (raw.notes !== undefined) data.notes = raw.notes

    // Manual status changes follow the workflow; Awarded is only reachable
    // through POST /api/procurement/rfqs/:id/award, which also raises the PO.
    if (raw.status !== undefined && raw.status !== current.status) {
      if (raw.status === 'Awarded') return fail('Award an RFQ with the Create PO action — it raises the PO and marks the RFQ Awarded together', 409)
      const allowed = MANUAL_TRANSITIONS[current.status] ?? []
      if (!allowed.includes(raw.status)) return fail(`Cannot change status from ${current.status} to ${raw.status}`, 409)
      data.status = raw.status
    }

    const day = (d: Date) => d.toISOString().slice(0, 10)
    // The edit form always resends dates, vendors and line items. Only real
    // differences from the stored RFQ count as changes.
    if (data.issueDate && day(data.issueDate) === day(current.issueDate)) delete data.issueDate
    if (data.responseDeadline && day(data.responseDeadline) === day(current.responseDeadline)) delete data.responseDeadline

    const incoming: Array<{ id: number; fields: { description: string; qty: number; unit: string } }> = Array.isArray(lineItems)
      ? lineItems
          .filter((li: any) => String(li?.description ?? '').trim())
          .map((li: any) => ({
            id: Number(li.id),
            fields: { description: String(li.description).trim(), qty: Number(li.qty), unit: li.unit || 'Nos' },
          }))
      : []
    const badLine = incoming.find(li => !Number.isFinite(li.fields.qty) || li.fields.qty <= 0)
    if (badLine) return fail(`Quantity for "${badLine.fields.description}" must be greater than zero`)
    const sameLines = incoming.length === current.lineItems.length && incoming.every(li => {
      const cur = current.lineItems.find(c => c.id === li.id)
      return !!cur && cur.description === li.fields.description && cur.qty === li.fields.qty && cur.unit === li.fields.unit
    })
    const lineItemsTouched = Array.isArray(lineItems) && !sameLines

    const parsedVendorIds: number[] | null = Array.isArray(vendorIds)
      ? [...new Set<number>(vendorIds.map(Number).filter((n: number) => Number.isInteger(n) && n > 0))]
      : null
    const sameVendors = !!parsedVendorIds && parsedVendorIds.length === current.vendorIds.length
      && parsedVendorIds.every(v => current.vendorIds.includes(v))
    const vendorsTouched = !!parsedVendorIds && !sameVendors

    if (locked && (lineItemsTouched || vendorsTouched || data.issueDate || data.responseDeadline)) {
      return fail(`A ${current.status} RFQ cannot have its dates, vendors or line items changed`, 409)
    }

    const nextVendorIds: number[] = vendorsTouched ? parsedVendorIds! : current.vendorIds
    if (vendorsTouched) {
      // Vendors already invited may have left the master since; only newly added ones are checked.
      const added = nextVendorIds.filter(v => !current.vendorIds.includes(v))
      if (added.length && (await pdb.finVendor.count({ where: { id: { in: added } } })) !== added.length) {
        return fail('An invited vendor is not in the vendor master')
      }
      data.vendorIds = nextVendorIds
    }

    // Work out which existing line items survive the edit (matched by id).
    const existingIds = new Set(current.lineItems.map(e => e.id))
    const keptIds = new Set<number>(incoming.filter(li => existingIds.has(li.id)).map(li => li.id))
    const removedLineIds = lineItemsTouched ? [...existingIds].filter(x => !keptIds.has(x)) : []

    // An issued RFQ (or one being issued now) must keep at least one vendor and one line.
    const targetStatus = data.status ?? current.status
    if (targetStatus === 'Sent' || targetStatus === 'Responses Received') {
      const lineCount = lineItemsTouched ? incoming.length : existingIds.size
      if (nextVendorIds.length === 0 || lineCount === 0) {
        return fail(data.status === 'Sent'
          ? 'An RFQ needs at least one invited vendor and one line item before it is Sent'
          : `A ${current.status} RFQ must keep at least one invited vendor and one line item — cancel it instead`)
      }
    }

    // Bids that this edit would delete.
    const droppedBids = current.bids.filter(b =>
      removedLineIds.includes(b.lineItemId) || (vendorsTouched && !nextVendorIds.includes(b.vendorId)),
    )
    if (droppedBids.length && confirmDropBids !== true) {
      const lines = new Set(droppedBids.filter(b => removedLineIds.includes(b.lineItemId)).map(b => b.lineItemId)).size
      const vendors = new Set(droppedBids.filter(b => vendorsTouched && !nextVendorIds.includes(b.vendorId)).map(b => b.vendorId)).size
      const parts = [
        lines ? `${lines} removed line item${lines > 1 ? 's' : ''}` : '',
        vendors ? `${vendors} un-invited vendor${vendors > 1 ? 's' : ''}` : '',
      ].filter(Boolean).join(' and ')
      return fail(`This edit deletes ${droppedBids.length} recorded bid${droppedBids.length > 1 ? 's' : ''} (${parts}).`, 409, 'BIDS_WOULD_BE_DROPPED', { droppedBids: droppedBids.length })
    }

    const record = await pdb.$transaction(async tx => {
      if (lineItemsTouched) {
        // Update in place so ids survive; bids point at those ids.
        for (const li of incoming) {
          if (keptIds.has(li.id)) await tx.finRFQLineItem.update({ where: { id: li.id }, data: li.fields })
          else await tx.finRFQLineItem.create({ data: { ...li.fields, rfqId } })
        }
      }
      if (droppedBids.length) await tx.finRFQBid.deleteMany({ where: { id: { in: droppedBids.map(b => b.id) } } })
      if (removedLineIds.length) await tx.finRFQLineItem.deleteMany({ where: { id: { in: removedLineIds } } })

      // Once every response has been removed, an RFQ is back to waiting for quotes.
      if (droppedBids.length && data.status === undefined && current.status === 'Responses Received') {
        const remaining = await tx.finRFQBid.count({ where: { rfqId } })
        if (remaining === 0) data.status = 'Sent'
      }
      return tx.finRFQ.update({ where: { id: rfqId }, data, include: INCLUDE })
    })
    return NextResponse.json({ success: true, data: record })
  } catch (error) {
    console.error('Error updating RFQ:', error)
    return fail('Failed to update', 500)
  }
}

// An RFQ that has been awarded (or has a PO raised from it) is part of the
// purchase audit trail and cannot be deleted — cancel the PO instead.
export async function DELETE(request: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params
    const rfqId = Number(id)
    if (!Number.isFinite(rfqId)) return fail('Invalid id')
    const pdb = getDbForRequest(request)
    const existing = await pdb.finRFQ.findUnique({ where: { id: rfqId }, select: { id: true, status: true, rfqNo: true } })
    if (!existing) return fail('RFQ not found', 404)
    const po = await pdb.finPurchaseOrder.findFirst({
      where: { OR: [{ rfqId }, { descriptionOfWork: { startsWith: `${existing.rfqNo} — ` } }] },
      select: { poNo: true },
    })
    if (existing.status === 'Awarded' || po) {
      return fail(`${existing.rfqNo} has been awarded${po ? ` (PO ${po.poNo})` : ''} and cannot be deleted`, 409)
    }
    await pdb.$transaction([
      pdb.finRFQBid.deleteMany({ where: { rfqId } }),
      pdb.finRFQLineItem.deleteMany({ where: { rfqId } }),
      pdb.finRFQ.delete({ where: { id: rfqId } }),
    ])
    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('Error deleting RFQ:', error)
    return fail('Failed to delete', 500)
  }
}
