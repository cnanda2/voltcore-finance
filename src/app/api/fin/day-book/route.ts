import { NextRequest, NextResponse } from 'next/server'
import { getDbForRequest } from '@/lib/db'

/**
 * ERP vouchers in Tally Day Book shape: every Posted journal entry becomes one
 * voucher row (date, particulars, vch type, vch no, debit / credit). The Day Book
 * and Sales Register screens merge these with the latest Tally import.
 *
 * The voucher type comes from the posting module's entry-number prefix; the
 * particulars are the party (customer / vendor) where the source document is known.
 */

type Group = 'sales' | 'purchase' | 'other'
// Prefix → Tally voucher type, register group and which amount column it lands in
// (Tally shows the amount on the side the party ledger is posted to).
const TYPES: Record<string, { vchType: string; group: Group; side: 'debit' | 'credit' }> = {
  'JE-AR': { vchType: 'Sales', group: 'sales', side: 'debit' },
  'JE-AR-LEGACY': { vchType: 'Sales', group: 'sales', side: 'debit' },
  'JE-SINV': { vchType: 'Sales', group: 'sales', side: 'debit' },
  'JE-CN': { vchType: 'Credit Note', group: 'sales', side: 'credit' },
  'JE-AP': { vchType: 'Purchase', group: 'purchase', side: 'credit' },
  'JE-DN': { vchType: 'Debit Note', group: 'purchase', side: 'debit' },
  'JE-AR-RCPT': { vchType: 'Receipt', group: 'other', side: 'credit' },
  'JE-PAY': { vchType: 'Payment', group: 'other', side: 'debit' },
  'JE-CV': { vchType: 'Contra', group: 'other', side: 'debit' },
}

const prefixOf = (entryNo: string) => entryNo.split('/')[0]

export async function GET(request: NextRequest) {
  try {
    const pdb = getDbForRequest(request)
    const entries = await pdb.finJournalEntry.findMany({
      where: { status: 'Posted' },
      orderBy: [{ entryDate: 'desc' }, { id: 'desc' }],
      select: { id: true, entryNo: true, entryDate: true, reference: true, description: true, voucherType: true, totalDebit: true, totalCredit: true },
    })

    // Resolve the party behind each sales / purchase voucher in a few batched lookups.
    const refs = (prefixes: string[]) => [...new Set(entries.filter(e => prefixes.includes(prefixOf(e.entryNo)) && e.reference).map(e => e.reference as string))]
    const [ar, sinv, ap, cn] = await Promise.all([
      pdb.accountsReceivable.findMany({ where: { invoiceNo: { in: refs(['JE-AR', 'JE-AR-LEGACY', 'JE-AR-RCPT']) } }, select: { invoiceNo: true, client: true } }),
      pdb.salesTaxInvoice.findMany({ where: { invoiceNo: { in: refs(['JE-SINV']) } }, select: { invoiceNo: true, customerName: true } }),
      pdb.accountsPayable.findMany({ where: { billNo: { in: refs(['JE-AP']) } }, select: { billNo: true, vendor: true } }),
      pdb.finCreditNote.findMany({ where: { creditNoteNo: { in: refs(['JE-CN']) } }, select: { creditNoteNo: true, client: true } }),
    ])
    const party = new Map<string, string>()
    ar.forEach(r => party.set(r.invoiceNo, r.client))
    sinv.forEach(r => party.set(r.invoiceNo, r.customerName))
    ap.forEach(r => party.set(r.billNo, r.vendor))
    cn.forEach(r => { if (r.client) party.set(r.creditNoteNo, r.client) })

    const data = entries.map(e => {
      const t = TYPES[prefixOf(e.entryNo)] ?? { vchType: e.voucherType || 'Journal', group: 'other' as Group, side: 'debit' as const }
      const amount = Math.max(e.totalDebit, e.totalCredit)
      return {
        date: e.entryDate.toISOString().slice(0, 10),
        particulars: (e.reference && party.get(e.reference)) || e.description || e.reference || e.entryNo,
        vchType: t.vchType,
        vchNo: e.reference || e.entryNo,
        debit: t.side === 'debit' ? amount : 0,
        credit: t.side === 'credit' ? amount : 0,
        group: t.group,
        source: 'ERP' as const,
        entryNo: e.entryNo,
        narration: e.description,
      }
    })
    return NextResponse.json({ success: true, data })
  } catch (error) {
    console.error('Error building ERP day book:', error)
    return NextResponse.json({ success: false, error: 'Failed to load ERP vouchers' }, { status: 500 })
  }
}
