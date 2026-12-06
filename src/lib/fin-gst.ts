// GST period data for returns, filing and payments.
//
// Outward supplies come from both invoice sources the app posts to the GL:
// Finance invoices (FinInvoice, approved tax code only — same rule as the
// GST registers) and Sales › Tax Invoices (SalesTaxInvoice). Inward supplies
// (ITC) come from reviewed, ITC-eligible AP bills, again matching the
// existing GST Purchase Register.

const n = (v: unknown) => Math.round((Number(v) || 0) * 100) / 100
const EXCLUDED = ['Draft', 'Rejected', 'Cancelled']

export function periodRange(period: string): { from: Date; to: Date } {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) throw new Error('Period must be YYYY-MM')
  const [y, m] = period.split('-').map(Number)
  return { from: new Date(Date.UTC(y, m - 1, 1)), to: new Date(Date.UTC(y, m, 0, 23, 59, 59, 999)) }
}

export function periodEndISO(period: string) {
  const [y, m] = period.split('-').map(Number)
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10)
}

/** GSTN return period "MMYYYY". */
export const fp = (period: string) => `${period.slice(5, 7)}${period.slice(0, 4)}`

const ddmmyyyy = (d: Date | string) => {
  const iso = new Date(d).toISOString().slice(0, 10)
  return `${iso.slice(8, 10)}-${iso.slice(5, 7)}-${iso.slice(0, 4)}`
}

const GSTIN_RE = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/
export const isGstin = (v: unknown) => GSTIN_RE.test(String(v ?? '').trim().toUpperCase())

/** Two-digit state code from a place-of-supply value ("22", "22-Chhattisgarh", …) or a GSTIN. */
function stateCode(...candidates: unknown[]): string | null {
  for (const c of candidates) {
    const m = String(c ?? '').trim().match(/^(\d{2})/)
    if (m) return m[1]
  }
  return null
}

export interface OutwardDoc {
  source: 'Finance Invoice' | 'Sales Tax Invoice'
  invoiceNo: string
  date: Date
  ctin: string | null
  party: string
  pos: string | null
  rate: number
  hsn: string | null
  taxable: number
  igst: number
  cgst: number
  sgst: number
  cess: number
  value: number
}

export async function collectOutward(db: any, period: string, companyStateCode: string | null): Promise<OutwardDoc[]> {
  const { from, to } = periodRange(period)
  const [fin, sales] = await Promise.all([
    db.finInvoice.findMany({
      where: { invoiceDate: { gte: from, lte: to }, status: { notIn: EXCLUDED } },
      include: { party: true, taxCode: true },
    }),
    db.salesTaxInvoice.findMany({
      where: { invoiceDate: { gte: from, lte: to }, status: { notIn: EXCLUDED } },
      include: { items: true },
    }),
  ])
  const docs: OutwardDoc[] = []
  for (const i of fin) {
    if (i.taxCode?.status !== 'Approved') continue
    const ctin = isGstin(i.party?.gstin) ? String(i.party.gstin).toUpperCase() : null
    docs.push({
      source: 'Finance Invoice',
      invoiceNo: i.invoiceNo,
      date: i.invoiceDate,
      ctin,
      party: i.party?.name || i.client || '—',
      pos: stateCode(i.placeOfSupply, ctin, companyStateCode),
      rate: n((i.taxCode?.cgstRate || 0) + (i.taxCode?.sgstRate || 0) + (i.taxCode?.igstRate || 0)),
      hsn: i.hsnSac || i.taxCode?.hsnSac || null,
      taxable: n(i.taxableValue), igst: n(i.igstAmount), cgst: n(i.cgstAmount), sgst: n(i.sgstAmount), cess: n(i.cessAmount),
      value: n(i.grandTotal || i.invoiceValue),
    })
  }
  for (const i of sales) {
    const ctin = isGstin(i.customerGstin) ? String(i.customerGstin).toUpperCase() : null
    docs.push({
      source: 'Sales Tax Invoice',
      invoiceNo: i.invoiceNo,
      date: i.invoiceDate,
      ctin,
      party: i.customerName || '—',
      pos: stateCode(i.customerStateCode, i.placeOfSupply, ctin, companyStateCode),
      rate: n(Number(i.cgstRate) + Number(i.sgstRate) + Number(i.igstRate)),
      hsn: i.items?.find((it: any) => it.hsnSac)?.hsnSac || null,
      taxable: n(i.taxableAmount), igst: n(i.igstAmount), cgst: n(i.cgstAmount), sgst: n(i.sgstAmount), cess: n(i.cessAmount),
      value: n(i.totalAmount),
    })
  }
  return docs.sort((a, b) => +new Date(a.date) - +new Date(b.date))
}

export interface InwardDoc { billNo: string; supplierInvoiceNo: string | null; date: Date | null; vendor: string; gstin: string | null; taxable: number; tax: number; total: number }

