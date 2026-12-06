import { NextRequest, NextResponse } from 'next/server'
import { getDbForRequest } from '@/lib/db'
import { assertPermission } from '@/lib/fin-rbac'
import { parseTemplateLines, templateTotals } from '@/lib/fin-recurring'

export const dynamic = 'force-dynamic'

const VOUCHER_TYPES = ['Journal', 'Payment', 'Receipt', 'Contra']
const actorOf = (request: NextRequest, body?: { actor?: string }) => body?.actor || request.headers.get('x-actor-email') || ''

async function validate(pdb: any, body: any, selfId?: number) {
  const name = String(body.name ?? '').trim().replace(/\s+/g, ' ')
  if (!name) return { error: 'Template name is required' } as const
  if (name.length > 100) return { error: 'Template name must be 100 characters or fewer' } as const
  const clash = await pdb.finJournalTemplate.findFirst({ where: { name: { equals: name, mode: 'insensitive' } } })
  if (clash && clash.id !== selfId) return { error: `A template named "${clash.name}" already exists` } as const
  const voucherType = VOUCHER_TYPES.includes(body.voucherType) ? body.voucherType : 'Journal'
  const lines = parseTemplateLines(body.lines)
  if (lines.length < 2) return { error: 'A template needs at least two lines with an account' } as const
  if (lines.some(l => l.debit > 0 && l.credit > 0)) return { error: 'A line cannot have both a debit and a credit' } as const
  const codes = [...new Set(lines.map(l => l.account))]
  const found = await pdb.finAccount.findMany({ where: { accountCode: { in: codes } }, select: { accountCode: true } })
  const missing = codes.filter(c => !found.some((f: any) => f.accountCode === c))
  if (missing.length) return { error: `Unknown account code(s): ${missing.join(', ')}` } as const
  const totals = templateTotals(lines)
  if ((totals.debit > 0 || totals.credit > 0) && Math.abs(totals.debit - totals.credit) >= 0.01) {
    return { error: `Amounts are unbalanced (Dr ${totals.debit} / Cr ${totals.credit}). Leave all amounts blank or make them balance.` } as const
  }
  return { name, voucherType, lines, narration: String(body.narration ?? '').trim() || null } as const
}

export async function GET(request: NextRequest) {
  try {
    const pdb = getDbForRequest(request)
    const rows = await pdb.finJournalTemplate.findMany({
      orderBy: { name: 'asc' },
      include: { _count: { select: { recurring: true } } },
    })
    return NextResponse.json({
      success: true,
      data: rows.map(r => {
        const lines = parseTemplateLines(r.lines)
        return { ...r, lines, totals: templateTotals(lines), recurringCount: r._count.recurring, _count: undefined }
      }),
    })
  } catch (error) {
    console.error('Error fetching journal templates:', error)
    return NextResponse.json({ success: false, error: 'Failed to fetch journal templates' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json()
    const pdb = getDbForRequest(request)
    const denied = await assertPermission(pdb, actorOf(request, body), 'GL_CREATE', { request, module: 'GL' })
    if (!denied.allowed) return NextResponse.json({ success: false, error: denied.reason || 'Not allowed to create templates' }, { status: 403 })
    const v = await validate(pdb, body)
    if ('error' in v) return NextResponse.json({ success: false, error: v.error }, { status: 400 })
    const record = await pdb.finJournalTemplate.create({
      data: { name: v.name, voucherType: v.voucherType, narration: v.narration, lines: v.lines as any, createdBy: actorOf(request, body) || null },
    })
    return NextResponse.json({ success: true, data: record }, { status: 201 })
  } catch (error) {
    console.error('Error creating journal template:', error)
    return NextResponse.json({ success: false, error: 'Failed to create template' }, { status: 500 })
  }
}

export async function PUT(request: NextRequest) {
  try {
    const body = await request.json()
    const id = Number(body.id)
    if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ success: false, error: 'id is required' }, { status: 400 })
    const pdb = getDbForRequest(request)
    const denied = await assertPermission(pdb, actorOf(request, body), 'GL_EDIT', { request, module: 'GL', entityId: `template-${id}` })
    if (!denied.allowed) return NextResponse.json({ success: false, error: denied.reason || 'Not allowed to edit templates' }, { status: 403 })
    const existing = await pdb.finJournalTemplate.findUnique({ where: { id } })
    if (!existing) return NextResponse.json({ success: false, error: 'Template not found' }, { status: 404 })
    if (typeof body.isActive === 'boolean' && body.lines === undefined) {
      const record = await pdb.finJournalTemplate.update({ where: { id }, data: { isActive: body.isActive } })
      return NextResponse.json({ success: true, data: record })
    }
    const v = await validate(pdb, body, id)
    if ('error' in v) return NextResponse.json({ success: false, error: v.error }, { status: 400 })
    const record = await pdb.finJournalTemplate.update({
      where: { id },
      data: { name: v.name, voucherType: v.voucherType, narration: v.narration, lines: v.lines as any, ...(typeof body.isActive === 'boolean' ? { isActive: body.isActive } : {}) },
    })
    return NextResponse.json({ success: true, data: record })
  } catch (error) {
    console.error('Error updating journal template:', error)
    return NextResponse.json({ success: false, error: 'Failed to update template' }, { status: 500 })
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const id = Number(new URL(request.url).searchParams.get('id'))
    if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ success: false, error: 'id is required' }, { status: 400 })
    const pdb = getDbForRequest(request)
    const denied = await assertPermission(pdb, actorOf(request), 'GL_DELETE', { request, module: 'GL', entityId: `template-${id}` })
    if (!denied.allowed) return NextResponse.json({ success: false, error: denied.reason || 'Not allowed to delete templates' }, { status: 403 })
    const inUse = await pdb.finRecurringJournal.count({ where: { templateId: id } })
    if (inUse) return NextResponse.json({ success: false, error: `Used by ${inUse} recurring journal(s) — delete or re-point them first, or mark the template inactive` }, { status: 409 })
    await pdb.finJournalTemplate.delete({ where: { id } })
    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('Error deleting journal template:', error)
    return NextResponse.json({ success: false, error: 'Failed to delete template' }, { status: 500 })
  }
}
