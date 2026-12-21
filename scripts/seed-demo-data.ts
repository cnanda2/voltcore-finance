// Fills the non-HR tables that prisma/seed.ts leaves empty. Demo databases only.
// Run through scripts/setup-demo-db.mjs.
import { PrismaClient } from '@prisma/client'
import { postJournalEntry } from '../src/lib/gl-posting'
import { HO_BOOK_CODE } from '../src/lib/cash-book'

const db: any = new PrismaClient()

const day = (n: number) => { const d = new Date(); d.setDate(d.getDate() - n); d.setUTCHours(0, 0, 0, 0); return d }
const ahead = (n: number) => day(-n)
const period = (monthsAgo: number) => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - monthsAgo); return d.toISOString().slice(0, 7) }
const finYear = () => { const d = new Date(); const y = d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1; return `${y}-${String(y + 1).slice(-2)}` }
const pad = (n: number) => String(n).padStart(4, '0')
const each = async <T,>(rows: T[], create: (row: T, i: number) => Promise<unknown>) => { for (let i = 0; i < rows.length; i++) await create(rows[i], i) }
const many = (model: string, data: object[]) => db[model].createMany({ data })
const range = (n: number) => Array.from({ length: n }, (_, i) => i)

const SITE_HEADS = ['Amount Received', 'Travel Expenses', 'Food & Snacks', 'Fuel Expenses', 'Room Rent', 'Medical Expenses', 'Repair & Maintenance', 'Miscellaneous', 'Stationery Expenses', 'Site Purchase', 'Electricity Bill', 'Diesel', 'Advance']
const HO_HEADS = ['RECEIPT', 'SITE FUND', 'ADVANCE', 'SITE PURCHASE', 'FUEL EXPENSES', 'ROOM RENT', 'TRAVEL EXPENSES', 'REPAIR & MAINTENANCE', 'STATIONERY EXPENSES', 'MISCELLANEOUS']

