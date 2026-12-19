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
        const description = `Fund transfer ${t.transferNo} to ${site.siteCode}`
        const hoEntry = await tx.finCashEntry.create({
          data: {
            voucherNo: await nextHoVoucher(tx, date),
            bookId: (await hoBook(tx)).id,
            date, type: 'Debit', amount: t.amount,
            headId: await headId(tx, 'HO', SITE_FUND_HEAD),
            categorySiteId: await usualCategory(tx, t.toBook.hoSiteId),
            locationSiteId: t.toBook.hoSiteId ?? null,
            paymentMode: 'CASH', description, remarks: t.note || null, createdBy: actor || null,
          },
          select: { id: true, voucherNo: true },
        })
        const siteEntry = await tx.finCashEntry.create({
          data: {
            voucherNo: await nextSiteVoucher(tx, site.siteCode, date),
            bookId: t.toBookId,
            date, type: 'Credit', amount: t.amount,
            headId: await headId(tx, 'SITE', RECEIPT_HEAD, true),
            paymentMode: 'Cash', description: `From Head Office (${t.transferNo})`, remarks: t.note || null, createdBy: actor || null,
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
