'use client';
import { useMemo } from 'react';
import { AreaChart, Area, BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend, ReferenceLine } from 'recharts';
import { AlertTriangle, ArrowDownRight, ArrowUpRight, CalendarDays, Lightbulb, Minus, PiggyBank, Receipt, Scale, Timer, TrendingDown, TrendingUp, Wallet } from 'lucide-react';

/**
 * Shared analytics dashboard for the petty-cash books (Site and HO).
 * The parent passes the entries already narrowed to the chosen scope and
 * period as plain CashRows; everything here is derived from those rows.
 */

export interface CashRow {
  id: number;
  date: string;
  voucher: string;
  received: number;
  spent: number;
  /** Running cash in hand after this entry, within its own book. */
  balance: number;
  /** Which cash book the running balance belongs to (site code; '' for a single book). */
  book: string;
  head: string;
  mode: string;
  description: string;
  /** Extra fields the parent's breakdowns read (job, PO, category, site, …). */
  meta: Record<string, string>;
}

export interface Breakdown {
  title: string;
  of: (r: CashRow) => string;
  sub?: (label: string) => string | undefined;
  limit?: number;
  empty?: string;
  hint?: string;
}

export type GroupBy = 'week' | 'month' | 'year';

// Categorical slots 1–5 (validated: adjacent CVD ΔE ≥ 10.7, normal ≥ 20.5 in both themes) + neutral "Other".
const CATS = {
  light: ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac'],
  dark: ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b'],
};
const OTHER = '#5a6878';
const SERIES = { light: { in: '#257de0', out: '#f47230' }, dark: { in: '#338ced', out: '#e76624' } };
const PLAUSIBLE_FROM = '2000-01-01';
const MAX_GAP = 24; // longer empty stretches are skipped rather than drawn
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export const inr = (n: number) => `${(n ?? 0) < 0 ? '−' : ''}₹${Math.abs(n ?? 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const compact = (n: number) => {
  const a = Math.abs(n);
  const s = a >= 1e7 ? `${(a / 1e7).toFixed(1)}Cr` : a >= 1e5 ? `${(a / 1e5).toFixed(1)}L` : a >= 1e3 ? `${Math.round(a / 1e3)}k` : String(Math.round(a));
  return `${n < 0 ? '-' : ''}₹${s}`;
};
const day = (v: string) => String(v).slice(0, 10);
const local = (d: Date) => d.toLocaleDateString('en-CA');
const asDate = (k: string) => new Date(`${k}T00:00:00`);

function bucketOf(date: string, g: GroupBy) {
  const d = day(date);
  if (g === 'year') return d.slice(0, 4);
  if (g === 'month') return d.slice(0, 7);
  const x = asDate(d);
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); // week starts Monday
  return local(x);
}
function nextBucket(k: string, g: GroupBy) {
  if (g === 'year') return String(Number(k) + 1);
  if (g === 'month') {
    const [y, m] = k.split('-').map(Number);
    return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
  }
  const x = asDate(k);
  x.setDate(x.getDate() + 7);
  return local(x);
}
function bucketLabel(k: string, g: GroupBy) {
  if (g === 'year') return k;
  if (g === 'month') return asDate(`${k}-01`).toLocaleDateString('en-IN', { month: 'short', year: '2-digit' });
  return asDate(k).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}

function bucketTip(k: string, g: GroupBy) {
  if (g === 'year') return k;
  if (g === 'month') return asDate(`${k}-01`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
  return `Week of ${asDate(k).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}`;
}

function ChartTip({ active, payload, label }: any) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-lg border border-[#252e3a] bg-[#0f1318] px-3 py-2 text-[11px] shadow-lg">
      <div className="mb-1 font-semibold text-[#e2e8f0]">{payload[0]?.payload?.tip ?? label}</div>
      {payload.filter((p: any) => p.value).map((p: any) => (
        <div key={p.dataKey} className="flex items-center gap-2 text-[#8899aa]">
          <span className="inline-block h-2 w-2 rounded-sm" style={{ background: p.color }} />{p.name}: <span className="ml-auto pl-3 font-mono text-[#e2e8f0]">{inr(p.value)}</span>
        </div>
      ))}
    </div>
  );
}

/** One-hue share bars with the value written beside each bar. */
export function ShareBars({ rows, color, empty }: { rows: { label: string; sub?: string; value: number }[]; color: string; empty: string }) {
  const total = rows.reduce((t, r) => t + r.value, 0);
  const max = Math.max(...rows.map(r => r.value), 1);
  if (!rows.length) return <div className="py-8 text-center text-[11px] text-[#5a6878]">{empty}</div>;
  return (
    <div className="space-y-2.5 p-4">
      {rows.map(r => (
        <div key={r.label} title={`${r.label}: ${inr(r.value)} (${total ? Math.round((r.value / total) * 100) : 0}%)`}>
          <div className="mb-1 flex justify-between gap-3 text-[11px]">
            <span className="truncate text-[#e2e8f0]">{r.label}{r.sub && <span className="ml-1.5 text-[#5a6878]">{r.sub}</span>}</span>
            <span className="whitespace-nowrap font-mono text-[#8899aa]">{inr(r.value)} <span className="text-[#5a6878]">· {total ? Math.round((r.value / total) * 100) : 0}%</span></span>
          </div>
          <div className="h-1.5 rounded-full bg-[#252e3a]/50"><div className="h-1.5 rounded-r-[4px]" style={{ width: `${Math.max((r.value / max) * 100, 1)}%`, background: color }} /></div>
        </div>
      ))}
    </div>
  );
}

function Panel({ title, hint, right, className = '', children }: { title: string; hint?: string; right?: React.ReactNode; className?: string; children: React.ReactNode }) {
  return (
    <div className={`vc-panel flex flex-col ${className}`}>
      <div className="vc-panel-header">
        <div className="min-w-0">
          <div className="text-[12px] font-semibold text-[#e2e8f0]">{title}</div>
          {hint && <div className="text-[10px] text-[#5a6878]">{hint}</div>}
        </div>
        {right && <div className="ml-auto">{right}</div>}
      </div>
      <div className="flex-1">{children}</div>
    </div>
  );
}

function Delta({ pct, vs }: { pct: number | null; vs: string }) {
  if (pct === null) return <span className="text-[#5a6878]">{vs ? `none in ${vs}` : 'No earlier period to compare'}</span>;
  const Icon = pct > 0.5 ? ArrowUpRight : pct < -0.5 ? ArrowDownRight : Minus;
  return <span className="inline-flex items-center gap-0.5 text-[#8899aa]"><Icon size={11} />{Math.abs(Math.round(pct))}% vs {vs}</span>;
}

function Kpi({ icon: Icon, label, value, tone, foot, children }: { icon: typeof Wallet; label: string; value: string; tone?: 'bad'; foot?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="vc-panel relative overflow-hidden px-4 pb-3 pt-3.5">
      <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-[#8899aa]"><Icon size={12} className="text-[#f5a623]" />{label}</div>
      <div className={`mt-1.5 font-mono text-[22px] font-bold leading-tight ${tone === 'bad' ? 'text-[#ff3d3d]' : 'text-[#e2e8f0]'}`}>{value}</div>
      {foot && <div className={`mt-1 flex items-center gap-1 text-[10px] ${tone === 'bad' ? 'text-[#ff3d3d]' : 'text-[#5a6878]'}`}>{tone === 'bad' && <AlertTriangle size={10} />}{foot}</div>}
      {children}
    </div>
  );
}

function Stat({ icon: Icon, label, value, note, tone }: { icon: typeof Wallet; label: string; value: string; note?: string; tone?: 'bad' }) {
  return (
    <div className="flex items-start gap-3 px-4 py-3">
      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#252e3a]/60"><Icon size={14} className="text-[#8899aa]" /></div>
      <div className="min-w-0">
        <div className="text-[10px] uppercase tracking-wider text-[#5a6878]">{label}</div>
        <div className={`font-mono text-[14px] font-semibold ${tone === 'bad' ? 'text-[#ff3d3d]' : 'text-[#e2e8f0]'}`}>{value}</div>
        {note && <div className="truncate text-[10px] text-[#5a6878]" title={note}>{note}</div>}
      </div>
    </div>
  );
}

export default function PettyCashAnalytics({
  rows, opening, groupBy, onGroupBy, periodName, scopeName, spentLabel, headLabel, breakdowns, dark, subset,
}: {
  rows: CashRow[];
  opening: number;
  groupBy: GroupBy;
  onGroupBy: (g: GroupBy) => void;
  periodName: string;
  scopeName: string;
  /** "Spent" or "Paid out". */
  spentLabel: string;
  /** "Expense head" or "Account type". */
  headLabel: string;
  breakdowns: Breakdown[];
  dark: boolean;
  /**
   * Set when the rows are only part of one cash box (e.g. HO filtered by category):
   * names the selection. Totals then read as a net position, not cash in hand.
   */
  subset?: string;
}) {
  const colors = dark ? SERIES.dark : SERIES.light;
  const cats = dark ? CATS.dark : CATS.light;
  const a = useMemo(() => {
    const sorted = [...rows].sort((x, y) => day(x.date).localeCompare(day(y.date)) || x.id - y.id);
    const received = sorted.reduce((t, r) => t + r.received, 0);
    const spent = sorted.reduce((t, r) => t + r.spent, 0);
    const closing = Math.round((opening + received - spent) * 100) / 100;
    const spentRows = sorted.filter(r => r.spent > 0);
    const receiptCount = sorted.filter(r => r.received > 0).length;

    // Heads: top five get a colour, the rest fold into "Other".
    const headTotals = new Map<string, number>();
    for (const r of spentRows) headTotals.set(r.head || 'Uncategorised', (headTotals.get(r.head || 'Uncategorised') ?? 0) + r.spent);
    const heads = [...headTotals.entries()].sort((x, y) => y[1] - x[1]);
    const topHeads = heads.slice(0, 5).map(([h]) => h);
    const hasOther = heads.length > 5;

    // Entries whose date is clearly a typo (before 2000 or in the future) stay in every total
    // but are kept off the time axis, where one stray year would stretch the charts.
    const today = local(new Date());
    const suspect = sorted.filter(r => day(r.date) < PLAUSIBLE_FROM || day(r.date) > today);
    const timed = sorted.filter(r => day(r.date) >= PLAUSIBLE_FROM && day(r.date) <= today);

    // Time buckets from the data; short quiet stretches are filled so they show as empty.
    const flow: { key: string; label: string; tip: string; received: number; spent: number; net: number; cash: number; [head: string]: number | string }[] = [];
    if (timed.length) {
      const keys = [...new Set(timed.map(r => bucketOf(r.date, groupBy)))].sort();
      const all: string[] = [];
      keys.forEach((k, i) => {
        all.push(k);
        const next = keys[i + 1];
        if (!next) return;
        const gap: string[] = [];
        for (let g = nextBucket(k, groupBy); g < next && gap.length <= MAX_GAP; g = nextBucket(g, groupBy)) gap.push(g);
        if (gap.length <= MAX_GAP) all.push(...gap);
      });
      const index = new Map<string, number>();
      for (const k of all) {
        const row: (typeof flow)[number] = { key: k, label: bucketLabel(k, groupBy), tip: bucketTip(k, groupBy), received: 0, spent: 0, net: 0, cash: 0 };
        for (const h of topHeads) row[h] = 0;
        if (hasOther) row.Other = 0;
        index.set(k, flow.push(row) - 1);
      }
      for (const r of timed) {
        const row = flow[index.get(bucketOf(r.date, groupBy)) ?? -1];
        if (!row) continue;
        row.received += r.received;
        row.spent += r.spent;
        if (r.spent) {
          const h = r.head || 'Uncategorised';
          const key = topHeads.includes(h) ? h : 'Other';
          row[key] = (row[key] as number) + r.spent;
        }
      }
      let running = opening + suspect.reduce((t, r) => t + r.received - r.spent, 0);
      for (const row of flow) { row.net = row.received - row.spent; running += row.net; row.cash = Math.round(running * 100) / 100; }
    }

    const cur = flow[flow.length - 1];
    const prev = flow[flow.length - 2];
    const pct = (now: number, then?: number) => (then ? ((now - then) / then) * 100 : null);

    // Daily rates.
    const firstDay = timed[0] ? asDate(day(timed[0].date)) : null;
    const lastDay = timed.length ? asDate(day(timed[timed.length - 1].date)) : null;
    const spanDays = firstDay && lastDay ? Math.round((lastDay.getTime() - firstDay.getTime()) / 864e5) + 1 : 0;
    const activeDays = new Set(timed.map(r => day(r.date))).size;
    const avgDaily = spanDays ? spent / spanDays : 0;
    const recentFrom = lastDay ? local(new Date(lastDay.getTime() - 29 * 864e5)) : '';
    const recentSpent = spentRows.filter(r => day(r.date) >= recentFrom).reduce((t, r) => t + r.spent, 0);
    const recentDays = Math.min(30, spanDays) || 1;
    const burn = recentSpent / recentDays;
    const runway = !subset && closing > 0 && burn > 0 ? Math.floor(closing / burn) : null;
    const largest = spentRows.reduce<CashRow | null>((m, r) => (!m || r.spent > m.spent ? r : m), null);

    // Days that closed with a book's cash in hand below zero.
    const lastOfDay = new Map<string, CashRow>();
    for (const r of sorted) lastOfDay.set(`${r.book}|${day(r.date)}`, r);
    const shortDays = [...lastOfDay.values()].filter(r => r.balance < 0).sort((x, y) => x.balance - y.balance);

    const weekday = WEEKDAYS.map(d => ({ label: d, tip: d, spent: 0, count: 0 }));
    for (const r of spentRows) { if (day(r.date) < PLAUSIBLE_FROM || day(r.date) > today) continue; const w = weekday[(asDate(day(r.date)).getDay() + 6) % 7]; w.spent += r.spent; w.count += 1; }

    const modeMap = new Map<string, { label: string; received: number; spent: number; count: number }>();
    for (const r of sorted) {
      const m = modeMap.get(r.mode || '—') ?? { label: r.mode || '—', received: 0, spent: 0, count: 0 };
      m.received += r.received; m.spent += r.spent; m.count += 1;
      modeMap.set(m.label, m);
    }

    return {
      received, spent, closing, receiptCount, spentCount: spentRows.length, heads, topHeads, hasOther, flow, cur, prev,
      recvDelta: cur ? pct(cur.received, prev?.received) : null, spentDelta: cur ? pct(cur.spent, prev?.spent) : null,
      spanDays, activeDays, avgDaily, burn, runway, largest, shortDays, weekday, suspect,
      modes: [...modeMap.values()].sort((x, y) => y.spent + y.received - (x.spent + x.received)),
      biggest: [...spentRows].sort((x, y) => y.spent - x.spent).slice(0, 8),
    };
  }, [rows, opening, groupBy, subset]);

  const vs = a.prev ? a.prev.tip : '';
  const unit = groupBy === 'week' ? 'week' : groupBy;

  const insights: { icon: typeof Wallet; text: React.ReactNode; tone?: 'bad' }[] = [];
  if (a.heads.length && a.spent) {
    const [h, v] = a.heads[0];
    insights.push({ icon: Receipt, text: <><b className="text-[#e2e8f0]">{h}</b> is the largest {headLabel.toLowerCase()}: {Math.round((v / a.spent) * 100)}% of all spending ({inr(v)}).</> });
  }
  if (a.cur && a.prev && a.prev.spent > 0) {
    const p = Math.round(((a.cur.spent - a.prev.spent) / a.prev.spent) * 100);
    insights.push({ icon: p >= 0 ? TrendingUp : TrendingDown, text: <>Spending in <b className="text-[#e2e8f0]">{a.cur.tip}</b>{a.cur.key === bucketOf(local(new Date()), groupBy) ? ' (so far)' : ''} was {p === 0 ? 'level with' : <>{Math.abs(p)}% {p > 0 ? 'higher than' : 'lower than'}</>} {a.prev.tip} ({inr(a.cur.spent)} vs {inr(a.prev.spent)}).</> });
  }
  if (a.suspect.length) {
    const d = [...new Set(a.suspect.map(r => day(r.date)))];
    insights.unshift({ icon: AlertTriangle, tone: 'bad', text: <><b>{a.suspect.length} entr{a.suspect.length === 1 ? 'y has' : 'ies have'} a date that looks wrong</b> ({d.slice(0, 3).join(', ')}{d.length > 3 ? ', …' : ''}: {a.suspect.slice(0, 3).map(r => r.voucher || r.description).join(', ')}). {a.suspect.length === 1 ? 'It is' : 'They are'} counted in the totals but left off the time charts; correct the date in the Cash Book.</> });
  }
  if (subset) {
    insights.push({ icon: Scale, text: <>Showing <b className="text-[#e2e8f0]">{subset}</b> only: received minus {spentLabel.toLowerCase()} for this selection is {inr(a.closing)}. The cash box balance covers all categories and sites.</> });
  } else if (a.closing <= 0) {
    insights.push({ icon: AlertTriangle, tone: 'bad', text: <>Cash in hand is {a.closing < 0 ? <>short by <b>{inr(-a.closing)}</b></> : 'nil'}: more has been {spentLabel.toLowerCase()} than received.</> });
  } else if (a.runway !== null) {
    insights.push({ icon: Timer, text: <>At the last {Math.min(30, a.spanDays)} days&apos; rate ({inr(Math.round(a.burn))}/day), the {inr(a.closing)} in hand lasts about <b className="text-[#e2e8f0]">{a.runway} day{a.runway === 1 ? '' : 's'}</b>.</> });
  }
  insights.push(a.shortDays.length
    ? { icon: AlertTriangle, tone: 'bad', text: <>Cash in hand closed below zero on <b>{a.shortDays.length} day{a.shortDays.length === 1 ? '' : 's'}</b>; lowest {inr(a.shortDays[0].balance)} on {day(a.shortDays[0].date)}{a.shortDays[0].book ? ` (${a.shortDays[0].book})` : ''}.</> }
    : { icon: Scale, text: <>Cash in hand never closed a day below zero in this period.</> });

  const axis = { tick: { fill: '#8899aa', fontSize: 10 }, tickLine: false } as const;
  const yAxis = <YAxis {...axis} axisLine={false} tickFormatter={v => compact(Number(v))} width={52} />;
  const grid = <CartesianGrid vertical={false} stroke="#252e3a" strokeOpacity={0.6} />;
  const groupSwitch = (
    <div className="flex rounded-lg border border-[#252e3a] p-0.5" role="group" aria-label="Group charts by">
      {(['week', 'month', 'year'] as GroupBy[]).map(g => (
        <button key={g} onClick={() => onGroupBy(g)} className={`rounded-md px-2 py-0.5 text-[10px] capitalize ${groupBy === g ? 'bg-[#f5a623]/15 text-[#f5a623]' : 'text-[#8899aa] hover:text-[#e2e8f0]'}`}>{g}</button>
      ))}
    </div>
  );
  const maxWeekday = Math.max(...a.weekday.map(w => w.spent), 0);

  return (
    <div className="space-y-4">
      {/* Headline numbers */}
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <Kpi icon={Wallet} label={subset ? 'Net for selection' : 'Cash in hand'} value={inr(a.closing)} tone={!subset && a.closing < 0 ? 'bad' : undefined}
          foot={subset ? `${subset} · received − ${spentLabel.toLowerCase()}` : a.closing < 0 ? 'Overspent: more paid out than received' : `Opening ${inr(opening)} · ${periodName}`}>
          {a.flow.length > 1 && (
            <div className="pointer-events-none absolute inset-x-0 bottom-0 h-10 opacity-60" aria-hidden>
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={a.flow} margin={{ top: 2, right: 0, left: 0, bottom: 0 }}>
                  <defs><linearGradient id="pc-spark" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor={colors.in} stopOpacity={0.35} /><stop offset="100%" stopColor={colors.in} stopOpacity={0} /></linearGradient></defs>
                  <Area dataKey="cash" stroke={colors.in} strokeWidth={1.5} fill="url(#pc-spark)" isAnimationActive={false} />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          )}
        </Kpi>
        <Kpi icon={ArrowDownRight} label="Received" value={inr(a.received)} foot={<>{a.receiptCount} receipt{a.receiptCount === 1 ? '' : 's'} · <Delta pct={a.recvDelta} vs={vs} /></>} />
        <Kpi icon={ArrowUpRight} label={spentLabel} value={inr(a.spent)} foot={<>{a.spentCount} payment{a.spentCount === 1 ? '' : 's'} · <Delta pct={a.spentDelta} vs={vs} /></>} />
        <Kpi icon={Scale} label="Net cash flow" value={`${a.received - a.spent >= 0 ? '+' : '−'}${inr(Math.abs(a.received - a.spent))}`} tone={a.received - a.spent < 0 ? 'bad' : undefined}
          foot={a.received - a.spent < 0 ? `${spentLabel} exceeded receipts` : 'Receipts covered spending'} />
      </div>

      {/* Rates + insights */}
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="vc-panel grid grid-cols-2 divide-[#1a2028] lg:col-span-1">
          <Stat icon={CalendarDays} label="Avg per day" value={inr(Math.round(a.avgDaily))} note={`${a.spanDays} day${a.spanDays === 1 ? '' : 's'} · ${a.activeDays} with entries`} />
          <Stat icon={Timer} label="Cash runway" value={a.runway === null ? '—' : `${a.runway} days`} note={a.runway === null ? (subset ? 'Not shown for a filtered selection' : a.closing <= 0 ? 'No cash in hand' : 'No recent spending') : `At ${inr(Math.round(a.burn))}/day (last 30 days)`} tone={!subset && a.closing <= 0 ? 'bad' : undefined} />
          <Stat icon={Receipt} label="Largest payment" value={a.largest ? inr(a.largest.spent) : '—'} note={a.largest ? `${a.largest.head || 'Uncategorised'} · ${day(a.largest.date)}` : 'No payments'} />
          <Stat icon={PiggyBank} label={`Avg payment`} value={a.spentCount ? inr(Math.round(a.spent / a.spentCount)) : '—'} note={`${a.spentCount} payments`} />
        </div>
        <Panel title="Insights" hint={`${scopeName} · ${periodName}`} className="lg:col-span-2" right={<Lightbulb size={14} className="text-[#f5a623]" />}>
          <ul className="space-y-2.5 p-4">
            {insights.map((i, n) => (
              <li key={n} className={`flex items-start gap-2.5 text-[12px] ${i.tone === 'bad' ? 'text-[#ff3d3d]' : 'text-[#8899aa]'}`}>
                <i.icon size={14} className={`mt-0.5 shrink-0 ${i.tone === 'bad' ? 'text-[#ff3d3d]' : 'text-[#f5a623]'}`} />
                <span>{i.text}</span>
              </li>
            ))}
          </ul>
        </Panel>
      </div>

      {/* Over time */}
      <div className="grid gap-4 lg:grid-cols-3">
        <Panel title={`Cash flow by ${unit}`} hint="Money received and spent in each period" className="lg:col-span-2" right={groupSwitch}>
          <div className="h-[260px] p-3">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={a.flow} barGap={2} barCategoryGap="22%" margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                {grid}
                <XAxis dataKey="label" {...axis} axisLine={{ stroke: '#252e3a' }} minTickGap={8} />
                {yAxis}
                <Tooltip content={<ChartTip />} cursor={{ fill: '#252e3a', fillOpacity: 0.35 }} />
                <Legend wrapperStyle={{ fontSize: 11, color: '#8899aa' }} iconType="square" iconSize={8} />
                <Bar dataKey="received" name="Received" fill={colors.in} radius={[4, 4, 0, 0]} maxBarSize={26} />
                <Bar dataKey="spent" name={spentLabel} fill={colors.out} radius={[4, 4, 0, 0]} maxBarSize={26} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Panel>
        <Panel title={subset ? 'Running net for selection' : 'Cash in hand'} hint={subset ? `Cumulative received − ${spentLabel.toLowerCase()}, end of each ${unit}` : `Balance at the end of each ${unit}`}>
          <div className="h-[260px] p-3">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={a.flow} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                <defs><linearGradient id="pc-cash" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor={colors.in} stopOpacity={0.3} /><stop offset="100%" stopColor={colors.in} stopOpacity={0.02} /></linearGradient></defs>
                {grid}
                <XAxis dataKey="label" {...axis} axisLine={{ stroke: '#252e3a' }} minTickGap={12} />
                {yAxis}
                <ReferenceLine y={0} stroke="#ff3d3d" strokeDasharray="3 3" strokeOpacity={0.6} />
                <Tooltip content={<ChartTip />} cursor={{ stroke: '#5a6878', strokeDasharray: '3 3' }} />
                <Area type="monotone" dataKey="cash" name={subset ? 'Running net' : 'Cash in hand'} stroke={colors.in} strokeWidth={2} fill="url(#pc-cash)" dot={a.flow.length <= 16 ? { r: 3, strokeWidth: 0, fill: colors.in } : false} activeDot={{ r: 4 }} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </Panel>
      </div>

      {/* Where the money went */}
      <div className="grid gap-4 lg:grid-cols-3">
        <Panel title={`${spentLabel} mix by ${unit}`} hint={`Top ${a.topHeads.length} ${headLabel.toLowerCase()}s${a.hasOther ? ' + other' : ''}`} className="lg:col-span-2" right={groupSwitch}>
          <div className="h-[280px] p-3">
            {a.spent ? (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={a.flow} barCategoryGap="22%" margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                  {grid}
                  <XAxis dataKey="label" {...axis} axisLine={{ stroke: '#252e3a' }} minTickGap={8} />
                  {yAxis}
                  <Tooltip content={<ChartTip />} cursor={{ fill: '#252e3a', fillOpacity: 0.35 }} />
                  <Legend wrapperStyle={{ fontSize: 10, color: '#8899aa' }} iconType="square" iconSize={8} />
                  {a.topHeads.map((h, i) => <Bar key={h} dataKey={h} name={h} stackId="mix" fill={cats[i]} stroke="var(--vc-panel)" strokeWidth={1} maxBarSize={30} />)}
                  {a.hasOther && <Bar dataKey="Other" name="Other" stackId="mix" fill={OTHER} stroke="var(--vc-panel)" strokeWidth={1} maxBarSize={30} radius={[4, 4, 0, 0]} />}
                </BarChart>
              </ResponsiveContainer>
            ) : <div className="flex h-full items-center justify-center text-[11px] text-[#5a6878]">No spending in this period</div>}
          </div>
        </Panel>
        <Panel title={`By ${headLabel.toLowerCase()}`} hint={periodName}>
          <div className="max-h-[296px] overflow-y-auto">
            <ShareBars rows={a.heads.map(([label, value]) => ({ label, value }))} color={colors.out} empty="No spending in this period" />
          </div>
        </Panel>
      </div>

      {/* Breakdowns from the parent (job, site / category, people …) */}
      {breakdowns.length > 0 && (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {breakdowns.map(b => {
            const m = new Map<string, number>();
            for (const r of rows) if (r.spent > 0) { const k = b.of(r); if (k) m.set(k, (m.get(k) ?? 0) + r.spent); }
            const list = [...m.entries()].sort((x, y) => y[1] - x[1]);
            const limit = b.limit ?? 8;
            const shown = list.slice(0, limit).map(([label, value]) => ({ label, value, sub: b.sub?.(label) }));
            const rest = list.slice(limit).reduce((t, [, v]) => t + v, 0);
            if (rest) shown.push({ label: `Other (${list.length - limit})`, value: rest, sub: undefined });
            return (
              <Panel key={b.title} title={b.title} hint={b.hint ?? periodName}>
                <ShareBars rows={shown} color={colors.out} empty={b.empty ?? 'No spending in this period'} />
              </Panel>
            );
          })}
        </div>
      )}

      {/* Patterns + detail */}
      <div className="grid gap-4 lg:grid-cols-3">
        <Panel title="By payment mode" hint="Received and spent per mode">
          <table className="w-full text-[11px]">
            <thead><tr className="bg-[#0f1318] text-[9px] uppercase tracking-wider text-[#5a6878]"><th className="px-3 py-2 text-left">Mode</th><th className="px-3 py-2 text-right">Received</th><th className="px-3 py-2 text-right">{spentLabel}</th><th className="px-3 py-2 text-right">Entries</th></tr></thead>
            <tbody className="divide-y divide-[#1a2028]">
              {a.modes.map(m => (
                <tr key={m.label}><td className="px-3 py-2 text-[#e2e8f0]">{m.label}</td><td className="px-3 py-2 text-right font-mono text-[#8899aa]">{inr(m.received)}</td><td className="px-3 py-2 text-right font-mono text-[#8899aa]">{inr(m.spent)}</td><td className="px-3 py-2 text-right text-[#8899aa]">{m.count}</td></tr>
              ))}
              {!a.modes.length && <tr><td colSpan={4} className="py-6 text-center text-[#5a6878]">No entries in this period</td></tr>}
            </tbody>
          </table>
        </Panel>
        <Panel title="Spending by weekday" hint="Which days cash goes out">
          <div className="h-[220px] p-3">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={a.weekday} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                {grid}
                <XAxis dataKey="label" {...axis} axisLine={{ stroke: '#252e3a' }} />
                {yAxis}
                <Tooltip content={<ChartTip />} cursor={{ fill: '#252e3a', fillOpacity: 0.35 }} />
                <Bar dataKey="spent" name={spentLabel} radius={[4, 4, 0, 0]} maxBarSize={28}
                  shape={(p: any) => <rect x={p.x} y={p.y} width={p.width} height={p.height} rx={3} fill={colors.out} fillOpacity={p.payload.spent === maxWeekday && maxWeekday ? 1 : 0.55} />} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Panel>
        <Panel title="Largest payments" hint={periodName}>
          <table className="w-full text-[11px]">
            <tbody className="divide-y divide-[#1a2028]">
              {a.biggest.map(r => (
                <tr key={r.id} className="hover:bg-[#141920]">
                  <td className="px-3 py-1.5">
                    <div className="max-w-[210px] truncate text-[#e2e8f0]" title={r.description}>{r.description || r.head}</div>
                    <div className="text-[10px] text-[#5a6878]">{day(r.date)} · {r.head || 'Uncategorised'}{r.book ? ` · ${r.book}` : ''}</div>
                  </td>
                  <td className="whitespace-nowrap px-3 py-1.5 text-right font-mono text-[#e2e8f0]">{inr(r.spent)}</td>
                </tr>
              ))}
              {!a.biggest.length && <tr><td className="py-6 text-center text-[#5a6878]">No payments in this period</td></tr>}
            </tbody>
          </table>
        </Panel>
      </div>

      {a.shortDays.length > 0 && (
        <Panel title="Days the cash went below zero" hint="Cash in hand at the end of the day" right={<span className="vc-badge bg-[#ff3d3d]/15 text-[#ff3d3d]">{a.shortDays.length}</span>}>
          <div className="flex flex-wrap gap-2 p-4">
            {a.shortDays.slice(0, 24).map(r => (
              <div key={`${r.book}|${r.id}`} className="flex items-center gap-2 rounded-lg border border-[#ff3d3d]/25 bg-[#ff3d3d]/5 px-2.5 py-1.5 text-[11px]">
                <AlertTriangle size={11} className="text-[#ff3d3d]" />
                <span className="font-mono text-[#e2e8f0]">{day(r.date)}</span>
                {r.book && <span className="text-[#5a6878]">{r.book}</span>}
                <span className="font-mono text-[#ff3d3d]">{inr(r.balance)}</span>
              </div>
            ))}
            {a.shortDays.length > 24 && <span className="self-center text-[11px] text-[#5a6878]">+{a.shortDays.length - 24} more</span>}
          </div>
        </Panel>
      )}
    </div>
  );
}
