// Ticket 7: verifier queue and return (ARCHITECTURE §3 Work queue and
// Application review, §4 `GET /queue` and actions `verify`, `return`, §6).
//
// Done-check:
// - Main path: the RC verifier verifies an RC-scoped item, the HQ verifier
//   verifies the second HR check and it moves to Pending approval; a returned
//   item is fixed and resubmitted by the applicant on the same application.
// - Failure path: a return without a comment or reason code is refused; a
//   verifier from another RC neither sees nor can act on the item; a verifier
//   can't verify their own application.
//
// Second HR check (decided 9 Dec 2026): step 1 belongs to a verifier assigned
// to the applicant's RC, a later verifier step to a verifier assigned to every
// RC (HQ), and one person can't verify both steps of one submission.
//
// The handlers are the functions the routes call. Synthetic data and files only.
import { randomBytes } from 'node:crypto'
import { and, eq, isNull } from 'drizzle-orm'
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import pg from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { testAccountEmail } from '~/adapters/identity'
import { LocalTestProvider, localSubject } from '~/adapters/identity/local-test-provider'
import { LocalTestStore } from '~/adapters/storage/local-test-store'
import * as schema from '~/db/schema'
import { seed } from '~/db/seed'
import { MEDICAL_RULES_V1 } from '~/db/seed-rules'
import { handleCreateApplication, handleGetApplication, handleSubmit, handleUpload, type ApplicationDeps } from '~/server/applications-api'
import { handleSignIn } from '~/server/auth/handlers'
import type { Principal } from '~/server/auth/principal'
import { linkTestAccounts } from '~/server/auth/test-accounts'
import { holdsStep, stepHolder, verifiedThisSubmission } from '~/server/review'
import { handleAction, handleQueue } from '~/server/review-api'

const SECRET = 'synthetic-session-secret-0123456789abcdef'
const PASSWORD = 'synthetic-test-password'
const ORIGIN = 'https://eharmony.test.local'
const PHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'
const DESKTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36'

const PDF = new TextEncoder().encode('%PDF-1.4\n1 0 obj <</Type /Catalog /Pages 2 0 R>> endobj\n2 0 obj <</Type /Pages /Kids [3 0 R] /Count 1>> endobj\n3 0 obj <</Type /Page /Parent 2 0 R>> endobj\ntrailer <</Root 1 0 R>>\n%%EOF\n')
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9])
const FORM = { claim_form: '1_09', patient_relationship: 'self', police_case: 'no', child_in_school_18_to_20: 'no' }

// Applicant A and B (RC20); RC20 verifier; HQ verifier (all RCs); RC05 verifier; RC20 approver; Finance.
const A = 'SYN-0001'
const B = 'SYN-0002'
const RC_VERIFIER = 'SYN-0101'
const HQ_VERIFIER = 'SYN-0102'
const OTHER_RC_VERIFIER = 'SYN-0103'
const APPROVER = 'SYN-0201'
const FINANCE = 'SYN-0301'

