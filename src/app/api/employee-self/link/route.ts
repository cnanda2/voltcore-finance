import { NextRequest, NextResponse } from 'next/server'
import { getDbForRequest } from '@/lib/db'
import { superadminDb } from '@/lib/superadmin-db'
import { isTenantAdmin } from '@/lib/fin-rbac'
import { nextPrefixedCode } from '@/lib/auto-number'

export const dynamic = 'force-dynamic'

/**
 * Link the logged-in account to an employee record (for My Portal).
 *
 * The self-service screens find "me" through the erp_employee_id cookie, which
 * is set at login. Two things leave it missing:
 *   1. The login was linked after this session started — GET repairs the
 *      session from TenantUser.employeeId, no re-login needed.
 *   2. The login isn't linked at all — a tenant admin may link their own login
 *      to an unclaimed employee, or create their employee profile (POST).
 *      Everyone else is told to ask an administrator.
 *
 * Identity comes only from the httpOnly session cookies set at login.
 */

const COOKIE_OPTS = { httpOnly: true, sameSite: 'lax' as const, path: '/' }

function session(request: NextRequest) {
  const email = request.cookies.get('erp_user_email')?.value || ''
  const tenantId = request.cookies.get('erp_tenant_id')?.value || ''
  return email && tenantId ? { email, tenantId } : null
}

const linkedResponse = (employeeId: number, extra: Record<string, unknown> = {}) => {
  const res = NextResponse.json({ success: true, data: { linked: true, employeeId, ...extra } })
  res.cookies.set('erp_employee_id', String(employeeId), COOKIE_OPTS)
  return res
}

/** Employee ids already claimed by another login of this tenant. */
async function claimedIds(tenantId: string, exceptEmail: string) {
  const rows = await superadminDb.tenantUser.findMany({
    where: { tenantId, employeeId: { not: null }, NOT: { email: exceptEmail } },
    select: { employeeId: true },
  })
  return new Set(rows.map((r) => r.employeeId as number))
}

export async function GET(request: NextRequest) {
  const me = session(request)
  if (!me) return NextResponse.json({ success: false, error: 'Not authenticated' }, { status: 401 })
  try {
    const db = getDbForRequest(request)
    const user = await superadminDb.tenantUser.findUnique({
      where: { tenantId_email: { tenantId: me.tenantId, email: me.email } },
      select: { name: true, employeeId: true },
    })
    if (!user) return NextResponse.json({ success: false, error: 'Login not found' }, { status: 404 })

    // Linked in the database already → just repair this session.
    if (user.employeeId) {
      const emp = await db.employee.findUnique({ where: { id: user.employeeId }, select: { id: true } })
      if (emp) return linkedResponse(emp.id)
    }

    const canLink = isTenantAdmin(request)
    if (!canLink) return NextResponse.json({ success: true, data: { linked: false, canLink: false } })

    const claimed = await claimedIds(me.tenantId, me.email)
    const [employees, departments, designations, branches, suggestedCode] = await Promise.all([
      db.employee.findMany({
        where: { isDeleted: false, isActive: true },
        select: { id: true, employeeCode: true, firstName: true, lastName: true, email: true },
        orderBy: { employeeCode: 'asc' },
      }),
      db.department.findMany({ select: { id: true, name: true }, orderBy: { name: 'asc' } }),
      db.designation.findMany({ select: { id: true, name: true }, orderBy: { name: 'asc' } }),
      db.branch.findMany({ select: { id: true, name: true }, orderBy: { name: 'asc' } }),
      nextPrefixedCode(db, 'employee', 'employeeCode', 'EMP', 4),
    ])
    const lower = me.email.toLowerCase()
    const available = employees
      .filter((e) => !claimed.has(e.id))
      .map((e) => ({ id: e.id, employeeCode: e.employeeCode, name: `${e.firstName} ${e.lastName}`.trim(), emailMatch: (e.email || '').toLowerCase() === lower }))
      .sort((a, b) => Number(b.emailMatch) - Number(a.emailMatch))

    return NextResponse.json({
      success: true,
      data: { linked: false, canLink: true, loginName: user.name, email: me.email, employees: available, departments, designations, branches, suggestedCode },
    })
  } catch (error) {
    console.error('Error resolving employee link:', error)
    return NextResponse.json({ success: false, error: 'Failed to check employee link' }, { status: 500 })
  }
}

