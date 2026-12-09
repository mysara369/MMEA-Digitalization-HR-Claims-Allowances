// Checks an uploaded file on the server before anything is stored (ticket 6,
// ARCHITECTURE §4 `POST /applications/{id}/documents`, PILOT-REFERENCE §6
// "file type and size limits on uploads").
//
// The type comes from the file's own bytes, never from its name or the
// browser's Content-Type. Pure functions: no I/O.

/**
 * 4 MB. Vercel refuses a function request body over 4.5 MB, and the form adds
 * a little around the file. The phone page shrinks photos before upload, so a
 * receipt photo fits easily.
 */
export const MAX_UPLOAD_BYTES = 4 * 1024 * 1024

export const ALLOWED_TYPES = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png',
} as const

export type AllowedType = keyof typeof ALLOWED_TYPES

export type FileRefusal = 'empty' | 'too_large' | 'wrong_type' | 'active_content'

export type FileCheck =
  | { ok: true; mimeType: AllowedType; extension: string; pageCount: number | null }
  | { ok: false; refusal: FileRefusal; message: string }

const startsWith = (b: Uint8Array, sig: number[]) => sig.every((v, i) => b[i] === v)

/** The file's real type from its first bytes, or null if it is none we accept. */
export function sniffType(bytes: Uint8Array): AllowedType | null {
  if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) return 'application/pdf' // %PDF-
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg'
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png'
  return null
}

function latin1(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1')
}

/**
 * Pages in a PDF, for the paper-avoided KPI (an estimate, ARCHITECTURE §5).
 * Counts page objects; null if none can be found (e.g. compressed object
 * streams), rather than guessing.
 */
export function pdfPageCount(bytes: Uint8Array): number | null {
  const n = latin1(bytes).match(/\/Type\s*\/Page(?![a-zA-Z])/g)?.length ?? 0
  return n > 0 ? Math.min(n, 32767) : null
}

/**
 * Scripts in a PDF can run in some viewers. Claim documents never need them,
 * so a PDF with JavaScript or a launch action is refused.
 */
export function pdfHasActiveContent(bytes: Uint8Array): boolean {
  // A JavaScript action always names `/S /JavaScript`; `/JS` alone is too
  // short to test for (it turns up by chance in compressed data).
  return /\/(JavaScript|Launch)(?![a-zA-Z])/.test(latin1(bytes))
}

export function checkUploadedFile(bytes: Uint8Array): FileCheck {
  if (bytes.byteLength === 0) return { ok: false, refusal: 'empty', message: 'The file is empty.' }
  if (bytes.byteLength > MAX_UPLOAD_BYTES) return { ok: false, refusal: 'too_large', message: 'The file is larger than 4 MB. Take the photo again or scan at a lower quality.' }
  const mimeType = sniffType(bytes)
  if (!mimeType) return { ok: false, refusal: 'wrong_type', message: 'Upload a PDF, JPEG or PNG file.' }
  if (mimeType === 'application/pdf') {
    if (pdfHasActiveContent(bytes)) return { ok: false, refusal: 'active_content', message: 'This PDF contains scripts and cannot be accepted. Print it to a new PDF or upload a photo.' }
    return { ok: true, mimeType, extension: ALLOWED_TYPES[mimeType], pageCount: pdfPageCount(bytes) }
  }
  return { ok: true, mimeType, extension: ALLOWED_TYPES[mimeType], pageCount: 1 }
}

/**
 * "123", "123.4", "1,234.56", "RM 1,234.56" → whole sen. Null if it isn't a
 * plain non-negative amount with at most two decimals. Integer arithmetic
 * only (AGENTS.md: money is whole sen, never a float).
 */
export function parseRinggitToSen(input: string): number | null {
  const s = input.trim().replace(/^RM\s*/i, '')
  const m = /^(\d{1,3}(?:,\d{3})+|\d{1,10})(?:\.(\d{1,2}))?$/.exec(s)
  if (!m) return null
  const ringgit = Number(m[1]!.replace(/,/g, ''))
  const sen = Number((m[2] ?? '').padEnd(2, '0'))
  const total = ringgit * 100 + sen
  return Number.isSafeInteger(total) ? total : null
}
