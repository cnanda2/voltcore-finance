import { NextRequest, NextResponse } from 'next/server'
import { getDbForRequest } from '@/lib/db'
import { assertPermission } from '@/lib/fin-rbac'
import { runDueRecurringJournals } from '@/lib/fin-recurring'

export const dynamic = 'force-dynamic'

// POST { scheduleId?, actor } — generates every journal that is due up to today.
export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}))
    const pdb = getDbForRequest(request)
    const actor = body.actor || request.headers.get('x-actor-email') || ''
    const denied = await assertPermission(pdb, actor, 'GL_CREATE', { request, module: 'GL', entityId: 'recurring-run' })
    if (!denied.allowed) return NextResponse.json({ success: false, error: denied.reason || 'Not allowed to generate journals' }, { status: 403 })
    const result = await runDueRecurringJournals(pdb, { scheduleId: body.scheduleId ? Number(body.scheduleId) : undefined, actor })
    return NextResponse.json({ success: true, data: result })
  } catch (error) {
    console.error('Error running recurring journals:', error)
    return NextResponse.json({ success: false, error: 'Failed to run recurring journals' }, { status: 500 })
  }
}
