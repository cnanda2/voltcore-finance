import { NextRequest, NextResponse } from 'next/server'
import { getDbForRequest } from '@/lib/db'

export const dynamic = 'force-dynamic'

// Tally-style per-ledger voucher drill.
//
//   GET /api/ledger/vouchers?code=1001&from=YYYY-MM-DD&to=YYYY-MM-DD
//
// Returns the account header, its opening balance, every Posted voucher that
// touches the account inside the period (with a running balance), and the
// closing balance. Only Posted lines are included so the drill always agrees
// with /api/ledger and /api/ledger/view.

const DEBIT_NORMAL = new Set(['Asset', 'Expense'])

function dayKey(d: Date): string {
  return d.toISOString().slice(0, 10)
}

export async function GET(request: NextRequest) {
  try {
    const pdb = getDbForRequest(request)
    const { searchParams } = new URL(request.url)
    const code = searchParams.get('code')
    if (!code) return NextResponse.json({ success: false, error: 'Account code is required' }, { status: 400 })
    const from = searchParams.get('from') || null
    const to = searchParams.get('to') || null

    const account = await pdb.finAccount.findUnique({
      where: { accountCode: code },
      include: { parent: { select: { accountCode: true } } },
    })
    if (!account) return NextResponse.json({ success: false, error: 'Account not found' }, { status: 404 })

    const lines = await pdb.finJournalLine.findMany({
      where: { accountId: account.id, entry: { is: { status: 'Posted' } } },
      select: {
        debit: true,
        credit: true,
        description: true,
        entry: {
          select: {
            id: true,
            entryNo: true,
            entryDate: true,
            voucherType: true,
            status: true,
            description: true,
            reference: true,
          },
        },
      },
      orderBy: { entry: { entryDate: 'asc' } },
    })

    const debitNormal = DEBIT_NORMAL.has(account.type)
    const movementOf = (debit: number, credit: number) => (debitNormal ? debit - credit : credit - debit)

    let opening = 0
    for (const line of lines) {
      const day = dayKey(line.entry.entryDate)
      if (from && day < from) opening += movementOf(line.debit, line.credit)
    }
    const openingBefore = opening
    const vouchers: Array<{
      entryId: number
      entryNo: string
      date: string
      voucherType: string | null
      status: string
      description: string | null
      reference: string | null
      debit: number
      credit: number
      balance: number
      balanceType: string
    }> = []

    for (const line of lines) {
      const day = dayKey(line.entry.entryDate)
      const movement = movementOf(line.debit, line.credit)
      if (from && day < from) continue
      if (to && day > to) continue
      opening += movement
      vouchers.push({
        entryId: line.entry.id,
        entryNo: line.entry.entryNo,
        date: day,
        voucherType: line.entry.voucherType,
        status: line.entry.status,
        description: line.description || line.entry.description,
        reference: line.entry.reference,
        debit: line.debit,
        credit: line.credit,
        balance: Math.abs(opening) < 0.005 ? 0 : opening,
        balanceType: opening >= 0 ? (debitNormal ? 'Dr' : 'Cr') : (debitNormal ? 'Cr' : 'Dr'),
      })
    }

    const closing = opening
    return NextResponse.json({
      success: true,
      data: {
        account: {
          id: account.id,
          accountCode: account.accountCode,
          name: account.name,
          group: account.group,
          type: account.type,
          parentAccount: account.parent?.accountCode || null,
        },
        from,
        to,
        opening: Math.abs(openingBefore) < 0.005 ? 0 : openingBefore,
        vouchers,
        closing: Math.abs(closing) < 0.005 ? 0 : closing,
        balanceType: closing >= 0 ? (debitNormal ? 'Dr' : 'Cr') : (debitNormal ? 'Cr' : 'Dr'),
        debitTotal: vouchers.reduce((s, v) => s + v.debit, 0),
        creditTotal: vouchers.reduce((s, v) => s + v.credit, 0),
      },
    })
  } catch (error) {
    console.error('Error building ledger vouchers:', error)
    return NextResponse.json({ success: false, error: 'Failed to build ledger vouchers' }, { status: 500 })
  }
}