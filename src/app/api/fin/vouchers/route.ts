import { NextRequest, NextResponse } from 'next/server'
import { getDbForRequest } from '@/lib/db'
import { assertPermission } from '@/lib/fin-rbac'
import { nextPrefixedCode } from '@/lib/auto-number'
import { postJournalEntry, reverseJournalEntry, GL_ACCOUNTS } from '@/lib/gl-posting'
import { primaryOf, tallyHeadOf } from '@/lib/tally-groups'
import { periodLockedBody } from '@/lib/fin-period-lock'

export const dynamic = 'force-dynamic'

// Standalone GL vouchers that have no document table of their own:
//   Contra     — bank↔cash / bank↔bank transfer: Dr destination, Cr source
//   Debit Note — vendor debit note: Dr Vendor Payable, Cr purchase-returns
//                account (+ Cr input GST when a tax code is applied)
// Each posts one FinJournalEntry whose `reference` is the voucher number.

const TYPES = {
  Contra: { prefix: 'CV', jePrefix: 'JE-CV' },
  'Debit Note': { prefix: 'DN', jePrefix: 'JE-DN' },
} as const
type VoucherType = keyof typeof TYPES

const CASH_BANK_HEADS = new Set(['Bank Accounts', 'Cash-in-Hand', 'Bank OD A/c', 'Bank OCC A/c'])

function money(v: number) {
  return Math.round((v + Number.EPSILON) * 100) / 100
}

function isCashOrBank(account: { group: string; name: string; type: string }) {
  const primary = primaryOf(account.group, account.type)
  return CASH_BANK_HEADS.has(tallyHeadOf(account.group, account.name, primary) || '')
}

