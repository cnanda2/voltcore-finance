import { NextRequest, NextResponse } from 'next/server'
import { getDbForRequest } from '@/lib/db'
import { assertPermission } from '@/lib/fin-rbac'
import { isBuiltinGroup } from '@/lib/tally-groups'

export const dynamic = 'force-dynamic'

const TYPES = ['Asset', 'Liability', 'Equity', 'Income', 'Expense']

// PATCH { ids: number[], group?, type?, isActive?, taxApplicable?, actor }
// Applies the same change to every selected ledger in one transaction.
export async function PATCH(request: NextRequest) {
  try {
    const body = await request.json()
    const pdb = getDbForRequest(request)
    const actor = body.actor || request.headers.get('x-actor-email') || ''
    const denied = await assertPermission(pdb, actor, 'GL_EDIT', { request, module: 'GL', entityId: 'coa-bulk' })
    if (!denied.allowed) return NextResponse.json({ success: false, error: denied.reason || 'Not allowed to edit accounts' }, { status: 403 })

    const ids: number[] = Array.isArray(body.ids) ? body.ids.map(Number).filter((n: number) => Number.isInteger(n) && n > 0) : []
    if (!ids.length) return NextResponse.json({ success: false, error: 'Select at least one ledger' }, { status: 400 })

    const data: Record<string, unknown> = {}
    if (body.group !== undefined && body.group !== '') {
      const group = String(body.group).trim()
      const custom = isBuiltinGroup(group) ? null : await pdb.finAccountGroup.findFirst({ where: { name: group } })
      if (!isBuiltinGroup(group) && !custom) return NextResponse.json({ success: false, error: `Unknown account group "${group}"` }, { status: 400 })
      data.group = group
    }
    if (body.type !== undefined && body.type !== '') {
      if (!TYPES.includes(body.type)) return NextResponse.json({ success: false, error: `Type must be one of: ${TYPES.join(', ')}` }, { status: 400 })
      data.type = body.type
    }
    if (typeof body.isActive === 'boolean') data.isActive = body.isActive
    if (typeof body.taxApplicable === 'boolean') data.taxApplicable = body.taxApplicable
    if (!Object.keys(data).length) return NextResponse.json({ success: false, error: 'Choose at least one field to change' }, { status: 400 })

    const found = await pdb.finAccount.count({ where: { id: { in: ids } } })
    if (found !== ids.length) return NextResponse.json({ success: false, error: `${ids.length - found} selected ledger(s) no longer exist — refresh and try again` }, { status: 409 })

    const result = await pdb.finAccount.updateMany({ where: { id: { in: ids } }, data })
    return NextResponse.json({ success: true, data: { updated: result.count } })
  } catch (error) {
    console.error('Error bulk updating accounts:', error)
    return NextResponse.json({ success: false, error: 'Failed to update ledgers' }, { status: 500 })
  }
}
