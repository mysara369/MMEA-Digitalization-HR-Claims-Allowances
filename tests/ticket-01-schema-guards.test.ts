// Ticket 1: database schema and guards (ARCHITECTURE §5).
// Runs against a real PostgreSQL: a fresh, throwaway database is created from
// TEST_DATABASE_URL, migrated from the generated files (never `push`), seeded
// with synthetic data, and dropped afterwards. CI provides a Postgres service;
// locally, point TEST_DATABASE_URL at a local Postgres or a Neon dev branch.
import { randomBytes } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import * as schema from '~/db/schema'
import { seed, SYNTHETIC_USERS } from '~/db/seed'
import { dropTestDatabase } from './helpers/drop-test-database'

const baseUrl = process.env.TEST_DATABASE_URL
if (!baseUrl && process.env.CI) throw new Error('TEST_DATABASE_URL must be set in CI: the database guards must be tested')

const suite = baseUrl ? describe : describe.skip

suite('ticket 1: schema and database guards', () => {
  const dbName = `eharmony_t1_${randomBytes(4).toString('hex')}`
  let admin: pg.Client
  let pool: pg.Pool
  let db: NodePgDatabase<typeof schema>
  let serviceId: number
  let cappedVersionId: string
  let uncappedVersionId: string
  let otherServiceVersionId: string
  let applicantId: string
  let verifierId: string
  let rcId: number

  /** Runs `fn` and returns the Postgres error it raised (fails if none). */
  async function pgError(fn: () => Promise<unknown>): Promise<{ code: string; message: string; constraint?: string }> {
    try {
      await fn()
    } catch (e) {
      const err = (e as { cause?: unknown }).cause ?? e
      return err as { code: string; message: string; constraint?: string }
    }
    throw new Error('expected the database to refuse this, but it was accepted')
  }

  async function newApplication(values: Partial<typeof schema.applications.$inferInsert> = {}) {
    const [app] = await db
      .insert(schema.applications)
      .values({ applicantUserId: applicantId, rcId, serviceId, claimedSen: 50_000, ...values })
      .returning()
    return app!
  }

  async function newEvent(applicationId: string) {
    const [ev] = await db
      .insert(schema.workflowEvents)
      .values({ applicationId, actorUserId: applicantId, actorRole: 'applicant', action: 'submit', fromStatus: 'draft', toStatus: 'submitted', channel: 'phone' })
      .returning()
    return ev!
  }

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: baseUrl })
    await admin.connect()
    await admin.query(`CREATE DATABASE ${dbName}`)
    const url = new URL(baseUrl!)
    url.pathname = `/${dbName}`
    pool = new pg.Pool({ connectionString: url.toString(), max: 2 })
    // DROP DATABASE ... WITH (FORCE) at the end ends idle connections; that's expected.
    pool.on('error', () => undefined)
    db = drizzle(pool, { schema })

    // Main path part 1: the generated migration files apply to a fresh database.
    await migrate(db, { migrationsFolder: 'src/db/migrations' })
    // Main path part 2: the synthetic seed loads.
    await seed(db)

    const byNo = async (no: string) => (await db.select().from(schema.users).where(eq(schema.users.serviceNo, no)))[0]!.id
    applicantId = await byNo('SYN-0001')
    verifierId = await byNo('SYN-0101')
    rcId = (await db.select().from(schema.responsibilityCentres).where(eq(schema.responsibilityCentres.code, 'RC20')))[0]!.id

    // Test-only service and rule versions (real services are seeded by ticket 4).
    const [svc, other] = await db
      .insert(schema.services)
      .values([
        { code: 'test-capped', name: 'Synthetic test service', status: 'open' },
        { code: 'test-other', name: 'Another synthetic service', status: 'open' },
      ])
      .returning()
    serviceId = svc!.id
    const [v1, v2, v3] = await db
      .insert(schema.serviceRuleVersions)
      .values([
        { serviceId, version: 1, entitlementCapSen: 100_000, effectiveFrom: '2026-01-01' },
        { serviceId, version: 2, entitlementCapSen: null, effectiveFrom: '2026-08-06' },
        { serviceId: other!.id, version: 1, entitlementCapSen: 999_999_00, effectiveFrom: '2026-01-01' },
      ])
      .returning()
    cappedVersionId = v1!.id
    uncappedVersionId = v2!.id
    otherServiceVersionId = v3!.id
    // Ticket 4: applications pin only published versions, and a version is
    // published once it has a route (0003_rule_guards.sql).
    for (const id of [cappedVersionId, uncappedVersionId, otherServiceVersionId]) {
      await db.insert(schema.routeSteps).values({ ruleVersionId: id, stepOrder: 1, role: 'verifier', allowedActions: ['verify'] })
      await db
        .update(schema.serviceRuleVersions)
        .set({ publishedAt: new Date(), changeReason: 'Ticket 1 test fixture' })
        .where(eq(schema.serviceRuleVersions.id, id))
    }
  })

  afterAll(async () => {
    await pool?.end()
    if (admin) {
      await dropTestDatabase(admin, dbName)
      await admin.end()
    }
  })

  describe('main path: migration and synthetic seed', () => {
    it('creates every ARCHITECTURE §5 table', async () => {
      const { rows } = await pool.query<{ table_name: string }>(
        `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1`,
      )
      expect(rows.map((r) => r.table_name)).toEqual([
        'application_documents',
        'applications',
        'document_templates',
        'guidelines',
        'integration_outbox',
        'notifications',
        'personnel_ref',
        'rate_limit_bucket',
        'responsibility_centres',
        'role_assignments',
        'route_steps',
        'service_rule_versions',
        'services',
        'users',
        'workflow_events',
      ])
    })

    it('seeds 34 RCs, each with a location type', async () => {
      const rcs = await db.select().from(schema.responsibilityCentres)
      expect(rcs).toHaveLength(34)
      const types = new Set(rcs.map((r) => r.locationType))
      expect(types).toEqual(new Set(['hq', 'state_base', 'remote_station']))
    })

    it('seeds one test user per role, all synthetic', async () => {
      const people = await db.select().from(schema.personnelRef)
      expect(people).toHaveLength(SYNTHETIC_USERS.length)
      for (const p of people) expect(p.serviceNo).toMatch(/^SYN-\d{4}$/)
      const roles = await db.selectDistinct({ role: schema.roleAssignments.role }).from(schema.roleAssignments)
      expect(new Set(roles.map((r) => r.role))).toEqual(new Set(schema.role.enumValues))
    })

    it('can run the seed twice without duplicating anything', async () => {
      await seed(db)
      expect(await db.$count(schema.responsibilityCentres)).toBe(34)
      expect(await db.$count(schema.users)).toBe(SYNTHETIC_USERS.length)
      expect(await db.$count(schema.roleAssignments)).toBe(SYNTHETIC_USERS.length)
    })

    it('accepts a valid application within the cap, and appends audit events', async () => {
      const app = await newApplication({ status: 'approved', ruleVersionId: cappedVersionId, claimedSen: 120_000, approvedSen: 100_000 })
      expect(app.approvedSen).toBe(100_000)
      await newEvent(app.id)
      await db.insert(schema.workflowEvents).values({
        applicationId: app.id,
        actorUserId: verifierId,
        actorRole: 'verifier',
        action: 'return',
        fromStatus: 'under_verification',
        toStatus: 'returned',
        comment: 'Receipt is unreadable',
        reasonCode: 'DOC_UNREADABLE',
        channel: 'desktop',
      })
      expect(await db.$count(schema.workflowEvents, eq(schema.workflowEvents.applicationId, app.id))).toBe(2)
    })

    it('lets the app role insert and read audit events', async () => {
      const app = await newApplication()
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        await client.query('SET LOCAL ROLE eharmony_app')
        await client.query(
          `INSERT INTO workflow_events (application_id, actor_user_id, actor_role, action, to_status) VALUES ($1, $2, 'applicant', 'create', 'draft')`,
          [app.id, applicantId],
        )
        const { rows } = await client.query('SELECT count(*)::int AS n FROM workflow_events WHERE application_id = $1', [app.id])
        expect(rows[0].n).toBe(1)
        await client.query('COMMIT')
      } finally {
        client.release()
      }
    })
  })

  describe('failure path: the audit trail is append-only', () => {
    it('refuses UPDATE on workflow_events, even for the table owner', async () => {
      const ev = await newEvent((await newApplication()).id)
      const err = await pgError(() => db.update(schema.workflowEvents).set({ comment: 'tampered' }).where(eq(schema.workflowEvents.id, ev.id)))
      expect(err.message).toMatch(/append-only: UPDATE/)
      const [after] = await db.select().from(schema.workflowEvents).where(eq(schema.workflowEvents.id, ev.id))
      expect(after!.comment).toBeNull()
    })

    it('refuses DELETE on workflow_events, even for the table owner', async () => {
      const ev = await newEvent((await newApplication()).id)
      const err = await pgError(() => db.delete(schema.workflowEvents).where(eq(schema.workflowEvents.id, ev.id)))
      expect(err.message).toMatch(/append-only: DELETE/)
      expect(await db.$count(schema.workflowEvents, eq(schema.workflowEvents.id, ev.id))).toBe(1)
    })

    it('refuses TRUNCATE on workflow_events', async () => {
      const err = await pgError(() => db.execute(sql`TRUNCATE workflow_events CASCADE`))
      expect(err.message).toMatch(/append-only: TRUNCATE/)
    })

    it('the app role has no UPDATE or DELETE privilege on workflow_events', async () => {
      const { rows } = await pool.query(
        `SELECT has_table_privilege('eharmony_app', 'workflow_events', 'UPDATE') AS u,
                has_table_privilege('eharmony_app', 'workflow_events', 'DELETE') AS d,
                has_table_privilege('eharmony_app', 'workflow_events', 'TRUNCATE') AS t,
                has_table_privilege('eharmony_app', 'workflow_events', 'INSERT') AS i`,
      )
      expect(rows[0]).toEqual({ u: false, d: false, t: false, i: true })

      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        await client.query('SET LOCAL ROLE eharmony_app')
        const err = await pgError(() => client.query(`UPDATE workflow_events SET comment = 'tampered'`))
        expect(err.code).toBe('42501') // permission denied, before the trigger even runs
      } finally {
        await client.query('ROLLBACK')
        client.release()
      }
    })

    it('refuses deleting an application that has audit events', async () => {
      const app = await newApplication()
      await newEvent(app.id)
      const err = await pgError(() => db.delete(schema.applications).where(eq(schema.applications.id, app.id)))
      expect(err.code).toBe('23503') // foreign key: events keep their application
    })

    it('refuses a return or rejection without a reason code and comment', async () => {
      const app = await newApplication()
      const base = { applicationId: app.id, actorUserId: verifierId, actorRole: 'verifier' as const, fromStatus: 'under_verification' as const }
      for (const bad of [
        { action: 'return' as const, toStatus: 'returned' as const, comment: 'Missing receipt' },
        { action: 'return' as const, toStatus: 'returned' as const, reasonCode: 'DOC_MISSING' },
        { action: 'reject' as const, toStatus: 'rejected' as const, reasonCode: 'NOT_ELIGIBLE', comment: '   ' },
      ]) {
        const err = await pgError(() => db.insert(schema.workflowEvents).values({ ...base, ...bad }))
        expect(err.constraint).toBe('workflow_events_return_reject_reasoned')
      }
    })
  })

  describe('failure path: impossible amounts', () => {
    it('refuses a negative claimed amount', async () => {
      const err = await pgError(() => newApplication({ claimedSen: -1 }))
      expect(err.constraint).toBe('applications_claimed_non_negative')
    })

    it('refuses a negative approved amount', async () => {
      const err = await pgError(() => newApplication({ status: 'approved', ruleVersionId: cappedVersionId, approvedSen: -100 }))
      expect(err.constraint).toBe('applications_approved_non_negative')
    })

    it('refuses an approved amount above the claimed amount', async () => {
      const err = await pgError(() => newApplication({ status: 'approved', ruleVersionId: uncappedVersionId, claimedSen: 50_000, approvedSen: 50_001 }))
      expect(err.constraint).toBe('applications_approved_within_claimed')
    })

    it('refuses an approved amount above the pinned rule version cap, on insert and on update', async () => {
      const err = await pgError(() => newApplication({ status: 'approved', ruleVersionId: cappedVersionId, claimedSen: 200_000, approvedSen: 100_001 }))
      expect(err.code).toBe('23514')
      expect(err.message).toMatch(/exceeds the entitlement cap/)

      const app = await newApplication({ status: 'pending_approval', ruleVersionId: cappedVersionId, claimedSen: 200_000 })
      const err2 = await pgError(() => db.update(schema.applications).set({ approvedSen: 150_000 }).where(eq(schema.applications.id, app.id)))
      expect(err2.message).toMatch(/exceeds the entitlement cap/)
    })

    it('allows any amount up to the claim when the pinned version has no cap', async () => {
      const app = await newApplication({ status: 'approved', ruleVersionId: uncappedVersionId, claimedSen: 500_000, approvedSen: 500_000 })
      expect(app.approvedSen).toBe(500_000)
    })

    it('refuses an approved amount with no pinned rule version', async () => {
      const err = await pgError(() => newApplication({ approvedSen: 1 }))
      expect(err.message).toMatch(/needs a pinned rule version/)
    })

    it('refuses a non-draft application with no pinned rule version', async () => {
      const err = await pgError(() => newApplication({ status: 'submitted' }))
      expect(err.constraint).toBe('applications_pinned_after_draft')
    })

    it('refuses re-pinning to another rule version to escape a cap', async () => {
      const app = await newApplication({ status: 'submitted', ruleVersionId: cappedVersionId, claimedSen: 200_000 })
      const err = await pgError(() => db.update(schema.applications).set({ ruleVersionId: uncappedVersionId }).where(eq(schema.applications.id, app.id)))
      expect(err.message).toMatch(/stays pinned/)
    })

    it("refuses pinning a rule version from a different service", async () => {
      const err = await pgError(() => newApplication({ status: 'submitted', ruleVersionId: otherServiceVersionId }))
      expect(err.message).toMatch(/different service/)
    })

    it('stores money as whole sen: a fractional amount from the app is refused', async () => {
      // Drivers send parameters as text, so 10.5 sen is refused, not rounded.
      // (A bare SQL literal would be rounded by Postgres; app code never writes those.)
      const err = await pgError(() =>
        pool.query('INSERT INTO applications (applicant_user_id, rc_id, service_id, claimed_sen) VALUES ($1, $2, $3, $4)', [applicantId, rcId, serviceId, 10.5]),
      )
      expect(err.code).toBe('22P02') // invalid input syntax for type bigint
    })
  })

  describe('failure path: synthetic data only', () => {
    it('refuses a personnel record whose service number is not synthetic', async () => {
      const err = await pgError(() =>
        db.insert(schema.personnelRef).values({ serviceNo: '123456', fullName: 'Not Synthetic', rcId, source: 'mock-hrmis', syncedAt: new Date() }),
      )
      expect(err.constraint).toBe('personnel_ref_synthetic_only')
    })
  })
})
