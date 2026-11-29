import { NextRequest, NextResponse } from 'next/server'
import { getDbForRequest } from '@/lib/db'
import { remapDanglingBids } from '@/lib/rfq-bid-repair'

export const dynamic = 'force-dynamic'

const INCLUDE = { lineItems: true, bids: true }

export async function PUT(request: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params
    const rfqId = Number(id)
    const body = await request.json()
    const { lineItems, bids, vendorIds, vendorBidVendorId, ...raw } = body
    const pdb = getDbForRequest(request)
    const current = await pdb.finRFQ.findUnique({ where: { id: rfqId } })
    if (!current) return NextResponse.json({ success: false, error: 'RFQ not found' }, { status: 404 })
    if (Array.isArray(bids) && bids.some((b: any) => {
      const leadTime = b.leadTime == null ? 0 : Number(b.leadTime)
      return !Number.isInteger(leadTime) || leadTime < 0
    })) {
      return NextResponse.json({ success: false, error: 'Lead time must be a non-negative whole number of days' }, { status: 400 })
    }
    if (vendorBidVendorId !== undefined) {
      const vendorId = Number(vendorBidVendorId)
      if (!Number.isInteger(vendorId) || vendorId <= 0) {
        return NextResponse.json({ success: false, error: 'Invalid vendor for RFQ response' }, { status: 400 })
      }
      if (!Array.isArray(bids) || bids.length === 0) {
        return NextResponse.json({ success: false, error: 'Enter a priced response for at least one line item' }, { status: 400 })
      }

      const lineItems = await pdb.finRFQLineItem.findMany({ where: { rfqId }, select: { id: true } })
      const lineItemIds = new Set(lineItems.map(item => item.id))
      const bidRows: Array<{
        rfqId: number
        vendorId: number
        lineItemId: number
        unitPrice: number
        leadTime: number
        notes: string | null
        compliant: boolean
      }> = []
      for (const bid of bids) {
        const lineItemId = Number(bid.lineItemId)
        const unitPrice = Number(bid.unitPrice)
        const leadTime = bid.leadTime == null ? 0 : Number(bid.leadTime)
        if (!lineItemIds.has(lineItemId)) {
          return NextResponse.json({ success: false, error: 'Response contains a line item that does not belong to this RFQ' }, { status: 400 })
        }
        if (Number(bid.vendorId) !== vendorId) {
          return NextResponse.json({ success: false, error: 'Response vendor does not match the selected vendor' }, { status: 400 })
        }
        if (!Number.isFinite(unitPrice) || unitPrice <= 0) {
          return NextResponse.json({ success: false, error: 'Unit price must be greater than zero' }, { status: 400 })
        }
        if (!Number.isInteger(leadTime) || leadTime < 0) {
          return NextResponse.json({ success: false, error: 'Lead time must be a non-negative whole number of days' }, { status: 400 })
        }
        bidRows.push({
          rfqId,
          vendorId,
          lineItemId,
          unitPrice,
          leadTime,
          notes: bid.notes || null,
          compliant: bid.compliant !== false,
        })
      }

      // Recording a quote moves an open RFQ to "Responses Received", but must
      // never regress one that is already Awarded or Cancelled.
      const nextStatus = current.status === 'Awarded' || current.status === 'Cancelled' ? current.status : 'Responses Received'
      await pdb.$transaction(async tx => {
        await tx.finRFQBid.deleteMany({ where: { rfqId, vendorId } })
        await tx.finRFQBid.createMany({ data: bidRows })
        await tx.finRFQ.update({ where: { id: rfqId }, data: { status: nextStatus } })
      })
      const record = await pdb.finRFQ.findUnique({ where: { id: rfqId }, include: INCLUDE })
      return NextResponse.json({ success: true, data: record })
    }

    // Only persist fields the RFQ form owns; never echo back id/timestamps/rfqNo.
    const data: any = {}
    if (raw.description !== undefined) data.description = raw.description
    if (raw.issueDate) data.issueDate = new Date(raw.issueDate)
    if (raw.responseDeadline) data.responseDeadline = new Date(raw.responseDeadline)
    if (data.issueDate || data.responseDeadline) {
      const effectiveIssue = data.issueDate ?? current.issueDate
      const effectiveDeadline = data.responseDeadline ?? current.responseDeadline
      if (effectiveDeadline < effectiveIssue) return NextResponse.json({ success: false, error: 'Response deadline cannot be before the issue date' }, { status: 400 })
    }
    if (raw.project !== undefined) data.project = raw.project
    if (raw.notes !== undefined) data.notes = raw.notes
    if (raw.status !== undefined) data.status = raw.status
    if (Array.isArray(vendorIds)) data.vendorIds = vendorIds.map(Number).filter(Number.isFinite)

    // Update line items in place so their ids survive; bids point at those ids.
    const idMap = new Map<number, number>()
    const keepIds = new Set<number>()
    const lineItemsTouched = Array.isArray(lineItems)
    if (lineItemsTouched) {
      const existing = await pdb.finRFQLineItem.findMany({ where: { rfqId }, select: { id: true } })
      const existingIds = new Set(existing.map(e => e.id))
      for (const li of lineItems) {
        if (!li.description) continue
        const incomingId = Number(li.id)
        const fields = { description: li.description, qty: Number(li.qty) || 0, unit: li.unit || 'Nos' }
        if (Number.isFinite(incomingId) && existingIds.has(incomingId)) {
          await pdb.finRFQLineItem.update({ where: { id: incomingId }, data: fields })
          keepIds.add(incomingId)
        } else {
          const created = await pdb.finRFQLineItem.create({ data: { ...fields, rfqId } })
          keepIds.add(created.id)
          if (Number.isFinite(incomingId)) idMap.set(incomingId, created.id)
        }
      }
      const removed = [...existingIds].filter(x => !keepIds.has(x))
      if (removed.length) {
        await pdb.finRFQBid.deleteMany({ where: { rfqId, lineItemId: { in: removed } } })
        await pdb.finRFQLineItem.deleteMany({ where: { id: { in: removed } } })
      }
    }

    if (Array.isArray(bids)) {
      // Re-link any bid the caller still carries against a stale line-item id
      // (edits used to recreate line items) instead of silently dropping it.
      const liveItems = lineItemsTouched
        ? [...keepIds].map(id => ({ id }))
        : await pdb.finRFQLineItem.findMany({ where: { rfqId }, select: { id: true } })
      remapDanglingBids(liveItems, bids)
      const bidRows = bids.flatMap((b: any) => {
        if (b.vendorId === undefined && !b.vendorName) return []
        const rawLineId = Number(b.lineItemId)
        const lineItemId = idMap.get(rawLineId) ?? (Number.isFinite(rawLineId) ? rawLineId : 0)
        if (lineItemsTouched && lineItemId !== 0 && !keepIds.has(lineItemId)) return []
        return [{
          rfqId,
          vendorId: Number(b.vendorId) || b.vendorIdInt || (b.vendorName ? Math.abs(hash(b.vendorName)) : 0),
          lineItemId,
          unitPrice: Number(b.unitPrice) || 0,
          leadTime: Number(b.leadTime) || 0,
          notes: b.notes || null,
          compliant: b.compliant !== false,
        }]
      })
      await pdb.$transaction(async tx => {
        await tx.finRFQBid.deleteMany({ where: { rfqId } })
        for (const bid of bidRows) await tx.finRFQBid.create({ data: bid })
      })
    }

    const record = await pdb.finRFQ.update({ where: { id: rfqId }, data, include: INCLUDE })
    return NextResponse.json({ success: true, data: record })
  } catch (error) {
    console.error('Error updating RFQ:', error)
    return NextResponse.json({ success: false, error: 'Failed to update' }, { status: 500 })
  }
}

export async function DELETE(request: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params
    const rfqId = Number(id)
    if (!Number.isFinite(rfqId)) return NextResponse.json({ success: false, error: 'Invalid id' }, { status: 400 })
    const pdb = getDbForRequest(request)
    const existing = await pdb.finRFQ.findUnique({ where: { id: rfqId }, select: { id: true } })
    if (!existing) return NextResponse.json({ success: false, error: 'RFQ not found' }, { status: 404 })
    await pdb.$transaction([
      pdb.finRFQBid.deleteMany({ where: { rfqId } }),
      pdb.finRFQLineItem.deleteMany({ where: { rfqId } }),
      pdb.finRFQ.delete({ where: { id: rfqId } }),
    ])
    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('Error deleting RFQ:', error)
    return NextResponse.json({ success: false, error: 'Failed to delete' }, { status: 500 })
  }
}

function hash(s: string) { let h = 0; for (let i = 0; i < s.length; i++) { h = (h * 31 + s.charCodeAt(i)) | 0 } return h }