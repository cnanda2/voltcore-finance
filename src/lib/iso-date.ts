/** Normalise a date-ish value to YYYY-MM-DD, or null when blank/invalid. */
export function toISODate(d: unknown): string | null {
  if (d === null || d === undefined || d === '') return null
  if (d instanceof Date) return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10)
  const s = String(d)
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10)
  const parsed = new Date(s)
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString().slice(0, 10)
}
