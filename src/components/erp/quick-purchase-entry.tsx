'use client';

import { ShoppingBasket } from 'lucide-react';
import QuickEntry from './_quick-entry';

export default function QuickPurchaseEntry() {
  return (
    <div className="p-4">
      <div className="flex items-center gap-3 mb-5">
        <div className="w-9 h-9 bg-[#ff7a45]/10 rounded-xl flex items-center justify-center"><ShoppingBasket size={18} className="text-[#ff7a45]" /></div>
        <div>
          <h2 className="text-[16px] font-bold text-[#e2e8f0]">Quick Purchase Entry</h2>
          <p className="text-[11px] text-[#5a6878]">Direct purchase voucher — creates an AP bill and posts it to the GL, no PR / PO needed</p>
        </div>
      </div>
      <QuickEntry mode="purchase" />
    </div>
  );
}
