// Ticket 5: services and guidelines page (ARCHITECTURE §3 Services and
// guidelines, §4 `GET /services`, §5 `guidelines`).
//
// Done-check:
// - Main path: the medical service shows the checklist and version from the
//   database, not hard-coded text. Publishing a new version changes what the
//   page and the API show.
// - Failure path: a signed-out visitor is sent to sign in (page) or gets 401
//   (API); starting an application for a closed service is refused by the server.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import pg from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { testAccountEmail } from '~/adapters/identity'
import { LocalTestProvider, localSubject } from '~/adapters/identity/local-test-provider'
import * as schema from '~/db/schema'
import { seed } from '~/db/seed'
import { CEREMONIAL_ATTIRE_GUIDELINES, CLOSED_SERVICES, MEDICAL_GUIDELINES, OVERSEAS_GUIDELINES, WARM_CLOTHING_GUIDELINES } from '~/db/seed-guidelines'
import { MEDICAL_RULES_V1, OVERSEAS_RULES_V1 } from '~/db/seed-rules'
import { PAGE_ROLES, ROLES } from '~/lib/pages'
import { conditionLabel, formatDate, formatSen, routeStepLabel, stepLabel } from '~/lib/service-labels'
import { handleSignIn, pageAccess, type AuthDeps } from '~/server/auth/handlers'
import { linkTestAccounts } from '~/server/auth/test-accounts'
import { malaysiaDate, publishRuleVersion } from '~/server/rules'
import { handleGetService, handleListServices } from '~/server/services-api'
import { assertServiceOpen, getService, listServices, ServiceError, type ServiceView } from '~/server/services'

const SECRET = 'synthetic-session-secret-0123456789abcdef'
const PASSWORD = 'synthetic-test-password'
const ORIGIN = 'https://eharmony.test.local'

describe('ticket 5: display wording (pure)', () => {
  it('formats whole sen without floating point', () => {
    expect(formatSen(300_000)).toBe('RM 3,000.00')
    expect(formatSen(150_005)).toBe('RM 1,500.05')
    expect(formatSen(0)).toBe('RM 0.00')
    expect(formatSen(123_456_789)).toBe('RM 1,234,567.89')
    expect(formatSen(-150)).toBe('-RM 1.50')
  })
  it('words dates, conditions and route steps', () => {
    expect(formatDate('2026-01-01')).toBe('1 Jan 2026')
    expect(conditionLabel({ field: 'claim_form', in: ['2_09'] })).toBe('Only for Borang 2/09')
    expect(conditionLabel({ field: 'patient_relationship', in: ['spouse', 'parent', 'adoptive_parent'] })).toBe(
      'Only when the patient is your spouse, parent or adoptive parent',
    )
    expect(conditionLabel({ field: 'police_case', in: ['yes'] })).toBe('Only when it is an accident or crime case')
    expect(conditionLabel({ field: 'new_field', in: ['some_value'] })).toBe('Only when new field is some value')
    expect(stepLabel('verifier')).toBe('RC HR verifier')
    expect(routeStepLabel({ role: 'approver', forwardAction: 'hand_over' })).toBe('Approving officer, supports and hands over')
  })
  it('lets every signed-in role open the services page, and sends a signed-out visitor to sign in', () => {
    expect([...PAGE_ROLES['/services']].sort()).toEqual([...ROLES].sort())
    expect(pageAccess(null, '/services')).toEqual({ status: 'signed_out' })
    const p = { userId: 'u', serviceNo: 'SYN-9999', fullName: 'Synthetic', rcId: 1, roles: [{ role: 'auditor' as const, rcId: null, serviceId: null }] }
    expect(pageAccess(p, '/services').status).toBe('ok')
  })
  it('serves every seeded guideline from public/guidelines, and nothing internal', () => {
    for (const g of [...MEDICAL_GUIDELINES, ...OVERSEAS_GUIDELINES, ...WARM_CLOTHING_GUIDELINES, ...CEREMONIAL_ATTIRE_GUIDELINES]) {
      expect(g.url).toMatch(/^\/guidelines\/[a-z0-9-]+\.pdf$/)
      expect(existsSync(`public${g.url}`)).toBe(true)
    }
    const files = readdirSync('public/guidelines')
    expect(files.filter((f) => /bsm-cp/i.test(f))).toEqual([])
    // Metadata stripped: no author names in the served files.
    for (const f of files) expect(readFileSync(`public/guidelines/${f}`, 'latin1')).not.toMatch(/\/(Author|Creator|Title|Subject|Keywords)\b|<x:xmpmeta/)
  })
  it('does not hard-code rule text in the page', () => {
    const page = readFileSync('src/routes/services.tsx', 'utf8')
    for (const item of [...MEDICAL_RULES_V1.checklist, ...OVERSEAS_RULES_V1.checklist]) expect(page).not.toContain(item.label)
    expect(page).not.toMatch(/PK-20\d\d|SR\.2\.1\.1|RM ?3,000/)
  })
})

