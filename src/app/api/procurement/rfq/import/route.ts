import { NextRequest, NextResponse } from 'next/server'
import { getDbForRequest } from '@/lib/db'

export const dynamic = 'force-dynamic'

// Imports RFQ headers only (vendors, line items and bids are set up in RFQ
// Management). Statuses that need data the sheet cannot carry — Responses
// Received (bids) and Awarded (a PO) — are refused. An existing RFQ keeps its
// status and is not touched once Awarded or Cancelled.
const IMPORTABLE_STATUSES = ['Draft', 'Sent', 'Cancelled']

export async function POST(request: NextRequest) {
  try {
    const pdb = getDbForRequest(request)
    const body = await request.json()
    const records: any[] = Array.isArray(body?.records) ? body.records : []
    if (records.length === 0) return NextResponse.json({ success: false, error: 'No records provided' }, { status: 400 })

    let created = 0, updated = 0, skipped = 0, errors = 0
    const errorRows: { row: number; message: string }[] = []
    const rowError = (i: number, message: string) => { errors++; errorRows.push({ row: i + 1, message }) }

    for (let i = 0; i < records.length; i++) {
      const r = records[i]
      const rfqNo = String(r.rfqNo ?? '').trim()
      if (!rfqNo) { skipped++; continue }
      try {
        const issueDate = r.issueDate ? new Date(r.issueDate) : new Date()
        if (!r.responseDeadline) { rowError(i, `${rfqNo}: Response Deadline is required`); continue }
        const responseDeadline = new Date(r.responseDeadline)
        if (isNaN(issueDate.getTime()) || isNaN(responseDeadline.getTime())) { rowError(i, `${rfqNo}: invalid date`); continue }
        if (responseDeadline < issueDate) { rowError(i, `${rfqNo}: Response Deadline is before the Issue Date`); continue }
        const status = r.status ? String(r.status).trim() : 'Draft'
        if (!IMPORTABLE_STATUSES.includes(status)) { rowError(i, `${rfqNo}: status "${status}" cannot be imported (use ${IMPORTABLE_STATUSES.join(', ')})`); continue }

        const header = { description: r.description || null, issueDate, responseDeadline, project: r.project || null, notes: r.notes || null }
        const existing = await pdb.finRFQ.findUnique({ where: { rfqNo }, select: { id: true, status: true } })
        if (existing) {
          if (existing.status === 'Awarded' || existing.status === 'Cancelled') { rowError(i, `${rfqNo}: already ${existing.status} — not updated`); continue }
          await pdb.finRFQ.update({ where: { id: existing.id }, data: header })
          updated++
        } else {
          // Without vendors or line items an imported RFQ cannot really be Sent yet.
          await pdb.finRFQ.create({ data: { ...header, rfqNo, status: status === 'Sent' ? 'Draft' : status } })
          created++
        }
      } catch (e) { rowError(i, (e as Error).message) }
    }

    return NextResponse.json({ success: true, summary: { totalRows: records.length, created, updated, skipped, errors }, errorRows: errorRows.slice(0, 20) })
  } catch (error) {
    return NextResponse.json({ success: false, error: (error as Error).message || 'Import failed' }, { status: 500 })
  }
}
