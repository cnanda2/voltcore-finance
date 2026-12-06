'use client';

import { useState } from 'react';
import { Scale, FileBarChart, CheckCircle2, Landmark } from 'lucide-react';
import Taxation from './taxation';
import GstReturns from './gst-returns';
import GstPayments from './gst-payments';

type GstTab = 'tracking' | 'returns' | 'filing' | 'payments';

const TABS: { id: GstTab; label: string; icon: typeof Scale }[] = [
  { id: 'tracking', label: 'GST Tracking', icon: Scale },
  { id: 'returns', label: 'GST Returns', icon: FileBarChart },
  { id: 'filing', label: 'GST Filing', icon: CheckCircle2 },
  { id: 'payments', label: 'GST Payments', icon: Landmark },
];

export default function GstCompliance() {
  const [tab, setTab] = useState<GstTab>('tracking');

  return (
    <div className="p-4 space-y-4">
      <div className="flex items-center gap-1.5 flex-wrap border-b border-[#252e3a] pb-3">
        {TABS.map(t => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11px] font-semibold transition-colors ${tab === t.id ? 'bg-[#f5a623]/15 text-[#f5a623] border border-[#f5a623]/30' : 'text-[#8899aa] border border-transparent hover:bg-[#141920] hover:text-[#e2e8f0]'}`}
          >
            <t.icon size={13} /> {t.label}
          </button>
        ))}
      </div>

      {tab === 'tracking' && <Taxation />}
      {tab === 'returns' && <GstReturns initialTab="gstr1" />}
      {tab === 'filing' && <GstReturns initialTab="summary" />}
      {tab === 'payments' && <GstPayments />}
    </div>
  );
}