export async function collectInward(db: any, period: string): Promise<InwardDoc[]> {
  const { from, to } = periodRange(period)
  const bills = await db.accountsPayable.findMany({
    where: { billDate: { gte: from, lte: to }, itcEligible: true, itcReviewedAt: { not: null }, status: { in: ['Approved', 'Partially Paid', 'Paid'] } },
    include: { taxCode: true, party: true },
  })
  return bills
    .filter((b: any) => b.taxCode?.status === 'Approved')
    .map((b: any) => ({
      billNo: b.billNo,
      supplierInvoiceNo: b.invoiceRef || null,
      date: b.billDate,
      vendor: b.vendor,
      gstin: isGstin(b.party?.gstin) ? String(b.party.gstin).toUpperCase() : null,
      taxable: n(b.amount),
      tax: n(b.tax),
      total: n(b.totalAmount),
    }))
}

export async function periodSummary(db: any, period: string, companyStateCode: string | null) {
  const [outward, inward, payments] = await Promise.all([
    collectOutward(db, period, companyStateCode),
    collectInward(db, period),
    db.finGstPayment.findMany({ where: { period, status: 'Posted' } }),
  ])
  const sum = (rows: any[], k: string) => n(rows.reduce((s, r) => s + (Number(r[k]) || 0), 0))
  const outputTax = n(sum(outward, 'igst') + sum(outward, 'cgst') + sum(outward, 'sgst') + sum(outward, 'cess'))
  const itc = sum(inward, 'tax')
  const paidCash = n(sum(payments, 'igst') + sum(payments, 'cgst') + sum(payments, 'sgst') + sum(payments, 'cess'))
  const itcUtilised = sum(payments, 'itcUtilised')
  return {
    period,
    outward: {
      count: outward.length,
      b2bCount: outward.filter(d => d.ctin).length,
      b2cCount: outward.filter(d => !d.ctin).length,
      taxable: sum(outward, 'taxable'), igst: sum(outward, 'igst'), cgst: sum(outward, 'cgst'), sgst: sum(outward, 'sgst'), cess: sum(outward, 'cess'),
      outputTax,
    },
    inward: { count: inward.length, taxable: sum(inward, 'taxable'), itc },
    netPayable: n(Math.max(0, outputTax - itc)),
    payments: { count: payments.length, paidCash, itcUtilised, interestAndFees: n(sum(payments, 'interest') + sum(payments, 'lateFee') + sum(payments, 'penalty')) },
    balanceDue: n(Math.max(0, outputTax - itcUtilised - paidCash)),
  }
}

/**
 * GSTR-1 in the GSTN offline-tool JSON layout (b2b, b2cl, b2cs, hsn). Load it
 * into the GST Offline Tool / portal "Prepare offline" to validate before filing.
 */
export function buildGstr1Json(companyGstin: string, period: string, docs: OutwardDoc[]) {
  const companyState = companyGstin.slice(0, 2)
  const B2CL_LIMIT = 100000 // inter-state B2C invoices above ₹1 lakh are reported invoice-wise
  const itm = (d: OutwardDoc) => ({ num: 1, itm_det: { txval: d.taxable, rt: d.rate, iamt: d.igst, camt: d.cgst, samt: d.sgst, csamt: d.cess } })

  const b2bMap = new Map<string, any[]>()
  const b2clMap = new Map<string, any[]>()
  const b2cs = new Map<string, any>()
  const hsn = new Map<string, any>()

  for (const d of docs) {
    const pos = d.pos || companyState
    const inter = pos !== companyState
    if (d.ctin) {
      const list = b2bMap.get(d.ctin) || []
      list.push({ inum: d.invoiceNo, idt: ddmmyyyy(d.date), val: d.value, pos, rchrg: 'N', inv_typ: 'R', itms: [itm(d)] })
      b2bMap.set(d.ctin, list)
    } else if (inter && d.value > B2CL_LIMIT) {
      const list = b2clMap.get(pos) || []
      list.push({ inum: d.invoiceNo, idt: ddmmyyyy(d.date), val: d.value, itms: [{ num: 1, itm_det: { txval: d.taxable, rt: d.rate, iamt: d.igst, csamt: d.cess } }] })
      b2clMap.set(pos, list)
    } else {
      const key = `${pos}|${d.rate}|${inter ? 'INTER' : 'INTRA'}`
      const cur = b2cs.get(key) || { sply_ty: inter ? 'INTER' : 'INTRA', pos, typ: 'OE', rt: d.rate, txval: 0, iamt: 0, camt: 0, samt: 0, csamt: 0 }
      cur.txval = n(cur.txval + d.taxable); cur.iamt = n(cur.iamt + d.igst); cur.camt = n(cur.camt + d.cgst); cur.samt = n(cur.samt + d.sgst); cur.csamt = n(cur.csamt + d.cess)
      b2cs.set(key, cur)
    }
    const hkey = `${d.hsn || 'NA'}|${d.rate}`
    const h = hsn.get(hkey) || { hsn_sc: d.hsn || '', desc: '', uqc: 'NA', qty: 0, rt: d.rate, txval: 0, iamt: 0, camt: 0, samt: 0, csamt: 0 }
    h.txval = n(h.txval + d.taxable); h.iamt = n(h.iamt + d.igst); h.camt = n(h.camt + d.cgst); h.samt = n(h.samt + d.sgst); h.csamt = n(h.csamt + d.cess)
    hsn.set(hkey, h)
  }

  const json: any = { gstin: companyGstin, fp: fp(period), version: 'GST3.2', hash: 'hash' }
  if (b2bMap.size) json.b2b = [...b2bMap].map(([ctin, inv]) => ({ ctin, inv }))
  if (b2clMap.size) json.b2cl = [...b2clMap].map(([pos, inv]) => ({ pos, inv }))
  if (b2cs.size) json.b2cs = [...b2cs.values()]
  if (hsn.size) json.hsn = { data: [...hsn.values()].map((h, i) => ({ num: i + 1, ...h })) }
  return json
}

