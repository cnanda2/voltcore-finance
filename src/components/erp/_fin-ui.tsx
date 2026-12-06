'use client';

// Small shared pieces for the Finance accountant screens (templates,
// recurring journals, budgets, fixed assets, currency adjustments, GST).

import { useState, useEffect, useCallback, useMemo, type ReactNode } from 'react';
import { RefreshCw, X, type LucideIcon } from 'lucide-react';
import { toast } from 'sonner';
import { SearchableSelect } from './_form-controls';
import { getCurrentUserEmail } from '@/lib/current-user';

export { inputCls, labelCls, todayISO, inr } from './_gl-voucher-register';

export interface FinAccountOpt { id: number; accountCode: string; name: string; type: string; group: string; isActive: boolean }
export interface FinSiteOpt { id: number; siteCode: string; name: string }

/** JSON fetch that always sends the actor and returns the parsed body (never throws). */
export async function finApi<T = any>(url: string, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' = 'GET', body?: unknown): Promise<{ success: boolean; data?: T; error?: string; [k: string]: any }> {
  try {
    const res = await fetch(url, {
      method,
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json', 'x-actor-email': getCurrentUserEmail() },
      ...(body !== undefined ? { body: JSON.stringify({ ...(body as object), actor: getCurrentUserEmail() }) } : {}),
    });
    return await res.json();
  } catch {
    return { success: false, error: 'Network error' };
  }
}

export function useFinAccounts() {
  const [accounts, setAccounts] = useState<FinAccountOpt[]>([]);
  const [loading, setLoading] = useState(true);
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const j = await finApi<FinAccountOpt[]>('/api/coa');
      if (j.success && Array.isArray(j.data)) setAccounts(j.data);
      else toast.error(j.error || 'Failed to load chart of accounts');
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { load(); }, [load]);
  return { accounts, loading, reload: load };
}

export function useFinSites() {
  const [sites, setSites] = useState<FinSiteOpt[]>([]);
  useEffect(() => {
    finApi<FinSiteOpt[]>('/api/fin/sites').then(j => {
      if (j.success && Array.isArray(j.data)) setSites(j.data);
      else toast.error(j.error || 'Failed to load sites');
    });
  }, []);
  return sites;
}

/** Searchable account picker keyed by account CODE (or id with byId). */
export function AccountPicker({ accounts, value, onChange, filter, placeholder = 'Select account…', byId = false }: {
  accounts: FinAccountOpt[]; value: string; onChange: (v: string) => void;
  filter?: (a: FinAccountOpt) => boolean; placeholder?: string; byId?: boolean;
}) {
  const options = useMemo(() => accounts
    .filter(a => a.isActive !== false && (!filter || filter(a)))
    .map(a => ({ value: byId ? String(a.id) : a.accountCode, label: `${a.accountCode} — ${a.name}`, sublabel: `${a.group} · ${a.type}` })), [accounts, filter, byId]);
  return <SearchableSelect value={value} onChange={onChange} options={options} placeholder={placeholder} emptyText="No matching accounts" />;
}

/** First active account whose name matches `re` — used only to pre-select a sensible default the user can change. */
export function guessAccount(accounts: FinAccountOpt[], re: RegExp, types?: string[]): string {
  return accounts.find(a => a.isActive !== false && re.test(a.name) && (!types || types.includes(a.type)))?.accountCode || '';
}

export function PageHeader({ icon: Icon, title, subtitle, onRefresh, children }: { icon: LucideIcon; title: string; subtitle: string; onRefresh?: () => void; children?: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 mb-4 flex-wrap">
      <div className="flex items-center gap-3">
        <div className="w-9 h-9 bg-[#f5a623]/10 rounded-xl flex items-center justify-center"><Icon size={18} className="text-[#f5a623]" /></div>
        <div>
          <h2 className="text-[16px] font-bold text-[#e2e8f0]">{title}</h2>
          <p className="text-[11px] text-[#5a6878]">{subtitle}</p>
        </div>
      </div>
      <div className="flex items-center gap-2">
        {onRefresh && <button onClick={onRefresh} className="p-1.5 text-[#5a6878] hover:text-[#e2e8f0]" title="Refresh"><RefreshCw size={14} /></button>}
        {children}
      </div>
    </div>
  );
}

export function Modal({ title, onClose, children, footer, wide = false }: { title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-4" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`bg-[#161c24] border border-[#f5a623]/25 rounded-xl w-full max-h-[90vh] flex flex-col ${wide ? 'max-w-4xl' : 'max-w-lg'}`}>
        <div className="flex items-center justify-between px-4 py-3 border-b border-[#252e3a]">
          <h4 className="text-[13px] font-bold text-[#e2e8f0]">{title}</h4>
          <button onClick={onClose} className="text-[#5a6878] hover:text-[#e2e8f0]"><X size={15} /></button>
        </div>
        <div className="p-4 overflow-y-auto space-y-3">{children}</div>
        {footer && <div className="flex justify-end gap-2 px-4 py-3 border-t border-[#252e3a]">{footer}</div>}
      </div>
    </div>
  );
}

export const btnPrimary = 'flex items-center gap-1.5 px-3 py-2 bg-[#f5a623] text-black text-[12px] font-bold rounded-lg hover:bg-[#e09612] disabled:opacity-50';
export const btnGhost = 'flex items-center gap-1.5 px-3 py-2 text-[12px] text-[#8899aa] border border-[#252e3a] rounded-lg hover:text-[#e2e8f0] disabled:opacity-50';
export const thCls = 'text-left px-3 py-2.5 text-[#8899aa] font-semibold uppercase tracking-wider text-[9px] whitespace-nowrap';
export const tableWrap = 'bg-[#161c24] border border-[#252e3a] rounded-xl overflow-x-auto';

export function StatusBadge({ status }: { status: string }) {
  const c: Record<string, string> = {
    Active: 'bg-[#00e676]/15 text-[#00e676]', Posted: 'bg-[#00e676]/15 text-[#00e676]', Filed: 'bg-[#00e676]/15 text-[#00e676]', Approved: 'bg-[#00e676]/15 text-[#00e676]',
    Paused: 'bg-[#f5a623]/15 text-[#f5a623]', Ready: 'bg-[#00d4ff]/15 text-[#00d4ff]', Draft: 'bg-[#5a6878]/20 text-[#8899aa]',
    Completed: 'bg-[#a78bfa]/15 text-[#a78bfa]', Disposed: 'bg-[#ff3d3d]/15 text-[#ff3d3d]', Reversed: 'bg-[#ff3d3d]/15 text-[#ff3d3d]', Retired: 'bg-[#5a6878]/20 text-[#8899aa]',
  };
  return <span className={`text-[9px] px-1.5 py-0.5 rounded font-semibold whitespace-nowrap ${c[status] || 'bg-[#5a6878]/20 text-[#8899aa]'}`}>{status}</span>;
}

export function Spinner() {
  return <div className="flex items-center justify-center h-48"><div className="w-8 h-8 border-2 border-[#f5a623]/30 border-t-[#f5a623] rounded-full animate-spin" /></div>;
}

export const fmtDate = (d: string | Date | null | undefined) => d ? new Date(d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '—';

/** "2026-03" for the month before today — the usual period to close/depreciate/file. */
export function lastMonth(): string {
  const d = new Date();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - 1);
  return d.toISOString().slice(0, 7);
}
