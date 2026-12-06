import { NextRequest, NextResponse } from 'next/server'
import { getDbForRequest } from '@/lib/db'
import { assertPermission } from '@/lib/fin-rbac'
import { LOCK_DATE_KEY, LOCK_HISTORY_KEY, getLockDate, toISODate } from '@/lib/fin-period-lock'

export const dynamic = 'force-dynamic'

interface LockHistoryItem { action: 'Lock' | 'Unlock'; lockDate: string | null; previous: string | null; reason: string; by: string; at: string }

async function readHistory(pdb: any): Promise<LockHistoryItem[]> {
  const row = await pdb.companySettings.findUnique({ where: { key: LOCK_HISTORY_KEY } })
  if (!row?.value) return []
  try { const v = JSON.parse(row.value); return Array.isArray(v) ? v : [] } catch { return [] }
}

async function upsertSetting(tx: any, key: string, value: string, label: string) {
  await tx.companySettings.upsert({
    where: { key },
    create: { key, value, label, group: 'finance', updatedAt: new Date() },
    update: { value, updatedAt: new Date() },
  })
}

// GET → { lockDate: 'YYYY-MM-DD' | null, history }
export async function GET(request: NextRequest) {
  try {
    const pdb = getDbForRequest(request)
    const [lockDate, history] = await Promise.all([getLockDate(pdb), readHistory(pdb)])
    return NextResponse.json({ success: true, data: { lockDate, history } })
  } catch (error) {
    console.error('Error reading period lock:', error)
    return NextResponse.json({ success: false, error: 'Failed to read transaction lock' }, { status: 500 })
  }
}

// PUT { lockDate: 'YYYY-MM-DD' | null, reason, actor } — null unlocks everything.
export async function PUT(request: NextRequest) {
  try {
    const body = await request.json()
    const pdb = getDbForRequest(request)
    const actor = body.actor || request.headers.get('x-actor-email') || ''
    const denied = await assertPermission(pdb, actor, 'GL_APPROVE', { request, module: 'GL', entityId: 'period-lock' })
    if (!denied.allowed) return NextResponse.json({ success: false, error: denied.reason || 'Only finance approvers can lock or unlock periods' }, { status: 403 })

    const reason = String(body.reason ?? '').trim()
    if (!reason) return NextResponse.json({ success: false, error: 'A reason is required' }, { status: 400 })
    const next = body.lockDate ? toISODate(body.lockDate) : null
    if (body.lockDate && !next) return NextResponse.json({ success: false, error: 'Invalid lock date' }, { status: 400 })
    if (next && next > new Date().toISOString().slice(0, 10)) {
      return NextResponse.json({ success: false, error: 'Lock date cannot be in the future' }, { status: 400 })
    }

    const previous = await getLockDate(pdb)
    const entry: LockHistoryItem = {
      action: next && (!previous || next >= previous) ? 'Lock' : 'Unlock',
      lockDate: next, previous, reason, by: actor || '(unknown)', at: new Date().toISOString(),
    }
    const history = [entry, ...(await readHistory(pdb))].slice(0, 50)

    await pdb.$transaction(async (tx) => {
      if (next) await upsertSetting(tx, LOCK_DATE_KEY, next, 'Books locked up to')
      else await tx.companySettings.deleteMany({ where: { key: LOCK_DATE_KEY } })
      await upsertSetting(tx, LOCK_HISTORY_KEY, JSON.stringify(history), 'Transaction lock history')
    })
    return NextResponse.json({ success: true, data: { lockDate: next, history } })
  } catch (error) {
    console.error('Error updating period lock:', error)
    return NextResponse.json({ success: false, error: 'Failed to update transaction lock' }, { status: 500 })
  }
}
