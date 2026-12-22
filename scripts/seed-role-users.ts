/**
 * Create the day-to-day operational logins: an Accountant, a Store Incharge and
 * a Site Incharge.
 *
 * Access has two layers, and each user gets both:
 *   1. Menu access  — an OrgRole in the superadmin DB whose moduleAccess decides
 *                     which screens appear (and which Sales writes are allowed).
 *   2. Finance RBAC — a FinRole bound to permission codes (GL_CREATE,
 *                     INVENTORY_EDIT, …) that the API routes enforce, assigned
 *                     to the user for all sites or for one site.
 *
 * ACCOUNTANT (all sites) — the maker for daily books. Enters vouchers
 *   (receipt/payment/contra), journals, AP bills, AR invoices, payments,
 *   receipts, credit/debit notes, bank reconciliation, GST and site expenses,
 *   and disburses approved petty-cash requests. Cannot approve GL/AP/AR —
 *   that stays with the Finance Head (SoD rule below).
 *
 * STORE_INCHARGE (one site) — the site storekeeper. GRN, MRS, issues, daily
 *   issues, returns, tools, gate passes, diesel, gas cylinders, equipment,
 *   routine checklists, scrap, physical verification, stock register, plus
 *   item master upkeep. Cannot approve their own MRS/issues — the site's Site
 *   Manager does (SoD rule below).
 *
 * SITE INCHARGE (one site) — holds the existing SITE_MGR finance role from
 *   scripts/seed-fin-rbac.ts. Approves the storekeeper's MRS, keeps the site's
 *   petty cash book, and views stock and purchase orders. SITE_MGR rather than
 *   CUSTODIAN because only a Site Manager may write site petty cash entries.
 *
 * All are linked to an Employee record so My Portal (attendance, leave,
 * payslips, My Cash Requests) works for them too.
 *
 * Passwords: generated once and appended to .env (git-ignored) as
 * ACCOUNTANT_USER_*, STORE_INCHARGE_USER_* and SITE_INCHARGE_SITE004_USER_* (EMAIL/PASSWORD).
 * Re-runs reuse those, so the script never rotates a password silently.
 *
 * Re-runnable. ACCOUNTANT and STORE_INCHARGE are defined only here, so scripts/seed-fin-rbac.ts
 * (which resets bindings for the roles it lists) never touches them.
 *
 *   npx tsx scripts/seed-role-users.ts
 */
import { readFileSync, appendFileSync } from 'fs'
import { join } from 'path'
import { randomBytes } from 'crypto'
import { PrismaClient } from '@prisma/client'
import { PrismaClient as SuperadminClient } from '../node_modules/@prisma/superadmin-client'
import bcrypt from 'bcryptjs'

