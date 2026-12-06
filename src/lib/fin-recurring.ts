// Recurring journals: raise a journal entry from a FinJournalTemplate on every
// due date of a FinRecurringJournal schedule. Driven by the "Run due now"
// button (/api/fin/recurring-journals/run) and /api/cron/fin-recurring.
//
// Each generated entry carries reference REC-<scheduleId>-<YYYY-MM-DD>, so a
// date is never generated twice even if two runs overlap.

import { nextPrefixedCode } from '@/lib/auto-number'
import { validateJournalDimensions } from '@/lib/fin-journal-dimensions'
import { toISODate } from '@/lib/fin-period-lock'

export const FREQUENCIES = ['Weekly', 'Monthly', 'Quarterly', 'Half-Yearly', 'Yearly'] as const
export type Frequency = typeof FREQUENCIES[number]

export interface TemplateLine { account: string; description?: string | null; debit: number; credit: number }

/** Parses and cleans the template's JSON lines. */
export function parseTemplateLines(raw: unknown): TemplateLine[] {
  if (!Array.isArray(raw)) return []
  return raw
    .map((l: any) => ({
      account: String(l?.account ?? '').trim(),
      description: l?.description ? String(l.description) : null,
      debit: Math.max(0, Number(l?.debit) || 0),
      credit: Math.max(0, Number(l?.credit) || 0),
    }))
    .filter(l => l.account)
}

export function templateTotals(lines: TemplateLine[]) {
  const debit = Math.round(lines.reduce((s, l) => s + l.debit, 0) * 100) / 100
  const credit = Math.round(lines.reduce((s, l) => s + l.credit, 0) * 100) / 100
  return { debit, credit, balanced: Math.abs(debit - credit) < 0.01 && debit > 0 }
}

/** Advances a UTC date by one period. Month-end dates stay at month end (31 Jan → 28/29 Feb → 31 Mar). */
export function advance(date: Date, frequency: string, anchorDay: number): Date {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()))
  if (frequency === 'Weekly') { d.setUTCDate(d.getUTCDate() + 7); return d }
  const months = frequency === 'Quarterly' ? 3 : frequency === 'Half-Yearly' ? 6 : frequency === 'Yearly' ? 12 : 1
  const y = d.getUTCFullYear(), m = d.getUTCMonth() + months
  const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate()
  return new Date(Date.UTC(y, m, Math.min(anchorDay, lastDay)))
}

export interface RunResult { created: { schedule: string; entryNo: string; date: string }[]; errors: { schedule: string; error: string }[] }

const MAX_CATCH_UP = 24 // per schedule per run, so a long-paused schedule can't flood the GL

export async function runDueRecurringJournals(db: any, opts: { scheduleId?: number; actor?: string } = {}): Promise<RunResult> {
  const today = new Date().toISOString().slice(0, 10)
  const result: RunResult = { created: [], errors: [] }
  const schedules = await db.finRecurringJournal.findMany({
    where: {
      status: 'Active',
      nextRunDate: { lte: new Date(`${today}T00:00:00Z`) },
      ...(opts.scheduleId ? { id: opts.scheduleId } : {}),
    },
    include: { template: true },
    orderBy: { nextRunDate: 'asc' },
  })

  for (const s of schedules) {
    const anchorDay = new Date(s.startDate).getUTCDate()
    let next = new Date(s.nextRunDate)
    let runCount = s.runCount
    let lastEntryNo = s.lastEntryNo
    let status = s.status
    let lastError: string | null = null

    for (let i = 0; i < MAX_CATCH_UP; i++) {
      const dueISO = toISODate(next)!
      if (dueISO > today) break
      if (s.endDate && dueISO > toISODate(s.endDate)!) { status = 'Completed'; break }
      try {
        const entryNo = await generateOne(db, s, dueISO)
        if (entryNo) {
          result.created.push({ schedule: s.name, entryNo, date: dueISO })
          lastEntryNo = entryNo
          runCount++
        }
        next = advance(next, s.frequency, anchorDay)
      } catch (e: any) {
        lastError = e?.message || 'Generation failed'
        result.errors.push({ schedule: s.name, error: lastError! })
        break
      }
    }
    if (status === 'Active' && s.endDate && toISODate(next)! > toISODate(s.endDate)!) status = 'Completed'

    await db.finRecurringJournal.update({
      where: { id: s.id },
      data: { nextRunDate: next, runCount, lastEntryNo, status, lastError, lastRunAt: new Date() },
    })
  }
  return result
}

async function generateOne(db: any, s: any, dueISO: string): Promise<string | null> {
  const reference = `REC-${s.id}-${dueISO}`
  const already = await db.finJournalEntry.findFirst({ where: { reference }, select: { entryNo: true } })
  if (already) return null

  const tpl = s.template
  if (!tpl?.isActive) throw new Error(`Template "${tpl?.name ?? s.templateId}" is inactive`)
  const lines = parseTemplateLines(tpl.lines)
  const totals = templateTotals(lines)
  if (!totals.balanced) throw new Error(`Template "${tpl.name}" is not balanced (Dr ${totals.debit} / Cr ${totals.credit}) — fill in amounts on the template`)

  const dims = await validateJournalDimensions(db, { siteId: s.siteId, jobCode: s.jobCode, poNo: s.poNo })
  if ('error' in dims) throw new Error(dims.error)

  const resolved: Record<string, unknown>[] = []
  for (const l of lines) {
    const account = await db.finAccount.findUnique({ where: { accountCode: l.account } })
    if (!account) throw new Error(`Account ${l.account} on template "${tpl.name}" no longer exists`)
    if (!account.isActive) throw new Error(`Account ${l.account} (${account.name}) is inactive`)
    resolved.push({
      accountId: account.id,
      description: l.description || tpl.narration || s.name,
      debit: l.debit,
      credit: l.credit,
      costCenter: dims.costCenter,
      jobCode: dims.jobCode,
      siteCode: dims.site.siteCode,
      department: dims.department,
      projectManager: dims.projectManager,
    })
  }

  const year = Number(dueISO.slice(0, 4))
  const pending = s.generateAs === 'Pending'
  for (let attempt = 0; attempt < 3; attempt++) {
    const entryNo = await nextPrefixedCode(db, 'finJournalEntry', 'entryNo', `JE-REC/${year}/`, 4)
    try {
      const entry = await db.finJournalEntry.create({
        data: {
          entryNo,
          entryDate: new Date(`${dueISO}T00:00:00Z`),
          reference,
          description: `${tpl.narration || tpl.name} — recurring "${s.name}" for ${dueISO}`,
          siteId: dims.site.id,
          finSiteId: dims.site.id,
          jobCode: dims.jobCode,
          poNo: dims.poNo,
          voucherType: tpl.voucherType || 'Journal',
          status: pending ? 'Pending' : 'Draft',
          submittedBy: pending ? s.createdBy : null,
          submittedAt: pending ? new Date() : null,
          createdBy: s.createdBy,
          totalDebit: totals.debit,
          totalCredit: totals.credit,
          lines: { create: resolved },
        },
      })
      if (pending) {
        await db.finApprovalLog.create({
          data: { entityType: 'FinJournalEntry', entityId: String(entry.id), status: 'Pending', action: 'Submit', makerId: s.createdBy || null, comments: `Auto-submitted by recurring journal "${s.name}"`, finJournalEntryId: entry.id },
        })
      }
      return entryNo
    } catch (err: any) {
      if (err?.code !== 'P2002') throw err
    }
  }
  throw new Error('Could not allocate a journal number — try again')
}
