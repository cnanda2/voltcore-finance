import { NextRequest, NextResponse } from 'next/server'
import { getDbForRequest } from '@/lib/db'
import { assertPermission, getPermittedSiteScope, hasAllSitesPermission, isTenantAdmin } from '@/lib/fin-rbac'
import {
  MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS_PER_ENTRY, attachmentMimeFor, isInlineMime,
} from '@/lib/cash-attachments'

export const dynamic = 'force-dynamic'

/**
 * Supporting documents on HO and Site petty cash entries.
 *   GET    ?entryId=N   list an entry's documents (no file contents)
 *   GET    ?id=N        the document itself, for viewing or download
 *   POST   multipart: entryId, file
 *   DELETE ?id=N        remove one document
 * Permissions follow the entry's book: HO uses the petty-cash create/edit rights,
 * a Site book needs the Site Manager of that site (same rules as the entry routes).
 */

const MODULE = 'PettyCash'
const fail = (error: string, status = 400) => NextResponse.json({ success: false, error }, { status })
const actorFor = (request: NextRequest) =>
  request.cookies.get('erp_user_email')?.value || request.headers.get('x-actor-email') || ''

type EntryBook = { id: number; book: { kind: string; site: { siteCode: string } | null } }

async function loadEntry(pdb: any, entryId: number): Promise<EntryBook | null> {
  return pdb.finCashEntry.findUnique({
    where: { id: entryId },
    select: { id: true, book: { select: { kind: true, site: { select: { siteCode: true } } } } },
  })
}

/** The site codes a user may act on as Site Manager (their SITE_MGR role), or 'all'. */
async function siteManagerScope(pdb: any, email: string): Promise<'all' | string[]> {
  const rows = await pdb.finUserRole.findMany({
    where: { userEmail: email, isActive: true, role: { code: 'SITE_MGR', isActive: true } },
    select: { siteCode: true },
  })
  if (rows.some((r: any) => !r.siteCode)) return 'all'
  return rows.map((r: any) => r.siteCode)
}

/** Returns an error response when the user may not view this entry's documents. */
async function denyRead(pdb: any, request: NextRequest, actor: string, entry: EntryBook) {
  const denied = await assertPermission(pdb, actor, 'PETTYCASH_VIEW', { request, module: MODULE })
  if (!denied.allowed) return fail(denied.reason || 'Not allowed', 403)
  const siteCode = entry.book.site?.siteCode
  if (entry.book.kind === 'SITE' && !isTenantAdmin(request)) {
    const scope = await getPermittedSiteScope(pdb, actor, 'PETTYCASH_VIEW')
    if (!scope.allSites && !(siteCode && scope.siteCodes.includes(siteCode))) return fail('You may not view this site’s petty cash', 403)
  }
  if (entry.book.kind === 'HO' && !isTenantAdmin(request) && !(await hasAllSitesPermission(pdb, actor, 'PETTYCASH_VIEW'))) {
    return fail('HO petty cash is not available to site logins', 403)
  }
  return null
}

/** Returns an error response when the user may not add or remove documents on this entry. */
async function denyWrite(pdb: any, request: NextRequest, actor: string, entry: EntryBook) {
  if (entry.book.kind === 'HO') {
    if (isTenantAdmin(request)) return null
    if (!actor) return fail('You do not have permission to change HO petty cash documents', 403)
    const [create, edit] = await Promise.all([
      hasAllSitesPermission(pdb, actor, 'PETTYCASH_CREATE'),
      hasAllSitesPermission(pdb, actor, 'PETTYCASH_EDIT'),
    ])
    return create || edit ? null : fail('You do not have permission to change HO petty cash documents', 403)
  }
  const siteCode = entry.book.site?.siteCode ?? null
  const denied = await assertPermission(pdb, actor, 'PETTYCASH_EDIT', { request, module: MODULE, siteCode, entityId: String(entry.id) })
  if (!denied.allowed) return fail(denied.reason || 'Not allowed', 403)
  const sites = await siteManagerScope(pdb, actor)
  if (sites !== 'all' && !(siteCode && sites.includes(siteCode))) {
    return fail(`Only the Site Manager of ${siteCode || 'this site'} can add or remove its petty cash documents`, 403)
  }
  return null
}

const summary = (a: { id: number; fileName: string; mimeType: string; size: number; uploadedBy?: string | null; createdAt: Date }) => ({
  id: a.id, fileName: a.fileName, mimeType: a.mimeType, size: a.size, uploadedBy: a.uploadedBy ?? null, createdAt: a.createdAt,
})

