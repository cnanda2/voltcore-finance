import { create } from 'zustand';

export type UserRole = 'superadmin' | 'admin' | 'demo';

// All top-level modules and their sub-modules for access checking
export const MODULE_TREE: Record<string, string[]> = {
  organization: ['organization', 'departments', 'designations', 'payroll-sites', 'holidays', 'leave-policies', 'attendance-rules', 'checklist-templates', 'employee-documents', 'roles-access'],
  hrms: ['hrms', 'employee-analytics', 'employees', 'attendance', 'biometric', 'leave', 'tour-requests', 'shift', 'timesheet', 'payroll', 'training', 'recruitment', 'onboarding', 'offboarding', 'exit-management'],
  procurement: ['procurement', 'procurement-pr', 'procurement-rfq', 'procurement-po-register', 'procurement-material-tracking', 'po-approval-stepper', 'rfq-comparison-matrix', 'grn-3way-match'],
  // Legacy alias: the old "Finance" menu was merged into "Finance & Accounts".
  // Kept so accounts whose saved grants still say 'finance' keep their access.
  finance: ['finance', 'finance-accounts', 'finance-dashboard', 'ledger', 'accounts-payable', 'accounts-receivable', 'fin-work-orders', 'journal-entries', 'bank-cash', 'fin-bank-reconciliation', 'taxation', 'budget', 'fin-profit-loss', 'financial-reports', 'tally-sync', 'notifications-ultra', 'fin-payments', 'fin-payment-advices', 'debit-note', 'contra-voucher', 'quick-purchase-entry', 'account-groups', 'fin-journal-templates', 'fin-recurring-journals', 'fin-transaction-lock', 'fin-fixed-assets', 'gst-returns', 'gst-payments', 'gst-compliance'],
  sales: ['sales', 'sales-tax-invoices', 'sales-orders', 'sales-quotations', 'fin-credit-notes', 'sales-opportunity-pipeline', 'sales-tender-register', 'sales-revenue-forecast', 'sales-client-accounts', 'quick-sales-entry', 'sales-register', 'day-book', 'sundry-debtors-creditors'],
  projects: ['projects', 'project-list', 'project-hierarchy', 'budget', 'boq-entry', 'job-progress', 'sites', 'scrap-entry'],
  assets: ['assets', 'equipment', 'permits', 'safety'],
  // A dedicated "self-service" group for employees
  'self-service': ['my-dashboard', 'my-attendance', 'my-leave', 'my-tours', 'my-requests', 'my-profile', 'my-notices', 'my-payslips', 'my-documents', 'my-shifts', 'my-cash-requests'],
  system: ['system', 'reports', 'settings', 'user-management', 'onboarding-approvals', 'requests', 'notice-board'],
  reports: ['reports', 'report-manpower', 'report-attendance', 'report-payroll', 'report-leave', 'report-tour', 'report-late-fine', 'report-onboarding', 'report-turnover', 'report-training', 'report-notices', 'report-dispatch'],
  // Category groups (like HRMS / Organization)
  'login-role': ['fin-user-management', 'notifications-ultra'],
  'master-setup': ['fin-sites', 'fin-jobs', 'fin-items', 'fin-clients', 'procurement-vendors', 'employees'],
  inventory: ['site-store', 'material-receipt', 'material-issue-wip', 'stock-ledger', 'scrap-entry'],
  'sales-billing': ['sales-orders', 'sales-quotations', 'ra-work-slider', 'sales-tax-invoices', 'receipt-entry', 'fin-credit-notes', 'quick-sales-entry', 'sales-register', 'day-book', 'sundry-debtors-creditors', 'sales-opportunity-pipeline', 'sales-tender-register', 'sales-client-accounts'],
  'finance-accounts': ['finance-dashboard', 'ledger', 'accounts-payable', 'accounts-receivable', 'fin-work-orders', 'bank-cash', 'fin-bank-reconciliation', 'journal-entries', 'taxation', 'fin-profit-loss', 'financial-reports', 'tally-sync', 'fin-payments', 'fin-payment-advices', 'debit-note', 'contra-voucher', 'quick-purchase-entry', 'account-groups', 'fin-journal-templates', 'fin-recurring-journals', 'fin-transaction-lock', 'fin-fixed-assets', 'gst-returns', 'gst-payments', 'gst-compliance'],
  'petty-cash': ['fin-petty-cash-custodian', 'fin-petty-cash', 'fin-petty-cash-approval-queue', 'fin-petty-cash-replenishment', 'fin-petty-cash-fund-allocation', 'fin-petty-cash-ledger', 'fin-petty-cash-reconciliation', 'fin-fund-master', 'fin-cash-request'],
  mis: ['report-drilldown', 'po-cost-tree', 'customer-profitability', 'budget'],
}

// Build a reverse map: sub-module key → parent key
const SUB_TO_PARENT: Record<string, string> = {}
Object.entries(MODULE_TREE).forEach(([parent, children]) => {
  children.forEach(child => {
    if (!SUB_TO_PARENT[child]) SUB_TO_PARENT[child] = parent
  })
})

// Check if a module is accessible given an allowedModules string
// Modules every authenticated account can reach regardless of its grants.
// A notification is addressed to one person, so withholding the screen would
// only hide mail that is already theirs — and the module shows nothing but
// their own rows. Admins in particular may hold no self-service grant yet are
// the sole recipients of the broadcast inbox.
export const UNIVERSAL_MODULES = ['notifications']

export function isModuleAllowed(moduleId: string, allowedModules: string): boolean {
  if (UNIVERSAL_MODULES.includes(moduleId)) return true
  if (!allowedModules || allowedModules === 'all') return true
  const allowed = allowedModules.split(',').map(s => s.trim()).filter(Boolean)

  for (const key of allowed) {
    // Exact match
    if (key === moduleId) return true

    // key is a parent group that contains moduleId (e.g. key='hrms', moduleId='employees')
    const tree = MODULE_TREE[key]
    if (tree && tree.includes(moduleId)) return true

    // moduleId is a parent group and key is one of its children
    // e.g. moduleId='hrms', key='employees' → hrms should be visible
    const parentTree = MODULE_TREE[moduleId]
    if (parentTree && parentTree.includes(key)) return true
  }
  return false
}