const ENV_PATH = join(process.cwd(), '.env')
function loadEnv() {
  try {
    for (const line of readFileSync(ENV_PATH, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/)
      if (!m || process.env[m[1]]) continue
      process.env[m[1]] = m[2].replace(/^["']|["']$/g, '').trim()
    }
  } catch {}
}
loadEnv()

const TENANT_SLUG = 'voltcore'

// ── Finance RBAC roles ────────────────────────────────────────────────────
const ROLES = [
  {
    code: 'ACCOUNTANT', name: 'Accountant', level: 3, color: '#2dd4bf',
    permissions: [
      'GL:CREATE', 'GL:VIEW', 'GL:EDIT', 'GL:DELETE', 'GL:EXPORT',
      'AP:CREATE', 'AP:VIEW', 'AP:EDIT', 'AP:EXPORT',
      'AR:CREATE', 'AR:VIEW', 'AR:EDIT', 'AR:EXPORT',
      'BankReconciliation:CREATE', 'BankReconciliation:VIEW', 'BankReconciliation:EDIT',
      'PettyCash:VIEW', 'PettyCash:APPROVE', 'PettyCash:EXPORT',
      'Expenses:CREATE', 'Expenses:VIEW', 'Expenses:EDIT',
      'Purchase:VIEW', 'Inventory:VIEW',
      'Reports:VIEW', 'Reports:EXPORT',
    ],
  },
  {
    code: 'STORE_INCHARGE', name: 'Store Incharge', level: 2, color: '#f5a623',
    permissions: [
      'Inventory:CREATE', 'Inventory:VIEW', 'Inventory:EDIT', 'Inventory:DELETE', 'Inventory:EXPORT',
      'Purchase:VIEW', 'Reports:VIEW',
    ],
  },
]

const SOD_RULES = [
  { roleA: 'ACCOUNTANT', roleB: 'FINANCE_MGR', desc: 'The Accountant who enters vouchers cannot also be the Finance Head who approves them.' },
  { roleA: 'ACCOUNTANT', roleB: 'AUDITOR', desc: 'An Accountant cannot audit their own entries.' },
  { roleA: 'STORE_INCHARGE', roleB: 'SITE_MGR', desc: 'The Store Incharge raising MRS/issues cannot also be the Site Manager approving them.' },
]

// ── Users ─────────────────────────────────────────────────────────────────
// Menu groups/keys come from MODULE_TREE in src/store/erp-store.ts.
const USERS = [
  {
    envKey: 'ACCOUNTANT_USER',
    email: 'accountant@voltcore.in',
    roleCode: 'ACCOUNTANT',
    siteCode: null as string | null, // all sites
    orgRole: {
      name: 'Accountant', level: 40, color: '#2dd4bf',
      moduleAccess: [
        'finance-accounts', 'sales-billing', 'petty-cash', 'mis',
        // masters an accountant maintains or looks up daily
        'fin-clients', 'procurement-vendors', 'fin-items', 'fin-sites', 'fin-jobs',
        // purchase side, for bill matching
        'procurement-po-register', 'grn-3way-match', 'stock-ledger',
        'self-service',
      ].join(','),
    },
    employee: { code: 'AC001', firstName: 'Suresh', lastName: 'Iyer', designation: 'Accountant', department: { name: 'Accounts', code: 'ACCT' }, homeSite: 'SITE-003', gender: 'Male', phone: '9000000101' },
  },
  {
    envKey: 'STORE_INCHARGE_USER',
    email: 'store.incharge@voltcore.in',
    roleCode: 'STORE_INCHARGE',
    // SITE-004 has a Site Manager assigned, so MRS/issue approvals work end to end.
    siteCode: 'SITE-004' as string | null,
    orgRole: {
      name: 'Store Incharge', level: 30, color: '#f5a623',
      moduleAccess: [
        'inventory', // site store (all tabs), material receipt, issue to WIP, stock ledger, scrap
        'fin-items', 'procurement-material-tracking', 'procurement-po-register',
        'self-service',
      ].join(','),
    },
    employee: { code: 'SI001', firstName: 'Manoj', lastName: 'Yadav', designation: 'Store Incharge', department: { name: 'Stores', code: 'STOR' }, homeSite: 'SITE-004', gender: 'Male', phone: '9000000102' },
  },
  {
    // Named for its site, like the SITE_CASH_<SITE> logins: a Site Incharge
    // login is always tied to one particular site, never a flat generic account.
    envKey: 'SITE_INCHARGE_SITE004_USER',
    email: 'site.incharge@voltcore.in',
    roleCode: 'SITE_MGR',
    // Same site as the Store Incharge, whose MRS this user approves.
    siteCode: 'SITE-004' as string | null,
    orgRole: {
      // Not plain 'Site Incharge': seed-site-petty-cash-users.ts owns that name.
      name: 'Site Incharge (Operations)', level: 35, color: '#00e676',
      moduleAccess: [
        'inventory', 'fin-petty-cash-site',
        'procurement-material-tracking', 'procurement-po-register',
        'self-service',
      ].join(','),
    },
    employee: { code: 'SC001', firstName: 'Deepak', lastName: 'Singh', designation: 'Site Incharge', department: { name: 'Project Execution', code: 'PROJ' }, homeSite: 'SITE-004', gender: 'Male', phone: '9000000103' },
  },
]

const db = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL! } } })
const sadb = new SuperadminClient({ datasources: { db: { url: process.env.SUPERADMIN_DATABASE_URL! } } })

function newPassword() {
  // 14 chars from an unambiguous alphabet + a fixed class mix for policy checks.
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789'
  const bytes = randomBytes(12)
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('') + '@7'
}

