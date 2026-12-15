/**
 * Create 3 TEST employee logins — one per site — for the employee self-service
 * portal (My Portal: HR details, attendance, leave, payslips, … and
 * My Cash Requests for petty cash).
 *
 * What each test employee gets:
 *   • tenant DB  — a Branch mirroring the FinSite (Employee.branchId is required)
 *                  and an Employee row with basic HR details filled in.
 *   • superadmin — a TenantUser login on the `voltcore` tenant, linked to that
 *                  Employee and bound to the "Employee" OrgRole, whose
 *                  moduleAccess is `self-service` only.
 *
 * No finance RBAC role is granted: employees raise petty-cash requests through
 * /api/employee-self/cash-requests (own requests only). Approval stays with
 * finance users in Petty Cash › Cash Requests.
 *
 * Credentials:  email = <code>.test@voltcore.in, password = TEST_EMPLOYEE_<n>_PASSWORD from .env.
 *
 * Re-runnable: everything is upserted by its natural key.
 *
 *   npx tsx scripts/seed-test-employees.ts
 */
import { readFileSync } from 'fs'
import { join } from 'path'
import { PrismaClient } from '@prisma/client'
import { PrismaClient as SuperadminClient } from '../node_modules/@prisma/superadmin-client'
import bcrypt from 'bcryptjs'

function loadEnv() {
  try {
    for (const line of readFileSync(join(process.cwd(), '.env'), 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/)
      if (!m) continue
      if (process.env[m[1]]) continue
      process.env[m[1]] = m[2].replace(/^["']|["']$/g, '').trim()
    }
  } catch {}
}
loadEnv()

const TENANT_SLUG = 'voltcore'
const ROLE_NAME = 'Employee'
const MODULE_ACCESS = 'self-service'
const DEPARTMENT = { name: 'Project Execution', code: 'PROJ' }

// One test employee per site.
const TEST_EMPLOYEES = [
  { code: 'TE001', siteCode: 'SITE-001', firstName: 'Ravi',   lastName: 'Kumar',  designation: 'Site Engineer', gender: 'Male',   phone: '9000000001', dob: '1992-04-15' },
  { code: 'TE002', siteCode: 'SITE-002', firstName: 'Priya',  lastName: 'Sharma', designation: 'Supervisor',    gender: 'Female', phone: '9000000002', dob: '1995-09-02' },
  { code: 'TE003', siteCode: 'SITE-004', firstName: 'Amit',   lastName: 'Verma',  designation: 'Technician',    gender: 'Male',   phone: '9000000003', dob: '1990-12-20' },
]

const db = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL! } } })
const sadb = new SuperadminClient({ datasources: { db: { url: process.env.SUPERADMIN_DATABASE_URL! } } })

async function main() {
  const tenant = await sadb.tenant.findUnique({ where: { slug: TENANT_SLUG } })
  if (!tenant) throw new Error(`Tenant "${TENANT_SLUG}" not found — run scripts/seed-admin-user.ts first.`)
  if (tenant.dbUrl !== process.env.DATABASE_URL) {
    throw new Error(`Tenant "${TENANT_SLUG}" points at a different DB than DATABASE_URL — refusing to seed a mismatched pair.`)
  }

  const orgRole = await sadb.orgRole.upsert({
    where: { tenantId_name: { tenantId: tenant.id, name: ROLE_NAME } },
    update: { moduleAccess: MODULE_ACCESS, isActive: true },
    create: {
      tenantId: tenant.id,
      name: ROLE_NAME,
      level: 50,
      maxUsers: 0,
      moduleAccess: MODULE_ACCESS,
      color: '#4fc3f7',
      isActive: true,
    },
  })
  console.log(`✓ OrgRole: ${ROLE_NAME} (moduleAccess=${MODULE_ACCESS})`)

  const dept = await db.department.upsert({ where: { name: DEPARTMENT.name }, update: {}, create: DEPARTMENT })

  const created: Array<{ site: string; code: string; name: string; email: string; password: string }> = []

  for (const [i, t] of TEST_EMPLOYEES.entries()) {
    const site = await db.finSite.findUnique({ where: { siteCode: t.siteCode } })
    if (!site) throw new Error(`FinSite ${t.siteCode} not found.`)

    const branch = await db.branch.upsert({
      where: { name: site.name },
      update: {},
      create: { name: site.name, address: `Site Code: ${site.siteCode}` },
    })
    const desig = await db.designation.upsert({ where: { name: t.designation }, update: {}, create: { name: t.designation } })

    const email = `${t.code.toLowerCase()}.test@voltcore.in`
    const envPass = `TEST_EMPLOYEE_${i + 1}_PASSWORD`
    const password = process.env[envPass]
    if (!password) throw new Error(`Set ${envPass} in .env first.`)
    const name = `${t.firstName} ${t.lastName}`

    const hr = {
      firstName: t.firstName,
      lastName: t.lastName,
      email,
      phone: t.phone,
      gender: t.gender,
      dateOfBirth: new Date(t.dob),
      currentCity: site.name.split(' ').pop(),
      departmentId: dept.id,
      designationId: desig.id,
      branchId: branch.id,
      employmentStatus: 'Active',
      employmentType: 'Fixed',
      isActive: true,
      isDeleted: false,
      updatedAt: new Date(),
    }
    const employee = await db.employee.upsert({
      where: { employeeCode: t.code },
      update: hr,
      create: { employeeCode: t.code, dateOfJoining: new Date('2026-01-01'), ...hr },
    })

    const login = {
      name,
      password: await bcrypt.hash(password, 10),
      phone: t.phone,
      allowedModules: MODULE_ACCESS,
      orgRoleId: orgRole.id,
      employeeId: employee.id,
      isActive: true,
      onboardingStatus: 'approved',
    }
    await sadb.tenantUser.upsert({
      where: { tenantId_email: { tenantId: tenant.id, email } },
      update: login,
      // createdBySuperadmin=false: an employee must NOT get the tenant-admin role.
      create: { tenantId: tenant.id, email, createdBySuperadmin: false, ...login },
    })

    created.push({ site: `${site.siteCode} ${site.name}`, code: t.code, name, email, password })
  }

  console.log(`\n✅ ${created.length} test employee logins ready:\n`)
  for (const c of created) {
    console.log(`  ${c.site}`)
    console.log(`    employee : ${c.code} ${c.name}`)
    console.log(`    email    : ${c.email}`)
    console.log(`    password : ${c.password}`)
  }
}

main()
  .catch((e) => { console.error(e); process.exit(1) })
  .finally(async () => { await db.$disconnect(); await sadb.$disconnect() })
