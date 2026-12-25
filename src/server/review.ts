// Work queue, application review, and staff actions (tickets 7 to 9;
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
// - An approver approves with an amount: never above the claim or the pinned
//   cap, and a lower amount needs a comment (decided 25 Dec 2026). The amounts
//   are written into the approve event's comment, because the audit log is
//   append-only and `applications` is not.
// - Finance marks an approved claim paid with the payment date and the Finance
//   system's reference (ticket 9). That writes one `integration_outbox` row in
//   the same transaction. No money moves and nothing is sent.
// - `hand_over` (ticket 13) is refused until then.
import { and, asc, eq, inArray, ne, or, sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import * as schema from '../db/schema.ts'
import { ApplicationError, effectiveSensitivity, loadApplication, mayOpenDocument, rulesFor, viewOf, type ApplicationView, type Channel, type DocumentView, type Loaded } from './applications.ts'
import { formatSen } from '../lib/service-labels.ts'
import type { Principal, Role } from './auth/principal.ts'
import type { AppDb } from './rate-limit.ts'
import { checkPayment, CLAIM_PAID, claimPaidPayload, type ClaimPaidPayload } from './payment.ts'
import { malaysiaDate, type RuleVersion } from './rules.ts'
import { decidedAtMyStep, holdsStep, mayViewAsStaff, stepHolder, verifiedThisSubmission, WAITING_STATUSES } from './step-access.ts'
import { parseRinggitToSen } from './upload-file.ts'
import { decidedEarlier, decideTransition, STEP_ROLES, type Action, type Refusal, type Status } from './workflow.ts'

const NOT_FOUND = 'Application not found.'

/** Actions this build accepts. Ticket 13 adds `hand_over`. */
export const ENABLED_ACTIONS: readonly Action[] = ['verify', 'return', 'approve', 'reject', 'mark_paid']

/** Actions that count only for what the page showed, so they carry `seenEventId`. */
const NEEDS_SEEN: readonly Action[] = ['approve', 'reject', 'mark_paid']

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
  /** Whole sen, once approved: what Finance pays. */
  approvedSen: number | null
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
 * earlier check, an approver step because I verified the application, or a Finance step because I verified or approved it, so the limit never hides items I could act on.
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
  // An approver step I can't take because I verified this application (the engine's separation-of-duties rule).
  const iVerifiedEver = sql`EXISTS (SELECT 1 FROM ${ev} e WHERE e.application_id = ${a.id} AND e.action = 'verify' AND e.actor_user_id = ${p.userId})
    AND (SELECT v.separate_verifier_approver FROM ${schema.serviceRuleVersions} v WHERE v.id = ${a.ruleVersionId})`
  // A Finance step I can't take because I verified or approved this application.
  const iDecidedEver = sql`EXISTS (SELECT 1 FROM ${ev} e WHERE e.application_id = ${a.id} AND e.action IN ('verify', 'approve') AND e.actor_user_id = ${p.userId})`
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
        sql`NOT (${rs.role} = 'approver' AND ${iVerifiedEver})`,
        sql`NOT (${rs.role} = 'finance' AND ${iDecidedEver})`,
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
      approvedSen: r.app.approvedSen,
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
  /** The latest event. Sent back with an action, so a page that has gone stale can't decide. */
  lastEventId: number
  /** What I may do now. Empty when I can only look. */
  actions: Action[]
  /** Actions this step allows that open in a later release (e.g. `hand_over`). */
  laterActions: Action[]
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
  let laterActions: Action[] = []
  let cannotAct: string | null = null
  if (!current) cannotAct = 'Nobody can act on this application now.'
  else if (!holdsStep(p, l.app, v.steps, current.stepOrder)) cannotAct = `It is waiting at step ${current.stepOrder}, which is not yours.`
  else if (current.role === 'verifier' && step!.holder === 'hq' && verifiedThisSubmission(events.map((r) => r.e), p.userId)) {
    cannotAct = 'You verified the earlier HR check, so another verifier must do this one.'
  } else if (current.role === 'approver' && v.separateVerifierApprover && events.some(({ e }) => e.action === 'verify' && e.actorUserId === p.userId)) {
    cannotAct = ENGINE_MESSAGES.separation_of_duties
  } else if (current.role === 'finance' && decidedEarlier(events.map((r) => r.e), p.userId)) {
    cannotAct = PAYER_DECIDED
  } else {
    actions = current.allowedActions.filter((a) => ENABLED_ACTIONS.includes(a))
    laterActions = current.allowedActions.filter((a) => !ENABLED_ACTIONS.includes(a))
  }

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
    lastEventId: Math.max(...events.map(({ e }) => e.id)),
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
    laterActions,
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
  /** `approve` only: ringgit as typed, e.g. "1,234.50". Parsed to whole sen on the server. */
  approvedAmount: z.string().trim().max(20).optional(),
  /** `mark_paid` only: the date Finance paid (YYYY-MM-DD) and the Finance system's reference. */
  paidOn: z.string().trim().max(10).optional(),
  paymentReference: z.string().trim().max(40).optional(),
  /** `lastEventId` from the review the user decided on. Needed to approve, reject or mark paid: a decision counts only for what they saw. */
  seenEventId: z.number().int().positive().optional(),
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
  separation_of_duties: 'You verified this application, so another officer must decide it.',
  reason_required: 'Choose a reason and write a comment explaining it to the applicant.',
  unknown_reason_code: 'Choose one of the listed reasons.',
}

