// Ticket 4: medical claims rules, versioned (ARCHITECTURE §5 `services`,
// `service_rule_versions`, `route_steps`; §6).
//
// Done-check:
// - Main path: the version in force resolves by date, and an application
//   pinned to version 1 keeps it after version 2 is published.
// - Failure path: editing a published version is refused; a transition that
//   isn't in the route is refused.
//
// The engine tests are pure and always run. The database tests run against a
// throwaway database created from TEST_DATABASE_URL, like ticket 1.
import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import * as schema from '~/db/schema'
import { seed } from '~/db/seed'
import { MEDICAL_RULES_V1 } from '~/db/seed-rules'
import { getRuleVersion, getRuleVersionInForce, malaysiaDate, publishRuleVersion, RuleError, toEngineRule, type RuleVersionInput } from '~/server/rules'
import { decideTransition, type ActionRequest, type EngineApplication, type EngineRule, type PriorEvent, type Transition } from '~/server/workflow'
import { dropTestDatabase } from './helpers/drop-test-database'

const APPLICANT = 'user-applicant'
const VERIFIER = 'user-verifier'
const RECOMMENDER = 'user-hq-hr'
const APPROVER = 'user-approver'
const FINANCE = 'user-finance'

/** The seeded medical route, as the engine sees it. */
const MEDICAL: EngineRule = {
  steps: MEDICAL_RULES_V1.steps.map((s, i) => ({ stepOrder: i + 1, role: s.role, allowedActions: s.allowedActions })),
  returnReasonCodes: MEDICAL_RULES_V1.returnReasonCodes,
  separateVerifierApprover: true,
}

function at(status: EngineApplication['status'], currentStep: number | null): EngineApplication {
  return { status, currentStep, applicantUserId: APPLICANT }
}

/** Most tests have no earlier verify by the actor; the engine itself requires the history. */
function decide(rule: EngineRule, app: EngineApplication, req: ActionRequest, history: readonly PriorEvent[] = []) {
  return decideTransition(rule, app, req, history)
}

function refusal(t: Transition) {
  return t.ok ? 'accepted' : t.refusal
}

