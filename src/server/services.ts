// Services and guidelines (ARCHITECTURE §3 "Services and guidelines", §4
// `GET /services`, §5 `guidelines`; ticket 5).
//
// Every word the page shows about a service's rules comes from the database:
// the published rule version in force today (ticket 4) and the `guidelines`
// rows. Nothing here is hard-coded per service.
//
// What an applicant sees is a view, not the raw rule row. It leaves out who
// may open each document sensitivity and the return reason codes: those are
// for staff screens. It keeps the version's change note, because a version
// with placeholder values (the v1 cap, decision 15) must say so wherever its
// rules are shown.
//
// `assertServiceOpen()` is the server's check that a service can be started:
// open, and with a published rule version in force. Ticket 6's "create draft"
// calls it before writing anything.
import { asc, eq } from 'drizzle-orm'
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core'
import { z } from 'zod'
import * as schema from '../db/schema.ts'
import { getRuleVersionInForce, malaysiaDate, type RuleVersion } from './rules.ts'
import { FORWARD_ACTIONS } from './workflow.ts'

type Db = PgDatabase<PgQueryResultHKT, typeof schema>

export interface ChecklistView {
  key: string
  label: string
  required: boolean
  /** Present when the item is needed only for some applications: when form field `field` is one of `in`. */
  requiredWhen: { field: string; in: string[] } | null
  /** True for medical documents: only the roles the rules allow can open them. */
  medical: boolean
}

export interface RouteStepView {
  stepOrder: number
  role: string
  /** The step's one forward action (verify, approve, mark_paid or hand_over). */
  forwardAction: string | null
}

export interface RulesView {
  version: number
  /** YYYY-MM-DD, Malaysian date. */
  effectiveFrom: string
  checklist: ChecklistView[]
  route: RouteStepView[]
  /** Whole sen. Null means the rules set no cap. */
  entitlementCapSen: number | null
  slaDays: number | null
  circularRef: string | null
  /** Why this version exists; names any placeholder values still to confirm. */
  changeNote: string | null
}

export interface GuidelineView {
  title: string
  circularRef: string | null
  /** A public link. Private documents (storage keys) arrive with ticket 6's signed links. */
  url: string | null
}

export type ServiceAvailability = 'open' | 'scope_pending' | 'rules_pending'

export interface ServiceView {
  code: string
  name: string
  description: string | null
  /**
   * `open`: can be started. `scope_pending`: the service is closed in the
   * database (its scope is undecided). `rules_pending`: marked open, but no
   * published rule version is in force yet, so it can't be started.
   */
  availability: ServiceAvailability
  rules: RulesView | null
  guidelines: GuidelineView[]
}

export type ServiceErrorCode = 'unknown_service' | 'service_closed' | 'rules_pending'

export class ServiceError extends Error {
  constructor(
    readonly code: ServiceErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'ServiceError'
  }
}

/** Service codes are short lower-case masterlist codes, e.g. `a`, `b2`, `a-overseas`. */
export const serviceCode = z.string().regex(/^[a-z][a-z0-9-]{0,29}$/)

export function toRulesView(v: RuleVersion): RulesView {
  return {
    version: v.version,
    effectiveFrom: v.effectiveFrom,
    checklist: v.checklist.map((i) => ({
      key: i.key,
      label: i.label,
      required: i.required,
      requiredWhen: i.requiredWhen ?? null,
      medical: i.sensitivity === 'medical',
    })),
    route: v.steps.map((s) => ({
      stepOrder: s.stepOrder,
      role: s.role,
      forwardAction: s.allowedActions.find((a) => (FORWARD_ACTIONS as readonly string[]).includes(a)) ?? null,
    })),
    entitlementCapSen: v.entitlementCapSen,
    slaDays: v.slaDays,
    circularRef: v.circularRef,
    changeNote: v.changeReason,
  }
}

type ServiceRow = typeof schema.services.$inferSelect

async function viewOf(db: Db, svc: ServiceRow, onDate: string): Promise<ServiceView> {
  const rules = svc.status === 'open' ? await getRuleVersionInForce(db, svc.code, onDate) : null
  const guidelines = await db
    .select({ title: schema.guidelines.title, circularRef: schema.guidelines.circularRef, url: schema.guidelines.url })
    .from(schema.guidelines)
    .where(eq(schema.guidelines.serviceId, svc.id))
    .orderBy(asc(schema.guidelines.sortOrder), asc(schema.guidelines.title))
  return {
    code: svc.code,
    name: svc.name,
    description: svc.description,
    availability: svc.status !== 'open' ? 'scope_pending' : rules ? 'open' : 'rules_pending',
    rules: rules ? toRulesView(rules) : null,
    guidelines,
  }
}

const ORDER: Record<ServiceAvailability, number> = { open: 0, rules_pending: 1, scope_pending: 2 }

/** Every service, open ones first, each with the rules in force on `onDate`. */
export async function listServices(db: Db, onDate: string = malaysiaDate()): Promise<ServiceView[]> {
  const rows = await db.select().from(schema.services).orderBy(asc(schema.services.code))
  const views = []
  for (const svc of rows) views.push(await viewOf(db, svc, onDate))
  return views.sort((a, b) => ORDER[a.availability] - ORDER[b.availability])
}

/** One service by its code, or null if there is none. */
export async function getService(db: Db, code: string, onDate: string = malaysiaDate()): Promise<ServiceView | null> {
  const parsed = serviceCode.safeParse(code)
  if (!parsed.success) return null
  const [svc] = await db.select().from(schema.services).where(eq(schema.services.code, parsed.data))
  return svc ? viewOf(db, svc, onDate) : null
}

/**
 * Refuses to start an application for a service that is closed, unknown, or
 * has no published rules in force. Returns the service id and the rule
 * version to pin. Ticket 6 calls it on the server before creating a draft.
 */
export async function assertServiceOpen(db: Db, code: string, onDate: string = malaysiaDate()): Promise<{ serviceId: number; ruleVersion: RuleVersion }> {
  const parsed = serviceCode.safeParse(code)
  const [svc] = parsed.success ? await db.select().from(schema.services).where(eq(schema.services.code, parsed.data)) : []
  if (!svc) throw new ServiceError('unknown_service', 'This service does not exist.')
  if (svc.status !== 'open') throw new ServiceError('service_closed', 'This service is not open for applications in the pilot.')
  const ruleVersion = await getRuleVersionInForce(db, svc.code, onDate)
  if (!ruleVersion) throw new ServiceError('rules_pending', 'This service has no published rules yet, so it cannot be started.')
  return { serviceId: svc.id, ruleVersion }
}
