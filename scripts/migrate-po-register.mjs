// Moves entries of the old PO Register table (FinPO) into Purchase Orders
// (FinPurchaseOrder + FinPOItem), which the PO Register screen now shows.
//
//   node scripts/migrate-po-register.mjs            # dry run: report only
//   node scripts/migrate-po-register.mjs --apply    # copy, then delete each copied entry
//
// Per tenant DB, set DATABASE_URL. Rules:
//  - site: matched by site code or name against the entry's project / short name
//  - job:  the entry's job if it belongs to that site, else the site's only job
//  - an entry that matches neither is reported and left where it is
//  - a PO number already used by a Purchase Order gets the next PO number; the old
//    number is kept in the description
//  - received quantities are not copied: in Purchase Orders they come from GRNs only
import { createRequire } from 'module'
const require = createRequire(import.meta.url)
require('dotenv').config()
const { PrismaClient } = require('@prisma/client')

const apply = process.argv.includes('--apply')
const db = new PrismaClient()
const round2 = n => Math.round(n * 100) / 100
const norm = s => String(s || '').trim().toLowerCase()

async function nextPoNo() {
  const prefix = `PO-${new Date().getFullYear()}-`
  const rows = await db.finPurchaseOrder.findMany({ where: { poNo: { startsWith: prefix } }, select: { poNo: true } })
  const max = Math.max(0, ...rows.map(r => parseInt(r.poNo.slice(prefix.length), 10) || 0))
  return `${prefix}${String(max + 1).padStart(3, '0')}`
}

const STATUS = { Open: 'Approved', 'Partially Received': 'Approved', Overdue: 'Approved', Completed: 'Closed' }

const entries = await db.finPO.findMany({ orderBy: { id: 'asc' } })
const sites = await db.finSite.findMany({ select: { id: true, siteCode: true, name: true } })
const jobs = await db.finJob.findMany({ select: { jobCode: true, siteId: true } })
console.log(`${apply ? 'APPLY' : 'DRY RUN'} — ${entries.length} register entr${entries.length === 1 ? 'y' : 'ies'}\n`)

let moved = 0, left = 0
for (const e of entries) {
  const keys = [e.projectShort, e.project].map(norm).filter(Boolean)
  const site = sites.find(s => keys.includes(norm(s.siteCode)))
    || sites.find(s => keys.some(k => norm(s.name).includes(k) || k.includes(norm(s.name))))
  const siteJobs = site ? jobs.filter(j => j.siteId === site.id) : []
  const job = (e.jobCode && siteJobs.find(j => j.jobCode === e.jobCode)) || (siteJobs.length === 1 ? siteJobs[0] : null)
  const problem = !site ? `no site matches "${e.projectShort || e.project}"`
    : !job ? `site ${site.siteCode} has ${siteJobs.length} jobs and the entry names none of them`
    : null
  const label = `${e.poNo} · ${e.vendor} · ${e.projectShort} · ₹${e.totalValue}`
  if (problem) { console.log(`LEAVE  ${label}\n       ${problem}`); left++; continue }

  const taken = await db.finPurchaseOrder.findUnique({ where: { poNo: e.poNo }, select: { id: true } })
  const poNo = taken ? await nextPoNo() : e.poNo
  const lines = (Array.isArray(e.lineItems) ? e.lineItems : []).filter(l => l && Number(l.qtyOrdered) > 0)
  const received = lines.filter(l => Number(l.qtyReceived) > 0).map(l => `${l.itemDesc}: ${l.qtyReceived}`)
  const subtotal = round2(lines.reduce((s, l) => s + Number(l.qtyOrdered) * Number(l.unitPrice || 0), 0))
  console.log(`MOVE   ${label}\n       → ${poNo}${taken ? ` (${e.poNo} is taken)` : ''}, ${site.siteCode}, ${job.jobCode}, ${lines.length} line(s), status ${STATUS[e.status] || 'Approved'}`
    + (received.length ? `\n       received per the old register (record as GRNs if real): ${received.join('; ')}` : ''))
  if (!apply) continue

  await db.$transaction(async tx => {
    await tx.finPurchaseOrder.create({
      data: {
        poNo, vendorId: 'NA', vendorName: e.vendor, siteId: site.id, jobCode: job.jobCode,
        date: e.poIssueDate, orderCompletionDate: e.requiredDate, billTo: e.deliveryAddress || null,
        descriptionOfWork: `From PO Register${taken ? ` (was ${e.poNo})` : ''}`,
        status: STATUS[e.status] || 'Approved',
        subtotal, taxAmount: 0, totalAmount: lines.length ? subtotal : e.totalValue,
        items: { create: lines.map(l => ({ description: String(l.itemDesc), unitOfMeasure: String(l.unit || 'Nos'), quantity: Number(l.qtyOrdered), unitRate: Number(l.unitPrice || 0), taxPercent: 0, total: round2(Number(l.qtyOrdered) * Number(l.unitPrice || 0)) })) },
      },
    })
    await tx.finPO.delete({ where: { id: e.id } })
  })
  moved++
}
console.log(`\n${apply ? `moved ${moved}` : 'nothing changed'}; ${left} left in the old table`)
await db.$disconnect()
