// Tally-style chart-of-accounts group taxonomy.
//
// Tally ships a fixed set of primary groups, each with standard sub-groups
// (Sundry Debtors, Sundry Creditors, Duties & Taxes, Bank Accounts, ...).
// The ERP stores a free-text `group` on each FinAccount, so this module is the
// single source of truth for: the primary groups, the standard sub-groups under
// each, and mapping any stored/legacy group string back to its primary group.

export type PrimaryGroup = 'Assets' | 'Liabilities' | 'Capital' | 'Income' | 'Expenses';

export const PRIMARY_GROUPS: PrimaryGroup[] = ['Assets', 'Liabilities', 'Capital', 'Income', 'Expenses'];

// Tally's standard sub-groups (group heads) under each primary group.
export const TALLY_SUBGROUPS: Record<PrimaryGroup, string[]> = {
  Assets: [
    'Fixed Assets',
    'Investments',
    'Current Assets',
    'Sundry Debtors',
    'Cash-in-Hand',
    'Bank Accounts',
    'Loans & Advances (Asset)',
    'Stock-in-Hand',
    'Deposits (Asset)',
    'Misc. Expenses (ASSET)',
  ],
  Liabilities: [
    'Current Liabilities',
    'Sundry Creditors',
    'Duties & Taxes',
    'Provisions',
    'Loans (Liability)',
    'Secured Loans',
    'Unsecured Loans',
    'Bank OD A/c',
    'Bank OCC A/c',
    'Branch / Divisions',
  ],
  Capital: ['Capital Account', 'Reserves & Surplus'],
  Income: ['Sales Accounts', 'Direct Incomes', 'Indirect Incomes'],
  Expenses: ['Purchase Accounts', 'Direct Expenses', 'Indirect Expenses'],
};

// Built-in heads, captured before any custom group is registered.
const BUILTIN_SUBGROUPS: Record<PrimaryGroup, string[]> = Object.fromEntries(
  PRIMARY_GROUPS.map(p => [p, [...TALLY_SUBGROUPS[p]]]),
) as Record<PrimaryGroup, string[]>;

export function isBuiltinGroup(name: string): boolean {
  const n = name.trim().toLowerCase();
  return (PRIMARY_GROUPS as string[]).some(p => p.toLowerCase() === n)
    || PRIMARY_GROUPS.some(p => BUILTIN_SUBGROUPS[p].some(s => s.toLowerCase() === n))
    || n in SUBGROUP_ALIAS;
}

export function builtinSubGroupsOf(primary: PrimaryGroup): string[] {
  return BUILTIN_SUBGROUPS[primary];
}

/**
 * Replace the user-defined groups (FinAccountGroup rows) appended to
 * TALLY_SUBGROUPS, so every helper here treats them like Tally heads.
 * Built-in heads are never removed.
 */
export function registerCustomGroups(groups: { name: string; parent: string }[]): void {
  for (const p of PRIMARY_GROUPS) TALLY_SUBGROUPS[p] = [...BUILTIN_SUBGROUPS[p]];
  for (const g of groups) {
    if (!(PRIMARY_GROUPS as string[]).includes(g.parent)) continue;
    const list = TALLY_SUBGROUPS[g.parent as PrimaryGroup];
    if (!list.includes(g.name)) list.push(g.name);
  }
}

// Every selectable group value: the primaries plus every sub-group head.
export function allGroups(): string[] {
  return [...PRIMARY_GROUPS, ...Object.values(TALLY_SUBGROUPS).flat()];
}

// Legacy / alias group strings → their primary group.
const ALIAS: Record<string, PrimaryGroup> = {
  asset: 'Assets', 'fixed asset': 'Assets', 'current asset': 'Assets', 'sundry debtor': 'Assets',
  liability: 'Liabilities', 'current liability': 'Liabilities', 'sundry creditor': 'Liabilities',
  equity: 'Capital', 'capital account': 'Capital',
  income: 'Income', 'direct income': 'Income', 'indirect income': 'Income', revenue: 'Income', sales: 'Income',
  expense: 'Expenses', expenses: 'Expenses', 'direct expense': 'Expenses', 'indirect expense': 'Expenses',
  // Tally's own aliases for the direct/indirect heads and Reserves & Surplus.
  'income (direct)': 'Income', 'income (indirect)': 'Income',
  'expenses (direct)': 'Expenses', 'expenses (indirect)': 'Expenses',
  'retained earnings': 'Capital',
};

const TYPE_TO_PRIMARY: Record<string, PrimaryGroup> = {
  Asset: 'Assets', Liability: 'Liabilities', Equity: 'Capital', Income: 'Income', Expense: 'Expenses',
};

/** Which primary group does `group` (or, failing that, `type`) belong to? */
export function primaryOf(group: string | null | undefined, type?: string | null): PrimaryGroup {
  const g = (group || '').trim();
  if (g) {
    if ((PRIMARY_GROUPS as string[]).includes(g)) return g as PrimaryGroup;
    for (const p of PRIMARY_GROUPS) if (TALLY_SUBGROUPS[p].includes(g)) return p;
    const alias = ALIAS[g.toLowerCase()];
    if (alias) return alias;
    for (const p of PRIMARY_GROUPS) if (TALLY_SUBGROUPS[p].some(s => s.toLowerCase() === g.toLowerCase())) return p;
  }
  return TYPE_TO_PRIMARY[(type || '').trim()] || 'Assets';
}

