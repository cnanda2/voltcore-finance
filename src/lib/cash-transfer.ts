/**
 * Fund allocation from HO to a site cash book (FinCashTransfer).
 *
 *   Pending   HO has allocated; neither book moves. The site sees it as "in transit".
 *   Accepted  the site's Site Manager accepted: one HO Debit (SITE FUND) and one
 *             site Credit (Amount Received) are created in the same transaction.
 *   Rejected  the site refused, with a reason. Nothing was posted, so nothing to undo.
 *   Cancelled HO withdrew it while it was still Pending.
 *
 * Entries created by a transfer are locked in the HO and site routes: change the
 * transfer instead of editing one side of it.
 */

import type { NextRequest } from 'next/server'
import { nextPrefixedCode } from './auto-number'
import { hasAllSitesPermission, isTenantAdmin } from './fin-rbac'
import { hoBook, headId } from './cash-book'
import { RECEIPT_HEAD } from './site-petty-cash'
import { emitNotification, inr } from './notification-bus'

export const PENDING = 'Pending'
export const ACCEPTED = 'Accepted'
export const REJECTED = 'Rejected'
export const CANCELLED = 'Cancelled'
export const TRANSFER_STATUSES = [PENDING, ACCEPTED, REJECTED, CANCELLED] as const

export const SITE_FUND_HEAD = 'SITE FUND'

/** HO petty cash is managed by Finance/Director (all-sites create or edit) and tenant admins; site roles have no write access. */
export async function canWriteHo(pdb: any, request: NextRequest, actor: string): Promise<boolean> {
  if (isTenantAdmin(request)) return true
  if (!actor) return false
  const [create, edit] = await Promise.all([
    hasAllSitesPermission(pdb, actor, 'PETTYCASH_CREATE'),
    hasAllSitesPermission(pdb, actor, 'PETTYCASH_EDIT'),
  ])
  return create || edit
}

export const transferPrefix = (d: Date) => `FT/${d.getFullYear()}/`
export const hoVoucherPrefix = (d: Date) => `HPC/${d.getFullYear()}/`
export const siteVoucherPrefix = (siteCode: string, d: Date) => `SPC/${siteCode}/${d.getFullYear()}/`

export const nextTransferNo = (db: any, d: Date) => nextPrefixedCode(db, 'finCashTransfer', 'transferNo', transferPrefix(d), 4)
export const nextHoVoucher = (db: any, d: Date) => nextPrefixedCode(db, 'finCashEntry', 'voucherNo', hoVoucherPrefix(d), 5)
export const nextSiteVoucher = (db: any, siteCode: string, d: Date) => nextPrefixedCode(db, 'finCashEntry', 'voucherNo', siteVoucherPrefix(siteCode, d), 4)

/** Message shown when someone tries to edit or delete one side of a transfer. */
export const lockedMessage = (transferNo: string) =>
  `This entry was posted by fund transfer ${transferNo} and cannot be changed here — cancel or reverse the transfer instead`

/** The transfer that posted an entry read with ENTRY_INCLUDE (src/lib/cash-book.ts), if any. */
export const transferNoOf = (e: any): string | null => e?.transferHo?.transferNo ?? e?.transferSite?.transferNo ?? null

export const TRANSFER_INCLUDE = {
  toBook: { select: { id: true, code: true, name: true, siteId: true, hoSiteId: true, site: { select: { id: true, siteCode: true, name: true } }, hoSite: { select: { siteCode: true, name: true } } } },
  hoEntry: { select: { voucherNo: true } },
  siteEntry: { select: { voucherNo: true } },
} as const

export function flattenTransfer(t: any) {
  return {
    id: t.id,
    transferNo: t.transferNo,
    date: t.date,
    amount: t.amount,
    paymentMode: t.paymentMode ?? 'CASH',
    status: t.status,
    note: t.note,
    createdBy: t.createdBy,
    decidedBy: t.decidedBy,
    decidedAt: t.decidedAt,
    rejectReason: t.rejectReason,
    createdAt: t.createdAt,
    bookId: t.toBookId,
    bookName: t.toBook?.name ?? '',
    siteId: t.toBook?.site?.id ?? null,
    siteCode: t.toBook?.site?.siteCode ?? null,
    siteName: t.toBook?.site?.name ?? null,
    hoSite: t.toBook?.hoSite?.name ?? null,
    hoVoucherNo: t.hoEntry?.voucherNo ?? null,
    siteVoucherNo: t.siteEntry?.voucherNo ?? null,
  }
}

