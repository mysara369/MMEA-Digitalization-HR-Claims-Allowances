// Applications: create, save, upload, submit, and document links (ticket 6;
// ARCHITECTURE §3 New application, §4, §5 `applications`,
// `application_documents`, §6, §7 object storage).
//
// Rules kept here:
// - Every read and write checks the signed-in user. An application that isn't
//   yours, or that doesn't exist, is "not found" either way, so ids can't be
//   probed.
// - The checklist, conditions, document sensitivity and who may open each
//   sensitivity come from the rule version: the version in force while the
//   application is a draft, and the version pinned at first submit after that.
// - Amounts are parsed to whole sen on the server. Sensitivity is taken from
//   the checklist item, never from the browser.
// - Submit locks the application row and writes the status and its audit
//   event in one transaction (§5 database guards).
// - Nothing is deleted: removing a document marks its row. Links are never
//   logged or stored.
import { randomUUID, createHash } from 'node:crypto'
import { and, asc, count, desc, eq, isNull, sql } from 'drizzle-orm'
import { z } from 'zod'
import type { DocumentStore } from '../adapters/storage/document-store.ts'
import * as schema from '../db/schema.ts'
import {
  FIELD_PATTERN,
  missingItems,
  needsPatientName,
  PATIENT_NAME_FIELD,
  PATIENT_NAME_MAX,
  questionsFor,
  VALUE_PATTERN,
  type Question,
} from '../lib/form-fields.ts'
import { hasRole, type Principal, type Role } from './auth/principal.ts'
import type { AppDb } from './rate-limit.ts'
import { routesOf } from './routes.ts'
import { getRuleVersion, getRuleVersionInForce, malaysiaDate, toEngineRule, type RuleVersion } from './rules.ts'
import { assertServiceOpen, ServiceError, toRulesView, type RulesView } from './services.ts'
import { notifyTransition } from './notifications.ts'
import { holderLabel, mayViewAsStaff, WAITING_STATUSES, type StepLike } from './step-access.ts'
import { CLAIM_PAID, claimPaidPayload } from './payment.ts'
import { checkUploadedFile, parseRinggitToSen } from './upload-file.ts'
import { decideTransition, FORWARD_ACTIONS, type Action } from './workflow.ts'

export type Channel = (typeof schema.channel.enumValues)[number]
type Status = (typeof schema.applicationStatus.enumValues)[number]

/** How long a document link works. Short: it is opened at once, and it can't be revoked. */
export const LINK_TTL_SECONDS = 5 * 60

export type ApplicationErrorCode =
  | 'not_found'
  | 'forbidden'
  | 'invalid'
  | 'not_editable'
  | 'incomplete'
  | 'service_closed'
  | 'file_refused'
  | 'storage_unavailable'

export class ApplicationError extends Error {
  readonly code: ApplicationErrorCode
  /** For `incomplete`: the required items still missing, in checklist order. */
  readonly missing: { key: string; label: string }[]
  constructor(code: ApplicationErrorCode, message: string, missing: { key: string; label: string }[] = []) {
    super(message)
    this.name = 'ApplicationError'
    this.code = code
    this.missing = missing
  }
}

const NOT_FOUND = 'Application not found.'
/** Storage is never deleted from, so cap what one application can hold. */
export const MAX_DOCUMENTS_PER_APPLICATION = 40
export const MAX_DOCUMENTS_PER_ITEM = 10
/** Unsubmitted drafts one applicant may have open at once. */
export const MAX_OPEN_DRAFTS = 10
const EDITABLE: readonly Status[] = ['draft', 'returned']

// ---------------------------------------------------------------------------
// Input schemas (Zod). Shapes only; values are checked against the rule
// version below.
// ---------------------------------------------------------------------------

export const formInput = z.record(z.string().regex(FIELD_PATTERN), z.string().trim().max(PATIENT_NAME_MAX)).refine((r) => Object.keys(r).length <= 20, 'Too many answers')

export const draftInput = z.strictObject({
  /** Always the whole form: saving replaces the answers, so a missing form is refused rather than wiping them. */
  form: formInput,
  /** Ringgit as typed, e.g. "1,234.50". Parsed to whole sen on the server. */
  claimedAmount: z.string().trim().max(20).optional(),
})

export type DraftInput = z.input<typeof draftInput>

export const createInput = z.strictObject({ serviceCode: z.string().max(30) })

