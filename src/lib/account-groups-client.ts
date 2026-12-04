import { registerCustomGroups } from '@/lib/tally-groups';

export interface CustomAccountGroup { id: number; name: string; parent: string; description: string | null; accountCount: number; }
export interface BuiltinAccountGroup { id: null; name: string; parent: string | null; description: string | null; accountCount: number; }

export async function fetchAccountGroups(): Promise<{ builtin: BuiltinAccountGroup[]; custom: CustomAccountGroup[] }> {
  const j = await fetch('/api/fin/account-groups', { cache: 'no-store' }).then(r => r.json());
  if (!j.success) throw new Error(j.error || 'Failed to load account groups');
  registerCustomGroups(j.data.custom);
  return j.data;
}