/* ── GSTR-2B reconciliation ─────────────────────────────────────── */

const normInv = (v: unknown) => String(v ?? '').toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/^0+/, '')

export interface TwoBDoc { ctin: string; supplier: string; invoiceNo: string; date: string; taxable: number; tax: number; value: number }

/** Accepts the portal's GSTR-2B JSON download (data.docdata.b2b[].inv[]) or a bare { b2b: [...] }. */
export function parseGstr2b(raw: any): TwoBDoc[] {
  const b2b = raw?.data?.docdata?.b2b ?? raw?.docdata?.b2b ?? raw?.b2b
  if (!Array.isArray(b2b)) throw new Error('No B2B section found — upload the GSTR-2B JSON downloaded from the GST portal')
  const out: TwoBDoc[] = []
  for (const sup of b2b) {
    for (const inv of sup?.inv ?? []) {
      const items = Array.isArray(inv?.items) ? inv.items : Array.isArray(inv?.itms) ? inv.itms.map((x: any) => x.itm_det || x) : []
      const taxable = items.reduce((s: number, it: any) => s + (Number(it.txval) || 0), 0)
      const tax = items.reduce((s: number, it: any) => s + (Number(it.igst ?? it.iamt) || 0) + (Number(it.cgst ?? it.camt) || 0) + (Number(it.sgst ?? it.samt) || 0) + (Number(it.cess ?? it.csamt) || 0), 0)
      out.push({
        ctin: String(sup.ctin || '').toUpperCase(),
        supplier: sup.trdnm || sup.ctin || '—',
        invoiceNo: String(inv.inum ?? ''),
        date: String(inv.dt ?? inv.idt ?? ''),
        taxable: n(inv.txval ?? taxable),
        tax: n(tax),
        value: n(inv.val),
      })
    }
  }
  return out
}

export function reconcile2b(portal: TwoBDoc[], books: InwardDoc[]) {
  const key = (gstin: string | null, inv: unknown) => `${gstin || ''}|${normInv(inv)}`
  const bookMap = new Map<string, InwardDoc>()
  const noGstin: InwardDoc[] = []
  for (const b of books) {
    if (!b.gstin || !b.supplierInvoiceNo) { noGstin.push(b); continue }
    bookMap.set(key(b.gstin, b.supplierInvoiceNo), b)
  }
  const matched: any[] = [], mismatched: any[] = [], onlyInPortal: any[] = []
  for (const p of portal) {
    const k = key(p.ctin, p.invoiceNo)
    const b = bookMap.get(k)
    if (!b) { onlyInPortal.push(p); continue }
    bookMap.delete(k)
    const taxDiff = n(p.tax - b.tax)
    const row = { gstin: p.ctin, supplier: p.supplier, invoiceNo: p.invoiceNo, billNo: b.billNo, portalTax: p.tax, booksTax: b.tax, taxDiff, portalTaxable: p.taxable, booksTaxable: b.taxable }
    if (Math.abs(taxDiff) <= 1) matched.push(row); else mismatched.push(row)
  }
  const onlyInBooks = [...bookMap.values()]
  return {
    matched, mismatched, onlyInPortal, onlyInBooks, booksWithoutGstin: noGstin,
    totals: {
      portalTax: n(portal.reduce((s, p) => s + p.tax, 0)),
      booksTax: n(books.reduce((s, b) => s + b.tax, 0)),
      matchedTax: n(matched.reduce((s, r) => s + r.booksTax, 0)),
    },
  }
}

/** Company GSTIN from Settings (CompanySettings key "gst"). */
export async function companyGstin(db: any): Promise<string> {
  const row = await db.companySettings.findUnique({ where: { key: 'gst' } })
  return String(row?.value || '').trim().toUpperCase()
}