// ---------------------------------------------------------------------------
// Loading, with the ownership check
// ---------------------------------------------------------------------------

type AppRow = typeof schema.applications.$inferSelect

export interface Loaded {
  app: AppRow
  serviceCode: string
  serviceName: string
}

/** Any application by id, with no access check: callers check ownership (here) or assignment (review.ts). */
export async function loadApplication(db: AppDb, id: string, opts: { lock?: boolean } = {}): Promise<Loaded | null> {
  if (!z.uuid().safeParse(id).success) return null
  const q = db
    .select({ app: schema.applications, serviceCode: schema.services.code, serviceName: schema.services.name })
    .from(schema.applications)
    .innerJoin(schema.services, eq(schema.services.id, schema.applications.serviceId))
    .where(eq(schema.applications.id, id))
  const [row] = opts.lock ? await q.for('update', { of: schema.applications }) : await q
  return row ?? null
}

/** The applicant's own application, or "not found". */
async function loadOwn(db: AppDb, p: Principal, id: string, opts: { lock?: boolean } = {}): Promise<Loaded> {
  const row = await loadApplication(db, id, opts)
  if (!row || row.app.applicantUserId !== p.userId || !hasRole(p, 'applicant')) throw new ApplicationError('not_found', NOT_FOUND)
  return row
}

/** The pinned version once submitted; the version in force today while a draft. */
export async function rulesFor(db: AppDb, l: Loaded, onDate: string = malaysiaDate()): Promise<RuleVersion> {
  const v = l.app.ruleVersionId ? await getRuleVersion(db, l.app.ruleVersionId) : await getRuleVersionInForce(db, l.serviceCode, onDate)
  if (!v) throw new ApplicationError('service_closed', 'This service has no published rules in force, so the application cannot continue.')
  return v
}

function assertEditable(app: AppRow) {
  if (!EDITABLE.includes(app.status)) throw new ApplicationError('not_editable', 'This application has been submitted and can no longer be changed.')
}

// ---------------------------------------------------------------------------
// Form answers and amount
// ---------------------------------------------------------------------------

/**
 * Keeps only answers the rule version asks for, with allowed values, plus the
 * patient's name where the answers need it. `complete` also requires every
 * question to be answered (submit); a draft may be partial.
 */
export function checkForm(questions: readonly Question[], raw: Record<string, string>, complete: boolean): Record<string, string> {
  const out: Record<string, string> = {}
  for (const q of questions) {
    const v = raw[q.field]?.trim()
    if (!v) {
      if (complete) throw new ApplicationError('invalid', `Answer: ${q.label}`)
      continue
    }
    if (!VALUE_PATTERN.test(v) || !q.options.some((o) => o.value === v)) throw new ApplicationError('invalid', `That answer isn't one of the options: ${q.label}`)
    out[q.field] = v
  }
  for (const key of Object.keys(raw)) {
    if (key !== PATIENT_NAME_FIELD && !questions.some((q) => q.field === key)) throw new ApplicationError('invalid', 'The form has an answer this service does not ask for.')
  }
  if (needsPatientName(questions, out)) {
    const name = raw[PATIENT_NAME_FIELD]?.trim().replace(/\s+/g, ' ')
    if (name) out[PATIENT_NAME_FIELD] = name
    else if (complete) throw new ApplicationError('invalid', "Enter the patient's name.")
  }
  return out
}

/** Services whose route ends in a payment need an amount; a pre-approval or hand-over may leave it empty. */
function needsAmount(v: RuleVersion): boolean {
  return v.steps.some((s) => s.allowedActions.includes('mark_paid'))
}

function parseAmount(raw: string | undefined, required: boolean): number | null {
  if (raw === undefined || raw === '') {
    if (required) throw new ApplicationError('invalid', 'Enter the amount you are claiming.')
    return null
  }
  const sen = parseRinggitToSen(raw)
  if (sen === null) throw new ApplicationError('invalid', 'Enter the amount in ringgit, for example 120.50.')
  if (required && sen === 0) throw new ApplicationError('invalid', 'The amount must be more than RM 0.00.')
  return sen
}

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

export interface DocumentView {
  id: string
  /** The checklist item this document is for. */
  docType: string
  medical: boolean
  mimeType: string
  sizeBytes: number
  pageCount: number | null
  uploadedAt: string
}

