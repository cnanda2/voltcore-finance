import { NextRequest, NextResponse } from 'next/server'
import { getDbForRequest } from '@/lib/db'
import { assertPermission } from '@/lib/fin-rbac'
import { nextPrefixedCode } from '@/lib/auto-number'
import { postJournalEntry, reverseJournalEntry, GL_ACCOUNTS } from '@/lib/gl-posting'
import { periodRange } from '@/lib/fin-gst'
import { periodLockedBody, toISODate } from '@/lib/fin-period-lock'

export const dynamic = 'force-dynamic'

const n = (v: unknown) => Math.round(Math.max(0, Number(v) || 0) * 100) / 100
const actorOf = (request: NextRequest, body?: { actor?: string }) => body?.actor || request.headers.get('x-actor-email') || ''

// GET → challans (newest first) + default GL accounts for the form
export async function GET(request: NextRequest) {
  try {
    const pdb = getDbForRequest(request)
    const [rows, taxCodes] = await Promise.all([
      pdb.finGstPayment.findMany({ orderBy: [{ paymentDate: 'desc' }, { id: 'desc' }] }),
      pdb.finTaxCode.findMany({ where: { status: 'Approved' }, select: { inputAccountCode: true, outputAccountCode: true } }),
    ])
    const first = (k: 'inputAccountCode' | 'outputAccountCode') => taxCodes.map(t => t[k]).find(Boolean) || null
    return NextResponse.json({
      success: true,
      data: rows,
      defaults: {
        liabilityAccountCode: first('outputAccountCode') || GL_ACCOUNTS.GST_PAYABLE,
        inputAccountCode: first('inputAccountCode'),
        bankAccountCode: GL_ACCOUNTS.BANK,
      },
    })
  } catch (error) {
    console.error('Error fetching GST payments:', error)
    return NextResponse.json({ success: false, error: 'Failed to fetch GST payments' }, { status: 500 })
  }
}

// POST — record a PMT-06 challan and post it to the GL:
//   Dr GST liability (tax heads) + Dr expense (interest/late fee/penalty) / Cr Bank
//   and, if ITC was utilised, Dr GST liability / Cr Input GST.
export async function POST(request: NextRequest) {
  try {
    const body = await request.json()
    const pdb = getDbForRequest(request)
    const actor = actorOf(request, body)
    const denied = await assertPermission(pdb, actor, 'GL_CREATE', { request, module: 'GL', entityId: 'gst-payment' })
    if (!denied.allowed) return NextResponse.json({ success: false, error: denied.reason || 'Not allowed to record GST payments' }, { status: 403 })

    const period = String(body.period || '')
    try { periodRange(period) } catch (e: any) { return NextResponse.json({ success: false, error: e.message }, { status: 400 }) }
    const paymentDate = toISODate(body.paymentDate)
    if (!paymentDate) return NextResponse.json({ success: false, error: 'Payment date is required' }, { status: 400 })
    const siteId = Number(body.siteId)
    if (!Number.isInteger(siteId) || siteId <= 0) return NextResponse.json({ success: false, error: 'Select the site to book this payment under' }, { status: 400 })
    if (!(await pdb.finSite.findUnique({ where: { id: siteId } }))) return NextResponse.json({ success: false, error: 'Selected site was not found' }, { status: 400 })

    const heads = { igst: n(body.igst), cgst: n(body.cgst), sgst: n(body.sgst), cess: n(body.cess), interest: n(body.interest), lateFee: n(body.lateFee), penalty: n(body.penalty) }
    const tax = heads.igst + heads.cgst + heads.sgst + heads.cess
    const fees = heads.interest + heads.lateFee + heads.penalty
    const total = Math.round((tax + fees) * 100) / 100
    const itcUtilised = n(body.itcUtilised)
    if (total <= 0 && itcUtilised <= 0) return NextResponse.json({ success: false, error: 'Enter the amounts paid in cash and/or the ITC utilised' }, { status: 400 })

    const cpin = String(body.cpin || '').trim() || null
    const cin = String(body.cin || '').trim().toUpperCase() || null
    if (total > 0 && !cin) return NextResponse.json({ success: false, error: 'Enter the CIN from the paid challan' }, { status: 400 })
    if (cpin && !/^\d{14}$/.test(cpin)) return NextResponse.json({ success: false, error: 'CPIN is the 14-digit challan number' }, { status: 400 })

    const liabilityAccountCode = String(body.liabilityAccountCode || '').trim()
    const bankAccountCode = String(body.bankAccountCode || '').trim()
    const inputAccountCode = String(body.inputAccountCode || '').trim() || null
    const expenseAccountCode = String(body.expenseAccountCode || '').trim() || null
    const needed = [liabilityAccountCode, ...(total > 0 ? [bankAccountCode] : []), ...(itcUtilised > 0 ? [inputAccountCode] : []), ...(fees > 0 ? [expenseAccountCode] : [])]
    if (needed.some(c => !c)) return NextResponse.json({ success: false, error: 'Select every GL account the payment needs (liability, bank, input GST for set-off, expense for interest/fees)' }, { status: 400 })
    const found = await pdb.finAccount.findMany({ where: { accountCode: { in: needed as string[] } }, select: { accountCode: true } })
    const missing = needed.filter(c => !found.some(f => f.accountCode === c))
    if (missing.length) return NextResponse.json({ success: false, error: `Unknown account code(s): ${missing.join(', ')}` }, { status: 400 })

    const year = Number(paymentDate.slice(0, 4))
    const record = await pdb.$transaction(async (tx) => {
      const paymentNo = await nextPrefixedCode(tx, 'finGstPayment', 'paymentNo', `GSTPAY/${year}/`, 4)
      const entryDate = new Date(`${paymentDate}T00:00:00Z`)
      let journalEntryNo: string | null = null
      let setoffEntryNo: string | null = null
      if (total > 0) {
        const je = await postJournalEntry(tx, {
          prefix: 'JE-GST', voucherType: 'Payment', entryDate, siteId, poNo: 'NA',
          description: `GST payment ${period} — CIN ${cin}${cpin ? ` / CPIN ${cpin}` : ''}`,
          reference: paymentNo,
          lines: [
            ...(tax > 0 ? [{ accountCode: liabilityAccountCode, debit: Math.round(tax * 100) / 100, credit: 0, description: `GST paid in cash for ${period}` }] : []),
            ...(fees > 0 ? [{ accountCode: expenseAccountCode!, debit: Math.round(fees * 100) / 100, credit: 0, description: `GST interest / late fee / penalty for ${period}` }] : []),
            { accountCode: bankAccountCode, debit: 0, credit: total },
          ],
        })
        journalEntryNo = je?.entryNo ?? null
      }
      if (itcUtilised > 0) {
        const je = await postJournalEntry(tx, {
          prefix: 'JE-GST', voucherType: 'Journal', entryDate, siteId, poNo: 'NA',
          description: `ITC set-off against GST liability for ${period}`,
          reference: `${paymentNo}-SETOFF`,
          lines: [
            { accountCode: liabilityAccountCode, debit: itcUtilised, credit: 0 },
            { accountCode: inputAccountCode!, debit: 0, credit: itcUtilised },
          ],
        })
        setoffEntryNo = je?.entryNo ?? null
      }
      return tx.finGstPayment.create({
        data: {
          paymentNo, period, cpin, cin, paymentDate: entryDate, ...heads, total, itcUtilised,
          liabilityAccountCode, bankAccountCode, inputAccountCode, expenseAccountCode, siteId,
          journalEntryNo, setoffEntryNo, notes: String(body.notes || '').trim() || null, createdBy: actor || null,
        },
      })
    })
    return NextResponse.json({ success: true, data: record }, { status: 201 })
  } catch (error) {
    const locked = periodLockedBody(error)
    if (locked) return NextResponse.json(locked.body, { status: locked.status })
    console.error('Error recording GST payment:', error)
    return NextResponse.json({ success: false, error: 'Failed to record GST payment' }, { status: 500 })
  }
}

