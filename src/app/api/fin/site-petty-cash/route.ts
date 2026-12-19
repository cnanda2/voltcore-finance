import { NextRequest, NextResponse } from 'next/server'
import { getDbForRequest } from '@/lib/db'
import { assertPermission, getPermittedSiteScope } from '@/lib/fin-rbac'
import { lockedMessage, nextSiteVoucher, transferNoOf } from '@/lib/cash-transfer'
import { RECEIVED, checkEntry, withRunningBalance } from '@/lib/site-petty-cash'
import { siteBook, headId, jobRef, poRef, siteManagerSites, ENTRY_INCLUDE, flatten } from '@/lib/cash-book'

export const dynamic = 'force-dynamic'

const MODULE = 'PettyCash'
const fail = (error: string, status = 400) => NextResponse.json({ success: false, error }, { status })
const actorFor = (request: NextRequest, body?: any) =>
  request.cookies.get('erp_user_email')?.value || request.headers.get('x-actor-email') || body?.actor || ''

/** Cash in hand at a site after its opening balance and all its entries; used to warn when it goes below zero. */
async function siteBalance(pdb: any, siteId: number): Promise<number> {
  const sums = await pdb.finCashEntry.groupBy({ by: ['type'], where: { book: { siteId } }, _sum: { amount: true } })
  const sum = (t: string) => sums.find((s: any) => s.type === t)?._sum.amount ?? 0
  const book = await pdb.finCashBook.findUnique({ where: { siteId }, select: { openingBalance: true } })
  return Math.round(((book?.openingBalance ?? 0) + sum(RECEIVED) - sums.filter((s: any) => s.type !== RECEIVED).reduce((t: number, s: any) => t + (s._sum.amount ?? 0), 0)) * 100) / 100
}
const entrySites = siteManagerSites
async function denyUnlessSiteManager(pdb: any, request: NextRequest, email: string, permission: string, siteCode: string | null, entityId?: string) {
  const denied = await assertPermission(pdb, email, permission, { request, module: MODULE, siteCode, entityId })
  if (!denied.allowed) return fail(denied.reason || 'Not allowed', 403)
  const sites = await entrySites(pdb, email)
  if (sites !== 'all' && !(siteCode && sites.includes(siteCode))) {
    return fail(`Only the Site Manager of ${siteCode || 'this site'} can add or change its petty cash entries — Finance has read-only access`, 403)
  }
  return null
}

const negativeNote = (balance: number) =>
  balance < 0 ? `Cash in hand at this site is now ₹${balance.toLocaleString('en-IN')} — more was spent than received` : undefined

export async function GET(request: NextRequest) {
  try {
    const pdb = getDbForRequest(request)
    const actor = actorFor(request)
    const denied = await assertPermission(pdb, actor, 'PETTYCASH_VIEW', { request, module: MODULE })
    if (!denied.allowed) return fail(denied.reason || 'Not allowed', 403)
    const scope = await getPermittedSiteScope(pdb, actor, 'PETTYCASH_VIEW')
    if (!scope.allSites && scope.siteCodes.length === 0) return fail('No sites you may view petty cash for', 403)
    // The voucher number a new entry for this site and day would get; the form shows it, the save confirms it.
    const params = new URL(request.url).searchParams
    if (params.has('nextVoucher')) {
      const site = await pdb.finSite.findUnique({ where: { id: Number(params.get('siteId')) || 0 }, select: { siteCode: true } })
      if (!site) return NextResponse.json({ success: true, voucherNo: null })
      if (!scope.allSites && !scope.siteCodes.includes(site.siteCode)) return fail('Not your site', 403)
      const date = new Date(String(params.get('nextVoucher')).slice(0, 10))
      return NextResponse.json({ success: true, voucherNo: await nextSiteVoucher(pdb, site.siteCode, Number.isNaN(date.getTime()) ? new Date() : date) })
    }
    const where: any = { book: { kind: 'SITE' } }
    if (!scope.allSites) where.book = { kind: 'SITE', site: { siteCode: { in: scope.siteCodes } } }
    const [rows, books] = await Promise.all([
      pdb.finCashEntry.findMany({ where, include: ENTRY_INCLUDE }),
      pdb.finCashBook.findMany({ where: { ...where.book, siteId: { not: null } }, select: { siteId: true, openingBalance: true, openingDate: true } }),
    ])
    // Each book's opening balance (cash in hand at go-live); the running balance starts from it.
    const openings = books.filter((b: any) => b.openingBalance).map((b: any) => ({ siteId: b.siteId, amount: b.openingBalance, date: b.openingDate }))
    const data = withRunningBalance(rows.map(flatten), new Map(openings.map((o: any) => [o.siteId, o.amount])))
    return NextResponse.json({ success: true, data, openings, entrySites: await entrySites(pdb, actor) })
  } catch (error) {
    console.error('Error fetching site petty cash:', error)
    return fail('Failed to fetch site petty cash', 500)
  }
}

