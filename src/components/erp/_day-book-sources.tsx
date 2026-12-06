'use client';

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { Plus, X, ChevronDown } from 'lucide-react';
import { toast } from 'sonner';
import { createPortal } from 'react-dom';
import QuickEntry from './_quick-entry';
import { useERPStore, type ModuleId } from '@/store/erp-store';
import { fetchLatestTallyImport, fetchErpDayBook, type TallyImport, type DayBookRecord } from '@/lib/tally-report-client';

/* Day Book / Sales Register data: ERP vouchers (posted journal entries) and the
   latest Tally Day Book import, merged the way Tally lists them. */

export type DayBookSource = 'all' | 'erp' | 'tally';

export function useDayBookSources() {
  const [tally, setTally] = useState<TallyImport<DayBookRecord> | null>(null);
  const [erp, setErp] = useState<DayBookRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [source, setSource] = useState<DayBookSource>('all');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [t, e] = await Promise.allSettled([fetchLatestTallyImport<DayBookRecord>('DayBook'), fetchErpDayBook()]);
      if (t.status === 'fulfilled') setTally(t.value);
      if (e.status === 'fulfilled') setErp(e.value);
      if (t.status === 'rejected' && e.status === 'rejected') setError(t.reason?.message || 'Failed to load');
      else {
        setError('');
        if (t.status === 'rejected') toast.error(t.reason?.message || 'Failed to load the Tally import');
        if (e.status === 'rejected') toast.error(e.reason?.message || 'Failed to load ERP vouchers');
      }
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const records = useMemo(() => {
    const t = (tally?.records ?? []).map(r => ({ ...r, source: 'Tally' as const }));
    if (source === 'erp') return erp;
    if (source === 'tally') return t;
    return [...erp, ...t];
  }, [tally, erp, source]);

  const counts = { all: erp.length + (tally?.records.length ?? 0), erp: erp.length, tally: tally?.records.length ?? 0 };
  return { tally, records, counts, loading, error, load, source, setSource };
}

export function SourceToggle({ source, setSource, counts, accent }: {
  source: DayBookSource; setSource: (s: DayBookSource) => void; counts: Record<DayBookSource, number>; accent: string;
}) {
  return (
    <div className="flex items-center bg-[#0a0d12] border border-[#252e3a] rounded-lg p-0.5" title="ERP and Tally can hold the same vouchers; pick one source if you've entered them in both.">
      {([['all', 'ERP + Tally'], ['erp', 'ERP'], ['tally', 'Tally import']] as const).map(([k, label]) => (
        <button key={k} onClick={() => setSource(k)} className="px-2.5 py-1 rounded-md text-[10px] font-semibold"
          style={source === k ? { background: `${accent}26`, color: accent } : { color: '#8899aa' }}>
          {label} <span className="font-mono opacity-60 ml-0.5">{counts[k]}</span>
        </button>
      ))}
    </div>
  );
}

export function SourceBadge({ source }: { source?: string }) {
  const erp = source === 'ERP';
  return <span className={`text-[8.5px] font-bold px-1.5 py-0.5 rounded ${erp ? 'bg-[#00e676]/10 text-[#00e676]' : 'bg-[#252e3a] text-[#8899aa]'}`}>{erp ? 'ERP' : 'TALLY'}</span>;
}

/** Quick Sales / Quick Purchase entry in a modal, so a voucher can be added without leaving the register. */
export function VoucherModal({ mode, onClose, onSaved }: { mode: 'sales' | 'purchase'; onClose: () => void; onSaved: () => void }) {
  // Portal to <body> so the app's sidebar / header can't stack above it.
  return createPortal(
    <div className="fixed inset-0 z-[70] bg-black/60 flex items-start justify-center overflow-y-auto p-4 md:p-8" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="w-full max-w-6xl bg-[#0f1318] border border-[#252e3a] rounded-xl">
        <div className="flex items-center justify-between px-4 py-3 border-b border-[#252e3a]">
          <span className="text-[13px] font-semibold text-[#e2e8f0]">{mode === 'sales' ? 'Sales Voucher' : 'Purchase Voucher'}</span>
          <button onClick={onClose} className="p-1 text-[#5a6878] hover:text-[#e2e8f0]" title="Close"><X size={15} /></button>
        </div>
        <div className="p-4"><QuickEntry mode={mode} onSaved={onSaved} /></div>
      </div>
    </div>,
    document.body,
  );
}

const OTHER_VOUCHERS: { label: string; module: ModuleId }[] = [
  { label: 'Receipt', module: 'receipt-entry' },
  { label: 'Payment', module: 'fin-payments' },
  { label: 'Contra', module: 'contra-voucher' },
  { label: 'Journal', module: 'journal-entries' },
  { label: 'Credit Note', module: 'fin-credit-notes' },
  { label: 'Debit Note', module: 'debit-note' },
];

/** Tally-style voucher creation: Sales / Purchase open in place, the rest open their entry screen. */
export function AddVoucherMenu({ accent, onAdd, salesOnly = false, label = 'Sales Voucher' }: { accent: string; onAdd: (mode: 'sales' | 'purchase') => void; salesOnly?: boolean; label?: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const setActiveModule = useERPStore(s => s.setActiveModule);
  useEffect(() => {
    const close = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);

  const btn = 'flex items-center gap-1.5 px-3 py-1.5 text-black text-[11px] font-bold rounded-lg hover:opacity-90';
  if (salesOnly) return <button onClick={() => onAdd('sales')} className={btn} style={{ background: accent }}><Plus size={13} /> {label}</button>;

  const item = 'w-full text-left px-3 py-2 text-[11px] text-[#e2e8f0] hover:bg-[#1a2028]';
  return (
    <div ref={ref} className="relative">
      <button onClick={() => setOpen(o => !o)} className={btn} style={{ background: accent }}><Plus size={13} /> Voucher <ChevronDown size={12} /></button>
      {open && (
        <div className="absolute right-0 z-40 mt-1 w-48 bg-[#161c24] border border-[#2e3a48] rounded-lg shadow-xl py-1">
          <button className={item} onClick={() => { setOpen(false); onAdd('sales'); }}>Sales</button>
          <button className={item} onClick={() => { setOpen(false); onAdd('purchase'); }}>Purchase</button>
          <div className="border-t border-[#252e3a] my-1" />
          {OTHER_VOUCHERS.map(v => (
            <button key={v.module} className={item} onClick={() => { setOpen(false); setActiveModule(v.module); }}>
              {v.label} <span className="text-[#5a6878]">↗</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