export interface ApplicationView {
  id: string
  status: Status
  service: { code: string; name: string }
  applicant: { serviceNo: string; fullName: string; rcCode: string; rcName: string }
  /** The rules this application is checked against (pinned, or in force while a draft). */
  rules: RulesView
  questions: Question[]
  form: Record<string, string>
  /** Whole sen; null while not entered. */
  claimedSen: number | null
  /** Whole sen, once approved (ticket 8). */
  approvedSen: number | null
  amountRequired: boolean
  documents: DocumentView[]
  /** Required items still without a document, for these answers. */
  missing: { key: string; label: string }[]
  createdAt: string
  submittedAt: string | null
  /** While Returned: why, from the latest return event (ticket 7), so the applicant knows what to fix. */
  lastReturn: { reasonCode: string; reasonLabel: string; comment: string; at: string } | null
  /** Once rejected: why (ticket 8). */
  rejection: { reasonCode: string; reasonLabel: string; comment: string; at: string } | null
  /** Once approved: when, and the approver's comment with the amounts (ticket 8). */
  approval: { comment: string; at: string } | null
  /** Once Finance has marked it paid (ticket 9): the amount and the date Finance paid it (Malaysian date). */
  payment: { paidSen: number; paidOn: string } | null
}

async function activeDocuments(db: AppDb, applicationId: string) {
  return db
    .select()
    .from(schema.applicationDocuments)
    .where(and(eq(schema.applicationDocuments.applicationId, applicationId), isNull(schema.applicationDocuments.removedAt)))
    .orderBy(asc(schema.applicationDocuments.createdAt))
}

/** The application as its owner sees it. Staff screens build on it after their own access check (review.ts). */
export async function viewOf(db: AppDb, l: Loaded): Promise<ApplicationView> {
  const v = await rulesFor(db, l)
  const [who] = await db
    .select({ serviceNo: schema.users.serviceNo, fullName: schema.personnelRef.fullName, rcCode: schema.responsibilityCentres.code, rcName: schema.responsibilityCentres.name })
    .from(schema.users)
    .innerJoin(schema.personnelRef, eq(schema.personnelRef.serviceNo, schema.users.serviceNo))
    .innerJoin(schema.responsibilityCentres, eq(schema.responsibilityCentres.id, l.app.rcId))
    .where(eq(schema.users.id, l.app.applicantUserId))
  const docs = await activeDocuments(db, l.app.id)
  const form = l.app.formData ?? {}
  // The latest event that explains where it stands: the return, the rejection or the approval.
  const explains = l.app.status === 'returned' ? 'return' : l.app.status === 'rejected' ? 'reject' : l.app.status === 'sent_to_finance' || l.app.status === 'completed' ? 'approve' : null
  const [ev] = explains
    ? await db
        .select({ reasonCode: schema.workflowEvents.reasonCode, comment: schema.workflowEvents.comment, at: schema.workflowEvents.createdAt })
        .from(schema.workflowEvents)
        .where(and(eq(schema.workflowEvents.applicationId, l.app.id), eq(schema.workflowEvents.action, explains)))
        .orderBy(desc(schema.workflowEvents.createdAt), desc(schema.workflowEvents.id))
        .limit(1)
    : []
  const reasoned = ev && {
    reasonCode: ev.reasonCode ?? '',
    reasonLabel: v.returnReasonCodes.find((r) => r.code === ev.reasonCode)?.label ?? ev.reasonCode ?? '',
    comment: ev.comment ?? '',
    at: ev.at.toISOString(),
  }
  const amountRequired = needsAmount(v)
  const [paid] =
    l.app.status === 'completed'
      ? await db
          .select({ payload: schema.integrationOutbox.payload })
          .from(schema.integrationOutbox)
          .where(and(eq(schema.integrationOutbox.applicationId, l.app.id), eq(schema.integrationOutbox.recordType, CLAIM_PAID)))
          .limit(1)
      : []
  const payment = paid ? claimPaidPayload.parse(paid.payload) : null
  return {
    id: l.app.id,
    status: l.app.status,
    service: { code: l.serviceCode, name: l.serviceName },
    applicant: who!,
    rules: toRulesView(v),
    questions: questionsFor(v.checklist),
    form,
    // A draft row holds 0 until an amount is saved; show that as "not entered" where an amount is needed.
    claimedSen: l.app.status === 'draft' && l.app.claimedSen === 0 && amountRequired ? null : l.app.claimedSen,
    approvedSen: l.app.approvedSen,
    amountRequired,
    documents: docs.map((d) => ({
      id: d.id,
      docType: d.docType,
      medical: d.sensitivity === 'medical',
      mimeType: d.mimeType,
      sizeBytes: d.sizeBytes,
      pageCount: d.pageCount,
      uploadedAt: d.createdAt.toISOString(),
    })),
    missing: missingItems(v.checklist, form, new Set(docs.map((d) => d.docType))).map((i) => ({ key: i.key, label: i.label })),
    createdAt: l.app.createdAt.toISOString(),
    submittedAt: l.app.submittedAt?.toISOString() ?? null,
    lastReturn: explains === 'return' && reasoned ? reasoned : null,
    rejection: explains === 'reject' && reasoned ? reasoned : null,
    approval: explains === 'approve' && reasoned ? { comment: reasoned.comment, at: reasoned.at } : null,
    payment: payment && { paidSen: payment.paidSen, paidOn: payment.paidOn },
  }
}