describe('ticket 7: who holds a step (pure)', () => {
  const route = MEDICAL_RULES_V1.steps.map((s, i) => ({ stepOrder: i + 1, role: s.role }))
  const app = { rcId: 20, serviceId: 1 }
  const who = (roles: Principal['roles']): Principal => ({ userId: 'u', serviceNo: 'SYN-9999', fullName: 'Synthetic', rcId: 20, roles })

  it('gives the first verifier step to the RC, later verifier steps to HQ, and the rest to scope', () => {
    expect(route.map((s) => stepHolder(route, s.stepOrder))).toEqual(['rc', 'hq', 'scope', 'scope'])
    // A route with one verifier step gives it to the RC.
    expect(stepHolder([{ stepOrder: 1, role: 'verifier' }, { stepOrder: 2, role: 'approver' }], 1)).toBe('rc')
  })

  it('lets an RC verifier hold step 1 only, and an HQ verifier step 2 only', () => {
    const rc = who([{ role: 'verifier', rcId: 20, serviceId: null }])
    const hq = who([{ role: 'verifier', rcId: null, serviceId: null }])
    const other = who([{ role: 'verifier', rcId: 5, serviceId: null }])
    const otherService = who([{ role: 'verifier', rcId: 20, serviceId: 2 }])
    expect([1, 2].map((s) => holdsStep(rc, app, route, s))).toEqual([true, false])
    expect([1, 2].map((s) => holdsStep(hq, app, route, s))).toEqual([false, true])
    expect([1, 2].map((s) => holdsStep(other, app, route, s))).toEqual([false, false])
    expect(holdsStep(otherService, app, route, 1)).toBe(false)
    expect(holdsStep(who([{ role: 'approver', rcId: 20, serviceId: null }]), app, route, 3)).toBe(true)
    expect(holdsStep(who([{ role: 'approver', rcId: 5, serviceId: null }]), app, route, 3)).toBe(false)
  })

  it('counts a verify only within the current submission', () => {
    const h = [
      { action: 'submit' as const, actorUserId: 'a' },
      { action: 'verify' as const, actorUserId: 'v' },
      { action: 'return' as const, actorUserId: 'w' },
      { action: 'submit' as const, actorUserId: 'a' },
    ]
    expect(verifiedThisSubmission(h, 'v')).toBe(false)
    expect(verifiedThisSubmission([...h, { action: 'verify', actorUserId: 'v' }], 'v')).toBe(true)
  })
})

const baseDbUrl = process.env.TEST_DATABASE_URL
if (!baseDbUrl && process.env.CI) throw new Error('TEST_DATABASE_URL must be set in CI: the verifier queue must be tested')
const dbSuite = baseDbUrl ? describe : describe.skip