/**
 * The HO Category earlier SITE FUND entries used with this Site tag (GAP was
 * booked under ADITYA ALUMINIUM LAPANGA), so new transfers group with the history.
 */
async function usualCategory(db: any, hoSiteId: number | null): Promise<number | null> {
  if (!hoSiteId) return null
  const rows = await db.finCashEntry.groupBy({
    by: ['categorySiteId'],
    where: { locationSiteId: hoSiteId, head: { scope: 'HO', name: SITE_FUND_HEAD }, categorySiteId: { not: null } },
    _count: { _all: true },
  })
  rows.sort((a: any, b: any) => b._count._all - a._count._all)
  return rows[0]?.categorySiteId ?? hoSiteId
}

/** HO modes are upper case (CASH, CHEQUE, ONLINE); site books use Cash, Cheque, UPI, NEFT, RTGS. */
const siteMode = (m: string) => {
  const u = String(m || 'CASH').toUpperCase()
  return ['UPI', 'NEFT', 'RTGS'].includes(u) ? u : u.charAt(0) + u.slice(1).toLowerCase()
}

const BOOK_PICK = { id: true, code: true, name: true, site: { select: { siteCode: true, name: true } } } as const

async function bookForTag(db: any, tagSiteId: number) {
  const byTag = await db.finCashBook.findFirst({ where: { kind: 'SITE', status: 'Active', hoSiteId: tagSiteId }, select: BOOK_PICK })
  return byTag ?? db.finCashBook.findFirst({ where: { kind: 'SITE', status: 'Active', siteId: tagSiteId }, select: BOOK_PICK })
}

/**
 * The site cash book an HO SITE FUND entry is meant for, from its HO tags:
 * the Site tag (GAP → GAP book, BALCO → SITE-004 book via hoSiteId); with no
 * Site tag, the Category, then the Site that Category's SITE FUND entries
 * always went to (ADITYA ALUMINIUM LAPANGA → GAP). null = no site book, so the
 * entry stays an ordinary HO payment (HILTI, ATMASTCO, ... until they get books).
 */
export async function siteBookForHoTags(db: any, tags: { locationSiteId: number | null; categorySiteId: number | null }) {
  if (tags.locationSiteId) return bookForTag(db, tags.locationSiteId)
  if (!tags.categorySiteId) return null
  const own = await bookForTag(db, tags.categorySiteId)
  if (own) return own
  const sites = await db.finCashEntry.groupBy({
    by: ['locationSiteId'],
    where: { categorySiteId: tags.categorySiteId, head: { scope: 'HO', name: SITE_FUND_HEAD }, locationSiteId: { not: null } },
  })
  return sites.length === 1 ? bookForTag(db, sites[0].locationSiteId) : null
}

/** A Pending allocation to a site book; tells the site's Site Manager. Nothing is posted until they accept. */
export async function createTransfer(pdb: any, input: { bookId: number; date: Date; amount: number; paymentMode?: string; note?: string | null; actor: string }) {
  // An allocation nobody can accept would sit in transit for ever.
  const book = await pdb.finCashBook.findUnique({ where: { id: input.bookId }, select: { code: true, site: { select: { siteCode: true } } } })
  const siteCode = book?.site?.siteCode ?? book?.code ?? null
  if (!decidersFor(await siteManagersBySite(pdb), siteCode, input.actor).length) {
    throw new TransferError(`${siteCode} has no Site Manager (other than you) who could accept this — assign one in Finance Access Control first`)
  }
  let created: any = null
  for (let attempt = 0; attempt < 4 && !created; attempt++) {
    try {
      created = await pdb.finCashTransfer.create({
        data: {
          transferNo: await nextTransferNo(pdb, input.date), date: input.date, amount: input.amount,
          paymentMode: String(input.paymentMode || 'CASH').toUpperCase(), toBookId: input.bookId, status: PENDING,
          note: input.note || null, createdBy: input.actor || null,
        },
        include: TRANSFER_INCLUDE,
      })
    } catch (e: any) {
      if (e?.code !== 'P2002') throw e
    }
  }
  if (!created) throw new TransferError('Could not allocate a transfer number — try again', 409)
  const t = flattenTransfer(created)
  await emitNotification(pdb, {
    entityType: 'FinCashTransfer', entityId: String(t.id),
    title: `Fund allocation ${t.transferNo}`,
    message: `Head Office has allocated ${inr(t.amount)} to your Site Petty Cash Account. Do you want to Accept or Reject this amount?`,
    type: 'warning', priority: 'P1', siteCode: t.siteCode, amount: t.amount, link: 'fin-petty-cash-site', actorEmail: input.actor,
    recipients: [`role:SITE_MGR:site:${t.siteCode}`],
  })
  return t
}

