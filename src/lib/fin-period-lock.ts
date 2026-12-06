// Transaction locking ("lock books up to a date").
//
// The lock date lives in the tenant's CompanySettings table. Enforcement is a
// Prisma query extension installed on every client in src/lib/db.ts, so every
// path that writes FinJournalEntry / FinJournalLine rows (manual journals,
// vouchers, AP/AR auto-posting, imports, approvals, reversals, cron jobs) is
// covered without each route having to remember to check.

export const LOCK_DATE_KEY = 'fin_lock_date'
export const LOCK_HISTORY_KEY = 'fin_lock_history'

export class PeriodLockedError extends Error {
  readonly status = 423
  constructor(message: string) {
    super(message)
    this.name = 'PeriodLockedError'
  }
}

export function isPeriodLockedError(e: unknown): e is PeriodLockedError {
  return e instanceof PeriodLockedError || (e as any)?.name === 'PeriodLockedError'
}

/** For route catch blocks: the lock message with HTTP 423, or null if `e` is something else. */
export function periodLockedBody(e: unknown): { body: { success: false; error: string }; status: number } | null {
  return isPeriodLockedError(e) ? { body: { success: false, error: e.message }, status: 423 } : null
}

export function toISODate(d: unknown): string | null {
  if (d === null || d === undefined || d === '') return null
  if (d instanceof Date) return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10)
  const s = String(d)
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10)
  const parsed = new Date(s)
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString().slice(0, 10)
}

export async function getLockDate(db: any): Promise<string | null> {
  const row = await db.companySettings.findUnique({ where: { key: LOCK_DATE_KEY } })
  return row?.value ? toISODate(row.value) : null
}

const fmt = (iso: string) => {
  const [y, m, d] = iso.split('-')
  return `${d}-${m}-${y}`
}

export function assertDateOpen(lockDate: string | null, date: unknown, what = 'Transactions') {
  if (!lockDate) return
  const iso = toISODate(date)
  if (iso && iso <= lockDate) {
    throw new PeriodLockedError(`${what} dated ${fmt(iso)} fall in a locked period — books are locked up to ${fmt(lockDate)}. Ask an approver to unlock the period in Finance › Transaction Locking.`)
  }
}

const WRITE_OPS = new Set(['create', 'createMany', 'createManyAndReturn', 'update', 'updateMany', 'updateManyAndReturn', 'upsert', 'delete', 'deleteMany'])

// Marking an entry Reversed is the audit-safe way to undo it (the reversing
// entry itself is dated today and is checked normally), so it stays allowed.
function isReversalMarker(data: any): boolean {
  if (!data || typeof data !== 'object') return false
  const keys = Object.keys(data).filter(k => k !== 'updatedAt')
  return keys.length === 1 && keys[0] === 'status' && data.status === 'Reversed'
}

async function guardEntry(base: any, operation: string, args: any) {
  const lock = await getLockDate(base)
  if (!lock) return
  const newDates: unknown[] = []
  if (operation === 'create') newDates.push(args.data?.entryDate)
  if (operation === 'createMany' || operation === 'createManyAndReturn') {
    for (const d of Array.isArray(args.data) ? args.data : [args.data]) newDates.push(d?.entryDate)
  }
  if (operation === 'update' || operation === 'updateMany' || operation === 'updateManyAndReturn') newDates.push(args.data?.entryDate)
  if (operation === 'upsert') newDates.push(args.create?.entryDate, args.update?.entryDate)
  for (const d of newDates) assertDateOpen(lock, d)

  const touchesExisting = ['update', 'updateMany', 'updateManyAndReturn', 'upsert', 'delete', 'deleteMany'].includes(operation)
  if (!touchesExisting) return
  if ((operation === 'update' || operation === 'updateMany') && isReversalMarker(args.data)) return
  const existing = await base.finJournalEntry.findMany({ where: args.where, select: { entryDate: true } })
  for (const e of existing) assertDateOpen(lock, e.entryDate, 'Journal entries')
}

async function guardLine(base: any, operation: string, args: any) {
  const lock = await getLockDate(base)
  if (!lock) return
  const entryIds = new Set<number>()
  const collect = (d: any) => {
    const id = d?.entryId ?? d?.entry?.connect?.id
    if (id !== undefined && id !== null) entryIds.add(Number(id))
  }
  if (operation === 'create') collect(args.data)
  if (operation === 'createMany' || operation === 'createManyAndReturn') (Array.isArray(args.data) ? args.data : [args.data]).forEach(collect)
  if (operation === 'upsert') collect(args.create)
  if (['update', 'updateMany', 'updateManyAndReturn', 'upsert', 'delete', 'deleteMany'].includes(operation)) {
    const lines = await base.finJournalLine.findMany({ where: args.where, select: { entryId: true } })
    lines.forEach((l: any) => entryIds.add(l.entryId))
  }
  if (!entryIds.size) return
  const entries = await base.finJournalEntry.findMany({ where: { id: { in: [...entryIds] } }, select: { entryDate: true } })
  for (const e of entries) assertDateOpen(lock, e.entryDate, 'Journal entries')
}

/** Wraps a PrismaClient so journal writes in a locked period throw PeriodLockedError. */
export function withPeriodLock<T extends { $extends: (...a: any[]) => any }>(client: T): T {
  return client.$extends({
    name: 'fin-period-lock',
    query: {
      finJournalEntry: {
        async $allOperations({ operation, args, query }: any) {
          if (WRITE_OPS.has(operation)) await guardEntry(client, operation, args)
          return query(args)
        },
      },
      finJournalLine: {
        async $allOperations({ operation, args, query }: any) {
          if (WRITE_OPS.has(operation)) await guardLine(client, operation, args)
          return query(args)
        },
      },
    },
  }) as unknown as T
}
