import { NextRequest, NextResponse } from 'next/server'
import { getDbForRequest } from '@/lib/db'
import { assertPermission } from '@/lib/fin-rbac'
import { nextPrefixedCode } from '@/lib/auto-number'
import { postJournalEntry, GL_ACCOUNTS } from '@/lib/gl-posting'
import { accumulatedOf } from '@/lib/fin-assets'
import { periodLockedBody, toISODate } from '@/lib/fin-period-lock'

export const dynamic = 'force-dynamic'

const CATEGORIES = ['Land', 'Buildings', 'Plant & Machinery', 'Vehicles', 'Furniture & Fixtures', 'Office Equipment', 'Computers & IT', 'Tools & Equipment', 'Other']
const METHODS = ['Straight Line', 'Double Declining']
const actorOf = (request: NextRequest, body?: { actor?: string }) => body?.actor || request.headers.get('x-actor-email') || ''
const r2 = (v: number) => Math.round(v * 100) / 100

function shape(a: any) {
  const accumulated = accumulatedOf(a)
  const periods = (a.depreciationLines || []).map((l: any) => l.period).sort()
  return {
    ...a,
    depreciationLines: undefined,
    accumulated,
    bookValue: r2(a.cost - accumulated),
    lastDepreciatedPeriod: periods[periods.length - 1] || null,
    depreciationCount: periods.length,
  }
}

export async function GET(request: NextRequest) {
  try {
    const pdb = getDbForRequest(request)
    const id = new URL(request.url).searchParams.get('id')
    if (id) {
      const a = await pdb.finAsset.findUnique({ where: { id: Number(id) }, include: { depreciationLines: { orderBy: { period: 'asc' } }, site: { select: { siteCode: true, name: true } } } })
      if (!a) return NextResponse.json({ success: false, error: 'Asset not found' }, { status: 404 })
      return NextResponse.json({ success: true, data: { ...shape(a), schedule: a.depreciationLines } })
    }
    const rows = await pdb.finAsset.findMany({
      include: { depreciationLines: { select: { amount: true, period: true } }, site: { select: { siteCode: true, name: true } } },
      orderBy: { assetCode: 'asc' },
    })
    return NextResponse.json({ success: true, data: rows.map(shape), categories: CATEGORIES, methods: METHODS })
  } catch (error) {
    console.error('Error fetching fixed assets:', error)
    return NextResponse.json({ success: false, error: 'Failed to fetch fixed assets' }, { status: 500 })
  }
}

async function validate(pdb: any, body: any) {
  const name = String(body.name ?? '').trim()
  if (name.length < 2) return { error: 'Asset name is required' } as const
  const category = String(body.category ?? '').trim()
  if (!category) return { error: 'Category is required' } as const
  const acquisitionDate = toISODate(body.acquisitionDate)
  if (!acquisitionDate) return { error: 'Acquisition date is required' } as const
  const cost = Number(body.cost)
  if (!(cost > 0)) return { error: 'Cost must be greater than zero' } as const
  const salvageValue = Number(body.salvageValue) || 0
  if (salvageValue < 0 || salvageValue >= cost) return { error: 'Salvage value must be at least 0 and less than cost' } as const
  const usefulLife = Number(body.usefulLife)
  if (!Number.isInteger(usefulLife) || usefulLife < 1 || usefulLife > 100) return { error: 'Useful life must be a whole number of years (1–100)' } as const
  const depreciationMethod = METHODS.includes(body.depreciationMethod) ? body.depreciationMethod : 'Straight Line'
  const openingAccumulated = Number(body.openingAccumulated) || 0
  if (openingAccumulated < 0 || openingAccumulated > cost - salvageValue) return { error: 'Opening accumulated depreciation must be between 0 and (cost − salvage)' } as const
  const assetAccountCode = String(body.assetAccountCode || GL_ACCOUNTS.FIXED_ASSETS).trim()
  if (!(await pdb.finAccount.findUnique({ where: { accountCode: assetAccountCode } }))) return { error: `Asset account ${assetAccountCode} not found` } as const
  let siteId: number | null = null
  if (body.siteId) {
    siteId = Number(body.siteId)
    if (!(await pdb.finSite.findUnique({ where: { id: siteId } }))) return { error: 'Selected site was not found' } as const
  }
  return {
    name, category, acquisitionDate: new Date(`${acquisitionDate}T00:00:00Z`), cost: r2(cost), salvageValue: r2(salvageValue), usefulLife,
    depreciationMethod, openingAccumulated: r2(openingAccumulated), assetAccountCode, siteId, finSiteId: siteId,
    serialNo: String(body.serialNo || '').trim() || null,
    custodian: String(body.custodian || '').trim() || null,
    jobCode: String(body.jobCode || '').trim() || null,
    costCenter: String(body.costCenter || '').trim() || null,
    department: String(body.department || '').trim() || null,
  } as const
}

