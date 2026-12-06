import { NextRequest, NextResponse } from 'next/server'
import { getDbForRequest } from '@/lib/db'
import { nextPrefixedCode } from '@/lib/auto-number'
import { EMPLOYEE_EXPENSE_HEADS } from '@/lib/petty-cash-heads'

export const dynamic = 'force-dynamic'

/**
 * Employee self-service petty-cash requests ("My Cash Requests").
 *
 * Scoped strictly to the logged-in employee: identity comes from the session
 * cookies set at login (erp_employee_id + erp_user_email), never from the body.
 * An employee may raise a request for themselves and withdraw it while it is
 * still Pending. Approval, rejection and disbursement stay with finance users
 * in Petty Cash > Cash Requests (/api/fin/cash-requests), which enforces RBAC.
 *
 * A request carries an expense type and may be costed to a site → job → PO.
 * Those links are validated here and copied onto the voucher on disbursement.
 */

const INCLUDE = {
  site: { select: { id: true, name: true, siteCode: true } },
  po: { select: { id: true, poNo: true } },
}

// POs in these states can't take new spend.
const CLOSED_PO_STATUSES = ['Draft', 'Cancelled', 'Rejected', 'Closed']

const bad = (error: string) => NextResponse.json({ success: false, error }, { status: 400 })

function getIdentity(request: NextRequest) {
  const employeeId = parseInt(request.cookies.get('erp_employee_id')?.value || '', 10)
  const email = request.cookies.get('erp_user_email')?.value || ''
  if (!employeeId || !email) return null
  return { employeeId, email }
}

const notLinked = () => NextResponse.json(
  { success: false, error: 'Not linked to an employee record' },
  { status: 400 },
)

// GET: the employee's own requests + the lookups for the form
// (sites, active jobs, open POs, expense heads)
export async function GET(request: NextRequest) {
  const me = getIdentity(request)
  if (!me) return notLinked()
  try {
    const db = getDbForRequest(request)
    const [requests, sites, jobs, pos] = await Promise.all([
      db.finCashRequest.findMany({
        where: { requestedBy: me.email },
        orderBy: { createdAt: 'desc' },
        include: INCLUDE,
      }),
      db.finSite.findMany({
        where: { status: 'Active' },
        select: { id: true, name: true, siteCode: true },
        orderBy: { name: 'asc' },
      }),
      db.finJob.findMany({
        where: { status: 'Active' },
        select: { id: true, jobCode: true, description: true, siteId: true, poId: true },
        orderBy: { jobCode: 'asc' },
      }),
      db.finPurchaseOrder.findMany({
        where: { status: { notIn: CLOSED_PO_STATUSES } },
        select: { id: true, poNo: true, siteId: true, jobCode: true, vendorName: true },
        orderBy: { poNo: 'asc' },
      }),
    ])
    return NextResponse.json({
      success: true,
      data: { requests, sites, jobs, pos, expenseHeads: EMPLOYEE_EXPENSE_HEADS },
    })
  } catch (error) {
    console.error('Error fetching my cash requests:', error)
    return NextResponse.json({ success: false, error: 'Failed to fetch cash requests' }, { status: 500 })
  }
}

/**
 * Validate the editable fields of a request (shared by POST and PUT).
 * Returns the clean data, or an error message for a 400.
 */
async function validateRequestBody(db: ReturnType<typeof getDbForRequest>, body: any): Promise<
  | { error: string }
  | { data: { amount: number; purpose: string; expenseType: string; siteId: number | null; jobCode: string | null; poId: number | null; neededBy: Date | null } }
> {
  const amount = Number(body.amount)
  const purpose = String(body.purpose ?? '').trim()
  if (!amount || isNaN(amount) || amount <= 0) return { error: 'Enter an amount greater than zero' }
  if (!purpose) return { error: 'Purpose is required' }

  const expenseType = String(body.expenseType ?? '').trim()
  if (!EMPLOYEE_EXPENSE_HEADS.includes(expenseType)) return { error: 'Select a valid type of expense' }

  let siteId: number | null = null
  if (body.siteId) {
    const site = await db.finSite.findUnique({ where: { id: Number(body.siteId) }, select: { id: true } })
    if (!site) return { error: 'Selected site not found' }
    siteId = site.id
  }

  // Job: must be active and belong to the chosen site.
  let jobCode: string | null = body.jobCode ? String(body.jobCode).trim() : null
  let job: { siteId: number; poId: number | null } | null = null
  if (jobCode) {
    if (!siteId) return { error: 'Select a site before choosing a job' }
    job = await db.finJob.findFirst({ where: { jobCode, status: 'Active' }, select: { siteId: true, poId: true } })
    if (!job) return { error: `Job ${jobCode} not found or not active` }
    if (job.siteId !== siteId) return { error: `Job ${jobCode} does not belong to the selected site` }
  }

  // PO: must be open, on the chosen site, and match the job when both are given.
  const poId: number | null = body.poId ? Number(body.poId) : null
  if (poId) {
    if (!siteId) return { error: 'Select a site before choosing a PO' }
    const po = await db.finPurchaseOrder.findUnique({ where: { id: poId }, select: { poNo: true, siteId: true, jobCode: true, status: true } })
    if (!po || CLOSED_PO_STATUSES.includes(po.status)) return { error: 'Selected PO not found or not open' }
    if (po.siteId !== siteId) return { error: `PO ${po.poNo} does not belong to the selected site` }
    if (jobCode && po.jobCode !== jobCode && job?.poId !== poId) return { error: `PO ${po.poNo} is not linked to job ${jobCode}` }
    // A PO already tied to a job costs to that job even if none was picked.
    if (!jobCode && po.jobCode) jobCode = po.jobCode
  }

  const neededBy = body.neededBy && !isNaN(new Date(body.neededBy).getTime()) ? new Date(body.neededBy) : null
  return { data: { amount, purpose, expenseType, siteId, jobCode, poId, neededBy } }
}

