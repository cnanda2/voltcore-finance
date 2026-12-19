import { NextRequest, NextResponse } from 'next/server'
import { getDbForRequest } from '@/lib/db'
import { assertPermission, hasAllSitesPermission, isTenantAdmin } from '@/lib/fin-rbac'
import { SITE_FUND_HEAD, TransferError, canWriteHo, createTransfer, lockedMessage, nextHoVoucher, siteBookForHoTags, transferNoOf } from '@/lib/cash-transfer'
import { CREDIT, checkHoEntry, toHoEntries, type HoRecord } from '@/lib/ho-petty-cash'
import { hoBook, headId, jobRef, poRef, siteTag, ENTRY_INCLUDE, flatten } from '@/lib/cash-book'

export const dynamic = 'force-dynamic'

const MODULE = 'PettyCash'
const fail = (error: string, status = 400) => NextResponse.json({ success: false, error }, { status })
const actorFor = (request: NextRequest, body?: any) =>
  request.cookies.get('erp_user_email')?.value || request.headers.get('x-actor-email') || body?.actor || ''

const isoDay = (d: Date) => d.toISOString().slice(0, 10)

const canWrite = canWriteHo

async function guardRead(pdb: any, request: NextRequest, actor: string) {
  if (isTenantAdmin(request)) return null
  const denied = await assertPermission(pdb, actor, 'PETTYCASH_VIEW', { request, module: MODULE })
  if (!denied.allowed) return fail(denied.reason || 'Not allowed', 403)
  if (!(await hasAllSitesPermission(pdb, actor, 'PETTYCASH_VIEW'))) return fail('HO petty cash is not available to site logins', 403)
  return null
}

async function loadEntries(pdb: any) {
  const rows = await pdb.finCashEntry.findMany({ where: { book: { kind: 'HO' } }, include: ENTRY_INCLUDE })
  return toHoEntries(rows.map(flatten))
}

/** checkHoEntry's columns, turned into links: the HO book, the head, Category/Site (Master Setup sites), job and PO. */
async function entryColumns(pdb: any, d: HoRecord): Promise<{ error: string } | { data: any }> {
  const [category, location, job] = await Promise.all([siteTag(pdb, d.costCenter, 'Category'), siteTag(pdb, d.department, 'Site'), jobRef(pdb, d.jobCode)])
  for (const r of [category, location, job]) if ('error' in r) return { error: r.error }
  return {
    data: {
      bookId: (await hoBook(pdb)).id,
      date: d.date, type: d.type, amount: d.amount,
      headId: await headId(pdb, 'HO', d.category, d.type === CREDIT && d.category === 'RECEIPT'),
      categorySiteId: (category as { siteId: number | null }).siteId,
      locationSiteId: (location as { siteId: number | null }).siteId,
      jobId: (job as { jobId: number | null }).jobId,
      ...(await poRef(pdb, d.referenceNo)),
      paymentMode: d.paymentMode, description: d.description, remarks: d.remarks,
    },
  }
}

export async function GET(request: NextRequest) {
  try {
    const pdb = getDbForRequest(request)
    const actor = actorFor(request)
    const denied = await guardRead(pdb, request, actor)
    if (denied) return denied
    // The voucher number a new entry dated this day would get; the form shows it, the save confirms it.
    const nextFor = new URL(request.url).searchParams.get('nextVoucher')
    if (nextFor !== null) {
      const date = new Date(nextFor.slice(0, 10))
      return NextResponse.json({ success: true, voucherNo: await nextHoVoucher(pdb, Number.isNaN(date.getTime()) ? new Date() : date) })
    }
    return NextResponse.json({ success: true, data: await loadEntries(pdb), canWrite: await canWrite(pdb, request, actor) })
  } catch (error) {
    console.error('Error fetching HO petty cash:', error)
    return fail('Failed to fetch HO petty cash', 500)
  }
}

/**
 * SITE FUND paid to a site that keeps its own cash book is a fund transfer: it
 * must reach that site's book. Returns the book when this entry is one.
 */
