import { NextRequest, NextResponse } from 'next/server'
import { getDbForRequest } from '@/lib/db'
import { postJournalEntry, GL_ACCOUNTS, checkPostedJournalEntry, reverseJournalEntry } from '@/lib/gl-posting'
import { assertPermission } from '@/lib/fin-rbac'
import { notifyFinance, deriveFinYear, FIN_TEAM, inr } from '@/lib/notification-bus'
import { nextSeriesCode, withCodeRetry } from '@/lib/auto-number'

export const dynamic = 'force-dynamic'

function money(value: number) {
  return Math.round((value + Number.EPSILON) * 100) / 100
}

interface APLineData {
  categoryId: number | null
  itemCode: string | null
  description: string | null
  glAccount: string | null
  quantity: number
  unitPrice: number
}

function normalizeApLines(value: unknown): { lines: APLineData[]; error?: string } {
  if (value === undefined) return { lines: [] }
  if (!Array.isArray(value)) return { lines: [], error: 'Invoice lines must be a list' }

  const lines: APLineData[] = []
  for (let i = 0; i < value.length; i++) {
    const raw = value[i]
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { lines: [], error: `Invoice line ${i + 1} is invalid` }
    }
    const line = raw as Record<string, unknown>
    const rawCategoryId = line.categoryId
    const categoryId = rawCategoryId === undefined || rawCategoryId === null || rawCategoryId === ''
      ? null
      : Number(rawCategoryId)
    if (categoryId !== null && (!Number.isInteger(categoryId) || categoryId <= 0)) {
      return { lines: [], error: `Invoice line ${i + 1} has an invalid category` }
    }

    const quantity = line.quantity === undefined ? 1 : Number(line.quantity)
    const unitPrice = line.unitPrice === undefined ? 0 : Number(line.unitPrice)
    if (!Number.isFinite(quantity) || quantity < 0 || !Number.isFinite(unitPrice) || unitPrice < 0) {
      return { lines: [], error: `Invoice line ${i + 1} has an invalid quantity or unit price` }
    }

    const itemCode = typeof line.itemCode === 'string' ? line.itemCode.trim() || null : null
    const description = typeof line.description === 'string' ? line.description.trim() || null : null
    const glAccount = typeof line.glAccount === 'string' ? line.glAccount.trim() || null : null
    if (categoryId !== null || itemCode || description || glAccount || unitPrice > 0) {
      lines.push({ categoryId, itemCode, description, glAccount, quantity, unitPrice })
    }
  }
  return { lines }
}

async function validateApLineReferences(pdb: ReturnType<typeof getDbForRequest>, lines: APLineData[]) {
  const categoryIds = [...new Set(lines.flatMap(line => line.categoryId === null ? [] : [line.categoryId]))]
  const itemCodes = [...new Set(lines.flatMap(line => line.itemCode ? [line.itemCode] : []))]
  const [categories, items] = await Promise.all([
    categoryIds.length ? pdb.finItemCategory.findMany({ where: { id: { in: categoryIds } }, select: { id: true } }) : [],
    itemCodes.length ? pdb.finItem.findMany({ where: { itemCode: { in: itemCodes } }, select: { itemCode: true, categoryId: true } }) : [],
  ])
  const categoryIdsFound = new Set(categories.map(category => category.id))
  const itemsByCode = new Map<string, { itemCode: string; categoryId: number | null }>(
    items.map(item => [item.itemCode, item] as const),
  )

  for (const [index, line] of lines.entries()) {
    if (line.categoryId !== null && !categoryIdsFound.has(line.categoryId)) {
      return `Invoice line ${index + 1} category was not found`
    }
    if (line.itemCode) {
      const item = itemsByCode.get(line.itemCode)
      if (!item) return `Invoice line ${index + 1} item code was not found`
      if (line.categoryId !== null && item.categoryId !== line.categoryId) {
        return `Invoice line ${index + 1} item does not belong to the selected category`
      }
    }
  }
  return null
}

