/**
 * Seeds the HO Petty Cash book (FinPettyCash rows tagged linkedType = HOBook)
 * from the "Ho Expenses Personal 24-25 (All Month)" workbook.
 *
 *   node scripts/seed-ho-petty-cash.mjs --sheet August-2024 --replace
 *   node scripts/seed-ho-petty-cash.mjs --all --replace
 *
 * Reads DATABASE_URL from the environment or .env. Re-running with --replace
 * clears the HO Book first; without it, a month already in the book is left
 * untouched so a second run cannot double the entries.
 */
import fs from 'node:fs';
import path from 'node:path';
import XLSX from 'xlsx';
import { Client } from 'pg';

// RETIRED: HO Petty Cash now lives in FinCashEntry (see scripts/migrate-cash-books.mjs).
// This script wrote the old FinPettyCash HOBook rows, which nothing reads any more.
console.error('seed-ho-petty-cash.mjs is retired: use HO Petty Cash > Import instead.');
process.exit(1);

const DEFAULT_FILE = 'C:/work/projects/fnancialappdata/Ho Expenses Personal 24-25 (All Month).xlsx';
const HO_BOOK = 'HOBook';

function loadEnv() {
  const envPath = path.resolve(process.cwd(), '.env');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    if (process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

function parseArgs(argv) {
  const args = { file: DEFAULT_FILE, sheet: 'August-2024', all: false, replace: false, force: false, db: '' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--all') args.all = true;
    else if (a === '--replace') args.replace = true;
    else if (a === '--force') args.force = true;
    else if (a === '--file') args.file = argv[++i];
    else if (a === '--sheet') args.sheet = argv[++i];
    else if (a === '--db') args.db = argv[++i];
  }
  return args;
}

const norm = (v) => String(v ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const clean = (v) => String(v ?? '').trim();
const amount = (v) => {
  const n = Number(String(v ?? '').replace(/[₹,\s]/g, ''));
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 0;
};
const toIsoDate = (v) => {
  if (typeof v === 'number' && Number.isFinite(v)) {
    const p = XLSX.SSF.parse_date_code(v);
    return p ? `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}` : null;
  }
  const s = clean(v);
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = s.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2}|\d{4})$/);
  if (m) return `${m[3].length === 2 ? `20${m[3]}` : m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return null;
};

const ALIASES = {
  slNo: ['slno', 'sl', 'serialno', 'sno', 'srno'],
  date: ['date', 'entrydate', 'voucherdate'],
  category: ['category', 'group', 'sitecategory', 'unit'],
  site: ['site', 'sitecode', 'siteplace'],
  accountType: ['accounttype', 'head', 'expensehead', 'accounthead', 'type', 'account'],
  mode: ['mode', 'paymentmode', 'payment'],
  description: ['description', 'particulars', 'narration', 'details'],
  debit: ['debit', 'dr', 'spent', 'paid', 'payment', 'expense'],
  credit: ['credit', 'cr', 'received', 'receipt', 'income'],
  remarks: ['remarks', 'remark', 'note', 'notes'],
};

function sheetRows(wb, name) {
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: true, defval: '' });
  const h = rows.slice(0, 15).findIndex(r =>
    r.some(c => norm(c) === 'date') && r.some(c => [...ALIASES.debit, ...ALIASES.credit].includes(norm(c))));
  if (h < 0) return null;
  const headers = rows[h].map(c => clean(c));
  const col = (key) => headers.findIndex(hh => ALIASES[key].includes(norm(hh)));
  const idx = { date: col('date'), category: col('category'), site: col('site'), accountType: col('accountType'), mode: col('mode'), description: col('description'), debit: col('debit'), credit: col('credit'), remarks: col('remarks') };
  const body = [];
  for (let i = h + 1; i < rows.length; i++) {
    const r = rows[i];
    const debit = idx.debit >= 0 ? amount(r[idx.debit]) : 0;
    const credit = idx.credit >= 0 ? amount(r[idx.credit]) : 0;
    if (!debit && !credit) continue;
    const get = (key) => (idx[key] >= 0 ? clean(r[idx[key]]) : '');
    body.push({
      date: toIsoDate(idx.date >= 0 ? r[idx.date] : ''),
      category: get('category') || 'HO',
      site: get('site') || 'OFFICE',
      accountType: (get('accountType') || '').toUpperCase(),
      mode: (get('mode') || 'CASH').toUpperCase(),
      description: get('description') || '(no description)',
      debit,
      credit,
      remarks: get('remarks') || null,
    });
  }
  return { name, rows: body };
}

async function main() {
  loadEnv();
  const args = parseArgs(process.argv.slice(2));
  if (!fs.existsSync(args.file)) throw new Error(`Workbook not found: ${args.file}`);

  const wb = XLSX.readFile(args.file);
  const detected = wb.SheetNames.map(n => sheetRows(wb, n)).filter(Boolean);
  if (!detected.length) throw new Error('No month sheet with a Date and Debit/Credit header was found');

  const wanted = args.all ? detected : detected.filter(s => norm(s.name) === norm(args.sheet));
  if (!wanted.length) {
    throw new Error(`Sheet "${args.sheet}" not found. Month sheets are: ${detected.map(s => s.name).join(', ')}`);
  }

  const entries = wanted.flatMap(s => s.rows).sort((a, b) => String(a.date).localeCompare(String(b.date)));
  if (!entries.length) throw new Error('The chosen sheet has no rows with a Debit or Credit amount');

  const dbUrl = args.db || process.env.DATABASE_URL;
  if (!dbUrl) throw new Error('DATABASE_URL is not set (use --db or a .env file)');
  const db = new Client({ connectionString: dbUrl });
  await db.connect();

  try {
    const from = entries[0].date, to = entries[entries.length - 1].date;
    const existing = await db.query(
      `select count(*)::int as n from "FinPettyCash" where "linkedType" = $1 and "date" between $2::date and $3::date`,
      [HO_BOOK, from, to],
    );
    if (existing.rows[0].n > 0 && !args.replace && !args.force) {
      console.log(`HO Book already has ${existing.rows[0].n} entries between ${from} and ${to}. Use --replace to reset them.`);
      return;
    }

    await db.query('begin');
    if (args.replace) {
      const del = await db.query(`delete from "FinPettyCash" where "linkedType" = $1`, [HO_BOOK]);
      console.log(`Cleared ${del.rowCount} existing HO Book entries.`);
    }

    const seq = new Map();
    const maxRows = await db.query(
      `select "voucherNo" from "FinPettyCash" where "voucherNo" like 'HPC/%'`,
    );
    for (const row of maxRows.rows) {
      const m = String(row.voucherNo).match(/^HPC\/(\d{4})\/(\d+)$/);
      if (!m) continue;
      seq.set(Number(m[1]), Math.max(seq.get(Number(m[1])) ?? 0, Number(m[2])));
    }

    let inserted = 0;
    for (const e of entries) {
      const year = Number(String(e.date).slice(0, 4));
      const next = (seq.get(year) ?? 0) + 1;
      seq.set(year, next);
      const voucherNo = `HPC/${year}/${String(next).padStart(5, '0')}`;
      const type = e.credit > 0 ? 'Credit' : 'Debit';
      const value = e.credit > 0 ? e.credit : e.debit;
      await db.query(
        `insert into "FinPettyCash"
          ("voucherNo","date","description","amount","type","category","costCenter","department","paymentMode","remarks","linkedType","approvalStatus","authorizedBy","submittedBy","balance","createdAt","updatedAt")
         values ($1,$2::date,$3,$4,$5,$6,$7,$8,$9,$10,$11,'Recorded',$12,$12,0,now(),now())`,
        [voucherNo, e.date, e.description, value, type, e.accountType || 'MISCELLANEOUS', e.category, e.site, e.mode, e.remarks, HO_BOOK, 'seed-ho-petty-cash'],
      );
      inserted++;
    }
    await db.query('commit');

    const totalIn = entries.filter(e => e.credit > 0).reduce((t, e) => t + e.credit, 0);
    const totalOut = entries.filter(e => e.debit > 0).reduce((t, e) => t + e.debit, 0);
    console.log(`Seeded ${inserted} HO petty cash entries for ${wanted.map(s => s.name).join(', ')} (${from} → ${to}).`);
    console.log(`Received ₹${totalIn.toLocaleString('en-IN')} · Paid ₹${totalOut.toLocaleString('en-IN')} · Closing ₹${(totalIn - totalOut).toLocaleString('en-IN')}`);
  } catch (err) {
    await db.query('rollback').catch(() => {});
    throw err;
  } finally {
    await db.end();
  }
}

main().catch((e) => { console.error('Seed failed:', e.message); process.exit(1); });