async function siteFundBook(pdb: any, d: HoRecord, columns: any) {
  if (d.type === CREDIT || d.category !== SITE_FUND_HEAD) return null
  return siteBookForHoTags(pdb, { locationSiteId: columns.locationSiteId, categorySiteId: columns.categorySiteId })
}

async function createEntry(pdb: any, data: any, actor: string) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const voucherNo = await nextHoVoucher(pdb, data.date)
    try {
      return flatten(await pdb.finCashEntry.create({ data: { ...data, voucherNo, createdBy: actor || null }, include: ENTRY_INCLUDE }))
    } catch (e: any) {
      if (e?.code !== 'P2002') throw e
    }
  }
  return null
}

const MAX_BULK = 1000

/**
 * Bulk import: each row is checked and saved on its own, so one bad row does not
 * stop the rest. A row matching an entry that was already in the book before the
 * import began (`since`) is skipped, so importing the same sheet twice does not
 * double it.
 */
async function bulkCreate(pdb: any, actor: string, entries: any[], since: Date | null) {
  if (entries.length > MAX_BULK) return fail(`Send at most ${MAX_BULK} rows at a time`)
  const results: { index: number; ok: boolean; duplicate?: boolean; voucherNo?: string; error?: string }[] = []
  for (let index = 0; index < entries.length; index++) {
    const checked = checkHoEntry(entries[index] ?? {})
    if ('error' in checked) { results.push({ index, ok: false, error: checked.error }); continue }
    const columns = await entryColumns(pdb, checked.data)
    if ('error' in columns) { results.push({ index, ok: false, error: columns.error }); continue }
    if (since) {
      const { bookId, date, type, amount, description, headId, categorySiteId, locationSiteId, jobId, poId, poRef } = columns.data
      const dup = await pdb.finCashEntry.findFirst({
        where: { bookId, date, type, amount, description, headId, categorySiteId, locationSiteId, jobId, poId, poRef, createdAt: { lt: since } },
        select: { voucherNo: true },
      })
      if (dup) { results.push({ index, ok: false, duplicate: true, error: `Already in the cash book as ${dup.voucherNo}` }); continue }
    }
    const record = await createEntry(pdb, columns.data, actor)
    if (!record) { results.push({ index, ok: false, error: 'Could not allocate a voucher number' }); continue }
    results.push({ index, ok: true, voucherNo: record.voucherNo })
  }
  return NextResponse.json({
    success: true,
    results,
    created: results.filter(r => r.ok).length,
    skipped: results.filter(r => r.duplicate).length,
  })
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json()
    const pdb = getDbForRequest(request)
    const actor = actorFor(request, body)
    if (!(await canWrite(pdb, request, actor))) return fail('You do not have permission to add HO petty cash entries', 403)
    if (Array.isArray(body.entries)) {
      const since = body.since ? new Date(body.since) : null
      return await bulkCreate(pdb, actor, body.entries, since && !Number.isNaN(since.getTime()) ? since : null)
    }
    const checked = checkHoEntry(body)
    if ('error' in checked) return fail(checked.error)
    const columns = await entryColumns(pdb, checked.data)
    if ('error' in columns) return fail(columns.error)
    // SITE FUND to a site with its own cash book goes to that site as an allocation;
    // HO's book is debited when the site accepts (Fund Allocations tab).
    const book = await siteFundBook(pdb, checked.data, columns.data)
    if (book) {
      const d = checked.data
      const note = [d.description, d.remarks].filter(Boolean).join(' · ').slice(0, 500)
      const transfer = await createTransfer(pdb, { bookId: book.id, date: d.date, amount: d.amount, paymentMode: d.paymentMode, note, actor })
      return NextResponse.json({ success: true, transfer, siteBook: { code: book.code, name: book.name } }, { status: 201 })
    }
    const record = await createEntry(pdb, columns.data, actor)
    if (!record) return fail('Could not allocate a voucher number — try again', 409)
    return NextResponse.json({ success: true, data: toHoEntries([record as any])[0] }, { status: 201 })
  } catch (error) {
    if (error instanceof TransferError) return fail(error.message, error.status)
    console.error('Error creating HO petty cash entry:', error)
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
    if (!found || found.book.kind !== 'HO') return fail('Entry not found', 404)
    if (transferNoOf(found)) return fail(lockedMessage(transferNoOf(found)!), 409)
    const current = flatten(found)
    if (!(await canWrite(pdb, request, actor))) return fail('You do not have permission to change HO petty cash entries', 403)
    const merged = {
      date: body.date ?? isoDay(current.date),
      type: body.type ?? current.type,
      amount: body.amount ?? current.amount,
      accountType: body.accountType ?? current.category,
      category: body.category ?? current.costCenter,
      site: body.site ?? current.department,
      mode: body.mode ?? current.paymentMode,
      description: body.description ?? current.description,
      jobCode: body.jobCode !== undefined ? body.jobCode : current.jobCode,
      referenceNo: body.referenceNo !== undefined ? body.referenceNo : current.referenceNo,
      remarks: body.remarks ?? current.remarks,
    }
    const checked = checkHoEntry(merged)
    if ('error' in checked) return fail(checked.error)
    const columns = await entryColumns(pdb, checked.data)
    if ('error' in columns) return fail(columns.error)
    // Turning an entry into SITE FUND for a site with its own book would skip the site: allocate it instead.
    // Old SITE FUND entries can still be corrected as long as they keep their site.
    const book = await siteFundBook(pdb, checked.data, columns.data)
    const wasSame = found.type !== CREDIT && found.head?.name === SITE_FUND_HEAD
      && found.locationSiteId === columns.data.locationSiteId && found.categorySiteId === columns.data.categorySiteId
    if (book && !wasSame) return fail(`SITE FUND for ${book.site?.siteCode ?? book.code} must go through its site cash book — record it as a new entry or use Fund Allocations, and the site accepts it`)
    const record = flatten(await pdb.finCashEntry.update({ where: { id }, data: columns.data, include: ENTRY_INCLUDE }))
    return NextResponse.json({ success: true, data: toHoEntries([record as any])[0] })
  } catch (error) {
    console.error('Error updating HO petty cash entry:', error)
    return fail('Failed to update the entry', 500)
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const pdb = getDbForRequest(request)
    const actor = actorFor(request)
    if (!(await canWrite(pdb, request, actor))) return fail('You do not have permission to delete HO petty cash entries', 403)
    const idsParam = new URL(request.url).searchParams.get('ids')
    if (idsParam !== null) {
      const ids = idsParam.split(',').map(Number).filter(n => Number.isInteger(n) && n > 0)
      if (!ids.length) return fail('No valid ids')
      // Entries posted by a fund transfer stay; the rest are deleted.
      const locked = await pdb.finCashEntry.count({ where: { id: { in: ids }, book: { kind: 'HO' }, transferHo: { isNot: null } } })
      const result = await pdb.finCashEntry.deleteMany({ where: { id: { in: ids }, book: { kind: 'HO' }, transferHo: { is: null } } })
      return NextResponse.json({ success: true, deleted: result.count, locked, data: { ids } })
    }
    const id = Number(new URL(request.url).searchParams.get('id'))
    if (!Number.isInteger(id) || id <= 0) return fail('id is required')
    const current = await pdb.finCashEntry.findUnique({ where: { id }, select: { book: { select: { kind: true } }, transferHo: { select: { transferNo: true } } } })
    if (!current || current.book.kind !== 'HO') return fail('Entry not found', 404)
    if (current.transferHo) return fail(lockedMessage(current.transferHo.transferNo), 409)
    await pdb.finCashEntry.delete({ where: { id } })
    return NextResponse.json({ success: true, data: { id } })
  } catch (error) {
    console.error('Error deleting HO petty cash entry:', error)
    return fail('Failed to delete the entry', 500)
  }
}
