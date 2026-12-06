import { NextRequest, NextResponse } from 'next/server'
import { getDbForRequest } from '@/lib/db'

/**
 * Party-wise closing balances from the ERP's own sub-ledgers, in the shape of
 * Tally's Sundry Debtors / Sundry Creditors group summary.
 *
 *  Debtors  — AR invoices (total less received, TDS and other deductions) and
 *             RA / client invoices (grand total less their open balance; receipts
 *             and credit notes already reduce that balance).
 *  Creditors — AP bills (total less paid).
 *
 * Debit = invoiced to the party, Credit = settled, closing = Debit − Credit
 * (Dr for debtors, Cr for creditors).
 */

const SKIP = new Set(['Draft', 'Rejected', 'Cancelled', 'Void'])
const r2 = (n: number) => Math.round(n * 100) / 100

interface Row { name: string; debit: number; credit: number; documents: number }

function add(map: Map<string, Row>, name: string | null | undefined, debit: number, credit: number) {
  const n = (name || '').trim() || 'Unassigned'
  const key = n.toLowerCase()
  const row = map.get(key) ?? { name: n, debit: 0, credit: 0, documents: 0 }
  row.debit += debit
  row.credit += credit
  row.documents += 1
  map.set(key, row)
}

const finish = (map: Map<string, Row>) => [...map.values()].map(r => ({ ...r, debit: r2(r.debit), credit: r2(r.credit) }))

export async function GET(request: NextRequest) {
  try {
    const pdb = getDbForRequest(request)
    const [ar, inv, ap] = await Promise.all([
      pdb.accountsReceivable.findMany({ select: { client: true, totalAmount: true, receivedAmount: true, tdsAmount: true, otherDeduction: true, status: true } }),
      pdb.finInvoice.findMany({ select: { client: true, party: { select: { name: true } }, grandTotal: true, balanceAmount: true, receivedAmount: true, tdsDeduction: true, status: true } }),
      pdb.accountsPayable.findMany({ select: { vendor: true, totalAmount: true, paidAmount: true, status: true } }),
    ])

    const debtors = new Map<string, Row>()
    for (const r of ar) {
      if (SKIP.has(r.status)) continue
      const settled = Math.min(r.totalAmount, (r.receivedAmount || 0) + (r.tdsAmount || 0) + (r.otherDeduction || 0))
      add(debtors, r.client, r.totalAmount, settled)
    }
    for (const r of inv) {
      if (SKIP.has(r.status)) continue
      // Same outstanding rule as the receipts and credit-note screens.
      const open = r.status === 'Paid' ? 0
        : r.balanceAmount > 0 ? r.balanceAmount
        : Math.max(0, r.grandTotal - r.receivedAmount - r.tdsDeduction)
      add(debtors, r.party?.name || r.client, r.grandTotal, Math.max(0, r.grandTotal - open))
    }

    const creditors = new Map<string, Row>()
    for (const r of ap) {
      if (SKIP.has(r.status)) continue
      // Creditors are Cr balances: the bill is credited, payments debited.
      add(creditors, r.vendor, Math.min(r.totalAmount, r.paidAmount || 0), r.totalAmount)
    }

    return NextResponse.json({ success: true, data: { debtors: finish(debtors), creditors: finish(creditors) } })
  } catch (error) {
    console.error('Error building sundry balances:', error)
    return NextResponse.json({ success: false, error: 'Failed to load party balances' }, { status: 500 })
  }
}