async function validateApDimensions(pdb: any, body: Record<string, any>) {
  const missing = ['siteId', 'jobCode']
    .filter(key => body[key] === undefined || body[key] === null || String(body[key]).trim() === '')
  if (missing.length) return { error: `Missing required fields: ${missing.join(', ')}` }

  const siteId = Number(body.siteId)
  if (!Number.isInteger(siteId) || siteId <= 0) return { error: 'Select a valid site' }
  const site = await pdb.finSite.findUnique({ where: { id: siteId }, select: { id: true, siteCode: true } })
  if (!site) return { error: 'Selected site was not found' }

  const jobCode = String(body.jobCode).trim()
  const job = await pdb.finJob.findUnique({ where: { jobCode }, select: { siteId: true } })
  if (!job) return { error: 'Selected job was not found' }
  if (job.siteId !== siteId) return { error: 'Selected job does not belong to the selected site' }

  const poId = body.poId === undefined || body.poId === null || body.poId === '' || body.poId === 'NA'
    ? null
    : Number(body.poId)
  if (poId !== null && (!Number.isInteger(poId) || poId <= 0)) return { error: 'Select a valid purchase order or NA' }
  const po = poId === null
    ? null
    : await pdb.finPurchaseOrder.findUnique({ where: { id: poId }, select: { id: true, poNo: true, siteId: true, jobCode: true } })
  if (poId !== null && !po) return { error: 'Selected purchase order was not found' }
  if (po && po.siteId !== siteId) return { error: 'Selected purchase order does not belong to the selected site' }
  if (po?.jobCode && po.jobCode !== jobCode) return { error: 'Selected purchase order does not belong to the selected job' }

  return { site, po, poId, jobCode }
}

async function resolveApprovedTax(pdb: any, amount: number, taxCodeId: unknown) {
  if (!Number.isFinite(amount) || amount < 0) return { error: 'Bill amount must be a non-negative number' } as const
  if (taxCodeId === undefined || taxCodeId === null || taxCodeId === '') {
    return { taxCode: null, taxCodeId: null, cgstAmount: 0, sgstAmount: 0, igstAmount: 0, cessAmount: 0, totalTax: 0 } as const
  }
  const taxCode = await pdb.finTaxCode.findUnique({ where: { id: Number(taxCodeId) } })
  if (!taxCode || taxCode.status !== 'Approved') return { error: 'Select an approved GST tax code' } as const
  const inputAccount = taxCode.inputAccountCode
    ? await pdb.finAccount.findUnique({ where: { accountCode: taxCode.inputAccountCode } })
    : null
  if (!inputAccount?.isActive || !['Asset', 'Current Asset'].includes(inputAccount.type)) {
    return { error: 'The approved tax code has no active input GST asset account' } as const
  }
  const cgstAmount = money(amount * taxCode.cgstRate / 100)
  const sgstAmount = money(amount * taxCode.sgstRate / 100)
  const igstAmount = money(amount * taxCode.igstRate / 100)
  const cessAmount = money(amount * taxCode.cessRate / 100)
  return {
    taxCode,
    taxCodeId: taxCode.id,
    cgstAmount,
    sgstAmount,
    igstAmount,
    cessAmount,
    totalTax: money(cgstAmount + sgstAmount + igstAmount + cessAmount),
  } as const
}

/** Ledger entry for a bill. A Draft is not in the books; it posts when submitted. */
async function postBillToLedger(tx: any, bill: any, inputAccountCode: string | null | undefined) {
  await postJournalEntry(tx, {
    prefix: 'JE-AP',
    voucherType: 'Journal',
    // The liability arises on the supplier's bill date, not when it falls due.
    entryDate: bill.billDate ?? bill.dueDate,
    description: `AP Bill ${bill.billNo} - ${bill.vendor}`,
    reference: bill.billNo,
    siteId: bill.siteId,
    jobCode: bill.jobCode,
    poNo: bill.po?.poNo || 'NA',
    costCenter: bill.costCenter,
    department: bill.department,
    projectManager: bill.projectManager,
    lines: [
      { accountCode: GL_ACCOUNTS.INVENTORY, debit: bill.amount, credit: 0 },
      ...(bill.tax > 0 && inputAccountCode ? [{ accountCode: inputAccountCode, debit: bill.tax, credit: 0 }] : []),
      { accountCode: GL_ACCOUNTS.VENDOR_PAYABLE, debit: 0, credit: bill.totalAmount },
    ],
  })
}

