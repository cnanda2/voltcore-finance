import { NextRequest, NextResponse } from 'next/server'
import { getDbForRequest } from '@/lib/db'
import { assertPermission } from '@/lib/fin-rbac'
import { validateJournalDimensions } from '@/lib/fin-journal-dimensions'
import { FREQUENCIES, parseTemplateLines, templateTotals } from '@/lib/fin-recurring'
import { toISODate } from '@/lib/fin-period-lock'

export const dynamic = 'force-dynamic'

const actorOf = (request: NextRequest, body?: { actor?: string }) => body?.actor || request.headers.get('x-actor-email') || ''
const utc = (iso: string) => new Date(`${iso}T00:00:00Z`)

export async function GET(request: NextRequest) {
  try {
    const pdb = getDbForRequest(request)
    const rows = await pdb.finRecurringJournal.findMany({
      include: { template: { select: { id: true, name: true, voucherType: true, lines: true, isActive: true } } },
      orderBy: [{ status: 'asc' }, { nextRunDate: 'asc' }],
    })
    const siteIds = [...new Set(rows.map(r => r.siteId))]
    const sites = siteIds.length ? await pdb.finSite.findMany({ where: { id: { in: siteIds } }, select: { id: true, siteCode: true, name: true } }) : []
    const siteOf = new Map(sites.map(s => [s.id, s]))
    return NextResponse.json({
      success: true,
      data: rows.map(r => ({
        ...r,
        site: siteOf.get(r.siteId) || null,
        amount: templateTotals(parseTemplateLines(r.template.lines)).debit,
        template: { id: r.template.id, name: r.template.name, voucherType: r.template.voucherType, isActive: r.template.isActive },
      })),
    })
  } catch (error) {
    console.error('Error fetching recurring journals:', error)
    return NextResponse.json({ success: false, error: 'Failed to fetch recurring journals' }, { status: 500 })
  }
}

async function validate(pdb: any, body: any, selfId?: number) {
  const name = String(body.name ?? '').trim().replace(/\s+/g, ' ')
  if (!name) return { error: 'Name is required' } as const
  const clash = await pdb.finRecurringJournal.findFirst({ where: { name: { equals: name, mode: 'insensitive' } } })
  if (clash && clash.id !== selfId) return { error: `A recurring journal named "${clash.name}" already exists` } as const
  if (!FREQUENCIES.includes(body.frequency)) return { error: `Frequency must be one of: ${FREQUENCIES.join(', ')}` } as const
  const startDate = toISODate(body.startDate)
  if (!startDate) return { error: 'Start date is required' } as const
  const endDate = body.endDate ? toISODate(body.endDate) : null
  if (body.endDate && !endDate) return { error: 'Invalid end date' } as const
  if (endDate && endDate < startDate) return { error: 'End date cannot be before the start date' } as const
  const template = await pdb.finJournalTemplate.findUnique({ where: { id: Number(body.templateId) } })
  if (!template) return { error: 'Select a journal template' } as const
  if (!template.isActive) return { error: `Template "${template.name}" is inactive` } as const
  const totals = templateTotals(parseTemplateLines(template.lines))
  if (!totals.balanced) return { error: `Template "${template.name}" has no balanced amounts — recurring journals need fixed amounts on the template` } as const
  const dims = await validateJournalDimensions(pdb, { siteId: body.siteId, jobCode: body.jobCode, poNo: body.poNo || 'NA' })
  if ('error' in dims) return { error: dims.error } as const
  return {
    name, frequency: body.frequency as string, startDate, endDate, templateId: template.id,
    siteId: dims.site.id, jobCode: dims.jobCode, poNo: dims.poNo,
    generateAs: body.generateAs === 'Draft' ? 'Draft' : 'Pending',
  } as const
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json()
    const pdb = getDbForRequest(request)
    const actor = actorOf(request, body)
    const denied = await assertPermission(pdb, actor, 'GL_CREATE', { request, module: 'GL' })
    if (!denied.allowed) return NextResponse.json({ success: false, error: denied.reason || 'Not allowed to create recurring journals' }, { status: 403 })
    const v = await validate(pdb, body)
    if ('error' in v) return NextResponse.json({ success: false, error: v.error }, { status: 400 })
    const record = await pdb.finRecurringJournal.create({
      data: {
        name: v.name, templateId: v.templateId, siteId: v.siteId, jobCode: v.jobCode, poNo: v.poNo,
        frequency: v.frequency, startDate: utc(v.startDate), endDate: v.endDate ? utc(v.endDate) : null,
        nextRunDate: utc(v.startDate), generateAs: v.generateAs, createdBy: actor || null,
      },
    })
    return NextResponse.json({ success: true, data: record }, { status: 201 })
  } catch (error) {
    console.error('Error creating recurring journal:', error)
    return NextResponse.json({ success: false, error: 'Failed to create recurring journal' }, { status: 500 })
  }
}

