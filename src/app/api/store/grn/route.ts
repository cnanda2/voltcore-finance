import { NextRequest, NextResponse } from 'next/server'
import { getDbForRequest } from '@/lib/db'
import { assertPermission } from '@/lib/fin-rbac'
import { nextPrefixedCode } from '@/lib/auto-number'
import { postGrnLinesToLedger } from '@/lib/store-ledger'

export const dynamic = 'force-dynamic'

const INCLUDE = {
  site: { select: { id: true, name: true, siteCode: true } },
  job: { select: { id: true, jobCode: true, description: true } },
  po: { select: { id: true, poNo: true, vendorName: true } },
  lines: { include: { item: { select: { id: true, sku: true, name: true } } } },
}

// qtyAccepted defaults to qtyReceived only when genuinely omitted — a caller
// explicitly sending 0 (a fully-rejected line) must not fall back to
// qtyReceived via `||`, since 0 is falsy but a legitimate accepted quantity.
const resolveAccepted = (l: any) => l.qtyAccepted !== undefined && l.qtyAccepted !== null && l.qtyAccepted !== ''
  ? (Number(l.qtyAccepted) || 0)
  : Number(l.qtyReceived) || 0
const acceptedForStock = (l: any) => {
  const inspection = String(l.inspectionStatus || '').toLowerCase()
  const condition = String(l.condition || '').toLowerCase()
  return inspection === 'rejected' || inspection === 'pending' || condition === 'damaged'
    ? 0
    : resolveAccepted(l)
}
const resolveRejected = (l: any) => l.qtyRejected !== undefined && l.qtyRejected !== null && l.qtyRejected !== ''
  ? Number(l.qtyRejected) || 0
  : Math.max(0, (Number(l.qtyReceived) || 0) - acceptedForStock(l))

const given = (v: unknown) => v !== undefined && v !== null && v !== ''

/** First problem with the received lines, or null. */
function checkLines(lines: unknown): string | null {
  if (!Array.isArray(lines) || lines.length === 0) return 'Add at least one item line'
  for (const [i, l] of (lines as any[]).entries()) {
    const n = i + 1
    if (!(Number(l?.itemId) > 0)) return `Line ${n}: select an item`
    const received = Number(l.qtyReceived)
    if (!Number.isFinite(received) || received < 0) return `Line ${n}: received quantity cannot be negative`
    for (const [key, label] of [['qtyAccepted', 'accepted quantity'], ['qtyRejected', 'rejected quantity'], ['rate', 'rate']] as const) {
      if (given(l[key]) && !(Number(l[key]) >= 0)) return `Line ${n}: ${label} cannot be negative`
    }
    if (given(l.qtyAccepted) && Number(l.qtyAccepted) > received) return `Line ${n}: accepted quantity is more than received`
  }
  if (!(lines as any[]).some(l => Number(l.qtyReceived) > 0)) return 'Enter a received quantity on at least one line'
  return null
}

/** Move the PO lines' receivedQty by the accepted quantity of GRN lines (sign +1 adds, -1 reverses). */
async function applyReceived(tx: any, lines: Array<{ poItemId: number | null; qtyAccepted: number }>, sign: 1 | -1) {
  for (const l of lines) {
    if (!l.poItemId || !l.qtyAccepted) continue
    // updateMany: a PO line that no longer exists is simply skipped.
    await tx.finPOItem.updateMany({ where: { id: l.poItemId }, data: { receivedQty: { increment: sign * l.qtyAccepted } } })
  }
}

