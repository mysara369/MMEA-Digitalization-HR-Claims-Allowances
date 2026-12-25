// Workflow engine core (ARCHITECTURE §6, ticket 4).
//
// A pure state machine: given an application's state, its PINNED rule
// version's route and an action, it returns the next status and step, or a
// refusal. It never touches the database. Tickets 7–9 call it inside the
// action transaction (row lock, status update and audit event together), and
// repeat the role-and-scope check from ticket 3 before calling it.
//
// Nothing here is specific to a service: every route comes from
// `route_steps`, so adding (b2) or (b1) is configuration, not code (§6).
import type * as schema from '../db/schema.ts'

export type Status = (typeof schema.applicationStatus.enumValues)[number]
export type Action = (typeof schema.workflowAction.enumValues)[number]
export type Role = (typeof schema.role.enumValues)[number]

export interface EngineStep {
  stepOrder: number
  role: Role
  allowedActions: Action[]
}

export interface EngineRule {
  steps: EngineStep[]
  returnReasonCodes: { code: string }[]
  separateVerifierApprover: boolean
}

export interface EngineApplication {
  status: Status
  currentStep: number | null
  applicantUserId: string
}

export interface ActionRequest {
  action: Action
  actorUserId: string
  /** The role the actor is acting in. Ticket 3 decides whether they hold it for this RC and service. */
  actorRole: Role
  reasonCode?: string | null
  comment?: string | null
}

/**
 * Earlier events on the same application, oldest first (from `workflow_events`).
 * Required, not optional: separation of duties must not pass just because a
 * caller forgot to load the history.
 */
export interface PriorEvent {
  action: Action
  actorUserId: string
}

export type Refusal =
  | 'not_actionable' // the application is in a status where nobody can act (e.g. Rejected, Paid)
  | 'invalid_state' // status and current step don't agree with the route
  | 'not_in_route' // the action isn't allowed at the current step
  | 'wrong_role' // the actor's role isn't the one mapped to the current step
  | 'self_action' // acting on one's own application
  | 'separation_of_duties' // the approver verified this application, or the payer verified or approved it
  | 'reason_required' // return or reject without a reason code or comment
  | 'unknown_reason_code' // reason code not in the pinned rule version

export type Transition =
  | { ok: true; fromStatus: Status; toStatus: Status; toStep: number | null }
  | { ok: false; refusal: Refusal; message: string }

/** Actions that move the application on to the next step. */
export const FORWARD_ACTIONS = ['verify', 'approve', 'mark_paid', 'hand_over'] as const satisfies readonly Action[]
/** Actions that send it back to the applicant or end it. */
export const BACK_ACTIONS = ['return', 'reject'] as const satisfies readonly Action[]
/** Roles a route step may be mapped to. */
export const STEP_ROLES = ['verifier', 'approver', 'finance'] as const satisfies readonly Role[]

/** Which forward action belongs to which step role. `hand_over` may sit on any step. */
export const FORWARD_ACTION_ROLES: Record<(typeof FORWARD_ACTIONS)[number], readonly Role[]> = {
  verify: ['verifier'],
  approve: ['approver'],
  mark_paid: ['finance'],
  hand_over: STEP_ROLES,
}

/** The status an application has while it waits at a step held by `role`. */
const WAITING_STATUS: Record<(typeof STEP_ROLES)[number], Status> = {
  verifier: 'under_verification',
  approver: 'pending_approval',
  finance: 'sent_to_finance',
}

const TERMINAL: readonly Status[] = ['rejected', 'completed', 'approved', 'handed_over']

function isForward(a: Action): a is (typeof FORWARD_ACTIONS)[number] {
  return (FORWARD_ACTIONS as readonly Action[]).includes(a)
}

function waitingStatus(role: Role): Status {
  const s = (WAITING_STATUS as Record<string, Status | undefined>)[role]
  if (!s) throw new Error(`Route step role ${role} has no waiting status`)
  return s
}

/** Statuses in which an application may sit at `step`. Step 1 is also "Submitted", straight after submit. */
function statusesAt(step: EngineStep): Status[] {
  const waiting = waitingStatus(step.role)
  return step.stepOrder === 1 ? ['submitted', waiting] : [waiting]
}

