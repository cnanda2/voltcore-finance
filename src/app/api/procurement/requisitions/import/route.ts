import { NextRequest, NextResponse } from 'next/server'
import { getDbForRequest } from '@/lib/db'

export const dynamic = 'force-dynamic'

// Imports PR headers as Drafts. Approval status cannot come from a sheet —
// a PR is approved only through the approval chain — and a PR that has left
// Draft (submitted, approved or converted) is not overwritten.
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
      const prNo = String(r.prNo ?? '').trim()
      if (!prNo) { skipped++; continue }
      try {
        const status = r.status ? String(r.status).trim() : 'Draft'
        if (status !== 'Draft') { rowError(i, `${prNo}: status "${status}" cannot be imported — PRs are imported as Draft and approved through the approval chain`); continue }
        const requester = String(r.requester ?? '').trim()
        const project = String(r.project ?? '').trim()
        if (!requester || !project) { rowError(i, `${prNo}: Requester and Project are required`); continue }
        const date = r.date ? new Date(r.date) : new Date()
        const requiredBy = r.requiredBy ? new Date(r.requiredBy) : null
        if (isNaN(date.getTime()) || (requiredBy && isNaN(requiredBy.getTime()))) { rowError(i, `${prNo}: invalid date`); continue }
        const totalEstCost = r.totalEstCost == null || r.totalEstCost === '' ? 0 : Number(r.totalEstCost)
        if (!Number.isFinite(totalEstCost) || totalEstCost < 0) { rowError(i, `${prNo}: Total Est. Cost must be a non-negative number`); continue }

        const data = { date, requester, project, totalEstCost, requiredBy }
        const existing = await pdb.finPurchaseRequisition.findUnique({ where: { prNo }, select: { id: true, status: true, _count: { select: { items: true } } } })
        if (existing) {
          if (existing.status !== 'Draft') { rowError(i, `${prNo}: already ${existing.status} — not updated`); continue }
          // A PR with line items keeps the total computed from them.
          const { totalEstCost: _t, ...header } = data
          await pdb.finPurchaseRequisition.update({ where: { id: existing.id }, data: existing._count.items ? header : data })
          updated++
        } else {
          await pdb.finPurchaseRequisition.create({ data: { ...data, prNo, status: 'Draft' } })
          created++
        }
      } catch (e) { rowError(i, (e as Error).message) }
    }

    return NextResponse.json({ success: true, summary: { totalRows: records.length, created, updated, skipped, errors }, errorRows: errorRows.slice(0, 20) })
  } catch (error) {
    return NextResponse.json({ success: false, error: (error as Error).message || 'Import failed' }, { status: 500 })
  }
}
