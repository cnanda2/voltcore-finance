// Point a company's login at another database on the same Postgres server.
// Only the database name in Tenant.dbUrl changes; host and credentials stay.
//
//   node scripts/switch-tenant-db.mjs                          # show where each company points
//   node scripts/switch-tenant-db.mjs voltcore_erp erp_mockdemo   # demo data
//   node scripts/switch-tenant-db.mjs erp_mockdemo voltcore_erp   # back to the main DB
//   ... --tenant <slug>                                        # another company (default voltcore)
//
// Users must log out and in afterwards: the URL is copied into the
// erp_tenant_db cookie at login.
import fs from 'node:fs'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { PrismaClient } = require('../node_modules/@prisma/superadmin-client')

if (!process.env.SUPERADMIN_DATABASE_URL && fs.existsSync('.env')) {
  const line = fs.readFileSync('.env', 'utf8').split(/\r?\n/).find(l => l.startsWith('SUPERADMIN_DATABASE_URL='))
  if (line) process.env.SUPERADMIN_DATABASE_URL = line.slice(line.indexOf('=') + 1).trim().replace(/^["']|["']$/g, '')
}

const args = process.argv.slice(2)
const slug = args.includes('--tenant') ? args[args.indexOf('--tenant') + 1] : 'voltcore'
const [from, to] = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--tenant')
const mask = u => u.replace(/\/\/([^:]+):[^@]+@/, '//$1:***@')
const dbName = u => u.split('?')[0].split('/').pop()

const sa = new PrismaClient()
try {
  if (!from) {
    for (const t of await sa.tenant.findMany({ select: { slug: true, dbUrl: true, updatedAt: true } })) {
      console.log(`${t.slug.padEnd(12)} -> ${dbName(t.dbUrl)}   (changed ${t.updatedAt.toISOString()})`)
    }
  } else {
    if (!to || !/^\w+$/.test(from) || !/^\w+$/.test(to)) throw new Error('Usage: node scripts/switch-tenant-db.mjs <fromDb> <toDb> [--tenant slug]')
    const t = await sa.tenant.findUnique({ where: { slug }, select: { id: true, dbUrl: true } })
    if (!t) throw new Error(`Company "${slug}" not found`)
    const re = new RegExp(`/${from}(\\?|$)`)
    if (!re.test(t.dbUrl)) throw new Error(`${slug} is not on ${from}; it points to ${dbName(t.dbUrl)}`)
    const next = t.dbUrl.replace(re, `/${to}$1`)
    await sa.tenant.update({ where: { id: t.id }, data: { dbUrl: next } })
    console.log('before:', mask(t.dbUrl))
    console.log('after: ', mask(next))
    console.log('Log out and log in again to see the change.')
  }
} catch (e) {
  console.error('ERR', e.message)
  process.exitCode = 1
} finally {
  await sa.$disconnect()
}
