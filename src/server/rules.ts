// Service rules, versioned (ARCHITECTURE §5 `service_rule_versions`,
// `route_steps`; §6; ticket 4).
//
// - The version in force on a date is the newest PUBLISHED version whose
//   `effective_from` is on or before that date (Malaysia time).
// - Publishing always creates the next version. Nothing here edits a
//   version: the database refuses any change to a published one
//   (0003_rule_guards.sql), so there is deliberately no update function.
// - A new version can't drop, or make optional, a mandatory control that the
//   previous version required (PILOT-REFERENCE §1: mandatory JPA and JANM
//   controls are never removed).
//
// Who may publish is ticket 12's admin route (role check from ticket 3).
// This module takes the publishing user's id and trusts the caller for that.
import { and, asc, desc, eq, isNotNull, lte, max } from 'drizzle-orm'
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core'
import { z } from 'zod'
import * as schema from '../db/schema.ts'
import { BACK_ACTIONS, FORWARD_ACTION_ROLES, FORWARD_ACTIONS, STEP_ROLES, type EngineRule } from './workflow.ts'

type Db = PgDatabase<PgQueryResultHKT, typeof schema>

export type RuleVersionRow = typeof schema.serviceRuleVersions.$inferSelect
export type RouteStepRow = typeof schema.routeSteps.$inferSelect
export interface RuleVersion extends RuleVersionRow {
  steps: RouteStepRow[]
}

export type RuleErrorCode = 'unknown_service' | 'invalid_rule' | 'effective_date_too_early' | 'mandatory_control_removed'

// No TypeScript parameter properties here: `npm run db:seed` runs this file
// with Node's type stripping, which can't handle them.
export class RuleError extends Error {
  readonly code: RuleErrorCode
  constructor(code: RuleErrorCode, message: string) {
    super(message)
    this.name = 'RuleError'
    this.code = code
  }
}

/** Today's date in Malaysia (UTC+8, no daylight saving), as YYYY-MM-DD. Rule dates are Malaysian dates. */
export function malaysiaDate(now: Date = new Date()): string {
  return new Date(now.getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10)
}

// ---------------------------------------------------------------------------
// Input validation (Zod). Amounts are whole sen; roles and actions come from
// the database enums.
// ---------------------------------------------------------------------------

const isoDate = z.iso.date()
const controlTag = z.enum(['mandatory_control', 'configurable_control', 'inherited_practice', 'digital_redesign_opportunity'])
const key = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, 'lower-case letters, digits and underscores')

const checklistItem = z
  .strictObject({
    key,
    label: z.string().trim().min(1).max(200),
    required: z.boolean(),
    requiredWhen: z.strictObject({ field: key, in: z.array(z.string().regex(/^[a-z0-9][a-z0-9_]{0,39}$/)).min(1).max(10) }).optional(),
    sensitivity: z.enum(schema.documentSensitivity.enumValues),
    controlTag,
  })
  .refine((i) => i.required || !i.requiredWhen, { message: 'requiredWhen only applies to a required item' })

const reasonCode = z.strictObject({
  code: z.string().regex(/^[A-Z][A-Z0-9_]{1,39}$/, 'upper-case letters, digits and underscores'),
  label: z.string().trim().min(1).max(200),
})

const sla = z.int().min(1).max(365).nullable()

const routeStep = z
  .strictObject({
    role: z.enum(STEP_ROLES),
    allowedActions: z.array(z.enum([...FORWARD_ACTIONS, ...BACK_ACTIONS])).min(1),
    slaDays: sla.default(null),
  })
  .superRefine((s, ctx) => {
    if (new Set(s.allowedActions).size !== s.allowedActions.length) ctx.addIssue({ code: 'custom', message: 'An action is listed twice' })
    const forward = s.allowedActions.filter((a) => (FORWARD_ACTIONS as readonly string[]).includes(a)) as (typeof FORWARD_ACTIONS)[number][]
    if (forward.length !== 1) ctx.addIssue({ code: 'custom', message: 'Each step needs exactly one forward action (verify, approve, mark_paid or hand_over)' })
    for (const a of forward) {
      if (!FORWARD_ACTION_ROLES[a].includes(s.role)) ctx.addIssue({ code: 'custom', message: `${a} can't be on a ${s.role} step` })
    }
  })

const financeDocument = z.strictObject({
  template: key,
  fromStatus: z.enum(['pending_approval', 'sent_to_finance', 'completed']),
  roles: z.array(z.enum(['verifier', 'approver', 'finance'])).min(1).max(3),
  changeLabel: z.string().trim().min(1).max(200),
  attach: z.array(key).max(20).default([]),
})

