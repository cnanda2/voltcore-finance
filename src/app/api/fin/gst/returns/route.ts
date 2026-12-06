import { NextRequest, NextResponse } from 'next/server'
import { getDbForRequest } from '@/lib/db'
import { assertPermission } from '@/lib/fin-rbac'
import { collectInward, collectOutward, companyGstin, periodRange, periodSummary } from '@/lib/fin-gst'
import { toISODate } from '@/lib/iso-date'

export const dynamic = 'force-dynamic'

const RETURN_TYPES = ['GSTR-1', 'GSTR-3B']
const STATUSES = ['Draft', 'Ready', 'Filed']

// GET ?period=YYYY-MM → summary + documents + filing status for that period
// GET (no period)     → filing tracker for every period on record
export async function GET(request: NextRequest) {
  try {
    const pdb = getDbForRequest(request)
    const period = new URL(request.url).searchParams.get('period')
    if (!period) {
      const rows = await pdb.finGstReturn.findMany({ orderBy: [{ period: 'desc' }, { returnType: 'asc' }] })
      return NextResponse.json({ success: true, data: rows })
    }
    try { periodRange(period) } catch (e: any) { return NextResponse.json({ success: false, error: e.message }, { status: 400 }) }
    const gstin = await companyGstin(pdb)
    const stateCode = gstin.slice(0, 2) || null
    const [summary, outward, inward, trackers] = await Promise.all([
      periodSummary(pdb, period, stateCode),
      collectOutward(pdb, period, stateCode),
      collectInward(pdb, period),
      pdb.finGstReturn.findMany({ where: { period } }),
    ])
    const tracker = (t: string) => trackers.find(r => r.returnType === t) || { returnType: t, period, status: 'Draft', arn: null, filedDate: null, filedBy: null, notes: null }
    return NextResponse.json({
      success: true,
      data: { companyGstin: gstin, summary, outward, inward, returns: RETURN_TYPES.map(tracker) },
    })
  } catch (error) {
    console.error('Error building GST return data:', error)
    return NextResponse.json({ success: false, error: 'Failed to load GST return data' }, { status: 500 })
  }
}

// PUT { returnType, period, status, arn?, filedDate?, notes?, actor }
export async function PUT(request: NextRequest) {
  try {
    const body = await request.json()
    const pdb = getDbForRequest(request)
    const actor = body.actor || request.headers.get('x-actor-email') || ''
    const returnType = String(body.returnType || '')
    const period = String(body.period || '')
    const status = String(body.status || '')
    if (!RETURN_TYPES.includes(returnType)) return NextResponse.json({ success: false, error: `Return type must be one of: ${RETURN_TYPES.join(', ')}` }, { status: 400 })
    try { periodRange(period) } catch (e: any) { return NextResponse.json({ success: false, error: e.message }, { status: 400 }) }
    if (!STATUSES.includes(status)) return NextResponse.json({ success: false, error: `Status must be one of: ${STATUSES.join(', ')}` }, { status: 400 })

    const perm = status === 'Filed' ? 'GL_APPROVE' : 'GL_EDIT'
    const denied = await assertPermission(pdb, actor, perm, { request, module: 'GL', entityId: `${returnType}-${period}` })
    if (!denied.allowed) return NextResponse.json({ success: false, error: denied.reason || 'Not allowed to update GST returns' }, { status: 403 })

    const existing = await pdb.finGstReturn.findUnique({ where: { returnType_period: { returnType, period } } })
    if (existing?.status === 'Filed' && status !== 'Filed' && !String(body.notes || '').trim()) {
      return NextResponse.json({ success: false, error: 'Give a reason in Notes to re-open a filed return' }, { status: 400 })
    }

    let arn: string | null = null
    let filedDate: Date | null = null
    if (status === 'Filed') {
      arn = String(body.arn || '').trim().toUpperCase()
      if (!/^[A-Z0-9]{10,20}$/.test(arn)) return NextResponse.json({ success: false, error: 'Enter the ARN shown on the GST portal after filing (10–20 letters/digits)' }, { status: 400 })
      const iso = toISODate(body.filedDate)
      if (!iso) return NextResponse.json({ success: false, error: 'Filing date is required' }, { status: 400 })
      if (iso < `${period}-01`) return NextResponse.json({ success: false, error: 'Filing date cannot be before the return period' }, { status: 400 })
      filedDate = new Date(`${iso}T00:00:00Z`)
    }

    const gstin = await companyGstin(pdb)
    const summary = status === 'Filed' ? await periodSummary(pdb, period, gstin.slice(0, 2) || null) : (existing?.summary ?? null)
    const data = {
      status, arn, filedDate,
      filedBy: status === 'Filed' ? (actor || null) : null,
      summary: summary as any,
      notes: String(body.notes ?? '').trim() || null,
    }

    const record = await pdb.finGstReturn.upsert({
      where: { returnType_period: { returnType, period } },
      create: { returnType, period, ...data },
      update: data,
    })
    return NextResponse.json({ success: true, data: record })
  } catch (error) {
    console.error('Error updating GST return:', error)
    return NextResponse.json({ success: false, error: 'Failed to update GST return' }, { status: 500 })
  }
}