// POST — register an asset. Optional `postAcquisition: { creditAccountCode }`
// also books Dr asset account / Cr that account for the cost.
export async function POST(request: NextRequest) {
  try {
    const body = await request.json()
    const pdb = getDbForRequest(request)
    const actor = actorOf(request, body)
    const denied = await assertPermission(pdb, actor, 'GL_CREATE', { request, module: 'GL', entityId: 'fixed-asset' })
    if (!denied.allowed) return NextResponse.json({ success: false, error: denied.reason || 'Not allowed to register assets' }, { status: 403 })
    const v = await validate(pdb, body)
    if ('error' in v) return NextResponse.json({ success: false, error: v.error }, { status: 400 })
    const creditAccountCode = body.postAcquisition?.creditAccountCode ? String(body.postAcquisition.creditAccountCode).trim() : null
    if (creditAccountCode) {
      if (!v.siteId) return NextResponse.json({ success: false, error: 'Select a site to post the acquisition entry' }, { status: 400 })
      if (!(await pdb.finAccount.findUnique({ where: { accountCode: creditAccountCode } }))) return NextResponse.json({ success: false, error: `Account ${creditAccountCode} not found` }, { status: 400 })
    }
    const record = await pdb.$transaction(async (tx) => {
      const assetCode = await nextPrefixedCode(tx, 'finAsset', 'assetCode', 'FA-', 4)
      const created = await tx.finAsset.create({ data: { assetCode, ...v, createdBy: actor || null } })
      if (creditAccountCode) {
        await postJournalEntry(tx, {
          prefix: 'JE-FA', voucherType: 'Journal', entryDate: v.acquisitionDate, siteId: v.siteId, jobCode: v.jobCode, poNo: 'NA',
          description: `Acquisition of ${assetCode} — ${v.name}`, reference: `${assetCode}-ACQ`,
          lines: [
            { accountCode: v.assetAccountCode, debit: v.cost, credit: 0 },
            { accountCode: creditAccountCode, debit: 0, credit: v.cost },
          ],
        })
      }
      return created
    })
    return NextResponse.json({ success: true, data: record }, { status: 201 })
  } catch (error) {
    const locked = periodLockedBody(error)
    if (locked) return NextResponse.json(locked.body, { status: locked.status })
    console.error('Error creating fixed asset:', error)
    return NextResponse.json({ success: false, error: 'Failed to register asset' }, { status: 500 })
  }
}

export async function PUT(request: NextRequest) {
  try {
    const body = await request.json()
    const id = Number(body.id)
    if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ success: false, error: 'id is required' }, { status: 400 })
    const pdb = getDbForRequest(request)
    const denied = await assertPermission(pdb, actorOf(request, body), 'GL_EDIT', { request, module: 'GL', entityId: `fixed-asset-${id}` })
    if (!denied.allowed) return NextResponse.json({ success: false, error: denied.reason || 'Not allowed to edit assets' }, { status: 403 })
    const existing = await pdb.finAsset.findUnique({ where: { id }, include: { _count: { select: { depreciationLines: true } } } })
    if (!existing) return NextResponse.json({ success: false, error: 'Asset not found' }, { status: 404 })
    if (existing.status === 'Disposed') return NextResponse.json({ success: false, error: 'A disposed asset cannot be edited' }, { status: 400 })
    const v = await validate(pdb, { ...existing, ...body })
    if ('error' in v) return NextResponse.json({ success: false, error: v.error }, { status: 400 })
    if (existing._count.depreciationLines > 0) {
      const locked = (['cost', 'salvageValue', 'usefulLife', 'depreciationMethod', 'openingAccumulated'] as const)
        .filter(k => String((v as any)[k]) !== String((existing as any)[k]))
      if (locked.length || v.acquisitionDate.getTime() !== new Date(existing.acquisitionDate).getTime()) {
        return NextResponse.json({ success: false, error: 'Depreciation has already been posted — cost, salvage, life, method, opening depreciation and acquisition date can no longer change' }, { status: 400 })
      }
    }
    const record = await pdb.finAsset.update({ where: { id }, data: v })
    return NextResponse.json({ success: true, data: record })
  } catch (error) {
    console.error('Error updating fixed asset:', error)
    return NextResponse.json({ success: false, error: 'Failed to update asset' }, { status: 500 })
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const id = Number(new URL(request.url).searchParams.get('id'))
    if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ success: false, error: 'id is required' }, { status: 400 })
    const pdb = getDbForRequest(request)
    const denied = await assertPermission(pdb, actorOf(request), 'GL_DELETE', { request, module: 'GL', entityId: `fixed-asset-${id}` })
    if (!denied.allowed) return NextResponse.json({ success: false, error: denied.reason || 'Not allowed to delete assets' }, { status: 403 })
    const a = await pdb.finAsset.findUnique({ where: { id }, include: { _count: { select: { depreciationLines: true } } } })
    if (!a) return NextResponse.json({ success: false, error: 'Asset not found' }, { status: 404 })
    if (a._count.depreciationLines > 0 || a.status === 'Disposed') {
      return NextResponse.json({ success: false, error: 'This asset has depreciation or disposal posted — dispose or retire it instead of deleting' }, { status: 409 })
    }
    const acquisition = await pdb.finJournalEntry.findFirst({ where: { reference: `${a.assetCode}-ACQ`, status: 'Posted' }, select: { entryNo: true } })
    if (acquisition) {
      return NextResponse.json({ success: false, error: `Its purchase was posted in ${acquisition.entryNo} — reverse that journal first, or retire the asset instead` }, { status: 409 })
    }
    await pdb.finAsset.delete({ where: { id } })
    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('Error deleting fixed asset:', error)
    return NextResponse.json({ success: false, error: 'Failed to delete asset' }, { status: 500 })
  }
}