export const ruleVersionInput = z
  .strictObject({
    checklist: z.array(checklistItem).min(1),
    /** Whole sen. Null means no cap. */
    entitlementCapSen: z.int().min(0).max(Number.MAX_SAFE_INTEGER).nullable(),
    slaDays: sla.default(null),
    circularRef: z.string().trim().min(1).max(500).nullable(),
    documentAccess: z.partialRecord(z.enum(schema.documentSensitivity.enumValues), z.array(z.enum(STEP_ROLES)).max(STEP_ROLES.length)),
    returnReasonCodes: z.array(reasonCode),
    /** Print documents for Finance, e.g. the Kew.8 (ticket 17). */
    financeDocuments: z.array(financeDocument).max(5).default([]),
    separateVerifierApprover: z.boolean(),
    effectiveFrom: isoDate,
    changeReason: z.string().trim().min(1).max(1000),
    /** In order: the first entry is step 1. */
    steps: z.array(routeStep).min(1).max(10),
  })
  .superRefine((r, ctx) => {
    const keys = r.checklist.map((i) => i.key)
    if (new Set(keys).size !== keys.length) ctx.addIssue({ code: 'custom', path: ['checklist'], message: 'Checklist keys must be unique' })
    const codes = r.returnReasonCodes.map((c) => c.code)
    if (new Set(codes).size !== codes.length) ctx.addIssue({ code: 'custom', path: ['returnReasonCodes'], message: 'Reason codes must be unique' })
    const usesReasons = r.steps.some((s) => s.allowedActions.some((a) => (BACK_ACTIONS as readonly string[]).includes(a)))
    if (usesReasons && codes.length === 0) ctx.addIssue({ code: 'custom', path: ['returnReasonCodes'], message: 'A route with return or reject needs reason codes' })
    const templates = r.financeDocuments.map((d) => d.template)
    if (new Set(templates).size !== templates.length) ctx.addIssue({ code: 'custom', path: ['financeDocuments'], message: 'A template is listed twice' })
    for (const d of r.financeDocuments) {
      for (const k of d.attach) {
        if (!keys.includes(k)) ctx.addIssue({ code: 'custom', path: ['financeDocuments'], message: `Attached item ${k} is not on the checklist` })
      }
    }
    for (const sensitivity of new Set(r.checklist.map((i) => i.sensitivity))) {
      if (!r.documentAccess[sensitivity]?.length) {
        ctx.addIssue({ code: 'custom', path: ['documentAccess'], message: `Say which roles may open ${sensitivity} documents` })
      }
    }
  })

export type RuleVersionInput = z.input<typeof ruleVersionInput>

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

async function withSteps(db: Db, row: RuleVersionRow | undefined): Promise<RuleVersion | null> {
  if (!row) return null
  const steps = await db.select().from(schema.routeSteps).where(eq(schema.routeSteps.ruleVersionId, row.id)).orderBy(asc(schema.routeSteps.stepOrder))
  return { ...row, steps }
}

async function serviceIdOf(db: Db, serviceCode: string): Promise<number> {
  const [svc] = await db.select({ id: schema.services.id }).from(schema.services).where(eq(schema.services.code, serviceCode))
  if (!svc) throw new RuleError('unknown_service', `No service with code ${serviceCode}`)
  return svc.id
}

/** The published version in force for a service on `onDate` (YYYY-MM-DD, Malaysian date). Null if none is in force yet. */
export async function getRuleVersionInForce(db: Db, serviceCode: string, onDate: string = malaysiaDate()): Promise<RuleVersion | null> {
  const date = isoDate.parse(onDate)
  const serviceId = await serviceIdOf(db, serviceCode)
  const [row] = await db
    .select()
    .from(schema.serviceRuleVersions)
    .where(
      and(
        eq(schema.serviceRuleVersions.serviceId, serviceId),
        isNotNull(schema.serviceRuleVersions.publishedAt),
        lte(schema.serviceRuleVersions.effectiveFrom, date),
      ),
    )
    .orderBy(desc(schema.serviceRuleVersions.effectiveFrom), desc(schema.serviceRuleVersions.version))
    .limit(1)
  return withSteps(db, row)
}

/** A rule version by id, with its route. Used for an application's pinned version. */
export async function getRuleVersion(db: Db, id: string): Promise<RuleVersion | null> {
  const [row] = await db.select().from(schema.serviceRuleVersions).where(eq(schema.serviceRuleVersions.id, id))
  return withSteps(db, row)
}

