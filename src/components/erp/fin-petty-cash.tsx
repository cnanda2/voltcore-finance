'use client';

import { Wallet } from 'lucide-react';
import { useERPStore, MODULE_CONFIG } from '@/store/erp-store';

export default function FinPettyCash() {
  const activeModule = useERPStore((s) => s.activeModule);
  const config = MODULE_CONFIG[activeModule];
  const title = config?.title || 'Petty Cash';
  const breadcrumb = config?.breadcrumb || 'Finance › Petty Cash';

  return (
    <div className="p-6 space-y-4">
      <div className="flex items-center gap-3">
        <div className="w-9 h-9 bg-[#f5a623]/10 rounded-xl flex items-center justify-center">
          <Wallet size={18} className="text-[#f5a623]" />
        </div>
        <div>
          <h2 className="text-[16px] font-bold text-[#e2e8f0]">{title}</h2>
          <p className="text-[11px] text-[#5a6878]">{breadcrumb}</p>
        </div>
      </div>

      <div className="vc-panel">
        <div className="flex min-h-[360px] w-full items-center justify-center text-[12px] text-[#5a6878]">
          Blank module — nothing here yet.
        </div>
      </div>
    </div>
  );
}