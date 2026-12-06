import { NextRequest, NextResponse } from 'next/server'
import { getDbForRequest } from '@/lib/db'
import { collectInward, parseGstr2b, periodRange, reconcile2b } from '@/lib/fin-gst'

export const dynamic = 'force-dynamic'

// POST { period: 'YYYY-MM', data: <GSTR-2B JSON from the portal> }
// Matches portal invoices against ITC-eligible AP bills by supplier GSTIN +
// supplier invoice number. Nothing is stored — re-upload to re-run.
export async function POST(request: NextRequest) {
  try {
    const body = await request.json()
    const pdb = getDbForRequest(request)
    const period = String(body.period || '')
    try { periodRange(period) } catch (e: any) { return NextResponse.json({ success: false, error: e.message }, { status: 400 }) }
    let portal
    try { portal = parseGstr2b(body.data) } catch (e: any) { return NextResponse.json({ success: false, error: e.message }, { status: 400 }) }
    const books = await collectInward(pdb, period)
    return NextResponse.json({ success: true, data: { period, portalCount: portal.length, booksCount: books.length, ...reconcile2b(portal, books) } })
  } catch (error) {
    console.error('Error reconciling GSTR-2B:', error)
    return NextResponse.json({ success: false, error: 'Failed to reconcile GSTR-2B' }, { status: 500 })
  }
}
