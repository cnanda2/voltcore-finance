import { NextRequest, NextResponse } from 'next/server'
import { getDbForRequest } from '@/lib/db'
import { assertPermission, getPermittedSiteScope, hasAllSitesPermission, isTenantAdmin } from '@/lib/fin-rbac'
import { siteManagerSites } from '@/lib/cash-book'
import { MAX_AMOUNT, TEXT_MAX } from '@/lib/field-rules'
import { emitNotification, FIN_TEAM, inr } from '@/lib/notification-bus'
import {
  PENDING, REJECTED, CANCELLED, TRANSFER_INCLUDE, TransferError,
  acceptTransfer, canWriteHo, createTransfer, decidersFor, flattenTransfer, nextTransferNo, siteManagersBySite,
} from '@/lib/cash-transfer'
import { HO_MODES } from '@/lib/ho-petty-cash'

export const dynamic = 'force-dynamic'

const MODULE = 'PettyCash'
const fail = (error: string, status = 400) => NextResponse.json({ success: false, error }, { status })
const actorFor = (request: NextRequest, body?: any) =>
  request.cookies.get('erp_user_email')?.value || request.headers.get('x-actor-email') || body?.actor || ''

/** Everything HO can see; a site login only its own sites' allocations. null = no access. */
async function visibleScope(pdb: any, request: NextRequest, actor: string): Promise<'all' | string[] | null> {
  if (isTenantAdmin(request)) return 'all'
  const denied = await assertPermission(pdb, actor, 'PETTYCASH_VIEW', { request, module: MODULE })
  if (!denied.allowed) return null
  if (await hasAllSitesPermission(pdb, actor, 'PETTYCASH_VIEW')) return 'all'
  const scope = await getPermittedSiteScope(pdb, actor, 'PETTYCASH_VIEW')
  if (scope.allSites) return 'all'
  return scope.siteCodes.length ? scope.siteCodes : null
}

function parseDay(v: unknown): Date | null {
  const s = String(v ?? '').slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null
  const d = new Date(s)
  return Number.isNaN(d.getTime()) ? null : d
}

export async function GET(request: NextRequest) {
  try {
    const pdb = getDbForRequest(request)
    const actor = actorFor(request)
    const scope = await visibleScope(pdb, request, actor)
    if (!scope) return fail('You do not have access to petty cash fund allocations', 403)
    const params = new URL(request.url).searchParams
    const canAllocate = await canWriteHo(pdb, request, actor)

    // The number the next allocation will get, shown on the form; confirmed on save.
    if (params.has('nextVoucher')) {
      if (!canAllocate) return fail('Only Head Office can allocate funds', 403)
      const date = parseDay(params.get('nextVoucher')) ?? new Date()
      return NextResponse.json({ success: true, voucherNo: await nextTransferNo(pdb, date) })
    }

    const where: any = scope === 'all' ? {} : { toBook: { site: { siteCode: { in: scope } } } }
    const rows = await pdb.finCashTransfer.findMany({ where, include: TRANSFER_INCLUDE, orderBy: [{ date: 'desc' }, { id: 'desc' }] })
    const managers = canAllocate ? await siteManagersBySite(pdb) : null
    const books = canAllocate
      ? (await pdb.finCashBook.findMany({
          where: { kind: 'SITE', status: 'Active' },
          select: { id: true, code: true, name: true, site: { select: { siteCode: true, name: true } }, hoSite: { select: { name: true } } },
          orderBy: { code: 'asc' },
        })).map((b: any) => ({ id: b.id, code: b.code, name: b.name, siteCode: b.site?.siteCode ?? b.code, siteName: b.site?.name ?? b.name, hoSite: b.hoSite?.name ?? null,
          // Site Managers other than the person allocating: without one, nobody could accept.
          managers: decidersFor(managers!, b.site?.siteCode ?? null, actor) }))
      : []
    return NextResponse.json({
      success: true,
      // HO also sees whom each pending allocation is waiting for.
      data: rows.map((r: any) => {
        const t = flattenTransfer(r)
        return managers && t.status === PENDING ? { ...t, waitingFor: decidersFor(managers, t.siteCode, t.createdBy) } : t
      }),
      books,
      canAllocate,
      decideSites: await siteManagerSites(pdb, actor),
    })
  } catch (error) {
    console.error('Error fetching fund transfers:', error)
    return fail('Failed to fetch fund allocations', 500)
  }
}

/** HO allocates cash to a site book. Nothing is posted until the site accepts. */
export async function POST(request: NextRequest) {
  try {
    const body = await request.json()
    const pdb = getDbForRequest(request)
    const actor = actorFor(request, body)
    if (!(await canWriteHo(pdb, request, actor))) return fail('Only Head Office can allocate funds to a site', 403)

    const bookId = Number(body.bookId)
    if (!Number.isInteger(bookId) || bookId <= 0) return fail('Choose the site cash book')
    const book = await pdb.finCashBook.findUnique({ where: { id: bookId }, select: { id: true, kind: true, status: true, name: true, site: { select: { siteCode: true, name: true } } } })
    if (!book || book.kind !== 'SITE' || !book.site) return fail('Site cash book not found', 404)
    if (book.status !== 'Active') return fail(`${book.name} is not active`)

    const date = parseDay(body.date)
    if (!date) return fail('A valid date is required')
    if (date.getTime() > Date.now() + 86_400_000) return fail('Date cannot be in the future')
    const amount = Math.round(Number(body.amount) * 100) / 100
    if (!Number.isFinite(amount) || amount <= 0) return fail('Amount must be more than zero')
    if (amount > MAX_AMOUNT) return fail('Amount is too large')
    const note = String(body.note ?? '').trim()
    if (note.length > TEXT_MAX.remarks) return fail(`Note must be at most ${TEXT_MAX.remarks} characters`)

    const paymentMode = String(body.paymentMode ?? 'CASH').trim().toUpperCase() || 'CASH'
    if (!(HO_MODES as readonly string[]).includes(paymentMode)) return fail(`Mode must be one of ${HO_MODES.join(', ')}`)

    const data = await createTransfer(pdb, { bookId: book.id, date, amount, paymentMode, note, actor })
    return NextResponse.json({ success: true, data }, { status: 201 })
  } catch (error) {
    if (error instanceof TransferError) return fail(error.message, error.status)
    console.error('Error creating fund transfer:', error)
    return fail('Failed to save the allocation', 500)
  }
}