export type ModuleId =
  | 'dashboard' | 'organization' | 'hrms' | 'procurement' | 'finance'
  | 'projects' | 'assets'
  | 'system'
  // Category parents (like HRMS / Organization)
  | 'login-role' | 'master-setup' | 'inventory' | 'sales-billing'
  | 'finance-accounts' | 'petty-cash' | 'mis'
  // Sub-modules
  | 'employees' | 'attendance' | 'leave' | 'tour-requests' | 'shift' | 'training' | 'recruitment'
  | 'onboarding' | 'offboarding' | 'exit-management' | 'checklist-templates'
  | 'purchases' | 'expenses' | 'invoices'
  | 'sites' | 'permits' | 'safety'
  | 'reports' | 'settings'
  | 'report-manpower' | 'report-attendance' | 'report-payroll' | 'report-leave'
  | 'report-late-fine' | 'report-onboarding' | 'report-turnover' | 'report-training'
  | 'report-notices' | 'report-dispatch' | 'report-tour'
  // Analytics pages
  | 'employee-analytics'
  // Timesheet
  | 'timesheet'
  // Finance sub-modules
  | 'finance-dashboard' | 'chart-of-accounts' | 'ledger' | 'accounts-payable' | 'accounts-receivable'
  | 'journal-entries' | 'bank-cash' | 'taxation' | 'budget' | 'financial-reports'
   | 'finance' | 'create-journal-entry' | 'fin-sites' | 'fin-jobs' | 'fin-items' | 'fin-clients' | 'fin-parties'
    | 'fin-invoices' | 'fin-payments' | 'fin-payment-advices' | 'fin-petty-cash' | 'fin-profit-loss' | 'fin-bank-reconciliation' | 'tally-sync' | 'notifications-ultra'
    | 'fin-purchase-orders' | 'fin-credit-notes' | 'fin-expense-claims' | 'fin-site-expenses' | 'fin-work-orders' | 'fin-client-follow-up'
    | 'fin-petty-cash-custodian' | 'fin-petty-cash-approval-queue' | 'fin-petty-cash-replenishment' | 'fin-petty-cash-fund-allocation' | 'fin-petty-cash-ledger' | 'fin-petty-cash-reconciliation' | 'fin-fund-master' | 'fin-cash-request'
  | 'fin-user-management'
   // Purchase Management sub-modules
   | 'procurement-pr' | 'procurement-rfq' | 'procurement-po-register' | 'procurement-vendors' | 'procurement-material-tracking' | 'procurement-subcontracts'
   | 'po-approval-stepper' | 'rfq-comparison-matrix' | 'grn-3way-match' | 'stock-ledger' | 'material-issue-wip' | 'ra-work-slider' | 'scrap-entry' | 'customer-profitability' | 'report-drilldown' | 'po-cost-tree' | 'site-store'
   | 'sales' | 'sales-tax-invoices' | 'sales-orders' | 'sales-quotations'
   | 'sales-opportunity-pipeline' | 'sales-tender-register' | 'sales-revenue-forecast' | 'sales-client-accounts'
   // Tabbed-dashboard screens
   | 'receipt-entry' | 'material-receipt'
   // Tally-style registers and vouchers
   | 'quick-sales-entry' | 'sales-register' | 'day-book' | 'sundry-debtors-creditors'
   | 'debit-note' | 'contra-voucher' | 'quick-purchase-entry' | 'account-groups'
   // Accountant tools
   | 'fin-journal-templates' | 'fin-recurring-journals' | 'fin-transaction-lock'
   | 'fin-fixed-assets' | 'gst-returns' | 'gst-payments' | 'gst-compliance'
  // Projects sub-modules
  | 'project-list'
  | 'project-hierarchy'
  | 'boq-entry'
  | 'job-progress'
  // Organization sub-modules
  | 'departments' | 'designations' | 'holidays' | 'leave-policies' | 'attendance-rules'
  | 'employee-documents' | 'roles-access' | 'payroll-sites'
  // Biometric
  | 'biometric'
  // Admin
  | 'trash'
  // User Management (tenant admin)
  | 'user-management'
  | 'onboarding-approvals'
  // Employee self-service
  | 'my-dashboard'
  | 'my-attendance'
  | 'my-leave'
  | 'my-tours'
  | 'my-requests'
  | 'my-profile'
  | 'my-notices'
  | 'notifications'
  | 'my-payslips'
  | 'my-documents'
  | 'my-shifts'
  | 'my-cash-requests'
  // Admin requests view
  | 'requests'
  | 'notice-board'
  // Top-level modules missing from the original union
  | 'self-service' | 'payroll' | 'equipment';

interface NavItem {
  id: ModuleId;
  icon: string;
  label: string;
  badge?: number;
  section?: string;
}

// Modules the demo user is allowed to access (top-level and sub-modules)
export const DEMO_ALLOWED_MODULES: Set<string> = new Set([
  'dashboard',
  'organization',
  'departments',
  'designations',
  'holidays',
  'leave-policies',
  'attendance-rules',
  'hrms',
  'employee-analytics',
  'employees',
  'attendance',
  'leave',
  'tour-requests',
  'shift',
  'timesheet',
  'payroll',
  'training',
  'recruitment',
  'biometric',
]);

export const MAIN_MODULES: NavItem[] = [
  { id: 'organization', icon: 'Building2', label: 'Organization' },
  { id: 'hrms', icon: 'Users', label: 'HRMS' },
  { id: 'procurement', icon: 'ShoppingCart', label: 'Purchase Management' },
  { id: 'login-role', icon: 'LogIn', label: 'Login & Role' },
  { id: 'master-setup', icon: 'Layers', label: 'Master Setup' },
  { id: 'inventory', icon: 'Package', label: 'Inventory' },
  { id: 'sales-billing', icon: 'BadgePercent', label: 'Sales & Billing' },
  { id: 'finance-accounts', icon: 'Landmark', label: 'Finance & Accounts' },
  { id: 'petty-cash', icon: 'Wallet', label: 'Petty Cash' },
  { id: 'mis', icon: 'PieChart', label: 'MIS' },
  { id: 'projects', icon: 'FolderKanban', label: 'Projects' },
  { id: 'assets', icon: 'Wrench', label: 'Assets' },
  { id: 'system', icon: 'Settings', label: 'System' },
  { id: 'self-service', icon: 'UserCircle', label: 'My Portal' },
  // Notifications is a personal inbox every account has, so it is a top-level
  // page module rather than a child of My Portal — an admin whose grants do
  // not include self-service must still be able to read their own
  // notifications, and admins are the ones who receive the broadcast inbox.
  { id: 'notifications', icon: 'Bell', label: 'Notifications' },
];

