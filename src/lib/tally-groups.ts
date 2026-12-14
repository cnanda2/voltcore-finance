// Tally-style chart-of-accounts group taxonomy.
//
// Tally ships a fixed set of primary groups, each with standard sub-groups
// (Sundry Debtors, Sundry Creditors, Duties & Taxes, Bank Accounts, ...).
// The ERP stores a free-text `group` on each FinAccount, so this module is the
// single source of truth for: the primary groups, the standard sub-groups under
// each, and mapping any stored/legacy group string back to its primary group.

export type PrimaryGroup = 'Assets' | 'Liabilities' | 'Capital' | 'Income' | 'Expenses';

export const PRIMARY_GROUPS: PrimaryGroup[] = ['Assets', 'Liabilities', 'Capital', 'Income', 'Expenses'];

// Tally's 28 predefined groups: 15 primary groups (under = null) and 13
// sub-groups, in Tally's order. `nature` is the ERP's 5-bucket classification
// used by reports; `pl` marks Profit & Loss groups (the rest are Balance Sheet).
export interface TallyGroup { name: string; under: string | null; nature: PrimaryGroup; pl: boolean; }

const bs = (name: string, nature: PrimaryGroup, under: string | null = null): TallyGroup => ({ name, under, nature, pl: false });
const pl = (name: string, nature: PrimaryGroup): TallyGroup => ({ name, under: null, nature, pl: true });

export const TALLY_TREE: TallyGroup[] = [
  bs('Branch / Divisions', 'Liabilities'),
  bs('Capital Account', 'Capital'),
  bs('Reserves & Surplus', 'Capital', 'Capital Account'),
  bs('Current Assets', 'Assets'),
  bs('Bank Accounts', 'Assets', 'Current Assets'),
  bs('Cash-in-Hand', 'Assets', 'Current Assets'),
  bs('Deposits (Asset)', 'Assets', 'Current Assets'),
  bs('Loans & Advances (Asset)', 'Assets', 'Current Assets'),
  bs('Stock-in-Hand', 'Assets', 'Current Assets'),
  bs('Sundry Debtors', 'Assets', 'Current Assets'),
  bs('Current Liabilities', 'Liabilities'),
  bs('Duties & Taxes', 'Liabilities', 'Current Liabilities'),
  bs('Provisions', 'Liabilities', 'Current Liabilities'),
  bs('Sundry Creditors', 'Liabilities', 'Current Liabilities'),
  bs('Fixed Assets', 'Assets'),
  bs('Investments', 'Assets'),
  bs('Loans (Liability)', 'Liabilities'),
  bs('Bank OD A/c', 'Liabilities', 'Loans (Liability)'),
  bs('Secured Loans', 'Liabilities', 'Loans (Liability)'),
  bs('Unsecured Loans', 'Liabilities', 'Loans (Liability)'),
  bs('Misc. Expenses (ASSET)', 'Assets'),
  bs('Suspense A/c', 'Liabilities'),
  pl('Direct Expenses', 'Expenses'),
  pl('Direct Incomes', 'Income'),
  pl('Indirect Expenses', 'Expenses'),
  pl('Indirect Incomes', 'Income'),
  pl('Purchase Accounts', 'Expenses'),
  pl('Sales Accounts', 'Income'),
];

const TREE_BY_NAME = new Map(TALLY_TREE.map(g => [g.name.toLowerCase(), g]));

// Tally's groups (group heads) under each of the ERP's 5 nature buckets.
export const TALLY_SUBGROUPS: Record<PrimaryGroup, string[]> = Object.fromEntries(
  PRIMARY_GROUPS.map(p => [p, TALLY_TREE.filter(g => g.nature === p).map(g => g.name)]),
) as Record<PrimaryGroup, string[]>;

// Built-in heads, captured before any custom group is registered.
const BUILTIN_SUBGROUPS: Record<PrimaryGroup, string[]> = Object.fromEntries(
  PRIMARY_GROUPS.map(p => [p, [...TALLY_SUBGROUPS[p]]]),
) as Record<PrimaryGroup, string[]>;

// Custom group name (lower-case) → the group it sits under.
let customParents = new Map<string, string>();

/** The ERP nature bucket of any group: a bucket, a Tally group, a Tally alias or a registered custom group. */
export function natureOf(group: string | null | undefined): PrimaryGroup | null {
  let g = (group || '').trim();
  for (let hops = 0; g && hops < 20; hops++) {
    const bucket = PRIMARY_GROUPS.find(p => p.toLowerCase() === g.toLowerCase());
    if (bucket) return bucket;
    const builtin = TREE_BY_NAME.get(g.toLowerCase());
    if (builtin) return builtin.nature;
    const alias = SUBGROUP_ALIAS[g.toLowerCase()];
    if (alias) { g = alias; continue; }
    g = customParents.get(g.toLowerCase()) || '';
  }
  return null;
}

/** Built-in Tally groups directly under `group` (null → the 15 primary groups). */
export function childrenOf(group: string | null): TallyGroup[] {
  return TALLY_TREE.filter(g => g.under === group);
}

export function tallyGroup(name: string): TallyGroup | undefined {
  return TREE_BY_NAME.get(name.trim().toLowerCase());
}

/** A stored group string spelled as its Tally group (aliases resolved), or unchanged. */
export function canonicalGroupName(group: string): string {
  const g = group.trim();
  const builtin = TREE_BY_NAME.get(g.toLowerCase());
  if (builtin) return builtin.name;
  const alias = SUBGROUP_ALIAS[g.toLowerCase()];
  return alias && TREE_BY_NAME.has(alias.toLowerCase()) ? alias : group;
}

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
 * A custom group's parent is a Tally group or (legacy) a nature bucket.
 * Built-in heads are never removed.
 */
export function registerCustomGroups(groups: { name: string; parent: string }[]): void {
  for (const p of PRIMARY_GROUPS) TALLY_SUBGROUPS[p] = [...BUILTIN_SUBGROUPS[p]];
  customParents = new Map(groups.map(g => [g.name.toLowerCase(), g.parent]));
  for (const g of groups) {
    const nature = natureOf(g.parent);
    if (!nature) continue;
    const list = TALLY_SUBGROUPS[nature];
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
    const nature = natureOf(g);
    if (nature) return nature;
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
  'bank occ a/c': 'Bank OD A/c',
  'suspense': 'Suspense A/c',
  'suspense account': 'Suspense A/c',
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
    [/suspense/, 'Suspense A/c'],
    [/\bocc\b|cash credit/, 'Bank OD A/c'],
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
