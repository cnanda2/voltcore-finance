/**
 * Supporting documents for cash-book entries (HO and Site petty cash): bills,
 * receipts and photos attached to one voucher. Shared by the API route and the
 * entry forms, so the allowed types and limits are defined once.
 */

export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024 // 10 MB per file
export const MAX_ATTACHMENTS_PER_ENTRY = 10

/** Extension → the MIME type the file is stored and served with. The extension decides what is allowed. */
export const ATTACHMENT_TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
}

export const ATTACHMENT_ACCEPT = Object.keys(ATTACHMENT_TYPES).map(ext => `.${ext}`).join(',')

/** Returns the stored MIME type for an allowed file name, or null when the type is not allowed. */
export function attachmentMimeFor(fileName: string): string | null {
  const ext = fileName.includes('.') ? fileName.split('.').pop()!.toLowerCase() : ''
  return ATTACHMENT_TYPES[ext] ?? null
}

/** Browsers can show these inline; anything else is offered as a download. */
export function isInlineMime(mime: string): boolean {
  return mime === 'application/pdf' || mime.startsWith('image/')
}