type Checked = Extract<Awaited<ReturnType<typeof checkEntry>>, { data: unknown }>

/** checkEntry's columns, turned into links: the site's book, the head, the job and the PO. */
async function entryColumns(pdb: any, checked: Checked) {
  const d = checked.data
  const job = await jobRef(pdb, d.jobCode)
  if ('error' in job) throw new Error(job.error)
  return {
    bookId: (await siteBook(pdb, checked.site)).id,
    date: d.date, type: d.type, amount: d.amount,
    headId: await headId(pdb, 'SITE', d.category, d.type === RECEIVED),
    jobId: job.jobId,
    ...(await poRef(pdb, d.referenceNo)),
    paymentMode: d.paymentMode, description: d.description, remarks: d.remarks,
  }
}

async function createEntry(pdb: any, data: any, siteCode: string, actor: string) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const voucherNo = await nextSiteVoucher(pdb, siteCode, data.date)
    try {
      return await pdb.finCashEntry.create({ data: { ...data, voucherNo, createdBy: actor || null }, include: ENTRY_INCLUDE }).then(flatten)
    } catch (e: any) {
      if (e?.code !== 'P2002') throw e
    }
  }
  return null
}

const MAX_BULK = 500

/**
 * Bulk import: each row is checked and saved on its own, so one bad row does not stop the rest.
 * A row matching an entry that was already in the book before this import began (`since`) is skipped,
 * so importing the same sheet twice does not double it; identical rows within one import are all kept.
 */
async function bulkCreate(request: NextRequest, pdb: any, actor: string, entries: any[], since: Date | null) {
  if (entries.length > MAX_BULK) return fail(`Send at most ${MAX_BULK} rows at a time`)
  const deniedReason = new Map<string, string | null>()
  const results: { index: number; ok: boolean; duplicate?: boolean; voucherNo?: string; error?: string }[] = []
  const touched = new Map<number, string>()
  for (let index = 0; index < entries.length; index++) {
    const checked = await checkEntry(pdb, entries[index] ?? {})
    if ('error' in checked) { results.push({ index, ok: false, error: checked.error as string }); continue }
    const siteCode = checked.site.siteCode
    if (!deniedReason.has(siteCode)) {
      const denied = await denyUnlessSiteManager(pdb, request, actor, 'PETTYCASH_CREATE', siteCode)
      deniedReason.set(siteCode, denied ? (await denied.json()).error || 'Not allowed' : null)
    }
    const reason = deniedReason.get(siteCode)
    if (reason) { results.push({ index, ok: false, error: reason }); continue }
    let columns
    try { columns = await entryColumns(pdb, checked) } catch (e: any) { results.push({ index, ok: false, error: e.message }); continue }
    if (since) {
      const { bookId, date, type, amount, description, jobId } = columns
      const dup = await pdb.finCashEntry.findFirst({
        where: { bookId, date, type, amount, description, jobId, createdAt: { lt: since } },
        select: { voucherNo: true },
      })
      if (dup) { results.push({ index, ok: false, duplicate: true, error: `Already in the cash book as ${dup.voucherNo}` }); continue }
    }
    const record = await createEntry(pdb, columns, siteCode, actor)
    if (!record) { results.push({ index, ok: false, error: 'Could not allocate a voucher number' }); continue }
    touched.set(checked.site.id, siteCode)
    results.push({ index, ok: true, voucherNo: record.voucherNo })
  }
  const warnings: string[] = []
  for (const [siteId, siteCode] of touched) {
    const note = negativeNote(await siteBalance(pdb, siteId))
    if (note) warnings.push(`${siteCode}: ${note}`)
  }
  return NextResponse.json({ success: true, results, created: results.filter(r => r.ok).length, skipped: results.filter(r => r.duplicate).length, warnings })
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json()
    const pdb = getDbForRequest(request)
    const actor = actorFor(request, body)
    if (Array.isArray(body.entries)) {
      const since = body.since ? new Date(body.since) : null
      return await bulkCreate(request, pdb, actor, body.entries, since && !Number.isNaN(since.getTime()) ? since : null)
    }
    const checked = await checkEntry(pdb, body)
    if ('error' in checked) return fail(checked.error as string)
    const denied = await denyUnlessSiteManager(pdb, request, actor, 'PETTYCASH_CREATE', checked.site.siteCode)
    if (denied) return denied
    const record = await createEntry(pdb, await entryColumns(pdb, checked), checked.site.siteCode, actor)
    if (!record) return fail('Could not allocate a voucher number — try again', 409)
    const balance = await siteBalance(pdb, checked.site.id)
    return NextResponse.json({ success: true, data: record, balance, warning: negativeNote(balance) }, { status: 201 })
  } catch (error) {
    console.error('Error creating site petty cash entry:', error)
    return fail('Failed to save the entry', 500)
  }
}