export const SUB_MODULES: Record<string, NavItem[]> = {
  organization: [
    { id: 'departments', icon: 'Building2', label: 'Departments' },
    { id: 'designations', icon: 'Award', label: 'Designations' },
    { id: 'payroll-sites', icon: 'Timer', label: 'Global OT Settings' },
    { id: 'holidays', icon: 'CalendarDays', label: 'Holidays' },
    { id: 'leave-policies', icon: 'FileText', label: 'Leave Policies' },
    { id: 'attendance-rules', icon: 'Shield', label: 'Attendance Rules' },
    { id: 'checklist-templates', icon: 'ClipboardList', label: 'Checklist Templates' },
    { id: 'employee-documents', icon: 'FolderOpen', label: 'Employee Documents' },
    { id: 'roles-access', icon: 'UserCog', label: 'Roles & Access' },
  ],
  hrms: [
    { id: 'employee-analytics', icon: 'BarChart3', label: 'Employee Analytics', section: 'HRMS' },
    { id: 'employees', icon: 'HardHat', label: 'Employees', section: 'HRMS' },
    { id: 'attendance', icon: 'ClipboardList', label: 'Attendance', section: 'HRMS' },
    { id: 'biometric', icon: 'Fingerprint', label: 'Biometric Sync', section: 'HRMS' },
    { id: 'leave', icon: 'CalendarDays', label: 'Leave Management', section: 'HRMS' },
    { id: 'tour-requests', icon: 'Plane', label: 'Tour Requests', section: 'HRMS' },
    { id: 'shift', icon: 'RotateCcw', label: 'Shift Roster', section: 'HRMS' },
    { id: 'timesheet', icon: 'TimerReset', label: 'Timesheet', section: 'HRMS' },
    { id: 'payroll', icon: 'IndianRupee', label: 'Payroll', section: 'HRMS' },
    { id: 'training', icon: 'GraduationCap', label: 'Certificates', section: 'HRMS' },
    { id: 'recruitment', icon: 'Search', label: 'Recruitment', section: 'HRMS' },
    { id: 'onboarding', icon: 'UserCheck', label: 'Onboarding', section: 'Lifecycle' },
    { id: 'offboarding', icon: 'UserX', label: 'Offboarding', section: 'Lifecycle' },
    { id: 'exit-management', icon: 'ArrowLeft', label: 'Exit Management', section: 'Lifecycle' },
  ],
  procurement: [
    { id: 'procurement-pr', icon: 'FileEdit', label: 'PR Module', section: 'Purchase Management' },
    { id: 'procurement-rfq', icon: 'ClipboardList', label: 'RFQ Management', section: 'Purchase Management' },
    { id: 'rfq-comparison-matrix', icon: 'BarChart3', label: 'Quotation Comparison', section: 'Purchase Management' },
    { id: 'procurement-po-register', icon: 'ShoppingCart', label: 'PO Register', section: 'Purchase Management' },
    { id: 'fin-purchase-orders', icon: 'ShoppingBag', label: 'Purchase Orders', section: 'Purchase Management' },
    { id: 'po-approval-stepper', icon: 'ListChecks', label: 'PO Approval', section: 'Purchase Management' },
    { id: 'grn-3way-match', icon: 'Scale', label: 'GRN 3-Way Match', section: 'Purchase Management' },
    { id: 'accounts-payable', icon: 'ArrowDownCircle', label: 'Purchase Bills (AP)', section: 'Purchase Management' },
    { id: 'procurement-material-tracking', icon: 'Package', label: 'Material Tracking', section: 'Purchase Management' },
    { id: 'procurement-vendors', icon: 'Users', label: 'Contractors Management', section: 'Purchase Management' },
  ],
  // Category modules (like HRMS / Organization)
  'login-role': [
    { id: 'fin-user-management', icon: 'UserCog', label: 'Finance Access Control', section: 'Access Control' },
    { id: 'notifications-ultra', icon: 'Bell', label: 'Notifications Ultra', section: 'Access Control' },
  ],
  'master-setup': [
    { id: 'fin-sites', icon: 'MapPin', label: 'Sites', section: 'Masters' },
    { id: 'fin-jobs', icon: 'Briefcase', label: 'Jobs (PO-wise)', section: 'Masters' },
    { id: 'fin-items', icon: 'Package', label: 'Item Code Generator', section: 'Masters' },
    { id: 'fin-clients', icon: 'Users', label: 'Clients', section: 'Masters' },
    { id: 'procurement-vendors', icon: 'Users', label: 'Contractors Management', section: 'Masters' },
    { id: 'employees', icon: 'HardHat', label: 'Employee Master', section: 'Masters' },
  ],
  inventory: [
    { id: 'site-store', icon: 'Warehouse', label: 'Site Store Management', section: 'Inventory' },
    { id: 'material-receipt', icon: 'Package', label: 'Material Receipt', section: 'Inventory' },
    { id: 'material-issue-wip', icon: 'Package', label: 'Material Issue → WIP', section: 'Inventory' },
    { id: 'stock-ledger', icon: 'BookOpen', label: 'Stock Ledger', section: 'Inventory' },
    { id: 'scrap-entry', icon: 'Recycle', label: 'Scrap Entry', section: 'Inventory' },
  ],
  'sales-billing': [
    { id: 'sales-orders', icon: 'ShoppingBag', label: 'Sales Orders', section: 'Sales & Billing' },
    { id: 'sales-quotations', icon: 'FileText', label: 'Quotations', section: 'Sales & Billing' },
    { id: 'ra-work-slider', icon: 'FileText', label: 'RA %-Work Billing', section: 'Sales & Billing' },
    { id: 'sales-tax-invoices', icon: 'FileText', label: 'Tax Invoices', section: 'Sales & Billing' },
    { id: 'receipt-entry', icon: 'ArrowUpCircle', label: 'Receipt Entry', section: 'Sales & Billing' },
    { id: 'fin-credit-notes', icon: 'Files', label: 'Credit Notes', section: 'Sales & Billing' },
    { id: 'quick-sales-entry', icon: 'Zap', label: 'Quick Sales Entry', section: 'Sales & Billing' },
    { id: 'sales-register', icon: 'BarChart3', label: 'Sales Register', section: 'Tally Registers' },
    { id: 'day-book', icon: 'BookOpen', label: 'Day Book', section: 'Tally Registers' },
    { id: 'sundry-debtors-creditors', icon: 'Users', label: 'Sundry Debtors & Creditors', section: 'Tally Registers' },
    { id: 'sales-opportunity-pipeline', icon: 'TrendingUp', label: 'Opportunity Pipeline', section: 'Business Development' },
    { id: 'sales-tender-register', icon: 'ClipboardList', label: 'Tender Register', section: 'Business Development' },
    { id: 'sales-client-accounts', icon: 'Users', label: 'Client Accounts', section: 'Business Development' },
  ],
  'finance-accounts': [
    { id: 'finance-dashboard', icon: 'BarChart3', label: 'Dashboard', section: 'Overview' },

    { id: 'ledger', icon: 'BookOpen', label: 'Ledger', section: 'General Ledger' },
    { id: 'journal-entries', icon: 'FileEdit', label: 'Journal Entries', section: 'General Ledger' },
    { id: 'create-journal-entry', icon: 'FilePlus', label: 'Create Journal Entry', section: 'General Ledger' },
    { id: 'account-groups', icon: 'Layers', label: 'Account Groups', section: 'General Ledger' },
    { id: 'contra-voucher', icon: 'ArrowRightLeft', label: 'Contra Voucher', section: 'General Ledger' },
    { id: 'fin-journal-templates', icon: 'FileStack', label: 'Journal Templates', section: 'General Ledger' },
    { id: 'fin-recurring-journals', icon: 'Repeat', label: 'Recurring Journals', section: 'General Ledger' },
    { id: 'fin-transaction-lock', icon: 'Lock', label: 'Transaction Locking', section: 'General Ledger' },
    { id: 'debit-note', icon: 'Receipt', label: 'Debit Note', section: 'Accounts Payable' },
    { id: 'quick-purchase-entry', icon: 'ShoppingBag', label: 'Quick Purchase Entry', section: 'Accounts Payable' },

    { id: 'accounts-payable', icon: 'ArrowDownCircle', label: 'Accounts Payable', section: 'Accounts Payable' },
    { id: 'fin-payments', icon: 'Send', label: 'Payment Center', section: 'Accounts Payable' },
    { id: 'fin-payment-advices', icon: 'FileText', label: 'Payment Advices', section: 'Accounts Payable' },

    { id: 'accounts-receivable', icon: 'ArrowUpCircle', label: 'Accounts Receivable', section: 'Accounts Receivable' },
    { id: 'fin-work-orders', icon: 'ClipboardList', label: 'Customer Work Orders', section: 'Accounts Receivable' },
    { id: 'fin-client-follow-up', icon: 'PhoneCall', label: 'Client Follow Up', section: 'Accounts Receivable' },

    { id: 'bank-cash', icon: 'Landmark', label: 'Bank & Cash', section: 'Bank & Cash' },
    { id: 'fin-bank-reconciliation', icon: 'Scale', label: 'Bank Reconciliation', section: 'Bank & Cash' },
    { id: 'tally-sync', icon: 'Plug', label: 'Tally Sync', section: 'Tally Integration' },

    // fin-assets excluded per request - do not disturb Assets module.
    // Fixed asset accounting lives in its own Finance screen instead:
    { id: 'fin-fixed-assets', icon: 'Building', label: 'Fixed Assets', section: 'Fixed Assets' },

    { id: 'gst-compliance', icon: 'ShieldCheck', label: 'GST Compliance', section: 'GST Compliance' },

    { id: 'fin-profit-loss', icon: 'TrendingUp', label: 'Profit & Loss', section: 'Reports & Analysis' },
    { id: 'financial-reports', icon: 'PieChart', label: 'Financial Reports', section: 'Reports & Analysis' },
  ],
  'petty-cash': [
    // Listed in process order: set up the fund → fund the site → spend → approve → top up → close the books.
    { id: 'fin-petty-cash-custodian', icon: 'Wallet', label: 'Custodian Dashboard', section: 'Petty Cash' },
    { id: 'fin-fund-master', icon: 'PiggyBank', label: '1. Fund Master', section: 'Petty Cash' },
    { id: 'fin-petty-cash-fund-allocation', icon: 'Landmark', label: '2. Fund Allocation', section: 'Petty Cash' },
    { id: 'fin-cash-request', icon: 'Banknote', label: '3. Cash Requests', section: 'Petty Cash' },
    { id: 'fin-petty-cash', icon: 'Wallet', label: '4. Vouchers', section: 'Petty Cash' },
    { id: 'fin-petty-cash-approval-queue', icon: 'ListChecks', label: '5. Approval Queue', section: 'Petty Cash' },
    { id: 'fin-petty-cash-replenishment', icon: 'HandCoins', label: '6. Replenishment', section: 'Petty Cash' },
    { id: 'fin-petty-cash-ledger', icon: 'BookOpen', label: '7. Ledger', section: 'Petty Cash' },
    { id: 'fin-petty-cash-reconciliation', icon: 'Scale', label: '8. Reconciliation', section: 'Petty Cash' },
  ],
  mis: [
    { id: 'report-drilldown', icon: 'BarChart3', label: 'Site / Job P&L Drill-down', section: 'MIS' },
    { id: 'po-cost-tree', icon: 'BookOpen', label: 'PO Cost Tree', section: 'MIS' },
    { id: 'customer-profitability', icon: 'Users', label: 'Customer Profitability', section: 'MIS' },
    { id: 'budget', icon: 'Target', label: 'Budget vs Actual', section: 'MIS' },
  ],
  sales: [
    { id: 'sales-opportunity-pipeline', icon: 'TrendingUp', label: 'Opportunity Pipeline', section: 'Sales & BD' },
    { id: 'sales-tender-register', icon: 'ClipboardList', label: 'Tender Register', section: 'Sales & BD' },
    { id: 'sales-revenue-forecast', icon: 'BarChart3', label: 'Revenue Forecast', section: 'Sales & BD' },
    { id: 'sales-client-accounts', icon: 'Users', label: 'Client Accounts', section: 'Sales & BD' },
    { id: 'sales-tax-invoices', icon: 'FileText', label: 'Tax Invoices', section: 'Sales & BD' },
    { id: 'sales-orders', icon: 'ShoppingBag', label: 'Sales Orders', section: 'Sales & BD' },
    { id: 'sales-quotations', icon: 'FileText', label: 'Quotations', section: 'Sales & BD' },
    { id: 'fin-credit-notes', icon: 'Files', label: 'Credit Notes', section: 'Sales & BD' },
  ],
  'projects': [
    { id: 'project-list', icon: 'FolderKanban', label: 'All Projects', section: 'Projects' },
    { id: 'project-hierarchy', icon: 'ListTree', label: 'Project / Job Hierarchy', section: 'Projects' },
    { id: 'budget', icon: 'Target', label: 'Budget vs Actual', section: 'Projects' },
    { id: 'boq-entry', icon: 'ListTree', label: 'BOQ Entry & Tracking', section: 'Projects' },
    { id: 'job-progress', icon: 'Gauge', label: 'Job Progress & Milestones', section: 'Projects' },
    { id: 'sites', icon: 'MapPin', label: 'Site Map', section: 'Projects' },
  ],
  assets: [
    { id: 'equipment', icon: 'Wrench', label: 'Equipment', section: 'Assets' },
    { id: 'permits', icon: 'ShieldAlert', label: 'Work Permits', badge: 2, section: 'Operations' },
    { id: 'safety', icon: 'HardHat', label: 'Safety & HSE', section: 'Operations' },
  ],
  system: [
    { id: 'reports', icon: 'BarChart3', label: 'Reports', section: 'System' },
    { id: 'settings', icon: 'Settings', label: 'Settings', section: 'System' },
    { id: 'user-management', icon: 'UserCog', label: 'User Management', section: 'System' },
    { id: 'onboarding-approvals', icon: 'UserCheck', label: 'Onboarding Approvals', section: 'System' },
    { id: 'requests', icon: 'ClipboardList', label: 'Employee Requests', section: 'System' },
    { id: 'notice-board', icon: 'Megaphone', label: 'Notice Board', section: 'System' },
  ],
  reports: [
    { id: 'report-manpower',   icon: 'Users',         label: 'Manpower',         section: 'Reports' },
    { id: 'report-attendance', icon: 'ClipboardList',  label: 'Attendance',       section: 'Reports' },
    { id: 'report-payroll',    icon: 'IndianRupee',    label: 'Payroll',          section: 'Reports' },
    { id: 'report-leave',      icon: 'CalendarDays',   label: 'Leave',            section: 'Reports' },
    { id: 'report-tour',       icon: 'Plane',          label: 'Tour Requests',    section: 'Reports' },
    { id: 'report-late-fine',  icon: 'AlertTriangle',  label: 'Late & Fines',     section: 'Reports' },
    { id: 'report-onboarding', icon: 'UserCheck',      label: 'Onboarding',       section: 'Reports' },
    { id: 'report-turnover',   icon: 'UserX',          label: 'Turnover / Exit',  section: 'Reports' },
    { id: 'report-training',   icon: 'GraduationCap',  label: 'Training & Certs', section: 'Reports' },
    { id: 'report-notices',    icon: 'Bell',           label: 'Notice Read Rate', section: 'Reports' },
    { id: 'report-dispatch',   icon: 'Send',           label: 'Payslip Dispatch', section: 'Reports' },
  ],
  'self-service': [
    { id: 'my-dashboard', icon: 'LayoutDashboard', label: 'My Dashboard', section: 'My Portal' },
    { id: 'my-attendance', icon: 'ClipboardList', label: 'My Attendance', section: 'My Portal' },
    { id: 'my-leave', icon: 'CalendarDays', label: 'Apply Leave', section: 'My Portal' },
    { id: 'my-tours', icon: 'Plane', label: 'My Tours', section: 'My Portal' },
    { id: 'my-requests', icon: 'FileText', label: 'My Requests', section: 'My Portal' },
    { id: 'my-profile', icon: 'User', label: 'My Profile', section: 'My Portal' },
    { id: 'my-notices', icon: 'Bell', label: 'My Notices', section: 'My Portal' },
    { id: 'my-payslips', icon: 'IndianRupee', label: 'My Payslips', section: 'My Portal' },
    { id: 'my-documents', icon: 'FolderOpen', label: 'My Documents', section: 'My Portal' },
    { id: 'my-shifts', icon: 'RotateCcw', label: 'My Shifts', section: 'My Portal' },
    { id: 'my-cash-requests', icon: 'HandCoins', label: 'My Cash Requests', section: 'My Portal' },
  ],
};

