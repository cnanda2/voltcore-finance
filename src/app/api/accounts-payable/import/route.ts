import { NextRequest, NextResponse } from 'next/server'
import { getDbForRequest } from '@/lib/db'
import { checkPostedJournalEntry } from '@/lib/gl-posting'
import { assertPermission } from '@/lib/fin-rbac'

export const dynamic = 'force-dynamic'

interface ImportRecord {
  billNo: string
  vendor: string
  vendorCode?: string
  invoiceRef?: string
  description?: string
  amount?: number
  tax?: number
  totalAmount?: number
  billDate?: string
  dueDate: string
  status?: string
  siteId?: number
  siteCode?: string
  poId?: number
  poNo?: string
  jobCode?: string
  costCenter?: string
  department?: string
  projectManager?: string
}

// Commits rows already mapped and reviewed client-side (see the Upload → Map →
// Preview import wizard). Upserts by billNo. Everything arrives as a Draft: it
// reaches the ledger and approval only when submitted from the bill screen.
export async function POST(request: NextRequest) {
  try {
    const pdb = getDbForRequest(request)
    const body = await request.json()
    const denied = await assertPermission(pdb, body?.actor || request.headers.get('x-actor-email') || '', 'AP_CREATE', { request, module: 'AP', entityId: 'import' })
    if (!denied.allowed) return NextResponse.json({ success: false, error: denied.reason || 'Not allowed to import purchase bills' }, { status: 403 })
    const records: ImportRecord[] = Array.isArray(body?.records) ? body.records : []

    if (records.length === 0) {
      return NextResponse.json({ success: false, error: 'No records provided' }, { status: 400 })
    }

    let created = 0, updated = 0, skipped = 0, errors = 0
    const errorRows: { row: number; message: string }[] = []

    for (let i = 0; i < records.length; i++) {
      const r = records[i]
      const dueDate = new Date(r.dueDate)
      if (!r.billNo || !r.vendor || isNaN(dueDate.getTime())) { skipped++; continue }

      try {
        // Importing a settled bill as a draft would invite paying it twice.
        const asked = String(r.status || '').trim()
        if (asked && !['draft', 'pending', 'overdue'].includes(asked.toLowerCase())) {
          errors++
          errorRows.push({ row: i + 1, message: `${r.billNo}: a ${asked} bill cannot be imported — bills are imported as Draft` })
          continue
        }
        const amount = Number(r.amount) || 0
        const tax = Number(r.tax) || 0
        if (amount < 0 || tax < 0 || Number(r.totalAmount) < 0) {
          errors++
          errorRows.push({ row: i + 1, message: 'Amounts cannot be negative' })
          continue
        }
        let siteId: number | null = r.siteId ? Number(r.siteId) : null
        if (!siteId && r.siteCode) {
          const site = await pdb.finSite.findUnique({ where: { siteCode: r.siteCode } })
          siteId = site?.id ?? null
        }
        const missing = [
          !siteId && 'siteCode',
          !r.jobCode?.trim() && 'jobCode',
          !r.poNo?.trim() && !r.poId && 'poNo (or NA)',
        ].filter(Boolean)
        if (missing.length) {
          errors++
          errorRows.push({ row: i + 1, message: `Missing required fields: ${missing.join(', ')}` })
          continue
        }

        const job = await pdb.finJob.findUnique({ where: { jobCode: r.jobCode!.trim() }, select: { siteId: true } })
        if (!job || job.siteId !== siteId) {
          errors++
          errorRows.push({ row: i + 1, message: job ? 'Job does not belong to the selected site' : 'Job was not found' })
          continue
        }

        let poId: number | null = null
        if (r.poId) {
          poId = Number(r.poId)
        } else if (r.poNo?.trim() && r.poNo.trim().toUpperCase() !== 'NA') {
          const po = await pdb.finPurchaseOrder.findFirst({
            where: { poNo: r.poNo.trim() },
            select: { id: true, siteId: true, jobCode: true },
          })
          if (!po) {
            errors++
            errorRows.push({ row: i + 1, message: 'Purchase order was not found' })
            continue
          }
          if (po.siteId !== siteId || (po.jobCode && po.jobCode !== r.jobCode!.trim())) {
            errors++
            errorRows.push({ row: i + 1, message: 'Purchase order does not match the selected site and job' })
            continue
          }
          poId = po.id
        }
        const data = {
          billNo: r.billNo,
          vendor: r.vendor,
          vendorCode: r.vendorCode || null,
          invoiceRef: r.invoiceRef || null,
          description: r.description || null,
          amount,
          tax,
          totalAmount: Number(r.totalAmount) || amount + tax,
          siteId,
          poId,
          jobCode: r.jobCode!.trim(),
          costCenter: r.costCenter?.trim() || null,
          department: r.department?.trim() || null,
          projectManager: r.projectManager?.trim() || null,
          ...(r.billDate && !isNaN(new Date(r.billDate).getTime()) ? { billDate: new Date(r.billDate) } : {}),
          dueDate,
          status: 'Draft',
        }

        const existing = await pdb.accountsPayable.findFirst({ where: { billNo: r.billNo } })
        // Only a draft that is not in the ledger can be overwritten by a sheet.
        if (existing) {
          const { hasPostedEntry } = await checkPostedJournalEntry(pdb, existing.billNo)
          if (hasPostedEntry || existing.status !== 'Draft') {
            errors++
            errorRows.push({ row: i + 1, message: `${r.billNo}: ${hasPostedEntry ? 'already posted to the ledger' : `already ${existing.status}`} — not updated` })
            continue
          }
        }
        if (existing) { await pdb.accountsPayable.update({ where: { id: existing.id }, data }); updated++ }
        else { await pdb.accountsPayable.create({ data }); created++ }
      } catch (e) {
        errors++
        errorRows.push({ row: i + 1, message: (e as Error).message })
      }
    }

    return NextResponse.json({
      success: true,
      summary: { totalRows: records.length, created, updated, skipped, errors },
      errorRows: errorRows.slice(0, 20),
    })
  } catch (error) {
    console.error('AP import error:', error)
    return NextResponse.json({ success: false, error: (error as Error).message || 'Import failed' }, { status: 500 })
  }
}