export interface TimelineEntry {
  at: string
  action: Action
  /** "You", or the step's role and office. Never an officer's name. */
  by: string
  reasonLabel: string | null
  /** Only comments written for the applicant: return, reject and approve. */
  comment: string | null
}

/** The owner's view: who has it now, and every dated step (ticket 10). */
export interface OwnApplicationView extends ApplicationView {
  /** Null once it is closed. */
  holder: string | null
  timeline: TimelineEntry[]
}

/** Who has the application now, in words for the applicant. Null once nobody needs to act. */
function currentHolder(app: Pick<AppRow, 'status' | 'currentStep'>, steps: readonly StepLike[], rcCode: string): string | null {
  if (app.status === 'draft') return 'You (not submitted yet)'
  if (app.status === 'returned') return 'You (to correct)'
  if (!(WAITING_STATUSES as readonly Status[]).includes(app.status) || app.currentStep === null) return null
  return holderLabel(steps, app.currentStep, rcCode)
}

/** Officers are told the applicant sees these comments. A verify or mark_paid comment stays in the audit trail. */
const SHARED_COMMENTS: readonly Action[] = ['return', 'reject', 'approve']

/**
 * The applicant's timeline, oldest first. Events don't store the step, so it
 * is replayed: a submit starts at the first step, a forward action moves on one.
 */
export function buildTimeline(
  events: readonly { action: Action; comment: string | null; reasonCode: string | null; createdAt: Date }[],
  rule: { steps: readonly StepLike[]; returnReasonCodes: readonly schema.ReasonCode[] },
  rcCode: string,
): TimelineEntry[] {
  const order = rule.steps.map((s) => s.stepOrder).sort((a, b) => a - b)
  let at = 0
  return events.map((e) => {
    const own = e.action === 'create' || e.action === 'submit'
    const by = own ? 'You' : holderLabel(rule.steps, order[at] ?? -1, rcCode)
    if (e.action === 'submit') at = 0
    else if ((FORWARD_ACTIONS as readonly Action[]).includes(e.action)) at += 1
    return {
      at: e.createdAt.toISOString(),
      action: e.action,
      by,
      reasonLabel: e.reasonCode ? (rule.returnReasonCodes.find((r) => r.code === e.reasonCode)?.label ?? e.reasonCode) : null,
      comment: SHARED_COMMENTS.includes(e.action) ? e.comment : null,
    }
  })
}

export async function getOwnApplication(db: AppDb, p: Principal, id: string): Promise<OwnApplicationView> {
  const l = await loadOwn(db, p, id)
  const view = await viewOf(db, l)
  const v = await rulesFor(db, l)
  const events = await db
    .select({ action: schema.workflowEvents.action, comment: schema.workflowEvents.comment, reasonCode: schema.workflowEvents.reasonCode, createdAt: schema.workflowEvents.createdAt })
    .from(schema.workflowEvents)
    .where(eq(schema.workflowEvents.applicationId, l.app.id))
    .orderBy(asc(schema.workflowEvents.createdAt), asc(schema.workflowEvents.id))
  return { ...view, holder: currentHolder(l.app, v.steps, view.applicant.rcCode), timeline: buildTimeline(events, v, view.applicant.rcCode) }
}

