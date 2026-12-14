import { NextRequest, NextResponse } from 'next/server'
import { getDbForRequest } from '@/lib/db'
import { nextSeriesCode } from '@/lib/auto-number'
import { notifyFinance, deriveFinYear, FIN_TEAM, inr } from '@/lib/notification-bus'
import { denyUnlessAdmin, approvedTaxCode } from '@/lib/po-rules'
import { canAwardRfq, allocateAllToVendor, summariseAllocation, DEAD_PO_STATUSES, type Allocation } from '@/lib/rfq-evaluation'
import { remapDanglingBids } from '@/lib/rfq-bid-repair'

export const dynamic = 'force-dynamic'

const fail = (error: string, status = 400) => NextResponse.json({ success: false, error }, { status })
const round2 = (n: number) => Math.round(n * 100) / 100

class AwardConflict extends Error {}

// POST /api/procurement/rfqs/:id/award
//
// Awards the RFQ as management decided and raises the Purchase Orders, all in
// one transaction, so an RFQ is never left Awarded without its POs (or vice
// versa). Two ways to decide:
//
//   Best fit:   { vendorId }                         → one PO, every line that vendor priced
//   Line-wise:  { allocations: [{ lineItemId, vendorId }] } → one PO per vendor chosen
//
// The system never picks the vendor. Lines not allocated are left off every PO
// and reported back in `unallocatedLines`.
//
// Shared PO fields: siteId, jobCode, date?, costCenter?, department?,
// projectManager?, paymentTerms?, instructions?, taxCodeId?, awardNote?, actor?
// Per vendor: freightByVendor?: { [vendorId]: number }
export async function POST(request: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  // Awarding raises purchase orders.
  const denied = denyUnlessAdmin(request)
  if (denied) return denied
  try {
    const { id } = await ctx.params
    const rfqId = Number(id)
    if (!Number.isInteger(rfqId)) return fail('Invalid id')
    const body = await request.json()
    const pdb = getDbForRequest(request)

    const rfq = await pdb.finRFQ.findUnique({ where: { id: rfqId }, include: { lineItems: { orderBy: { id: 'asc' } }, bids: true } })
    if (!rfq) return fail('RFQ not found', 404)
    // Bids saved before line-item ids were stable point at ids this RFQ no
    // longer owns; re-link them the same way the comparison screen does, so the
    // allocation it sent matches the bids priced here.
    remapDanglingBids(rfq.lineItems, rfq.bids)
    // An Awarded RFQ with no live PO (old flow, or its PO was cancelled,
    // rejected or deleted) can be awarded again. The PO check below rejects it
    // while a live PO exists.
    if (!canAwardRfq(rfq.status, 0)) return fail(`A ${rfq.status} RFQ cannot be awarded`, 409)

    const existingPo = await pdb.finPurchaseOrder.findFirst({
      where: {
        OR: [{ rfqId }, { descriptionOfWork: { startsWith: `${rfq.rfqNo} — ` } }],
        status: { notIn: DEAD_PO_STATUSES },
      },
      select: { poNo: true },
    })
    if (existingPo) return fail(`PO ${existingPo.poNo} has already been raised for ${rfq.rfqNo}`, 409)

    // ── Work out the allocation management chose ─────────────────────────
    let allocations: Allocation[]
    if (Array.isArray(body.allocations)) {
      allocations = body.allocations.map((a: any) => ({ lineItemId: Number(a?.lineItemId), vendorId: Number(a?.vendorId) }))
    } else if (body.vendorId !== undefined) {
      const vendorId = Number(body.vendorId)
      if (!Number.isInteger(vendorId) || vendorId <= 0) return fail('Select the vendor to award')
      allocations = allocateAllToVendor(rfq.lineItems, rfq.bids, vendorId)
      if (!allocations.length) return fail('This vendor has no priced bid on the RFQ — record their response first')
    } else {
      return fail('Choose a vendor for the whole RFQ, or a vendor for each line')
    }
    if (!allocations.length) return fail('Award at least one line')

    const lineIds = new Set(rfq.lineItems.map(l => l.id))
    const seen = new Set<number>()
    for (const a of allocations) {
      if (!Number.isInteger(a.lineItemId) || !lineIds.has(a.lineItemId)) return fail('An awarded line does not belong to this RFQ')
      if (seen.has(a.lineItemId)) return fail('A line can only be awarded to one vendor')
      seen.add(a.lineItemId)
      if (!Number.isInteger(a.vendorId) || !rfq.vendorIds.includes(a.vendorId)) return fail('A line was awarded to a vendor who was not invited to the RFQ')
    }

    const vendorIds = [...new Set(allocations.map(a => a.vendorId))]
    const vendors = await pdb.finVendor.findMany({ where: { id: { in: vendorIds } }, select: { id: true, name: true, address: true } })
    if (vendors.length !== vendorIds.length) return fail('A chosen vendor is missing from the vendor master')
    const vendorById = new Map(vendors.map(v => [v.id, v]))

    // ── Shared PO fields ─────────────────────────────────────────────────
    const siteId = Number(body.siteId)
    const jobCode = String(body.jobCode ?? '').trim()
    if (!Number.isInteger(siteId) || siteId <= 0 || !jobCode) return fail('Site and Job Code are required')
    const site = await pdb.finSite.findUnique({ where: { id: siteId } })
    if (!site) return fail('Site not found')
    const job = await pdb.finJob.findUnique({ where: { jobCode }, select: { siteId: true } })
    if (!job) return fail('Job not found')
    if (job.siteId !== siteId) return fail(`Job ${jobCode} does not belong to the selected site`)

    const taxCode = body.taxCodeId ? await approvedTaxCode(pdb, body.taxCodeId) : null
    if (body.taxCodeId && !taxCode) return fail('That tax code is not approved')
    if (!taxCode && body.taxPercent != null && body.taxPercent !== '' && Number(body.taxPercent) !== 0) return fail('GST comes from an approved tax code — choose one')
    const taxPercent = taxCode?.rate ?? 0
    const freightByVendor: Record<number, number> = {}
    // Back-compat: a single `freight` applies to a best-fit (single-vendor) award.
    if (body.freight != null && body.freight !== '' && vendorIds.length === 1) freightByVendor[vendorIds[0]] = Number(body.freight)
    for (const [k, v] of Object.entries(body.freightByVendor ?? {})) freightByVendor[Number(k)] = Number(v)
    for (const v of Object.values(freightByVendor)) if (!Number.isFinite(v) || v < 0) return fail('Freight cannot be negative')
    const date = body.date ? new Date(body.date) : new Date()
    if (isNaN(date.getTime())) return fail('Invalid PO date')
    const awardNote = body.awardNote ? String(body.awardNote).trim() || null : null

    // Prices every vendor's share; rejects lines given to a vendor who didn't price them.
    const summary = summariseAllocation(rfq.lineItems, rfq.bids, allocations, freightByVendor, taxPercent)
    if (summary.invalid.length) return fail('A line was awarded to a vendor who did not quote a price for it')

    const sharedTerms = [
      body.paymentTerms ? String(body.paymentTerms) : '',
      body.instructions ? String(body.instructions) : '',
      awardNote ? `Award note: ${awardNote}` : '',
      taxCode ? `GST as per tax code ${taxCode.code}` : '',
      `Against ${rfq.rfqNo}`,
    ].filter(Boolean)

    // ── One transaction: status flip, one PO per vendor, line awards ─────
    const runAward = () => pdb.$transaction(async tx => {
      // Lock the RFQ row so two awards of the same RFQ run one after the other,
      // then re-check under the lock that it is still awardable with no PO.
      await tx.$queryRaw`SELECT "id" FROM "FinRFQ" WHERE "id" = ${rfqId} FOR UPDATE`
      const current = await tx.finRFQ.findUnique({ where: { id: rfqId }, select: { status: true } })
      const livePoCount = await tx.finPurchaseOrder.count({ where: { rfqId, status: { notIn: DEAD_PO_STATUSES } } })
      if (!current || !canAwardRfq(current.status, livePoCount)) throw new AwardConflict()
      await tx.finRFQ.update({ where: { id: rfqId }, data: { status: 'Awarded', awardNote } })
      // A re-award replaces the previous one: clear the old winners first, so a
      // line left out this time does not still show the cancelled PO's vendor.
      await tx.finRFQLineItem.updateMany({ where: { rfqId }, data: { awardedVendorId: null, awardedPoId: null } })
      const created: Awaited<ReturnType<typeof tx.finPurchaseOrder.create>>[] = []
      for (const share of summary.byVendor) {
        const vendor = vendorById.get(share.vendorId)!
        const items = share.lineItemIds.map(lineId => {
          const li = rfq.lineItems.find(l => l.id === lineId)!
          const bid = rfq.bids.find(b => b.vendorId === share.vendorId && b.lineItemId === lineId && b.unitPrice > 0)!
          return { description: li.description, unitOfMeasure: li.unit, quantity: li.qty, unitRate: bid.unitPrice, taxPercent, total: round2(bid.unitPrice * li.qty) }
        })
        const terms = [share.freight ? `Freight & handling ${inr(share.freight)}` : '', ...sharedTerms].filter(Boolean).join(' • ')
        const poNo = await nextSeriesCode(tx, 'po')
        const po = await tx.finPurchaseOrder.create({
          data: {
            poNo,
            rfqId,
            vendorId: String(share.vendorId),
            vendorName: vendor.name,
            vendorAddress: vendor.address ?? null,
            siteId,
            jobCode,
            costCenter: body.costCenter ? String(body.costCenter).trim() || null : null,
            department: body.department ? String(body.department).trim() || null : null,
            projectManager: body.projectManager ? String(body.projectManager).trim() || null : null,
            date,
            descriptionOfWork: `${rfq.rfqNo} — ${rfq.description || ''}`.trim(),
            termsConditions: terms,
            subtotal: share.subtotal,
            taxAmount: share.tax,
            totalAmount: share.total,
            status: 'Pending Approval',
            items: { create: items },
          },
        })
        await tx.finRFQLineItem.updateMany({
          where: { id: { in: share.lineItemIds } },
          data: { awardedVendorId: share.vendorId, awardedPoId: po.id },
        })
        created.push(po)
      }
      return created
    })

    // PO numbers are generated inside the transaction; retry it if another
    // request took the same number first (P2002), as withCodeRetry does.
    let pos: Awaited<ReturnType<typeof runAward>> | null = null
    let lastErr: unknown
    for (let attempt = 0; attempt < 4 && !pos; attempt++) {
      try { pos = await runAward() } catch (e: any) {
        if (e?.code !== 'P2002') throw e
        lastErr = e
      }
    }
    if (!pos) throw lastErr

    for (const po of pos) {
      notifyFinance(pdb, {
        entityType: 'FinPurchaseOrder',
        entityId: String(po.id),
        templateCode: 'PO_CREATED',
        vars: { poNo: po.poNo, vendor: po.vendorName, amount: inr(po.totalAmount), siteCode: site.siteCode || '' },
        title: `New Purchase Order ${po.poNo}`,
        message: `${po.vendorName} — ${inr(po.totalAmount)} • awarded from ${rfq.rfqNo}${site.siteCode ? ` • ${site.siteCode}` : ''}`,
        type: 'info',
        priority: 'P2',
        siteCode: site.siteCode || null,
        jobCode: po.jobCode || null,
        finYear: deriveFinYear(po.date),
        amount: po.totalAmount,
        link: 'fin-purchase-orders',
        actorEmail: body.actor || request.headers.get('x-actor-email') || null,
        recipients: FIN_TEAM(site.siteCode),
      })
    }

    const updated = await pdb.finRFQ.findUnique({
      where: { id: rfqId },
      include: { lineItems: true, bids: true, purchaseOrders: { select: { id: true, poNo: true, status: true, vendorName: true, totalAmount: true } } },
    })
    const unallocatedLines = rfq.lineItems.filter(l => summary.unallocated.includes(l.id)).map(l => l.description)
    const nonCompliantLines = summary.byVendor.reduce((s, g) => s + g.nonCompliant, 0)
    return NextResponse.json({
      success: true,
      data: {
        rfq: updated,
        pos,
        // Kept for single-vendor callers.
        po: pos[0],
        unallocatedLines,
        excludedLines: unallocatedLines,
        nonCompliantLines,
      },
    }, { status: 201 })
  } catch (error) {
    if (error instanceof AwardConflict) return fail('This RFQ was awarded by someone else in the meantime — refresh and check the PO register', 409)
    console.error('Error awarding RFQ:', error)
    return fail('Failed to award RFQ', 500)
  }
}