/** The engine's view of a rule version. */
export function toEngineRule(v: RuleVersion): EngineRule {
  return {
    steps: v.steps.map((s) => ({ stepOrder: s.stepOrder, role: s.role, allowedActions: s.allowedActions })),
    returnReasonCodes: v.returnReasonCodes,
    separateVerifierApprover: v.separateVerifierApprover,
  }
}

// ---------------------------------------------------------------------------
// Publish
// ---------------------------------------------------------------------------

/** Every mandatory control the previous version required must still be required, the same way. */
function removedMandatoryControls(prev: schema.ChecklistItem[], next: schema.ChecklistItem[]): string[] {
  return prev
    .filter((p) => p.controlTag === 'mandatory_control' && p.required)
    .filter((p) => {
      const n = next.find((i) => i.key === p.key)
      if (!n || !n.required || n.controlTag !== 'mandatory_control') return true
      // Adding a condition to an unconditional control makes it optional in some cases.
      if (!p.requiredWhen) return !!n.requiredWhen
      if (!n.requiredWhen) return false // now always required: stricter, fine
      // Same field, and still required in every case it was required before.
      const before = p.requiredWhen.in
      const after = n.requiredWhen.in
      return n.requiredWhen.field !== p.requiredWhen.field || before.some((v) => !after.includes(v))
    })
    .map((p) => p.key)
}

/**
 * Publishes the next rule version of a service, with its route, in one
 * transaction. Earlier versions are untouched, so applications pinned to them
 * keep their rules.
 */
export async function publishRuleVersion(
  db: Db,
  serviceCode: string,
  input: RuleVersionInput,
  opts: { publishedBy: string | null; now?: Date },
): Promise<RuleVersion> {
  const parsed = ruleVersionInput.safeParse(input)
  if (!parsed.success) throw new RuleError('invalid_rule', z.prettifyError(parsed.error))
  const r = parsed.data
  const now = opts.now ?? new Date()

  return db.transaction(async (tx) => {
    // Lock the service row so two publishes can't take the same version number.
    const [svc] = await tx.select({ id: schema.services.id }).from(schema.services).where(eq(schema.services.code, serviceCode)).for('update')
    if (!svc) throw new RuleError('unknown_service', `No service with code ${serviceCode}`)

    const [latest] = await tx
      .select()
      .from(schema.serviceRuleVersions)
      .where(and(eq(schema.serviceRuleVersions.serviceId, svc.id), isNotNull(schema.serviceRuleVersions.publishedAt)))
      .orderBy(desc(schema.serviceRuleVersions.version))
      .limit(1)
    if (latest) {
      if (r.effectiveFrom < latest.effectiveFrom) {
        throw new RuleError('effective_date_too_early', `Version ${latest.version} takes effect on ${latest.effectiveFrom}; a new version can't take effect before it`)
      }
      const removed = removedMandatoryControls(latest.checklist, r.checklist)
      if (removed.length > 0) throw new RuleError('mandatory_control_removed', `Mandatory controls can't be removed or made optional: ${removed.join(', ')}`)
    }

    // Drafts (ticket 12) also hold version numbers, so count them too.
    const [{ top } = { top: null }] = await tx
      .select({ top: max(schema.serviceRuleVersions.version) })
      .from(schema.serviceRuleVersions)
      .where(eq(schema.serviceRuleVersions.serviceId, svc.id))

    const [draft] = await tx
      .insert(schema.serviceRuleVersions)
      .values({
        serviceId: svc.id,
        version: (top ?? 0) + 1,
        checklist: r.checklist,
        entitlementCapSen: r.entitlementCapSen,
        slaDays: r.slaDays,
        circularRef: r.circularRef,
        documentAccess: r.documentAccess,
        returnReasonCodes: r.returnReasonCodes,
        financeDocuments: r.financeDocuments,
        separateVerifierApprover: r.separateVerifierApprover,
        effectiveFrom: r.effectiveFrom,
        changeReason: r.changeReason,
      })
      .returning()
    if (!draft) throw new Error('Rule version insert returned nothing')

    await tx.insert(schema.routeSteps).values(
      r.steps.map((s, i) => ({ ruleVersionId: draft.id, stepOrder: i + 1, role: s.role, allowedActions: s.allowedActions, slaDays: s.slaDays })),
    )

    const [published] = await tx
      .update(schema.serviceRuleVersions)
      .set({ publishedAt: now, publishedBy: opts.publishedBy })
      .where(eq(schema.serviceRuleVersions.id, draft.id))
      .returning()
    return (await withSteps(tx, published))!
  })
}