export interface ModuleConfig {
  title: string;
  breadcrumb: string;
}

export const MODULE_CONFIG: Record<string, ModuleConfig> = {
  // Main modules (grid view)
  dashboard: { title: 'Dashboard', breadcrumb: 'VoltCore ERP › Overview' },
  organization: { title: 'Organization', breadcrumb: 'VoltCore ERP › Organization' },
  hrms: { title: 'HRMS', breadcrumb: 'VoltCore ERP › Human Resources' },
  procurement: { title: 'Purchase Management', breadcrumb: 'VoltCore ERP › Purchase Management' },
  finance: { title: 'Finance', breadcrumb: 'VoltCore ERP › Finance' },
  projects: { title: 'Projects', breadcrumb: 'VoltCore ERP › Projects' },
  assets: { title: 'Assets', breadcrumb: 'VoltCore ERP › Assets & Operations' },
  system: { title: 'System', breadcrumb: 'VoltCore ERP › System' },
  'login-role': { title: 'Login & Role', breadcrumb: 'VoltCore ERP › Login & Role' },
  'master-setup': { title: 'Master Setup', breadcrumb: 'VoltCore ERP › Master Setup' },
  inventory: { title: 'Inventory', breadcrumb: 'VoltCore ERP › Inventory' },
  'sales-billing': { title: 'Sales & Billing', breadcrumb: 'VoltCore ERP › Sales & Billing' },
  'finance-accounts': { title: 'Finance & Accounts', breadcrumb: 'VoltCore ERP › Finance & Accounts' },
  'petty-cash': { title: 'Petty Cash', breadcrumb: 'VoltCore ERP › Petty Cash' },
  mis: { title: 'MIS', breadcrumb: 'VoltCore ERP › MIS' },
  // Organization sub-modules
  departments: { title: 'Departments', breadcrumb: 'Organization › Departments' },
  designations: { title: 'Designations', breadcrumb: 'Organization › Designations' },
  holidays: { title: 'Holidays', breadcrumb: 'Organization › Holidays' },
  'leave-policies': { title: 'Leave Policies', breadcrumb: 'Organization › Leave Policies' },
  'attendance-rules': { title: 'Attendance Rules', breadcrumb: 'Organization › Attendance Rules' },
  // HRMS sub-modules
  'employee-analytics': { title: 'Employee Analytics', breadcrumb: 'HRMS › Employee Analytics' },
  timesheet: { title: 'Timesheet', breadcrumb: 'HRMS › Weekly Timesheet' },
  employees: { title: 'Employee Master', breadcrumb: 'HRMS › Employee Directory' },
  attendance: { title: 'Attendance', breadcrumb: 'HRMS › Daily Attendance' },
  biometric: { title: 'Biometric Sync', breadcrumb: 'HRMS › Biometric Integration' },
  leave: { title: 'Leave Management', breadcrumb: 'HRMS › Leave Requests' },
  shift: { title: 'Shift Roster', breadcrumb: 'HRMS › Shift Planning' },
  training: { title: 'Certificates', breadcrumb: 'HRMS › Certificates' },
  recruitment: { title: 'Recruitment', breadcrumb: 'HRMS › Talent Acquisition' },
  onboarding: { title: 'Onboarding', breadcrumb: 'HRMS › Employee Lifecycle › Onboarding' },
  offboarding: { title: 'Offboarding', breadcrumb: 'HRMS › Employee Lifecycle › Offboarding' },
  'exit-management': { title: 'Exit Management', breadcrumb: 'HRMS › Employee Lifecycle › Exit' },
  'checklist-templates': { title: 'Checklist Templates', breadcrumb: 'Organization › Checklist Templates' },
  'employee-documents': { title: 'Employee Documents', breadcrumb: 'Organization › Employee Documents' },
  purchases: { title: 'Purchase Orders', breadcrumb: 'Purchase Management › PO' },
  'fin-expense-claims': { title: 'Expense Claims', breadcrumb: 'Finance › Expense Claims' },
  'fin-site-expenses': { title: 'Site Expenses', breadcrumb: 'Finance › Site Expenses' },
  'procurement-pr': { title: 'PR Module', breadcrumb: 'Purchase Management › PR Module' },
  'procurement-rfq': { title: 'RFQ Management', breadcrumb: 'Purchase Management › RFQ' },
  'procurement-po-register': { title: 'PO Register', breadcrumb: 'Purchase Management › PO Register' },
  'procurement-vendors': { title: 'Contractors Management', breadcrumb: 'Master Setup › Contractors Management' },
  'procurement-material-tracking': { title: 'Material Tracking', breadcrumb: 'Purchase Management › Materials' },
  'procurement-subcontracts': { title: 'Contracts', breadcrumb: 'Purchase Management > Contracts' },
  payroll: { title: 'Payroll', breadcrumb: 'HRMS › Payroll Processing' },
  // Finance sub-modules
  'finance-dashboard': { title: 'Finance Dashboard', breadcrumb: 'Finance › Overview' },
  'create-journal-entry': { title: 'Create Journal Entry', breadcrumb: 'Finance › New Journal Entry' },
  'fin-sites': { title: 'Finance Sites', breadcrumb: 'Finance › Sites' },
  'fin-jobs': { title: 'Job Master', breadcrumb: 'Finance › Jobs' },
  'fin-items': { title: 'Item Code Generator', breadcrumb: 'Master Setup › Item Code Generator' },
  'fin-parties': { title: 'Party Master', breadcrumb: 'Finance › Parties' },
  'fin-clients': { title: 'Clients', breadcrumb: 'Finance › Clients' },
  'fin-invoices': { title: 'Site Invoices', breadcrumb: 'Finance › Invoices' },
  'fin-purchase-orders': { title: 'Purchase Orders', breadcrumb: 'Purchase Management › Purchase Orders' },
  'po-approval-stepper': { title: 'PO Approval', breadcrumb: 'Purchase Management › PO Approval' },
  'rfq-comparison-matrix': { title: 'Quotation Comparison', breadcrumb: 'Purchase Management › Quotation Comparison' },
  'grn-3way-match': { title: 'GRN 3-Way Match', breadcrumb: 'Purchase Management › GRN 3-Way Match' },
  'stock-ledger': { title: 'Stock Ledger', breadcrumb: 'Finance › Inventory › Stock Ledger' },
  'material-issue-wip': { title: 'Material Issue → WIP', breadcrumb: 'Finance › Inventory › Material Issue' },
  'scrap-entry': { title: 'Scrap Entry', breadcrumb: 'Finance › Inventory › Scrap' },
  'site-store': { title: 'Site Store Management', breadcrumb: 'Finance › Inventory › Site Store' },
  'ra-work-slider': { title: 'RA %-Work Billing', breadcrumb: 'Finance › Inventory › RA Billing' },
  'report-drilldown': { title: 'P&L / Balance Sheet Drill-down', breadcrumb: 'Finance › Reporting › Drill-down' },
  'po-cost-tree': { title: 'PO-wise Cost Tree', breadcrumb: 'Finance › Reporting › Cost Tree' },
  'customer-profitability': { title: 'Customer-wise Profitability', breadcrumb: 'Finance › MIS › Customer Profitability' },
  'fin-petty-cash': { title: 'Petty Cash', breadcrumb: 'Finance › Petty Cash' },
  'fin-petty-cash-custodian': { title: 'Custodian Dashboard', breadcrumb: 'Finance › Petty Cash › Custodian Dashboard' },
  'fin-petty-cash-approval-queue': { title: 'Approval Queue', breadcrumb: 'Finance › Petty Cash › Approval Queue' },
  'fin-petty-cash-replenishment': { title: 'Replenishment Request', breadcrumb: 'Finance › Petty Cash › Replenishment Request' },
  'fin-petty-cash-fund-allocation': { title: 'Fund Allocation', breadcrumb: 'Finance › Petty Cash › Fund Allocation' },
  'fin-petty-cash-ledger': { title: 'Petty Cash Ledger', breadcrumb: 'Finance › Petty Cash › Ledger' },
  'fin-petty-cash-reconciliation': { title: 'Cash Reconciliation', breadcrumb: 'Finance › Petty Cash › Reconciliation' },
  'fin-fund-master': { title: 'Fund Master', breadcrumb: 'Finance › Petty Cash › Fund Master' },
  'fin-cash-request': { title: 'Cash Requests', breadcrumb: 'Finance › Petty Cash › Cash Requests' },
  'fin-payments': { title: 'Payment Center', breadcrumb: 'Finance › Payment Center' },
  'fin-payment-advices': { title: 'Payment Advices', breadcrumb: 'Finance › Payment Advices' },
  'fin-credit-notes': { title: 'Credit Notes', breadcrumb: 'Sales › Credit Notes' },
  'quick-sales-entry': { title: 'Quick Sales Entry', breadcrumb: 'Sales & Billing › Quick Sales Entry' },
  'sales-register': { title: 'Sales Register', breadcrumb: 'Sales & Billing › Sales Register' },
  'day-book': { title: 'Day Book', breadcrumb: 'Sales & Billing › Day Book' },
  'sundry-debtors-creditors': { title: 'Sundry Debtors & Creditors', breadcrumb: 'Sales & Billing › Sundry Debtors & Creditors' },
  'debit-note': { title: 'Debit Note', breadcrumb: 'Finance & Accounts › Debit Note' },
  'contra-voucher': { title: 'Contra Voucher', breadcrumb: 'Finance & Accounts › Contra Voucher' },
  'quick-purchase-entry': { title: 'Quick Purchase Entry', breadcrumb: 'Finance & Accounts › Quick Purchase Entry' },
  'account-groups': { title: 'Account Groups', breadcrumb: 'Finance & Accounts › Account Groups' },
  'fin-journal-templates': { title: 'Journal Templates', breadcrumb: 'Finance & Accounts › Journal Templates' },
  'fin-recurring-journals': { title: 'Recurring Journals', breadcrumb: 'Finance & Accounts › Recurring Journals' },
  'fin-transaction-lock': { title: 'Transaction Locking', breadcrumb: 'Finance & Accounts › Transaction Locking' },
  'fin-fixed-assets': { title: 'Fixed Assets', breadcrumb: 'Finance & Accounts › Fixed Assets' },
  'gst-compliance': { title: 'GST Compliance', breadcrumb: 'Finance & Accounts › GST Compliance' },
  'gst-returns': { title: 'GST Returns & Filing', breadcrumb: 'Finance & Accounts › GST Returns & Filing' },
  'gst-payments': { title: 'GST Payments', breadcrumb: 'Finance & Accounts › GST Payments' },
  'fin-work-orders': { title: 'Customer Work Orders', breadcrumb: 'Finance › Accounts Receivable › Customer Work Orders' },
  'fin-bank-reconciliation': { title: 'Bank Reconciliation', breadcrumb: 'Finance › Bank Reconciliation' },
  'tally-sync': { title: 'Tally Sync', breadcrumb: 'Finance › Tally Sync (CA-Grade)' },
  'notifications-ultra': { title: 'Notifications Ultra', breadcrumb: 'Login & Role › Notifications Ultra' },
  'fin-profit-loss': { title: 'Profit & Loss', breadcrumb: 'Finance › Profit & Loss Account' },
  'fin-client-follow-up': { title: 'Client Follow Up', breadcrumb: 'Finance › Client Follow Up' },
  'receipt-entry': { title: 'Receipt Entry', breadcrumb: 'Sales › Receipts' },
  'material-receipt': { title: 'Material Receipt', breadcrumb: 'Inventory › Goods Receipt' },
  sales: { title: 'Sales & Business Development', breadcrumb: 'VoltCore ERP › Sales & BD' },
  'sales-opportunity-pipeline': { title: 'Opportunity Pipeline', breadcrumb: 'Sales & BD › Pipeline' },
  'sales-tender-register': { title: 'Tender Register', breadcrumb: 'Sales & BD › Tenders' },
  'sales-revenue-forecast': { title: 'Revenue Forecast', breadcrumb: 'Sales & BD › Forecast' },
  'sales-client-accounts': { title: 'Client Accounts', breadcrumb: 'Sales & BD › Clients' },
  'sales-tax-invoices': { title: 'Sales Tax Invoices', breadcrumb: 'Sales & BD › Tax Invoices' },
  'sales-orders': { title: 'Sales Orders', breadcrumb: 'Sales & BD › Orders' },
  'sales-quotations': { title: 'Quotations', breadcrumb: 'Sales & BD › Quotations' },
  ledger: { title: 'Ledger Management', breadcrumb: 'Finance › General Ledger' },
  'chart-of-accounts': { title: 'Chart of Accounts', breadcrumb: 'Finance › Chart of Accounts' },
  'accounts-payable': { title: 'Accounts Payable', breadcrumb: 'Finance › AP' },
  'accounts-receivable': { title: 'Accounts Receivable', breadcrumb: 'Finance › AR Management' },
  'journal-entries': { title: 'Journal Entries', breadcrumb: 'Finance › Journal' },
  'bank-cash': { title: 'Bank & Cash Management', breadcrumb: 'Finance › Banking' },
  taxation: { title: 'Taxation & Compliance', breadcrumb: 'Finance › Tax' },
  budget: { title: 'Budget & Forecasting', breadcrumb: 'Finance › Budget' },
  'financial-reports': { title: 'Financial Reports', breadcrumb: 'Finance › Reports' },
  'project-list': { title: 'All Projects', breadcrumb: 'Projects › All Projects' },
  'project-hierarchy': { title: 'Project / Job Hierarchy', breadcrumb: 'Projects › Project / Job Hierarchy' },
  'boq-entry': { title: 'BOQ Entry & Tracking', breadcrumb: 'Projects › BOQ' },
  'job-progress': { title: 'Job Progress & Milestones', breadcrumb: 'Projects › Job Progress' },
  sites: { title: 'Site Map', breadcrumb: 'Projects › Sites' },
  permits: { title: 'Work Permits (PTW)', breadcrumb: 'Operations › Permit to Work' },
  safety: { title: 'Safety & HSE', breadcrumb: 'Operations › HSE Management' },
  equipment: { title: 'Equipment', breadcrumb: 'Operations › Asset Management' },
  reports: { title: 'Reports', breadcrumb: 'System › Reports' },
  'report-manpower':   { title: 'Manpower Report',         breadcrumb: 'Reports › Manpower' },
  'report-attendance': { title: 'Attendance Report',        breadcrumb: 'Reports › Attendance' },
  'report-payroll':    { title: 'Payroll Report',           breadcrumb: 'Reports › Payroll' },
  'report-leave':      { title: 'Leave Report',             breadcrumb: 'Reports › Leave' },
  'report-tour':       { title: 'Tour Requests Report',     breadcrumb: 'Reports › Tour Requests' },
  'report-late-fine':  { title: 'Late & Fine Report',       breadcrumb: 'Reports › Late & Fines' },
  'report-onboarding': { title: 'Onboarding Status Report', breadcrumb: 'Reports › Onboarding' },
  'report-turnover':   { title: 'Turnover / Exit Report',   breadcrumb: 'Reports › Turnover' },
  'report-training':   { title: 'Certificate Report',   breadcrumb: 'Reports › Certificates' },
  'report-notices':    { title: 'Notice Read Rate Report',  breadcrumb: 'Reports › Notices' },
  'report-dispatch':   { title: 'Payslip Dispatch Report',  breadcrumb: 'Reports › Dispatch' },
  settings: { title: 'Settings', breadcrumb: 'VoltCore ERP › System Settings' },
  'payroll-sites': { title: 'Global OT Settings', breadcrumb: 'Organization › Global OT Settings' },
  'roles-access': { title: 'Roles & Access', breadcrumb: 'Organization › Roles & Access' },
  trash: { title: 'Recycle Bin', breadcrumb: 'Admin › Deleted Items' },
  'user-management': { title: 'User Management', breadcrumb: 'System › User Management' },
  'fin-user-management': { title: 'Finance User Management', breadcrumb: 'System Settings › Finance User Management' },
  'onboarding-approvals': { title: 'Onboarding Approvals', breadcrumb: 'System › Onboarding Approvals' },
  'requests': { title: 'Employee Requests', breadcrumb: 'System › Employee Requests' },
  'self-service': { title: 'My Portal', breadcrumb: 'VoltCore ERP › My Portal' },
  'my-dashboard': { title: 'My Dashboard', breadcrumb: 'My Portal › Dashboard' },
  'my-attendance': { title: 'My Attendance', breadcrumb: 'My Portal › Attendance' },
  'my-leave': { title: 'Apply for Leave', breadcrumb: 'My Portal › Leave Application' },
  'my-tours': { title: 'My Tour Requests', breadcrumb: 'My Portal › Tour Requests' },
  'my-requests': { title: 'My Requests', breadcrumb: 'My Portal › Requests' },
  'my-profile':   { title: 'My Profile',   breadcrumb: 'My Portal › Profile' },
  'my-notices':   { title: 'My Notices',   breadcrumb: 'My Portal › Notices' },
  'my-payslips':  { title: 'My Payslips',  breadcrumb: 'My Portal › Payslips' },
  'my-documents': { title: 'My Documents', breadcrumb: 'My Portal › Documents' },
  'my-shifts':    { title: 'My Shifts',    breadcrumb: 'My Portal › Shifts' },
  'my-cash-requests': { title: 'My Cash Requests', breadcrumb: 'My Portal › Cash Requests' },
  'notice-board': { title: 'Notice Board', breadcrumb: 'System › Notice Board' },
  notifications: { title: 'Notifications', breadcrumb: 'My Portal › Notifications' },
};

