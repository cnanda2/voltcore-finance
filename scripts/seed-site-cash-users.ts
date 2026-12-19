/**
 * Site Petty Cash accounts for the four sites in the client's letter: TSPL, GAP,
 * LIPL and WORKSHOP. For each site it:
 *
 *   1. creates the site in Master Setup if it is missing (TSPL and LIPL are new;
 *      GAP and WORKSHOP already exist and are used as they are)
 *   2. creates the site's cash book (FinCashBook, kind SITE) and sets its
 *      hoSiteId: the HO "Site" tag that stands for it, so HO reports group new
 *      fund transfers with the old SITE FUND entries
 *   3. creates the Site Incharge's employee record and login, with the
 *      "Site Incharge (Operations)" menu role from scripts/seed-role-users.ts
 *      (and its opening balance, when one is given: cash in hand at go-live)
 *   4. assigns the SITE_MGR finance role for that one site — only a Site Manager
 *      may write site petty cash and accept HO allocations
 *
 * It also links the existing SITE-004 book to the HO tag BALCO (both site records stay).
 *
 * Passwords are random, appended once to .env (git-ignored) as
 * SITE_CASH_<SITE>_EMAIL / SITE_CASH_<SITE>_PASSWORD and reused on later runs,
 * so a re-run never rotates a password. Everything else is upserted by its
 * natural key, so the script can run again safely.
 *
 * Fill in SITES below once the client confirms TSPL and LIPL's full names and
 * the login emails; until then the defaults (firstname.lastname@voltcore.in) apply.
 *
 *   npx tsx scripts/seed-site-cash-users.ts                         # show what would change
 *   npx tsx scripts/seed-site-cash-users.ts --apply                 # make the changes
 *   npx tsx scripts/seed-site-cash-users.ts --books-only --apply    # sites, books and HO tags only, no logins
 *
 * --books-only lets HO transfers reach GAP, WORKSHOP and BALCO (SITE-004)
 * before the client confirms the people: HO can allocate and the site book
 * shows the amount as pending. Accepting needs that site's Site Manager login
 * (SITE-004 already has one), so run the full script once the details arrive.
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

const APPLY = process.argv.includes('--apply')
const BOOKS_ONLY = process.argv.includes('--books-only')
const TENANT_SLUG = 'voltcore'
const ORG_ROLE = 'Site Incharge (Operations)' // defined in scripts/seed-role-users.ts
// Used only if that role does not exist yet; an existing role is never changed here.
const ORG_ROLE_DEFAULT = {
  level: 35, color: '#00e676',
  moduleAccess: ['inventory', 'fin-petty-cash-site', 'procurement-material-tracking', 'procurement-po-register', 'self-service'].join(','),
}
const DEPARTMENT = { name: 'Project Execution', code: 'PROJ' }
const DESIGNATION = 'Site Incharge'

interface SiteSpec {
  siteCode: string
  siteName: string // used only when the site is created
  bookName?: string // the cash book's name, as HO knows the site (default: the site name)
  hoSiteCode: string // the HO "Site" tag for this book
  opening?: { amount: number; date: string } // cash in hand at go-live (YYYY-MM-DD); left unset until the site counts it
  person: { firstName: string; lastName: string; email: string; employeeCode: string; phone?: string }
}

// TODO(client): confirm TSPL and LIPL full names, the four login emails, and each
// site's cash in hand at go-live (add opening: { amount, date: 'YYYY-MM-DD' }).
const SITES: SiteSpec[] = [
  { siteCode: 'TSPL', siteName: 'TSPL', hoSiteCode: 'TSPL', person: { firstName: 'Alka', lastName: 'Nayak', email: 'alka.nayak@voltcore.in', employeeCode: 'SCP-TSPL' } },
  { siteCode: 'GAP', siteName: 'GAP', bookName: 'Aditya Aluminium, Lapanga (GAP)', hoSiteCode: 'GAP', person: { firstName: 'Rajesh', lastName: 'Ranjan', email: 'rajesh.ranjan@voltcore.in', employeeCode: 'SCP-GAP' } },
  { siteCode: 'LIPL', siteName: 'LIPL', hoSiteCode: 'LIPL', person: { firstName: 'Preetam', lastName: 'Das', email: 'preetam.das@voltcore.in', employeeCode: 'SCP-LIPL' } },
  { siteCode: 'WORKSHOP', siteName: 'WORKSHOP', hoSiteCode: 'WORKSHOP', person: { firstName: 'Suraj', lastName: 'Kumar', email: 'suraj.kumar@voltcore.in', employeeCode: 'SCP-WORKSHOP' } },
]
// Existing books that only need their HO tag.
const HO_TAGS = [{ bookSiteCode: 'SITE-004', hoSiteCode: 'BALCO' }]

const db = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL! } } })
const sadb = new SuperadminClient({ datasources: { db: { url: process.env.SUPERADMIN_DATABASE_URL! } } })

function newPassword() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789'
  return Array.from(randomBytes(12), (b) => alphabet[b % alphabet.length]).join('') + '@7'
}

const log = (msg: string) => console.log(`${APPLY ? '✓' : '·'} ${msg}`)

async function ensureSite(code: string, name: string) {
  const found = await db.finSite.findUnique({ where: { siteCode: code } })
  if (found) return found
  log(`create site ${code} (${name})`)
  if (!APPLY) return { id: -1, siteCode: code, name }
  return db.finSite.create({ data: { siteCode: code, name, status: 'Active' } })
}

async function ensureBook(site: { id: number; siteCode: string; name: string }, hoSiteId: number, opening?: SiteSpec['opening'], bookName?: string) {
  const name = bookName || `${site.name} cash book`
  const open = opening ? { openingBalance: opening.amount, openingDate: new Date(opening.date) } : {}
  if (opening && (!Number.isFinite(opening.amount) || opening.amount < 0 || Number.isNaN(open.openingDate!.getTime()))) throw new Error(`Bad opening balance for ${site.siteCode}`)
  const book = site.id > 0 ? await db.finCashBook.findUnique({ where: { siteId: site.id } }) : null
  if (book) {
    if (bookName && book.name !== name) {
      log(`rename ${book.code} cash book to "${name}"`)
      if (APPLY) await db.finCashBook.update({ where: { id: book.id }, data: { name } })
    }
    if (book.hoSiteId !== hoSiteId) {
      log(`set HO tag of ${book.code} cash book`)
      if (APPLY) await db.finCashBook.update({ where: { id: book.id }, data: { hoSiteId } })
    }
    if (opening && (book.openingBalance !== opening.amount || book.openingDate?.toISOString().slice(0, 10) !== opening.date)) {
      log(`set opening balance of ${book.code} to ${opening.amount} on ${opening.date}`)
      if (APPLY) await db.finCashBook.update({ where: { id: book.id }, data: open })
    }
    return
  }
  if (await db.finCashBook.findUnique({ where: { code: site.siteCode } })) throw new Error(`A cash book with code ${site.siteCode} exists for another site — fix that first.`)
  log(`create cash book ${site.siteCode} "${name}"${opening ? ` with opening balance ${opening.amount} on ${opening.date}` : ''}`)
  if (APPLY) await db.finCashBook.create({ data: { code: site.siteCode, name, kind: 'SITE', siteId: site.id, hoSiteId, ...open } })
}

async function main() {
  const tenant = await sadb.tenant.findUnique({ where: { slug: TENANT_SLUG } })
  if (!tenant) throw new Error(`Tenant "${TENANT_SLUG}" not found.`)
  if (tenant.dbUrl !== process.env.DATABASE_URL) {
    throw new Error(`Tenant "${TENANT_SLUG}" points at a different DB than DATABASE_URL — refusing to seed a mismatched pair.`)
  }
  const siteMgr = await db.finRole.findUnique({ where: { code: 'SITE_MGR' } })
  if (!siteMgr) throw new Error('FinRole SITE_MGR missing — run scripts/seed-fin-rbac.ts first.')
  if (!APPLY) console.log('Dry run — nothing is saved. Add --apply to make these changes.\n')

  // Never take over a login or employee code that belongs to someone else.
  for (const s of BOOKS_ONLY ? [] : SITES) {
    const p = s.person
    const emp = await db.employee.findUnique({ where: { employeeCode: p.employeeCode }, select: { email: true } })
    if (emp?.email && emp.email !== p.email) throw new Error(`Employee ${p.employeeCode} already belongs to ${emp.email}.`)
    const login = await sadb.tenantUser.findUnique({ where: { tenantId_email: { tenantId: tenant.id, email: p.email } }, select: { name: true } })
    if (login && login.name !== `${p.firstName} ${p.lastName}`) throw new Error(`Login ${p.email} already exists for ${login.name} — refusing to overwrite it.`)
  }

  const orgRole = BOOKS_ONLY ? null : await sadb.orgRole.findUnique({ where: { tenantId_name: { tenantId: tenant.id, name: ORG_ROLE } } })
    ?? (APPLY
      ? await sadb.orgRole.create({ data: { tenantId: tenant.id, name: ORG_ROLE, maxUsers: 0, isActive: true, ...ORG_ROLE_DEFAULT } })
      : null)
  if (!orgRole && !BOOKS_ONLY) log(`create menu role ${ORG_ROLE}`)

  const results: string[] = []
  for (const s of SITES) {
    const site = await ensureSite(s.siteCode, s.siteName)
    const hoSite = s.hoSiteCode === s.siteCode ? site : await db.finSite.findUnique({ where: { siteCode: s.hoSiteCode } })
    if (!hoSite) throw new Error(`HO site tag ${s.hoSiteCode} is not in Master Setup › Sites.`)
    await ensureBook(site, hoSite.id, s.opening, s.bookName)
    if (BOOKS_ONLY) continue

    const p = s.person
    const fullName = `${p.firstName} ${p.lastName}`
    const envKey = `SITE_CASH_${s.siteCode.replace(/[^A-Z0-9]/gi, '_').toUpperCase()}`
    const fresh = !process.env[`${envKey}_PASSWORD`]
    log(`${fresh ? 'create' : 'update'} login ${p.email} — SITE_MGR at ${s.siteCode}`)
    if (!APPLY) continue

    const branch = await db.branch.upsert({ where: { name: site.name }, update: {}, create: { name: site.name, address: `Site Code: ${site.siteCode}` } })
    const dept = await db.department.upsert({ where: { name: DEPARTMENT.name }, update: {}, create: DEPARTMENT })
    const desig = await db.designation.upsert({ where: { name: DESIGNATION }, update: {}, create: { name: DESIGNATION } })
    const hr = {
      firstName: p.firstName, lastName: p.lastName, email: p.email, phone: p.phone ?? null,
      departmentId: dept.id, designationId: desig.id, branchId: branch.id,
      employmentStatus: 'Active', employmentType: 'Fixed', isActive: true, isDeleted: false, updatedAt: new Date(),
    }
    const employee = await db.employee.upsert({
      where: { employeeCode: p.employeeCode },
      update: hr,
      create: { employeeCode: p.employeeCode, dateOfJoining: new Date(), ...hr },
    })

    const password = process.env[`${envKey}_PASSWORD`] || newPassword()
    const hash = await bcrypt.hash(password, 10)
    await sadb.tenantUser.upsert({
      where: { tenantId_email: { tenantId: tenant.id, email: p.email } },
      update: { name: fullName, password: hash, allowedModules: orgRole!.moduleAccess, orgRoleId: orgRole!.id, employeeId: employee.id, isActive: true, onboardingStatus: 'approved' },
      create: { tenantId: tenant.id, email: p.email, name: fullName, password: hash, phone: p.phone, allowedModules: orgRole!.moduleAccess, orgRoleId: orgRole!.id, employeeId: employee.id, isActive: true, onboardingStatus: 'approved', createdBySuperadmin: false },
    })
    if (fresh) {
      appendFileSync(ENV_PATH, `\n# ${s.siteCode} site petty cash login (scripts/seed-site-cash-users.ts)\n${envKey}_EMAIL=${p.email}\n${envKey}_PASSWORD=${password}\n`)
      process.env[`${envKey}_PASSWORD`] = password
    }

    const assignment = await db.finUserRole.findFirst({ where: { userEmail: p.email, roleId: siteMgr.id, siteCode: s.siteCode } })
    if (assignment) await db.finUserRole.update({ where: { id: assignment.id }, data: { userName: fullName, isActive: true } })
    else await db.finUserRole.create({ data: { userEmail: p.email, userName: fullName, roleId: siteMgr.id, siteCode: s.siteCode, isActive: true } })

    results.push(`  ${s.siteCode.padEnd(9)} ${fullName.padEnd(16)} ${p.email}   password ${fresh ? 'new, saved to .env' : 'from .env'} (${envKey}_PASSWORD)`)
  }

  for (const t of HO_TAGS) {
    const site = await db.finSite.findUnique({ where: { siteCode: t.bookSiteCode } })
    const hoSite = await db.finSite.findUnique({ where: { siteCode: t.hoSiteCode } })
    if (!site || !hoSite) { console.warn(`⚠ ${t.bookSiteCode} or ${t.hoSiteCode} is not in Master Setup › Sites — skipped`); continue }
    await ensureBook(site, hoSite.id)
  }

  if (results.length) console.log(`\n✅ Site petty cash logins:\n${results.join('\n')}`)
}

main()
  .catch((e) => { console.error(e); process.exit(1) })
  .finally(async () => { await db.$disconnect(); await sadb.$disconnect() })
