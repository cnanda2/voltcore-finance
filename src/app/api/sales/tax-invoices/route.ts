import { NextRequest, NextResponse } from 'next/server'
import { getDbForRequest } from '@/lib/db'
import { denyWithoutModule } from '@/lib/module-guard'
import { allocateVoucherNo, getFinYear } from '@/lib/tally-sync-engine'
import {
  postJournalEntry, GL_ACCOUNTS, checkPostedJournalEntry,
  findJournalEntryByReference, reverseJournalEntry,
} from '@/lib/gl-posting'
import { periodLockedBody, assertDateOpen, getLockDate } from '@/lib/fin-period-lock'
import { requiredMissing } from '@/lib/required-fields'

export const dynamic = 'force-dynamic'

// Tally-style auto-posting: a posted sales invoice is Dr Accounts Receivable
// (the party) and Cr Sales Revenue + Cr GST Payable, i.e. a Sales voucher in
// Tally. Posting is skipped when the invoice carries no site (the GL helper
// requires one). It runs inside the invoice's own transaction, so a posting
// failure rolls the invoice back instead of leaving it out of the ledger.
async function postSalesInvoiceGl(pdb: any, record: any) {
  const siteId = record.siteId ? Number(record.siteId) : null
  if (!siteId) return
  // Drafts stay editable and unposted; the voucher hits the ledger on submit.
  if (record.status === 'Draft') return
  const taxable = Number(record.taxableAmount) || 0
  const tax = (Number(record.cgstAmount) || 0) + (Number(record.sgstAmount) || 0)
    + (Number(record.igstAmount) || 0) + (Number(record.cessAmount) || 0)
  const total = Number(record.totalAmount) || (taxable + tax)
  await postJournalEntry(pdb, {
      prefix: 'JE-SINV',
      voucherType: 'Sales',
      entryDate: record.invoiceDate ? new Date(record.invoiceDate) : new Date(),
      description: `Sales Invoice ${record.invoiceNo} - ${record.customerName || ''}`.trim(),
      reference: record.invoiceNo,
      siteId,
      jobCode: record.jobCode || null,
      poNo: record.poNo || 'NA',
      lines: [
        { accountCode: GL_ACCOUNTS.ACCOUNTS_RECEIVABLE, debit: total, credit: 0 },
        { accountCode: GL_ACCOUNTS.PROJECT_REVENUE, debit: 0, credit: taxable },
        ...(tax > 0 ? [{ accountCode: GL_ACCOUNTS.GST_PAYABLE, debit: 0, credit: tax }] : []),
      ],
    })
}