// Modules with sub-modules (clicking them shows sub-nav instead of a page)
export const EXPANDABLE_MODULES = ['organization', 'hrms', 'procurement', 'sales', 'projects', 'assets', 'system', 'self-service', 'reports', 'login-role', 'master-setup', 'inventory', 'sales-billing', 'finance-accounts', 'petty-cash', 'mis'];

// Main modules that have their own page (no sub-nav)
export const PAGE_MODULES = ['dashboard', 'notifications'];

// Reverse lookup: given a sub-module id, find its parent module
const PARENT_MAP: Record<string, string> = {};
(Object.keys(SUB_MODULES) as string[]).forEach((parent) => {
  SUB_MODULES[parent].forEach((sub) => {
    if (!PARENT_MAP[sub.id]) PARENT_MAP[sub.id] = parent; // First parent wins
  });
});

// All parent boards that contain a given sub-module (a module can live under
// multiple categories, e.g. Accounts Payable under Purchase AND Finance).
export function getModuleParents(moduleId: string): string[] {
  const parents: string[] = [];
  (Object.keys(SUB_MODULES) as string[]).forEach((parent) => {
    if (SUB_MODULES[parent].some((sub) => sub.id === moduleId)) parents.push(parent);
  });
  return parents;
}

// Expandable modules that show their own sub-module grid (instead of auto-redirecting to first child)
export const EXPANDABLE_WITH_PAGE = ['hrms', 'organization', 'finance-accounts', 'sales', 'procurement', 'projects', 'reports', 'login-role', 'master-setup', 'inventory', 'sales-billing', 'petty-cash', 'mis'];