/**
 * Whether this person verified or approved the application, in any submission.
 * They may not also record its payment (ticket 9, approved 25 Dec 2026). A
 * fixed control, not a rule setting.
 */
export function decidedEarlier(history: readonly PriorEvent[], actorUserId: string): boolean {
  return history.some((e) => (e.action === 'verify' || e.action === 'approve') && e.actorUserId === actorUserId)
}

function refuse(refusal: Refusal, message: string): Transition {
  return { ok: false, refusal, message }
}

/**
 * Decides one transition. Draft or Returned → Submitted (applicant, own
 * application); otherwise only the current step's role may take one of the
 * current step's actions. Forward actions move to the next step (or to
 * Completed after the last); return goes back to the applicant, who
 * resubmits to step 1; reject ends it.
 *
 * Stored statuses: the engine moves straight to the next step's waiting
 * status, so Verified, Approved and Handed over are never stored by it; the
 * event's action (verify, approve, hand_over) records that step instead.
 * They stay in the enum and in TERMINAL for safety.
 */
export function decideTransition(rule: EngineRule, app: EngineApplication, req: ActionRequest, history: readonly PriorEvent[]): Transition {
  const steps = [...rule.steps].sort((a, b) => a.stepOrder - b.stepOrder)
  const own = req.actorUserId === app.applicantUserId

  if (req.action === 'create') return refuse('not_in_route', 'Creating a draft is not a transition')

  if (req.action === 'submit') {
    if (app.status !== 'draft' && app.status !== 'returned') return refuse('not_in_route', `An application can't be submitted while ${app.status}`)
    if (!own || req.actorRole !== 'applicant') return refuse('wrong_role', 'Only the applicant submits their own application')
    if (steps.length === 0) return refuse('invalid_state', 'The pinned rule version has no route')
    return { ok: true, fromStatus: app.status, toStatus: 'submitted', toStep: steps[0]!.stepOrder }
  }

  if (app.status === 'draft' || app.status === 'returned') return refuse('not_in_route', `Only the applicant can act while ${app.status}`)
  if (TERMINAL.includes(app.status)) return refuse('not_actionable', `No action is possible once ${app.status}`)

  const idx = steps.findIndex((s) => s.stepOrder === app.currentStep)
  const step = steps[idx]
  if (!step || !statusesAt(step).includes(app.status)) return refuse('invalid_state', 'Status and current step do not match the route')

  if (!step.allowedActions.includes(req.action)) return refuse('not_in_route', `${req.action} is not allowed at step ${step.stepOrder} (${step.role})`)
  if (req.actorRole !== step.role) return refuse('wrong_role', `Step ${step.stepOrder} is for the ${step.role} role`)
  if (own) return refuse('self_action', 'No one acts on their own application')

  // Keyed on the approver step, not the action name, so any forward action an
  // approver step allows (approve or hand_over) is covered.
  if (
    step.role === 'approver' &&
    isForward(req.action) &&
    rule.separateVerifierApprover &&
    history.some((e) => e.action === 'verify' && e.actorUserId === req.actorUserId)
  ) {
    return refuse('separation_of_duties', 'The approver may not be the person who verified this application')
  }
  if (step.role === 'finance' && decidedEarlier(history, req.actorUserId)) {
    return refuse('separation_of_duties', 'Finance may not act on an application they verified or approved')
  }

  if (req.action === 'return' || req.action === 'reject') {
    if (!req.reasonCode || !req.comment?.trim()) return refuse('reason_required', `A ${req.action} needs a reason code and a comment`)
    if (!rule.returnReasonCodes.some((r) => r.code === req.reasonCode)) return refuse('unknown_reason_code', 'That reason code is not in this rule version')
    return { ok: true, fromStatus: app.status, toStatus: req.action === 'return' ? 'returned' : 'rejected', toStep: null }
  }

  if (isForward(req.action)) {
    const next = steps[idx + 1]
    if (!next) return { ok: true, fromStatus: app.status, toStatus: 'completed', toStep: null }
    return { ok: true, fromStatus: app.status, toStatus: waitingStatus(next.role), toStep: next.stepOrder }
  }

  return refuse('not_in_route', `${req.action} is not a workflow action`)
}
