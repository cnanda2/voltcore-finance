/**
 * Validate and normalise expense-claim line items from a request body, shared
 * by the expense-claim and site-expense create/edit routes.
 * Throws ExpenseItemsError on bad input so callers can answer 400.
 */
export class ExpenseItemsError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ExpenseItemsError'
  }
}

export function normalizeItems(items: unknown) {
  if (!Array.isArray(items)) return { items: [], totalAmount: 0 }
  const normalized = items.map((item: any) => ({
    itemDate: item.itemDate ? new Date(item.itemDate) : null,
    category: String(item.category ?? ''),
    name: item.name ? String(item.name) : null,
    description: item.description ? String(item.description) : null,
    amount: Number(item.amount),
    remark: item.remark ? String(item.remark) : null,
    receiptUrl: item.receiptUrl ? String(item.receiptUrl) : null,
    accountId: item.accountId ? Number(item.accountId) : null,
  }))
  if (normalized.some(item => !Number.isFinite(item.amount) || item.amount < 0 ||
      (item.itemDate && Number.isNaN(item.itemDate.getTime())) ||
      (item.accountId !== null && !Number.isInteger(item.accountId)))) {
    throw new ExpenseItemsError('Expense items need valid dates, non-negative amounts, and valid ledger accounts')
  }
  return {
    items: normalized,
    totalAmount: Math.round(normalized.reduce((sum, item) => sum + item.amount, 0) * 100) / 100,
  }
}
