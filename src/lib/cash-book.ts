/**
 * Cash books (HO Petty Cash and each site's Site Petty Cash), normalised:
 *
 *   FinCashBook   one HO book + one book per site (linked to FinSite)
 *   FinCashHead   account types / expense heads, per scope (HO | SITE)
 *   FinCashEntry  one movement, linked to its book, head, job (FinJob),
 *                 PO (FinPurchaseOrder) and, for HO, the Category and Site
 *                 it is tagged with (both FinSite rows from Master Setup).
 *
 * The running balance is worked out when the book is read, never stored.
 * The API routes keep returning the same flat shape the screens always used,
 * so this file is the one place that knows about the joins.
 */

export const HO_BOOK_CODE = 'HO-BOOK'
export type HeadScope = 'HO' | 'SITE'

const clean = (v: unknown) => String(v ?? '').trim()

/** The single head-office book, created on first use. */
export async function hoBook(db: any): Promise<{ id: number }> {
  return db.finCashBook.upsert({
    where: { code: HO_BOOK_CODE },
    update: {},
    create: { code: HO_BOOK_CODE, name: 'HO Petty Cash', kind: 'HO' },
    select: { id: true },
  })
}

/** A site's own book, created on first use. */
export async function siteBook(db: any, site: { id: number; siteCode: string; name?: string | null }): Promise<{ id: number }> {
  const found = await db.finCashBook.findUnique({ where: { siteId: site.id }, select: { id: true } })
  if (found) return found
  try {
    return await db.finCashBook.create({
      data: { code: site.siteCode, name: `${site.name || site.siteCode} cash book`, kind: 'SITE', siteId: site.id },
      select: { id: true },
    })
  } catch (e: any) {
    if (e?.code !== 'P2002') throw e
    return db.finCashBook.findUnique({ where: { siteId: site.id }, select: { id: true } })
  }
}

/** A head by name (case ignored) within its scope; new names are added to the master. */
export async function headId(db: any, scope: HeadScope, name: string, isReceipt = false): Promise<number> {
  const found = await db.finCashHead.findFirst({ where: { scope, name: { equals: name, mode: 'insensitive' } }, select: { id: true } })
  if (found) return found.id
  try {
    const created = await db.finCashHead.create({ data: { scope, name, isReceipt, sortOrder: 999 }, select: { id: true } })
    return created.id
  } catch (e: any) {
    if (e?.code !== 'P2002') throw e
    return (await db.finCashHead.findFirst({ where: { scope, name }, select: { id: true } })).id
  }
}

/** Job Master id for a job code, or an error when the code is not in Job Master. */
export async function jobRef(db: any, jobCode: string | null | undefined): Promise<{ jobId: number | null; siteId?: number } | { error: string }> {
  const code = clean(jobCode)
  if (!code) return { jobId: null }
  const job = await db.finJob.findUnique({ where: { jobCode: code }, select: { id: true, siteId: true } })
  if (!job) return { error: `Job ${code} is not in Master Setup › Jobs` }
  return { jobId: job.id, siteId: job.siteId }
}

/** An ERP purchase order when the number is one; otherwise the number is kept as written. */
export async function poRef(db: any, poNo: string | null | undefined): Promise<{ poId: number | null; poRef: string | null }> {
  const no = clean(poNo)
  if (!no || /^n\/?a$/i.test(no)) return { poId: null, poRef: null }
  const po = await db.finPurchaseOrder.findFirst({ where: { poNo: { equals: no, mode: 'insensitive' } }, select: { id: true } })
  return po ? { poId: po.id, poRef: null } : { poId: null, poRef: no }
}

/** A Master Setup site by code or name (case ignored), for HO's Category / Site tags. */
export async function siteTag(db: any, value: string | null | undefined, label: string): Promise<{ siteId: number | null } | { error: string }> {
  const v = clean(value)
  if (!v) return { siteId: null }
  const site = await db.finSite.findFirst({
    where: { OR: [{ siteCode: { equals: v, mode: 'insensitive' } }, { name: { equals: v, mode: 'insensitive' } }] },
    select: { id: true },
  })
  if (!site) return { error: `${label} "${v}" is not in Master Setup › Sites — add it there first` }
  return { siteId: site.id }
}

/** Everything the screens show for an entry, in one query. */
export const ENTRY_INCLUDE = {
  book: { select: { id: true, kind: true, siteId: true, site: { select: { id: true, siteCode: true, name: true } } } },
  head: { select: { name: true } },
  job: { select: { jobCode: true } },
  po: { select: { poNo: true } },
  categorySite: { select: { siteCode: true, name: true } },
  locationSite: { select: { siteCode: true, name: true } },
  transferHo: { select: { transferNo: true } }, // posted by an HO fund transfer: locked
  transferSite: { select: { transferNo: true } },
} as const

/** The flat row shape both screens have always read (FinPettyCash-like column names). */
export function flatten(e: any) {
  return {
    id: e.id,
    voucherNo: e.voucherNo,
    date: e.date,
    type: e.type,
    amount: e.amount,
    category: e.head?.name ?? null, // account type / expense head
    paymentMode: e.paymentMode,
    description: e.description,
    remarks: e.remarks,
    jobCode: e.job?.jobCode ?? null,
    referenceNo: e.po?.poNo ?? e.poRef ?? null,
    siteId: e.book?.siteId ?? null,
    site: e.book?.site ?? null,
    costCenter: e.categorySite?.name ?? null, // HO Category
    department: e.locationSite?.name ?? null, // HO Site
    authorizedBy: e.createdBy,
    createdAt: e.createdAt,
    transferNo: (e.transferHo?.transferNo ?? e.transferSite?.transferNo ?? null) as string | null,
  }
}

/**
 * Site petty cash entries are made, and HO allocations accepted, by the Site
 * Manager of the site; everyone else who may view petty cash sees it read-only.
 * Returns the site codes this user can write to, or 'all' for an all-sites Site Manager.
 */
export async function siteManagerSites(db: any, email: string): Promise<'all' | string[]> {
  if (!email) return []
  const rows = await db.finUserRole.findMany({
    where: { userEmail: email, isActive: true, role: { code: 'SITE_MGR', isActive: true } },
    select: { siteCode: true },
  })
  if (rows.some((r: any) => !r.siteCode)) return 'all'
  return rows.map((r: any) => r.siteCode)
}