export async function GET(request: NextRequest) {
  try {
    const pdb = getDbForRequest(request)
    const { searchParams } = new URL(request.url)
    const id = searchParams.get('id')
    if (id) {
      const record = await pdb.salesTaxInvoice.findUnique({
        where: { id: Number(id) },
        include: { items: true, Customer: true },
      })
      return NextResponse.json({ success: true, data: record })
    }
    const records = await pdb.salesTaxInvoice.findMany({
      orderBy: { invoiceDate: 'desc' },
      include: { items: true },
    })
    return NextResponse.json({ success: true, data: records })
  } catch (error) {
    const locked = periodLockedBody(error)
    if (locked) return NextResponse.json(locked.body, { status: locked.status })
    console.error('Error fetching tax invoices:', error)
    return NextResponse.json({ success: false, error: 'Failed to fetch data' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  const noAccess = denyWithoutModule(request, 'sales-tax-invoices')
  if (noAccess) return noAccess
  try {
    const body = await request.json()
    const pdb = getDbForRequest(request)
    const { items, ...data } = body
    const missing = requiredMissing(data, { customerId: 'customer', customerName: 'customer name', invoiceDate: 'invoice date' })
    if (missing) return NextResponse.json({ success: false, error: missing }, { status: 400 })
    const invoiceDate = new Date(data.invoiceDate)
    if (Number.isNaN(invoiceDate.getTime())) return NextResponse.json({ success: false, error: 'Invalid invoice date' }, { status: 400 })
    assertDateOpen(await getLockDate(pdb), invoiceDate, 'Invoices')
    // Number, invoice and GL commit together: a failed save burns no invoice
    // number (GST needs a continuous series) and leaves nothing half-posted.
    const record = await pdb.$transaction(async (tx: any) => {
      const invoiceNo = data.invoiceNo || await allocateVoucherNo(tx, getFinYear(invoiceDate), 'SINV', 'SINV')
      const created = await tx.salesTaxInvoice.create({
        data: {
          ...data,
          invoiceNo,
          invoiceDate,
          dueDate: data.dueDate ? new Date(data.dueDate) : null,
          poDate: data.poDate ? new Date(data.poDate) : null,
          updatedAt: new Date(),
          items: items?.length ? { create: items } : undefined,
        },
        include: { items: true },
      })
      await postSalesInvoiceGl(tx, created)
      return created
    })
    return NextResponse.json({ success: true, data: record }, { status: 201 })
  } catch (error) {
    const locked = periodLockedBody(error)
    if (locked) return NextResponse.json(locked.body, { status: locked.status })
    console.error('Error creating tax invoice:', error)
    return NextResponse.json({ success: false, error: 'Failed to create record' }, { status: 500 })
  }
}

export async function PUT(request: NextRequest) {
  const noAccess = denyWithoutModule(request, 'sales-tax-invoices')
  if (noAccess) return noAccess
  try {
    const body = await request.json()
    const { id, items, ...data } = body
    if (!id) return NextResponse.json({ success: false, error: 'id is required' }, { status: 400 })
    const pdb = getDbForRequest(request)
    const invId = Number(id)

    // A posted invoice is frozen in the ledger (like the AR invoice flow);
    // changes must go through a credit note instead of silently re-writing GL.
    const existing = await pdb.salesTaxInvoice.findUnique({ where: { id: invId } })
    if (existing) {
      const { hasPostedEntry, entry } = await checkPostedJournalEntry(pdb, existing.invoiceNo)
      if (hasPostedEntry) {
        return NextResponse.json({
          success: false,
          error: 'This invoice has a posted GL entry and cannot be edited. Issue a credit note to adjust it.',
          requiresCreditNote: true,
          journalEntry: entry?.entryNo,
        }, { status: 409 })
      }
    }

    const record = await pdb.$transaction(async (tx: any) => {
      // Replace items: delete existing, recreate
      if (items) {
        await tx.salesTaxInvoiceItem.deleteMany({ where: { invoiceId: invId } })
      }
      const updated = await tx.salesTaxInvoice.update({
        where: { id: invId },
        data: {
          ...data,
          invoiceDate: data.invoiceDate ? new Date(data.invoiceDate) : undefined,
          dueDate: data.dueDate ? new Date(data.dueDate) : null,
          poDate: data.poDate ? new Date(data.poDate) : null,
          updatedAt: new Date(),
          items: items?.length ? { create: items } : undefined,
        },
        include: { items: true },
      })
      await postSalesInvoiceGl(tx, updated)
      return updated
    })
    return NextResponse.json({ success: true, data: record })
  } catch (error) {
    const locked = periodLockedBody(error)
    if (locked) return NextResponse.json(locked.body, { status: locked.status })
    console.error('Error updating tax invoice:', error)
    return NextResponse.json({ success: false, error: 'Failed to update record' }, { status: 500 })
  }
}

export async function DELETE(request: NextRequest) {
  const noAccess = denyWithoutModule(request, 'sales-tax-invoices')
  if (noAccess) return noAccess
  try {
    const { searchParams } = new URL(request.url)
    const id = searchParams.get('id')
    if (!id) return NextResponse.json({ success: false, error: 'id is required' }, { status: 400 })
    const pdb = getDbForRequest(request)
    const invId = Number(id)

    // Reverse any posted GL entry before removing the invoice.
    const record = await pdb.salesTaxInvoice.findUnique({ where: { id: invId } })
    if (record) {
      const entry = await findJournalEntryByReference(pdb, record.invoiceNo)
      if (entry && entry.status === 'Posted') {
        const actor = request.headers.get('x-actor-email') || 'system'
        await reverseJournalEntry(pdb, record.invoiceNo, actor, 'Sales invoice deleted')
      }
    }
    await pdb.salesTaxInvoice.delete({ where: { id: invId } })
    return NextResponse.json({ success: true })
  } catch (error) {
    const locked = periodLockedBody(error)
    if (locked) return NextResponse.json(locked.body, { status: locked.status })
    console.error('Error deleting tax invoice:', error)
    return NextResponse.json({ success: false, error: 'Failed to delete record' }, { status: 500 })
  }
}