export interface ApplicationSummary {
  id: string
  serviceName: string
  status: Status
  /** Completed by Finance marking it paid, so the page says "Paid" (§6). */
  paid: boolean
  claimedSen: number
  createdAt: string
  submittedAt: string | null
  /** Who has it now, in words; null once it is closed. */
  holder: string | null
  /** While Returned: the latest return's reason and the officer's comment. */
  toFix: { reasonLabel: string; comment: string } | null
}

/** The applicant's own applications: returned ones first, because they wait for the applicant, then newest first. */
export async function listOwnApplications(db: AppDb, p: Principal): Promise<ApplicationSummary[]> {
  if (!hasRole(p, 'applicant')) return []
  const paid = sql<boolean>`EXISTS (SELECT 1 FROM ${schema.workflowEvents} e WHERE e.application_id = ${schema.applications.id} AND e.action = 'mark_paid')`
  const returnedFor = sql<string | null>`(SELECT e.reason_code FROM ${schema.workflowEvents} e WHERE e.application_id = ${schema.applications.id} AND e.action = 'return' ORDER BY e.id DESC LIMIT 1)`
  const returnComment = sql<string | null>`(SELECT e.comment FROM ${schema.workflowEvents} e WHERE e.application_id = ${schema.applications.id} AND e.action = 'return' ORDER BY e.id DESC LIMIT 1)`
  const rows = await db
    .select({ app: schema.applications, serviceName: schema.services.name, rcCode: schema.responsibilityCentres.code, reasonCodes: schema.serviceRuleVersions.returnReasonCodes, returnedFor, returnComment, paid })
    .from(schema.applications)
    .innerJoin(schema.services, eq(schema.services.id, schema.applications.serviceId))
    .innerJoin(schema.responsibilityCentres, eq(schema.responsibilityCentres.id, schema.applications.rcId))
    .leftJoin(schema.serviceRuleVersions, eq(schema.serviceRuleVersions.id, schema.applications.ruleVersionId))
    .where(eq(schema.applications.applicantUserId, p.userId))
    .orderBy(desc(sql`${schema.applications.status} = 'returned'`), desc(schema.applications.createdAt))
    .limit(100)
  const steps = await routesOf(db, rows.map((r) => r.app.ruleVersionId))
  return rows.map((r) => ({
    id: r.app.id,
    serviceName: r.serviceName,
    status: r.app.status,
    paid: r.app.status === 'completed' && r.paid,
    claimedSen: r.app.claimedSen,
    createdAt: r.app.createdAt.toISOString(),
    submittedAt: r.app.submittedAt?.toISOString() ?? null,
    holder: currentHolder(r.app, steps(r.app.ruleVersionId), r.rcCode),
    toFix: r.app.status === 'returned' ? { reasonLabel: r.reasonCodes?.find((c) => c.code === r.returnedFor)?.label ?? r.returnedFor ?? '', comment: r.returnComment ?? '' } : null,
  }))
}

// ---------------------------------------------------------------------------
// Create, save, upload, remove
// ---------------------------------------------------------------------------

/**
 * Starts a draft for an open service, in the applicant's own RC (from the
 * read-only HRMIS copy). The `create` event and the row are written together.
 */
export async function createApplication(db: AppDb, p: Principal, serviceCode: string, channel: Channel): Promise<{ id: string }> {
  let serviceId: number
  try {
    ;({ serviceId } = await assertServiceOpen(db, serviceCode))
  } catch (e) {
    if (e instanceof ServiceError) throw new ApplicationError(e.code === 'unknown_service' ? 'not_found' : 'service_closed', e.message)
    throw e
  }
  if (!hasRole(p, 'applicant', { rcId: p.rcId, serviceId })) throw new ApplicationError('forbidden', 'Your role does not include applying for this service.')
  const [{ drafts } = { drafts: 0 }] = await db
    .select({ drafts: count() })
    .from(schema.applications)
    .where(and(eq(schema.applications.applicantUserId, p.userId), eq(schema.applications.status, 'draft')))
  if (drafts >= MAX_OPEN_DRAFTS) throw new ApplicationError('invalid', `You already have ${MAX_OPEN_DRAFTS} drafts. Submit or continue one of them first.`)
  return db.transaction(async (tx) => {
    const [app] = await tx.insert(schema.applications).values({ applicantUserId: p.userId, rcId: p.rcId, serviceId }).returning({ id: schema.applications.id })
    await tx.insert(schema.workflowEvents).values({ applicationId: app!.id, actorUserId: p.userId, actorRole: 'applicant', action: 'create', fromStatus: null, toStatus: 'draft', channel })
    return { id: app!.id }
  })
}