/**
 * Who can accept each site's allocations: active SITE_MGR holders for that site,
 * plus all-sites Site Managers. Used to refuse allocations nobody could accept
 * and to show HO whom a pending one is waiting for.
 */
export async function siteManagersBySite(db: any): Promise<{ bySite: Map<string, string[]>; allSites: string[] }> {
  const rows = await db.finUserRole.findMany({
    where: { isActive: true, role: { code: 'SITE_MGR', isActive: true } },
    select: { userEmail: true, siteCode: true },
  })
  const bySite = new Map<string, string[]>()
  const allSites: string[] = []
  for (const r of rows) {
    const email = String(r.userEmail).toLowerCase()
    if (!r.siteCode) { if (!allSites.includes(email)) allSites.push(email); continue }
    const list = bySite.get(r.siteCode) ?? []
    if (!list.includes(email)) list.push(email)
    bySite.set(r.siteCode, list)
  }
  return { bySite, allSites }
}

/** The people who may decide an allocation to this site — never the person who made it. */
export function decidersFor(m: { bySite: Map<string, string[]>; allSites: string[] }, siteCode: string | null, createdBy?: string | null) {
  const me = String(createdBy ?? '').toLowerCase()
  return [...new Set([...(siteCode ? m.bySite.get(siteCode) ?? [] : []), ...m.allSites])].filter(e => e !== me)
}

export class TransferError extends Error {
  constructor(message: string, public status = 400) { super(message) }
}

/**
 * Accepts a Pending transfer: claims it (so a second click finds it decided),
 * then posts both entries and links them, all in one transaction. The entries
 * are dated the day of acceptance — that is when the site has the cash.
 */
export async function acceptTransfer(pdb: any, id: number, actor: string) {
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      return await pdb.$transaction(async (tx: any) => {
        const now = new Date()
        const claimed = await tx.finCashTransfer.updateMany({
          where: { id, status: PENDING },
          data: { status: ACCEPTED, decidedBy: actor || null, decidedAt: now },
        })
        if (claimed.count !== 1) throw new TransferError('This allocation was already accepted, rejected or cancelled', 409)
        const t = await tx.finCashTransfer.findUnique({ where: { id }, include: TRANSFER_INCLUDE })
        const site = t.toBook.site
        if (!site) throw new TransferError('This cash book is not linked to a site')
        // The server's calendar day (IST in production): toISOString would give the UTC day, a day early before 05:30.
        const date = new Date(now.toLocaleDateString('en-CA'))
        const description = `Fund transfer ${t.transferNo} to ${site.siteCode}${t.note ? ` — ${t.note}` : ''}`.slice(0, 200)
        const hoEntry = await tx.finCashEntry.create({
          data: {
            voucherNo: await nextHoVoucher(tx, date),
            bookId: (await hoBook(tx)).id,
            date, type: 'Debit', amount: t.amount,
            headId: await headId(tx, 'HO', SITE_FUND_HEAD),
            categorySiteId: await usualCategory(tx, t.toBook.hoSiteId),
            locationSiteId: t.toBook.hoSiteId ?? null,
            paymentMode: t.paymentMode || 'CASH', description, remarks: t.note || null, createdBy: actor || null,
          },
          select: { id: true, voucherNo: true },
        })
        const siteEntry = await tx.finCashEntry.create({
          data: {
            voucherNo: await nextSiteVoucher(tx, site.siteCode, date),
            bookId: t.toBookId,
            date, type: 'Credit', amount: t.amount,
            headId: await headId(tx, 'SITE', RECEIPT_HEAD, true),
            paymentMode: siteMode(t.paymentMode), description: `From Head Office (${t.transferNo})`, remarks: t.note || null, createdBy: actor || null,
          },
          select: { id: true, voucherNo: true },
        })
        const done = await tx.finCashTransfer.update({
          where: { id },
          data: { hoEntryId: hoEntry.id, siteEntryId: siteEntry.id },
          include: TRANSFER_INCLUDE,
        })
        return flattenTransfer(done)
      })
    } catch (e: any) {
      // Two saves took the same voucher number: the whole transaction rolled back, so try again.
      if (e?.code !== 'P2002') throw e
    }
  }
  throw new TransferError('Could not allocate a voucher number — try again', 409)
}
