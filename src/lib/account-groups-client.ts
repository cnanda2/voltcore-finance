import { registerCustomGroups, type PrimaryGroup } from '@/lib/tally-groups';

/** A user-defined group. `under`/`parent` is a Tally group, or (legacy rows) a nature bucket. */
export interface CustomAccountGroup {
  id: number; name: string; parent: string; under: string; nature: PrimaryGroup | null;
  description: string | null; accountCount: number;
}
/** One of Tally's 28 predefined groups. */
export interface BuiltinAccountGroup {
  id: null; name: string; under: string | null; nature: PrimaryGroup; pl: boolean;
  description: string | null; accountCount: number;
}
/** Ledgers stored directly on a bare nature bucket (not under any Tally group). */
export interface BucketCount { name: PrimaryGroup; accountCount: number; }

export async function fetchAccountGroups(): Promise<{ builtin: BuiltinAccountGroup[]; buckets: BucketCount[]; custom: CustomAccountGroup[] }> {
  const j = await fetch('/api/fin/account-groups', { cache: 'no-store' }).then(r => r.json());
  if (!j.success) throw new Error(j.error || 'Failed to load account groups');
  registerCustomGroups(j.data.custom);
  return j.data;
}
