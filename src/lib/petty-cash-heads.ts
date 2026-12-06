/**
 * Petty-cash expense heads (FinPettyCash.category / FinCashRequest.expenseType).
 * Shared by the finance voucher screen and the employee cash-request form so
 * both classify spend the same way.
 */
export const EXPENSE_HEADS = [
  'STATIONERY EXPENSES', 'OFFICE MATERIAL', 'FUEL EXPENSES', 'TRAVEL EXPENSES',
  'FOOD & SNACKES', 'ROOM RENT', 'MEDICAL EXPENSES', 'TOOLS AND TACKLES',
  'REPAIR & MAINTENANCE', 'ADVANCE', 'MISCELLANEOUS', 'SITE FUND', 'HO FUND', 'OTHER',
]

/** Fund-movement heads — finance-only, not something an employee spends on. */
const FUND_HEADS = ['SITE FUND', 'HO FUND']

/** Heads an employee may pick when raising a cash request. */
export const EMPLOYEE_EXPENSE_HEADS = EXPENSE_HEADS.filter(h => !FUND_HEADS.includes(h))
