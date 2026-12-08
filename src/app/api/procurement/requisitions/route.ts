import { NextRequest, NextResponse } from 'next/server'
import { getDbForRequest } from '@/lib/db'
import { nextSeriesCode, withCodeRetry } from '@/lib/auto-number'

export const dynamic = 'force-dynamic'

const INCLUDE = { items: true, approvals: true }

const fail = (error: string, status = 400) => NextResponse.json({ success: false, error }, { status })
const round2 = (n: number) => Math.round(n * 100) / 100

type ParsedItem = { description: string; qty: number; unit: string; estCost: number; total: number }

/** Drops blank lines, validates the rest and computes line totals on the server. */
function parseItems(items: unknown): { items: ParsedItem[] } | { error: string } {
  const list = Array.isArray(items) ? items : []
  const out: ParsedItem[] = []
  for (const i of list as any[]) {
    const description = String(i?.description ?? '').trim()
    if (!description) continue
    const qty = Number(i.qty)
    const estCost = i.estCost == null || i.estCost === '' ? 0 : Number(i.estCost)
    if (!Number.isFinite(qty) || qty <= 0) return { error: `Quantity for "${description}" must be greater than zero` }
    if (!Number.isFinite(estCost) || estCost < 0) return { error: `Estimated cost for "${description}" cannot be negative` }
    out.push({ description, qty, unit: String(i.unit || 'pcs'), estCost, total: round2(qty * estCost) })
  }
  return { items: out }
}

const sumTotal = (items: ParsedItem[]) => round2(items.reduce((s, i) => s + i.total, 0))

/** Optional date: '' / null clears it, anything else must parse. */
function parseOptionalDate(v: unknown): Date | null | undefined | 'invalid' {
  if (v === undefined) return undefined
  if (v === null || v === '') return null
  const d = new Date(String(v))
  return isNaN(d.getTime()) ? 'invalid' : d
}

export async function GET(request: NextRequest) {
  try {
    const pdb = getDbForRequest(request)
    const records = await pdb.finPurchaseRequisition.findMany({ include: INCLUDE, orderBy: { date: 'desc' } })
    return NextResponse.json({ success: true, data: records })
  } catch (error) {
    console.error('Error fetching PRs:', error)
    return fail('Failed to fetch', 500)
  }
}

// Creates a Draft PR. The PR No is generated here; status and the approval
// chain are never taken from the client — they move only through
// /requisitions/approve (submit / approve / reject) and /requisitions/convert.
export async function POST(request: NextRequest) {
  try {
    const body = await request.json()
    const pdb = getDbForRequest(request)
    const requester = String(body.requester ?? '').trim()
    const project = String(body.project ?? '').trim()
    if (!requester) return fail('Requester is required')
    if (!project) return fail('Project is required')
    const parsed = parseItems(body.items)
    if ('error' in parsed) return fail(parsed.error)
    if (!parsed.items.length) return fail('Add at least one line item with a description')

    const date = parseOptionalDate(body.date)
    const requiredBy = parseOptionalDate(body.requiredBy)
    if (date === 'invalid' || requiredBy === 'invalid') return fail('Invalid date')

    const record = await withCodeRetry(
      () => nextSeriesCode(pdb, 'pr'),
      (prNo) => pdb.finPurchaseRequisition.create({
        data: {
          prNo,
          date: date ?? new Date(),
          requester,
          project,
          requiredBy: requiredBy ?? null,
          totalEstCost: sumTotal(parsed.items),
          status: 'Draft',
          items: { create: parsed.items },
        },
        include: INCLUDE,
      }),
    )
    return NextResponse.json({ success: true, data: record }, { status: 201 })
  } catch (error) {
    console.error('Error creating PR:', error)
    return fail('Failed to create', 500)
  }
}

// Edits a Draft PR (header and line items). Once submitted, the PR is what the
// approvers are signing off, so it is locked; a rejection returns it to Draft.
export async function PUT(request: NextRequest) {
  try {
    const body = await request.json()
    const id = Number(body.id)
    if (!Number.isInteger(id) || id <= 0) return fail('id required')
    if (body.status !== undefined || body.approvals !== undefined || body.submittedBy !== undefined) {
      return fail('Status and approvals change only through Submit / Approve / Reject / Convert', 409)
    }
    const pdb = getDbForRequest(request)
    const current = await pdb.finPurchaseRequisition.findUnique({ where: { id }, select: { status: true } })
    if (!current) return fail('Purchase requisition not found', 404)
    if (current.status !== 'Draft') return fail(`A ${current.status} PR cannot be edited — only Drafts can be changed`, 409)

    const data: any = {}
    if (body.requester !== undefined) {
      data.requester = String(body.requester ?? '').trim()
      if (!data.requester) return fail('Requester is required')
    }
    if (body.project !== undefined) {
      data.project = String(body.project ?? '').trim()
      if (!data.project) return fail('Project is required')
    }
    const date = parseOptionalDate(body.date)
    const requiredBy = parseOptionalDate(body.requiredBy)
    if (date === 'invalid' || requiredBy === 'invalid') return fail('Invalid date')
    if (date) data.date = date
    if (requiredBy !== undefined) data.requiredBy = requiredBy

    let items: ParsedItem[] | null = null
    if (body.items !== undefined) {
      const parsed = parseItems(body.items)
      if ('error' in parsed) return fail(parsed.error)
      if (!parsed.items.length) return fail('Add at least one line item with a description')
      items = parsed.items
      data.totalEstCost = sumTotal(items)
    }

    const record = await pdb.$transaction(async (tx) => {
      if (items) {
        await tx.finPRLineItem.deleteMany({ where: { prId: id } })
        await tx.finPRLineItem.createMany({ data: items.map((i) => ({ ...i, prId: id })) })
      }
      return tx.finPurchaseRequisition.update({ where: { id }, data, include: INCLUDE })
    })
    return NextResponse.json({ success: true, data: record })
  } catch (error) {
    console.error('Error updating PR:', error)
    return fail('Failed to update', 500)
  }
}

// A PR converted to an RFQ is part of the purchase trail and cannot be deleted.
export async function DELETE(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url)
    const id = Number(searchParams.get('id'))
    if (!Number.isInteger(id) || id <= 0) return fail('id required')
    const pdb = getDbForRequest(request)
    const pr = await pdb.finPurchaseRequisition.findUnique({ where: { id }, select: { prNo: true, status: true } })
    if (!pr) return fail('Purchase requisition not found', 404)
    if (pr.status === 'Converted to RFQ/PO') return fail(`${pr.prNo} has been converted to an RFQ and cannot be deleted`, 409)
    await pdb.finPurchaseRequisition.delete({ where: { id } })
    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('Error deleting PR:', error)
    return fail('Failed to delete', 500)
  }
}
