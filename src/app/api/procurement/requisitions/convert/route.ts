import { NextRequest, NextResponse } from 'next/server'
import { getDbForRequest } from '@/lib/db'
import { nextSeriesCode, withCodeRetry } from '@/lib/auto-number'

export const dynamic = 'force-dynamic'

class AlreadyConverted extends Error {}

// Convert an Approved purchase requisition into an RFQ (line items copied over).
// PR status becomes 'Converted to RFQ/PO'. The RFQ starts as a Draft with no
// vendors: the next step is RFQ Management (invite vendors, send, record bids),
// then Quotation Comparison to award it and raise the PO.
export async function POST(request: NextRequest) {
  try {
    const body = await request.json()
    const id = Number(body.id)
    if (!id) return NextResponse.json({ success: false, error: 'id is required' }, { status: 400 })
    const pdb = getDbForRequest(request)
    const pr = await pdb.finPurchaseRequisition.findUnique({ where: { id }, include: { items: true } })
    if (!pr) return NextResponse.json({ success: false, error: 'Purchase requisition not found' }, { status: 404 })
    if (pr.status !== 'Approved') {
      return NextResponse.json({ success: false, error: `Only Approved PRs can be converted (this one is ${pr.status})` }, { status: 400 })
    }

    const scopeSummary = pr.items
      .slice(0, 3)
      .map((i: { description: string }) => i.description)
      .join(', ')
    const description = `Against PR ${pr.prNo}${scopeSummary ? ` — ${scopeSummary}${pr.items.length > 3 ? ' …' : ''}` : ''}`

    // One transaction: RFQ create + PR status flip. Code generated with the
    // usual series helper (highest suffix + 1, P2002 race retried).
    const rfq = await withCodeRetry(
      () => nextSeriesCode(pdb, 'rfq'),
      (rfqNo) =>
        pdb.$transaction(async (tx) => {
          // Flip the status first, only if still Approved, so two simultaneous
          // converts cannot both create an RFQ.
          const flipped = await tx.finPurchaseRequisition.updateMany({ where: { id, status: 'Approved' }, data: { status: 'Converted to RFQ/PO' } })
          if (flipped.count === 0) throw new AlreadyConverted()
          const created = await tx.finRFQ.create({
            data: {
              rfqNo,
              description,
              issueDate: new Date(),
              responseDeadline: new Date(Date.now() + 14 * 86400000),
              project: pr.project,
              notes: `Auto-converted from ${pr.prNo}`,
              status: 'Draft',
              lineItems: pr.items.length
                ? { create: pr.items.map((i: { description: string; qty: number; unit: string }) => ({ description: i.description, qty: i.qty, unit: i.unit })) }
                : undefined,
            },
          })
          return created
        }),
    )
    const updatedPR = await pdb.finPurchaseRequisition.findUnique({ where: { id }, include: { items: true, approvals: true } })
    return NextResponse.json({ success: true, data: rfq, pr: updatedPR })
  } catch (error) {
    if (error instanceof AlreadyConverted) return NextResponse.json({ success: false, error: 'This PR has already been converted — refresh to see its RFQ' }, { status: 409 })
    console.error('Error converting PR to RFQ:', error)
    return NextResponse.json({ success: false, error: 'Failed to convert PR' }, { status: 500 })
  }
}
