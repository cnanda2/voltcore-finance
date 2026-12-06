import { NextRequest, NextResponse } from 'next/server'
import { getDbForRequest } from '@/lib/db'
import { assertPermission } from '@/lib/fin-rbac'
import { nextPrefixedCode } from '@/lib/auto-number'
import { validateJournalDimensions } from '@/lib/fin-journal-dimensions'
import { periodLockedBody } from '@/lib/fin-period-lock'

export const dynamic = 'force-dynamic'

const INCLUDE = { lines: { include: { account: true } } }

// Flattens a FinJournalEntry + its FinJournalLine[] into one flat row per
// line — the shape journal-entries.tsx / create-journal-entry.tsx already
// expect (each line shares the parent entry's header fields), so migrating
// off the legacy flat `JournalEntry` model requires no UI changes.
function flatten(entry: any) {
  return entry.lines.map((line: any) => ({
    id: line.id,
    entryId: entry.id,
    entryNo: entry.entryNo,
    date: entry.entryDate,
    siteId: entry.siteId,
    jobCode: entry.jobCode,
    poNo: entry.poNo,
    costCenter: entry.costCenter,
    department: entry.department,
    projectManager: entry.projectManager,
    voucherType: entry.voucherType,
    status: entry.status,
    submittedBy: entry.submittedBy,
    submittedAt: entry.submittedAt,
    approvedBy: entry.approvedBy,
    approvedAt: entry.approvedAt,
    rejectionReason: entry.rejectionReason,
    attachmentPath: entry.attachmentPath,
    account: line.account?.accountCode ?? '',
    accountName: line.account?.name ?? null,
    debit: line.debit,
    credit: line.credit,
    description: line.description ?? entry.description,
    reference: entry.reference,
  }))
}