export function isPrimary(group: string): group is PrimaryGroup {
  return (PRIMARY_GROUPS as string[]).includes(group);
}

export function isSubGroup(group: string): boolean {
  return PRIMARY_GROUPS.some(p => TALLY_SUBGROUPS[p].includes(group));
}

// Aliases (legacy / singular forms) → canonical Tally sub-group head.
const SUBGROUP_ALIAS: Record<string, string> = {
  'direct income': 'Direct Incomes',
  'indirect income': 'Indirect Incomes',
  'direct expense': 'Direct Expenses',
  'indirect expense': 'Indirect Expenses',
  'sales': 'Sales Accounts',
  'purchase': 'Purchase Accounts',
  'sundry debtor': 'Sundry Debtors',
  'sundry debtors': 'Sundry Debtors',
  'sundry creditor': 'Sundry Creditors',
  'sundry creditors': 'Sundry Creditors',
  'bank account': 'Bank Accounts',
  'bank accounts': 'Bank Accounts',
  'cash in hand': 'Cash-in-Hand',
  'cash-in-hand': 'Cash-in-Hand',
  'fixed asset': 'Fixed Assets',
  'fixed assets': 'Fixed Assets',
  'current asset': 'Current Assets',
  'current assets': 'Current Assets',
  'duties and taxes': 'Duties & Taxes',
  'duties & taxes': 'Duties & Taxes',
  'provision': 'Provisions',
  'provisions': 'Provisions',
  // Tally ships these as aliases of existing heads, not as separate groups.
  'income (direct)': 'Direct Incomes',
  'income (indirect)': 'Indirect Incomes',
  'expenses (direct)': 'Direct Expenses',
  'expenses (indirect)': 'Indirect Expenses',
  'retained earnings': 'Reserves & Surplus',
};

/**
 * The canonical Tally sub-group a stored group belongs to under `primary`,
 * or null when the ledger sits directly on the primary group.
 */
export function canonicalSubGroup(group: string | null | undefined, primary: PrimaryGroup): string | null {
  const g = (group || '').trim();
  if (!g) return null;
  const subs = TALLY_SUBGROUPS[primary];
  if (subs.includes(g)) return g;
  const alias = SUBGROUP_ALIAS[g.toLowerCase()];
  if (alias && subs.includes(alias)) return alias;
  return null;
}

// Ordered name-based rules that place a ledger parked on a bare primary group
// under the conventional Tally head (Accounts Receivable → Sundry Debtors,
// Bank → Bank Accounts, GST Payable → Duties & Taxes, ...). An explicit,
// canonical group on the ledger always wins over these defaults.
const HEAD_RULES: Record<PrimaryGroup, [RegExp, string][]> = {
  Assets: [
    [/receivab|debtor/, 'Sundry Debtors'],
    [/fixed asset|plant|machinery|furniture|vehicle|equipment/, 'Fixed Assets'],
    [/investment/, 'Investments'],
    [/inventory|\bstock\b/, 'Stock-in-Hand'],
    [/\bbank\b/, 'Bank Accounts'],
    [/cash/, 'Cash-in-Hand'],
    [/advance/, 'Loans & Advances (Asset)'],
    [/deposit/, 'Deposits (Asset)'],
  ],
  Liabilities: [
    [/gst|\btds\b|tax|duties/, 'Duties & Taxes'],
    [/provision/, 'Provisions'],
    [/\bocc\b|cash credit/, 'Bank OCC A/c'],
    [/overdraft|\bod\b|bank od/, 'Bank OD A/c'],
    [/secured loan|secured/, 'Secured Loans'],
    [/unsecured/, 'Unsecured Loans'],
    [/loan/, 'Loans (Liability)'],
    [/payab|creditor|vendor|supplier/, 'Sundry Creditors'],
  ],
  Capital: [
    [/earning|reserve|surplus/, 'Reserves & Surplus'],
    [/capital|equity/, 'Capital Account'],
  ],
  Income: [
    [/sales|revenue/, 'Sales Accounts'],
    [/direct/, 'Direct Incomes'],
  ],
  Expenses: [
    [/purchase/, 'Purchase Accounts'],
    [/material|contract|labour|labor|wage|site|subcontract/, 'Direct Expenses'],
    [/.*/, 'Indirect Expenses'],
  ],
};

const HEADER_NAMES = new Set(['asset', 'assets', 'liability', 'liabilities', 'capital', 'equity', 'income', 'expense', 'expenses']);

/** The Tally head a ledger rolls up under, or null when it sits directly on the primary. */
export function tallyHeadOf(group: string | null | undefined, name: string | null | undefined, primary: PrimaryGroup): string | null {
  const explicit = canonicalSubGroup(group, primary);
  if (explicit) return explicit;
  const n = (name || '').trim().toLowerCase();
  if (!n || HEADER_NAMES.has(n)) return null; // group headers / placeholders stay direct
  for (const [re, head] of HEAD_RULES[primary]) if (re.test(n)) return head;
  return null;
}

/** Sub-groups belonging to a primary group, in Tally order. */
export function subGroupsOf(primary: PrimaryGroup): string[] {
  return TALLY_SUBGROUPS[primary];
}
