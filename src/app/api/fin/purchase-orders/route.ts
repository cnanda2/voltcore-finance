import { NextRequest, NextResponse } from 'next/server'
import { getDbForRequest } from '@/lib/db'
import { notifyFinance, deriveFinYear, FIN_TEAM, inr } from '@/lib/notification-bus'
import { nextSeriesCode, withCodeRetry, isBlank } from '@/lib/auto-number'
import { checkPo, checkPoValues, poDependents, vendorIdForName, denyUnlessAdmin, approvedTaxCode } from '@/lib/po-rules'
import { poBreakdown, round2 } from '@/lib/po-match'

export const dynamic = 'force-dynamic'

const bad = (error: string, status = 400) => NextResponse.json({ success: false, error }, { status })
const NO_CODE = 'GST comes from an approved tax code — choose one'
const BAD_CODE = 'That tax code is not approved'

function checkItems(items: any[]): string | null {
  if (!items.length) return 'A PO needs at least one line'
  const wrong = items.find(i => !String(i?.description ?? '').trim() || !(Number(i?.quantity) > 0) || !(Number(i?.unitRate) >= 0))
  return wrong ? 'Each PO line needs a description, a quantity above zero and a rate of zero or more' : null
}

/** Only the columns of a PO line; tax and total are always worked out here. */
const lineData = (i: any, taxPercent: number) => ({
  description: String(i.description).trim(),
  unitOfMeasure: String(i.unitOfMeasure || 'Nos'),
  quantity: Number(i.quantity),
  unitRate: Number(i.unitRate),
  taxPercent,
  total: round2(Number(i.quantity) * Number(i.unitRate)),
})