/** accept / reject: the site's Site Manager. cancel: Head Office, while Pending. */
export async function PATCH(request: NextRequest) {
  try {
    const body = await request.json()
    const pdb = getDbForRequest(request)
    const actor = actorFor(request, body)
    const id = Number(body.id)
    if (!Number.isInteger(id) || id <= 0) return fail('id is required')
    const action = String(body.action ?? '')
    if (!['accept', 'reject', 'cancel'].includes(action)) return fail('action must be accept, reject or cancel')

    const found = await pdb.finCashTransfer.findUnique({ where: { id }, include: TRANSFER_INCLUDE })
    if (!found) return fail('Allocation not found', 404)
    const t = flattenTransfer(found)

    if (action === 'cancel') {
      if (!(await canWriteHo(pdb, request, actor))) return fail('Only Head Office can cancel an allocation', 403)
      const done = await pdb.finCashTransfer.updateMany({ where: { id, status: PENDING }, data: { status: CANCELLED, decidedBy: actor || null, decidedAt: new Date() } })
      if (done.count !== 1) return fail(`Only a pending allocation can be cancelled — this one is ${t.status}`, 409)
      await emitNotification(pdb, {
        entityType: 'FinCashTransfer', entityId: String(id),
        title: `Fund allocation ${t.transferNo} cancelled`,
        message: `Head Office cancelled the allocation of ${inr(t.amount)} to your Site Petty Cash Account. Nothing was posted.`,
        type: 'info', priority: 'P2', siteCode: t.siteCode, amount: t.amount, link: 'fin-petty-cash-site', actorEmail: actor,
        recipients: [`role:SITE_MGR:site:${t.siteCode}`],
      })
      return NextResponse.json({ success: true, data: flattenTransfer(await pdb.finCashTransfer.findUnique({ where: { id }, include: TRANSFER_INCLUDE })) })
    }

    // accept / reject
    const siteCode = t.siteCode
    const denied = await assertPermission(pdb, actor, 'PETTYCASH_CREATE', { request, module: MODULE, siteCode, entityId: t.transferNo })
    const sites = await siteManagerSites(pdb, actor)
    if (!denied.allowed || (sites !== 'all' && !(siteCode && sites.includes(siteCode)))) {
      return fail(`Only the Site Manager of ${siteCode || 'this site'} can accept or reject its allocations`, 403)
    }
    // Segregation of duties: whoever allocated cannot also accept or reject it.
    const sessionEmail = (request.cookies.get('erp_user_email')?.value || actor).trim().toLowerCase()
    if (t.createdBy && sessionEmail === t.createdBy.trim().toLowerCase()) {
      return fail('You made this allocation, so you cannot accept or reject it — the site\'s Site Manager must', 403)
    }

    let data: any
    if (action === 'accept') {
      data = await acceptTransfer(pdb, id, actor)
    } else {
      const reason = String(body.reason ?? '').trim()
      if (!reason) return fail('Enter why the amount is rejected')
      if (reason.length > TEXT_MAX.remarks) return fail(`Reason must be at most ${TEXT_MAX.remarks} characters`)
      const done = await pdb.finCashTransfer.updateMany({ where: { id, status: PENDING }, data: { status: REJECTED, rejectReason: reason, decidedBy: actor || null, decidedAt: new Date() } })
      if (done.count !== 1) return fail('This allocation was already accepted, rejected or cancelled', 409)
      data = flattenTransfer(await pdb.finCashTransfer.findUnique({ where: { id }, include: TRANSFER_INCLUDE }))
    }

    const accepted = action === 'accept'
    await emitNotification(pdb, {
      entityType: 'FinCashTransfer', entityId: String(id),
      title: `Fund allocation ${t.transferNo} ${accepted ? 'accepted' : 'rejected'}`,
      message: accepted
        ? `${siteCode} accepted ${inr(t.amount)}. Posted as ${data.hoVoucherNo} (HO) and ${data.siteVoucherNo} (site).`
        : `${siteCode} rejected ${inr(t.amount)}: ${data.rejectReason}`,
      type: accepted ? 'success' : 'warning', priority: 'P2', amount: t.amount, link: 'fin-petty-cash-ho', actorEmail: actor,
      recipients: [...FIN_TEAM(), ...(t.createdBy ? [t.createdBy] : [])],
    })
    return NextResponse.json({ success: true, data })
  } catch (error) {
    if (error instanceof TransferError) return fail(error.message, error.status)
    console.error('Error updating fund transfer:', error)
    return fail('Failed to update the allocation', 500)
  }
}
