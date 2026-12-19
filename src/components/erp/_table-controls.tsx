'use client';
import { useState, useMemo, useCallback } from 'react';
import { Search, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, ChevronUp, ChevronDown, ChevronsUpDown, Filter, ArrowUpNarrowWide, ArrowDownWideNarrow, X } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';

export const PAGE_SIZES = [10, 25, 50, 100];

export interface SortState<T> {
  key: string | null;
  dir: 'asc' | 'desc';
  accessor?: (r: T) => unknown;
}

function compareValues(a: unknown, b: unknown): number {
  if (a == null && b == null) return 0;
  if (a == null) return 1; // nulls last regardless of direction
  if (b == null) return -1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  const as = typeof a === 'string' ? a.toLowerCase() : String(a);
  const bs = typeof b === 'string' ? b.toLowerCase() : String(b);
  return as < bs ? -1 : as > bs ? 1 : 0;
}

/**
 * Shared client-side search + sort + pagination for the finance CRUD tables.
 * Pass the full records array and a function that turns a record into a
 * searchable string. Returns the current page slice plus paging/sort state.
 * Click any column via `toggleSort(key, accessor)` (see `SortableTh` below)
 * to sort by it — click again to reverse, a third click clears the sort.
 * `initialSort` is the order shown first (e.g. newest first); `resetSort` and
 * a cleared sort go back to it, and `isDefaultSort` tells whether it is in use.
 */
export function useTableControls<T>(
  records: T[],
  toSearchText: (r: T) => string,
  initialPageSize = 10,
  initialSort?: SortState<T>,
) {
  const [search, setSearchState] = useState('');
  const [page, setPageState] = useState(1);
  const [pageSize, setPageSizeState] = useState(initialPageSize);
  const [defaultSort] = useState<SortState<T>>(() => initialSort ?? { key: null, dir: 'asc' });
  const [sort, setSort] = useState<SortState<T>>(defaultSort);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return records;
    return records.filter((r) => toSearchText(r).toLowerCase().includes(q));
  }, [records, search, toSearchText]);

  const sorted = useMemo(() => {
    if (!sort.key || !sort.accessor) return filtered;
    const acc = sort.accessor;
    const copy = [...filtered].sort((a, b) => compareValues(acc(a), acc(b)));
    return sort.dir === 'desc' ? copy.reverse() : copy;
  }, [filtered, sort]);

  const toggleSort = useCallback((key: string, accessor: (r: T) => unknown) => {
    setSort((prev) => {
      if (prev.key !== key) return { key, dir: 'asc', accessor };
      if (prev.dir === 'asc') return { key, dir: 'desc', accessor };
      return defaultSort.key === key ? { key, dir: 'asc', accessor } : defaultSort; // third click clears
    });
  }, [defaultSort]);

  /** Set an explicit sort direction (or clear it with `null`) — used by column menus. */
  const setSortTo = useCallback((key: string, dir: 'asc' | 'desc' | null, accessor: (r: T) => unknown) => {
    setSort(dir ? { key, dir, accessor } : defaultSort);
  }, [defaultSort]);
  const resetSort = useCallback(() => setSort(defaultSort), [defaultSort]);
  const isDefaultSort = sort.key === defaultSort.key && (!sort.key || sort.dir === defaultSort.dir);

  const total = sorted.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  // Resetting to page 1 happens in the setters below; clamping an
  // out-of-range page (filters shrank the list) happens here so render
  // always slices a valid page — no effect needed.
  const currentPage = Math.min(page, totalPages);
  const start = (currentPage - 1) * pageSize;
  const pageItems = sorted.slice(start, start + pageSize);
  const from = total === 0 ? 0 : start + 1;
  const to = Math.min(start + pageSize, total);

  const setSearch = (v: string) => { setSearchState(v); setPageState(1); };
  const setPageSize = (n: number) => { setPageSizeState(n); setPageState(1); };

  return { search, setSearch, page: currentPage, setPage: setPageState, pageSize, setPageSize, filtered, pageItems, total, totalPages, from, to, sort, toggleSort, setSortTo, resetSort, isDefaultSort };
}

/**
 * Excel-style column header: clicking it opens a menu to sort the column
 * ascending/descending and, when `options` are given, to filter it by
 * ticking the values to show. `selected` empty means "no filter".
 */