// POST { employeeId } → link to an existing, unclaimed employee
// POST { create: { employeeCode, firstName, lastName, departmentId, designation, branchId, dateOfJoining } }
//      → create the profile, then link it
export async function POST(request: NextRequest) {
  const me = session(request)
  if (!me) return NextResponse.json({ success: false, error: 'Not authenticated' }, { status: 401 })
  if (!isTenantAdmin(request)) {
    return NextResponse.json({ success: false, error: 'Ask your administrator to link your account to an employee' }, { status: 403 })
  }
  try {
    const body = await request.json()
    const db = getDbForRequest(request)
    const user = await superadminDb.tenantUser.findUnique({
      where: { tenantId_email: { tenantId: me.tenantId, email: me.email } },
      select: { id: true, employeeId: true },
    })
    if (!user) return NextResponse.json({ success: false, error: 'Login not found' }, { status: 404 })
    const claimed = await claimedIds(me.tenantId, me.email)

    let employeeId: number
    if (body.employeeId) {
      const emp = await db.employee.findFirst({ where: { id: Number(body.employeeId), isDeleted: false }, select: { id: true } })
      if (!emp) return NextResponse.json({ success: false, error: 'Employee not found' }, { status: 404 })
      if (claimed.has(emp.id)) return NextResponse.json({ success: false, error: 'That employee is already linked to another login' }, { status: 409 })
      employeeId = emp.id
    } else if (body.create) {
      const c = body.create
      const firstName = String(c.firstName || '').trim()
      const lastName = String(c.lastName || '').trim()
      const designationName = String(c.designation || '').trim()
      const employeeCode = String(c.employeeCode || '').trim().toUpperCase()
      const doj = c.dateOfJoining ? new Date(c.dateOfJoining) : new Date()
      const missing = [!employeeCode && 'employee code', !firstName && 'first name', !lastName && 'last name', !c.departmentId && 'department', !designationName && 'designation', !c.branchId && 'branch'].filter(Boolean)
      if (missing.length) return NextResponse.json({ success: false, error: `Enter ${missing.join(', ')}` }, { status: 400 })
      if (isNaN(doj.getTime())) return NextResponse.json({ success: false, error: 'Invalid date of joining' }, { status: 400 })
      if (await db.employee.findUnique({ where: { employeeCode }, select: { id: true } })) {
        return NextResponse.json({ success: false, error: `Employee code ${employeeCode} is already used` }, { status: 409 })
      }
      const [dept, branch] = await Promise.all([
        db.department.findUnique({ where: { id: Number(c.departmentId) }, select: { id: true } }),
        db.branch.findUnique({ where: { id: Number(c.branchId) }, select: { id: true } }),
      ])
      if (!dept) return NextResponse.json({ success: false, error: 'Department not found' }, { status: 400 })
      if (!branch) return NextResponse.json({ success: false, error: 'Branch not found' }, { status: 400 })
      const desig = await db.designation.upsert({ where: { name: designationName }, update: {}, create: { name: designationName } })
      const emp = await db.employee.create({
        data: {
          employeeCode, firstName, lastName, email: me.email,
          departmentId: dept.id, designationId: desig.id, branchId: branch.id,
          dateOfJoining: doj, employmentStatus: 'Active', employmentType: 'Fixed',
          isActive: true, isDeleted: false, updatedAt: new Date(),
        },
        select: { id: true },
      })
      employeeId = emp.id
    } else {
      return NextResponse.json({ success: false, error: 'Choose an employee or create a profile' }, { status: 400 })
    }

    await superadminDb.tenantUser.update({ where: { id: user.id }, data: { employeeId } })
    return linkedResponse(employeeId)
  } catch (error) {
    console.error('Error linking employee:', error)
    return NextResponse.json({ success: false, error: 'Failed to link employee' }, { status: 500 })
  }
}