/** Saves answers and the amount on a Draft or Returned application. Not a status change, so no audit event. */
export async function saveDraft(db: AppDb, p: Principal, id: string, input: DraftInput): Promise<ApplicationView> {
  const body = draftInput.safeParse(input)
  if (!body.success) throw new ApplicationError('invalid', 'The form could not be read. Check your answers and try again.')
  return db.transaction(async (tx) => {
    const l = await loadOwn(tx, p, id, { lock: true })
    assertEditable(l.app)
    const v = await rulesFor(tx, l)
    const form = checkForm(questionsFor(v.checklist), body.data.form, false)
    const sen = parseAmount(body.data.claimedAmount, false)
    await tx
      .update(schema.applications)
      .set({ formData: form, ...(sen === null ? {} : { claimedSen: sen }) })
      .where(eq(schema.applications.id, l.app.id))
    return viewOf(tx, { ...l, app: { ...l.app, formData: form, claimedSen: sen ?? l.app.claimedSen } })
  })
}

/**
 * Stores one uploaded file for a checklist item. The file is checked (size,
 * real type, no scripts) before anything is stored; the row is written only
 * if the application is still editable once the file is stored.
 */
export async function addDocument(
  db: AppDb,
  store: DocumentStore,
  p: Principal,
  id: string,
  docType: string,
  bytes: Uint8Array,
  log: (e: Record<string, unknown>) => void = () => {},
): Promise<DocumentView> {
  const l = await loadOwn(db, p, id)
  assertEditable(l.app)
  const v = await rulesFor(db, l)
  const item = v.checklist.find((i) => i.key === docType)
  if (!item) throw new ApplicationError('invalid', 'Choose which checklist item this document is for.')

  const file = checkUploadedFile(bytes)
  if (!file.ok) throw new ApplicationError('file_refused', file.message)

  // The key holds no name, service number or file name: only ids the server chose.
  const key = `applications/${l.app.id}/${randomUUID()}.${file.extension}`
  try {
    await store.put(key, bytes, file.mimeType)
  } catch {
    throw new ApplicationError('storage_unavailable', 'Uploads are not available right now. Please try again later.')
  }

  const doc = await db.transaction(async (tx) => {
    const locked = await loadOwn(tx, p, id, { lock: true })
    assertEditable(locked.app)
    const current = await activeDocuments(tx, l.app.id)
    if (current.length >= MAX_DOCUMENTS_PER_APPLICATION) throw new ApplicationError('invalid', `An application can hold up to ${MAX_DOCUMENTS_PER_APPLICATION} files. Remove one first.`)
    if (current.filter((d) => d.docType === item.key).length >= MAX_DOCUMENTS_PER_ITEM) {
      throw new ApplicationError('invalid', `Up to ${MAX_DOCUMENTS_PER_ITEM} files per checklist item. Combine pages into one PDF, or remove one first.`)
    }
    const [row] = await tx
      .insert(schema.applicationDocuments)
      .values({
        applicationId: l.app.id,
        storageKey: key,
        docType: item.key,
        sensitivity: item.sensitivity,
        mimeType: file.mimeType,
        sizeBytes: bytes.byteLength,
        sha256: createHash('sha256').update(bytes).digest('hex'),
        pageCount: file.pageCount,
        uploadedBy: p.userId,
      })
      .returning()
    return row!
  }).catch((e: unknown) => {
    // The stored file has no row: it is unreachable (no link can name it). Logged without the key.
    log({ event: 'document_upload', outcome: 'orphaned_file', applicationId: l.app.id })
    throw e
  })
  log({ event: 'document_upload', outcome: 'ok', applicationId: l.app.id, documentId: doc.id, store: store.storeName })
  return {
    id: doc.id,
    docType: doc.docType,
    medical: doc.sensitivity === 'medical',
    mimeType: doc.mimeType,
    sizeBytes: doc.sizeBytes,
    pageCount: doc.pageCount,
    uploadedAt: doc.createdAt.toISOString(),
  }
}

