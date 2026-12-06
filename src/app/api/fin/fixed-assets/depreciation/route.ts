import { NextRequest, NextResponse } from 'next/server'
import { getDbForRequest } from '@/lib/db'
import { assertPermission } from '@/lib/fin-rbac'
import { postJournalEntry } from '@/lib/gl-posting'
import { periodEnd, previewDepreciation } from '@/lib/fin-assets'
import { periodLockedBody } from '@/lib/fin-period-lock'

export const dynamic = 'force-dynamic'

const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/

async function loadAssets(pdb: any) {
  return pdb.finAsset.findMany({ where: { status: 'Active' }, include: { depreciationLines: { select: { amount: true, period: true } } }, orderBy: { assetCode: 'asc' } })
}

// GET ?period=YYYY-MM → preview of the run
export async function GET(request: NextRequest) {
  try {
    const period = new URL(request.url).searchParams.get('period') || ''
    if (!PERIOD_RE.test(period)) return NextResponse.json({ success: false, error: 'Period must be YYYY-MM' }, { status: 400 })
    const pdb = getDbForRequest(request)
    const rows = previewDepreciation(await loadAssets(pdb), period)
    return NextResponse.json({ success: true, data: { period, rows, total: Math.round(rows.reduce((s, r) => s + r.amount, 0) * 100) / 100 } })
  } catch (error) {
    console.error('Error previewing depreciation:', error)
    return NextResponse.json({ success: false, error: 'Failed to preview depreciation' }, { status: 500 })
  }
}

// POST { period, expenseAccountCode, accumulatedAccountCode, defaultSiteId, actor }
// Posts one journal per site (Dr Depreciation / Cr Accumulated Depreciation,
// a line pair per asset) and records each asset's charge for the period.
export async function POST(request: NextRequest) {
  try {
    const body = await request.json()
    const pdb = getDbForRequest(request)
    const actor = body.actor || request.headers.get('x-actor-email') || ''
    const denied = await assertPermission(pdb, actor, 'GL_APPROVE', { request, module: 'GL', entityId: 'depreciation-run' })
    if (!denied.allowed) return NextResponse.json({ success: false, error: denied.reason || 'Only finance approvers can post depreciation' }, { status: 403 })

    const period = String(body.period || '')
    if (!PERIOD_RE.test(period)) return NextResponse.json({ success: false, error: 'Period must be YYYY-MM' }, { status: 400 })
    if (periodEnd(period) > new Date()) return NextResponse.json({ success: false, error: 'You can only post depreciation for a month that has ended' }, { status: 400 })
    const expenseAccountCode = String(body.expenseAccountCode || '').trim()
    const accumulatedAccountCode = String(body.accumulatedAccountCode || '').trim()
    if (!expenseAccountCode || !accumulatedAccountCode) return NextResponse.json({ success: false, error: 'Select the depreciation expense and accumulated depreciation accounts' }, { status: 400 })
    if (expenseAccountCode === accumulatedAccountCode) return NextResponse.json({ success: false, error: 'Expense and accumulated depreciation accounts must differ' }, { status: 400 })
    const accts = await pdb.finAccount.findMany({ where: { accountCode: { in: [expenseAccountCode, accumulatedAccountCode] } }, select: { accountCode: true } })
    if (accts.length !== 2) return NextResponse.json({ success: false, error: 'One of the selected accounts no longer exists' }, { status: 400 })

    const rows = previewDepreciation(await loadAssets(pdb), period).filter(r => r.amount > 0)
    if (!rows.length) return NextResponse.json({ success: false, error: 'Nothing to depreciate for this period' }, { status: 400 })
    const defaultSiteId = body.defaultSiteId ? Number(body.defaultSiteId) : null
    if (rows.some(r => !r.siteId) && !defaultSiteId) {
      return NextResponse.json({ success: false, error: 'Some assets have no site — choose a default site to book their depreciation under' }, { status: 400 })
    }

    const bySite = new Map<number, typeof rows>()
    for (const r of rows) {
      const site = (r.siteId || defaultSiteId)!
      bySite.set(site, [...(bySite.get(site) || []), r])
    }
    const entryDate = periodEnd(period)
    const posted = await pdb.$transaction(async (tx) => {
      const out: { siteId: number; entryNo: string; amount: number; assets: number }[] = []
      for (const [siteId, list] of bySite) {
        const je = await postJournalEntry(tx, {
          prefix: 'JE-DEP', voucherType: 'Journal', entryDate, siteId, poNo: 'NA',
          description: `Depreciation for ${period}`,
          reference: `DEP-${period}-S${siteId}`,
          lines: list.flatMap(r => [
            { accountCode: expenseAccountCode, debit: r.amount, credit: 0, description: `Depreciation ${period} — ${r.assetCode} ${r.name}` },
            { accountCode: accumulatedAccountCode, debit: 0, credit: r.amount, description: `Accumulated depreciation — ${r.assetCode}` },
          ]),
        })
        for (const r of list) {
          await tx.finAssetDepreciation.create({ data: { assetId: r.assetId, period, amount: r.amount, bookValue: r.bookValueAfter, journalEntryNo: je?.entryNo ?? null } })
        }
        await tx.finAsset.updateMany({ where: { id: { in: list.map(r => r.assetId) }, accumulatedAccountCode: null }, data: { accumulatedAccountCode } })
        out.push({ siteId, entryNo: je?.entryNo ?? '', amount: Math.round(list.reduce((s, r) => s + r.amount, 0) * 100) / 100, assets: list.length })
      }
      return out
    }, { timeout: 60000 })
    return NextResponse.json({ success: true, data: { period, entries: posted, total: Math.round(rows.reduce((s, r) => s + r.amount, 0) * 100) / 100 } })
  } catch (error: any) {
    const locked = periodLockedBody(error)
    if (locked) return NextResponse.json(locked.body, { status: locked.status })
    if (error?.code === 'P2002') return NextResponse.json({ success: false, error: 'Depreciation for this period was just posted by someone else — refresh' }, { status: 409 })
    console.error('Error posting depreciation:', error)
    return NextResponse.json({ success: false, error: 'Failed to post depreciation' }, { status: 500 })
  }
}