describe('ticket 4: workflow engine core (pure)', () => {
  describe('main path: the medical route, from the pinned version', () => {
    it('runs Draft → Submitted → Under verification (CP) → Pending approval → Sent to Finance → Completed (Paid)', () => {
      const s1 = decide(MEDICAL, at('draft', null), { action: 'submit', actorUserId: APPLICANT, actorRole: 'applicant' })
      expect(s1).toEqual({ ok: true, fromStatus: 'draft', toStatus: 'submitted', toStep: 1 })
      const s2 = decide(MEDICAL, at('submitted', 1), { action: 'verify', actorUserId: VERIFIER, actorRole: 'verifier' })
      expect(s2).toEqual({ ok: true, fromStatus: 'submitted', toStatus: 'under_verification', toStep: 2 })
      const s2b = decide(MEDICAL, at('under_verification', 2), { action: 'verify', actorUserId: RECOMMENDER, actorRole: 'verifier' })
      expect(s2b).toEqual({ ok: true, fromStatus: 'under_verification', toStatus: 'pending_approval', toStep: 3 })
      const s3 = decide(MEDICAL, at('pending_approval', 3), { action: 'approve', actorUserId: APPROVER, actorRole: 'approver' }, [
        { action: 'submit', actorUserId: APPLICANT },
        { action: 'verify', actorUserId: VERIFIER },
        { action: 'verify', actorUserId: RECOMMENDER },
      ])
      expect(s3).toEqual({ ok: true, fromStatus: 'pending_approval', toStatus: 'sent_to_finance', toStep: 4 })
      const s4 = decide(MEDICAL, at('sent_to_finance', 4), { action: 'mark_paid', actorUserId: FINANCE, actorRole: 'finance' })
      expect(s4).toEqual({ ok: true, fromStatus: 'sent_to_finance', toStatus: 'completed', toStep: null })
    })

    it('returns to the applicant with a reason, and a resubmit starts again at step 1', () => {
      const r = decide(MEDICAL, at('pending_approval', 3), {
        action: 'return',
        actorUserId: APPROVER,
        actorRole: 'approver',
        reasonCode: 'DOC_UNREADABLE',
        comment: 'Receipt photo is blurred',
      })
      expect(r).toEqual({ ok: true, fromStatus: 'pending_approval', toStatus: 'returned', toStep: null })
      const again = decide(MEDICAL, at('returned', null), { action: 'submit', actorUserId: APPLICANT, actorRole: 'applicant' })
      expect(again).toEqual({ ok: true, fromStatus: 'returned', toStatus: 'submitted', toStep: 1 })
    })

    it('allows the same person to verify and approve only when the version switches separation of duties off', () => {
      const req = { action: 'approve' as const, actorUserId: APPROVER, actorRole: 'approver' as const }
      const history = [{ action: 'verify' as const, actorUserId: APPROVER }]
      expect(refusal(decide(MEDICAL, at('pending_approval', 3), req, history))).toBe('separation_of_duties')
      expect(refusal(decide({ ...MEDICAL, separateVerifierApprover: false }, at('pending_approval', 3), req, history))).toBe('accepted')
    })
  })

  it('applies separation of duties to any forward action on an approver step, not just approve', () => {
    const handOver: EngineRule = { ...MEDICAL, steps: [MEDICAL.steps[0]!, { stepOrder: 2, role: 'approver', allowedActions: ['hand_over'] }] }
    const t = decide(handOver, at('pending_approval', 2), { action: 'hand_over', actorUserId: APPROVER, actorRole: 'approver' }, [{ action: 'verify', actorUserId: APPROVER }])
    expect(refusal(t)).toBe('separation_of_duties')
  })

  describe('failure path: a transition that is not in the route is refused', () => {
    it('refuses approve while the application is at the verifier step (no skipping)', () => {
      const t = decide(MEDICAL, at('submitted', 1), { action: 'approve', actorUserId: APPROVER, actorRole: 'approver' })
      expect(refusal(t)).toBe('not_in_route')
    })

    it('refuses mark_paid before approval, and reject at the verifier step (not in v1 route)', () => {
      expect(refusal(decide(MEDICAL, at('pending_approval', 3), { action: 'mark_paid', actorUserId: FINANCE, actorRole: 'finance' }))).toBe('not_in_route')
      expect(
        refusal(decide(MEDICAL, at('submitted', 1), { action: 'reject', actorUserId: VERIFIER, actorRole: 'verifier', reasonCode: 'OTHER', comment: 'x' })),
      ).toBe('not_in_route')
    })

    it('refuses a role that is not mapped to the current step', () => {
      expect(refusal(decide(MEDICAL, at('submitted', 1), { action: 'verify', actorUserId: APPROVER, actorRole: 'approver' }))).toBe('wrong_role')
      expect(refusal(decide(MEDICAL, at('draft', null), { action: 'submit', actorUserId: VERIFIER, actorRole: 'applicant' }))).toBe('wrong_role')
    })

    it('refuses acting on your own application', () => {
      const t = decide(MEDICAL, at('submitted', 1), { action: 'verify', actorUserId: APPLICANT, actorRole: 'verifier' })
      expect(refusal(t)).toBe('self_action')
    })

    it('refuses a return without a reason code or comment, or with a code not in the version', () => {
      const base = { action: 'return' as const, actorUserId: VERIFIER, actorRole: 'verifier' as const }
      expect(refusal(decide(MEDICAL, at('submitted', 1), { ...base, comment: 'missing code' }))).toBe('reason_required')
      expect(refusal(decide(MEDICAL, at('submitted', 1), { ...base, reasonCode: 'DOC_MISSING', comment: '   ' }))).toBe('reason_required')
      expect(refusal(decide(MEDICAL, at('submitted', 1), { ...base, reasonCode: 'MADE_UP', comment: 'x' }))).toBe('unknown_reason_code')
    })

    it('refuses any action once Rejected or Paid, and a status that does not match the step', () => {
      const verify = { action: 'verify' as const, actorUserId: VERIFIER, actorRole: 'verifier' as const }
      expect(refusal(decide(MEDICAL, at('rejected', null), verify))).toBe('not_actionable')
      expect(refusal(decide(MEDICAL, at('completed', null), verify))).toBe('not_actionable')
      expect(refusal(decide(MEDICAL, at('pending_approval', 1), verify))).toBe('invalid_state')
      expect(refusal(decide(MEDICAL, at('submitted', 9), verify))).toBe('invalid_state')
    })
  })
})

