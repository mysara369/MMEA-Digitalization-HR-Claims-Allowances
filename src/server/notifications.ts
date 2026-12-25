// In-app notifications (ticket 10; ARCHITECTURE §3 header bell, §4
// `/notifications`, §6). In-app only: email and SMS wait for decision 10.
//
// Rules kept here:
// - Rows are written in the same transaction as the status and its audit
//   event, so a transition is never saved without its notifications.
// - A notification holds only a recipient and an event. Its wording is made
//   when it is read, from the service and the step: never a name, reason,
//   comment or amount.
// - Only the recipient can list or mark one. Anyone else gets "not found".
import { and, desc, eq, or, sql } from 'drizzle-orm'
import { z } from 'zod'
import * as schema from '../db/schema.ts'
import type { Principal, RoleAssignment } from './auth/principal.ts'
import type { AppDb } from './rate-limit.ts'
import { routesOf } from './routes.ts'
import { holdsStep, mayTakeStep, type StepLike } from './step-access.ts'
import type { Action, Role } from './workflow.ts'

/** The most the bell loads. */
export const NOTIFICATION_LIMIT = 100

export interface TransitionNotice {
  eventId: number
  app: { id: string; applicantUserId: string; rcId: number; serviceId: number }
  /** The step it now waits at; null when it went back to the applicant or closed. */
  toStep: number | null
  rule: { steps: readonly StepLike[]; separateVerifierApprover: boolean }
  at: Date
}

/** One notification for the applicant and one for each active officer who can take the next step. */
export async function notifyTransition(tx: AppDb, n: TransitionNotice): Promise<void> {
  const recipients = new Set([n.app.applicantUserId])
  const step = n.rule.steps.find((s) => s.stepOrder === n.toStep)
  if (step) {
    const ra = schema.roleAssignments
    const rows = await tx
      .select({ userId: ra.userId, role: ra.role, rcId: ra.rcId, serviceId: ra.serviceId })
      .from(ra)
      .innerJoin(schema.users, and(eq(schema.users.id, ra.userId), eq(schema.users.isActive, true)))
      .where(eq(ra.role, step.role))
    const history = await tx
      .select({ action: schema.workflowEvents.action, actorUserId: schema.workflowEvents.actorUserId })
      .from(schema.workflowEvents)
      .where(eq(schema.workflowEvents.applicationId, n.app.id))
      .orderBy(schema.workflowEvents.createdAt, schema.workflowEvents.id)
    const roles = new Map<string, RoleAssignment[]>()
    for (const { userId, ...a } of rows) roles.set(userId, [...(roles.get(userId) ?? []), a])
    for (const [userId, held] of roles) {
      if (mayTakeStep({ userId, roles: held }, n.app, n.rule, history, step.stepOrder)) recipients.add(userId)
    }
  }
  await tx
    .insert(schema.notifications)
    .values([...recipients].map((recipientUserId) => ({ recipientUserId, workflowEventId: n.eventId, createdAt: n.at })))
    .onConflictDoNothing()
}

export interface NotificationView {
  id: string
  /** `own`: about my application. `work`: an application waiting at my step. */
  kind: 'own' | 'work'
  applicationId: string
  text: string
  at: string
  read: boolean
}

const OWN_TEXT: Record<Action, string> = {
  create: 'was started',
  submit: 'was submitted',
  verify: 'passed an HR check',
  return: 'was returned to you to correct',
  approve: 'was approved',
  reject: 'was rejected',
  mark_paid: 'was paid',
  hand_over: 'was handed over',
}

const WORK_TEXT: Partial<Record<Role, string>> = {
  verifier: 'waiting for your HR check',
  approver: 'waiting for your approval',
  finance: 'waiting for you to record its payment',
}

/**
 * My notifications, newest first. One about work shows only while the
 * application still waits at that step and I still hold it, so it clears for
 * everyone once one officer has acted.
 */
export async function listNotifications(db: AppDb, p: Principal): Promise<{ items: NotificationView[]; unread: number }> {
  const n = schema.notifications
  const e = schema.workflowEvents
  const a = schema.applications
  const rows = await db
    .select({ id: n.id, readAt: n.readAt, at: n.createdAt, action: e.action, app: a, service: schema.services.name })
    .from(n)
    .innerJoin(e, eq(e.id, n.workflowEventId))
    .innerJoin(a, eq(a.id, e.applicationId))
    .innerJoin(schema.services, eq(schema.services.id, a.serviceId))
    .where(
      and(
        eq(n.recipientUserId, p.userId),
        or(eq(a.applicantUserId, p.userId), and(sql`${a.currentStep} IS NOT NULL`, sql`NOT EXISTS (SELECT 1 FROM ${e} later WHERE later.application_id = ${a.id} AND later.id > ${n.workflowEventId})`)),
      ),
    )
    .orderBy(desc(n.createdAt), desc(n.workflowEventId))
    .limit(NOTIFICATION_LIMIT)
  const routeOf = await routesOf(db, rows.map((r) => r.app.ruleVersionId))
  const items = rows.flatMap((r): NotificationView[] => {
    const base = { id: r.id, applicationId: r.app.id, at: r.at.toISOString(), read: r.readAt !== null }
    if (r.app.applicantUserId === p.userId) return [{ ...base, kind: 'own', text: `${r.service}: your application ${OWN_TEXT[r.action]}.` }]
    const steps = routeOf(r.app.ruleVersionId)
    const step = steps.find((s) => s.stepOrder === r.app.currentStep)
    if (!step || !holdsStep(p, r.app, steps, step.stepOrder)) return []
    return [{ ...base, kind: 'work', text: `${r.service}: an application is ${WORK_TEXT[step.role] ?? 'waiting for you'}.` }]
  })
  return { items, unread: items.filter((i) => !i.read).length }
}

/** Marks one of my notifications read; the first time read is kept. False when it isn't mine or doesn't exist. */
export async function markNotificationRead(db: AppDb, p: Principal, id: string): Promise<boolean> {
  if (!z.uuid().safeParse(id).success) return false
  const n = schema.notifications
  const done = await db
    .update(n)
    .set({ readAt: sql`coalesce(${n.readAt}, now())` })
    .where(and(eq(n.id, id), eq(n.recipientUserId, p.userId)))
    .returning({ id: n.id })
  return done.length > 0
}