// Main modules kept out of the dashboard tile grid. They stay routable (and
// keep their sub-modules) so existing links and grants still work — they just
// no longer get a top-level tile.
export const HIDDEN_MAIN_MODULES: string[] = ['hrms'];

// Build a quick lookup for main module icons/labels
const MAIN_MODULE_MAP: Record<string, NavItem> = {};
MAIN_MODULES.forEach((m) => { MAIN_MODULE_MAP[m.id] = m; });
export { MAIN_MODULE_MAP };

function resolveParent(module: ModuleId): ModuleId {
  if (PARENT_MAP[module]) return PARENT_MAP[module] as ModuleId;
  if (EXPANDABLE_MODULES.includes(module)) return module;
  // PAGE_MODULES that aren't dashboard are their own parent
  if (PAGE_MODULES.includes(module) && module !== 'dashboard') return module;
  return 'dashboard';
}

function resolveInitialSubModule(parent: ModuleId, allowedModules: string, userRole: UserRole): ModuleId {
  const subs = SUB_MODULES[parent];
  if (!subs || subs.length === 0) return parent;
  
  // If full access, return first sub-module
  if (allowedModules === 'all') return subs[0].id;
  
  // For restricted access, find the first allowed sub-module
  const allowedSub = subs.find(sub => isModuleAllowed(sub.id, allowedModules));
  return allowedSub ? allowedSub.id : parent;
}

