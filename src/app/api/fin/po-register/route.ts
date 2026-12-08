import { NextRequest, NextResponse } from 'next/server'
import { getDbForRequest } from '@/lib/db'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  try {
    const pdb = getDbForRequest(request)
    const records = await pdb.finPO.findMany({ orderBy: { poIssueDate: 'desc' } })
    return NextResponse.json({ success: true, data: records })
  } catch (error) {
    console.error('Error fetching POs:', error)
    return NextResponse.json({ success: false, error: 'Failed to fetch POs' }, { status: 500 })
  }
}

// The PO Register now shows Purchase Orders (/api/fin/purchase-orders): one list
// for the whole module. Entries kept in this older table stay readable here until
// moved over with scripts/migrate-po-register.mjs; they can no longer be changed.
const moved = () => NextResponse.json({ success: false, error: 'The PO Register now uses Purchase Orders — create and edit POs there' }, { status: 410 })
export async function POST() { return moved() }
export async function PUT() { return moved() }
export async function DELETE() { return moved() }