const PAYER_DECIDED = 'You verified or approved this application, so another Finance officer must record its payment.'

/**
 * The amount an approval records, in whole sen: more than zero, at most the
 * claim and the pinned cap, and a comment when it is lower than the claim.
 * Null when the application claims no amount. On a route with two approver
 * steps, the second can't approve more than the first.
 */
export function approvedAmount(raw: string | undefined, claimedSen: number, capSen: number | null, comment: string | null, earlierApprovedSen: number | null = null): number | null {
  if (claimedSen === 0) {
    if (raw) throw new ReviewError('invalid', 'This application has no amount to approve.')
    return null
  }
  if (!raw) throw new ReviewError('invalid', 'Enter the amount you are approving.')
  const sen = parseRinggitToSen(raw)
  if (sen === null) throw new ReviewError('invalid', 'Enter the amount in ringgit, for example 120.50.')
  if (sen === 0) throw new ReviewError('invalid', 'The approved amount must be more than RM 0.00. To approve nothing, reject the application.')
  if (sen > claimedSen) throw new ReviewError('invalid', `The approved amount can't be more than the ${formatSen(claimedSen)} claimed.`)
  if (capSen !== null && sen > capSen) throw new ReviewError('invalid', `The approved amount can't be more than the ${formatSen(capSen)} limit in the rules for this application.`)
  if (earlierApprovedSen !== null && sen > earlierApprovedSen) throw new ReviewError('invalid', `The approved amount can't be more than the ${formatSen(earlierApprovedSen)} already approved.`)
  if (sen < claimedSen && !comment) throw new ReviewError('invalid', 'Write a comment telling the applicant why you are approving less than they claimed.')
  return sen
}