// PUT { id, action: 'reverse', reason } — reverses the GL entries; the challan stays on record as Reversed.
export async function PUT(request: NextRequest) {
  try {
    const body = await request.json()
    const pdb = getDbForRequest(request)
    const actor = actorOf(request, body)
    const id = Number(body.id)
    if (body.action !== 'reverse' || !Number.isInteger(id)) return NextResponse.json({ success: false, error: 'Unsupported action' }, { status: 400 })
    const reason = String(body.reason || '').trim()
    if (!reason) return NextResponse.json({ success: false, error: 'A reason is required' }, { status: 400 })
    const denied = await assertPermission(pdb, actor, 'GL_APPROVE', { request, module: 'GL', entityId: `gst-payment-${id}` })
    if (!denied.allowed) return NextResponse.json({ success: false, error: denied.reason || 'Only approvers can reverse GST payments' }, { status: 403 })
    const rec = await pdb.finGstPayment.findUnique({ where: { id } })
    if (!rec) return NextResponse.json({ success: false, error: 'Payment not found' }, { status: 404 })
    if (rec.status === 'Reversed') return NextResponse.json({ success: false, error: 'Already reversed' }, { status: 400 })
    for (const ref of [rec.journalEntryNo ? rec.paymentNo : null, rec.setoffEntryNo ? `${rec.paymentNo}-SETOFF` : null]) {
      if (!ref) continue
      const r = await reverseJournalEntry(pdb, ref, actor, reason)
      if (!r.success) return NextResponse.json({ success: false, error: r.error }, { status: 400 })
    }
    const updated = await pdb.finGstPayment.update({ where: { id }, data: { status: 'Reversed', notes: [rec.notes, `Reversed: ${reason}`].filter(Boolean).join(' | ') } })
    return NextResponse.json({ success: true, data: updated })
  } catch (error) {
    const locked = periodLockedBody(error)
    if (locked) return NextResponse.json(locked.body, { status: locked.status })
    console.error('Error reversing GST payment:', error)
    return NextResponse.json({ success: false, error: 'Failed to reverse GST payment' }, { status: 500 })
  }
}