export async function GET(request: NextRequest) {
  try {
    const pdb = getDbForRequest(request)
    const records = await pdb.finStoreGrn.findMany({ orderBy: { grnDate: 'desc' }, include: INCLUDE })
    return NextResponse.json({ success: true, data: records })
  } catch (error) {
    console.error('Error fetching GRNs:', error)
    return NextResponse.json({ success: false, error: 'Failed to fetch data' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json()
    const pdb = getDbForRequest(request)
    if (!body.siteId) return NextResponse.json({ success: false, error: 'siteId is required' }, { status: 400 })
    const site = await pdb.finSite.findUnique({ where: { id: Number(body.siteId) } })
    const denied = await assertPermission(pdb, body.actor || '', 'INVENTORY_CREATE', { request, module: 'Inventory', siteCode: site?.siteCode ?? null })
    if (!denied.allowed) return NextResponse.json({ success: false, error: denied.reason || 'Not allowed to create GRNs' }, { status: 403 })
    const { lines, ...data } = body
    const lineProblem = checkLines(lines)
    if (lineProblem) return NextResponse.json({ success: false, error: lineProblem }, { status: 400 })
    if (!data.grnNo) {
      const year = new Date().getFullYear()
      data.grnNo = await nextPrefixedCode(pdb, 'finStoreGrn', 'grnNo', `GRN/${year}/`, 4)
    }
    const jobForLedger = data.jobId ? await pdb.finJob.findUnique({ where: { id: Number(data.jobId) }, select: { jobCode: true } }) : null

    // Create + (when posted) ledger posting in one transaction so a Posted
    // GRN is always in stock, never a draft that silently holds inventory.
    const record = await pdb.$transaction(async (tx) => {
      const created = await tx.finStoreGrn.create({
        data: {
          grnNo: data.grnNo,
          grnDate: new Date(data.grnDate || Date.now()),
          poId: data.poId ? Number(data.poId) : null,
          siteId: Number(data.siteId),
          jobId: data.jobId ? Number(data.jobId) : null,
          vendorName: data.vendorName || null,
          dcNo: data.dcNo || null,
          invoiceNo: data.invoiceNo || null,
          timeOfReceipt: data.timeOfReceipt || null,
          projectName: data.projectName || null,
          siteLocation: data.siteLocation || null,
          gateEntryNo: data.gateEntryNo || null,
          vehicleNo: data.vehicleNo || null,
          lrDetails: data.lrDetails || null,
          storeLocation: data.storeLocation || null,
          receivedBy: data.receivedBy || null,
          status: data.status || 'Draft',
          remarks: data.remarks || null,
          lines: lines?.length ? {
            create: lines.map((l: any) => ({
              itemId: Number(l.itemId),
              poItemId: l.poItemId ? Number(l.poItemId) : null,
              qtyOrdered: Number(l.qtyOrdered) || 0,
              qtyReceived: Number(l.qtyReceived) || 0,
              qtyAccepted: acceptedForStock(l),
              qtyRejected: resolveRejected(l),
              rate: Number(l.rate) || 0,
              amount: resolveAccepted(l) * (Number(l.rate) || 0),
              condition: l.condition || 'Good',
              remarks: l.remarks || null,
              materialCategory: l.materialCategory || null,
              storageLocation: l.storageLocation || null,
              batchHeatNo: l.batchHeatNo || null,
              damageTransit: l.damageTransit || null,
              inspectionStatus: l.inspectionStatus || null,
            })),
          } : undefined,
        },
        include: INCLUDE,
      })

      if ((data.status || 'Draft') === 'Posted') {
        await postGrnLinesToLedger(
          tx,
          {
            grnNo: created.grnNo,
            grnDate: created.grnDate,
            lines: created.lines.map((l: any) => ({ ...l, item: l.item })),
          },
          site?.name ?? null,
          site?.siteCode ?? null,
          jobForLedger?.jobCode ?? null,
        )
      }

      // Keeps Purchase's 3-way match (PO line receivedQty) in step with the store.
      await applyReceived(tx, created.lines, 1)
      return created
    })

    return NextResponse.json({ success: true, data: record }, { status: 201 })
  } catch (error) {
    console.error('Error creating GRN:', error)
    return NextResponse.json({ success: false, error: 'Failed to create record' }, { status: 500 })
  }
}

export async function PUT(request: NextRequest) {
  try {
    const body = await request.json()
    const { id, lines, ...data } = body
    if (!id) return NextResponse.json({ success: false, error: 'id is required' }, { status: 400 })
    const pdb = getDbForRequest(request)
    const current = await pdb.finStoreGrn.findUnique({ where: { id: Number(id) }, include: { lines: true } })
    if (!current) return NextResponse.json({ success: false, error: 'GRN not found' }, { status: 404 })
    const site = await pdb.finSite.findUnique({ where: { id: Number(data.siteId ?? current.siteId) } })
    const denied = await assertPermission(pdb, body.actor || '', 'INVENTORY_EDIT', { request, module: 'Inventory', entityId: String(id), siteCode: site?.siteCode ?? null })
    if (!denied.allowed) return NextResponse.json({ success: false, error: denied.reason || 'Not allowed to edit GRNs' }, { status: 403 })
    // A Posted GRN is already in stock: header details can be corrected, but not
    // what was received. Posting itself happens only through /:id/post.
    if (current.status === 'Posted') {
      const moves = lines !== undefined
        || (data.status !== undefined && data.status !== 'Posted')
        || (data.siteId !== undefined && Number(data.siteId) !== current.siteId)
        || (data.poId !== undefined && Number(data.poId || 0) !== (current.poId ?? 0))
      if (moves) return NextResponse.json({ success: false, error: 'A posted GRN is already in stock — its lines, site, PO and status cannot be changed' }, { status: 409 })
    } else if (data.status === 'Posted') {
      return NextResponse.json({ success: false, error: 'Use Post to add this GRN to stock' }, { status: 409 })
    }
    if (lines !== undefined) {
      const lineProblem = checkLines(lines)
      if (lineProblem) return NextResponse.json({ success: false, error: lineProblem }, { status: 400 })
    }
    const record = await pdb.$transaction(async (tx) => {
    if (Array.isArray(lines)) {
      await applyReceived(tx, current.lines, -1)
      await tx.finStoreGrnLine.deleteMany({ where: { grnId: Number(id) } })
    }
    const updated = await tx.finStoreGrn.update({
      where: { id: Number(id) },
      data: {
        ...(data.grnDate ? { grnDate: new Date(data.grnDate) } : {}),
        ...(data.poId !== undefined ? { poId: data.poId ? Number(data.poId) : null } : {}),
        ...(data.siteId !== undefined ? { siteId: Number(data.siteId) } : {}),
        ...(data.jobId !== undefined ? { jobId: data.jobId ? Number(data.jobId) : null } : {}),
        ...(data.vendorName !== undefined ? { vendorName: data.vendorName } : {}),
        ...(data.dcNo !== undefined ? { dcNo: data.dcNo } : {}),
        ...(data.invoiceNo !== undefined ? { invoiceNo: data.invoiceNo } : {}),
        ...(data.timeOfReceipt !== undefined ? { timeOfReceipt: data.timeOfReceipt } : {}),
        ...(data.projectName !== undefined ? { projectName: data.projectName } : {}),
        ...(data.siteLocation !== undefined ? { siteLocation: data.siteLocation } : {}),
        ...(data.gateEntryNo !== undefined ? { gateEntryNo: data.gateEntryNo } : {}),
        ...(data.vehicleNo !== undefined ? { vehicleNo: data.vehicleNo } : {}),
        ...(data.lrDetails !== undefined ? { lrDetails: data.lrDetails } : {}),
        ...(data.storeLocation !== undefined ? { storeLocation: data.storeLocation } : {}),
        ...(data.receivedBy !== undefined ? { receivedBy: data.receivedBy } : {}),
        ...(data.status !== undefined ? { status: data.status } : {}),
        ...(data.remarks !== undefined ? { remarks: data.remarks } : {}),
        lines: lines?.length ? {
          create: lines.map((l: any) => ({
            itemId: Number(l.itemId),
            poItemId: l.poItemId ? Number(l.poItemId) : null,
            qtyOrdered: Number(l.qtyOrdered) || 0,
            qtyReceived: Number(l.qtyReceived) || 0,
            qtyAccepted: acceptedForStock(l),
            qtyRejected: resolveRejected(l),
            rate: Number(l.rate) || 0,
            amount: resolveAccepted(l) * (Number(l.rate) || 0),
            condition: l.condition || 'Good',
            remarks: l.remarks || null,
            materialCategory: l.materialCategory || null,
            storageLocation: l.storageLocation || null,
            batchHeatNo: l.batchHeatNo || null,
            damageTransit: l.damageTransit || null,
            inspectionStatus: l.inspectionStatus || null,
          })),
        } : undefined,
      },
      include: INCLUDE,
    })
    if (Array.isArray(lines)) await applyReceived(tx, updated.lines, 1)
    return updated
    })
    return NextResponse.json({ success: true, data: record })
  } catch (error) {
    console.error('Error updating GRN:', error)
    return NextResponse.json({ success: false, error: 'Failed to update record' }, { status: 500 })
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url)
    const id = searchParams.get('id')
    if (!id) return NextResponse.json({ success: false, error: 'id is required' }, { status: 400 })
    const pdb = getDbForRequest(request)
    const actor = request.headers.get('x-actor-email') || ''
    const denied = await assertPermission(pdb, actor, 'INVENTORY_DELETE', { request, module: 'Inventory', entityId: id })
    if (!denied.allowed) return NextResponse.json({ success: false, error: denied.reason || 'Not allowed to delete GRNs' }, { status: 403 })
    // Remove the stock-ledger lines this GRN posted so the Stock Register
    // stays consistent after a delete (entryNo is deterministic per line).
    const grn = await pdb.finStoreGrn.findUnique({ where: { id: Number(id) }, include: { lines: true } })
    if (!grn) return NextResponse.json({ success: false, error: 'GRN not found' }, { status: 404 })
    const prefix = `SL-${String(grn.grnNo).replace(/[^\w-]/g, '')}-L`
    await pdb.$transaction(async (tx) => {
      await tx.finStockLedger.deleteMany({ where: { entryNo: { startsWith: prefix } } })
      await applyReceived(tx, grn.lines, -1)
      await tx.finStoreGrn.delete({ where: { id: grn.id } })
    })
    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('Error deleting GRN:', error)
    return NextResponse.json({ success: false, error: 'Failed to delete record' }, { status: 500 })
  }
}
