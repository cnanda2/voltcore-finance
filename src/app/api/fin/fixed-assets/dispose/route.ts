import { NextRequest, NextResponse } from 'next/server'
import { getDbForRequest } from '@/lib/db'
import { assertPermission } from '@/lib/fin-rbac'
import { postJournalEntry } from '@/lib/gl-posting'
import { accumulatedOf } from '@/lib/fin-assets'
import { periodLockedBody, toISODate } from '@/lib/fin-period-lock'

export const dynamic = 'force-dynamic'

const r2 = (v: number) => Math.round(v * 100) / 100

// POST { id, date, saleAmount, bankAccountCode, gainLossAccountCode, accumulatedAccountCode?, siteId?, actor }
//   Dr Bank (sale proceeds) + Dr Accumulated Depreciation / Cr Asset (cost)
//   difference → Cr gain or Dr loss on the gain/loss account.
export async function POST(request: NextRequest) {
  try {
    const body = await request.json()
    const pdb = getDbForRequest(request)
    const actor = body.actor || request.headers.get('x-actor-email') || ''
    const id = Number(body.id)
    const denied = await assertPermission(pdb, actor, 'GL_APPROVE', { request, module: 'GL', entityId: `fixed-asset-${id}` })
    if (!denied.allowed) return NextResponse.json({ success: false, error: denied.reason || 'Only finance approvers can dispose assets' }, { status: 403 })

    const asset = await pdb.finAsset.findUnique({ where: { id }, include: { depreciationLines: { select: { amount: true, period: true } } } })
    if (!asset) return NextResponse.json({ success: false, error: 'Asset not found' }, { status: 404 })
    if (asset.status === 'Disposed') return NextResponse.json({ success: false, error: 'Asset is already disposed' }, { status: 400 })
    const date = toISODate(body.date)
    if (!date) return NextResponse.json({ success: false, error: 'Disposal date is required' }, { status: 400 })
    if (date < toISODate(asset.acquisitionDate)!) return NextResponse.json({ success: false, error: 'Disposal date cannot be before acquisition' }, { status: 400 })
    const saleAmount = r2(Math.max(0, Number(body.saleAmount) || 0))
    const siteId = asset.siteId || (body.siteId ? Number(body.siteId) : null)
    if (!siteId) return NextResponse.json({ success: false, error: 'This asset has no site — choose one to book the disposal under' }, { status: 400 })

    const accumulated = accumulatedOf(asset)
    const accumulatedAccountCode = asset.accumulatedAccountCode || String(body.accumulatedAccountCode || '').trim()
    if (accumulated > 0 && !accumulatedAccountCode) return NextResponse.json({ success: false, error: 'Select the accumulated depreciation account' }, { status: 400 })
    const bankAccountCode = String(body.bankAccountCode || '').trim()
    if (saleAmount > 0 && !bankAccountCode) return NextResponse.json({ success: false, error: 'Select the account that received the sale proceeds' }, { status: 400 })
    const gainLossAccountCode = String(body.gainLossAccountCode || '').trim()
    const result = r2(saleAmount + accumulated - asset.cost) // + gain, − loss
    if (Math.abs(result) >= 0.01 && !gainLossAccountCode) return NextResponse.json({ success: false, error: 'Select the gain / loss on disposal account' }, { status: 400 })

    const lines = [
      ...(saleAmount > 0 ? [{ accountCode: bankAccountCode, debit: saleAmount, credit: 0, description: 'Sale proceeds' }] : []),
      ...(accumulated > 0 ? [{ accountCode: accumulatedAccountCode, debit: accumulated, credit: 0, description: 'Accumulated depreciation written back' }] : []),
      { accountCode: asset.assetAccountCode, debit: 0, credit: asset.cost, description: 'Asset cost removed' },
      ...(result >= 0.01 ? [{ accountCode: gainLossAccountCode, debit: 0, credit: result, description: 'Gain on disposal' }] : []),
      ...(result <= -0.01 ? [{ accountCode: gainLossAccountCode, debit: -result, credit: 0, description: 'Loss on disposal' }] : []),
    ]
    const codes = [...new Set(lines.map(l => l.accountCode))]
    const found = await pdb.finAccount.findMany({ where: { accountCode: { in: codes } }, select: { accountCode: true } })
    const missing = codes.filter(c => !found.some(f => f.accountCode === c))
    if (missing.length) return NextResponse.json({ success: false, error: `Unknown account code(s): ${missing.join(', ')}` }, { status: 400 })

    const updated = await pdb.$transaction(async (tx) => {
      const je = await postJournalEntry(tx, {
        prefix: 'JE-FA', voucherType: 'Journal', entryDate: new Date(`${date}T00:00:00Z`), siteId, poNo: 'NA',
        description: `Disposal of ${asset.assetCode} — ${asset.name}`, reference: `${asset.assetCode}-DISP`, lines,
      })
      return tx.finAsset.update({
        where: { id },
        data: { status: 'Disposed', disposedDate: new Date(`${date}T00:00:00Z`), disposalAmount: saleAmount, disposalEntryNo: je?.entryNo ?? null, accumulatedAccountCode: accumulatedAccountCode || null },
      })
    })
    return NextResponse.json({ success: true, data: { ...updated, gainLoss: result } })
  } catch (error) {
    const locked = periodLockedBody(error)
    if (locked) return NextResponse.json(locked.body, { status: locked.status })
    console.error('Error disposing asset:', error)
    return NextResponse.json({ success: false, error: 'Failed to dispose asset' }, { status: 500 })
  }
}
