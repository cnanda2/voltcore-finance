// Sync prisma/schema.prisma to every tenant DB, then make sure each has the
// finance setup accounts that approvals depend on (currently: 1007 Input GST).
//
//   node scripts/push-schema-all-tenants.mjs            # push + seed accounts
//   node scripts/push-schema-all-tenants.mjs --dry-run  # list tenant DBs only
//
// Reads SUPERADMIN_DATABASE_URL / DATABASE_URL from the environment or .env.
// `prisma db push` runs WITHOUT --accept-data-loss: a push that would drop a
// column or table with data stops for that tenant and is reported, so nothing
// is silently destroyed. Re-runnable: the account step only inserts when the
// code is missing.
import pg from 'pg';
import fs from 'fs';
import { spawnSync } from 'child_process';

const fileEnv = fs.existsSync('.env')
  ? Object.fromEntries(fs.readFileSync('.env', 'utf8').split(/\r?\n/)
      .filter((l) => /^[A-Z_0-9]+=/.test(l))
      .map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^["']|["']$/g, '')]; }))
  : {};
const env = (k) => process.env[k] || fileEnv[k];

const stripQuery = (url) => url.split('?')[0];
const mask = (url) => stripQuery(url).replace(/:\/\/[^@]*@/, '://***@');
const dryRun = process.argv.includes('--dry-run');

const saUrl = env('SUPERADMIN_DATABASE_URL');
if (!saUrl) { console.error('Set SUPERADMIN_DATABASE_URL (see your .env)'); process.exit(1); }

const sa = new pg.Client({ connectionString: stripQuery(saUrl) });
await sa.connect();
const { rows } = await sa.query('SELECT slug, "dbUrl" FROM "Tenant" ORDER BY slug');
await sa.end();

// One entry per distinct DB (several tenants may share one).
const targets = new Map();
for (const r of rows) if (r.dbUrl && !targets.has(r.dbUrl)) targets.set(r.dbUrl, r.slug);
const defaultUrl = env('DATABASE_URL');
if (defaultUrl && !targets.has(defaultUrl)) targets.set(defaultUrl, '(DATABASE_URL)');

// Accounts that must exist in every tenant's chart of accounts.
const REQUIRED_ACCOUNTS = [
  { accountCode: '1007', name: 'Input GST', group: 'Assets', type: 'Asset', parentCode: '1000', taxApplicable: true, description: 'GST input tax credit receivable' },
];

async function ensureAccounts(url) {
  const db = new pg.Client({ connectionString: stripQuery(url) });
  await db.connect();
  try {
    for (const a of REQUIRED_ACCOUNTS) {
      const exists = await db.query('SELECT 1 FROM "FinAccount" WHERE "accountCode" = $1', [a.accountCode]);
      if (exists.rowCount) { console.log(`    = ${a.accountCode} ${a.name} already present`); continue; }
      const parent = await db.query('SELECT id FROM "FinAccount" WHERE "accountCode" = $1', [a.parentCode]);
      const parentId = parent.rows[0]?.id;
      // No parent means this tenant's chart of accounts hasn't been set up yet —
      // leave it alone rather than plant a lone account in an empty COA.
      if (!parentId) { console.log(`    - ${a.accountCode} ${a.name} skipped: no ${a.parentCode} account (COA not set up)`); continue; }
      const sort = await db.query('SELECT COALESCE(MAX("sortOrder"), -1) + 1 AS n FROM "FinAccount" WHERE "parentId" IS NOT DISTINCT FROM $1', [parentId]);
      await db.query(
        `INSERT INTO "FinAccount" ("accountCode", name, "group", type, "parentId", "sortOrder", "taxApplicable", "isActive", description, "createdAt", "updatedAt")
         VALUES ($1, $2, $3, $4, $5, $6, $7, true, $8, now(), now())`,
        [a.accountCode, a.name, a.group, a.type, parentId, sort.rows[0].n, a.taxApplicable, a.description],
      );
      console.log(`    + ${a.accountCode} ${a.name} created`);
    }
  } finally {
    await db.end();
  }
}

let failed = 0;
for (const [url, slug] of targets) {
  console.log(`\n▶ ${slug}: ${mask(url)}`);
  if (dryRun) continue;
  // Fixed command string (no user input) — shell is only needed so Windows can resolve npx.cmd.
  const push = spawnSync('npx prisma db push --skip-generate', {
    env: { ...process.env, DATABASE_URL: url },
    encoding: 'utf8',
    shell: true,
  });
  const out = `${push.stdout || ''}${push.stderr || ''}`;
  const tail = out.split(/\r?\n/).filter((l) => l.trim() && !/Environment variables loaded|pris\.ly|Tip:/.test(l)).slice(-4);
  tail.forEach((l) => console.log(`    ${l.replace(/:\/\/[^@\s]*@/g, '://***@')}`));
  if (push.status !== 0) { failed++; console.log('    ✗ schema push failed — accounts step skipped'); continue; }
  try { await ensureAccounts(url); }
  catch (e) { failed++; console.log(`    ✗ accounts: ${e.message}`); }
}
console.log(failed ? `\nDone with ${failed} failure(s).` : '\nDone.');
process.exit(failed ? 1 : 0);
