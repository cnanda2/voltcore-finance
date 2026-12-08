'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useERPStore } from '@/store/erp-store';

export const ADMIN_ONLY = 'Only an Admin can create, change or approve purchase orders';

/** Mirrors the server rule (the API enforces it); used to hide PO actions. */
export function useIsAdmin(): boolean {
  return useERPStore(s => s.userRole !== 'demo');
}

export interface ApprovedTaxCode { id: number; code: string; description: string; rate: number }

/** Approved GST codes — the only source of tax on a purchase order. Loaded for Admins. */
export function useApprovedTaxCodes(): ApprovedTaxCode[] {
  const isAdmin = useIsAdmin();
  const [codes, setCodes] = useState<ApprovedTaxCode[]>([]);
  useEffect(() => {
    if (!isAdmin) return;
    fetch('/api/fin/tax-codes')
      .then(r => r.json())
      .then(j => {
        if (!j.success) { toast.error(j.error || 'Failed to load tax codes'); return; }
        setCodes((j.data || [])
          .filter((c: { status: string }) => c.status === 'Approved')
          .map((c: { id: number; code: string; description: string; cgstRate: number; sgstRate: number; igstRate: number; cessRate: number }) => ({
            id: c.id, code: c.code, description: c.description, rate: c.cgstRate + c.sgstRate + c.igstRate + c.cessRate,
          })));
      })
      .catch(() => toast.error('Failed to load tax codes'));
  }, [isAdmin]);
  return codes;
}