export function ColumnMenuTh<T>({ label, sortKey, accessor, sort, setSortTo, options, selected = [], onFilter, className = '', align = 'left' }: {
  label: string;
  sortKey: string;
  accessor: (r: T) => unknown;
  sort: SortState<T>;
  setSortTo: (key: string, dir: 'asc' | 'desc' | null, accessor: (r: T) => unknown) => void;
  options?: string[];
  selected?: string[];
  onFilter?: (values: string[]) => void;
  className?: string;
  align?: 'left' | 'right';
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const active = sort.key === sortKey;
  const filtering = selected.length > 0;
  const shown = (options ?? []).filter(o => o.toLowerCase().includes(q.trim().toLowerCase()));
  const isOn = (v: string) => !filtering || selected.includes(v);
  const apply = (next: string[]) => onFilter?.(next.length === (options ?? []).length ? [] : next);
  const toggle = (v: string) => {
    const base = filtering ? selected : (options ?? []);
    apply(base.includes(v) ? base.filter(x => x !== v) : [...base, v]);
  };
  const allShownOn = shown.length > 0 && shown.every(isOn);
  const toggleShown = () => {
    const base = filtering ? selected : (options ?? []);
    apply(allShownOn ? base.filter(x => !shown.includes(x)) : [...new Set([...base, ...shown])]);
  };
  const item = 'flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-[11px] hover:bg-[#252e3a]';
  const pick = (dir: 'asc' | 'desc' | null) => { setSortTo(sortKey, dir, accessor); setOpen(false); };
  return (
    <th className={`py-2 px-3 text-[9px] font-semibold uppercase tracking-wider whitespace-nowrap ${align === 'right' ? 'text-right' : 'text-left'} ${className}`}>
      <Popover open={open} onOpenChange={o => { setOpen(o); if (!o) setQ(''); }}>
        <PopoverTrigger asChild>
          <button type="button" aria-label={`${label}: sort${options ? ' and filter' : ''}`}
            className={`inline-flex select-none items-center gap-1 uppercase tracking-wider transition-colors hover:text-[#f5a623] ${active || filtering ? 'text-[#f5a623]' : 'text-[#5a6878]'} ${align === 'right' ? 'flex-row-reverse' : ''}`}>
            {label}
            {active ? (sort.dir === 'asc' ? <ChevronUp size={10} /> : <ChevronDown size={10} />) : <ChevronsUpDown size={10} className="opacity-30" />}
            {filtering && <Filter size={9} className="fill-current" />}
          </button>
        </PopoverTrigger>
        <PopoverContent align={align === 'right' ? 'end' : 'start'} className="w-60 border-[#252e3a] bg-[#161c24] p-1.5 normal-case tracking-normal text-[#e2e8f0]">
          <button className={`${item} ${active && sort.dir === 'asc' ? 'text-[#f5a623]' : ''}`} onClick={() => pick('asc')}><ArrowUpNarrowWide size={13} /> Sort ascending</button>
          <button className={`${item} ${active && sort.dir === 'desc' ? 'text-[#f5a623]' : ''}`} onClick={() => pick('desc')}><ArrowDownWideNarrow size={13} /> Sort descending</button>
          {active && <button className={`${item} text-[#8899aa]`} onClick={() => pick(null)}><X size={13} /> Clear sort</button>}
          {options && (
            <div className="mt-1 border-t border-[#252e3a] pt-1.5">
              <div className="flex items-center justify-between px-2 pb-1">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-[#5a6878]">Filter</span>
                {filtering && <button className="text-[10px] text-[#f5a623] hover:underline" onClick={() => onFilter?.([])}>Clear filter</button>}
              </div>
              {options.length > 8 && (
                <input value={q} onChange={e => setQ(e.target.value)} placeholder="Search values..." autoFocus
                  className="mb-1 w-full rounded border border-[#252e3a] bg-[#0f1318] px-2 py-1 text-[11px] text-[#e2e8f0] placeholder:text-[#5a6878] focus:border-[#f5a623] focus:outline-none" />
              )}
              <div className="max-h-56 overflow-y-auto">
                {shown.length > 0 && (
                  <label className={`${item} cursor-pointer font-semibold`}><input type="checkbox" checked={allShownOn} onChange={toggleShown} /> {q ? 'All matching' : 'Select all'}</label>
                )}
                {shown.map(v => (
                  <label key={v} className={`${item} cursor-pointer`}><input type="checkbox" checked={isOn(v)} onChange={() => toggle(v)} /><span className="truncate" title={v}>{v}</span></label>
                ))}
                {shown.length === 0 && <div className="px-2 py-2 text-[11px] text-[#5a6878]">{options.length ? 'No matching values' : 'No values'}</div>}
              </div>
            </div>
          )}
        </PopoverContent>
      </Popover>
    </th>
  );
}

/**
 * Drop-in replacement for a plain `<th>` — click to sort by `accessor`,
 * click again to reverse, a third click clears. Pass the `sort`/`toggleSort`
 * pair returned by `useTableControls`.
 */
export function SortableTh<T>({ label, sortKey, accessor, sort, toggleSort, className = '', align = 'left' }: {
  label: string;
  sortKey: string;
  accessor: (r: T) => unknown;
  sort: SortState<T>;
  toggleSort: (key: string, accessor: (r: T) => unknown) => void;
  className?: string;
  align?: 'left' | 'right';
}) {
  const active = sort.key === sortKey;
  return (
    <th
      onClick={() => toggleSort(sortKey, accessor)}
      className={`py-2 px-3 text-[#5a6878] font-semibold uppercase tracking-wider text-[9px] whitespace-nowrap cursor-pointer select-none hover:text-[#f5a623] transition-colors ${align === 'right' ? 'text-right' : 'text-left'} ${className}`}
    >
      <span className={`inline-flex items-center gap-1 ${align === 'right' ? 'flex-row-reverse' : ''}`}>
        {label}
        {active ? (sort.dir === 'asc' ? <ChevronUp size={10} /> : <ChevronDown size={10} />) : <ChevronsUpDown size={10} className="opacity-30" />}
      </span>
    </th>
  );
}

export function SearchInput({ value, onChange, placeholder = 'Search...' }: {
  value: string; onChange: (v: string) => void; placeholder?: string;
}) {
  return (
    <div className="relative">
      <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[#5a6878]" />
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="bg-[#0f1318] border border-[#252e3a] rounded-lg pl-8 pr-3 py-1.5 text-[11px] text-[#e2e8f0] placeholder:text-[#5a6878] focus:border-[#f5a623] focus:outline-none w-[200px]"
      />
      {value && (
        <button onClick={() => onChange('')} className="absolute right-2 top-1/2 -translate-y-1/2 text-[#5a6878] hover:text-[#e2e8f0] text-[12px]">×</button>
      )}
    </div>
  );
}

export function PaginationBar({ page, totalPages, pageSize, setPage, setPageSize, from, to, total }: {
  page: number; totalPages: number; pageSize: number;
  setPage: (n: number) => void; setPageSize: (n: number) => void;
  from: number; to: number; total: number;
}) {
  const btn = 'p-1.5 rounded text-[#8899aa] hover:text-[#f5a623] hover:bg-[#252e3a] disabled:opacity-30 disabled:hover:bg-transparent disabled:hover:text-[#8899aa]';
  return (
    <div className="flex items-center justify-between gap-3 px-3 py-2 border-t border-[#252e3a] text-[11px] text-[#8899aa] flex-wrap">
      <div className="flex items-center gap-2">
        <span>Rows per page</span>
        <select
          value={pageSize}
          onChange={(e) => setPageSize(Number(e.target.value))}
          className="bg-[#0f1318] border border-[#252e3a] rounded px-2 py-1 text-[11px] text-[#e2e8f0] focus:border-[#f5a623] focus:outline-none appearance-none"
        >
          {PAGE_SIZES.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
      </div>
      <div className="flex items-center gap-3">
        <span className="font-mono">{from}–{to} of {total}</span>
        <div className="flex items-center gap-0.5">
          <button className={btn} onClick={() => setPage(1)} disabled={page <= 1} title="First"><ChevronsLeft size={14} /></button>
          <button className={btn} onClick={() => setPage(page - 1)} disabled={page <= 1} title="Previous"><ChevronLeft size={14} /></button>
          <span className="px-2 font-mono text-[#e2e8f0]">{page} / {totalPages}</span>
          <button className={btn} onClick={() => setPage(page + 1)} disabled={page >= totalPages} title="Next"><ChevronRight size={14} /></button>
          <button className={btn} onClick={() => setPage(totalPages)} disabled={page >= totalPages} title="Last"><ChevronsRight size={14} /></button>
        </div>
      </div>
    </div>
  );
}
