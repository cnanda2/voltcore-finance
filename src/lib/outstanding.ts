// What is still owed on AP bills and AR invoices, using the same statuses the
// Payables / Receivables screens treat as open.

const AP_OPEN = ['Pending', 'Approved', 'Partially Paid', 'Overdue']
const AR_OPEN = ['Pending', 'Approved', 'Partially Received', 'Overdue']

type Due = { status: string; dueDate: Date | null; totalAmount: number }
type Bill = Due & { paidAmount: number }
type Receivable = Due & { receivedAmount: number; tdsAmount: number; otherDeduction: number }

export const apBalance = (r: Bill): number =>
  AP_OPEN.includes(r.status) ? Math.max(0, r.totalAmount - (r.paidAmount || 0)) : 0

export const arBalance = (r: Receivable): number =>
  AR_OPEN.includes(r.status)
    ? Math.max(0, r.totalAmount - (r.receivedAmount || 0) - (r.tdsAmount || 0) - (r.otherDeduction || 0))
    : 0

export const apPaid = (r: Bill): number => (r.status === 'Paid' ? r.totalAmount : r.paidAmount || 0)

export const arReceived = (r: Receivable): number => (r.status === 'Received' ? r.totalAmount : r.receivedAmount || 0)

// Nothing stamps records "Overdue" as days pass, so the due date decides.
export const isOverdue = (r: Due, today = new Date().toLocaleDateString('en-CA')): boolean =>
  r.status === 'Overdue' || (!!r.dueDate && r.dueDate.toISOString().slice(0, 10) < today)
