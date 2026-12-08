// Validation shared by the Purchase Order endpoints (create, edit, import).
import { NextRequest, NextResponse } from 'next/server'
import { isTenantAdmin } from '@/lib/fin-rbac'

export const PO_STATUSES = [
  'Draft', 'Pending', 'Pending Approval', 'Approved', 'Converted', 'Converted to PO', 'Active', 'Issued',
  'Open', 'Partially Received', 'Received', 'Completed', 'Closed', 'Cancelled', 'Rejected',
]

const AMOUNT_FIELDS = ['totalAmount', 'subtotal', 'taxAmount'] as const

/** Problem with the amounts or status given, ignoring fields that are absent. */
export function checkPoValues(po: Record<string, any>): string | null {
  for (const key of AMOUNT_FIELDS) {
    if (po[key] === undefined || po[key] === null) continue
    const n = Number(po[key])
    if (!Number.isFinite(n) || n < 0) return 'Amounts cannot be negative'
  }
  if (po.status !== undefined && !PO_STATUSES.includes(String(po.status))) return `Unknown PO status "${po.status}"`
  return null
}

/** First problem with a whole PO record, or null when it is acceptable. */
export async function checkPo(pdb: any, po: Record<string, any>): Promise<string | null> {
  if (!String(po.vendorName ?? '').trim()) return 'Vendor is required'
  if (!po.siteId || !String(po.jobCode ?? '').trim()) return 'Missing required fields: siteId, jobCode'
  const bad = checkPoValues(po)
  if (bad) return bad
  const site = await pdb.finSite.findUnique({ where: { id: Number(po.siteId) }, select: { id: true } })
  if (!site) return 'Site not found'
  const vendor = await pdb.finVendor.findFirst({ where: { name: { equals: String(po.vendorName).trim(), mode: 'insensitive' } }, select: { status: true } })
  if (String(vendor?.status ?? '').toLowerCase() === 'blacklisted') return `${String(po.vendorName).trim()} is blacklisted — choose another contractor`
  // The job code may be free text; only a job that exists under another site is wrong.
  const job = await pdb.finJob.findUnique({ where: { jobCode: String(po.jobCode).trim() }, select: { siteId: true } })
  if (job && job.siteId !== site.id) return `Job ${po.jobCode} does not belong to the selected site`
  return null
}

/** Contractor-master id for a vendor name, for forms that send only the name. */
export async function vendorIdForName(pdb: any, name: string): Promise<string> {
  const vendor = await pdb.finVendor.findFirst({ where: { name: { equals: name.trim(), mode: 'insensitive' } }, select: { id: true } })
  return vendor ? String(vendor.id) : 'NA'
}

/** Documents that depend on these POs. A PO with any of them must not be deleted. */
export async function poDependents(pdb: any, ids: number[]): Promise<string[]> {
  const rows = await pdb.finPurchaseOrder.findMany({
    where: { id: { in: ids } },
    select: {
      poNo: true,
      _count: { select: { storeGrns: true, accountsPayables: true, invoices: true, paymentAdvices: true, pettyCashes: true, cashRequests: true, expenseClaims: true, mootBills: true, revisions: true } },
    },
  })
  const labels: Record<string, string> = {
    storeGrns: 'GRN', accountsPayables: 'purchase bill', invoices: 'invoice', paymentAdvices: 'payment advice',
    pettyCashes: 'petty cash voucher', cashRequests: 'cash request', expenseClaims: 'expense claim', mootBills: 'bill', revisions: 'revision',
  }
  const out: string[] = []
  for (const po of rows) {
    const linked = Object.entries(po._count as Record<string, number>).filter(([, n]) => n > 0).map(([k, n]) => `${n} ${labels[k]}`)
    if (linked.length) out.push(`${po.poNo} (${linked.join(', ')})`)
  }
  return out
}

/** Creating, changing, approving, importing and deleting purchase orders is Admin-only. */
export function denyUnlessAdmin(request: NextRequest): NextResponse | null {
  if (isTenantAdmin(request)) return null
  return NextResponse.json({ success: false, error: 'Only an Admin can create, change or approve purchase orders' }, { status: 403 })
}

/** GST on a PO comes only from an approved tax code. */
export async function approvedTaxCode(pdb: any, id: unknown): Promise<{ code: string; rate: number } | null> {
  const row = Number(id) > 0 ? await pdb.finTaxCode.findUnique({ where: { id: Number(id) } }) : null
  if (!row || row.status !== 'Approved') return null
  return { code: row.code, rate: row.cgstRate + row.sgstRate + row.igstRate + row.cessRate }
}
