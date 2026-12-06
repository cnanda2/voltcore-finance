import { NextRequest, NextResponse } from 'next/server'
import { getDbForRequest } from '@/lib/db'
import { denyWithoutModule } from '@/lib/module-guard'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  const noAccess = denyWithoutModule(request, 'sales-tender-register')
  if (noAccess) return noAccess
  try {
    const pdb = getDbForRequest(request)
    const body = await request.json()
    const records: any[] = Array.isArray(body?.records) ? body.records : []
    if (records.length === 0) return NextResponse.json({ success: false, error: 'No records provided' }, { status: 400 })

    let created = 0, updated = 0, skipped = 0, errors = 0
    const errorRows: { row: number; message: string }[] = []

    for (let i = 0; i < records.length; i++) {
      const r = records[i]
      if (!r.tenderNo) { skipped++; continue }
      try {
        const data = {
          tenderNo: r.tenderNo, client: r.client || '', project: r.project || '',
          sector: r.sector || 'Power',
          rftIssueDate: r.rftIssueDate ? new Date(r.rftIssueDate) : new Date(),
          submissionDeadline: r.submissionDeadline ? new Date(r.submissionDeadline) : new Date(),
          estimatedValue: Number(r.estimatedValue) || 0,
          estimator: r.estimator || null, status: r.status || 'Identify',
          description: r.description || null,
        }
        const existing = await pdb.finTender.findFirst({ where: { tenderNo: r.tenderNo } })
        if (existing) { await pdb.finTender.update({ where: { id: existing.id }, data }); updated++ }
        else { await pdb.finTender.create({ data }); created++ }
      } catch (e) { errors++; errorRows.push({ row: i + 1, message: (e as Error).message }) }
    }

    return NextResponse.json({ success: true, summary: { totalRows: records.length, created, updated, skipped, errors }, errorRows: errorRows.slice(0, 20) })
  } catch (error) {
    return NextResponse.json({ success: false, error: (error as Error).message || 'Import failed' }, { status: 500 })
  }
}