async function main() {
  const [{ name }] = await db.$queryRawUnsafe('select current_database() as name')
  if (!String(name).endsWith('mockdemo')) throw new Error(`Refusing to seed "${name}": this script only runs on a *mockdemo database`)
  if (await db.finCashBook.count()) throw new Error('Demo data is already loaded')

  const sites = await db.finSite.findMany({ orderBy: { siteCode: 'asc' } })
  const jobs = await db.finJob.findMany({ take: 8 })
  const banks = await db.bankAccount.findMany()
  const parties = await db.finParty.findMany()
  const customers = parties.filter((p: any) => p.partyType === 'Customer')
  const invoices = await db.finInvoice.findMany()

  // ── GST tax codes and accounts ──
  await db.finAccount.create({ data: { accountCode: '1007', name: 'Input GST', group: 'Duties & Taxes', type: 'Asset' } })
  await many('finTaxCode', [5, 12, 18, 28].flatMap(rate => [
    { code: `GST${rate}`, description: `GST ${rate}% (CGST + SGST)`, cgstRate: rate / 2, sgstRate: rate / 2, inputAccountCode: '1007', outputAccountCode: '2002', status: 'Approved' },
    { code: `IGST${rate}`, description: `IGST ${rate}% (inter-state)`, igstRate: rate, inputAccountCode: '1007', outputAccountCode: '2002', status: 'Approved' },
  ]))
  await many('finAccountGroup', [
    { name: 'Site Debtors', parent: 'Sundry Debtors' }, { name: 'Transport Creditors', parent: 'Sundry Creditors' }, { name: 'Project Loans', parent: 'Secured Loans' },
  ])
  await many('finArea', sites.flatMap((s: any) => ['Main Plant', 'Store Yard'].map((n, i) => ({ siteId: s.id, code: `${s.siteCode}-A${i + 1}`, name: n }))))

  // ── Customer work orders ──
  await each(sites, (s: any, i) => db.finWorkOrder.create({ data: {
    workOrderNo: `WO-DEMO-${pad(i + 1)}`, customerId: s.customerId ?? customers[i % customers.length].id, siteId: s.id, date: day(120 - i * 10),
    descriptionOfWork: `Electrical erection and commissioning at ${s.name}`, orderInitiationDate: day(110), orderCompletionDate: ahead(240),
    totalAmount: 4500000 + i * 1250000, billRaisedAmount: 1500000, amountReceivedOutOfBill: 900000, status: 'Active',
  } }))

  // ── Cash books (HO + one per site) ──
  const heads: Record<string, number[]> = { HO: [], SITE: [] }
  for (const [scope, names] of [['HO', HO_HEADS], ['SITE', SITE_HEADS]] as const) {
    for (const [i, n] of names.entries()) heads[scope].push((await db.finCashHead.create({ data: { scope, name: n, isReceipt: i === 0, sortOrder: i } })).id)
  }
  // Same code the app uses (hoBook()), or the first HO entry it posts creates a second HO book.
  const books = [await db.finCashBook.create({ data: { code: HO_BOOK_CODE, name: 'HO Petty Cash', kind: 'HO' } })]
  for (const s of sites) books.push(await db.finCashBook.create({ data: { code: s.siteCode, name: `${s.name} Cash`, kind: 'SITE', siteId: s.id } }))
  let voucher = 0
  for (const book of books) {
    const scope = book.kind === 'HO' ? 'HO' : 'SITE'
    await many('finCashEntry', range(40).map(i => {
      const receipt = i % 10 === 0
      const h = receipt ? 0 : 1 + (i % (heads[scope].length - 1))
      return {
        voucherNo: `CB-DEMO-${pad(++voucher)}`, bookId: book.id, date: day(90 - i * 2), type: receipt ? 'Credit' : 'Debit',
        amount: receipt ? (scope === 'HO' ? 200000 : 80000) : 800 + ((i * 737) % 6200), headId: heads[scope][h],
        jobId: jobs.length ? jobs[i % jobs.length].id : null,
        categorySiteId: scope === 'HO' ? sites[i % sites.length].id : null, locationSiteId: scope === 'HO' ? sites[(i + 1) % sites.length].id : null,
        paymentMode: i % 3 ? 'Cash' : 'UPI', description: receipt ? 'Cash received from bank' : `${(scope === 'HO' ? HO_HEADS : SITE_HEADS)[h]} - demo voucher`,
      }
    }))
  }
  await each(['Pending', 'Approved', 'Rejected', 'Pending'], (status, i) => db.finCashRequest.create({ data: {
    requestNo: `CR-DEMO-${pad(i + 1)}`, employeeName: ['Ramesh Kumar', 'Sunita Rao', 'Imran Shaikh', 'Priya Nair'][i], siteId: sites[i % sites.length].id,
    amount: 5000 + i * 2500, purpose: 'Site consumables and local travel', status,
  } }))
  const fund = await db.finFund.create({ data: { fundCode: 'FUND-DEMO-1', fundName: 'Site Imprest Fund', status: 'Active' } })
  await each(sites.slice(0, 3), (s: any, i) => db.finPettyCashReconciliation.create({ data: { fundId: fund.id, siteId: s.id, reconDate: day(30 + i), status: 'Draft' } }))

  // ── Invoices: deductions, payments, receipts ──
  await each(invoices.slice(0, 6), (inv: any, i) => db.finInvoiceDeduction.create({ data: { invoiceId: inv.id, type: i % 2 ? 'TDS' : 'RETENTION', amount: 2500 + i * 500 } }))
  await each(invoices.slice(0, 5), async (inv: any, i) => {
    const amount = 100000 + i * 25000
    await db.finPayment.create({ data: { invoiceId: inv.id, paymentDate: day(20 - i), amount, bankAccountId: banks[i % banks.length].id, status: 'Posted' } })
    const party = customers[i % customers.length]
    const receipt = await db.finReceipt.create({ data: { receiptNo: `RCPT-DEMO-${pad(i + 1)}`, receiptDate: day(15 - i), partyName: party.name, partyId: party.id, amount, bankAccountId: banks[i % banks.length].id, status: 'Draft' } })
    await db.finReceiptAllocation.create({ data: { receiptId: receipt.id, invoiceId: inv.id, amount } })
  })
  for (const bill of await db.accountsPayable.findMany({ take: 8 })) {
    await db.accountsPayableLine.create({ data: { billId: bill.id, description: bill.description || `Supply against ${bill.billNo}`, quantity: 1, unitPrice: bill.amount } })
  }

  // ── Bank reconciliation ──
  await each(banks, async (b: any, i) => {
    await many('bankTransaction', range(8).map(j => ({
      bankAccountId: b.id, date: day(40 - j * 4), type: j % 2 ? 'Withdrawal' : 'Deposit', transactionType: j % 2 ? 'Payment' : 'Receipt',
      amount: 25000 + j * 7500, reference: `TXN-DEMO-${b.id}-${j + 1}`, party: parties[j % parties.length].name, description: j % 2 ? 'Vendor payment' : 'Customer receipt',
    })))
    await db.bankReconciliationStatement.create({ data: { bankAccountId: b.id, statementRef: `BRS-DEMO-${pad(i + 1)}`, reconDate: day(45), status: 'Approved' } })
  })

  // ── Journal templates, recurring journals, GST ──
  const rent = await db.finJournalTemplate.create({ data: { name: 'Monthly Office Rent', voucherType: 'Journal', lines: [{ account: '5005', debit: 45000, credit: 0 }, { account: '1002', debit: 0, credit: 45000 }] } })
  await db.finJournalTemplate.create({ data: { name: 'Salary Provision', voucherType: 'Journal', lines: [{ account: '5001', debit: 0, credit: 0 }, { account: '2004', debit: 0, credit: 0 }] } })
  await db.finRecurringJournal.create({ data: { name: 'Office rent - monthly', templateId: rent.id, siteId: sites[0].id, jobCode: jobs[0]?.jobCode ?? 'NA', frequency: 'Monthly', startDate: day(60), nextRunDate: ahead(12), status: 'Active' } })
  await many('finGstReturn', [1, 2, 3].flatMap(m => ['GSTR-1', 'GSTR-3B'].map(returnType => ({ returnType, period: period(m), status: m === 1 ? 'Draft' : 'Filed' }))))
  await each([2, 3], (m, i) => db.finGstPayment.create({ data: { paymentNo: `GSTPAY-DEMO-${i + 1}`, period: period(m), paymentDate: day(30 * m - 20), liabilityAccountCode: '2002', bankAccountCode: '1002', siteId: sites[0].id, status: 'Posted' } }))

  // ── CRM ──
  await each(await db.finClient.findMany({ take: 4 }), (c: any, i) => db.finClientOpportunity.create({ data: { clientId: c.id, name: `${c.name ?? 'Client'} - AMC renewal`, stage: ['Qualification', 'Proposal', 'Negotiation', 'Closed Won'][i % 4], expectedClose: ahead(30 + i * 15) } }))
  await each(await db.finOpportunity.findMany({ take: 4 }), async (o: any, i) => {
    await db.finOpportunityDocument.create({ data: { opportunityId: o.id, name: 'Scope of work.pdf', type: 'Technical', status: i % 2 ? 'Pending' : 'Uploaded' } })
    await db.finOpportunityBidCost.create({ data: { opportunityId: o.id, item: 'Site survey and tender preparation' } })
    await db.finOpportunityCompetitor.create({ data: { opportunityId: o.id, name: ['Sterling Infra', 'KEC International', 'Kalpataru', 'Voltas'][i % 4] } })
  })
  await each(await db.finSubcontract.findMany({ take: 4 }), async (s: any, i) => {
    await db.finSubcontractMilestone.create({ data: { subcontractId: s.id, description: 'Cable laying complete', dueDate: ahead(20 + i * 10), status: 'Pending' } })
    await db.finSubcontractProgressClaim.create({ data: { subcontractId: s.id, claimNo: `CLM-DEMO-${pad(i + 1)}`, date: day(10 + i), status: 'Submitted' } })
    await db.finSubcontractRetentionRelease.create({ data: { subcontractId: s.id, date: day(5 + i), status: 'Pending' } })
  })

  // ── Tally and notifications ──
  await each(['DayBook', 'SundryDebtors', 'SundryCreditors'], (syncType, i) => db.finTallySync.create({ data: { syncType, fileName: `${syncType.toLowerCase()}-demo.xlsx`, status: i === 2 ? 'Failed' : 'Completed' } }))
  await each(invoices.slice(0, 4), (inv: any, i) => db.finTallyVoucher.create({ data: { finYear: finYear(), voucherNo: inv.invoiceNo, voucherType: 'Sales', companyName: 'VoltCore Demo', erpRefType: 'FinInvoice', erpRefId: inv.id, hash: `demo-${i}`, status: i ? 'Pending' : 'Acked' } }))
  await each(invoices.slice(0, 5), (inv: any, i) => db.finNotification.create({ data: { userEmail: 'finance_admin@voltcore.in', entityType: 'FinInvoice', entityId: String(inv.id), title: `Invoice ${inv.invoiceNo}`, message: 'Demo reminder: invoice awaiting follow-up', type: i % 2 ? 'warning' : 'info', status: 'unread' } }))
  await many('syncConfig', ['tally', 'biometric'].map(module => ({ module })))

  // ── Store logs ──
  const checks = ['cleanliness', 'pending-receipts', 'inspect-receipts', 'grn-register', 'approved-mrs', 'returns', 'critical-stock', 'daily-report', 'secure-store', 'backup', 'fifo', 'safe-stacking', 'material-tags', 'weather-protection', 'cylinders', 'fire-safety', 'high-value']
    .map(id => ({ id, status: 'Done', note: '' }))
  await each(sites.slice(0, 3), (s: any) => db.finStoreRoutineCheck.create({ data: { siteId: s.id, routineDate: day(0), routineType: 'Daily', completedBy: 'Store Keeper', checks } }))
  await many('finDieselLog', range(10).map(i => ({ logDate: day(i), siteId: sites[i % sites.length].id, vehicle: ['Hydra', 'Pickup', 'DG Set'][i % 3] })))
  await many('finGasCylinderLog', range(8).map(i => ({ logDate: day(i), siteId: sites[i % sites.length].id, gasType: ['O2', 'DA', 'Argon', 'CO2'][i % 4] })))
  await many('finDailyIssue', range(10).map(i => ({ issueDate: day(i), siteId: sites[i % sites.length].id, itemName: ['Welding rod', 'Cutting wheel', 'Hand gloves', 'Cable tie'][i % 4], receiverName: ['Ramesh', 'Imran', 'Suresh'][i % 3] })))

  // ── Legacy stock ledger ──
  await many('itemCategory', ['Cables', 'Switchgear', 'Consumables', 'Tools'].map(n => ({ name: n })))
  const items = await db.item.findMany({ take: 6 })
  const warehouses = await db.warehouse.findMany()
  if (items.length && warehouses.length) {
    await each(warehouses, (w: any, i) => db.warehouseLocation.create({ data: { warehouseId: w.id, name: `Rack ${i + 1}`, code: `R${w.id}-${i + 1}` } }))
    await each(items, async (item: any, i) => {
      const w = warehouses[i % warehouses.length]
      const entry = await db.stockEntry.create({ data: { entryNo: `SE-DEMO-${pad(i + 1)}`, postingDate: day(25 - i), type: 'Receipt', toWarehouseId: w.id, status: 'Submitted', updatedAt: new Date() } })
      await db.stockEntryLine.create({ data: { stockEntryId: entry.id, itemId: item.id, qty: 10 + i, rate: 250 + i * 40 } })
      await db.stockLedger.create({ data: { itemId: item.id, warehouseId: w.id, stockEntryId: entry.id, qtyChange: 10 + i, balanceQty: 10 + i, postingDate: day(25 - i) } })
    })
  }

  // ── Safety and equipment ──
  await many('equipment', range(6).map(i => ({ equipmentCode: `EQ-DEMO-${i + 1}`, name: ['Hydra crane', 'DG set 125kVA', 'Welding machine', 'Cable drum jack', 'Megger tester', 'Boom lift'][i], site: sites[i % sites.length].name, status: i === 3 ? 'Maintenance' : 'Operational' })))
  await many('workPermit', range(5).map(i => ({ permitNo: `PTW-DEMO-${i + 1}`, type: ['Hot Work', 'LOTO', 'Height Work', 'Confined Space', 'Excavation'][i], location: sites[i % sites.length].name, issuedTo: 'Site crew', expiry: ahead(7 - i * 3), status: i < 3 ? 'Active' : 'Closed' })))
  await many('incident', range(4).map(i => ({ refNo: `INC-DEMO-${i + 1}`, date: day(8 + i * 11), site: sites[i % sites.length].name, type: ['Near Miss', 'First Aid', 'Property Damage', 'Near Miss'][i], severity: ['Low', 'Medium', 'Low', 'High'][i], person: 'Contract worker', status: i ? 'Closed' : 'Investigating' })))

  // ── P&L groups on accounts, GST tax codes on invoices and bills (both reports filter on them) ──
  for (const [plGroup, codes] of [['Revenue', ['4001', '4002', '4003']], ['Cost of Sales', ['5003']], ['Direct Expenses', ['5002']], ['Indirect Expenses', ['5001', '5004', '5005']]] as const) {
    await db.finAccount.updateMany({ where: { accountCode: { in: [...codes] } }, data: { plGroup } })
  }
  const taxId = async (code: string) => (await db.finTaxCode.findUnique({ where: { code } })).id
  const [gst, igst] = [await taxId('GST18'), await taxId('IGST18')]
  for (const i of invoices) await db.finInvoice.update({ where: { id: i.id }, data: { taxCodeId: i.igstAmount > 0 ? igst : gst } })
  const toApprove = await db.accountsPayable.findMany({ where: { status: 'Pending' }, take: 3, select: { id: true } })
  await db.accountsPayable.updateMany({ where: { id: { in: toApprove.map((b: any) => b.id) } }, data: { status: 'Approved' } })
  await db.accountsPayable.updateMany({ where: { status: { in: ['Approved', 'Partially Paid', 'Paid'] } }, data: { taxCodeId: gst, itcEligible: true, itcReviewedBy: 'finance_admin@voltcore.in', itcReviewedAt: day(5) } })

  // ── Company GSTIN and ledger postings ──
  await db.companySettings.create({ data: { key: 'gst', value: '27AAACV1234A1Z5', label: 'Registered Address (GST)', updatedAt: new Date() } })
  const post = (prefix: string, voucherType: any, ago: number, description: string, reference: string, siteId: number, dr: string, cr: string, amount: number) =>
    postJournalEntry(db, { prefix, voucherType, entryDate: day(ago), description, reference, siteId, lines: [{ accountCode: dr, debit: amount, credit: 0 }, { accountCode: cr, debit: 0, credit: amount }] })
  await each(invoices, (inv: any, i) => post('JE-AR', 'Sales', 75 - i * 6, `Sales invoice ${inv.invoiceNo}`, inv.invoiceNo, inv.siteId, '1004', '4001', inv.grandTotal || 100000))
  await each(await db.accountsPayable.findMany(), (b: any, i) => post('JE-AP', 'Journal', 70 - i * 6, `Purchase bill ${b.billNo}`, b.billNo, b.siteId ?? sites[0].id, '5003', '2001', b.totalAmount || b.amount))
  await each(range(5), (_, i) => post('JE-RCT', 'Receipt', 35 - i * 5, 'Customer receipt', `RCPT-DEMO-${pad(i + 1)}`, sites[i % sites.length].id, '1002', '1004', 100000 + i * 25000))
  await each(range(5), (_, i) => post('JE-PAY', 'Payment', 33 - i * 5, 'Vendor payment', `PAY-DEMO-${pad(i + 1)}`, sites[i % sites.length].id, '2001', '1002', 60000 + i * 15000))
  await each(range(3), (_, i) => post('JE-CV', 'Contra', 18 - i * 6, 'Cash withdrawn from bank', `CV-DEMO-${pad(i + 1)}`, sites[i].id, '1001', '1002', 25000 + i * 5000))
  await each(range(3), (_, i) => post('JE-DN', 'Debit Note', 16 - i * 6, 'Damaged material returned to vendor', `DN-DEMO-${pad(i + 1)}`, sites[i].id, '2001', '5003', 8000 + i * 2000))

  // ── Full finance access for the demo logins ──
  const director = await db.finRole.findUnique({ where: { code: 'DIRECTOR' } })
  const admins = [...new Set(['finance_admin@voltcore.in', process.env.DEMO_ADMIN_EMAIL].filter(Boolean))]
  await many('finUserRole', admins.map(userEmail => ({ userEmail, roleId: director.id })))

  console.log('Extra demo data loaded')
}

main().catch(e => { console.error(e.message); process.exitCode = 1 }).finally(() => db.$disconnect())
