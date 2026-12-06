import { NextRequest, NextResponse } from 'next/server'
import { getDbForRequest } from '@/lib/db'
import { denyWithoutModule } from '@/lib/module-guard'

export const dynamic = 'force-dynamic'

const MODULE = 'procurement-material-tracking'
const TEXT_FIELDS = ['poNo', 'vendor', 'project', 'site', 'material', 'category', 'unit', 'status'] as const
const QTY_FIELDS = ['qtyRequired', 'qtyStock', 'qtyInTransit'] as const

const bad = (error: string, status = 400) => NextResponse.json({ success: false, error }, { status })

const toDate = (v: unknown): Date | null | 'invalid' => {
  if (v === undefined || v === null || v === '') return null
  const d = new Date(String(v))
  return isNaN(d.getTime()) ? 'invalid' : d
}

/**
 * Copy only real columns from the request (never id / createdAt / updatedAt),
 * coercing numbers and dates. `partial` = update: absent keys stay untouched,
 * while an empty expectedDate clears it.
 */
function buildData(body: any, partial: boolean): { data: any } | { error: string } {
  const data: any = {}
  for (const k of TEXT_FIELDS) {
    if (body[k] === undefined) continue
    data[k] = body[k] === null ? null : String(body[k]).trim()
  }
  for (const k of QTY_FIELDS) {
    if (body[k] === undefined) continue
    const n = Number(body[k])
    if (!Number.isFinite(n) || n < 0) return { error: `${k} must be a number of 0 or more` }
    data[k] = n
  }
  if (body.daysOverdue !== undefined) data.daysOverdue = Math.max(0, Math.trunc(Number(body.daysOverdue) || 0))

  if (body.scheduledDate !== undefined || !partial) {
    const d = toDate(body.scheduledDate)
    if (d === 'invalid') return { error: 'Scheduled date is invalid' }
    if (!d) return { error: 'Scheduled date is required' }
    data.scheduledDate = d
  }
  if (body.expectedDate !== undefined) {
    const d = toDate(body.expectedDate)
    if (d === 'invalid') return { error: 'Expected date is invalid' }
    data.expectedDate = d
  }

  if (!partial || 'poNo' in data || 'material' in data || 'vendor' in data) {
    for (const [k, label] of [['poNo', 'PO number'], ['material', 'Material'], ['vendor', 'Vendor']] as const) {
      if ((!partial || k in data) && !data[k]) return { error: `${label} is required` }
    }
  }
  if (!partial && !data.project) data.project = ''
  if (!partial && !data.category) data.category = ''
  return { data }
}

function prismaError(error: any, fallback: string) {
  if (error?.code === 'P2002') return bad('This PO already has an entry for that material', 409)
  if (error?.code === 'P2025') return bad('Entry not found — it may have been deleted. Refresh the list.', 404)
  console.error(fallback, error)
  return bad(fallback, 500)
}

export async function GET(request: NextRequest) {
  try {
    const pdb = getDbForRequest(request)
    const records = await pdb.finMaterialTrackingItem.findMany({ orderBy: { scheduledDate: 'desc' } })
    return NextResponse.json({ success: true, data: records })
  } catch (error) {
    console.error('Error fetching material tracking:', error)
    return bad('Failed to fetch material tracking', 500)
  }
}

export async function POST(request: NextRequest) {
  const denied = denyWithoutModule(request, MODULE)
  if (denied) return denied
  try {
    const built = buildData(await request.json(), false)
    if ('error' in built) return bad(built.error)
    const record = await getDbForRequest(request).finMaterialTrackingItem.create({ data: built.data })
    return NextResponse.json({ success: true, data: record }, { status: 201 })
  } catch (error) {
    return prismaError(error, 'Failed to create material entry')
  }
}

export async function PUT(request: NextRequest) {
  const denied = denyWithoutModule(request, MODULE)
  if (denied) return denied
  try {
    const body = await request.json()
    // The id may come in the body or the query string (?id=) — accept both.
    const id = Number(body.id ?? new URL(request.url).searchParams.get('id'))
    if (!Number.isInteger(id) || id <= 0) return bad('id is required')
    const built = buildData(body, true)
    if ('error' in built) return bad(built.error)
    const record = await getDbForRequest(request).finMaterialTrackingItem.update({ where: { id }, data: built.data })
    return NextResponse.json({ success: true, data: record })
  } catch (error) {
    return prismaError(error, 'Failed to update material entry')
  }
}

export async function DELETE(request: NextRequest) {
  const denied = denyWithoutModule(request, MODULE)
  if (denied) return denied
  try {
    const id = Number(new URL(request.url).searchParams.get('id'))
    if (!Number.isInteger(id) || id <= 0) return bad('id is required')
    await getDbForRequest(request).finMaterialTrackingItem.delete({ where: { id } })
    return NextResponse.json({ success: true })
  } catch (error) {
    return prismaError(error, 'Failed to delete material entry')
  }
}