export async function GET(request: NextRequest) {
  try {
    const pdb = getDbForRequest(request)
    const actor = actorFor(request)
    const params = new URL(request.url).searchParams

    const id = Number(params.get('id'))
    if (Number.isInteger(id) && id > 0) {
      const att = await pdb.finCashAttachment.findUnique({ where: { id }, select: { fileName: true, mimeType: true, size: true, data: true, entryId: true } })
      if (!att) return fail('Document not found', 404)
      const entry = await loadEntry(pdb, att.entryId)
      if (!entry) return fail('Document not found', 404)
      const denied = await denyRead(pdb, request, actor, entry)
      if (denied) return denied
      const disposition = isInlineMime(att.mimeType) ? 'inline' : 'attachment'
      return new NextResponse(new Uint8Array(att.data), {
        headers: {
          'Content-Type': att.mimeType,
          'Content-Length': String(att.size),
          'Content-Disposition': `${disposition}; filename="${att.fileName.replace(/["\\]/g, '_')}"`,
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'private, no-store',
        },
      })
    }

    const entryId = Number(params.get('entryId'))
    if (!Number.isInteger(entryId) || entryId <= 0) return fail('entryId or id is required')
    const entry = await loadEntry(pdb, entryId)
    if (!entry) return fail('Entry not found', 404)
    const denied = await denyRead(pdb, request, actor, entry)
    if (denied) return denied
    const rows = await pdb.finCashAttachment.findMany({
      where: { entryId },
      select: { id: true, fileName: true, mimeType: true, size: true, uploadedBy: true, createdAt: true },
      orderBy: { id: 'asc' },
    })
    return NextResponse.json({ success: true, data: rows.map(summary) })
  } catch (error) {
    console.error('Error reading cash entry documents:', error)
    return fail('Failed to load documents', 500)
  }
}

export async function POST(request: NextRequest) {
  try {
    const form = await request.formData()
    const entryId = Number(form.get('entryId'))
    const file = form.get('file') as File | null
    if (!Number.isInteger(entryId) || entryId <= 0 || !file) return fail('entryId and file are required')

    const mime = attachmentMimeFor(file.name)
    if (!mime) return fail('File type not allowed. Use PDF, JPG, PNG, WEBP, Word or Excel.', 415)
    if (file.size > MAX_ATTACHMENT_BYTES) return fail('File too large. Maximum size is 10 MB.', 413)

    const pdb = getDbForRequest(request)
    const actor = actorFor(request)
    const entry = await loadEntry(pdb, entryId)
    if (!entry) return fail('Entry not found', 404)
    const denied = await denyWrite(pdb, request, actor, entry)
    if (denied) return denied

    const existing = await pdb.finCashAttachment.count({ where: { entryId } })
    if (existing >= MAX_ATTACHMENTS_PER_ENTRY) return fail(`An entry can have at most ${MAX_ATTACHMENTS_PER_ENTRY} documents`)

    const created = await pdb.finCashAttachment.create({
      data: {
        entryId,
        fileName: file.name.slice(0, 200),
        mimeType: mime,
        size: file.size,
        data: Buffer.from(await file.arrayBuffer()),
        uploadedBy: actor || null,
      },
      select: { id: true, fileName: true, mimeType: true, size: true, uploadedBy: true, createdAt: true },
    })
    return NextResponse.json({ success: true, data: summary(created) }, { status: 201 })
  } catch (error) {
    console.error('Error uploading cash entry document:', error)
    return fail('Failed to upload the document', 500)
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const pdb = getDbForRequest(request)
    const actor = actorFor(request)
    const id = Number(new URL(request.url).searchParams.get('id'))
    if (!Number.isInteger(id) || id <= 0) return fail('id is required')
    const att = await pdb.finCashAttachment.findUnique({ where: { id }, select: { id: true, entryId: true } })
    if (!att) return fail('Document not found', 404)
    const entry = await loadEntry(pdb, att.entryId)
    if (!entry) return fail('Document not found', 404)
    const denied = await denyWrite(pdb, request, actor, entry)
    if (denied) return denied
    await pdb.finCashAttachment.delete({ where: { id } })
    return NextResponse.json({ success: true, data: { id } })
  } catch (error) {
    console.error('Error deleting cash entry document:', error)
    return fail('Failed to delete the document', 500)
  }
}
