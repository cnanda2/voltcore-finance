import { NextRequest, NextResponse } from 'next/server'
import { getDbForRequest } from '@/lib/db'
import { assertPermission, getPermittedSiteScope } from '@/lib/fin-rbac'
import { nextPrefixedCode } from '@/lib/auto-number'
import { SITE_BOOK, RECEIVED, checkEntry, withRunningBalance } from '@/lib/site-petty-cash'

export const dynamic = 'force-dynamic'

const MODULE = 'PettyCash'
const fail = (error: string, status = 400) => NextResponse.json({ success: false, error }, { status })
const actorFor = (request: NextRequest, body?: any) =>
  request.cookies.get('erp_user_email')?.value || request.headers.get('x-actor-email') || body?.actor || ''

/** Cash in hand at a site after all its entries; used to warn when it goes below zero. */
async function siteBalance(pdb: any, siteId: number): Promise<number> {
  const sums = await pdb.finPettyCash.groupBy({ by: ['type'], where: { linkedType: SITE_BOOK, siteId }, _sum: { amount: true } })
  const sum = (t: string) => sums.find((s: any) => s.type === t)?._sum.amount ?? 0
  return Math.round((sum(RECEIVED) - sums.filter((s: any) => s.type !== RECEIVED).reduce((t: number, s: any) => t + (s._sum.amount ?? 0), 0)) * 100) / 100
}
/**
 * Entries are made by the Site Manager of the site; everyone else who may view
 * petty cash (Finance, Auditor, Director) sees the book read-only.
 * Returns the site codes this user can write to, or 'all' for an all-sites Site Manager.
 */
async function entrySites(pdb: any, email: string): Promise<'all' | string[]> {
  if (!email) return []
  const rows = await pdb.finUserRole.findMany({
    where: { userEmail: email, isActive: true, role: { code: 'SITE_MGR', isActive: true } },
    select: { siteCode: true },
  })
  if (rows.some((r: any) => !r.siteCode)) return 'all'
  return rows.map((r: any) => r.siteCode)
}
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
    const where: any = { linkedType: SITE_BOOK }
    if (!scope.allSites) where.site = { siteCode: { in: scope.siteCodes } }
    const rows = await pdb.finPettyCash.findMany({
      where,
      select: {
        id: true, voucherNo: true, date: true, type: true, category: true, amount: true, paymentMode: true, description: true,
        siteId: true, jobCode: true, referenceNo: true, remarks: true, authorizedBy: true, createdAt: true,
        site: { select: { id: true, siteCode: true, name: true } },
      },
    })
    return NextResponse.json({ success: true, data: withRunningBalance(rows), entrySites: await entrySites(pdb, actor) })
  } catch (error) {
    console.error('Error fetching site petty cash:', error)
    return fail('Failed to fetch site petty cash', 500)
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json()
    const pdb = getDbForRequest(request)
    const actor = actorFor(request, body)
    const checked = await checkEntry(pdb, body)
    if ('error' in checked) return fail(checked.error as string)
    const denied = await denyUnlessSiteManager(pdb, request, actor, 'PETTYCASH_CREATE', checked.site.siteCode)
    if (denied) return denied
    const prefix = `SPC/${checked.site.siteCode}/${checked.data.date.getFullYear()}/`
    let record: any = null
    for (let attempt = 0; attempt < 3 && !record; attempt++) {
      const voucherNo = await nextPrefixedCode(pdb, 'finPettyCash', 'voucherNo', prefix, 4)
      try {
        record = await pdb.finPettyCash.create({
          data: { ...checked.data, voucherNo, linkedType: SITE_BOOK, approvalStatus: 'Recorded', authorizedBy: actor || null, submittedBy: actor || null },
        })
      } catch (e: any) {
        if (e?.code !== 'P2002') throw e
      }
    }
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
    const current = await pdb.finPettyCash.findUnique({ where: { id }, include: { site: { select: { siteCode: true } } } })
    if (!current || current.linkedType !== SITE_BOOK) return fail('Entry not found', 404)
    const checked = await checkEntry(pdb, { ...current, ...body })
    if ('error' in checked) return fail(checked.error as string)
    for (const siteCode of new Set([current.site?.siteCode ?? null, checked.site.siteCode])) {
      const denied = await denyUnlessSiteManager(pdb, request, actor, 'PETTYCASH_EDIT', siteCode, String(id))
      if (denied) return denied
    }
    const record = await pdb.finPettyCash.update({ where: { id }, data: checked.data })
    const balance = await siteBalance(pdb, checked.site.id)
    return NextResponse.json({ success: true, data: record, balance, warning: negativeNote(balance) })
  } catch (error) {
    console.error('Error updating site petty cash entry:', error)
    return fail('Failed to update the entry', 500)
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const pdb = getDbForRequest(request)
    const actor = actorFor(request)
    const id = Number(new URL(request.url).searchParams.get('id'))
    if (!Number.isInteger(id) || id <= 0) return fail('id is required')
    const current = await pdb.finPettyCash.findUnique({ where: { id }, include: { site: { select: { siteCode: true } } } })
    if (!current || current.linkedType !== SITE_BOOK) return fail('Entry not found', 404)
    const denied = await denyUnlessSiteManager(pdb, request, actor, 'PETTYCASH_EDIT', current.site?.siteCode ?? null, String(id))
    if (denied) return denied
    await pdb.finPettyCash.delete({ where: { id } })
    return NextResponse.json({ success: true, data: { id } })
  } catch (error) {
    console.error('Error deleting site petty cash entry:', error)
    return fail('Failed to delete the entry', 500)
  }
}
