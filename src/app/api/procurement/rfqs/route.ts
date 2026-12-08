import { NextRequest, NextResponse } from 'next/server'
import { getDbForRequest } from '@/lib/db'
import { nextSeriesCode, withCodeRetry } from '@/lib/auto-number'
import { repairDanglingBids } from '@/lib/rfq-bid-repair'

export const dynamic = 'force-dynamic'

const INCLUDE = { lineItems: true, bids: true, purchaseOrders: { select: { id: true, poNo: true, status: true, vendorName: true, totalAmount: true } } }

export async function GET(request: NextRequest) {
  try {
    const pdb = getDbForRequest(request)
    const records = await pdb.finRFQ.findMany({ include: INCLUDE, orderBy: { issueDate: 'desc' } })
    return NextResponse.json({ success: true, data: await repairDanglingBids(pdb, records) })
  } catch (error) {
    console.error('Error fetching RFQs:', error)
    return NextResponse.json({ success: false, error: 'Failed to fetch' }, { status: 500 })
  }
}

// Creates an RFQ. The RFQ No is always generated here (RFQ-<year>-NNN), so the
// register has one numbering format and two users cannot pick the same number.
// Bids are not accepted on create: they are recorded per vendor through
// PUT /api/procurement/rfqs/:id with vendorBidVendorId, which validates them.
export async function POST(request: NextRequest) {
  try {
    const body = await request.json()
    const pdb = getDbForRequest(request)
    const { lineItems, vendorIds } = body
    const data: any = {}
    for (const key of ['description', 'project', 'notes'] as const) {
      if (body[key] !== undefined) data[key] = body[key]
    }
    // The form posts <input type="date"> values as 'YYYY-MM-DD'; Prisma's
    // DateTime validation rejects date-only strings, so coerce here.
    if (!body.issueDate) return NextResponse.json({ success: false, error: 'issueDate is required' }, { status: 400 })
    if (!body.responseDeadline) return NextResponse.json({ success: false, error: 'responseDeadline is required' }, { status: 400 })
    data.issueDate = new Date(body.issueDate)
    data.responseDeadline = new Date(body.responseDeadline)
    if (isNaN(data.issueDate.getTime()) || isNaN(data.responseDeadline.getTime())) {
      return NextResponse.json({ success: false, error: 'Invalid issue date or response deadline' }, { status: 400 })
    }
    if (data.responseDeadline < data.issueDate) return NextResponse.json({ success: false, error: 'Response deadline cannot be before the issue date' }, { status: 400 })

    data.vendorIds = Array.isArray(vendorIds) ? [...new Set(vendorIds.map(Number).filter(n => Number.isInteger(n) && n > 0))] : []
    if (data.vendorIds.length) {
      const found = await pdb.finVendor.count({ where: { id: { in: data.vendorIds } } })
      if (found !== data.vendorIds.length) return NextResponse.json({ success: false, error: 'An invited vendor is not in the vendor master' }, { status: 400 })
    }
    const lines = (Array.isArray(lineItems) ? lineItems : [])
      .filter((i: any) => String(i?.description ?? '').trim())
      .map((i: any) => ({ description: String(i.description).trim(), qty: Number(i.qty), unit: i.unit || 'Nos' }))
    const badLine = lines.find(l => !Number.isFinite(l.qty) || l.qty <= 0)
    if (badLine) return NextResponse.json({ success: false, error: `Quantity for "${badLine.description}" must be greater than zero` }, { status: 400 })

    // An RFQ created with vendors and lines is issued straight away (Sent);
    // anything less stays a Draft until it is completed.
    const requested = body.status
    if (requested !== undefined && requested !== 'Draft' && requested !== 'Sent') {
      return NextResponse.json({ success: false, error: 'A new RFQ can only be Draft or Sent' }, { status: 400 })
    }
    const ready = data.vendorIds.length > 0 && lines.length > 0
    if (requested === 'Sent' && !ready) {
      return NextResponse.json({ success: false, error: 'An RFQ needs at least one invited vendor and one line item before it is Sent' }, { status: 400 })
    }
    data.status = requested ?? (ready ? 'Sent' : 'Draft')

    const record = await withCodeRetry(
      () => nextSeriesCode(pdb, 'rfq'),
      (rfqNo) => pdb.finRFQ.create({
        data: { ...data, rfqNo, lineItems: lines.length ? { create: lines } : undefined },
        include: INCLUDE,
      }),
    )
    return NextResponse.json({ success: true, data: record }, { status: 201 })
  } catch (error: any) {
    console.error('Error creating RFQ:', error)
    return NextResponse.json({ success: false, error: 'Failed to create' }, { status: 500 })
  }
}

// Updates and deletes go through /api/procurement/rfqs/:id, which keeps line
// item ids stable (bids point at them) and enforces the status workflow.
