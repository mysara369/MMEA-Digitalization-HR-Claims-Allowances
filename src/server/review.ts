// Work queue, application review, and the verifier's actions (ticket 7;
// ARCHITECTURE §3 Work queue and Application review, §4 `GET /queue` and
// `POST /applications/{id}/actions`, §6).
//
// Rules kept here:
// - Staff see an application only once it is submitted, and only within the
//   RC and service scope of a role on its route. Anyone else gets "not found",
//   so ids can't be probed.
// - Acting needs more than seeing: the actor must hold the current step.
//   Which verifier holds which step (decided 9 Dec 2026, until decision 5
//   settles role labels): the route's first verifier step belongs to a
//   verifier assigned to the applicant's own RC (PTJ); any later verifier step
//   belongs to a verifier assigned to every RC (CP at HQ). One person can't
//   verify both steps of the same submission. Approver and Finance steps use
//   the ordinary RC and service scope.
// - Every action locks the application row, checks the step holder again,
//   runs the workflow engine on the pinned rule version, and writes the status
//   and one audit event in the same transaction.
// - Ticket 7 takes `verify` and `return` on verifier steps only. Approver and
//   Finance actions arrive with tickets 8 and 9 and are refused until then.
import { and, asc, eq, inArray, ne, or, sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import * as schema from '../db/schema.ts'
import { ApplicationError, effectiveSensitivity, loadApplication, mayOpenDocument, rulesFor, viewOf, type ApplicationView, type Channel, type DocumentView } from './applications.ts'
import { hasRole, type Principal, type Role } from './auth/principal.ts'
import type { AppDb } from './rate-limit.ts'
import { decideTransition, STEP_ROLES, type Action, type Refusal, type Status } from './workflow.ts'

const NOT_FOUND = 'Application not found.'

/** Statuses in which an application waits for staff at its current step. */
export const WAITING_STATUSES = ['submitted', 'under_verification', 'pending_approval', 'sent_to_finance'] as const satisfies readonly Status[]

/** Actions this build accepts. Tickets 8 and 9 widen it. */
export const ENABLED_ACTIONS: readonly Action[] = ['verify', 'return']

/** The step roles whose actions this build accepts. */
const ENABLED_STEP_ROLES: readonly Role[] = ['verifier']

// ---------------------------------------------------------------------------
// Who holds a step (pure)
// ---------------------------------------------------------------------------

export interface StepLike {
  stepOrder: number
  role: Role
}

/**
 * Who holds a step:
 * - `rc`: the route's first verifier step: a verifier assigned to the applicant's RC (not an all-RC assignment);
 * - `hq`: a later verifier step: a verifier assigned to every RC;
 * - `scope`: any other step: the role, within the application's RC and service scope.
 */
export function stepHolder(steps: readonly StepLike[], stepOrder: number): 'rc' | 'hq' | 'scope' {
  const step = steps.find((s) => s.stepOrder === stepOrder)
  if (!step || step.role !== 'verifier') return 'scope'
  const firstVerifier = Math.min(...steps.filter((s) => s.role === 'verifier').map((s) => s.stepOrder))
  return stepOrder === firstVerifier ? 'rc' : 'hq'
}

/** Whether `p` holds step `stepOrder` of this application's route. */
export function holdsStep(p: Principal, app: { rcId: number; serviceId: number }, steps: readonly StepLike[], stepOrder: number): boolean {
  const step = steps.find((s) => s.stepOrder === stepOrder)
  if (!step) return false
  const serviceOk = (a: Principal['roles'][number]) => a.serviceId === null || a.serviceId === app.serviceId
  switch (stepHolder(steps, stepOrder)) {
    case 'rc':
      return p.roles.some((a) => a.role === 'verifier' && a.rcId === app.rcId && serviceOk(a))
    case 'hq':
      return p.roles.some((a) => a.role === 'verifier' && a.rcId === null && serviceOk(a))
    case 'scope':
      return hasRole(p, step.role, { rcId: app.rcId, serviceId: app.serviceId })
  }
}

/**
 * Staff who may open an application: never a draft. A verifier in its RC and
 * service scope may (HR's own file, at either check); anyone else only while
 * they hold its current step, or once they have acted on it. So Finance and
 * the approver don't see claims (and patients' names) still at HR.
 */
export function mayViewAsStaff(
  p: Principal,
  app: { rcId: number; serviceId: number; status: Status; currentStep: number | null },
  steps: readonly StepLike[],
  history: readonly { actorUserId: string }[],
): boolean {
  if (app.status === 'draft') return false
  if (hasRole(p, 'verifier', { rcId: app.rcId, serviceId: app.serviceId })) return true
  const waiting = (WAITING_STATUSES as readonly Status[]).includes(app.status) && app.currentStep !== null
  if (waiting && holdsStep(p, app, steps, app.currentStep!)) return true
  return history.some((e) => e.actorUserId === p.userId)
}

/** Whether `actorUserId` already verified this submission (since the latest submit). */
export function verifiedThisSubmission(history: readonly { action: Action; actorUserId: string }[], actorUserId: string): boolean {
  let lastSubmit = -1
  history.forEach((e, i) => {
    if (e.action === 'submit') lastSubmit = i
  })
  return history.slice(lastSubmit + 1).some((e) => e.action === 'verify' && e.actorUserId === actorUserId)
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export type ReviewErrorCode = 'not_found' | 'not_your_step' | 'invalid' | 'conflict' | 'not_yet_available'

export class ReviewError extends Error {
  readonly code: ReviewErrorCode
  /** The engine's refusal, when the engine refused. */
  readonly refusal: Refusal | 'same_verifier' | null
  constructor(code: ReviewErrorCode, message: string, refusal: Refusal | 'same_verifier' | null = null) {
    super(message)
    this.name = 'ReviewError'
    this.code = code
    this.refusal = refusal
  }
}

// ---------------------------------------------------------------------------
// Work queue
// ---------------------------------------------------------------------------

export interface QueueItem {
  id: string
  service: { code: string; name: string }
  applicant: { serviceNo: string; fullName: string }
  rcCode: string
  status: Status
  step: { order: number; role: Role }
  claimedSen: number
  /** When it reached this step (the latest event). */
  waitingSince: string
  /** The step's SLA in days, if the rule sets one (decision 6: empty for now). */
  slaDays: number | null
}

export const QUEUE_LIMIT = 200

/**
 * Applications waiting at a step I hold, oldest first, at most QUEUE_LIMIT.
 * The database applies status, step role, RC and service scope and the
 * step-holder rule (RC verifier at the first verifier step, HQ verifier
 * after it), and drops a verifier step I can't take because I verified the
 * earlier check, so the limit never hides items I could act on.
 */
export async function listQueue(db: AppDb, p: Principal): Promise<QueueItem[]> {
  const mine = p.roles.filter((a) => (STEP_ROLES as readonly Role[]).includes(a.role))
  if (mine.length === 0) return []

  const a = schema.applications
  const rs = schema.routeSteps
  const ev = schema.workflowEvents
  // The route's first verifier step (PTJ); later verifier steps are HQ's (see stepHolder).
  const firstVerifier = sql`(SELECT min(s2.step_order) FROM ${rs} s2 WHERE s2.rule_version_id = ${a.ruleVersionId} AND s2.role = 'verifier')`
  const scope: SQL[] = mine.map((m) => {
    const service = m.serviceId === null ? undefined : eq(a.serviceId, m.serviceId)
    if (m.role === 'verifier') {
      return m.rcId === null
        ? and(eq(rs.role, 'verifier'), sql`${rs.stepOrder} > ${firstVerifier}`, service)!
        : and(eq(rs.role, 'verifier'), eq(a.rcId, m.rcId), sql`${rs.stepOrder} = ${firstVerifier}`, service)!
    }
    return and(eq(rs.role, m.role), m.rcId === null ? undefined : eq(a.rcId, m.rcId), service)!
  })
  // A verifier step I can't take because I verified the earlier check of this submission.
  const iVerifiedThisSubmission = sql`EXISTS (SELECT 1 FROM ${ev} e WHERE e.application_id = ${a.id} AND e.action = 'verify' AND e.actor_user_id = ${p.userId}
    AND e.id > coalesce((SELECT max(s.id) FROM ${ev} s WHERE s.application_id = ${a.id} AND s.action = 'submit'), 0))`
  const waitingSince = sql<string>`(SELECT max(e.created_at) FROM ${ev} e WHERE e.application_id = ${a.id})`
  const rows = await db
    .select({
      app: a,
      serviceCode: schema.services.code,
      serviceName: schema.services.name,
      rcCode: schema.responsibilityCentres.code,
      applicantNo: schema.users.serviceNo,
      applicantName: schema.personnelRef.fullName,
      stepRole: rs.role,
      slaDays: rs.slaDays,
      waitingSince,
    })
    .from(a)
    .innerJoin(rs, and(eq(rs.ruleVersionId, a.ruleVersionId), eq(rs.stepOrder, a.currentStep)))
    .innerJoin(schema.services, eq(schema.services.id, a.serviceId))
    .innerJoin(schema.responsibilityCentres, eq(schema.responsibilityCentres.id, a.rcId))
    .innerJoin(schema.users, eq(schema.users.id, a.applicantUserId))
    // Left join: an applicant missing from the HRMIS copy still shows, by service number.
    .leftJoin(schema.personnelRef, eq(schema.personnelRef.serviceNo, schema.users.serviceNo))
    .where(
      and(
        inArray(a.status, [...WAITING_STATUSES]),
        ne(a.applicantUserId, p.userId),
        or(...scope),
        sql`NOT (${rs.role} = 'verifier' AND ${iVerifiedThisSubmission})`,
      ),
    )
    .orderBy(asc(waitingSince), asc(a.id))
    .limit(QUEUE_LIMIT)

  // The routes of the versions in this list, for the step-holder rule.
  const versionIds = [...new Set(rows.map((r) => r.app.ruleVersionId!))]
  const steps = versionIds.length
    ? await db.select({ ruleVersionId: rs.ruleVersionId, stepOrder: rs.stepOrder, role: rs.role }).from(rs).where(inArray(rs.ruleVersionId, versionIds))
    : []
  const routeOf = (id: string) => steps.filter((s) => s.ruleVersionId === id)

  // The SQL applies the step-holder rule; this repeats it as a backstop.
  return rows
    .filter((r) => holdsStep(p, r.app, routeOf(r.app.ruleVersionId!), r.app.currentStep!))
    .map((r) => ({
      id: r.app.id,
      service: { code: r.serviceCode, name: r.serviceName },
      applicant: { serviceNo: r.applicantNo, fullName: r.applicantName ?? r.applicantNo },
      rcCode: r.rcCode,
      status: r.app.status,
      step: { order: r.app.currentStep!, role: r.stepRole },
      claimedSen: r.app.claimedSen,
      waitingSince: new Date(r.waitingSince).toISOString(),
      slaDays: r.slaDays,
    }))
}

// ---------------------------------------------------------------------------
// Review
// ---------------------------------------------------------------------------

export interface HistoryEntry {
  at: string
  action: Action
  actorName: string
  actorRole: Role
  fromStatus: Status | null
  toStatus: Status
  reasonCode: string | null
  reasonLabel: string | null
  comment: string | null
  channel: Channel | null
}

export interface ReviewView {
  application: ApplicationView
  documents: (DocumentView & { canOpen: boolean })[]
  /** The step it waits at, or null once it has left the route (returned, rejected, paid). */
  step: { order: number; role: Role; holder: 'rc' | 'hq' | 'scope' } | null
  history: HistoryEntry[]
  /** What I may do now. Empty when I can only look. */
  actions: Action[]
  /** Why I can't act, in words, when `actions` is empty. */
  cannotAct: string | null
  /** From the pinned rule version. */
  reasonCodes: schema.ReasonCode[]
}

async function loadHistory(db: AppDb, applicationId: string) {
  return db
    .select({ e: schema.workflowEvents, actorName: schema.personnelRef.fullName })
    .from(schema.workflowEvents)
    .innerJoin(schema.users, eq(schema.users.id, schema.workflowEvents.actorUserId))
    .innerJoin(schema.personnelRef, eq(schema.personnelRef.serviceNo, schema.users.serviceNo))
    .where(eq(schema.workflowEvents.applicationId, applicationId))
    .orderBy(asc(schema.workflowEvents.createdAt), asc(schema.workflowEvents.id))
}

/** An application as staff see it, with what this user may do. "Not found" outside their scope. */
export async function getReview(db: AppDb, p: Principal, id: string): Promise<ReviewView> {
  const l = await loadApplication(db, id)
  if (!l || l.app.applicantUserId === p.userId || l.app.status === 'draft') throw new ReviewError('not_found', NOT_FOUND)
  const v = await rulesFor(db, l)
  const events = await loadHistory(db, l.app.id)
  if (!mayViewAsStaff(p, l.app, v.steps, events.map((r) => r.e))) throw new ReviewError('not_found', NOT_FOUND)
  const application = await viewOf(db, l)
  const label = (code: string | null) => (code ? (v.returnReasonCodes.find((r) => r.code === code)?.label ?? code) : null)

  const waiting = (WAITING_STATUSES as readonly Status[]).includes(l.app.status) && l.app.currentStep !== null
  const current = waiting ? v.steps.find((s) => s.stepOrder === l.app.currentStep) : undefined
  const step = current ? { order: current.stepOrder, role: current.role, holder: stepHolder(v.steps, current.stepOrder) } : null

  let actions: Action[] = []
  let cannotAct: string | null = null
  if (!current) cannotAct = 'Nobody can act on this application now.'
  else if (!holdsStep(p, l.app, v.steps, current.stepOrder)) cannotAct = `It is waiting at step ${current.stepOrder}, which is not yours.`
  else if (!ENABLED_STEP_ROLES.includes(current.role)) cannotAct = 'Actions at this step open in a later release.'
  else if (current.role === 'verifier' && step!.holder === 'hq' && verifiedThisSubmission(events.map((r) => r.e), p.userId)) {
    cannotAct = 'You verified the earlier HR check, so another verifier must do this one.'
  } else actions = current.allowedActions.filter((a) => ENABLED_ACTIONS.includes(a))

  // Documents carry a per-document "may open" so the page can say "hidden" instead of failing on click.
  const docRows = await db.select().from(schema.applicationDocuments).where(eq(schema.applicationDocuments.applicationId, l.app.id))
  const documents = application.documents.map((d) => {
    const row = docRows.find((r) => r.id === d.id)!
    const canOpen = mayOpenDocument(p, l.app, effectiveSensitivity(row.sensitivity, row.docType, v.checklist), v.documentAccess)
    return { ...d, canOpen }
  })

  return {
    application,
    documents,
    step,
    history: events.map(({ e, actorName }) => ({
      at: e.createdAt.toISOString(),
      action: e.action,
      actorName,
      actorRole: e.actorRole,
      fromStatus: e.fromStatus,
      toStatus: e.toStatus,
      reasonCode: e.reasonCode,
      reasonLabel: label(e.reasonCode),
      comment: e.comment,
      channel: e.channel,
    })),
    actions,
    cannotAct,
    reasonCodes: v.returnReasonCodes,
  }
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

export const actionInput = z.strictObject({
  action: z.enum(['verify', 'return', 'approve', 'reject', 'mark_paid', 'hand_over']),
  reasonCode: z.string().trim().max(40).optional(),
  comment: z.string().trim().max(2000).optional(),
})

export type ActionInput = z.input<typeof actionInput>

export interface ActionResult {
  id: string
  status: Status
  currentStep: number | null
}

const ENGINE_ERRORS: Record<Refusal, ReviewErrorCode> = {
  not_actionable: 'conflict',
  invalid_state: 'conflict',
  not_in_route: 'conflict',
  wrong_role: 'not_your_step',
  self_action: 'not_your_step',
  separation_of_duties: 'not_your_step',
  reason_required: 'invalid',
  unknown_reason_code: 'invalid',
}

const ENGINE_MESSAGES: Record<Refusal, string> = {
  not_actionable: 'Nobody can act on this application now.',
  invalid_state: 'This application has moved on. Reload to see where it is.',
  not_in_route: 'That action is not allowed at this step.',
  wrong_role: 'This step is not yours.',
  self_action: 'You cannot act on your own application.',
  separation_of_duties: 'You verified this application, so another officer must approve it.',
  reason_required: 'Choose a reason and write a comment telling the applicant what to fix.',
  unknown_reason_code: 'Choose one of the listed reasons.',
}

/**
 * Takes one action on an application, in one transaction with the row locked:
 * the access check, the step-holder check, the engine, then the status and one
 * audit event with the device channel. Refusals write nothing.
 */
export async function actOnApplication(db: AppDb, p: Principal, id: string, input: ActionInput, channel: Channel): Promise<ActionResult> {
  const body = actionInput.safeParse(input)
  if (!body.success) throw new ReviewError('invalid', 'The action could not be read.')
  const { action } = body.data
  const reasonCode = body.data.reasonCode || null
  const comment = body.data.comment || null

  return db.transaction(async (tx) => {
    const l = await loadApplication(tx, id, { lock: true })
    // A draft, or outside what I may see: "not found". A verifier acting on their own
    // submitted application gets past this and is refused by the engine (self_action).
    if (!l || l.app.status === 'draft') throw new ReviewError('not_found', NOT_FOUND)
    const app = l.app
    let v
    try {
      v = await rulesFor(tx, l)
    } catch (e) {
      if (e instanceof ApplicationError) throw new ReviewError('not_found', NOT_FOUND)
      throw e
    }
    const history = (await tx
      .select({ action: schema.workflowEvents.action, actorUserId: schema.workflowEvents.actorUserId })
      .from(schema.workflowEvents)
      .where(eq(schema.workflowEvents.applicationId, app.id))
      .orderBy(asc(schema.workflowEvents.createdAt), asc(schema.workflowEvents.id))) as { action: Action; actorUserId: string }[]
    if (!mayViewAsStaff(p, app, v.steps, history)) throw new ReviewError('not_found', NOT_FOUND)

    const step = app.currentStep === null ? undefined : v.steps.find((s) => s.stepOrder === app.currentStep)
    // Whose step it is comes before whether its actions are open yet, so the answer is the same for every action.
    if (step && app.applicantUserId !== p.userId && !holdsStep(p, app, v.steps, step.stepOrder)) {
      throw new ReviewError('not_your_step', 'This step is not yours.', 'wrong_role')
    }
    if (!ENABLED_ACTIONS.includes(action) || (step && !ENABLED_STEP_ROLES.includes(step.role))) {
      throw new ReviewError('not_yet_available', 'This action opens in a later release.')
    }

    // Own application: the engine refuses it (self_action).
    if (step && app.applicantUserId !== p.userId) {
      if (step.role === 'verifier' && stepHolder(v.steps, step.stepOrder) === 'hq' && verifiedThisSubmission(history, p.userId)) {
        throw new ReviewError('not_your_step', 'You verified the earlier HR check, so another verifier must do this one.', 'same_verifier')
      }
    }

    const t = decideTransition(
      { steps: v.steps, returnReasonCodes: v.returnReasonCodes, separateVerifierApprover: v.separateVerifierApprover },
      { status: app.status, currentStep: app.currentStep, applicantUserId: app.applicantUserId },
      { action, actorUserId: p.userId, actorRole: step?.role ?? 'verifier', reasonCode, comment },
      history,
    )
    if (!t.ok) throw new ReviewError(ENGINE_ERRORS[t.refusal], ENGINE_MESSAGES[t.refusal], t.refusal)

    const now = new Date()
    await tx.update(schema.applications).set({ status: t.toStatus, currentStep: t.toStep }).where(eq(schema.applications.id, app.id))
    await tx.insert(schema.workflowEvents).values({
      applicationId: app.id,
      actorUserId: p.userId,
      actorRole: step!.role,
      action,
      fromStatus: t.fromStatus,
      toStatus: t.toStatus,
      comment,
      reasonCode: action === 'return' || action === 'reject' ? reasonCode : null,
      channel,
      createdAt: now,
    })
    return { id: app.id, status: t.toStatus, currentStep: t.toStep }
  })
}