export async function GET(request: NextRequest) {
  try {
    const pdb = getDbForRequest(request)
    const records = await pdb.finPurchaseOrder.findMany({
      orderBy: { date: 'desc' },
      include: {
        site: { include: { customer: { select: { id: true, name: true } } } },
        items: { orderBy: { id: 'asc' } },
        // For the PO Register: goods receipts and bills raised against each order.
        storeGrns: { select: { id: true, grnNo: true, grnDate: true, status: true, dcNo: true }, orderBy: { id: 'asc' } },
        accountsPayables: { select: { id: true, billNo: true, billDate: true, status: true, amount: true, totalAmount: true }, orderBy: { id: 'asc' } },
      },
    })
    return NextResponse.json({ success: true, data: records })
  } catch (error) {
    console.error('Error fetching:', error)
    return NextResponse.json({ success: false, error: 'Failed to fetch data' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  const denied = denyUnlessAdmin(request)
  if (denied) return denied
  try {
    const body = await request.json()
    const missing = ['siteId', 'jobCode'].filter(k => body[k] === undefined || body[k] === null || body[k] === '')
    if (missing.length) return NextResponse.json({ success: false, error: `Missing required fields: ${missing.join(', ')}` }, { status: 400 })
    const pdb = getDbForRequest(request)
    const { actor, taxCodeId, ...createData } = body
    const problem = await checkPo(pdb, createData)
    if (problem) return NextResponse.json({ success: false, error: problem }, { status: 400 })
    if (!createData.vendorId) createData.vendorId = await vendorIdForName(pdb, createData.vendorName)
    const tax = taxCodeId ? await approvedTaxCode(pdb, taxCodeId) : null
    if (taxCodeId && !tax) return bad(BAD_CODE)
    const items: any[] | null = Array.isArray(createData.items) ? createData.items : null
    if (!tax && (Number(createData.taxAmount) > 0 || items?.some(i => Number(i?.taxPercent) > 0))) return bad(NO_CODE)
    if (tax && !items) return bad('GST needs the PO lines it applies to')
    if (items) {
      const lineProblem = checkItems(items)
      if (lineProblem) return bad(lineProblem)
      const lines = items.map(i => lineData(i, tax?.rate ?? 0))
      const subtotal = round2(lines.reduce((s, l) => s + l.total, 0))
      const taxAmount = round2((subtotal * (tax?.rate ?? 0)) / 100)
      createData.subtotal = subtotal
      createData.taxAmount = taxAmount
      if (tax || createData.totalAmount === undefined) createData.totalAmount = round2(subtotal + taxAmount)
      createData.items = { create: lines }
    }
    const record = isBlank(createData.poNo)
      ? await withCodeRetry(() => nextSeriesCode(pdb, 'po'), (poNo) => pdb.finPurchaseOrder.create({ data: { ...createData, poNo } }))
      : await pdb.finPurchaseOrder.create({ data: createData })
    const site = await pdb.finSite.findUnique({ where: { id: Number(record.siteId) } }).catch(() => null)
    notifyFinance(pdb, {
      entityType: 'FinPurchaseOrder',
      entityId: String(record.id),
      templateCode: 'PO_CREATED',
      vars: { poNo: record.poNo, vendor: record.vendorName, amount: inr(record.totalAmount), siteCode: site?.siteCode || '' },
      title: `New Purchase Order ${record.poNo}`,
      message: `${record.vendorName} — ${inr(record.totalAmount)}${site?.siteCode ? ` • ${site.siteCode}` : ''}`,
      type: 'info',
      priority: 'P2',
      siteCode: site?.siteCode || null,
      jobCode: record.jobCode || null,
      finYear: deriveFinYear(record.date),
      amount: record.totalAmount,
      link: 'fin-purchase-orders',
      actorEmail: actor || request.headers.get('x-actor-email') || null,
      recipients: FIN_TEAM(site?.siteCode),
    })
    return NextResponse.json({ success: true, data: record }, { status: 201 })
  } catch (error: any) {
    if (error?.code === 'P2002') return NextResponse.json({ success: false, error: 'A purchase order with this PO number already exists' }, { status: 409 })
    console.error('Error creating:', error)
    return NextResponse.json({ success: false, error: 'Failed to create record' }, { status: 500 })
  }
}

export async function PUT(request: NextRequest) {
  const denied = denyUnlessAdmin(request)
  if (denied) return denied
  try {
    const body = await request.json()
    const { id, actor: _actor, items: newItems, taxCodeId, storeGrns: _grns, accountsPayables: _bills, site: _site, ...data } = body
    if (!id) return NextResponse.json({ success: false, error: 'id is required' }, { status: 400 })
    const pdb = getDbForRequest(request)
    const current = await pdb.finPurchaseOrder.findUnique({ where: { id: Number(id) } })
    if (!current) return NextResponse.json({ success: false, error: 'Purchase order not found' }, { status: 404 })
    // Partial updates (e.g. status-only advances) are validated against the merged record
    const merged: Record<string, unknown> = { ...current, ...data }
    delete merged.id
    delete merged.createdAt
    delete merged.updatedAt
    // Validate only what this edit changes, so an older record with a gap can
    // still have its status advanced.
    const changed = (k: string) => data[k] !== undefined && data[k] !== (current as any)[k]
    const problem = ['vendorName', 'siteId', 'jobCode'].some(changed)
      ? await checkPo(pdb, { ...merged, status: changed('status') ? data.status : undefined })
      : checkPoValues(Object.fromEntries(Object.entries(data).filter(([k]) => changed(k))))
    if (problem) return NextResponse.json({ success: false, error: problem }, { status: 400 })
    // Tax figures are derived from the tax code, never typed in.
    if (Number(data.taxAmount) > 0 && Number(data.taxAmount) !== current.taxAmount) return bad(NO_CODE)
    // The PO form has no vendor id field: keep the link, or re-resolve it if the vendor changed.
    if (!data.vendorId) {
      merged.vendorId = data.vendorName && data.vendorName !== current.vendorName ? await vendorIdForName(pdb, data.vendorName) : current.vendorId
    }
    if (newItems === undefined && taxCodeId === undefined) {
      const record = await pdb.finPurchaseOrder.update({ where: { id: current.id }, data: merged })
      return NextResponse.json({ success: true, data: record })
    }

    // ── line or GST change: keep received lines, recompute the totals ──
    const existing = await pdb.finPOItem.findMany({ where: { poId: current.id }, include: { _count: { select: { grnLines: true } } }, orderBy: { id: 'asc' } })
    const lines: any[] = Array.isArray(newItems) ? newItems : existing
    const lineProblem = checkItems(lines)
    if (lineProblem) return bad(lineProblem)
    const byId = new Map(existing.map(l => [l.id, l]))
    const kept = new Set<number>()
    for (const l of lines) {
      if (!l.id) continue
      const old = byId.get(Number(l.id))
      if (!old) return bad('A line does not belong to this PO')
      if (Number(l.quantity) < old.receivedQty) return bad(`${old.description}: ${old.receivedQty} already received, so the quantity cannot be lower`, 409)
      kept.add(old.id)
    }
    const removed = existing.filter(l => !kept.has(l.id))
    const held = removed.find(l => l.receivedQty > 0 || l._count.grnLines > 0)
    if (held) return bad(`${held.description} has a goods receipt and cannot be removed`, 409)

    // taxCodeId: a number applies that code, null removes GST, absent keeps what each line has.
    const tax = taxCodeId ? await approvedTaxCode(pdb, taxCodeId) : null
    if (taxCodeId && !tax) return bad(BAD_CODE)
    const commonRate = existing[0]?.taxPercent ?? 0
    const rateFor = (l: any) => taxCodeId !== undefined ? tax?.rate ?? 0 : byId.get(Number(l.id))?.taxPercent ?? commonRate
    const rows = lines.map(l => ({ id: l.id ? Number(l.id) : null, data: lineData(l, rateFor(l)) }))
    const subtotal = round2(rows.reduce((s, r) => s + r.data.total, 0))
    const charges = current.subtotal ? poBreakdown({ ...current, items: existing }).charges : 0
    const chargeRate = taxCodeId !== undefined ? tax?.rate ?? 0 : commonRate
    const taxAmount = round2(rows.reduce((s, r) => s + (r.data.total * r.data.taxPercent) / 100, 0) + (charges * chargeRate) / 100)

    const record = await pdb.$transaction(async tx => {
      if (removed.length) await tx.finPOItem.deleteMany({ where: { id: { in: removed.map(l => l.id) } } })
      for (const row of rows) {
        if (row.id) await tx.finPOItem.update({ where: { id: row.id }, data: row.data })
        else await tx.finPOItem.create({ data: { ...row.data, poId: current.id } })
      }
      return tx.finPurchaseOrder.update({ where: { id: current.id }, data: { ...merged, subtotal, taxAmount, totalAmount: round2(subtotal + charges + taxAmount) } })
    })
    return NextResponse.json({ success: true, data: record })
  } catch (error: any) {
    if (error?.code === 'P2002') return NextResponse.json({ success: false, error: 'A purchase order with this PO number already exists' }, { status: 409 })
    console.error('Error updating:', error)
    return NextResponse.json({ success: false, error: 'Failed to update record' }, { status: 500 })
  }
}

export async function DELETE(request: NextRequest) {
  const denied = denyUnlessAdmin(request)
  if (denied) return denied
  try {
    const { searchParams } = new URL(request.url)
    const pdb = getDbForRequest(request)
    const ids = searchParams.get('ids')
    if (ids) {
      const idList = ids.split(',').map(Number).filter(Boolean)
      if (idList.length === 0) return NextResponse.json({ success: false, error: 'No valid ids' }, { status: 400 })
      const held = await poDependents(pdb, idList)
      if (held.length) return NextResponse.json({ success: false, error: `Cannot delete — linked documents exist for ${held.join('; ')}` }, { status: 409 })
      const result = await pdb.finPurchaseOrder.deleteMany({ where: { id: { in: idList } } })
      return NextResponse.json({ success: true, deleted: result.count })
    }
    const id = searchParams.get('id')
    if (!id) return NextResponse.json({ success: false, error: 'id is required' }, { status: 400 })
    const exists = await pdb.finPurchaseOrder.findUnique({ where: { id: Number(id) }, select: { id: true } })
    if (!exists) return NextResponse.json({ success: false, error: 'Purchase order not found' }, { status: 404 })
    const held = await poDependents(pdb, [exists.id])
    if (held.length) return NextResponse.json({ success: false, error: `Cannot delete — linked documents exist for ${held[0]}` }, { status: 409 })
    await pdb.finPurchaseOrder.delete({ where: { id: exists.id } })
    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('Error deleting:', error)
    return NextResponse.json({ success: false, error: 'Failed to delete record' }, { status: 500 })
  }
}
