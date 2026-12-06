import { NextRequest, NextResponse } from 'next/server'
import { getDbForRequest } from '@/lib/db'
import { buildGstr1Json, collectOutward, companyGstin, fp, isGstin, periodRange } from '@/lib/fin-gst'

export const dynamic = 'force-dynamic'

// GET ?period=YYYY-MM → GSTR-1 JSON file (GSTN offline-tool layout) as a download.
export async function GET(request: NextRequest) {
  try {
    const pdb = getDbForRequest(request)
    const period = new URL(request.url).searchParams.get('period') || ''
    try { periodRange(period) } catch (e: any) { return NextResponse.json({ success: false, error: e.message }, { status: 400 }) }
    const gstin = await companyGstin(pdb)
    if (!isGstin(gstin)) {
      return NextResponse.json({ success: false, error: 'Company GSTIN is missing or invalid — set it in Settings › Registered Address (GST) first' }, { status: 400 })
    }
    const docs = await collectOutward(pdb, period, gstin.slice(0, 2))
    if (!docs.length) return NextResponse.json({ success: false, error: 'No outward invoices in this period' }, { status: 404 })
    const json = buildGstr1Json(gstin, period, docs)
    return new NextResponse(JSON.stringify(json, null, 2), {
      headers: {
        'Content-Type': 'application/json',
        'Content-Disposition': `attachment; filename="GSTR1_${gstin}_${fp(period)}.json"`,
      },
    })
  } catch (error) {
    console.error('Error building GSTR-1 JSON:', error)
    return NextResponse.json({ success: false, error: 'Failed to build GSTR-1 JSON' }, { status: 500 })
  }
}
