// Fixed-asset depreciation (FinAsset / FinAssetDepreciation).
//
// Convention: a full month's depreciation is charged for the month the asset
// is acquired and for every month after, until book value reaches salvage.
//   Straight Line:   (cost − salvage) / (useful life × 12) per month
//   Double Declining: book value × (2 / useful life) / 12 per month, never below salvage

const r2 = (v: number) => Math.round(v * 100) / 100

export const periodEnd = (period: string) => {
  const [y, m] = period.split('-').map(Number)
  return new Date(Date.UTC(y, m, 0))
}

export function accumulatedOf(asset: { openingAccumulated?: number | null; depreciationLines?: { amount: number }[] }) {
  return r2((asset.openingAccumulated || 0) + (asset.depreciationLines || []).reduce((s, l) => s + l.amount, 0))
}

export function monthlyCharge(asset: { cost: number; salvageValue: number; usefulLife: number; depreciationMethod: string }, accumulated: number): number {
  const depreciable = asset.cost - asset.salvageValue
  const remaining = depreciable - accumulated
  if (remaining <= 0.005 || asset.usefulLife <= 0) return 0
  const raw = asset.depreciationMethod === 'Double Declining'
    ? (asset.cost - accumulated) * (2 / asset.usefulLife) / 12
    : depreciable / (asset.usefulLife * 12)
  return r2(Math.min(raw, remaining))
}

export interface DepreciationPreviewRow {
  assetId: number; assetCode: string; name: string; siteId: number | null
  amount: number; accumulatedBefore: number; bookValueAfter: number; skipped?: string
}

/** What a depreciation run for `period` (YYYY-MM) would charge, asset by asset. */
export function previewDepreciation(assets: any[], period: string): DepreciationPreviewRow[] {
  const end = periodEnd(period)
  return assets.map(a => {
    const accumulatedBefore = accumulatedOf(a)
    const base = { assetId: a.id, assetCode: a.assetCode, name: a.name, siteId: a.siteId ?? null, accumulatedBefore }
    const latest = (a.depreciationLines || []).map((l: any) => l.period).sort().pop()
    if (a.status !== 'Active') return { ...base, amount: 0, bookValueAfter: r2(a.cost - accumulatedBefore), skipped: `Status is ${a.status}` }
    if (new Date(a.acquisitionDate) > end) return { ...base, amount: 0, bookValueAfter: r2(a.cost - accumulatedBefore), skipped: 'Acquired after this period' }
    if (latest && latest >= period) return { ...base, amount: 0, bookValueAfter: r2(a.cost - accumulatedBefore), skipped: latest === period ? 'Already depreciated for this period' : `Already depreciated up to ${latest}` }
    const amount = monthlyCharge(a, accumulatedBefore)
    return { ...base, amount, bookValueAfter: r2(a.cost - accumulatedBefore - amount), ...(amount === 0 ? { skipped: 'Fully depreciated' } : {}) }
  })
}
