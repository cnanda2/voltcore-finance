'use client';

import { Zap } from 'lucide-react';
import QuickEntry from './_quick-entry';

export default function QuickSalesEntry() {
  return (
    <div className="p-4">
      <div className="flex items-center gap-3 mb-5">
        <div className="w-9 h-9 bg-[#00e676]/10 rounded-xl flex items-center justify-center"><Zap size={18} className="text-[#00e676]" /></div>
        <div>
          <h2 className="text-[16px] font-bold text-[#e2e8f0]">Quick Sales Entry</h2>
          <p className="text-[11px] text-[#5a6878]">Direct sales voucher — creates an AR invoice and posts it to the GL, no Sales Order needed</p>
        </div>
      </div>
      <QuickEntry mode="sales" />
    </div>
  );
}