dbSuite('ticket 7: verifier queue and return, on Postgres', () => {
  const dbName = `eharmony_t7_${randomBytes(4).toString('hex')}`
  let admin: pg.Client
  let pool: pg.Pool
  let db: NodePgDatabase<typeof schema>
  let deps: ApplicationDeps
  let logs: Record<string, unknown>[]
  const cookies: Record<string, string> = {}

  async function cookieFor(serviceNo: string) {
    if (cookies[serviceNo]) return cookies[serviceNo]
    const res = await handleSignIn(
      new Request(`${ORIGIN}/api/auth/sign-in`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: ORIGIN, 'x-vercel-forwarded-for': '198.51.100.7' },
        body: JSON.stringify({ email: testAccountEmail(serviceNo), password: PASSWORD }),
      }),
      deps,
    )
    expect(res.status).toBe(200)
    cookies[serviceNo] = res.headers.get('set-cookie')!.split(';')[0]!
    return cookies[serviceNo]
  }

  async function req(serviceNo: string | null, method: string, path: string, opts: { json?: unknown; body?: FormData; ua?: string; origin?: string } = {}) {
    const headers: Record<string, string> = { 'user-agent': opts.ua ?? DESKTOP_UA, origin: opts.origin ?? ORIGIN }
    if (serviceNo) headers.cookie = await cookieFor(serviceNo)
    if (opts.body) {
      const encoded = new Request(ORIGIN, { method: 'POST', body: opts.body })
      const bytes = await encoded.arrayBuffer()
      headers['content-type'] = encoded.headers.get('content-type')!
      headers['content-length'] = String(bytes.byteLength)
      return new Request(`${ORIGIN}${path}`, { method, headers, body: bytes })
    }
    if (opts.json !== undefined) headers['content-type'] = 'application/json'
    return new Request(`${ORIGIN}${path}`, { method, headers, body: opts.json !== undefined ? JSON.stringify(opts.json) : undefined })
  }

  async function upload(id: string, docType: string, bytes: Uint8Array, serviceNo: string) {
    const fd = new FormData()
    fd.set('docType', docType)
    fd.set('file', new Blob([new Uint8Array(bytes)]), 'synthetic')
    const res = await handleUpload(await req(serviceNo, 'POST', `/api/v1/applications/${id}/documents`, { body: fd }), deps, id)
    expect(res.status).toBe(201)
  }

  async function submit(id: string, serviceNo = A) {
    return handleSubmit(await req(serviceNo, 'POST', `/api/v1/applications/${id}/submit`, { json: { form: FORM, claimedAmount: '250.00' } }), deps, id)
  }

  /** A complete 1/09 claim, submitted by `serviceNo`. */
  async function submittedClaim(serviceNo = A): Promise<string> {
    const res = await handleCreateApplication(await req(serviceNo, 'POST', '/api/v1/applications', { json: { serviceCode: 'a' } }), deps)
    expect(res.status).toBe(201)
    const { id } = (await res.json()) as { id: string }
    await upload(id, 'form_1_09', PDF, serviceNo)
    await upload(id, 'doctor_confirmation', JPEG, serviceNo)
    await upload(id, 'financial_documents', PDF, serviceNo)
    expect((await submit(id, serviceNo)).status).toBe(200)
    return id
  }

  async function act(serviceNo: string, id: string, body: unknown, opts: { ua?: string; origin?: string } = {}) {
    return handleAction(await req(serviceNo, 'POST', `/api/v1/applications/${id}/actions`, { json: body, ...opts }), deps, id)
  }

  async function queueIds(serviceNo: string): Promise<string[]> {
    const res = await handleQueue(await req(serviceNo, 'GET', '/api/v1/queue'), deps)
    expect(res.status).toBe(200)
    return ((await res.json()) as { items: { id: string }[] }).items.map((i) => i.id)
  }

  async function getAs(serviceNo: string, id: string) {
    return handleGetApplication(await req(serviceNo, 'GET', `/api/v1/applications/${id}`), deps, id)
  }

  const events = (id: string) => db.select().from(schema.workflowEvents).where(eq(schema.workflowEvents.applicationId, id)).orderBy(schema.workflowEvents.id)
  const appRow = async (id: string) => (await db.select().from(schema.applications).where(eq(schema.applications.id, id)))[0]!
  const userId = async (serviceNo: string) => (await db.select().from(schema.users).where(eq(schema.users.serviceNo, serviceNo)))[0]!.id
  const rcId = async (code: string) => (await db.select().from(schema.responsibilityCentres).where(eq(schema.responsibilityCentres.code, code)))[0]!.id

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: baseDbUrl })
    await admin.connect()
    await admin.query(`CREATE DATABASE ${dbName}`)
    const url = new URL(baseDbUrl!)
    url.pathname = `/${dbName}`
    pool = new pg.Pool({ connectionString: url.toString(), max: 6 })
    pool.on('error', () => undefined)
    db = drizzle(pool, { schema })
    await migrate(db, { migrationsFolder: 'src/db/migrations' })
    await seed(db)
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
    logs = []
    deps = { db, provider: new LocalTestProvider(PASSWORD), secret: SECRET, secure: true, store: new LocalTestStore(SECRET, { files: new Map() }), personnel: null, log: (e) => logs.push(e) }
  })

  describe('main path', () => {
    it('RC verifier then HQ verifier verify an RC20 claim: it moves to Pending approval, one event per action', async () => {
      const id = await submittedClaim()
      expect(await queueIds(RC_VERIFIER)).toContain(id)
      expect(await queueIds(HQ_VERIFIER)).not.toContain(id)

      const first = await act(RC_VERIFIER, id, { action: 'verify', comment: 'Checklist complete.' }, { ua: PHONE_UA })
      expect(first.status).toBe(200)
      expect(await first.json()).toEqual({ id, status: 'under_verification', currentStep: 2 })
      expect(await queueIds(RC_VERIFIER)).not.toContain(id)
      expect(await queueIds(HQ_VERIFIER)).toContain(id)

      const second = await act(HQ_VERIFIER, id, { action: 'verify' })
      expect(second.status).toBe(200)
      expect(await second.json()).toEqual({ id, status: 'pending_approval', currentStep: 3 })
      expect(await queueIds(HQ_VERIFIER)).not.toContain(id)
      expect(await queueIds(APPROVER)).toContain(id)

      expect(await appRow(id)).toMatchObject({ status: 'pending_approval', currentStep: 3 })
      const ev = await events(id)
      expect(ev.map((e) => e.action)).toEqual(['create', 'submit', 'verify', 'verify'])
      expect(ev[2]).toMatchObject({ actorUserId: await userId(RC_VERIFIER), actorRole: 'verifier', fromStatus: 'submitted', toStatus: 'under_verification', channel: 'phone', comment: 'Checklist complete.', reasonCode: null })
      expect(ev[3]).toMatchObject({ actorUserId: await userId(HQ_VERIFIER), fromStatus: 'under_verification', toStatus: 'pending_approval', channel: 'desktop', comment: null })
      // The private log holds outcomes, never the comment.
      expect(JSON.stringify(logs)).not.toContain('Checklist complete')
    })

    it('shows the queue item with applicant, step and time waiting, oldest first', async () => {
      const older = await submittedClaim()
      const newer = await submittedClaim(B)
      const res = await handleQueue(await req(RC_VERIFIER, 'GET', '/api/v1/queue'), deps)
      const { items } = (await res.json()) as { items: { id: string; applicant: { serviceNo: string }; step: unknown; rcCode: string; claimedSen: number; waitingSince: string }[] }
      const ids = items.map((i) => i.id)
      expect(ids.indexOf(older)).toBeLessThan(ids.indexOf(newer))
      expect(items.find((i) => i.id === older)).toMatchObject({ applicant: { serviceNo: A }, step: { order: 1, role: 'verifier' }, rcCode: 'RC20', claimedSen: 25_000 })
      expect(Date.parse(items[0]!.waitingSince)).not.toBeNaN()
    })

    it('a returned claim is fixed and resubmitted by the applicant on the same application, back in the RC queue', async () => {
      const id = await submittedClaim()
      const before = await appRow(id)
      const res = await act(RC_VERIFIER, id, { action: 'return', reasonCode: 'DOC_UNREADABLE', comment: 'The receipt photo is blurred. Upload a clearer copy.' })
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ id, status: 'returned', currentStep: null })
      expect(await queueIds(RC_VERIFIER)).not.toContain(id)

      // The applicant sees why.
      const mine = (await (await getAs(A, id)).json()) as { application: { status: string; lastReturn: Record<string, string> } }
      expect(mine.application.status).toBe('returned')
      expect(mine.application.lastReturn).toMatchObject({ reasonCode: 'DOC_UNREADABLE', reasonLabel: 'A document is unclear or unreadable', comment: 'The receipt photo is blurred. Upload a clearer copy.' })

      // Fix (a new upload) and resubmit: same id, same pinned version, step 1.
      await upload(id, 'financial_documents', PDF, A)
      const again = await submit(id)
      expect(again.status).toBe(200)
      const after = await appRow(id)
      expect(after).toMatchObject({ id, status: 'submitted', currentStep: 1, ruleVersionId: before.ruleVersionId })
      expect(await queueIds(RC_VERIFIER)).toContain(id)

      const ev = await events(id)
      expect(ev.map((e) => e.action)).toEqual(['create', 'submit', 'return', 'submit'])
      expect(ev[2]).toMatchObject({ actorRole: 'verifier', fromStatus: 'submitted', toStatus: 'returned', reasonCode: 'DOC_UNREADABLE' })
      expect(ev[3]).toMatchObject({ fromStatus: 'returned', toStatus: 'submitted' })

      // A new submission: the RC verifier who returned it can verify it, and then the HQ check is open.
      expect((await act(RC_VERIFIER, id, { action: 'verify' })).status).toBe(200)
      expect((await act(HQ_VERIFIER, id, { action: 'return', reasonCode: 'KKM_SUPPORT_NEEDED', comment: 'KKM support letter needed for this item.' })).status).toBe(200)
      expect(await appRow(id)).toMatchObject({ status: 'returned', currentStep: null })
    })

    it('gives staff the review with history and their actions; Finance sees medical documents as hidden', async () => {
      const id = await submittedClaim()
      const res = await getAs(RC_VERIFIER, id)
      expect(res.status).toBe(200)
      const { review } = (await res.json()) as {
        review: { actions: string[]; step: unknown; history: { action: string; actorName: string }[]; reasonCodes: unknown[]; documents: { docType: string; canOpen: boolean }[] }
      }
      expect(review.actions).toEqual(['verify', 'return'])
      expect(review.step).toEqual({ order: 1, role: 'verifier', holder: 'rc' })
      expect(review.history.map((h) => h.action)).toEqual(['create', 'submit'])
      expect(review.history[1]!.actorName).toBe('Pegawai Ujian A')
      expect(review.reasonCodes.length).toBeGreaterThan(0)
      expect(review.documents.every((d) => d.canOpen)).toBe(true)
      expect(JSON.stringify(review)).not.toContain('storage')

      // The HQ verifier may look, not act, at step 1.
      const hq = (await (await getAs(HQ_VERIFIER, id)).json()) as { review: { actions: string[]; cannotAct: string } }
      expect(hq.review.actions).toEqual([])
      expect(hq.review.cannotAct).toMatch(/not yours/)

      // Finance and the approver don't see a claim still at HR (it names the patient).
      expect((await getAs(FINANCE, id)).status).toBe(404)
      expect((await getAs(APPROVER, id)).status).toBe(404)
      expect(await queueIds(FINANCE)).not.toContain(id)

      // At the approver's step the approver may look (acting opens with ticket 8), and opens medical documents.
      await act(RC_VERIFIER, id, { action: 'verify' })
      await act(HQ_VERIFIER, id, { action: 'verify' })
      const ap = (await (await getAs(APPROVER, id)).json()) as { review: { step: { holder: string }; documents: { docType: string; canOpen: boolean }[] } }
      expect(ap.review.step.holder).toBe('scope')
      expect(ap.review.documents.find((d) => d.docType === 'doctor_confirmation')!.canOpen).toBe(true)
      // The RC verifier who acted can still look back at it.
      expect((await getAs(RC_VERIFIER, id)).status).toBe(200)
    })
  })

  describe('failure path', () => {
    it('refuses a return without a comment, without a reason code, or with an unknown code, and writes nothing', async () => {
      const id = await submittedClaim()
      const tries = [
        { action: 'return', reasonCode: 'DOC_MISSING' },
        { action: 'return', reasonCode: 'DOC_MISSING', comment: '   ' },
        { action: 'return', comment: 'Something is missing.' },
        { action: 'return', reasonCode: 'NOT_A_CODE', comment: 'Something is missing.' },
      ]
      for (const body of tries) {
        const res = await act(RC_VERIFIER, id, body)
        expect(res.status).toBe(400)
      }
      expect(await appRow(id)).toMatchObject({ status: 'submitted', currentStep: 1 })
      expect((await events(id)).map((e) => e.action)).toEqual(['create', 'submit'])
    })

    it('a verifier from another RC neither sees nor can act on the item', async () => {
      const id = await submittedClaim()
      expect(await queueIds(OTHER_RC_VERIFIER)).not.toContain(id)
      expect((await getAs(OTHER_RC_VERIFIER, id)).status).toBe(404)
      const res = await act(OTHER_RC_VERIFIER, id, { action: 'verify' })
      expect(res.status).toBe(404)
      expect(await res.json()).toEqual({ error: 'Application not found.' })
      // Same answer as an id that doesn't exist.
      expect((await act(OTHER_RC_VERIFIER, '00000000-0000-4000-8000-000000000000', { action: 'verify' })).status).toBe(404)
      expect((await act(OTHER_RC_VERIFIER, 'not-a-uuid', { action: 'verify' })).status).toBe(404)
      expect((await events(id)).map((e) => e.action)).toEqual(['create', 'submit'])
    })

    it('a verifier cannot verify their own application', async () => {
      // Give the RC20 verifier an applicant role too, as an officer who claims for themselves.
      const v = await userId(RC_VERIFIER)
      await db.insert(schema.roleAssignments).values({ userId: v, role: 'applicant', rcId: await rcId('RC20') })
      try {
        const id = await submittedClaim(RC_VERIFIER)
        expect(await queueIds(RC_VERIFIER)).not.toContain(id)
        const res = await act(RC_VERIFIER, id, { action: 'verify' })
        expect(res.status).toBe(403)
        expect(await res.json()).toMatchObject({ refusal: 'self_action' })
        expect((await act(RC_VERIFIER, id, { action: 'return', reasonCode: 'OTHER', comment: 'Self.' })).status).toBe(403)
        expect(await appRow(id)).toMatchObject({ status: 'submitted', currentStep: 1 })
      } finally {
        await db.delete(schema.roleAssignments).where(and(eq(schema.roleAssignments.userId, v), eq(schema.roleAssignments.role, 'applicant')))
      }
    })

    it('one person cannot verify both HR checks of the same submission', async () => {
      // An RC20 verifier who also holds an all-RC assignment.
      const v = await userId(RC_VERIFIER)
      await db.insert(schema.roleAssignments).values({ userId: v, role: 'verifier', rcId: null })
      try {
        const id = await submittedClaim()
        expect((await act(RC_VERIFIER, id, { action: 'verify' })).status).toBe(200)
        expect(await queueIds(RC_VERIFIER)).not.toContain(id) // at a step they hold, but not theirs to take
        const review = (await (await getAs(RC_VERIFIER, id)).json()) as { review: { actions: string[] } }
        expect(review.review.actions).toEqual([])
        const res = await act(RC_VERIFIER, id, { action: 'verify' })
        expect(res.status).toBe(403)
        expect(await res.json()).toMatchObject({ refusal: 'same_verifier' })
        expect((await act(HQ_VERIFIER, id, { action: 'verify' })).status).toBe(200)
      } finally {
        await db.delete(schema.roleAssignments).where(and(eq(schema.roleAssignments.userId, v), isNull(schema.roleAssignments.rcId)))
      }
    })

    it('the HQ verifier cannot take step 1, and nobody skips a step', async () => {
      const id = await submittedClaim()
      const res = await act(HQ_VERIFIER, id, { action: 'verify' })
      expect(res.status).toBe(403)
      expect(await res.json()).toMatchObject({ refusal: 'wrong_role' })
      // The approver can't see, so can't act on, a claim still at a verifier step.
      expect((await act(APPROVER, id, { action: 'approve' })).status).toBe(404)
      expect(await appRow(id)).toMatchObject({ status: 'submitted', currentStep: 1 })
    })

    it('approver and Finance actions wait for tickets 8 and 9', async () => {
      const id = await submittedClaim()
      await act(RC_VERIFIER, id, { action: 'verify' })
      await act(HQ_VERIFIER, id, { action: 'verify' })
      for (const action of ['approve', 'return', 'reject']) expect((await act(APPROVER, id, { action, reasonCode: 'OTHER', comment: 'x' })).status).toBe(409)
      expect(await appRow(id)).toMatchObject({ status: 'pending_approval' })
    })

    it('refuses applicants, signed-out users, cross-site posts, drafts, and acting on a returned item', async () => {
      const id = await submittedClaim()
      expect((await act(B, id, { action: 'verify' })).status).toBe(403)
      expect((await act(A, id, { action: 'verify' })).status).toBe(403)
      expect((await handleAction(new Request(`${ORIGIN}/x`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: '{"action":"verify"}' }), deps, id)).status).toBe(401)
      expect((await act(RC_VERIFIER, id, { action: 'verify' }, { origin: 'https://evil.example' })).status).toBe(403)
      expect((await act(RC_VERIFIER, id, { action: 'verify', extra: 1 })).status).toBe(400)
      expect((await act(RC_VERIFIER, id, { action: 'submit' })).status).toBe(400)

      // A draft is invisible to staff.
      const res = await handleCreateApplication(await req(B, 'POST', '/api/v1/applications', { json: { serviceCode: 'a' } }), deps)
      const draft = ((await res.json()) as { id: string }).id
      expect((await getAs(RC_VERIFIER, draft)).status).toBe(404)
      expect((await act(RC_VERIFIER, draft, { action: 'verify' })).status).toBe(404)

      // Once returned, it is the applicant's turn.
      await act(RC_VERIFIER, id, { action: 'return', reasonCode: 'OTHER', comment: 'Please check the amount.' })
      expect((await act(RC_VERIFIER, id, { action: 'verify' })).status).toBe(409)
      expect((await events(id)).filter((e) => e.action === 'verify')).toHaveLength(0)
    })

    it('two verifies at once: one succeeds, the other is refused, and one event is written', async () => {
      const id = await submittedClaim()
      const [r1, r2] = await Promise.all([act(RC_VERIFIER, id, { action: 'verify' }), act(RC_VERIFIER, id, { action: 'verify' })])
      expect([r1.status, r2.status].sort()).toEqual([200, 403])
      expect((await events(id)).filter((e) => e.action === 'verify')).toHaveLength(1)
      expect(await appRow(id)).toMatchObject({ status: 'under_verification', currentStep: 2 })
    })

    it('a long backlog at step 1 never hides the HQ verifier\'s step 2 items', async () => {
      const x = await submittedClaim()
      const later = await submittedClaim(B)
      expect((await act(RC_VERIFIER, later, { action: 'verify' })).status).toBe(200)
      // 450 older step-1 claims (more than twice the limit) in RC20, cloned in SQL (synthetic), each with its submit event.
      const cloned = await pool.query(
        `INSERT INTO applications (applicant_user_id, rc_id, service_id, rule_version_id, status, current_step, claimed_sen, form_data, submitted_at)
         SELECT applicant_user_id, rc_id, service_id, rule_version_id, 'submitted', 1, claimed_sen, form_data, now() - interval '30 days'
         FROM applications, generate_series(1, 450) WHERE id = $1 RETURNING id`,
        [x],
      )
      const ids = cloned.rows.map((r: { id: string }) => r.id)
      await pool.query(
        `INSERT INTO workflow_events (application_id, actor_user_id, actor_role, action, from_status, to_status, created_at)
         SELECT a.id, a.applicant_user_id, 'applicant', 'submit', 'draft', 'submitted', now() - interval '30 days' FROM applications a WHERE a.id = ANY($1::uuid[])`,
        [ids],
      )
      try {
        const hq = await queueIds(HQ_VERIFIER)
        expect(hq).toContain(later)
        expect(hq.some((i) => ids.includes(i))).toBe(false)
        const rc = await queueIds(RC_VERIFIER)
        expect(rc).toHaveLength(200) // the limit, oldest first
        expect(rc.every((i) => ids.includes(i))).toBe(true)
      } finally {
        await pool.query(`UPDATE applications SET status = 'rejected', current_step = NULL WHERE id = ANY($1::uuid[])`, [ids])
      }
    })

    it('applicant B gets "not found" for applicant A\'s claim', async () => {
      const id = await submittedClaim()
      expect((await getAs(B, id)).status).toBe(404)
    })
  })
})