export async function GET(request: NextRequest) {
  try {
    const pdb = getDbForRequest(request)
    const { searchParams } = new URL(request.url)
    const entryNo = searchParams.get('entryNo')

    const entries = entryNo
      ? await pdb.finJournalEntry.findMany({ where: { entryNo }, include: INCLUDE, orderBy: { id: 'asc' } })
      : await pdb.finJournalEntry.findMany({ include: INCLUDE, orderBy: { entryDate: 'desc' } })

    const records = entries.flatMap(flatten)
    return NextResponse.json({ success: true, data: records })
  } catch (error) {
    const locked = periodLockedBody(error)
    if (locked) return NextResponse.json(locked.body, { status: locked.status })
    console.error('Error fetching journal entries:', error)
    return NextResponse.json({ success: false, error: 'Failed to fetch data' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json()
    const pdb = getDbForRequest(request)

    if (!body.lines || !Array.isArray(body.lines) || body.lines.length === 0) {
      return NextResponse.json({ success: false, error: 'At least one line is required' }, { status: 400 })
    }
    const dimensions = await validateJournalDimensions(pdb, body)
    if ('error' in dimensions) return NextResponse.json({ success: false, error: dimensions.error }, { status: 400 })
    const site = dimensions.site
    const denied = await assertPermission(pdb, body.actor || '', 'GL_CREATE', { request, module: 'GL', siteCode: site.siteCode })
    if (!denied.allowed) return NextResponse.json({ success: false, error: denied.reason || 'Not allowed to create journal entries' }, { status: 403 })

    // Resolve each line's account CODE to a real FinAccount id — this is
    // the whole point of the migration off the legacy flat model, where
    // `account` was just a free string with no referential integrity.
    const resolvedLines: { accountId: number; description: string | null; debit: number; credit: number; costCenter: string | null; jobCode: string | null; siteCode: string | null; department: string | null; projectManager: string | null }[] = []
    for (const line of body.lines) {
      if (!line.account) continue
      const account = await pdb.finAccount.findUnique({ where: { accountCode: line.account } })
      if (!account) {
        return NextResponse.json({ success: false, error: `Unknown account code: ${line.account}` }, { status: 400 })
      }
      resolvedLines.push({
        accountId: account.id,
        description: line.description || body.description || null,
        debit: Number(line.debit) || 0,
        credit: Number(line.credit) || 0,
        costCenter: dimensions.costCenter,
        jobCode: dimensions.jobCode,
        siteCode: dimensions.site.siteCode,
        department: dimensions.department,
        projectManager: dimensions.projectManager,
      })
    }
    if (resolvedLines.length === 0) {
      return NextResponse.json({ success: false, error: 'At least one line with an account is required' }, { status: 400 })
    }

    const totalDebit = resolvedLines.reduce((s, l) => s + l.debit, 0)
    const totalCredit = resolvedLines.reduce((s, l) => s + l.credit, 0)
    if (Math.abs(totalDebit - totalCredit) > 0.01) {
      return NextResponse.json({ success: false, error: `Entry is unbalanced: total debit ${totalDebit} does not equal total credit ${totalCredit}` }, { status: 400 })
    }

    let entryNo = body.entryNo
    if (!entryNo) {
      const year = new Date(body.date || Date.now()).getFullYear()
      entryNo = await nextPrefixedCode(pdb, 'finJournalEntry', 'entryNo', `JE/${year}/`, 4)
    }

    const entry = await pdb.finJournalEntry.create({
      data: {
        entryNo,
        entryDate: new Date(body.date),
        reference: body.reference || null,
        description: body.description || null,
        siteId: site.id,
        finSiteId: site.id,
        jobCode: dimensions.jobCode,
        poNo: dimensions.poNo,
        costCenter: dimensions.costCenter,
        department: dimensions.department,
        projectManager: dimensions.projectManager,
        voucherType: body.voucherType || 'Journal',
        status: 'Draft',
        attachmentPath: body.attachmentPath || null,
        totalDebit,
        totalCredit,
        lines: { create: resolvedLines },
      },
      include: INCLUDE,
    })

    return NextResponse.json({ success: true, data: flatten(entry) }, { status: 201 })
  } catch (error) {
    const locked = periodLockedBody(error)
    if (locked) return NextResponse.json(locked.body, { status: locked.status })
    console.error('Error creating journal entry:', error)
    return NextResponse.json({ success: false, error: 'Failed to create record' }, { status: 500 })
  }
}

const EDITABLE_STATUSES = ['Draft', 'Rejected']

export async function PUT(request: NextRequest) {
  try {
    const body = await request.json()
    const { id, ...data } = body
    if (!id) return NextResponse.json({ success: false, error: 'id is required' }, { status: 400 })
    const pdb = getDbForRequest(request)
    const existing = await pdb.finJournalEntry.findUnique({
      where: { id: Number(id) },
      select: { status: true, siteId: true, jobCode: true, poNo: true, costCenter: true, department: true, projectManager: true },
    })
    if (!existing) return NextResponse.json({ success: false, error: 'Entry not found' }, { status: 404 })
    // Only unsubmitted work may change: a Pending entry is under review and a
    // Posted / Reversed one is already in the books (correct it by reversal).
    if (!EDITABLE_STATUSES.includes(existing.status)) {
      return NextResponse.json({ success: false, error: `Cannot edit a ${existing.status} journal entry — only Draft or Rejected entries can be changed` }, { status: 409 })
    }
    const { status: _status, ...existingDims } = existing
    const dimensions = await validateJournalDimensions(pdb, { ...existingDims, ...data })
    if ('error' in dimensions) return NextResponse.json({ success: false, error: dimensions.error }, { status: 400 })
    const denied = await assertPermission(pdb, body.actor || '', 'GL_EDIT', { request, module: 'GL', entityId: String(id), siteCode: dimensions.site.siteCode })
    if (!denied.allowed) return NextResponse.json({ success: false, error: denied.reason || 'Not allowed to edit journal entries' }, { status: 403 })

    // This PUT only handles header-level edits (description, reference,
    // costing tags) on a single entry — line-level edits go through the
    // batch endpoint (delete-and-recreate), same as before the migration.
    const updateData: any = {}
    if (data.description !== undefined) updateData.description = data.description
    if (data.reference !== undefined) updateData.reference = data.reference
    updateData.siteId = dimensions.site.id
    updateData.finSiteId = dimensions.site.id
    updateData.jobCode = dimensions.jobCode
    updateData.poNo = dimensions.poNo
    updateData.costCenter = dimensions.costCenter
    updateData.department = dimensions.department
    updateData.projectManager = dimensions.projectManager
    if (data.voucherType !== undefined) updateData.voucherType = data.voucherType
    if (data.attachmentPath !== undefined) updateData.attachmentPath = data.attachmentPath

    const entry = await pdb.$transaction(async (tx) => {
      await tx.finJournalEntry.update({ where: { id: Number(id) }, data: updateData })
      await tx.finJournalLine.updateMany({
        where: { entryId: Number(id) },
        data: {
          siteCode: dimensions.site.siteCode,
          jobCode: dimensions.jobCode,
          costCenter: dimensions.costCenter,
          department: dimensions.department,
          projectManager: dimensions.projectManager,
        },
      })
      return tx.finJournalEntry.findUnique({ where: { id: Number(id) }, include: INCLUDE })
    })
    return NextResponse.json({ success: true, data: flatten(entry) })
  } catch (error) {
    const locked = periodLockedBody(error)
    if (locked) return NextResponse.json(locked.body, { status: locked.status })
    console.error('Error updating journal entry:', error)
    return NextResponse.json({ success: false, error: 'Failed to update record' }, { status: 500 })
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url)
    const id = searchParams.get('id')
    if (!id) return NextResponse.json({ success: false, error: 'id is required' }, { status: 400 })
    const pdb = getDbForRequest(request)
    const actor = request.headers.get('x-actor-email') || ''
    // `id` here is a FinJournalLine id (per the flattened row shape) — find
    // its parent entry and delete the whole entry (cascades to lines) so a
    // multi-line entry can't be left unbalanced by deleting a single line.
    const line = await pdb.finJournalLine.findUnique({ where: { id: Number(id) }, include: { entry: { select: { id: true, status: true, siteId: true } } } })
    if (!line) return NextResponse.json({ success: false, error: 'Entry not found' }, { status: 404 })
    if (line.entry.status === 'Posted' || line.entry.status === 'Reversed') {
      return NextResponse.json({ success: false, error: `Cannot delete a ${line.entry.status} journal entry — it is already in the books; reverse it instead` }, { status: 400 })
    }
    const site = line.entry.siteId ? await pdb.finSite.findUnique({ where: { id: line.entry.siteId } }) : null
    const denied = await assertPermission(pdb, actor, 'GL_DELETE', { request, module: 'GL', entityId: String(line.entryId), siteCode: site?.siteCode ?? null })
    if (!denied.allowed) return NextResponse.json({ success: false, error: denied.reason || 'Not allowed to delete journal entries' }, { status: 403 })
    await pdb.finJournalEntry.delete({ where: { id: line.entryId } })
    return NextResponse.json({ success: true })
  } catch (error) {
    const locked = periodLockedBody(error)
    if (locked) return NextResponse.json(locked.body, { status: locked.status })
    console.error('Error deleting journal entry:', error)
    return NextResponse.json({ success: false, error: 'Failed to delete record' }, { status: 500 })
  }
}
