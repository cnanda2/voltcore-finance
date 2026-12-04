import { NextRequest, NextResponse } from 'next/server'
import { getDbForRequest } from '@/lib/db'
import { assertPermission } from '@/lib/fin-rbac'
import { PRIMARY_GROUPS, builtinSubGroupsOf, isBuiltinGroup } from '@/lib/tally-groups'

export const dynamic = 'force-dynamic'

const actorOf = (request: NextRequest, body?: { actor?: string }) =>
  body?.actor || request.headers.get('x-actor-email') || ''

function cleanName(v: unknown): string {
  return String(v ?? '').trim().replace(/\s+/g, ' ')
}

// GET → every group (built-in Tally heads + user-defined), with how many
// FinAccounts sit directly on each.
export async function GET(request: NextRequest) {
  try {
    const pdb = getDbForRequest(request)
    const [custom, counts] = await Promise.all([
      pdb.finAccountGroup.findMany({ orderBy: [{ parent: 'asc' }, { name: 'asc' }] }),
      pdb.finAccount.groupBy({ by: ['group'], _count: { _all: true } }),
    ])
    const countOf = new Map(counts.map(c => [c.group, c._count._all]))
    const builtin = PRIMARY_GROUPS.flatMap(parent => [
      { id: null, name: parent, parent: null, description: 'Primary group', builtin: true, accountCount: countOf.get(parent) || 0 },
      ...builtinSubGroupsOf(parent).map(name => ({ id: null, name, parent, description: null, builtin: true, accountCount: countOf.get(name) || 0 })),
    ])
    const user = custom.map(g => ({ ...g, builtin: false, accountCount: countOf.get(g.name) || 0 }))
    return NextResponse.json({ success: true, data: { builtin, custom: user } })
  } catch (error) {
    console.error('Error fetching account groups:', error)
    return NextResponse.json({ success: false, error: 'Failed to fetch account groups' }, { status: 500 })
  }
}

async function validate(pdb: any, name: string, parent: string, selfId?: number) {
  if (!name) return 'Group name is required'
  if (name.length > 80) return 'Group name must be 80 characters or fewer'
  if (!(PRIMARY_GROUPS as string[]).includes(parent)) return `Parent must be one of: ${PRIMARY_GROUPS.join(', ')}`
  if (isBuiltinGroup(name)) return `"${name}" is a built-in Tally group`
  const clash = await pdb.finAccountGroup.findFirst({ where: { name: { equals: name, mode: 'insensitive' } } })
  if (clash && clash.id !== selfId) return `A group named "${clash.name}" already exists`
  return null
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json()
    const pdb = getDbForRequest(request)
    const denied = await assertPermission(pdb, actorOf(request, body), 'GL_CREATE', { request, module: 'GL' })
    if (!denied.allowed) return NextResponse.json({ success: false, error: denied.reason || 'Not allowed to create account groups' }, { status: 403 })
    const name = cleanName(body.name)
    const parent = cleanName(body.parent)
    const error = await validate(pdb, name, parent)
    if (error) return NextResponse.json({ success: false, error }, { status: 400 })
    const record = await pdb.finAccountGroup.create({
      data: { name, parent, description: cleanName(body.description) || null, createdBy: actorOf(request, body) || null },
    })
    return NextResponse.json({ success: true, data: record }, { status: 201 })
  } catch (error) {
    console.error('Error creating account group:', error)
    return NextResponse.json({ success: false, error: 'Failed to create account group' }, { status: 500 })
  }
}

export async function PUT(request: NextRequest) {
  try {
    const body = await request.json()
    const id = Number(body.id)
    if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ success: false, error: 'id is required' }, { status: 400 })
    const pdb = getDbForRequest(request)
    const denied = await assertPermission(pdb, actorOf(request, body), 'GL_EDIT', { request, module: 'GL', entityId: String(id) })
    if (!denied.allowed) return NextResponse.json({ success: false, error: denied.reason || 'Not allowed to edit account groups' }, { status: 403 })
    const existing = await pdb.finAccountGroup.findUnique({ where: { id } })
    if (!existing) return NextResponse.json({ success: false, error: 'Account group not found' }, { status: 404 })
    const name = cleanName(body.name ?? existing.name)
    const parent = cleanName(body.parent ?? existing.parent)
    const error = await validate(pdb, name, parent, id)
    if (error) return NextResponse.json({ success: false, error }, { status: 400 })

    const record = await pdb.$transaction(async (tx) => {
      const updated = await tx.finAccountGroup.update({
        where: { id },
        data: { name, parent, description: body.description === undefined ? existing.description : (cleanName(body.description) || null) },
      })
      if (name !== existing.name) {
        await tx.finAccount.updateMany({ where: { group: existing.name }, data: { group: name } })
      }
      return updated
    })
    return NextResponse.json({ success: true, data: record })
  } catch (error) {
    console.error('Error updating account group:', error)
    return NextResponse.json({ success: false, error: 'Failed to update account group' }, { status: 500 })
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const id = Number(new URL(request.url).searchParams.get('id'))
    if (!Number.isInteger(id) || id <= 0) return NextResponse.json({ success: false, error: 'id is required' }, { status: 400 })
    const pdb = getDbForRequest(request)
    const denied = await assertPermission(pdb, actorOf(request), 'GL_DELETE', { request, module: 'GL', entityId: String(id) })
    if (!denied.allowed) return NextResponse.json({ success: false, error: denied.reason || 'Not allowed to delete account groups' }, { status: 403 })
    const existing = await pdb.finAccountGroup.findUnique({ where: { id } })
    if (!existing) return NextResponse.json({ success: false, error: 'Account group not found' }, { status: 404 })
    const inUse = await pdb.finAccount.count({ where: { group: existing.name } })
    if (inUse > 0) {
      return NextResponse.json({ success: false, error: `"${existing.name}" is used by ${inUse} account(s). Move them to another group first.` }, { status: 409 })
    }
    await pdb.finAccountGroup.delete({ where: { id } })
    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('Error deleting account group:', error)
    return NextResponse.json({ success: false, error: 'Failed to delete account group' }, { status: 500 })
  }
}