export async function GET(request: NextRequest) {
  try {
    const type = new URL(request.url).searchParams.get('type') as VoucherType | null
    if (!type || !(type in TYPES)) return NextResponse.json({ success: false, error: `type must be one of: ${Object.keys(TYPES).join(', ')}` }, { status: 400 })
    const pdb = getDbForRequest(request)
    const entries = await pdb.finJournalEntry.findMany({
      where: { voucherType: type },
      orderBy: [{ entryDate: 'desc' }, { id: 'desc' }],
      include: {
        site: { select: { name: true, siteCode: true } },
        lines: { orderBy: { id: 'asc' }, include: { account: { select: { accountCode: true, name: true } } } },
      },
    })
    return NextResponse.json({ success: true, data: entries })
  } catch (error) {
    const locked = periodLockedBody(error)
    if (locked) return NextResponse.json(locked.body, { status: locked.status })
    console.error('Error fetching vouchers:', error)
    return NextResponse.json({ success: false, error: 'Failed to fetch vouchers' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json()
    const pdb = getDbForRequest(request)
    const actor = body.actor || request.headers.get('x-actor-email') || ''

    if (body.action === 'reverse') return reverse(request, pdb, actor, body)

    const type = body.type as VoucherType
    if (!(type in TYPES)) return NextResponse.json({ success: false, error: `type must be one of: ${Object.keys(TYPES).join(', ')}` }, { status: 400 })

    const siteId = Number(body.siteId)
    if (!Number.isInteger(siteId) || siteId <= 0) return NextResponse.json({ success: false, error: 'Select a site' }, { status: 400 })
    const site = await pdb.finSite.findUnique({ where: { id: siteId } })
    if (!site) return NextResponse.json({ success: false, error: 'Selected site was not found' }, { status: 404 })

    const denied = await assertPermission(pdb, actor, 'GL_CREATE', { request, module: 'GL', siteCode: site.siteCode })
    if (!denied.allowed) return NextResponse.json({ success: false, error: denied.reason || 'Not allowed to post vouchers' }, { status: 403 })

    const amount = money(Number(body.amount))
    if (!Number.isFinite(amount) || amount <= 0) return NextResponse.json({ success: false, error: 'A positive amount is required' }, { status: 400 })
    const entryDate = body.date ? new Date(body.date) : new Date()
    if (Number.isNaN(entryDate.getTime())) return NextResponse.json({ success: false, error: 'Invalid voucher date' }, { status: 400 })
    const narration = String(body.narration || '').trim()

    let description: string
    let lines: { accountCode: string; debit: number; credit: number }[]

    if (type === 'Contra') {
      const fromCode = String(body.fromAccount || '').trim()
      const toCode = String(body.toAccount || '').trim()
      if (!fromCode || !toCode) return NextResponse.json({ success: false, error: 'Select both the source and destination account' }, { status: 400 })
      if (fromCode === toCode) return NextResponse.json({ success: false, error: 'Source and destination must be different accounts' }, { status: 400 })
      const accounts = await pdb.finAccount.findMany({ where: { accountCode: { in: [fromCode, toCode] } } })
      const from = accounts.find(a => a.accountCode === fromCode)
      const to = accounts.find(a => a.accountCode === toCode)
      if (!from || !to) return NextResponse.json({ success: false, error: 'Account not found' }, { status: 404 })
      if (!from.isActive || !to.isActive) return NextResponse.json({ success: false, error: 'Both accounts must be active' }, { status: 400 })
      if (!isCashOrBank(from) || !isCashOrBank(to)) {
        return NextResponse.json({ success: false, error: 'A contra voucher can only move money between bank and cash accounts' }, { status: 400 })
      }
      description = `Contra: ${from.name} → ${to.name}${narration ? ` — ${narration}` : ''}`
      lines = [
        { accountCode: to.accountCode, debit: amount, credit: 0 },
        { accountCode: from.accountCode, debit: 0, credit: amount },
      ]
    } else {
      const vendor = String(body.vendor || '').trim()
      if (!vendor) return NextResponse.json({ success: false, error: 'Select a vendor' }, { status: 400 })
      const reason = String(body.reason || '').trim()
      if (!reason) return NextResponse.json({ success: false, error: 'A reason is required for a debit note' }, { status: 400 })
      const creditCode = String(body.creditAccount || '').trim()
      const creditAccount = creditCode ? await pdb.finAccount.findUnique({ where: { accountCode: creditCode } }) : null
      if (!creditAccount?.isActive) return NextResponse.json({ success: false, error: 'Select an active purchase returns / expense account to credit' }, { status: 400 })

      let tax = 0
      let inputAccountCode: string | null = null
      if (body.taxCodeId) {
        const taxCode = await pdb.finTaxCode.findUnique({ where: { id: Number(body.taxCodeId) } })
        if (!taxCode || taxCode.status !== 'Approved') return NextResponse.json({ success: false, error: 'Select an approved GST tax code' }, { status: 400 })
        if (!taxCode.inputAccountCode) return NextResponse.json({ success: false, error: 'The tax code has no input GST account' }, { status: 400 })
        tax = money(amount * (taxCode.cgstRate + taxCode.sgstRate + taxCode.igstRate + taxCode.cessRate) / 100)
        inputAccountCode = taxCode.inputAccountCode
      }
      const billRef = String(body.billRef || '').trim()
      description = `Debit Note to ${vendor}${billRef ? ` against ${billRef}` : ''}: ${reason}`
      lines = [
        { accountCode: GL_ACCOUNTS.VENDOR_PAYABLE, debit: money(amount + tax), credit: 0 },
        { accountCode: creditAccount.accountCode, debit: 0, credit: amount },
        ...(tax > 0 && inputAccountCode ? [{ accountCode: inputAccountCode, debit: 0, credit: tax }] : []),
      ]
    }

    const { prefix, jePrefix } = TYPES[type]
    const voucherNo = await nextPrefixedCode(pdb, 'finJournalEntry', 'reference', `${prefix}/${entryDate.getFullYear()}/`, 4)
    const entry = await postJournalEntry(pdb, {
      prefix: jePrefix,
      voucherType: type,
      entryDate,
      description,
      reference: voucherNo,
      siteId,
      jobCode: body.jobCode || null,
      lines,
    })
    return NextResponse.json({ success: true, data: { voucherNo, entryNo: entry?.entryNo, id: entry?.id } }, { status: 201 })
  } catch (error: any) {
    const locked = periodLockedBody(error)
    if (locked) return NextResponse.json(locked.body, { status: locked.status })
    console.error('Error posting voucher:', error)
    return NextResponse.json({ success: false, error: error?.message?.includes('not found') ? error.message : 'Failed to post voucher' }, { status: 500 })
  }
}

async function reverse(request: NextRequest, pdb: any, actor: string, body: any) {
  const id = Number(body.id)
  const reason = String(body.reason || '').trim()
  if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ success: false, error: 'id is required' }, { status: 400 })
  if (!reason) return NextResponse.json({ success: false, error: 'A reason is required to reverse a voucher' }, { status: 400 })
  const entry = await pdb.finJournalEntry.findUnique({ where: { id }, include: { site: { select: { siteCode: true } } } })
  if (!entry || !(entry.voucherType in TYPES) || !entry.reference) return NextResponse.json({ success: false, error: 'Voucher not found' }, { status: 404 })
  const denied = await assertPermission(pdb, actor, 'GL_APPROVE', { request, module: 'GL', entityId: String(id), siteCode: entry.site?.siteCode ?? null })
  if (!denied.allowed) return NextResponse.json({ success: false, error: denied.reason || 'Not allowed to reverse vouchers' }, { status: 403 })
  const result = await reverseJournalEntry(pdb, entry.reference, actor, reason)
  if (!result.success) return NextResponse.json(result, { status: 409 })
  return NextResponse.json({ success: true, data: result })
}