/** The outbox record of a payment, with the date and reference checked. The amount is the approved one, never the browser's. */
async function paymentRecord(
  tx: AppDb,
  l: Loaded,
  v: RuleVersion,
  history: readonly { action: Action; createdAt: Date }[],
  input: { paidOn?: string; paymentReference?: string },
  now: Date,
): Promise<ClaimPaidPayload> {
  const approval = history.findLast((e) => e.action === 'approve')
  if (!approval || !l.app.approvedSen) throw new ReviewError('conflict', 'This application has no approved amount to pay.')
  const approvedOn = malaysiaDate(approval.createdAt)
  const checked = checkPayment(input.paidOn, input.paymentReference, approvedOn, malaysiaDate(now))
  if (!checked.ok) throw new ReviewError('invalid', checked.message)
  const [who] = await tx
    .select({ serviceNo: schema.users.serviceNo, rcCode: schema.responsibilityCentres.code })
    .from(schema.users)
    .innerJoin(schema.responsibilityCentres, eq(schema.responsibilityCentres.id, l.app.rcId))
    .where(eq(schema.users.id, l.app.applicantUserId))
  return claimPaidPayload.parse({
    applicationId: l.app.id,
    serviceNo: who!.serviceNo,
    rcCode: who!.rcCode,
    serviceCode: l.serviceCode,
    ruleVersion: v.version,
    circularRef: v.circularRef,
    claimedSen: l.app.claimedSen,
    paidSen: l.app.approvedSen,
    approvedOn,
    paidOn: checked.paidOn,
    paymentReference: checked.paymentReference,
  })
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
  if (action !== 'approve' && body.data.approvedAmount !== undefined) throw new ReviewError('invalid', 'Only an approval takes an amount.')
  if (action !== 'mark_paid' && (body.data.paidOn !== undefined || body.data.paymentReference !== undefined)) throw new ReviewError('invalid', 'Only marking paid takes payment details.')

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
      .select({ id: schema.workflowEvents.id, action: schema.workflowEvents.action, actorUserId: schema.workflowEvents.actorUserId, actorRole: schema.workflowEvents.actorRole, createdAt: schema.workflowEvents.createdAt })
      .from(schema.workflowEvents)
      .where(eq(schema.workflowEvents.applicationId, app.id))
      .orderBy(asc(schema.workflowEvents.createdAt), asc(schema.workflowEvents.id))) as { id: number; action: Action; actorUserId: string; actorRole: Role; createdAt: Date }[]
    const step = app.currentStep === null ? undefined : v.steps.find((s) => s.stepOrder === app.currentStep)
    const mine = step !== undefined && holdsStep(p, app, v.steps, step.stepOrder)
    const visible = mayViewAsStaff(p, app, v.steps, history)
    // My step was decided first (two approvers at once): "moved on". Someone who can't see the application
    // gets that only while that decision is the latest event; otherwise "not found", as on the review page.
    if (app.applicantUserId !== p.userId && !mine && decidedAtMyStep(p, app, v.steps, visible ? history : history.slice(-1))) {
      throw new ReviewError('conflict', ENGINE_MESSAGES.invalid_state, 'invalid_state')
    }
    if (!visible) throw new ReviewError('not_found', NOT_FOUND)

    // Whose step it is comes before whether its actions are open yet, so the answer is the same for every action.
    if (step && app.applicantUserId !== p.userId && !mine) {
      throw new ReviewError('not_your_step', 'This step is not yours.', 'wrong_role')
    }
    if (!ENABLED_ACTIONS.includes(action)) {
      throw new ReviewError('not_yet_available', 'This action opens in a later release.')
    }

    // Own application: the engine refuses it (self_action).
    if (step && app.applicantUserId !== p.userId) {
      if (step.role === 'verifier' && stepHolder(v.steps, step.stepOrder) === 'hq' && verifiedThisSubmission(history, p.userId)) {
        throw new ReviewError('not_your_step', 'You verified the earlier HR check, so another verifier must do this one.', 'same_verifier')
      }
      // The engine refuses a forward action here; return and reject are refused too, so this person decides nothing (and the page offers nothing).
      if (step.role === 'approver' && v.separateVerifierApprover && history.some((e) => e.action === 'verify' && e.actorUserId === p.userId)) {
        throw new ReviewError('not_your_step', ENGINE_MESSAGES.separation_of_duties, 'separation_of_duties')
      }
    }

    const seen = body.data.seenEventId
    if (seen === undefined && step && app.applicantUserId !== p.userId && NEEDS_SEEN.includes(action)) {
      throw new ReviewError('invalid', 'Open the application again before you decide.')
    }
    if (seen !== undefined && app.applicantUserId !== p.userId && !history.every((e) => e.id <= seen)) {
      throw new ReviewError('conflict', ENGINE_MESSAGES.invalid_state, 'invalid_state')
    }

    const t = decideTransition(
      { steps: v.steps, returnReasonCodes: v.returnReasonCodes, separateVerifierApprover: v.separateVerifierApprover },
      { status: app.status, currentStep: app.currentStep, applicantUserId: app.applicantUserId },
      { action, actorUserId: p.userId, actorRole: step?.role ?? 'verifier', reasonCode, comment },
      history,
    )
    if (!t.ok) throw new ReviewError(ENGINE_ERRORS[t.refusal], t.refusal === 'separation_of_duties' && step?.role === 'finance' ? PAYER_DECIDED : ENGINE_MESSAGES[t.refusal], t.refusal)

    const approvedSen = action === 'approve' ? approvedAmount(body.data.approvedAmount, app.claimedSen, v.entitlementCapSen, comment, app.approvedSen) : null
    const now = new Date()
    const payment = action === 'mark_paid' ? await paymentRecord(tx, l, v, history, body.data, now) : null
    // The audit log is append-only and the other tables are not, so the amounts and payment details go in the event too.
    const recorded =
      approvedSen !== null
        ? `Approved ${formatSen(approvedSen)} of ${formatSen(app.claimedSen)} claimed.`
        : payment
          ? `Paid ${formatSen(payment.paidSen)} on ${payment.paidOn}, reference ${payment.paymentReference}.`
          : null
    const auditComment = [recorded, comment].filter(Boolean).join(' ') || null

    await tx
      .update(schema.applications)
      .set({ status: t.toStatus, currentStep: t.toStep, ...(action === 'approve' ? { approvedSen } : action === 'return' || action === 'reject' ? { approvedSen: null } : {}) })
      .where(eq(schema.applications.id, app.id))
    await tx.insert(schema.workflowEvents).values({
      applicationId: app.id,
      actorUserId: p.userId,
      actorRole: step!.role,
      action,
      fromStatus: t.fromStatus,
      toStatus: t.toStatus,
      comment: auditComment,
      reasonCode: action === 'return' || action === 'reject' ? reasonCode : null,
      channel,
      createdAt: now,
    })
    if (payment) await tx.insert(schema.integrationOutbox).values({ applicationId: app.id, target: 'hrmis', recordType: CLAIM_PAID, payload: payment, createdAt: now })
    return { id: app.id, status: t.toStatus, currentStep: t.toStep }
  })
}

