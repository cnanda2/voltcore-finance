import { NextRequest, NextResponse } from 'next/server'
import { getDbForRequest } from '@/lib/db'
import { primaryOf } from '@/lib/tally-groups'

export const dynamic = 'force-dynamic'

// Tally-style period ledger view.
//
//   GET /api/ledger/view?from=YYYY-MM-DD&to=YYYY-MM-DD
//
// Returns, for every FinAccount:
//   opening  – net balance carried forward from before `from`
//   debit    – debit movement inside [from, to]
//   credit   – credit movement inside [from, to]
//   closing  – opening + period movement, signed in the account's normal
//              direction (Dr for Asset/Expense, Cr for Liability/Equity/Income)
//   balanceType – 'Dr' | 'Cr' for the closing balance
//
// Only Posted journal lines count, matching /api/ledger so the two screens
// always agree. `groups` aggregates closing balances by account group and
// `summary` carries the headline totals used by the Group Summary screen.

function dayKey(d: Date): string {
  return d.toISOString().slice(0, 10)
}

const DEBIT_NORMAL = new Set(['Asset', 'Expense'])

export async function GET(request: NextRequest) {
  try {
    const pdb = getDbForRequest(request)
    const { searchParams } = new URL(request.url)
    const from = searchParams.get('from') || null
    const to = searchParams.get('to') || null

    const [accounts, postedLines] = await Promise.all([
      pdb.finAccount.findMany({
        orderBy: { accountCode: 'asc' },
        include: { parent: { select: { accountCode: true } } },
      }),
      pdb.finJournalLine.findMany({
        where: { entry: { is: { status: 'Posted' } } },
        select: { accountId: true, debit: true, credit: true, entry: { select: { entryDate: true } } },
      }),
    ])

    type Acc = {
      id: number
      source: string
      accountCode: string
      name: string
      group: string | null
      type: string | null
      parentAccount: string | null
      status: string
      opening: number
      debit: number
      credit: number
      closing: number
      balanceType: string
    }

    const map = new Map<number, Acc>()
    for (const a of accounts) {
      map.set(a.id, {
        id: a.id,
        source: 'fin',
        accountCode: a.accountCode,
        name: a.name,
        group: a.group,
        type: a.type,
        parentAccount: a.parent?.accountCode || null,
        status: a.isActive ? 'Active' : 'Inactive',
        opening: 0,
        debit: 0,
        credit: 0,
        closing: 0,
        balanceType: DEBIT_NORMAL.has(a.type) ? 'Dr' : 'Cr',
      })
    }

    for (const line of postedLines) {
      const acc = map.get(line.accountId)
      if (!acc) continue
      const debitNormal = DEBIT_NORMAL.has(acc.type || '')
      const movement = debitNormal ? line.debit - line.credit : line.credit - line.debit
      const day = dayKey(line.entry.entryDate)
      if (from && day < from) {
        acc.opening += movement
      } else if (to && day > to) {
        continue
      } else {
        acc.debit += line.debit
        acc.credit += line.credit
      }
    }

    const rows: Acc[] = [...map.values()].map((acc) => {
      const debitNormal = DEBIT_NORMAL.has(acc.type || '')
      const periodMovement = debitNormal ? acc.debit - acc.credit : acc.credit - acc.debit
      const closing = acc.opening + periodMovement
      const balanceType = closing === 0
        ? (debitNormal ? 'Dr' : 'Cr')
        : (closing > 0 ? (debitNormal ? 'Dr' : 'Cr') : (debitNormal ? 'Cr' : 'Dr'))
      return { ...acc, closing: Math.abs(closing) < 0.005 ? 0 : closing, balanceType }
    })

    const groupMap = new Map<string, { group: string; opening: number; debit: number; credit: number; closing: number; count: number }>()
    for (const r of rows) {
      const g = primaryOf(r.group, r.type)
      const cur = groupMap.get(g) || { group: g, opening: 0, debit: 0, credit: 0, closing: 0, count: 0 }
      cur.opening += r.opening
      cur.debit += r.debit
      cur.credit += r.credit
      cur.closing += r.closing
      cur.count += 1
      groupMap.set(g, cur)
    }

    const pg = (p: string) => groupMap.get(p)?.closing || 0
    const assets = pg('Assets')
    const liabilities = pg('Liabilities')
    const capital = pg('Capital')
    const income = pg('Income')
    const expenses = pg('Expenses')

    return NextResponse.json({
      success: true,
      data: {
        from,
        to,
        accounts: rows.sort((a, b) => a.accountCode.localeCompare(b.accountCode)),
        groups: [...groupMap.values()].sort((a, b) => a.group.localeCompare(b.group)),
        summary: {
          assets,
          liabilities,
          capital,
          income,
          expenses,
          netProfit: income - expenses,
          totalDebit: rows.reduce((s, r) => s + r.debit, 0),
          totalCredit: rows.reduce((s, r) => s + r.credit, 0),
        },
      },
    })
  } catch (error) {
    console.error('Error building ledger view:', error)
    return NextResponse.json({ success: false, error: 'Failed to build ledger view' }, { status: 500 })
  }
}