/** Takes a document off a Draft or Returned application. The row and the file stay (decision 12). */
export async function removeDocument(db: AppDb, p: Principal, id: string, documentId: string): Promise<void> {
  if (!z.uuid().safeParse(documentId).success) throw new ApplicationError('not_found', 'Document not found.')
  await db.transaction(async (tx) => {
    const l = await loadOwn(tx, p, id, { lock: true })
    assertEditable(l.app)
    const done = await tx
      .update(schema.applicationDocuments)
      .set({ removedAt: new Date() })
      .where(
        and(
          eq(schema.applicationDocuments.id, documentId),
          eq(schema.applicationDocuments.applicationId, l.app.id),
          isNull(schema.applicationDocuments.removedAt),
        ),
      )
      .returning({ id: schema.applicationDocuments.id })
    if (done.length === 0) throw new ApplicationError('not_found', 'Document not found.')
  })
}

// ---------------------------------------------------------------------------
// Submit (and resubmit after a return)
// ---------------------------------------------------------------------------

export interface SubmitResult {
  id: string
  status: Status
  currentStep: number | null
  ruleVersion: number
}

/**
 * Checks completeness against the rule version and submits, in one
 * transaction with the application row locked:
 * - first submit pins the version in force today; a resubmit after a return
 *   keeps the pinned version and goes back to step 1 (§6);
 * - every question answered, the amount parsed to whole sen, and every
 *   required document present, or it is refused with the list of what's missing;
 * - the status change and one `submit` event, with the device channel.
 */
export async function submitApplication(db: AppDb, p: Principal, id: string, input: DraftInput, channel: Channel): Promise<SubmitResult> {
  const body = draftInput.safeParse(input)
  if (!body.success) throw new ApplicationError('invalid', 'The form could not be read. Check your answers and try again.')
  return db.transaction(async (tx) => {
    const l = await loadOwn(tx, p, id, { lock: true })
    assertEditable(l.app)
    if (!l.app.ruleVersionId) {
      // First submit: the service must still be open, and its rules in force today are pinned.
      try {
        await assertServiceOpen(tx, l.serviceCode)
      } catch (e) {
        if (e instanceof ServiceError) throw new ApplicationError('service_closed', e.message)
        throw e
      }
    }
    const v = await rulesFor(tx, l)
    const form = checkForm(questionsFor(v.checklist), body.data.form, true)
    const sen = parseAmount(body.data.claimedAmount, needsAmount(v)) ?? 0

    const docs = await activeDocuments(tx, l.app.id)
    const missing = missingItems(v.checklist, form, new Set(docs.map((d) => d.docType)))
    if (missing.length > 0) {
      throw new ApplicationError(
        'incomplete',
        `${missing.length} required document${missing.length === 1 ? ' is' : 's are'} missing.`,
        missing.map((i) => ({ key: i.key, label: i.label })),
      )
    }

    const t = decideTransition(toEngineRule(v), { status: l.app.status, currentStep: l.app.currentStep, applicantUserId: l.app.applicantUserId }, { action: 'submit', actorUserId: p.userId, actorRole: 'applicant' }, [])
    if (!t.ok) throw new ApplicationError('not_editable', 'This application cannot be submitted now.')

    // Sensitivity follows the pinned rules: a document uploaded under an older
    // version whose item is now medical (or no longer on the checklist) is
    // tightened to medical, so a role the pinned rules exclude can't open it.
    for (const d of docs) {
      if (effectiveSensitivity(d.sensitivity, d.docType, v.checklist) !== d.sensitivity) {
        await tx.update(schema.applicationDocuments).set({ sensitivity: 'medical' }).where(eq(schema.applicationDocuments.id, d.id))
      }
    }

    const now = new Date()
    await tx
      .update(schema.applications)
      .set({
        status: t.toStatus,
        currentStep: t.toStep,
        ruleVersionId: v.id,
        formData: form,
        claimedSen: sen,
        // The first submit date stays; TAT for a resubmit comes from the events (§6).
        submittedAt: l.app.submittedAt ?? now,
      })
      .where(eq(schema.applications.id, l.app.id))
    const [event] = await tx
      .insert(schema.workflowEvents)
      .values({ applicationId: l.app.id, actorUserId: p.userId, actorRole: 'applicant', action: 'submit', fromStatus: t.fromStatus, toStatus: t.toStatus, channel, createdAt: now })
      .returning({ id: schema.workflowEvents.id })
    await notifyTransition(tx, { eventId: event!.id, app: l.app, toStep: t.toStep, rule: v, at: now })
    return { id: l.app.id, status: t.toStatus, currentStep: t.toStep, ruleVersion: v.version }
  })
}