interface ERPStore {
  activeModule: ModuleId;
  setActiveModule: (module: ModuleId) => void;
  activeParentModule: ModuleId;
  /** Recent navigation snapshots (newest last) backing the Topbar Back button. */
  navHistory: { module: ModuleId; parent: ModuleId }[];
  goBack: () => void;
  sidebarOpen: boolean;
  setSidebarOpen: (open: boolean) => void;
  triggerCreate: number;
  triggerCreateDialog: () => void;
  userRole: UserRole;
  setUserRole: (role: UserRole) => void;
  allowedModules: string;
  setAllowedModules: (modules: string) => void;
  /** Bumped whenever finance/ledger data changes — tables/dashboard listen and re-fetch. */
  dataVersion: number;
  bumpDataVersion: () => void;
}

export const useERPStore = create<ERPStore>((set) => ({
  activeModule: 'dashboard',
  setActiveModule: (module) => set((s) => {
    // Guard: users without full access cannot navigate to modules they don't have access to
    if (s.allowedModules !== 'all' && module !== 'dashboard' && !isModuleAllowed(module, s.allowedModules)) {
      console.warn(`[ERPStore] Access denied to module: ${module}`);
      return s; // No state change — stay where they are
    }

    // A screen can live under several menus (e.g. Employees under HRMS and
    // Master Setup). Stay in the menu the user is browsing when it has the
    // screen, instead of jumping to whichever menu lists it first.
    const staysInMenu = SUB_MODULES[s.activeParentModule]?.some((sub) => sub.id === module);
    const parent = staysInMenu ? s.activeParentModule : resolveParent(module);
    const finalModule = (
      EXPANDABLE_MODULES.includes(module) &&
      !EXPANDABLE_WITH_PAGE.includes(module) &&
      SUB_MODULES[module] &&
      SUB_MODULES[module].length > 0
    ) ? resolveInitialSubModule(module, s.allowedModules, s.userRole) : module;
    if (finalModule === s.activeModule && parent === s.activeParentModule) {
      // Re-selecting the current screen shouldn't pollute the back history
      return s;
    }
    return {
      activeModule: finalModule,
      activeParentModule: parent,
      navHistory: [...s.navHistory, { module: s.activeModule, parent: s.activeParentModule }].slice(-25),
    };
  }),
  activeParentModule: 'dashboard' as ModuleId,
  navHistory: [],
  goBack: () => set((s) => {
    // Pop the most recent remembered screen that differs from where we are now
    const history = [...s.navHistory];
    let entry: { module: ModuleId; parent: ModuleId } | null = null;
    while (history.length > 0) {
      const candidate = history.pop()!;
      if (candidate.module !== s.activeModule) { entry = candidate; break; }
    }
    if (!entry) {
      // Nothing useful remembered (e.g. page was reloaded) — fall back to the
      // logical parent: a sub-module goes back to its sub-grid, anything else
      // goes back to the dashboard.
      if (s.activeParentModule !== 'dashboard' && s.activeParentModule !== s.activeModule) {
        entry = { module: s.activeParentModule, parent: 'dashboard' };
      } else if (s.activeModule !== 'dashboard') {
        entry = { module: 'dashboard', parent: 'dashboard' };
      }
    }
    if (!entry) return s; // Already on the dashboard with no history
    // Access guard in case grants changed since the screen was visited
    if (s.allowedModules !== 'all' && entry.module !== 'dashboard' && !isModuleAllowed(entry.module, s.allowedModules)) {
      entry = { module: 'dashboard', parent: 'dashboard' };
    }
    return {
      activeModule: entry.module,
      activeParentModule: entry.parent,
      navHistory: history,
    };
  }),
  sidebarOpen: true,
  setSidebarOpen: (open) => set({ sidebarOpen: open }),
  triggerCreate: 0,
  triggerCreateDialog: () => set((s) => ({ triggerCreate: s.triggerCreate + 1 })),
  userRole: 'admin',
  setUserRole: (role) => set({ userRole: role }),
  allowedModules: 'all',
  setAllowedModules: (modules) => set({ allowedModules: modules }),
  dataVersion: 0,
  bumpDataVersion: () => set((s) => ({ dataVersion: s.dataVersion + 1 })),
}));

/**
 * Broadcast that finance/ledger data changed (bumps the store counter AND
 * dispatches a window event). Components that show live tables/dashboards
 * listen for `finance:data-changed` to re-fetch immediately, independent of
 * the hourly auto-sync interval.
 */
export function notifyFinanceDataChanged() {
  useERPStore.getState().bumpDataVersion();
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('finance:data-changed'));
  }
}
