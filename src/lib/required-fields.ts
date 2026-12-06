/**
 * Returns a user-facing "<label> is required" message for the first required
 * field that is missing / blank in `data`, or null when all are present.
 * Lets routes answer 400 with a clear message instead of letting Prisma fail
 * with an opaque 500.
 *
 *   const missing = requiredMissing(body, { customerId: 'customer', quotationDate: 'quotation date' })
 *   if (missing) return NextResponse.json({ success: false, error: missing }, { status: 400 })
 */
export function requiredMissing(data: Record<string, unknown>, fields: Record<string, string>): string | null {
  const blank = Object.entries(fields).filter(([key]) => {
    const v = data?.[key]
    return v === undefined || v === null || (typeof v === 'string' && v.trim() === '')
  })
  if (!blank.length) return null
  const labels = blank.map(([, label]) => label)
  const text = labels.length === 1 ? labels[0] : `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}`
  return `${text.charAt(0).toUpperCase()}${text.slice(1)} ${labels.length === 1 ? 'is' : 'are'} required`
}
