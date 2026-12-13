/**
 * Field rules for the petty cash entry forms (HO and Site). Pure functions: the
 * screens run them as the user types, and the API applies the same limits before
 * saving. Each check returns the message to show under the field, or undefined when it passes.
 */

export type FieldErrors<F extends string = string> = Partial<Record<F, string>>

/** Largest amount accepted: 999,999,999.99 */
export const MAX_AMOUNT = 999_999_999.99

/** Length caps for free text on cash-book entries. */
export const TEXT_MAX = { description: 200, remarks: 500, reference: 50 } as const

export const maxMessage = (max: number) => `Must be at most ${max} characters`

/** Required, trimmed text with an optional length cap. */
export function checkText(value: unknown, opts: { required?: string; max?: number }): string | undefined {
  const v = String(value ?? '').trim()
  if (!v) return opts.required
  if (opts.max && v.length > opts.max) return maxMessage(opts.max)
  return undefined
}

/** A money amount: positive, at most 2 decimals, at most MAX_AMOUNT. */
export function checkAmount(value: unknown): string | undefined {
  const s = String(value ?? '').trim()
  if (!s) return 'Enter the amount'
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return 'Enter a plain number, such as 1500 or 1500.50'
  const n = Number(s)
  if (!(n > 0)) return 'Amount must be more than zero'
  if (n > MAX_AMOUNT) return 'Amount is too large'
  return undefined
}

/** A date (YYYY-MM-DD): present, sensible year, not in the future. */
export function checkDate(value: unknown): string | undefined {
  const s = String(value ?? '')
  if (!s) return 'Choose a date'
  const d = new Date(s)
  if (Number.isNaN(d.getTime())) return 'Enter a valid date'
  if (d.getFullYear() < 2000) return 'Date looks too far in the past'
  if (d.getTime() > Date.now() + 86_400_000) return 'Date cannot be in the future'
  return undefined
}

/** Drops the passes, keeping only the fields that failed. */
export function compact<F extends string>(checks: Record<F, string | undefined>): FieldErrors<F> {
  const out: FieldErrors<F> = {}
  for (const k of Object.keys(checks) as F[]) if (checks[k]) out[k] = checks[k]
  return out
}

/** The first failing field in display order, for focusing after a failed save. */
export function firstInvalid<F extends string>(errors: FieldErrors<F>, order: readonly F[]): F | undefined {
  return order.find(f => errors[f])
}
