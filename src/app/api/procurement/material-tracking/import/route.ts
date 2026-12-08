import { NextRequest, NextResponse } from 'next/server'
import { getDbForRequest } from '@/lib/db'
import { denyWithoutModule } from '@/lib/module-guard'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  const denied = denyWithoutModule(request, 'procurement-material-tracking')
  if (denied) return denied
  try {
    const pdb = getDbForRequest(request)
    const body = await request.json()
    const records: any[] = Array.isArray(body?.records) ? body.records : []
    if (records.length === 0) return NextResponse.json({ success: false, error: 'No records provided' }, { status: 400 })

    let created = 0, updated = 0, skipped = 0, errors = 0
    const errorRows: { row: number; message: string }[] = []

    for (let i = 0; i < records.length; i++) {
      const r = records[i]
      if (!r.poNo || !r.material) { skipped++; continue }
      try {
        const badQty = ['qtyRequired', 'qtyStock', 'qtyInTransit'].find(k => r[k] !== undefined && r[k] !== '' && r[k] !== null && !(Number(r[k]) >= 0))
        const badDate = ['scheduledDate', 'expectedDate'].find(k => r[k] && isNaN(new Date(r[k]).getTime()))
        if (badQty || badDate) { errors++; errorRows.push({ row: i + 1, message: badQty ? `${badQty} must be a number of 0 or more` : `${badDate} is not a valid date` }); continue }
        const data = {
          poNo: r.poNo, vendor: r.vendor || '', project: r.project || '',
          site: r.site || null, material: r.material, category: r.category || '',
          unit: r.unit || 'Nos', qtyRequired: Number(r.qtyRequired) || 0,
          qtyStock: Number(r.qtyStock) || 0, qtyInTransit: Number(r.qtyInTransit) || 0,
          scheduledDate: r.scheduledDate ? new Date(r.scheduledDate) : new Date(),
          expectedDate: r.expectedDate ? new Date(r.expectedDate) : null,
          status: r.status || 'Upcoming',
        }
        await pdb.finMaterialTrackingItem.create({ data }); created++
      } catch (e) { errors++; errorRows.push({ row: i + 1, message: (e as Error).message }) }
    }

    return NextResponse.json({ success: true, summary: { totalRows: records.length, created, updated, skipped, errors }, errorRows: errorRows.slice(0, 20) })
  } catch (error) {
    return NextResponse.json({ success: false, error: (error as Error).message || 'Import failed' }, { status: 500 })
  }
}
