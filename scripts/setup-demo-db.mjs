// Creates a separate demo database (default erp_mockdemo) on the same server as
// DATABASE_URL and fills it with mock data. Existing databases are not touched.
//   node scripts/setup-demo-db.mjs [name_ending_in_mockdemo]
import { execSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const name = process.argv[2] || 'erp_mockdemo'
if (!/^[a-z0-9_]*mockdemo$/.test(name)) throw new Error('The database name must end in "mockdemo"')

const line = readFileSync('.env', 'utf8').split(/\r?\n/).find(l => l.startsWith('DATABASE_URL='))
const url = new URL(line.slice('DATABASE_URL='.length).trim().replace(/^["']|["']$/g, ''))
url.pathname = `/${name}`
const env = { ...process.env, DATABASE_URL: url.toString() }
const run = cmd => execSync(cmd, { stdio: 'inherit', env })

// No --accept-data-loss: an existing database with other contents makes this stop.
run('npx prisma db push --skip-generate')

const { PrismaClient } = await import('@prisma/client')
const db = new PrismaClient({ datasourceUrl: url.toString() })
const used = await db.finSite.count()
await db.$disconnect()
if (used) throw new Error(`${name} already has data. Drop it first, or pass another name.`)

run('npx tsx prisma/seed.ts')
run('npx tsx scripts/seed-fin-rbac.ts')
run('npx tsx scripts/seed-fin-notification-templates.ts')
run('npx tsx scripts/seed-demo-data.ts')
console.log(`\nDemo database ready: ${name}`)