// PUT { id, action: 'pause' | 'resume' } or a full edit (name, templateId, …).
export async function PUT(request: NextRequest) {
  try {
    const body = await request.json()
    const id = Number(body.id)
    if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ success: false, error: 'id is required' }, { status: 400 })
    const pdb = getDbForRequest(request)
    const denied = await assertPermission(pdb, actorOf(request, body), 'GL_EDIT', { request, module: 'GL', entityId: `recurring-${id}` })
    if (!denied.allowed) return NextResponse.json({ success: false, error: denied.reason || 'Not allowed to edit recurring journals' }, { status: 403 })
    const existing = await pdb.finRecurringJournal.findUnique({ where: { id } })
    if (!existing) return NextResponse.json({ success: false, error: 'Recurring journal not found' }, { status: 404 })

    if (body.action === 'pause' || body.action === 'resume') {
      if (existing.status === 'Completed') return NextResponse.json({ success: false, error: 'This schedule has completed — edit its end date to extend it' }, { status: 400 })
      const record = await pdb.finRecurringJournal.update({ where: { id }, data: { status: body.action === 'pause' ? 'Paused' : 'Active' } })
      return NextResponse.json({ success: true, data: record })
    }

    const v = await validate(pdb, body, id)
    if ('error' in v) return NextResponse.json({ success: false, error: v.error }, { status: 400 })
    // Before the first run the next date follows the start date; afterwards it is kept.
    const nextRunDate = existing.runCount === 0 ? utc(v.startDate) : existing.nextRunDate
    const stillDue = !v.endDate || toISODate(nextRunDate)! <= v.endDate
    const record = await pdb.finRecurringJournal.update({
      where: { id },
      data: {
        name: v.name, templateId: v.templateId, siteId: v.siteId, jobCode: v.jobCode, poNo: v.poNo,
        frequency: v.frequency, startDate: utc(v.startDate), endDate: v.endDate ? utc(v.endDate) : null,
        nextRunDate, generateAs: v.generateAs,
        status: existing.status === 'Completed' && stillDue ? 'Active' : (!stillDue ? 'Completed' : existing.status),
      },
    })
    return NextResponse.json({ success: true, data: record })
  } catch (error) {
    console.error('Error updating recurring journal:', error)
    return NextResponse.json({ success: false, error: 'Failed to update recurring journal' }, { status: 500 })
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const id = Number(new URL(request.url).searchParams.get('id'))
    if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ success: false, error: 'id is required' }, { status: 400 })
    const pdb = getDbForRequest(request)
    const denied = await assertPermission(pdb, actorOf(request), 'GL_DELETE', { request, module: 'GL', entityId: `recurring-${id}` })
    if (!denied.allowed) return NextResponse.json({ success: false, error: denied.reason || 'Not allowed to delete recurring journals' }, { status: 403 })
    // Journals already generated stay in the GL; only the schedule is removed.
    await pdb.finRecurringJournal.delete({ where: { id } })
    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('Error deleting recurring journal:', error)
    return NextResponse.json({ success: false, error: 'Failed to delete recurring journal' }, { status: 500 })
  }
}
