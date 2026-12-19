'use client';
/**
 * One period filter for the petty cash screens (HO, Site, Fund Allocations,
 * Report): All time, This month, a chosen month, or a custom date range.
 * Dates are compared as YYYY-MM-DD strings, so time zones never shift a day.
 */

export type PeriodMode = 'all' | 'thisMonth' | 'month' | 'custom';
export interface Period { mode: PeriodMode; month: string; start: string; end: string }
export interface DayRange { start: string | null; end: string | null }

const pad = (n: number) => String(n).padStart(2, '0');
export const thisMonth = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; };
const monthEnd = (ym: string) => { const [y, m] = ym.split('-').map(Number); return `${ym}-${pad(new Date(y, m, 0).getDate())}`; };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthName = (ym: string) => { const [y, m] = ym.split('-').map(Number); return `${MONTHS[m - 1] ?? ''} ${y}`; };

export const ALL_TIME: Period = { mode: 'all', month: '', start: '', end: '' };
export const day = (v: string | Date) => (typeof v === 'string' ? v.slice(0, 10) : v.toISOString().slice(0, 10));

/** First and last day the period covers; null = open on that side. */
export function periodRange(p: Period): DayRange {
  if (p.mode === 'thisMonth') { const m = thisMonth(); return { start: `${m}-01`, end: monthEnd(m) }; }
  if (p.mode === 'month' && /^\d{4}-\d{2}$/.test(p.month)) return { start: `${p.month}-01`, end: monthEnd(p.month) };
  if (p.mode === 'custom') return { start: p.start || null, end: p.end || null };
  return { start: null, end: null };
}

export function periodLabel(p: Period): string {
  if (p.mode === 'thisMonth') return `This month (${monthName(thisMonth())})`;
  if (p.mode === 'month') return p.month ? monthName(p.month) : 'Choose a month';
  if (p.mode === 'custom') return p.start && p.end ? `${p.start} to ${p.end}` : p.start ? `From ${p.start}` : p.end ? `Up to ${p.end}` : 'Custom range';
  return 'All time';
}

/** A short form for file names: all-time, 2026-12, 2026-12-01_to_2026-12-19. */
export function periodSlug(p: Period): string {
  const r = periodRange(p);
  if (!r.start && !r.end) return 'all-time';
  if (p.mode !== 'custom') return r.start!.slice(0, 7);
  return `${r.start ?? 'start'}_to_${r.end ?? 'today'}`;
}

export const inRange = (date: string | Date, r: DayRange) => {
  const d = day(date);
  return (!r.start || d >= r.start) && (!r.end || d <= r.end);
};

/** Balance brought forward: everything dated before the period starts. */
export function openingBefore<T extends { date: string }>(rows: T[], r: DayRange, signed: (row: T) => number): number {
  if (!r.start) return 0;
  return Math.round(rows.filter(e => day(e.date) < r.start!).reduce((t, e) => t + signed(e), 0) * 100) / 100;
}

export function PeriodControl({ value, onChange, className }: { value: Period; onChange: (p: Period) => void; className: string }) {
  return (
    <>
      <select value={value.mode} onChange={e => {
        const mode = e.target.value as PeriodMode;
        onChange({ ...value, mode, month: mode === 'month' && !value.month ? thisMonth() : value.month });
      }} className={className} aria-label="Period">
        <option value="all">All time</option>
        <option value="thisMonth">This month</option>
        <option value="month">Month…</option>
        <option value="custom">Custom range…</option>
      </select>
      {value.mode === 'month' && (
        <input type="month" value={value.month} max={thisMonth()} onChange={e => onChange({ ...value, month: e.target.value })} className={className} aria-label="Month" />
      )}
      {value.mode === 'custom' && (
        <div className="flex gap-1">
          <input type="date" value={value.start} onChange={e => onChange({ ...value, start: e.target.value })} className={className} title="Start date" aria-label="Start date" />
          <input type="date" value={value.end} onChange={e => onChange({ ...value, end: e.target.value })} className={className} title="End date" aria-label="End date" />
        </div>
      )}
    </>
  );
}
