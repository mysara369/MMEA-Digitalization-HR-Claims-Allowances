// /api/v1 routes for applications, documents and dependants (ticket 6,
// ARCHITECTURE §4). Plain Request → Response functions over the domain in
// applications.ts, so the routes stay thin and the tests drive exactly what
// the deployment runs.
//
// Every route goes through `withApiAuth` (401, API rate limit, 403). Writes
// also refuse cross-site requests. Errors answer with a helpful message; the
// private log gets ids and outcomes only, never a link, a file name, a
// patient's name or a document's content.
import type { PersonnelSource } from '../adapters/personnel/personnel-source.ts'
import { PersonnelSourceError } from '../adapters/personnel/personnel-source.ts'
import type { DocumentStore } from '../adapters/storage/document-store.ts'
import {
  addDocument,
  ApplicationError,
  createApplication,
  createInput,
  documentLink,
  getOwnApplication,
  removeDocument,
  saveDraft,
  submitApplication,
  type ApplicationErrorCode,
  type Channel,
} from './applications.ts'
import { MESSAGES, sameOrigin, withApiAuth, type AuthDeps } from './auth/handlers.ts'
import { getReview, ReviewError } from './review.ts'
import type { Principal } from './auth/principal.ts'
import { hitRateLimit, LIMITS, type AppDb } from './rate-limit.ts'
import { MAX_UPLOAD_BYTES } from './upload-file.ts'

export interface ApplicationDeps extends AuthDeps {
  /** Null when no document store is configured: uploads and links answer "not available". */
  store: DocumentStore | null
  personnel: PersonnelSource | null
}

const json = (body: unknown, status: number, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { 'cache-control': 'no-store', ...headers } })

const STATUS: Record<ApplicationErrorCode, number> = {
  not_found: 404,
  forbidden: 403,
  invalid: 400,
  not_editable: 409,
  incomplete: 422,
  service_closed: 409,
  file_refused: 422,
  storage_unavailable: 503,
}

const defaultLog = (event: Record<string, unknown>) => console.info(JSON.stringify(event))

/** Phone or desktop, for the accessibility KPI. From the browser's own hints; never trusted for anything else. */
export function channelOf(request: Request): Channel {
  if (request.headers.get('sec-ch-ua-mobile') === '?1') return 'phone'
  return /Mobi|Android|iPhone|iPad|iPod/i.test(request.headers.get('user-agent') ?? '') ? 'phone' : 'desktop'
}

async function readJson(request: Request): Promise<unknown> {
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) throw new ApplicationError('invalid', 'Send the form as JSON.')
  try {
    return await request.json()
  } catch {
    throw new ApplicationError('invalid', 'The form could not be read.')
  }
}

/** Runs one guarded handler, mapping domain refusals to status codes. */
function guarded(
  request: Request,
  deps: ApplicationDeps,
  opts: { write: boolean },
  handler: (p: Principal, db: AppDb) => Promise<Response>,
): Promise<Response> {
  if (opts.write && !sameOrigin(request)) return Promise.resolve(json({ error: MESSAGES.forbidden }, 403))
  return withApiAuth(request, deps, ['applicant', 'verifier', 'approver', 'finance'], async (p, db) => {
    try {
      return await handler(p, db)
    } catch (e) {
      if (e instanceof ApplicationError) {
        return json(e.code === 'incomplete' ? { error: e.message, missing: e.missing } : { error: e.message }, STATUS[e.code])
      }
      throw e
    }
  })
}

const applicantOnly = (p: Principal) => {
  if (!p.roles.some((r) => r.role === 'applicant')) throw new ApplicationError('forbidden', MESSAGES.forbidden)
}

/** POST /api/v1/applications: start a draft. Body: `{ serviceCode }`. */
export function handleCreateApplication(request: Request, deps: ApplicationDeps): Promise<Response> {
  return guarded(request, deps, { write: true }, async (p, db) => {
    applicantOnly(p)
    const body = createInput.safeParse(await readJson(request))
    if (!body.success) throw new ApplicationError('invalid', 'Choose a service.')
    const { id } = await createApplication(db, p, body.data.serviceCode, channelOf(request))
    return json({ id }, 201, { location: `/api/v1/applications/${id}` })
  })
}

/**
 * GET /api/v1/applications/{id}: the applicant's own application with its
 * checklist, answers and documents; or, for staff in scope, the review view
 * with history and the actions open to them (ticket 7). "Not found" otherwise.
 */
export function handleGetApplication(request: Request, deps: ApplicationDeps, id: string): Promise<Response> {
  return guarded(request, deps, { write: false }, async (p, db) => {
    try {
      return json({ application: await getOwnApplication(db, p, id) }, 200)
    } catch (e) {
      if (!(e instanceof ApplicationError && e.code === 'not_found')) throw e
    }
    try {
      return json({ review: await getReview(db, p, id) }, 200)
    } catch (e) {
      if (e instanceof ReviewError && e.code === 'not_found') throw new ApplicationError('not_found', 'Application not found.')
      throw e
    }
  })
}