// POST: raise a new request (always Pending, always for the logged-in employee)
export async function POST(request: NextRequest) {
  const me = getIdentity(request)
  if (!me) return notLinked()
  try {
    const body = await request.json()
    const db = getDbForRequest(request)
    const employee = await db.employee.findUnique({
      where: { id: me.employeeId },
      select: { firstName: true, middleName: true, lastName: true, employeeCode: true },
    })
    if (!employee) {
      return NextResponse.json({ success: false, error: 'Employee record not found' }, { status: 404 })
    }

    const checked = await validateRequestBody(db, body)
    if ('error' in checked) return bad(checked.error)

    const fullName = [employee.firstName, employee.middleName, employee.lastName].filter(Boolean).join(' ')
    const yr = new Date().getFullYear()
    const requestNo = await nextPrefixedCode(db, 'finCashRequest', 'requestNo', `CR/${yr}/`, 4)

    const record = await db.finCashRequest.create({
      data: {
        requestNo,
        employeeName: `${fullName} (${employee.employeeCode})`,
        ...checked.data,
        requestedBy: me.email,
        status: 'Pending',
      },
      include: INCLUDE,
    })
    return NextResponse.json({ success: true, data: record }, { status: 201 })
  } catch (error) {
    console.error('Error creating my cash request:', error)
    return NextResponse.json({ success: false, error: 'Failed to create cash request' }, { status: 500 })
  }
}

// PUT: edit one of the employee's own requests while it is still Pending
export async function PUT(request: NextRequest) {
  const me = getIdentity(request)
  if (!me) return notLinked()
  try {
    const body = await request.json()
    const id = Number(body.id)
    if (!id) return bad('id is required')

    const db = getDbForRequest(request)
    const existing = await db.finCashRequest.findFirst({ where: { id, requestedBy: me.email }, select: { status: true } })
    if (!existing) return NextResponse.json({ success: false, error: 'Request not found' }, { status: 404 })
    if (existing.status !== 'Pending') {
      return NextResponse.json({ success: false, error: `Cannot edit a request that is ${existing.status}` }, { status: 409 })
    }

    const checked = await validateRequestBody(db, body)
    if ('error' in checked) return bad(checked.error)

    // Guard the status in the update itself so an approval landing between the
    // check above and this write can't be overwritten.
    const updated = await db.finCashRequest.updateMany({
      where: { id, requestedBy: me.email, status: 'Pending' },
      data: checked.data,
    })
    if (updated.count === 0) {
      return NextResponse.json({ success: false, error: 'Request is no longer Pending' }, { status: 409 })
    }
    const record = await db.finCashRequest.findUnique({ where: { id }, include: INCLUDE })
    return NextResponse.json({ success: true, data: record })
  } catch (error) {
    console.error('Error updating my cash request:', error)
    return NextResponse.json({ success: false, error: 'Failed to update cash request' }, { status: 500 })
  }
}

// DELETE: withdraw one of the employee's own requests while it is still Pending
export async function DELETE(request: NextRequest) {
  const me = getIdentity(request)
  if (!me) return notLinked()
  try {
    const id = Number(new URL(request.url).searchParams.get('id'))
    if (!id) return NextResponse.json({ success: false, error: 'id is required' }, { status: 400 })

    const db = getDbForRequest(request)
    const existing = await db.finCashRequest.findFirst({ where: { id, requestedBy: me.email } })
    if (!existing) return NextResponse.json({ success: false, error: 'Request not found' }, { status: 404 })
    if (existing.status !== 'Pending') {
      return NextResponse.json({ success: false, error: `Cannot withdraw a request that is ${existing.status}` }, { status: 400 })
    }
    const removed = await db.finCashRequest.deleteMany({ where: { id, requestedBy: me.email, status: 'Pending' } })
    if (removed.count === 0) return NextResponse.json({ success: false, error: 'Request is no longer Pending' }, { status: 409 })
    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('Error withdrawing my cash request:', error)
    return NextResponse.json({ success: false, error: 'Failed to withdraw cash request' }, { status: 500 })
  }
}