export async function PUT(request: NextRequest) {
  try {
    const body = await request.json()
    const pdb = getDbForRequest(request)
    const actor = actorFor(request, body)
    const id = Number(body.id)
    if (!Number.isInteger(id) || id <= 0) return fail('id is required')
    const found = await pdb.finCashEntry.findUnique({ where: { id }, include: ENTRY_INCLUDE })
    if (!found || found.book.kind !== 'SITE') return fail('Entry not found', 404)
    if (transferNoOf(found)) return fail(lockedMessage(transferNoOf(found)!), 409)
    const current = flatten(found)
    const checked = await checkEntry(pdb, { ...current, ...body })
    if ('error' in checked) return fail(checked.error as string)
    for (const siteCode of new Set([current.site?.siteCode ?? null, checked.site.siteCode])) {
      const denied = await denyUnlessSiteManager(pdb, request, actor, 'PETTYCASH_EDIT', siteCode, String(id))
      if (denied) return denied
    }
    const record = flatten(await pdb.finCashEntry.update({ where: { id }, data: await entryColumns(pdb, checked), include: ENTRY_INCLUDE }))
    const balance = await siteBalance(pdb, checked.site.id)
    return NextResponse.json({ success: true, data: record, balance, warning: negativeNote(balance) })
  } catch (error) {
    console.error('Error updating site petty cash entry:', error)
    return fail('Failed to update the entry', 500)
  }
}

/** Deletes several entries; each site's entries need its Site Manager, same as a single delete. */
async function bulkDelete(request: NextRequest, pdb: any, actor: string, idsParam: string) {
  const ids = [...new Set(idsParam.split(',').map(Number))].filter(n => Number.isInteger(n) && n > 0)
  if (!ids.length) return fail('ids is required')
  if (ids.length > MAX_BULK) return fail(`Delete at most ${MAX_BULK} entries at a time`)
  const rows = (await pdb.finCashEntry.findMany({ where: { id: { in: ids }, book: { kind: 'SITE' } }, select: { id: true, voucherNo: true, book: { select: { site: { select: { siteCode: true } } } }, transferSite: { select: { transferNo: true } } } }))
    .map((r: any) => ({ id: r.id, voucherNo: r.voucherNo, site: r.book.site, transferNo: r.transferSite?.transferNo as string | undefined }))
  const found = new Set(rows.map((r: any) => r.id))
  const results: { id: number; ok: boolean; error?: string }[] = ids.filter(id => !found.has(id)).map(id => ({ id, ok: false, error: 'Entry not found' }))
  for (const r of rows) if (r.transferNo) results.push({ id: r.id, ok: false, error: lockedMessage(r.transferNo) })
  const free = rows.filter((r: any) => !r.transferNo)
  const bySite = new Map<string | null, any[]>()
  for (const r of free) {
    const k = r.site?.siteCode ?? null
    bySite.set(k, [...(bySite.get(k) ?? []), r])
  }
  for (const [siteCode, list] of bySite) {
    const denied = await denyUnlessSiteManager(pdb, request, actor, 'PETTYCASH_EDIT', siteCode, list.map(r => r.id).join(','))
    if (denied) {
      const error = (await denied.json()).error || 'Not allowed'
      for (const r of list) results.push({ id: r.id, ok: false, error })
      continue
    }
    await pdb.finCashEntry.deleteMany({ where: { id: { in: list.map(r => r.id) }, book: { kind: 'SITE' } } })
    for (const r of list) results.push({ id: r.id, ok: true })
  }
  return NextResponse.json({ success: true, deleted: results.filter(r => r.ok).length, results })
}

export async function DELETE(request: NextRequest) {
  try {
    const pdb = getDbForRequest(request)
    const actor = actorFor(request)
    const idsParam = new URL(request.url).searchParams.get('ids')
    if (idsParam !== null) return await bulkDelete(request, pdb, actor, idsParam)
    const id = Number(new URL(request.url).searchParams.get('id'))
    if (!Number.isInteger(id) || id <= 0) return fail('id is required')
    const current = await pdb.finCashEntry.findUnique({ where: { id }, include: ENTRY_INCLUDE })
    if (!current || current.book.kind !== 'SITE') return fail('Entry not found', 404)
    if (transferNoOf(current)) return fail(lockedMessage(transferNoOf(current)!), 409)
    const denied = await denyUnlessSiteManager(pdb, request, actor, 'PETTYCASH_EDIT', current.book.site?.siteCode ?? null, String(id))
    if (denied) return denied
    await pdb.finCashEntry.delete({ where: { id } })
    return NextResponse.json({ success: true, data: { id } })
  } catch (error) {
    console.error('Error deleting site petty cash entry:', error)
    return fail('Failed to delete the entry', 500)
  }
}