// ---------------------------------------------------------------------------
// Document links (reused by the review page, tickets 7–9)
// ---------------------------------------------------------------------------

/**
 * Whether `p` may open a document. The applicant may open their own. Anyone
 * else needs a role that the application's pinned rule version lets open the
 * document's sensitivity (e.g. medical: verifier and approver, never Finance),
 * held for the application's RC and service, and the application must be
 * submitted (staff never see drafts).
 */
/**
 * The stricter of the stored sensitivity and what the rule version says for
 * the document's checklist item. A document whose item is not in the version
 * is treated as medical (the strictest).
 */
export function effectiveSensitivity(stored: string, docType: string, checklist: readonly schema.ChecklistItem[] | null): 'normal' | 'medical' {
  if (stored === 'medical') return 'medical'
  if (!checklist) return stored === 'normal' ? 'normal' : 'medical'
  const item = checklist.find((i) => i.key === docType)
  return item?.sensitivity === 'normal' ? 'normal' : 'medical'
}

export function mayOpenDocument(
  p: Principal,
  app: { applicantUserId: string; rcId: number; serviceId: number; status: Status },
  sensitivity: string,
  documentAccess: Record<string, string[]> | null,
): boolean {
  if (app.applicantUserId === p.userId) return hasRole(p, 'applicant')
  if (app.status === 'draft' || !documentAccess) return false
  const roles = (documentAccess[sensitivity] ?? []) as Role[]
  return roles.some((r) => hasRole(p, r, { rcId: app.rcId, serviceId: app.serviceId }))
}

/**
 * A short-lived read-only link to one document, after the role and
 * sensitivity check. "Not found" for a document the user may not open, so
 * existence isn't revealed. The link itself is never logged.
 */
export async function documentLink(
  db: AppDb,
  store: DocumentStore,
  p: Principal,
  documentId: string,
  opts: { now?: Date; log?: (e: Record<string, unknown>) => void } = {},
): Promise<{ url: string; expiresAt: string }> {
  const log = opts.log ?? (() => {})
  const notFound = () => {
    log({ event: 'document_link', outcome: 'refused', userId: p.userId })
    return new ApplicationError('not_found', 'Document not found.')
  }
  if (!z.uuid().safeParse(documentId).success) throw notFound()
  const [row] = await db
    .select({ doc: schema.applicationDocuments, app: schema.applications, access: schema.serviceRuleVersions.documentAccess, checklist: schema.serviceRuleVersions.checklist })
    .from(schema.applicationDocuments)
    .innerJoin(schema.applications, eq(schema.applications.id, schema.applicationDocuments.applicationId))
    .leftJoin(schema.serviceRuleVersions, eq(schema.serviceRuleVersions.id, schema.applications.ruleVersionId))
    .where(and(eq(schema.applicationDocuments.id, documentId), isNull(schema.applicationDocuments.removedAt)))
  if (!row || !mayOpenDocument(p, row.app, effectiveSensitivity(row.doc.sensitivity, row.doc.docType, row.checklist), row.access)) throw notFound()
  // Staff also need to be able to see the application itself (ticket 8): Finance and approvers
  // can't open files of a claim still at HR. Same rule as the review page.
  if (row.app.applicantUserId !== p.userId) {
    const steps = await db
      .select({ stepOrder: schema.routeSteps.stepOrder, role: schema.routeSteps.role })
      .from(schema.routeSteps)
      .where(eq(schema.routeSteps.ruleVersionId, row.app.ruleVersionId!))
    const history = await db
      .select({ actorUserId: schema.workflowEvents.actorUserId })
      .from(schema.workflowEvents)
      .where(eq(schema.workflowEvents.applicationId, row.app.id))
    if (!mayViewAsStaff(p, row.app, steps, history)) throw notFound()
  }

  const validUntil = new Date((opts.now ?? new Date()).getTime() + LINK_TTL_SECONDS * 1000)
  let url: string
  try {
    url = await store.signedLink(row.doc.storageKey, validUntil)
  } catch {
    throw new ApplicationError('storage_unavailable', 'Documents are not available right now. Please try again later.')
  }
  log({ event: 'document_link', outcome: 'issued', userId: p.userId, documentId: row.doc.id, sensitivity: row.doc.sensitivity })
  return { url, expiresAt: validUntil.toISOString() }
}