/** PATCH /api/v1/applications/{id}: save the draft's answers and amount. */
export function handleSaveDraft(request: Request, deps: ApplicationDeps, id: string): Promise<Response> {
  return guarded(request, deps, { write: true }, async (p, db) => json({ application: await saveDraft(db, p, id, (await readJson(request)) as never) }, 200))
}

/** POST /api/v1/applications/{id}/submit: completeness check, then Submitted. */
export function handleSubmit(request: Request, deps: ApplicationDeps, id: string): Promise<Response> {
  return guarded(request, deps, { write: true }, async (p, db) => {
    const result = await submitApplication(db, p, id, (await readJson(request)) as never, channelOf(request))
    return json(result, 200)
  })
}

/**
 * POST /api/v1/applications/{id}/documents: multipart form with `docType`
 * (the checklist item) and `file`. Limited to 30 uploads an hour per user.
 */
export function handleUpload(request: Request, deps: ApplicationDeps, id: string): Promise<Response> {
  const log = deps.log ?? defaultLog
  return guarded(request, deps, { write: true }, async (p, db) => {
    applicantOnly(p)
    const limit = await hitRateLimit(db, LIMITS.uploadPerUser, p.userId, (deps.now ?? (() => new Date()))())
    if (!limit.allowed) return json({ error: 'Too many uploads. Please wait and try again later.' }, 429, { 'retry-after': String(limit.retryAfterSeconds) })
    if (!deps.store) {
      log({ event: 'document_upload', outcome: 'not_configured' })
      throw new ApplicationError('storage_unavailable', 'Uploads are not available right now. Please try again later.')
    }
    // Refuse an oversized body before reading it. The form adds a little around the file.
    // Browsers always send Content-Length for a form upload; without it the body can't be bounded before reading.
    const lengthHeader = request.headers.get('content-length')
    if (lengthHeader === null || !/^\d{1,12}$/.test(lengthHeader)) return json({ error: 'Send the file as a normal form upload.' }, 411)
    const length = Number(lengthHeader)
    if (length > MAX_UPLOAD_BYTES + 64 * 1024) throw new ApplicationError('file_refused', 'The file is larger than 4 MB. Take the photo again or scan at a lower quality.')
    if (!request.headers.get('content-type')?.toLowerCase().startsWith('multipart/form-data')) throw new ApplicationError('invalid', 'Send the file as a form upload.')
    let form: FormData
    try {
      form = await request.formData()
    } catch {
      throw new ApplicationError('invalid', 'The upload could not be read. Please try again.')
    }
    const docType = form.get('docType')
    const file = form.get('file')
    if (typeof docType !== 'string' || !(file instanceof Blob)) throw new ApplicationError('invalid', 'Choose a file and the checklist item it is for.')
    if (file.size > MAX_UPLOAD_BYTES) throw new ApplicationError('file_refused', 'The file is larger than 4 MB. Take the photo again or scan at a lower quality.')
    const doc = await addDocument(db, deps.store, p, id, docType.slice(0, 40), new Uint8Array(await file.arrayBuffer()), log)
    return json({ document: doc }, 201)
  })
}

/** DELETE /api/v1/applications/{id}/documents/{documentId}: take a document off a draft. Nothing is deleted from storage. */
export function handleRemoveDocument(request: Request, deps: ApplicationDeps, id: string, documentId: string): Promise<Response> {
  return guarded(request, deps, { write: true }, async (p, db) => {
    await removeDocument(db, p, id, documentId)
    return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } })
  })
}

/**
 * GET /api/v1/documents/{id}/link: a 5-minute read-only link, after the role
 * and sensitivity check. "Not found" when the caller may not open it.
 */
export function handleDocumentLink(request: Request, deps: ApplicationDeps, documentId: string): Promise<Response> {
  const log = deps.log ?? defaultLog
  return guarded(request, deps, { write: false }, async (p, db) => {
    if (!deps.store) throw new ApplicationError('storage_unavailable', 'Documents are not available right now. Please try again later.')
    return json(await documentLink(db, deps.store, p, documentId, { now: (deps.now ?? (() => new Date()))(), log }), 200)
  })
}

/**
 * GET /api/v1/me/dependants: the signed-in applicant's dependants from the
 * HRMIS family record, through the adapter. Read on demand, never stored.
 */
export function handleMyDependants(request: Request, deps: ApplicationDeps): Promise<Response> {
  const log = deps.log ?? defaultLog
  return guarded(request, deps, { write: false }, async (p) => {
    applicantOnly(p)
    if (!deps.personnel) return json({ error: 'Family records are not available right now.' }, 503)
    try {
      const list = await deps.personnel.getDependants(p.serviceNo)
      return json({ dependants: (list ?? []).map((d) => ({ dependantId: d.dependantId, fullName: d.fullName, relationship: d.relationship })) }, 200)
    } catch (e) {
      if (e instanceof PersonnelSourceError) {
        log({ event: 'dependants', outcome: 'source_error', reason: e.reason })
        return json({ error: 'Family records are not available right now. You can type the name instead.' }, 503)
      }
      throw e
    }
  })
}