export async function GET(request: NextRequest) {
  try {
    const pdb = getDbForRequest(request)
    const records = await pdb.accountsPayable.findMany({
      orderBy: { dueDate: 'asc' },
      include: { site: true, taxCode: true, po: { select: { id: true, poNo: true } }, lines: { orderBy: { id: 'asc' } } },
    })
    return NextResponse.json({ success: true, data: records })
  } catch (error) {
    console.error('Error fetching AP:', error)
    return NextResponse.json({ success: false, error: 'Failed to fetch data' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json()
    if (!body.billDate || Number.isNaN(new Date(body.billDate).getTime())) {
      return NextResponse.json({ success: false, error: 'A valid supplier bill date is required' }, { status: 400 })
    }
    if (!String(body.vendor ?? '').trim()) {
      return NextResponse.json({ success: false, error: 'Vendor is required' }, { status: 400 })
    }
    if (!body.dueDate || Number.isNaN(new Date(body.dueDate).getTime())) {
      return NextResponse.json({ success: false, error: 'A valid due date is required' }, { status: 400 })
    }
    // Approved / Paid are reached through approval and payment, never on entry.
    if (body.status !== undefined && body.status !== 'Draft' && body.status !== 'Pending') {
      return NextResponse.json({ success: false, error: 'A new bill can only be saved as Draft or submitted for approval' }, { status: 400 })
    }
    const pdb = getDbForRequest(request)
    const lineResult = normalizeApLines(body.lines)
    if (lineResult.error) return NextResponse.json({ success: false, error: lineResult.error }, { status: 400 })
    const lineReferenceError = await validateApLineReferences(pdb, lineResult.lines)
    if (lineReferenceError) return NextResponse.json({ success: false, error: lineReferenceError }, { status: 400 })
    const dimensions = await validateApDimensions(pdb, body)
    if ('error' in dimensions) return NextResponse.json({ success: false, error: dimensions.error }, { status: 400 })
    const { site } = dimensions
    const denied = await assertPermission(pdb, body.actor || '', 'AP_CREATE', { request, module: 'AP', siteCode: site?.siteCode ?? null })
    if (!denied.allowed) return NextResponse.json({ success: false, error: denied.reason || 'Not allowed to create AP bills' }, { status: 403 })
    const { actor: _actor, lines: _lines, ...createData } = body
    createData.siteId = site.id
    createData.jobCode = dimensions.jobCode
    createData.poId = dimensions.poId
    createData.costCenter = String(createData.costCenter || '').trim() || null
    createData.department = String(createData.department || '').trim() || null
    createData.projectManager = String(createData.projectManager || '').trim() || null
    createData.createdBy = request.cookies.get('erp_user_email')?.value || body.actor || request.headers.get('x-actor-email') || null
    const amount = Number(createData.amount)
    if (!createData.taxCodeId && Number(createData.tax) > 0) {
      return NextResponse.json({ success: false, error: 'Select an approved GST tax code; GST rates are never assumed' }, { status: 400 })
    }
    const tax = await resolveApprovedTax(pdb, amount, createData.taxCodeId)
    if ('error' in tax) return NextResponse.json({ success: false, error: tax.error }, { status: 400 })
    Object.assign(createData, {
      amount,
      taxCodeId: tax.taxCodeId,
      tax: tax.totalTax,
      cgstAmount: tax.cgstAmount,
      sgstAmount: tax.sgstAmount,
      igstAmount: tax.igstAmount,
      cessAmount: tax.cessAmount,
      totalAmount: money(amount + tax.totalTax),
      itcEligible: false,
      itcReviewedBy: null,
      itcReviewedAt: null,
    })
    createData.billDate = new Date(createData.billDate)
    if (createData.dueDate) createData.dueDate = new Date(createData.dueDate)
    const record = await pdb.$transaction(async (tx: any) => {
      const created = createData.billNo
        ? await tx.accountsPayable.create({
            data: { ...createData, ...(lineResult.lines.length ? { lines: { create: lineResult.lines } } : {}) },
            include: { po: { select: { poNo: true } }, lines: { orderBy: { id: 'asc' } } },
          })
        : await withCodeRetry(() => nextSeriesCode(tx, 'ap'), (billNo) => tx.accountsPayable.create({
            data: { ...createData, billNo, ...(lineResult.lines.length ? { lines: { create: lineResult.lines } } : {}) },
            include: { po: { select: { poNo: true } }, lines: { orderBy: { id: 'asc' } } },
          }))

      if (created.status !== 'Draft') await postBillToLedger(tx, created, tax.taxCode?.inputAccountCode)
      return created
    })

    const daysToDue = Math.ceil((new Date(record.dueDate).getTime() - Date.now()) / 86400000)
    notifyFinance(pdb, {
      entityType: 'AccountsPayable',
      entityId: String(record.id),
      templateCode: daysToDue <= 7 ? 'AP_BILL_DUE_SOON' : 'AP_BILL_CREATED',
      vars: { billNo: record.billNo, vendor: record.vendor, amount: inr(record.totalAmount), siteCode: site?.siteCode || '' },
      title: `New AP Bill ${record.billNo}`,
      message: `${record.vendor} — ${inr(record.totalAmount)} • Due ${new Date(record.dueDate).toLocaleDateString('en-IN')}${site?.siteCode ? ` • ${site.siteCode}` : ''}`,
      type: daysToDue <= 7 ? 'warning' : 'info',
      priority: daysToDue <= 7 ? 'P1' : 'P2',
      siteCode: site?.siteCode || null,
      jobCode: record.jobCode || null,
      finYear: deriveFinYear(record.dueDate),
      amount: record.totalAmount,
      link: 'accounts-payable',
      actorEmail: body.actor || null,
      recipients: FIN_TEAM(site?.siteCode),
    })

    return NextResponse.json({ success: true, data: record }, { status: 201 })
  } catch (error: any) {
    if (error?.code === 'P2002') return NextResponse.json({ success: false, error: 'A bill with this number already exists' }, { status: 409 })
    console.error('Error creating AP record:', error)
    return NextResponse.json({ success: false, error: 'Failed to create record' }, { status: 500 })
  }
}

export async function PUT(request: NextRequest) {
  try {
    const body = await request.json()
    const { id, lines: bodyLines, ...data } = body
    if (!id) return NextResponse.json({ success: false, error: 'id is required' }, { status: 400 })
    if (body.action === 'approve') {
      const pdb = getDbForRequest(request)
      const bill = await pdb.accountsPayable.findUnique({ where: { id: Number(id) } })
      if (!bill) return NextResponse.json({ success: false, error: 'AP bill not found' }, { status: 404 })
      const actor = request.cookies.get('erp_user_email')?.value || body.actor || request.headers.get('x-actor-email') || ''
      const denied = await assertPermission(pdb, actor, 'AP_APPROVE', { request, module: 'AP', entityId: String(id), siteCode: bill.siteId ? (await pdb.finSite.findUnique({ where: { id: bill.siteId }, select: { siteCode: true } }))?.siteCode : null })
      if (!denied.allowed) return NextResponse.json({ success: false, error: denied.reason || 'Not allowed to approve AP bills' }, { status: 403 })
      if (bill.status !== 'Pending') return NextResponse.json({ success: false, error: 'Only submitted AP bills can be approved' }, { status: 409 })
      if (bill.createdBy && bill.createdBy.toLowerCase() === actor.toLowerCase()) {
        return NextResponse.json({ success: false, error: 'The bill creator cannot approve their own bill' }, { status: 403 })
      }
      const [updated] = await pdb.$transaction([
        pdb.accountsPayable.update({ where: { id: Number(id) }, data: { status: 'Approved' } }),
        pdb.finApprovalLog.create({
          data: { entityType: 'AccountsPayable', entityId: String(id), status: 'Approved', action: 'AP bill approval', makerId: bill.createdBy, checkerId: actor },
        }),
      ])
      return NextResponse.json({ success: true, data: updated })
    }
    if (body.action === 'review-itc') {
      const pdb = getDbForRequest(request)
      const bill = await pdb.accountsPayable.findUnique({ where: { id: Number(id) }, include: { taxCode: true } })
      if (!bill) return NextResponse.json({ success: false, error: 'AP bill not found' }, { status: 404 })
      const actor = request.cookies.get('erp_user_email')?.value || body.actor || request.headers.get('x-actor-email') || ''
      const denied = await assertPermission(pdb, actor, 'AP_APPROVE', { request, module: 'AP', entityId: String(id) })
      if (!denied.allowed) return NextResponse.json({ success: false, error: denied.reason || 'Not allowed to review ITC' }, { status: 403 })
      if (!['Approved', 'Partially Paid', 'Paid'].includes(bill.status)) {
        return NextResponse.json({ success: false, error: 'Only approved bills can be reviewed for ITC' }, { status: 409 })
      }
      if (!bill.billDate) return NextResponse.json({ success: false, error: 'Supplier bill date is required before ITC review' }, { status: 400 })
      if (bill.tax <= 0 || !bill.taxCode || bill.taxCode.status !== 'Approved') {
        return NextResponse.json({ success: false, error: 'Bill must have GST calculated from an approved tax code before ITC review' }, { status: 400 })
      }
      const eligible = body.itcEligible === true
      const [record] = await pdb.$transaction([
        pdb.accountsPayable.update({
          where: { id: Number(id) },
          data: { itcEligible: eligible, itcReviewedBy: eligible ? actor : null, itcReviewedAt: eligible ? new Date() : null },
        }),
        pdb.finApprovalLog.create({
          data: {
            entityType: 'AccountsPayable',
            entityId: String(id),
            status: eligible ? 'Approved' : 'Rejected',
            action: eligible ? 'ITC eligibility approved' : 'ITC eligibility withdrawn',
            checkerId: actor,
          },
        }),
      ])
      return NextResponse.json({ success: true, data: record })
    }
    // Invoice matching from the PO Register: set or clear the bill's PO. It is a
    // reference only, so it is allowed on posted bills — amounts are untouched.
    if (body.action === 'link-po') {
      const pdb = getDbForRequest(request)
      const bill = await pdb.accountsPayable.findUnique({ where: { id: Number(id) } })
      if (!bill) return NextResponse.json({ success: false, error: 'AP bill not found' }, { status: 404 })
      const actor = request.cookies.get('erp_user_email')?.value || body.actor || request.headers.get('x-actor-email') || ''
      const denied = await assertPermission(pdb, actor, 'AP_EDIT', { request, module: 'AP', entityId: String(id) })
      if (!denied.allowed) return NextResponse.json({ success: false, error: denied.reason || 'Not allowed to edit AP bills' }, { status: 403 })
      let poId: number | null = null
      if (body.poId) {
        const po = await pdb.finPurchaseOrder.findUnique({ where: { id: Number(body.poId) }, select: { id: true, vendorName: true, siteId: true } })
        if (!po) return NextResponse.json({ success: false, error: 'Purchase order not found' }, { status: 404 })
        const refuse = (error: string) => NextResponse.json({ success: false, error }, { status: 409 })
        if (bill.poId && bill.poId !== po.id) return refuse('This bill is already linked to another PO')
        if (['Rejected', 'Cancelled'].includes(bill.status)) return refuse(`A ${bill.status} bill cannot be linked`)
        if (bill.vendor.trim().toLowerCase() !== po.vendorName.trim().toLowerCase()) return refuse('The bill is from a different vendor than the PO')
        if (bill.siteId && bill.siteId !== po.siteId) return refuse('The bill belongs to a different site than the PO')
        poId = po.id
      }
      const record = await pdb.accountsPayable.update({ where: { id: bill.id }, data: { poId } })
      return NextResponse.json({ success: true, data: record })
    }
    if (!data.billDate || Number.isNaN(new Date(data.billDate).getTime())) {
      return NextResponse.json({ success: false, error: 'A valid supplier bill date is required' }, { status: 400 })
    }
    const pdb = getDbForRequest(request)
    const existing = await pdb.accountsPayable.findUnique({ where: { id: Number(id) } })
    if (!existing) return NextResponse.json({ success: false, error: 'AP bill not found' }, { status: 404 })
    let lineData: APLineData[] | undefined
    if (bodyLines !== undefined) {
      const lineResult = normalizeApLines(bodyLines)
      if (lineResult.error) return NextResponse.json({ success: false, error: lineResult.error }, { status: 400 })
      const lineReferenceError = await validateApLineReferences(pdb, lineResult.lines)
      if (lineReferenceError) return NextResponse.json({ success: false, error: lineReferenceError }, { status: 400 })
      lineData = lineResult.lines
    }

    // An edit can keep the status or move between Draft and Pending only.
    if (data.status !== undefined && data.status !== existing.status && !['Draft', 'Pending'].includes(data.status)) {
      return NextResponse.json({ success: false, error: `A bill cannot be set to ${data.status} by editing it — use approval or payment` }, { status: 409 })
    }

    // Check if AP bill has a posted journal entry — if so, require debit note/reversal instead
    const { hasPostedEntry, entry } = await checkPostedJournalEntry(pdb, existing.billNo)
    // Older drafts were posted when saved: let them be submitted as they stand.
    if (hasPostedEntry && existing.status === 'Draft' && data.status === 'Pending' && Number(data.amount) === existing.amount) {
      const denied = await assertPermission(pdb, body.actor || '', 'AP_EDIT', { request, module: 'AP', entityId: String(id) })
      if (!denied.allowed) return NextResponse.json({ success: false, error: denied.reason || 'Not allowed to edit AP bills' }, { status: 403 })
      const submitted = await pdb.accountsPayable.update({ where: { id: existing.id }, data: { status: 'Pending' }, include: { po: { select: { id: true, poNo: true } }, lines: { orderBy: { id: 'asc' } } } })
      return NextResponse.json({ success: true, data: submitted })
    }
    if (hasPostedEntry) {
      return NextResponse.json({
        success: false,
        error: 'This AP bill has a posted GL entry and cannot be edited directly. Issue a Debit Note or Reversal Voucher to reverse or adjust the transaction.',
        requiresReversal: true,
        journalEntry: entry?.entryNo,
      }, { status: 409 })
    }

    const dimensions = await validateApDimensions(pdb, data)
    if ('error' in dimensions) return NextResponse.json({ success: false, error: dimensions.error }, { status: 400 })
    const { site } = dimensions
    const denied = await assertPermission(pdb, body.actor || '', 'AP_EDIT', { request, module: 'AP', entityId: String(id), siteCode: site?.siteCode ?? null })
    if (!denied.allowed) return NextResponse.json({ success: false, error: denied.reason || 'Not allowed to edit AP bills' }, { status: 403 })
    const { actor: _actor, ...updateData } = data
    updateData.siteId = site.id
    updateData.jobCode = dimensions.jobCode
    updateData.poId = dimensions.poId
    updateData.costCenter = String(updateData.costCenter || '').trim() || null
    updateData.department = String(updateData.department || '').trim() || null
    updateData.projectManager = String(updateData.projectManager || '').trim() || null
    const before = await pdb.accountsPayable.findUnique({ where: { id }, select: { status: true } })
    const amount = Number(updateData.amount)
    if (!updateData.taxCodeId && Number(updateData.tax) > 0) {
      return NextResponse.json({ success: false, error: 'Select an approved GST tax code; GST rates are never assumed' }, { status: 400 })
    }
    const tax = await resolveApprovedTax(pdb, amount, updateData.taxCodeId)
    if ('error' in tax) return NextResponse.json({ success: false, error: tax.error }, { status: 400 })
    Object.assign(updateData, {
      amount,
      taxCodeId: tax.taxCodeId,
      tax: tax.totalTax,
      cgstAmount: tax.cgstAmount,
      sgstAmount: tax.sgstAmount,
      igstAmount: tax.igstAmount,
      cessAmount: tax.cessAmount,
      totalAmount: money(amount + tax.totalTax),
      itcEligible: false,
      itcReviewedBy: null,
      itcReviewedAt: null,
    })
    updateData.billDate = new Date(updateData.billDate)
    if (updateData.dueDate) updateData.dueDate = new Date(updateData.dueDate)
    const record = await pdb.$transaction(async (tx: any) => {
      const updated = await tx.accountsPayable.update({
        where: { id: existing.id },
        data: {
          ...updateData,
          ...(lineData !== undefined ? { lines: { deleteMany: {}, create: lineData } } : {}),
        },
        include: { po: { select: { id: true, poNo: true } }, lines: { orderBy: { id: 'asc' } } },
      })
      // A draft being submitted enters the ledger now.
      if (existing.status === 'Draft' && updated.status !== 'Draft') await postBillToLedger(tx, updated, tax.taxCode?.inputAccountCode)
      return updated
    })
    if (record.status === 'Paid' && before?.status !== 'Paid') {
      notifyFinance(pdb, {
        entityType: 'AccountsPayable',
        entityId: String(record.id),
        templateCode: 'AP_BILL_PAID',
        vars: { billNo: record.billNo, vendor: record.vendor, amount: inr(record.totalAmount) },
        title: `AP Bill ${record.billNo} marked Paid`,
        message: `${record.vendor} — ${inr(record.totalAmount)}${record.paymentRef ? ` • Ref ${record.paymentRef}` : ''}`,
        type: 'success',
        priority: 'P2',
        siteCode: site?.siteCode || null,
        finYear: deriveFinYear(record.dueDate),
        amount: record.totalAmount,
        link: 'accounts-payable',
        actorEmail: body.actor || null,
        recipients: FIN_TEAM(site?.siteCode),
      })
    }
    return NextResponse.json({ success: true, data: record })
  } catch (error) {
    console.error('Error updating AP record:', error)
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
    const denied = await assertPermission(pdb, actor, 'AP_DELETE', { request, module: 'AP', entityId: id })
    if (!denied.allowed) return NextResponse.json({ success: false, error: denied.reason || 'Not allowed to delete AP bills' }, { status: 403 })
    const existing = await pdb.accountsPayable.findUnique({ where: { id: Number(id) } })
    if (!existing) return NextResponse.json({ success: false, error: 'AP bill not found' }, { status: 404 })

    // Check if AP bill has a posted journal entry — if so, require debit note/reversal instead
    const { hasPostedEntry, entry } = await checkPostedJournalEntry(pdb, existing.billNo)
    if (hasPostedEntry) {
      return NextResponse.json({
        success: false,
        error: `This AP bill has a posted GL entry (${entry?.entryNo}) and cannot be deleted. Issue a Debit Note or Reversal Voucher to reverse the transaction.`,
        requiresReversal: true,
        journalEntry: entry?.entryNo,
      }, { status: 409 })
    }

    await pdb.accountsPayable.delete({ where: { id: Number(id) } })
    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('Error deleting AP record:', error)
    return NextResponse.json({ success: false, error: 'Failed to delete record' }, { status: 500 })
  }
}
