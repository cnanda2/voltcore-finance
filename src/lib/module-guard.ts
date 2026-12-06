import { NextRequest, NextResponse } from 'next/server'
import { isModuleAllowed } from '@/store/erp-store'

/**
 * Server-side check that the logged-in user's module grants include `moduleId`
 * — the same grants that drive the sidebar (TenantUser / OrgRole moduleAccess,
 * capped by the tenant). Read from the httpOnly cookies set at login, so the
 * client can't widen them.
 *
 * Returns a ready 401/403 response to send back, or null when access is allowed.
 * Used to guard write actions in modules that have no Finance-RBAC permission
 * codes of their own (e.g. Sales).
 */
export function denyWithoutModule(request: NextRequest, moduleId: string): NextResponse | null {
  const email = request.cookies.get('erp_user_email')?.value
  if (!email) {
    return NextResponse.json({ success: false, error: 'Not authenticated' }, { status: 401 })
  }
  const raw = request.cookies.get('erp_allowed_modules')?.value ?? ''
  let allowed = raw
  try { allowed = decodeURIComponent(raw) } catch {}
  if (!allowed || !isModuleAllowed(moduleId, allowed)) {
    return NextResponse.json({ success: false, error: 'You do not have access to this module' }, { status: 403 })
  }
  return null
}
