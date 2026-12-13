/**
 * Moves the HO Petty Cash and Site Petty Cash books out of the shared
 * FinPettyCash table into the normalised cash-book tables:
 *
 *   FinCashBook   one HO book + one per site
 *   FinCashHead   account types / expense heads (with the Validation sheet codes)
 *   FinCashEntry  each movement, linked to book, head, Job Master, PO and, for HO,
 *                 the Category / Site it is tagged with (Master Setup › Sites;
 *                 tags with no matching site get one created, named as written).
 *
 *   node scripts/migrate-cash-books.mjs --dry-run   # report what would move, change nothing
 *   node scripts/migrate-cash-books.mjs             # migrate every tenant DB
 *
 * Per database, in one transaction: writes a JSON backup of the old rows to
 * backups/, copies every row (same voucher numbers, dates and creators),
 * checks the counts and the received/paid totals of each book match, and only
 * then deletes exactly the copied FinPettyCash rows. Any mismatch rolls back.
 * Re-runnable: a database with no HOBook / SiteCashBook rows left is skipped.
 */
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { PrismaClient } from '@prisma/client';

const fileEnv = fs.existsSync('.env')
  ? Object.fromEntries(fs.readFileSync('.env', 'utf8').split(/\r?\n/)
      .filter((l) => /^[A-Z_0-9]+=/.test(l))
      .map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^["']|["']$/g, '')]; }))
  : {};
const env = (k) => process.env[k] || fileEnv[k];
const dryRun = process.argv.includes('--dry-run');
const stripQuery = (url) => url.split('?')[0];
const mask = (url) => stripQuery(url).replace(/:\/\/[^@]*@/, '://***@');

const HO_BOOK_CODE = 'HO-BOOK';
const SITE_HEADS = [
  'Amount Received', 'Safety Theme Celebration', 'Travel Expenses', 'Advance', 'Treat', 'Food & Snacks', 'Fuel Expenses',
  'Room Rent', 'Medical Expenses', 'Repair & Maintenance', 'Miscellaneous', 'Puja Expenses',
  'Stationery Expenses', 'Site Purchase', 'Mobile/TV Recharge', 'Guest House & Maintenance',
  'Electricity Bill', 'Diesel',
];
const HO_HEADS = [
  'RECEIPT', 'PAYMENT', 'SITE FUND', 'ADVANCE', 'SALARY', 'SITE PURCHASE', 'FUEL EXPENSES',
  'ROOM RENT', 'FOOD & SNACKES', 'TRAVEL EXPENSES', 'MEDICAL EXPENSES', 'REPAIR & MAINTENANCE',
  'MISCELLANEOUS', 'PUJA EXPENSES', 'STATIONERY EXPENSES', 'TOOLS AND TACKLES',
  'MOBILE/TV RECHARGE', 'GUEST HOUSE AND MAINTENANCE', 'GROCERY', 'CYLINDER', 'ELECTRICITY BILL',
  'HIRING CHARGE', 'TREAT', 'GIFTS', 'PERSONAL', 'ASSET', 'SHUTDOWN PURPOSE', 'BALANCE',
];
const lc = (v) => String(v ?? '').trim().toLowerCase();
const r2 = (n) => Math.round(n * 100) / 100;

async function targets() {
  const out = new Map();
  const sa = env('SUPERADMIN_DATABASE_URL');
  if (sa) {
    const c = new pg.Client({ connectionString: stripQuery(sa) });
    await c.connect();
    const { rows } = await c.query('SELECT slug, "dbUrl" FROM "Tenant" ORDER BY slug');
    await c.end();
    for (const r of rows) if (r.dbUrl && !out.has(r.dbUrl)) out.set(r.dbUrl, r.slug);
  }
  const d = env('DATABASE_URL');
  if (d && !out.has(d)) out.set(d, '(DATABASE_URL)');
  return out;
}

async function migrate(url, slug) {
  const db = new PrismaClient({ datasources: { db: { url } } });
  try {
    const old = await db.finPettyCash.findMany({ where: { linkedType: { in: ['HOBook', 'SiteCashBook'] } }, orderBy: { id: 'asc' } });
    if (!old.length) { console.log(`  ${slug}: nothing to migrate`); return; }
    const ho = old.filter((r) => r.linkedType === 'HOBook');
    const site = old.filter((r) => r.linkedType === 'SiteCashBook');
    if (site.some((r) => !r.siteId)) throw new Error('A Site Petty Cash row has no site — fix it before migrating');
    console.log(`  ${slug}: ${ho.length} HO + ${site.length} site rows`);

    const [sites, jobs, pos] = await Promise.all([
      db.finSite.findMany({ select: { id: true, siteCode: true, name: true } }),
      db.finJob.findMany({ select: { id: true, jobCode: true } }),
      db.finPurchaseOrder.findMany({ select: { id: true, poNo: true } }),
    ]);
    const jobId = new Map(jobs.map((j) => [j.jobCode, j.id]));
    const poId = new Map(pos.map((p) => [lc(p.poNo), p.id]));
    const tags = [...new Set(ho.flatMap((r) => [r.costCenter, r.department]).map((v) => String(v ?? '').trim()).filter(Boolean))];
    const findSite = (v) => sites.find((s) => lc(s.siteCode) === lc(v) || lc(s.name) === lc(v));
    const newTags = tags.filter((t) => !findSite(t));
    const missingJobs = [...new Set(old.map((r) => r.jobCode).filter((c) => c && !jobId.has(c)))];
    console.log(`    HO tags matched to existing sites: ${tags.filter((t) => findSite(t)).join(', ') || 'none'}`);
    console.log(`    HO tags that become new sites: ${newTags.join(', ') || 'none'}`);
    if (missingJobs.length) console.log(`    job codes not in Job Master (kept in remarks): ${missingJobs.join(', ')}`);
    if (dryRun) return;

    const dir = path.resolve('backups');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `petty-cash-books-${slug.replace(/[^a-z0-9-]+/gi, '_')}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
    fs.writeFileSync(file, JSON.stringify(old, null, 1));
    console.log(`    backup: ${file}`);

    await db.$transaction(async (tx) => {
      // Heads master: the known lists in workbook order, then any other name in use.
      const heads = new Map();
      const addHead = async (scope, name, code, sortOrder) => {
        const key = `${scope}|${lc(name)}`;
        if (heads.has(key)) return;
        const found = await tx.finCashHead.findFirst({ where: { scope, name: { equals: name, mode: 'insensitive' } } });
        const row = found ?? await tx.finCashHead.create({ data: { scope, name, code, sortOrder, isReceipt: (scope === 'SITE' && name === 'Amount Received') || (scope === 'HO' && name === 'RECEIPT') } });
        heads.set(key, row.id);
      };
      for (const [i, n] of SITE_HEADS.entries()) await addHead('SITE', n, String(i + 1).padStart(2, '0'), i);
      for (const [i, n] of HO_HEADS.entries()) await addHead('HO', n, null, i);
      for (const r of site) await addHead('SITE', String(r.category || 'Miscellaneous').trim(), null, 999);
      for (const r of ho) await addHead('HO', String(r.category || 'MISCELLANEOUS').trim().toUpperCase(), null, 999);

      // HO Category / Site tags -> Master Setup sites (created when missing).
      const tagSite = new Map();
      for (const t of tags) {
        let s = findSite(t);
        if (!s) {
          const base = t.toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-|-$/g, '') || 'SITE';
          let code = base;
          for (let n = 2; await tx.finSite.findUnique({ where: { siteCode: code } }); n++) code = `${base}-${n}`;
          s = await tx.finSite.create({ data: { siteCode: code, name: t, status: 'Active' } });
          sites.push(s);
        }
        tagSite.set(lc(t), s.id);
      }

      // Books.
      const hoBook = ho.length ? await tx.finCashBook.upsert({ where: { code: HO_BOOK_CODE }, update: {}, create: { code: HO_BOOK_CODE, name: 'HO Petty Cash', kind: 'HO' } }) : null;
      const siteBook = new Map();
      for (const id of new Set(site.map((r) => r.siteId))) {
        const s = sites.find((x) => x.id === id);
        const b = await tx.finCashBook.findUnique({ where: { siteId: id } })
          ?? await tx.finCashBook.create({ data: { code: s.siteCode, name: `${s.name || s.siteCode} cash book`, kind: 'SITE', siteId: id } });
        siteBook.set(id, b.id);
      }

      const toEntry = (r, isHo) => {
        const ref = String(r.referenceNo ?? '').trim();
        const po = !ref || /^n\/?a$/i.test(ref) ? null : ref;
        const job = r.jobCode ? jobId.get(r.jobCode) ?? null : null;
        const lostJob = r.jobCode && !job ? `Job: ${r.jobCode}` : '';
        const head = isHo ? String(r.category || 'MISCELLANEOUS').trim().toUpperCase() : String(r.category || 'Miscellaneous').trim();
        return {
          voucherNo: r.voucherNo,
          bookId: isHo ? hoBook.id : siteBook.get(r.siteId),
          date: r.date, type: r.type, amount: r.amount,
          headId: heads.get(`${isHo ? 'HO' : 'SITE'}|${lc(head)}`),
          jobId: job,
          poId: po ? poId.get(lc(po)) ?? null : r.poId ?? null,
          poRef: po && !poId.has(lc(po)) ? po : null,
          categorySiteId: isHo && r.costCenter ? tagSite.get(lc(r.costCenter)) ?? null : null,
          locationSiteId: isHo && r.department ? tagSite.get(lc(r.department)) ?? null : null,
          paymentMode: r.paymentMode || (isHo ? 'CASH' : 'Cash'),
          description: r.description,
          remarks: [r.remarks, lostJob].filter(Boolean).join(' · ') || null,
          createdBy: r.authorizedBy || r.submittedBy || null,
          createdAt: r.createdAt,
        };
      };
      const rows = [...ho.map((r) => toEntry(r, true)), ...site.map((r) => toEntry(r, false))];
      if (rows.some((r) => !r.headId || !r.bookId)) throw new Error('A row could not be given a head or book');
      await tx.finCashEntry.createMany({ data: rows });

      // Verify every book: same entry count and same received / paid totals.
      const check = async (label, oldRows, where) => {
        const now = await tx.finCashEntry.groupBy({ by: ['type'], where: { ...where, voucherNo: { in: oldRows.map((r) => r.voucherNo) } }, _sum: { amount: true }, _count: true });
        for (const t of ['Credit', 'Debit']) {
          const want = oldRows.filter((r) => r.type === t);
          const got = now.find((g) => g.type === t);
          if ((got?._count ?? 0) !== want.length || r2(got?._sum.amount ?? 0) !== r2(want.reduce((s, r) => s + r.amount, 0))) {
            throw new Error(`${label} ${t}: expected ${want.length} rows / ${r2(want.reduce((s, r) => s + r.amount, 0))}, got ${got?._count ?? 0} / ${r2(got?._sum.amount ?? 0)}`);
          }
        }
        console.log(`    verified ${label}: ${oldRows.length} rows`);
      };
      if (ho.length) await check('HO book', ho, { bookId: hoBook.id });
      for (const [id, bookId] of siteBook) await check(`site ${sites.find((s) => s.id === id)?.siteCode} book`, site.filter((r) => r.siteId === id), { bookId });

      const del = await tx.finPettyCash.deleteMany({ where: { id: { in: old.map((r) => r.id) }, linkedType: { in: ['HOBook', 'SiteCashBook'] } } });
      if (del.count !== old.length) throw new Error(`Deleted ${del.count} old rows, expected ${old.length}`);
      console.log(`    removed ${del.count} old FinPettyCash rows`);
    }, { timeout: 120_000, maxWait: 20_000 });
    console.log(`  ${slug}: done`);
  } finally {
    await db.$disconnect();
  }
}

for (const [url, slug] of await targets()) {
  console.log(`${slug} (${mask(url)})`);
  try { await migrate(stripQuery(url), slug); } catch (e) { console.error(`  ${slug}: FAILED, nothing changed — ${e.message}`); process.exitCode = 1; }
}
