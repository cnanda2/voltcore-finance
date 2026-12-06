/**
 * Daily driver for recurring journals: raises every journal that is due, in
 * every tenant. Safe to run more often — a due date is never generated twice.
 *
 *   daily at 06:00, from crontab:
 *     curl -fsS -H "x-cron-key: $CRON_SECRET" https://your-host/api/cron/fin-recurring > /dev/null
 *
 * Auth: requires CRON_SECRET in the x-cron-key header (same as /api/cron/fin-overdue).
 * Finance users can also generate due journals from Recurring Journals › Run due now.
 */
import { NextRequest, NextResponse } from 'next/server'
import { getClientForUrl } from '@/lib/db'
import { superadminDb } from '@/lib/superadmin-db'
import { runDueRecurringJournals } from '@/lib/fin-recurring'

export const dynamic = 'force-dynamic'

async function handle(request: NextRequest) {
  const secret = process.env.CRON_SECRET
  if (!secret) return NextResponse.json({ success: false, error: 'CRON_SECRET is not configured on this server.' }, { status: 503 })
  if (request.headers.get('x-cron-key') !== secret) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })

  const tenants = await superadminDb.tenant.findMany({ select: { id: true, name: true, dbUrl: true } }).catch(() => [] as any[])
  let created = 0
  const perTenant: any[] = []
  for (const tenant of tenants) {
    if (!tenant.dbUrl) continue
    try {
      const r = await runDueRecurringJournals(getClientForUrl(tenant.dbUrl), { actor: 'cron' })
      created += r.created.length
      if (r.created.length || r.errors.length) perTenant.push({ tenant: tenant.name, created: r.created.length, errors: r.errors })
    } catch (e: any) {
      // One unreachable tenant DB must not stop the rest.
      perTenant.push({ tenant: tenant.name, error: e?.message || 'run failed' })
    }
  }
  return NextResponse.json({ success: true, created, tenants: perTenant })
}

export async function GET(request: NextRequest) { return handle(request) }
export async function POST(request: NextRequest) { return handle(request) }
