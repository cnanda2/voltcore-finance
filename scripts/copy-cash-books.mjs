/**
 * Copy petty cash entries (HO and site cash books) from one database to another,
 * e.g. from a local PC to the server. Git never carries database records.
 *
 *   CASH_DB_URL=<source db url> node scripts/copy-cash-books.mjs export <file.json>
 *   node scripts/copy-cash-books.mjs import <file.json>            # check only
 *   node scripts/copy-cash-books.mjs import <file.json> --apply    # save
 *
 * Without CASH_DB_URL the database of the tenant (--tenant, default voltcore) is
 * used, read from SUPERADMIN_DATABASE_URL in .env.
 *
 * Records are matched by site code, head name and voucher number, never by id.
 * Import only adds: entries already there are skipped, missing sites, heads and
 * books are created, and everything is saved in one transaction. It stops without
 * saving when a voucher number or site code is already used for something else.
 * The file holds real finance data: keep it out of git.
 */
import fs from 'node:fs'
import { Client } from 'pg'

const [, , mode, file, ...rest] = process.argv
const apply = rest.includes('--apply')
const tenantSlug = rest.includes('--tenant') ? rest[rest.indexOf('--tenant') + 1] : 'voltcore'

function envValue(key) {
  if (process.env[key]) return process.env[key]
  if (!fs.existsSync('.env')) return ''
  const line = fs.readFileSync('.env', 'utf8').split(/\r?\n/).find((l) => l.startsWith(`${key}=`))
  return line ? line.slice(key.length + 1).trim().replace(/^["']|["']$/g, '') : ''
}
// pg does not understand Prisma's ?schema=... options.
const connect = async (url) => {
  const client = new Client({ connectionString: url.split('?')[0] })
  await client.connect()
  return client
}

async function open() {
  let url = envValue('CASH_DB_URL')
  if (!url) {
    const admin = await connect(envValue('SUPERADMIN_DATABASE_URL'))
    try {
      const { rows } = await admin.query('select "dbUrl" from "Tenant" where slug = $1', [tenantSlug])
      if (!rows[0]) throw new Error(`Company "${tenantSlug}" not found`)
      url = rows[0].dbUrl
    } finally {
      await admin.end()
    }
  }
  const db = await connect(url)
  const { rows } = await db.query('select current_database() as name')
  console.log(`Database: ${rows[0].name}`)
  return db
}

const ENTRIES = `
  select e."voucherNo", b.kind, s."siteCode" as "bookSite", h.name as head, h.scope, to_char(e.date, 'YYYY-MM-DD') as date,
         e.type, e.amount, j."jobCode", coalesce(p."poNo", e."poRef") as "poNo", c."siteCode" as "categorySite",
         l."siteCode" as "locationSite", e."paymentMode", e.description, e.remarks, e."createdBy"
  from "FinCashEntry" e
  join "FinCashBook" b on b.id = e."bookId"
  join "FinCashHead" h on h.id = e."headId"
  left join "FinSite" s on s.id = b."siteId"
  left join "FinJob" j on j.id = e."jobId"
  left join "FinPurchaseOrder" p on p.id = e."poId"
  left join "FinSite" c on c.id = e."categorySiteId"
  left join "FinSite" l on l.id = e."locationSiteId"
  order by e.id`

async function exportBooks(db) {
  const entries = (await db.query(ENTRIES)).rows
  const codes = [...new Set(entries.flatMap((e) => [e.bookSite, e.categorySite, e.locationSite]).filter(Boolean))]
  const sites = (await db.query('select "siteCode", name, location, state, status from "FinSite" where "siteCode" = any($1)', [codes])).rows
  const heads = (await db.query('select scope, code, name, "isReceipt", "sortOrder" from "FinCashHead"')).rows
  const books = (await db.query(`select b.code, b.name, b.kind, s."siteCode" from "FinCashBook" b left join "FinSite" s on s.id = b."siteId"`)).rows
  fs.writeFileSync(file, JSON.stringify({ sites, heads, books, entries }))
  console.log(`Exported ${entries.length} entries, ${sites.length} sites, ${heads.length} heads to ${file}`)
}

const headKey = (h) => `${h.scope}|${h.name.toLowerCase()}`
const same = (a, b) => a.date === b.date && a.type === b.type && Number(a.amount) === Number(b.amount) && a.description === b.description

async function importBooks(db) {
  const data = JSON.parse(fs.readFileSync(file, 'utf8'))
  await db.query('begin')
  try {
    const problems = []
    const existing = new Map((await db.query(ENTRIES)).rows.map((e) => [e.voucherNo, e]))
    const fresh = data.entries.filter((e) => !existing.has(e.voucherNo))
    const clashes = data.entries.filter((e) => existing.has(e.voucherNo) && !same(e, existing.get(e.voucherNo)))
    if (clashes.length) problems.push(`${clashes.length} voucher number(s) already used for a different entry, e.g. ${clashes.slice(0, 3).map((e) => e.voucherNo).join(', ')}`)

    const sites = new Map((await db.query('select id, "siteCode", name from "FinSite"')).rows.map((s) => [s.siteCode, s]))
    const missingSites = data.sites.filter((s) => !sites.has(s.siteCode))
    for (const s of data.sites) {
      const there = sites.get(s.siteCode)
      if (there && there.name.trim().toLowerCase() !== s.name.trim().toLowerCase()) problems.push(`Site ${s.siteCode} is "${there.name}" here but "${s.name}" in the file`)
    }
    const jobs = new Map((await db.query('select id, "jobCode" from "FinJob"')).rows.map((j) => [j.jobCode, j.id]))
    const pos = new Map((await db.query('select id, "poNo" from "FinPurchaseOrder"')).rows.map((p) => [p.poNo, p.id]))
    const missingJobs = [...new Set(fresh.map((e) => e.jobCode).filter((c) => c && !jobs.has(c)))]
    if (missingJobs.length) problems.push(`Jobs not in Master Setup here: ${missingJobs.join(', ')}`)

    console.log(`Already here: ${data.entries.length - fresh.length - clashes.length}`)
    console.log(`To add: ${fresh.length} entries (HO ${fresh.filter((e) => e.kind === 'HO').length}, site ${fresh.filter((e) => e.kind === 'SITE').length})`)
    console.log(`Sites to create: ${missingSites.map((s) => s.siteCode).join(', ') || 'none'}`)
    console.log(`Other entries here, left as they are: ${existing.size - (data.entries.length - fresh.length)}`)
    if (problems.length) throw new Error(`Nothing was saved:\n - ${problems.join('\n - ')}`)

    for (const s of missingSites) {
      const { rows } = await db.query('insert into "FinSite" ("siteCode", name, location, state, status, "updatedAt") values ($1, $2, $3, $4, $5, now()) returning id', [s.siteCode, s.name, s.location, s.state, s.status])
      sites.set(s.siteCode, { ...s, id: rows[0].id })
    }
    const siteId = (code) => (code ? sites.get(code).id : null)

    const heads = new Map((await db.query('select id, scope, name from "FinCashHead"')).rows.map((h) => [headKey(h), h.id]))
    for (const h of data.heads) {
      if (heads.has(headKey(h))) continue
      const { rows } = await db.query('insert into "FinCashHead" (scope, code, name, "isReceipt", "sortOrder", "updatedAt") values ($1, $2, $3, $4, $5, now()) returning id', [h.scope, h.code, h.name, h.isReceipt, h.sortOrder])
      heads.set(headKey(h), rows[0].id)
    }

    const bookKey = (kind, code) => (kind === 'HO' ? 'HO' : `SITE|${code}`)
    const books = new Map((await db.query('select b.id, b.kind, s."siteCode" from "FinCashBook" b left join "FinSite" s on s.id = b."siteId"')).rows.map((b) => [bookKey(b.kind, b.siteCode), b.id]))
    for (const b of data.books) {
      if (books.has(bookKey(b.kind, b.siteCode)) || (b.siteCode && !sites.has(b.siteCode))) continue
      const { rows } = await db.query('insert into "FinCashBook" (code, name, kind, "siteId", "updatedAt") values ($1, $2, $3, $4, now()) returning id', [b.code, b.name, b.kind, siteId(b.siteCode)])
      books.set(bookKey(b.kind, b.siteCode), rows[0].id)
    }

    for (const e of fresh) {
      const poId = pos.get(e.poNo) ?? null
      await db.query(
        `insert into "FinCashEntry" ("voucherNo", "bookId", date, type, amount, "headId", "jobId", "poId", "poRef", "categorySiteId", "locationSiteId", "paymentMode", description, remarks, "createdBy", "updatedAt")
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, now())`,
        [e.voucherNo, books.get(bookKey(e.kind, e.bookSite)), e.date, e.type, e.amount, heads.get(headKey({ scope: e.scope, name: e.head })),
          e.jobCode ? jobs.get(e.jobCode) : null, poId, poId ? null : e.poNo, siteId(e.categorySite), siteId(e.locationSite), e.paymentMode, e.description, e.remarks, e.createdBy],
      )
    }
    await db.query(apply ? 'commit' : 'rollback')
    console.log(apply ? `Saved: ${fresh.length} entries added.` : 'Check passed. Nothing saved yet; run again with --apply to save.')
  } catch (error) {
    await db.query('rollback')
    throw error
  }
}

if (!['export', 'import'].includes(mode) || !file) {
  console.error('Usage: node scripts/copy-cash-books.mjs export|import <file.json> [--apply] [--tenant slug]')
  process.exit(1)
}
let db
try {
  db = await open()
  await (mode === 'export' ? exportBooks(db) : importBooks(db))
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
} finally {
  await db?.end()
}