async function seedRoles() {
  const permByCode = new Map((await db.finPermission.findMany({ select: { id: true, code: true } })).map((p) => [p.code, p.id]))
  const roleIds: Record<string, number> = {}
  for (const r of ROLES) {
    const role = await db.finRole.upsert({
      where: { code: r.code },
      update: { name: r.name, level: r.level, color: r.color, readOnly: false, isActive: true },
      create: { code: r.code, name: r.name, level: r.level, color: r.color, readOnly: false },
    })
    roleIds[r.code] = role.id
    const ids = r.permissions.map((p) => {
      const code = p.replace(':', '_').toUpperCase()
      const id = permByCode.get(code)
      if (!id) throw new Error(`Permission ${code} missing — run scripts/seed-fin-rbac.ts first.`)
      return id
    })
    // Exactly this set — drop anything stale, add what's missing.
    await db.finRolePermission.deleteMany({ where: { roleId: role.id, permissionId: { notIn: ids } } })
    for (const permissionId of ids) {
      await db.finRolePermission.upsert({
        where: { roleId_permissionId: { roleId: role.id, permissionId } },
        update: {},
        create: { roleId: role.id, permissionId },
      })
    }
    console.log(`✓ FinRole ${r.code} — ${ids.length} permissions`)
  }
  for (const s of SOD_RULES) {
    await db.finSodRule.upsert({
      where: { roleACode_roleBCode: { roleACode: s.roleA, roleBCode: s.roleB } },
      update: { description: s.desc, isActive: true },
      create: { roleACode: s.roleA, roleBCode: s.roleB, description: s.desc },
    })
  }
  console.log(`✓ ${SOD_RULES.length} SoD rules`)
  // Roles owned by scripts/seed-fin-rbac.ts are used as they are, never changed here.
  for (const { roleCode } of USERS) {
    if (roleIds[roleCode]) continue
    const role = await db.finRole.findUnique({ where: { code: roleCode } })
    if (!role) throw new Error(`FinRole ${roleCode} missing — run scripts/seed-fin-rbac.ts first.`)
    roleIds[roleCode] = role.id
  }
  return roleIds
}

