// Who holds a route step and who may see an application as staff (tickets 7
// and 8; ARCHITECTURE §3). Pure functions, shared by the review page, the
// actions and document links, so all three apply the same rule.
import { hasRole, type Principal, type Role } from './auth/principal.ts'
import type { Action, Status } from './workflow.ts'

/** Statuses in which an application waits for staff at its current step. */
export const WAITING_STATUSES = ['submitted', 'under_verification', 'pending_approval', 'sent_to_finance'] as const satisfies readonly Status[]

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

/**
 * Whether an approver or Finance step this user holds has already been decided
 * by someone (e.g. a second approver acting just after the first). They then
 * get "this has moved on", not "not found". Verifiers keep their view of the
 * application, so they don't need this.
 */
export function decidedAtMyStep(
  p: Principal,
  app: { rcId: number; serviceId: number },
  steps: readonly StepLike[],
  history: readonly { actorRole: Role }[],
): boolean {
  return steps.some((s) => s.role !== 'verifier' && holdsStep(p, app, steps, s.stepOrder) && history.some((e) => e.actorRole === s.role))
}