const baseDbUrl = process.env.TEST_DATABASE_URL
if (!baseDbUrl && process.env.CI) throw new Error('TEST_DATABASE_URL must be set in CI: the services page must be tested')
const dbSuite = baseDbUrl ? describe : describe.skip

dbSuite('ticket 5: services and guidelines on Postgres', () => {
  const dbName = `eharmony_t5_${randomBytes(4).toString('hex')}`
  let admin: pg.Client
  let pool: pg.Pool
  let db: NodePgDatabase<typeof schema>
  let deps: AuthDeps

  async function cookieFor(serviceNo: string) {
    const res = await handleSignIn(
      new Request(`${ORIGIN}/api/auth/sign-in`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: ORIGIN, 'x-vercel-forwarded-for': '198.51.100.7' },
        body: JSON.stringify({ email: testAccountEmail(serviceNo), password: PASSWORD }),
      }),
      deps,
    )
    expect(res.status).toBe(200)
    return res.headers.get('set-cookie')!.split(';')[0]!
  }
  const api = (path: string, cookie?: string) => new Request(`${ORIGIN}${path}`, { headers: cookie ? { cookie } : {} })
  const medical = async () => (await listServices(db)).find((s) => s.code === 'a')!

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: baseDbUrl })
    await admin.connect()
    await admin.query(`CREATE DATABASE ${dbName}`)
    const url = new URL(baseDbUrl!)
    url.pathname = `/${dbName}`
    pool = new pg.Pool({ connectionString: url.toString(), max: 4 })
    pool.on('error', () => undefined)
    db = drizzle(pool, { schema })
    await migrate(db, { migrationsFolder: 'src/db/migrations' })
    await seed(db)
    await seed(db) // safe to run twice: no duplicate guidelines
    await linkTestAccounts(db, async (serviceNo) => localSubject(serviceNo))
  })

  afterAll(async () => {
    await pool?.end()
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`)
      await admin.end()
    }
  })

  beforeEach(async () => {
    await db.delete(schema.rateLimitBucket)
    deps = { db, provider: new LocalTestProvider(PASSWORD), secret: SECRET, secure: true }
  })

  describe('main path', () => {
    it('shows the medical checklist, route and version from the database', async () => {
      const a = await medical()
      expect(a.availability).toBe('open')
      expect(a.rules!.version).toBe(1)
      expect(a.rules!.effectiveFrom).toBe(MEDICAL_RULES_V1.effectiveFrom)
      expect(a.rules!.checklist.map((c) => c.label)).toEqual(MEDICAL_RULES_V1.checklist.map((c) => c.label))
      expect(a.rules!.route.map((s) => s.role)).toEqual(MEDICAL_RULES_V1.steps.map((s) => s.role))
      expect(a.rules!.circularRef).toBe(MEDICAL_RULES_V1.circularRef)
      expect(a.guidelines.map((g) => g.title)).toEqual(MEDICAL_GUIDELINES.map((g) => g.title))
    })

    it('lists open services first, then c, d and e as deferred (closed); b2 and b1 wait for ticket 15', async () => {
      const all = await listServices(db)
      expect(all.slice(0, 2).map((s) => s.code)).toEqual(['a', 'a-overseas'])
      const overseas = all.find((s) => s.code === 'a-overseas')!
      expect(overseas.rules!.route.at(-1)).toEqual({ stepOrder: 3, role: 'approver', forwardAction: 'hand_over' })
      expect(overseas.guidelines.map((g) => g.title)).toEqual(OVERSEAS_GUIDELINES.map((g) => g.title))
      const closed = all.filter((s) => s.availability === 'scope_pending').map((s) => s.code)
      expect(closed.sort()).toEqual(CLOSED_SERVICES.map((s) => s.code).sort())
      expect(all.every((s) => s.availability !== 'scope_pending' || s.rules === null)).toBe(true)
      expect(all.map((s) => s.code)).not.toContain('b2')
    })

    it('shows the new checklist and version number on the day a new version takes effect, and not before', async () => {
      // Effective tomorrow, so today's view (used by the other tests) stays on version 1.
      const [y, m, d] = malaysiaDate().split('-').map(Number)
      const tomorrow = new Date(Date.UTC(y!, m! - 1, d! + 1)).toISOString().slice(0, 10)
      const extra = { key: 'synthetic_extra', label: 'Synthetic test document added in version 2', required: false, sensitivity: 'normal' as const, controlTag: 'configurable_control' as const }
      await publishRuleVersion(
        db,
        'a',
        { ...MEDICAL_RULES_V1, checklist: [...MEDICAL_RULES_V1.checklist, extra], effectiveFrom: tomorrow, changeReason: 'Synthetic test: version 2 adds an optional item' },
        { publishedBy: null },
      )
      const next = (await getService(db, 'a', tomorrow))!
      expect(next.rules!.version).toBe(2)
      expect(next.rules!.checklist.at(-1)).toMatchObject({ label: extra.label, required: false })
      expect(next.rules!.changeNote).toBe('Synthetic test: version 2 adds an optional item')
      expect((await medical()).rules!.version).toBe(1)
    })

    it('GET /api/v1/services answers a signed-in user with the same view, without staff-only rule fields', async () => {
      const cookie = await cookieFor('SYN-0001')
      const res = await handleListServices(api('/api/v1/services', cookie), deps)
      expect(res.status).toBe(200)
      const body = (await res.json()) as { services: ServiceView[] }
      expect(body.services).toEqual(JSON.parse(JSON.stringify(await listServices(db))))
      const raw = JSON.stringify(body)
      for (const hidden of ['documentAccess', 'document_access', 'returnReasonCodes', 'DOC_MISSING', 'publishedBy', 'controlTag']) expect(raw).not.toContain(hidden)
    })

    it('GET /api/v1/services/{id} returns one service by code, for any role', async () => {
      const cookie = await cookieFor('SYN-0501')
      const res = await handleGetService(api('/api/v1/services/a', cookie), deps, 'a')
      expect(res.status).toBe(200)
      expect(((await res.json()) as { service: ServiceView }).service.code).toBe('a')
    })

    it('lets an open service with rules in force be started, pinning the version in force', async () => {
      const { ruleVersion } = await assertServiceOpen(db, 'a')
      expect(ruleVersion.version).toBe((await medical()).rules!.version)
    })
  })

  describe('failure path', () => {
    it('API without a session answers 401', async () => {
      expect((await handleListServices(api('/api/v1/services'), deps)).status).toBe(401)
      expect((await handleGetService(api('/api/v1/services/a'), deps, 'a')).status).toBe(401)
    })

    it('a forged session cookie is treated as signed out', async () => {
      const res = await handleListServices(api('/api/v1/services', '__Host-eharmony_session=forged.value'), deps)
      expect(res.status).toBe(401)
    })

    it('refuses to start an application for a closed service', async () => {
      for (const code of ['c', 'd', 'e']) {
        await expect(assertServiceOpen(db, code)).rejects.toMatchObject({ code: 'service_closed' })
      }
      await expect(assertServiceOpen(db, 'zz')).rejects.toBeInstanceOf(ServiceError)
      await expect(assertServiceOpen(db, "a'; drop table services;--")).rejects.toMatchObject({ code: 'unknown_service' })
    })

    it('refuses an open service with no published rules in force, and shows it as such', async () => {
      await db.insert(schema.services).values({ code: 'x9', name: 'Synthetic open service with no rules', status: 'open' })
      try {
        await expect(assertServiceOpen(db, 'x9')).rejects.toMatchObject({ code: 'rules_pending' })
        expect((await getService(db, 'x9'))!.availability).toBe('rules_pending')
      } finally {
        await db.delete(schema.services).where(eq(schema.services.code, 'x9'))
      }
    })

    it('answers 404 for an unknown service and 400 for a malformed id', async () => {
      const cookie = await cookieFor('SYN-0001')
      expect((await handleGetService(api('/api/v1/services/zz', cookie), deps, 'zz')).status).toBe(404)
      expect((await handleGetService(api('/api/v1/services/..', cookie), deps, '../etc')).status).toBe(400)
    })
  })
})