async function main() {
  const tenant = await sadb.tenant.findUnique({ where: { slug: TENANT_SLUG } })
  if (!tenant) throw new Error(`Tenant "${TENANT_SLUG}" not found.`)
  if (tenant.dbUrl !== process.env.DATABASE_URL) {
    throw new Error(`Tenant "${TENANT_SLUG}" points at a different DB than DATABASE_URL — refusing to seed a mismatched pair.`)
  }
  if (tenant.enabledModules && tenant.enabledModules !== 'all') {
    console.warn(`⚠ Tenant module cap is "${tenant.enabledModules}" — users only get the screens inside it.`)
  }

  const roleIds = await seedRoles()
  const results: Array<{ label: string; email: string; password: string; scope: string; fresh: boolean }> = []

  for (const u of USERS) {
    const e = u.employee
    const fullName = `${e.firstName} ${e.lastName}`

    // Never take over someone else's employee code or login.
    const existingEmp = await db.employee.findUnique({ where: { employeeCode: e.code }, select: { id: true, email: true } })
    if (existingEmp && existingEmp.email && existingEmp.email !== u.email) {
      throw new Error(`Employee ${e.code} already belongs to ${existingEmp.email} — pick another code.`)
    }
    const existingLogin = await sadb.tenantUser.findUnique({ where: { tenantId_email: { tenantId: tenant.id, email: u.email } }, select: { employeeId: true, name: true, orgRoleId: true } })
    // Employee ids differ between tenant databases, so after the tenant is pointed at
    // another DB a login this script made is recognised by its role and name instead.
    const loginRole = existingLogin?.orgRoleId ? await sadb.orgRole.findUnique({ where: { id: existingLogin.orgRoleId }, select: { name: true } }) : null
    const ownLogin = loginRole?.name === u.orgRole.name && existingLogin?.name === fullName
    if (!ownLogin && existingLogin && existingEmp && existingLogin.employeeId && existingLogin.employeeId !== existingEmp.id) {
      throw new Error(`Login ${u.email} already exists for a different employee — refusing to overwrite it.`)
    }
    if (!ownLogin && existingLogin && !existingEmp) {
      throw new Error(`Login ${u.email} already exists but is not one this script created — refusing to overwrite it.`)
    }

    const orgRole = await sadb.orgRole.upsert({
      where: { tenantId_name: { tenantId: tenant.id, name: u.orgRole.name } },
      update: { moduleAccess: u.orgRole.moduleAccess, isActive: true },
      create: { tenantId: tenant.id, name: u.orgRole.name, level: u.orgRole.level, maxUsers: 0, moduleAccess: u.orgRole.moduleAccess, color: u.orgRole.color, isActive: true },
    })

    const site = await db.finSite.findUnique({ where: { siteCode: e.homeSite } })
    if (!site) throw new Error(`FinSite ${e.homeSite} not found.`)
    if (u.siteCode && !(await db.finSite.findUnique({ where: { siteCode: u.siteCode } }))) throw new Error(`FinSite ${u.siteCode} not found.`)
    const branch = await db.branch.upsert({ where: { name: site.name }, update: {}, create: { name: site.name, address: `Site Code: ${site.siteCode}` } })
    const dept = await db.department.upsert({ where: { name: e.department.name }, update: {}, create: e.department })
    const desig = await db.designation.upsert({ where: { name: e.designation }, update: {}, create: { name: e.designation } })

    const hr = {
      firstName: e.firstName, lastName: e.lastName, email: u.email, phone: e.phone, gender: e.gender,
      departmentId: dept.id, designationId: desig.id, branchId: branch.id,
      employmentStatus: 'Active', employmentType: 'Fixed', isActive: true, isDeleted: false, updatedAt: new Date(),
    }
    const employee = await db.employee.upsert({
      where: { employeeCode: e.code },
      update: hr,
      create: { employeeCode: e.code, dateOfJoining: new Date(), ...hr },
    })

    const envEmail = `${u.envKey}_EMAIL`, envPass = `${u.envKey}_PASSWORD`
    const fresh = !process.env[envPass]
    const password = process.env[envPass] || newPassword()
    await sadb.tenantUser.upsert({
      where: { tenantId_email: { tenantId: tenant.id, email: u.email } },
      update: { name: fullName, password: await bcrypt.hash(password, 10), allowedModules: u.orgRole.moduleAccess, orgRoleId: orgRole.id, employeeId: employee.id, isActive: true, onboardingStatus: 'approved' },
      // createdBySuperadmin=false: restricted user, not a tenant admin.
      create: { tenantId: tenant.id, email: u.email, name: fullName, password: await bcrypt.hash(password, 10), phone: e.phone, allowedModules: u.orgRole.moduleAccess, orgRoleId: orgRole.id, employeeId: employee.id, isActive: true, onboardingStatus: 'approved', createdBySuperadmin: false },
    })
    if (fresh) {
      appendFileSync(ENV_PATH, `\n# ${u.orgRole.name} login (scripts/seed-role-users.ts)\n${envEmail}=${u.email}\n${envPass}=${password}\n`)
      process.env[envPass] = password
    }

    // Finance RBAC assignment (by natural key; siteCode null = all sites).
    const roleId = roleIds[u.roleCode]
    const assignment = await db.finUserRole.findFirst({ where: { userEmail: u.email, roleId, siteCode: u.siteCode } })
    if (assignment) await db.finUserRole.update({ where: { id: assignment.id }, data: { userName: fullName, isActive: true } })
    else await db.finUserRole.create({ data: { userEmail: u.email, userName: fullName, roleId, siteCode: u.siteCode, isActive: true } })

    results.push({ label: `${u.orgRole.name} — ${fullName} (${e.code})`, email: u.email, password, scope: u.siteCode ?? 'all sites', fresh })
  }

  console.log('\n✅ Users ready:\n')
  for (const r of results) {
    console.log(`  ${r.label}`)
    console.log(`    email    : ${r.email}`)
    console.log(`    password : ${r.password}${r.fresh ? '   (new — saved to .env)' : '   (from .env)'}`)
    console.log(`    scope    : ${r.scope}`)
  }
}

main()
  .catch((e) => { console.error(e); process.exit(1) })
  .finally(async () => { await db.$disconnect(); await sadb.$disconnect() })