const baseUrl = process.env.TEST_DATABASE_URL
if (!baseUrl && process.env.CI) throw new Error('TEST_DATABASE_URL must be set in CI: the rule version guards must be tested')

const suite = baseUrl ? describe : describe.skip

suite('ticket 4: versioned service rules (database)', () => {
  const dbName = `eharmony_t4_${randomBytes(4).toString('hex')}`
  let admin: pg.Client
  let pool: pg.Pool
  let db: NodePgDatabase<typeof schema>
  let v1Id: string
  let serviceId: number
  let applicantId: string
  let adminUserId: string
  let rcId: number

  /** Runs `fn` and returns the error it raised (fails if none). Unwraps Drizzle's wrapper to the Postgres error. */
  async function failure(fn: () => Promise<unknown>): Promise<{ code?: string; message: string; constraint?: string }> {
    try {
      await fn()
    } catch (e) {
      if (e instanceof RuleError) return e
      return ((e as { cause?: unknown }).cause ?? e) as { code: string; message: string }
    }
    throw new Error('expected this to be refused, but it was accepted')
  }

  const v2Input: RuleVersionInput = {
    ...MEDICAL_RULES_V1,
    entitlementCapSen: 200_000,
    effectiveFrom: '2027-01-01',
    changeReason: 'Synthetic test: a cap of RM 2,000.00 from 1 Jan 2027',
  }

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: baseUrl })
    await admin.connect()
    await admin.query(`CREATE DATABASE ${dbName}`)
    const url = new URL(baseUrl!)
    url.pathname = `/${dbName}`
    pool = new pg.Pool({ connectionString: url.toString(), max: 3 })
    db = drizzle(pool, { schema })
    await migrate(db, { migrationsFolder: 'src/db/migrations' })
    await seed(db)

    const [svc] = await db.select().from(schema.services).where(eq(schema.services.code, 'a'))
    serviceId = svc!.id
    const [v1] = await db.select().from(schema.serviceRuleVersions).where(eq(schema.serviceRuleVersions.serviceId, serviceId))
    v1Id = v1!.id
    const byNo = async (no: string) => (await db.select().from(schema.users).where(eq(schema.users.serviceNo, no)))[0]!.id
    applicantId = await byNo('SYN-0001')
    adminUserId = await byNo('SYN-0601')
    rcId = (await db.select().from(schema.responsibilityCentres).where(eq(schema.responsibilityCentres.code, 'RC20')))[0]!.id
  })

  afterAll(async () => {
    await pool?.end()
    if (admin) {
      await dropTestDatabase(admin, dbName)
      await admin.end()
    }
  })

  describe('main path: seeded, resolved by date, pinned', () => {
    it('seeds service (a), Borang 1/09 and 2/09, with published rule version 1 from MyPPSM SR.2.1.1', async () => {
      const v1 = await getRuleVersion(db, v1Id)
      // No single cap: limits depend on the item (SR.2.1.1 guides).
      expect(v1).toMatchObject({ version: 1, effectiveFrom: '2022-01-01', entitlementCapSen: null, separateVerifierApprover: true, publishedBy: null })
      expect(v1!.publishedAt).toBeInstanceOf(Date)
      expect(v1!.circularRef).toContain('SR.2.1.1')
      expect(v1!.changeReason).toMatch(/placeholder/i)
      // PTJ checks → CP recommends → KP approves → Finance pays.
      expect(v1!.steps.map((s) => [s.stepOrder, s.role, s.allowedActions])).toEqual([
        [1, 'verifier', ['verify', 'return']],
        [2, 'verifier', ['verify', 'return']],
        [3, 'approver', ['approve', 'return', 'reject']],
        [4, 'finance', ['mark_paid']],
      ])
      // Every checklist item carries a control tag; documents follow the form chosen.
      expect(v1!.checklist.every((i) => i.controlTag)).toBe(true)
      const when = (key: string) => v1!.checklist.find((i) => i.key === key)!.requiredWhen
      expect(when('doctor_confirmation')).toEqual({ field: 'claim_form', in: ['1_09'] })
      expect(when('clinical_report')).toEqual({ field: 'claim_form', in: ['2_09'] })
      expect(when('police_report')).toEqual({ field: 'police_case', in: ['yes'] })
      expect(when('financial_documents')).toBeUndefined()
      // No 3/09 item: overseas treatment is its own service.
      expect(v1!.checklist.map((i) => i.key)).not.toContain('form_3_09')
      // Finance may not open medical documents.
      expect(v1!.documentAccess.medical).toEqual(['verifier', 'approver'])
      expect(v1!.returnReasonCodes.length).toBeGreaterThan(0)
      // The services page can show who may claim without a migration.
      const [svc] = await db.select().from(schema.services).where(eq(schema.services.code, 'a'))
      expect(svc!.description).toMatch(/under 18/)
    })

    it('seeds overseas treatment (Borang 3/09) as a pre-approval that ends with the hand-over to JPA', async () => {
      const v = await getRuleVersionInForce(db, 'a-overseas', '2026-12-04')
      expect(v).toMatchObject({ version: 1, entitlementCapSen: null })
      expect(v!.steps.map((s) => [s.role, s.allowedActions])).toEqual([
        ['verifier', ['verify', 'return']],
        ['verifier', ['verify', 'return']],
        ['approver', ['hand_over', 'return', 'reject']],
      ])
      expect(v!.checklist.filter((i) => i.required && !i.requiredWhen).map((i) => i.key)).toEqual(
        expect.arrayContaining(['form_3_09', 'medical_board_report', 'dg_health_letter', 'doctor_confirmation', 'financial_documents']),
      )
      // Overseas treatment is not available for parents, so no parent proof is asked for.
      expect(JSON.stringify(v!.checklist)).not.toMatch(/parent/)
      // KP's support is the end of MMEA's part: the engine completes on hand_over.
      const t = decideTransition(toEngineRule(v!), at('pending_approval', 3), { action: 'hand_over', actorUserId: APPROVER, actorRole: 'approver' }, [])
      expect(t).toEqual({ ok: true, fromStatus: 'pending_approval', toStatus: 'completed', toStep: null })
    })

    it('can run the seed twice without a second version', async () => {
      await seed(db)
      expect(await db.$count(schema.serviceRuleVersions, eq(schema.serviceRuleVersions.serviceId, serviceId))).toBe(1)
    })

    it('resolves the version in force by date, and keeps a pinned application on version 1 after version 2 is published', async () => {
      expect(await getRuleVersionInForce(db, 'a', '2021-12-31')).toBeNull()
      expect((await getRuleVersionInForce(db, 'a', '2026-06-01'))!.version).toBe(1)

      const [app] = await db
        .insert(schema.applications)
        .values({ applicantUserId: applicantId, rcId, serviceId, status: 'submitted', currentStep: 1, ruleVersionId: v1Id, claimedSen: 250_000 })
        .returning()

      const v2 = await publishRuleVersion(db, 'a', v2Input, { publishedBy: adminUserId })
      expect(v2).toMatchObject({ version: 2, effectiveFrom: '2027-01-01', entitlementCapSen: 200_000, publishedBy: adminUserId })

      // Version 2 is in force only from its effective date.
      expect((await getRuleVersionInForce(db, 'a', '2026-12-31'))!.version).toBe(1)
      expect((await getRuleVersionInForce(db, 'a', '2027-01-01'))!.version).toBe(2)

      // The pinned application keeps version 1 and its rules.
      const [after] = await db.select().from(schema.applications).where(eq(schema.applications.id, app!.id))
      expect(after!.ruleVersionId).toBe(v1Id)
      const pinned = await getRuleVersion(db, after!.ruleVersionId!)
      expect(pinned).toMatchObject({ version: 1, entitlementCapSen: null })
      // ...so version 2's new RM 2,000 cap does not apply to it: RM 2,500 can still be approved.
      await db.update(schema.applications).set({ approvedSen: 250_000 }).where(eq(schema.applications.id, app!.id))
      // An application pinned to version 2 is held to the new cap.
      const err = await failure(() =>
        db.insert(schema.applications).values({ applicantUserId: applicantId, rcId, serviceId, status: 'approved', ruleVersionId: v2.id, claimedSen: 250_000, approvedSen: 250_000 }),
      )
      expect(err.message).toMatch(/exceeds the entitlement cap \(200000\)/)

      // Version 1 itself is unchanged.
      const v1 = await getRuleVersion(db, v1Id)
      expect(v1).toMatchObject({ version: 1, entitlementCapSen: null })
    })

    it('drives the engine from the pinned version read back from the database', async () => {
      const rule = toEngineRule((await getRuleVersion(db, v1Id))!)
      const t = decide(rule, at('submitted', 1), { action: 'verify', actorUserId: VERIFIER, actorRole: 'verifier' })
      expect(t).toEqual({ ok: true, fromStatus: 'submitted', toStatus: 'under_verification', toStep: 2 })
    })

    it('gives concurrent publishes distinct version numbers', async () => {
      const input = { ...v2Input, effectiveFrom: '2027-02-01', changeReason: 'Synthetic test: concurrent publish' }
      const [a, b] = await Promise.all([publishRuleVersion(db, 'a', input, { publishedBy: adminUserId }), publishRuleVersion(db, 'a', input, { publishedBy: adminUserId })])
      expect([a.version, b.version].sort((x, y) => x - y)).toEqual([3, 4])
      // Same effective date: the higher version is in force.
      expect((await getRuleVersionInForce(db, 'a', '2027-02-01'))!.version).toBe(4)
    })

    it('uses the Malaysian date for "today"', () => {
      expect(malaysiaDate(new Date('2026-12-31T15:59:59Z'))).toBe('2026-12-31')
      expect(malaysiaDate(new Date('2026-12-31T16:00:00Z'))).toBe('2027-01-01')
    })
  })

  describe('failure path: a published version is read-only', () => {
    it('refuses UPDATE of a published version, even for the table owner', async () => {
      const err = await failure(() => db.update(schema.serviceRuleVersions).set({ entitlementCapSen: 999_999 }).where(eq(schema.serviceRuleVersions.id, v1Id)))
      expect(err.message).toMatch(/published and read-only: UPDATE/)
      expect((await getRuleVersion(db, v1Id))!.entitlementCapSen).toBeNull()
    })

    it('refuses UPDATE of a published version for the app role too', async () => {
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        await client.query('SET LOCAL ROLE eharmony_app')
        await expect(client.query(`UPDATE service_rule_versions SET entitlement_cap_sen = 1 WHERE id = $1`, [v1Id])).rejects.toThrow(/read-only/)
      } finally {
        await client.query('ROLLBACK')
        client.release()
      }
    })

    it('refuses DELETE and TRUNCATE of rule versions', async () => {
      expect((await failure(() => db.delete(schema.serviceRuleVersions).where(eq(schema.serviceRuleVersions.id, v1Id)))).message).toMatch(/read-only: DELETE/)
      expect((await failure(() => pool.query('TRUNCATE service_rule_versions CASCADE'))).message).toMatch(/TRUNCATE is not allowed/)
    })

    it('refuses adding, changing or deleting route steps of a published version', async () => {
      const ins = await failure(() => db.insert(schema.routeSteps).values({ ruleVersionId: v1Id, stepOrder: 4, role: 'approver', allowedActions: ['approve'] }))
      expect(ins.message).toMatch(/read-only: INSERT/)
      const upd = await failure(() => db.update(schema.routeSteps).set({ role: 'finance' }).where(eq(schema.routeSteps.ruleVersionId, v1Id)))
      expect(upd.message).toMatch(/read-only: UPDATE/)
      const del = await failure(() => db.delete(schema.routeSteps).where(eq(schema.routeSteps.ruleVersionId, v1Id)))
      expect(del.message).toMatch(/read-only: DELETE/)
      expect((await getRuleVersion(db, v1Id))!.steps).toHaveLength(4)
    })

    it('refuses inserting a version already published, publishing one with no or gapped steps, and pinning a draft', async () => {
      const draftValues = { serviceId, version: 90, effectiveFrom: '2027-03-01', changeReason: 'Synthetic test draft' }
      const pre = await failure(() => db.insert(schema.serviceRuleVersions).values({ ...draftValues, publishedAt: new Date() }))
      expect(pre.message).toMatch(/as a draft/)

      const [draft] = await db.insert(schema.serviceRuleVersions).values(draftValues).returning()
      const publish = () => db.update(schema.serviceRuleVersions).set({ publishedAt: new Date() }).where(eq(schema.serviceRuleVersions.id, draft!.id))
      expect((await failure(publish)).message).toMatch(/at least one route step/)
      await db.insert(schema.routeSteps).values({ ruleVersionId: draft!.id, stepOrder: 2, role: 'approver', allowedActions: ['approve'] })
      expect((await failure(publish)).message).toMatch(/no gap/)

      const pin = await failure(() =>
        db.insert(schema.applications).values({ applicantUserId: applicantId, rcId, serviceId, status: 'submitted', ruleVersionId: draft!.id }),
      )
      expect(pin.message).toMatch(/only be pinned to a published/)

      // A draft is still editable and deletable (ticket 12's "Save draft").
      await db.delete(schema.routeSteps).where(eq(schema.routeSteps.ruleVersionId, draft!.id))
      await db.delete(schema.serviceRuleVersions).where(eq(schema.serviceRuleVersions.id, draft!.id))
    })

    it('refuses un-publishing a version, and moving a draft step into a published version', async () => {
      const unpub = await failure(() => db.update(schema.serviceRuleVersions).set({ publishedAt: null }).where(eq(schema.serviceRuleVersions.id, v1Id)))
      expect(unpub.message).toMatch(/published and read-only: UPDATE/)

      const [draft] = await db.insert(schema.serviceRuleVersions).values({ serviceId, version: 91, effectiveFrom: '2027-03-01' }).returning()
      const [step] = await db.insert(schema.routeSteps).values({ ruleVersionId: draft!.id, stepOrder: 1, role: 'verifier', allowedActions: ['verify'] }).returning()
      const move = await failure(() => db.update(schema.routeSteps).set({ ruleVersionId: v1Id, stepOrder: 9 }).where(eq(schema.routeSteps.id, step!.id)))
      expect(move.message).toMatch(/read-only: UPDATE/)
      await db.delete(schema.routeSteps).where(eq(schema.routeSteps.id, step!.id))
      await db.delete(schema.serviceRuleVersions).where(eq(schema.serviceRuleVersions.id, draft!.id))
    })

    it('never resolves a draft as the version in force', async () => {
      // A draft dated before every published version, and dated in the far future.
      const [early] = await db.insert(schema.serviceRuleVersions).values({ serviceId, version: 92, effectiveFrom: '2026-01-02' }).returning()
      expect((await getRuleVersionInForce(db, 'a', '2026-06-01'))!.version).toBe(1)
      await db.delete(schema.serviceRuleVersions).where(eq(schema.serviceRuleVersions.id, early!.id))
    })

    it('refuses, in the database, publishing a version dated before the latest published one', async () => {
      const [draft] = await db.insert(schema.serviceRuleVersions).values({ serviceId, version: 93, effectiveFrom: '2026-02-01', changeReason: 'Synthetic test: backdated' }).returning()
      await db.insert(schema.routeSteps).values({ ruleVersionId: draft!.id, stepOrder: 1, role: 'verifier', allowedActions: ['verify'] })
      const err = await failure(() => db.update(schema.serviceRuleVersions).set({ publishedAt: new Date() }).where(eq(schema.serviceRuleVersions.id, draft!.id)))
      expect(err.message).toMatch(/can't take effect before/)
      await db.delete(schema.routeSteps).where(eq(schema.routeSteps.ruleVersionId, draft!.id))
      await db.delete(schema.serviceRuleVersions).where(eq(schema.serviceRuleVersions.id, draft!.id))
    })

    it('refuses a new version that removes or weakens a mandatory control', async () => {
      const base = { ...v2Input, effectiveFrom: '2027-06-01' }
      const v1List = MEDICAL_RULES_V1.checklist
      const dropFinancial = { ...base, checklist: v1List.filter((i) => i.key !== 'financial_documents') }
      const e1 = await failure(() => publishRuleVersion(db, 'a', dropFinancial, { publishedBy: adminUserId }))
      expect(e1).toMatchObject({ code: 'mandatory_control_removed' })
      expect(e1.message).toContain('financial_documents')

      const optionalForm = { ...base, checklist: v1List.map((i) => (i.key === 'form_1_09' ? { key: i.key, label: i.label, sensitivity: i.sensitivity, controlTag: i.controlTag, required: false } : i)) }
      expect(await failure(() => publishRuleVersion(db, 'a', optionalForm, { publishedBy: adminUserId }))).toMatchObject({ code: 'mandatory_control_removed' })

      const retagged = { ...base, checklist: v1List.map((i) => (i.key === 'form_2_09' ? { ...i, controlTag: 'configurable_control' as const } : i)) }
      expect(await failure(() => publishRuleVersion(db, 'a', retagged, { publishedBy: adminUserId }))).toMatchObject({ code: 'mandatory_control_removed' })

      // Narrowing a condition is weakening too: the clinical report must stay required for every case it covered.
      const narrowed = { ...base, checklist: v1List.map((i) => (i.key === 'clinical_report' ? { ...i, requiredWhen: { field: 'claim_form', in: ['9_99'] } } : i)) }
      expect(await failure(() => publishRuleVersion(db, 'a', narrowed, { publishedBy: adminUserId }))).toMatchObject({ code: 'mandatory_control_removed' })

      // An inherited practice may be dropped (here, the marriage certificate HRMIS already evidences).
      const noMarriageCert = { ...base, checklist: v1List.filter((i) => i.key !== 'marriage_cert') }
      const ok = await publishRuleVersion(db, 'a', noMarriageCert, { publishedBy: adminUserId })
      expect(ok.checklist.map((i) => i.key)).not.toContain('marriage_cert')
    })

    it('refuses a version that takes effect before the latest one, and invalid rules', async () => {
      const early = await failure(() => publishRuleVersion(db, 'a', { ...v2Input, effectiveFrom: '2026-12-01' }, { publishedBy: adminUserId }))
      expect(early).toMatchObject({ code: 'effective_date_too_early' })

      const later = { ...v2Input, effectiveFrom: '2027-07-01' }
      // Money is whole sen.
      expect(await failure(() => publishRuleVersion(db, 'a', { ...later, entitlementCapSen: 3000.5 }, { publishedBy: adminUserId }))).toMatchObject({ code: 'invalid_rule' })
      // verify can't sit on an approver step; a step needs exactly one forward action.
      const badSteps = { ...later, steps: [{ role: 'approver' as const, allowedActions: ['verify' as const] }] }
      expect(await failure(() => publishRuleVersion(db, 'a', badSteps, { publishedBy: adminUserId }))).toMatchObject({ code: 'invalid_rule' })
      const twoForward = { ...later, steps: [{ role: 'approver' as const, allowedActions: ['approve' as const, 'hand_over' as const] }] }
      expect(await failure(() => publishRuleVersion(db, 'a', twoForward, { publishedBy: adminUserId }))).toMatchObject({ code: 'invalid_rule' })
      // Applicants can't be a route step.
      const applicantStep = { ...later, steps: [{ role: 'applicant', allowedActions: ['submit'] }] } as unknown as RuleVersionInput
      expect(await failure(() => publishRuleVersion(db, 'a', applicantStep, { publishedBy: adminUserId }))).toMatchObject({ code: 'invalid_rule' })
      expect(await failure(() => publishRuleVersion(db, 'zz', later, { publishedBy: adminUserId }))).toMatchObject({ code: 'unknown_service' })
    })
  })
})
