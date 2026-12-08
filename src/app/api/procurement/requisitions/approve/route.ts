import { NextRequest, NextResponse } from 'next/server'
import { getDbForRequest } from '@/lib/db'

export const dynamic = 'force-dynamic'

const INCLUDE = { items: true, approvals: true }

class StaleApproval extends Error {}

// The approval chain every new PR goes through once submitted.
const APPROVAL_TEMPLATE = [
  { role: 'site_engineer', label: 'Site Engineer' },
  { role: 'project_manager', label: 'Project Manager' },
  { role: 'procurement', label: 'Purchase' },
  { role: 'finance', label: 'Finance' },
]

// Purchase Requisition approval workflow: Draft --submit--> Pending Approval
// --(each role approves in sequence)--> Approved
// --reject (any role)--> Draft (requester reworks and resubmits, chain resets)
export async function POST(request: NextRequest) {
  try {
    const body = await request.json()
    const { id, action, comments } = body as { id?: number; action?: string; comments?: string }
    if (!id) return NextResponse.json({ success: false, error: 'id is required' }, { status: 400 })
    if (!action) return NextResponse.json({ success: false, error: 'action is required' }, { status: 400 })
    // Identity comes from the login session; body/header are only a fallback
    // for server-side tooling that has no session cookie.
    const actor = (request.cookies.get('erp_user_email')?.value || body.actor || request.headers.get('x-actor-email') || '').trim()
    if (!actor) return NextResponse.json({ success: false, error: 'Not authenticated' }, { status: 401 })
    const same = (a?: string | null) => !!a && a.trim().toLowerCase() === actor.toLowerCase()

    const pdb = getDbForRequest(request)
    const pr = await pdb.finPurchaseRequisition.findUnique({ where: { id: Number(id) }, include: INCLUDE })
    if (!pr) return NextResponse.json({ success: false, error: 'Purchase requisition not found' }, { status: 404 })

    if (action === 'submit') {
      if (pr.status !== 'Draft') {
        return NextResponse.json({ success: false, error: `Cannot submit a PR that is ${pr.status}` }, { status: 400 })
      }
      if (pr.items.length === 0) {
        return NextResponse.json({ success: false, error: 'Add at least one line item before submitting' }, { status: 400 })
      }
      // (Re)seed a clean approval chain — handles both first submission and resubmission after rejection.
      const record = await pdb.$transaction(async (tx) => {
        const flipped = await tx.finPurchaseRequisition.updateMany({ where: { id: pr.id, status: 'Draft' }, data: { status: 'Pending Approval', submittedBy: actor } })
        if (flipped.count === 0) throw new StaleApproval()
        await tx.finPRApproval.deleteMany({ where: { prId: pr.id } })
        await tx.finPRApproval.createMany({
          data: APPROVAL_TEMPLATE.map((step) => ({ prId: pr.id, role: step.role, label: step.label, status: 'Pending' })),
        })
        return tx.finPurchaseRequisition.findUnique({ where: { id: pr.id }, include: INCLUDE })
      })
      return NextResponse.json({ success: true, data: record })
    }

    if (action === 'approve' || action === 'reject') {
      if (pr.status !== 'Pending Approval') {
        return NextResponse.json({ success: false, error: `Cannot ${action} a PR that is ${pr.status}` }, { status: 400 })
      }
      const nextStep = pr.approvals.filter((a) => a.status === 'Pending').sort((a, b) => a.id - b.id)[0]
      if (!nextStep) return NextResponse.json({ success: false, error: 'No pending approval step found' }, { status: 400 })

      if (action === 'reject' && !comments) {
        return NextResponse.json({ success: false, error: 'A reason is required to reject' }, { status: 400 })
      }

      // Segregation of Duties: the submitter can't approve their own PR, and one
      // person can sign off only one step of the chain. (Rejecting stays open to
      // anyone — sending it back can't push spend through.)
      if (action === 'approve') {
        if (same(pr.submittedBy)) {
          return NextResponse.json({ success: false, error: 'You submitted this requisition — a different person must approve it (Segregation of Duties)' }, { status: 403 })
        }
        const already = pr.approvals.find((a) => a.status === 'Approved' && same(a.actedBy))
        if (already) {
          return NextResponse.json({ success: false, error: `You already approved the ${already.label} step — the ${nextStep.label} step needs a different approver` }, { status: 403 })
        }
      }

      let newStatus = pr.status
      if (action === 'reject') {
        newStatus = 'Draft' // send back for rework; resubmitting resets the whole chain
      } else {
        const remaining = pr.approvals.filter((a) => a.id !== nextStep.id && a.status === 'Pending')
        if (remaining.length === 0) newStatus = 'Approved'
      }

      // Only act if the step is still Pending and the PR still awaiting approval,
      // so two people clicking at once cannot both sign the same step.
      const record = await pdb.$transaction(async (tx) => {
        const stepDone = await tx.finPRApproval.updateMany({
          where: { id: nextStep.id, status: 'Pending' },
          data: { status: action === 'approve' ? 'Approved' : 'Rejected', actedBy: actor, actedAt: new Date(), comments: comments || null },
        })
        const prDone = await tx.finPurchaseRequisition.updateMany({ where: { id: pr.id, status: 'Pending Approval' }, data: { status: newStatus } })
        if (stepDone.count === 0 || prDone.count === 0) throw new StaleApproval()
        return tx.finPurchaseRequisition.findUnique({ where: { id: pr.id }, include: INCLUDE })
      })
      return NextResponse.json({ success: true, data: record })
    }

    return NextResponse.json({ success: false, error: `Unknown action: ${action}` }, { status: 400 })
  } catch (error) {
    if (error instanceof StaleApproval) return NextResponse.json({ success: false, error: 'Someone else acted on this step just now — refresh and try again' }, { status: 409 })
    console.error('Error processing PR approval:', error)
    return NextResponse.json({ success: false, error: 'Failed to process approval action' }, { status: 500 })
  }
}
