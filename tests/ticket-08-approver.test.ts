// Ticket 8: approver action, with the lock and self-approval block
// (ARCHITECTURE §4 actions `approve`, `reject`, `return`, §5 database guards, §6).
//
// Done-check:
// - Main path: the approver approves on a phone; the claim moves to Sent to
//   Finance with one audit event and the approved amount.
// - Failure path: of two approvals at once, one succeeds and the other gets
//   409; an approver can't act on their own application or on one they
//   verified; an amount above the claim or the cap is refused; an item still
//   Under verification can't be approved.
//
// Lower amounts are allowed with a comment (decided 25 Dec 2026).
// The handlers are the functions the routes call. Synthetic data and files only.
import { randomBytes } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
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
import { handleCreateApplication, handleDocumentLink, handleGetApplication, handleSubmit, handleUpload, type ApplicationDeps } from '~/server/applications-api'
import { handleSignIn } from '~/server/auth/handlers'
import { linkTestAccounts } from '~/server/auth/test-accounts'
import { approvedAmount } from '~/server/review'
import { handleAction, handleQueue } from '~/server/review-api'
import { publishRuleVersion } from '~/server/rules'

const SECRET = 'synthetic-session-secret-0123456789abcdef'
const PASSWORD = 'synthetic-test-password'
const ORIGIN = 'https://eharmony.test.local'
const PHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'
const DESKTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36'

const PDF = new TextEncoder().encode('%PDF-1.4\n1 0 obj <</Type /Catalog /Pages 2 0 R>> endobj\n2 0 obj <</Type /Pages /Kids [3 0 R] /Count 1>> endobj\n3 0 obj <</Type /Page /Parent 2 0 R>> endobj\ntrailer <</Root 1 0 R>>\n%%EOF\n')
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9])
const FORM = { claim_form: '1_09', patient_relationship: 'self', police_case: 'no', child_in_school_18_to_20: 'no' }

// Applicant A (RC20); RC20 verifier; HQ verifier (all RCs); RC20 approver; Finance.
const A = 'SYN-0001'
const RC_VERIFIER = 'SYN-0101'
const HQ_VERIFIER = 'SYN-0102'
const APPROVER = 'SYN-0201'
const FINANCE = 'SYN-0301'
const SECOND_APPROVER = 'SYN-0401'

describe('ticket 8: the approved amount (pure)', () => {
  it('takes the claim in full, or less with a comment, in whole sen', () => {
    expect(approvedAmount('250.00', 25_000, null, null)).toBe(25_000)
    expect(approvedAmount('RM 1,234.5', 200_000, null, 'One receipt is not eligible.')).toBe(123_450)
    expect(approvedAmount(undefined, 0, null, null)).toBeNull()
  })

  it('refuses no amount, zero, bad text, more than the claim or the cap, and less without a comment', () => {
    expect(() => approvedAmount(undefined, 25_000, null, null)).toThrow(/Enter the amount/)
    expect(() => approvedAmount('0', 25_000, null, 'x')).toThrow(/more than RM 0.00/)
    for (const bad of ['-5', '1e3', '12.345', 'abc']) expect(() => approvedAmount(bad, 25_000, null, 'x')).toThrow(/in ringgit/)
    expect(() => approvedAmount('250.01', 25_000, null, 'x')).toThrow(/RM 250.00 claimed/)
    expect(() => approvedAmount('150.01', 25_000, 15_000, 'x')).toThrow(/RM 150.00 limit/)
    expect(() => approvedAmount('249.99', 25_000, null, null)).toThrow(/comment/)
    expect(() => approvedAmount('10', 0, null, null)).toThrow(/no amount/)
  })
})

const baseDbUrl = process.env.TEST_DATABASE_URL
if (!baseDbUrl && process.env.CI) throw new Error('TEST_DATABASE_URL must be set in CI: the approver action must be tested')
const dbSuite = baseDbUrl ? describe : describe.skip

dbSuite('ticket 8: approver action, on Postgres', () => {
  const dbName = `eharmony_t8_${randomBytes(4).toString('hex')}`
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

  /** Approve and reject carry the latest event, as the review page sends it, unless the test gives its own. */
  async function act(serviceNo: string, id: string, body: Record<string, unknown>, opts: { ua?: string; origin?: string } = {}) {
    return handleAction(await req(serviceNo, 'POST', `/api/v1/applications/${id}/actions`, { json: { ...(['approve', 'reject'].includes(body.action as string) ? { seenEventId: (await events(id)).at(-1)?.id } : {}), ...body }, ...opts }), deps, id)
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

  /** A claim both HR checks have verified: waiting at the approver. */
  async function pendingClaim(serviceNo = A): Promise<string> {
    const id = await submittedClaim(serviceNo)
    expect((await act(RC_VERIFIER, id, { action: 'verify' })).status).toBe(200)
    expect((await act(HQ_VERIFIER, id, { action: 'verify' })).status).toBe(200)
    return id
  }

  /** Runs `fn` while `serviceNo` also holds `role` for `rc` (null: every RC). */
  async function withRole(serviceNo: string, role: 'applicant' | 'verifier' | 'approver', rc: string | null, fn: () => Promise<void>) {
    const [row] = await db
      .insert(schema.roleAssignments)
      .values({ userId: await userId(serviceNo), role, rcId: rc ? await rcId(rc) : null })
      .returning({ id: schema.roleAssignments.id })
    try {
      await fn()
    } finally {
      await db.delete(schema.roleAssignments).where(eq(schema.roleAssignments.id, row!.id))
    }
  }

  const link = async (serviceNo: string, documentId: string) => (await handleDocumentLink(await req(serviceNo, 'GET', `/api/v1/documents/${documentId}/link`), deps, documentId)).status
  const docId = async (id: string, docType: string) =>
    (await db.select().from(schema.applicationDocuments).where(and(eq(schema.applicationDocuments.applicationId, id), eq(schema.applicationDocuments.docType, docType))))[0]!.id

  describe('main path', () => {
    it('the approver approves on a phone: Sent to Finance, the amount recorded, one audit event', async () => {
      const id = await pendingClaim()
      expect(await queueIds(APPROVER)).toContain(id)
      const seen = (await (await getAs(APPROVER, id)).json()) as { review: { actions: string[]; laterActions: string[]; cannotAct: string | null } }
      expect(seen.review.actions).toEqual(['approve', 'return', 'reject'])
      expect(seen.review.laterActions).toEqual([])
      expect(seen.review.cannotAct).toBeNull()

      const res = await act(APPROVER, id, { action: 'approve', approvedAmount: '250.00' }, { ua: PHONE_UA })
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ id, status: 'sent_to_finance', currentStep: 4 })
      expect(await appRow(id)).toMatchObject({ status: 'sent_to_finance', currentStep: 4, claimedSen: 25_000, approvedSen: 25_000 })
      const ev = await events(id)
      expect(ev.map((e) => e.action)).toEqual(['create', 'submit', 'verify', 'verify', 'approve'])
      expect(ev[4]).toMatchObject({ actorUserId: await userId(APPROVER), actorRole: 'approver', fromStatus: 'pending_approval', toStatus: 'sent_to_finance', channel: 'phone', comment: 'Approved RM 250.00 of RM 250.00 claimed.', reasonCode: null })

      expect(await queueIds(APPROVER)).not.toContain(id)
      expect(await queueIds(FINANCE)).toContain(id)
      // The approver can look back at it; the applicant sees the amount.
      expect((await getAs(APPROVER, id)).status).toBe(200)
      const own = (await (await getAs(A, id)).json()) as { application: Record<string, unknown> }
      expect(own.application).toMatchObject({ status: 'sent_to_finance', approvedSen: 25_000, approval: { comment: 'Approved RM 250.00 of RM 250.00 claimed.' }, rejection: null })
      // Marking paid is ticket 9.
      expect((await act(FINANCE, id, { action: 'mark_paid' })).status).toBe(409)
    })

    it('approves less than claimed with a comment; both amounts are in the audit event', async () => {
      const id = await pendingClaim()
      const refused = await act(APPROVER, id, { action: 'approve', approvedAmount: '200.00' })
      expect(refused.status).toBe(400)
      expect((await act(APPROVER, id, { action: 'approve', approvedAmount: '200.00', comment: 'The RM 50 vitamins are not eligible.' })).status).toBe(200)
      expect(await appRow(id)).toMatchObject({ claimedSen: 25_000, approvedSen: 20_000 })
      const ev = await events(id)
      expect(ev).toHaveLength(5)
      expect(ev[4]!.comment).toBe('Approved RM 200.00 of RM 250.00 claimed. The RM 50 vitamins are not eligible.')
      expect(JSON.stringify(logs)).not.toContain('vitamins')
    })

    it('returns a claim to the applicant, who resubmits it from step 1; no amount is recorded', async () => {
      const id = await pendingClaim()
      expect((await act(APPROVER, id, { action: 'return', reasonCode: 'AMOUNT_MISMATCH', comment: 'The receipt shows RM 240.' })).status).toBe(200)
      expect(await appRow(id)).toMatchObject({ status: 'returned', currentStep: null, approvedSen: null })
      expect((await submit(id)).status).toBe(200)
      expect(await appRow(id)).toMatchObject({ status: 'submitted', currentStep: 1 })
      expect((await act(APPROVER, id, { action: 'approve', approvedAmount: '250.00' })).status).toBe(409)
      expect((await act(RC_VERIFIER, id, { action: 'verify' })).status).toBe(200)
      expect((await act(HQ_VERIFIER, id, { action: 'verify' })).status).toBe(200)
      expect((await act(APPROVER, id, { action: 'approve', approvedAmount: '250.00' })).status).toBe(200)
    })

    it('rejects with a reason: the claim is closed and the applicant sees why', async () => {
      const id = await pendingClaim()
      expect((await act(APPROVER, id, { action: 'reject', reasonCode: 'NOT_ELIGIBLE', comment: 'This treatment is not covered.' })).status).toBe(200)
      expect(await appRow(id)).toMatchObject({ status: 'rejected', currentStep: null, approvedSen: null })
      expect((await events(id)).at(-1)).toMatchObject({ action: 'reject', actorRole: 'approver', reasonCode: 'NOT_ELIGIBLE', comment: 'This treatment is not covered.' })
      const own = (await (await getAs(A, id)).json()) as { application: Record<string, unknown> }
      expect(own.application).toMatchObject({ status: 'rejected', approval: null, rejection: { reasonLabel: 'Patient or treatment is not eligible', comment: 'This treatment is not covered.' } })
      expect((await submit(id)).status).toBe(409)
      expect((await act(APPROVER, id, { action: 'approve', approvedAmount: '250.00' })).status).toBe(409)
    })
  })

  describe('failure path', () => {
    it('two approvers at once: one succeeds, the other gets 409, one event and one amount', async () => {
      const id = await pendingClaim()
      // SYN-0401 becomes a second approver for the RC.
      await withRole(SECOND_APPROVER, 'approver', 'RC20', async () => {
        const [r1, r2] = await Promise.all([
          act(APPROVER, id, { action: 'approve', approvedAmount: '250.00' }),
          act(SECOND_APPROVER, id, { action: 'approve', approvedAmount: '100.00', comment: 'Lower.' }),
        ])
        expect([r1.status, r2.status].sort()).toEqual([200, 409])
        expect((await events(id)).filter((e) => e.action === 'approve')).toHaveLength(1)
        expect((await appRow(id)).approvedSen).toBe(r1.status === 200 ? 25_000 : 10_000)
      })
    })

    it('a page opened before a return and resubmit cannot approve or reject the new submission', async () => {
      const id = await pendingClaim()
      const stale = ((await (await getAs(APPROVER, id)).json()) as { review: { lastEventId: number } }).review.lastEventId
      await act(APPROVER, id, { action: 'return', reasonCode: 'OTHER', comment: 'Clearer receipt, please.' })
      await submit(id)
      await withRole(SECOND_APPROVER, 'approver', 'RC20', async () => {
        // Back at HR: an approver who never acted can't tell that it exists.
        expect((await act(SECOND_APPROVER, id, { action: 'approve', approvedAmount: '250.00' })).status).toBe(404)
      })
      await act(RC_VERIFIER, id, { action: 'verify' })
      await act(HQ_VERIFIER, id, { action: 'verify' })
      expect((await act(APPROVER, id, { action: 'approve', approvedAmount: '250.00', seenEventId: stale })).status).toBe(409)
      expect((await act(APPROVER, id, { action: 'reject', reasonCode: 'OTHER', comment: 'x', seenEventId: stale })).status).toBe(409)
      expect((await act(APPROVER, id, { action: 'approve', approvedAmount: '250.00', seenEventId: undefined })).status).toBe(400)
      expect(await appRow(id)).toMatchObject({ status: 'pending_approval', approvedSen: null })
    })

    it('one approver pressing twice: the second press gets 409', async () => {
      const id = await pendingClaim()
      const body = { action: 'approve', approvedAmount: '250.00' }
      const res = await Promise.all([act(APPROVER, id, body), act(APPROVER, id, body)])
      expect(res.map((r) => r.status).sort()).toEqual([200, 409])
      expect((await events(id)).filter((e) => e.action === 'approve')).toHaveLength(1)
    })

    it('an approver cannot decide their own application', async () => {
      await withRole(APPROVER, 'applicant', 'RC20', async () => {
        const id = await pendingClaim(APPROVER)
        expect(await queueIds(APPROVER)).not.toContain(id)
        for (const body of [
          { action: 'approve', approvedAmount: '250.00' },
          { action: 'reject', reasonCode: 'OTHER', comment: 'Self.' },
          { action: 'return', reasonCode: 'OTHER', comment: 'Self.' },
        ]) {
          const res = await act(APPROVER, id, body)
          expect(res.status).toBe(403)
          expect(await res.json()).toMatchObject({ refusal: 'self_action' })
        }
        expect(await appRow(id)).toMatchObject({ status: 'pending_approval', approvedSen: null })
      })
    })

    it('someone who verified the application cannot decide it, and it is not in their queue', async () => {
      await withRole(HQ_VERIFIER, 'approver', 'RC20', async () => {
        const id = await pendingClaim()
        expect(await queueIds(HQ_VERIFIER)).not.toContain(id)
        const seen = (await (await getAs(HQ_VERIFIER, id)).json()) as { review: { actions: string[]; cannotAct: string } }
        expect(seen.review.actions).toEqual([])
        expect(seen.review.cannotAct).toMatch(/another officer/)
        for (const body of [
          { action: 'approve', approvedAmount: '250.00' },
          { action: 'reject', reasonCode: 'OTHER', comment: 'x' },
        ]) {
          const res = await act(HQ_VERIFIER, id, body)
          expect(res.status).toBe(403)
          expect(await res.json()).toMatchObject({ refusal: 'separation_of_duties' })
        }
        expect(await queueIds(APPROVER)).toContain(id)
        expect(await appRow(id)).toMatchObject({ status: 'pending_approval', approvedSen: null })
      })
    })

    it('refuses an amount above the claim, missing, or on another action, and writes nothing', async () => {
      const id = await pendingClaim()
      for (const body of [
        { action: 'approve', approvedAmount: '250.01', comment: 'x' },
        { action: 'approve' },
        { action: 'approve', approvedAmount: '0' },
        { action: 'approve', approvedSen: 25_000 },
        { action: 'return', reasonCode: 'OTHER', comment: 'x', approvedAmount: '10' },
        { action: 'reject', reasonCode: 'OTHER' },
        { action: 'reject', comment: 'No reason code.' },
        { action: 'return', reasonCode: 'NOT_A_CODE', comment: 'x' },
      ]) {
        expect((await act(APPROVER, id, body)).status).toBe(400)
      }
      expect(await appRow(id)).toMatchObject({ status: 'pending_approval', currentStep: 3, approvedSen: null })
      expect(await events(id)).toHaveLength(4)
    })

    it('refuses an approval while still Under verification, and from an approver in another RC', async () => {
      const id = await submittedClaim()
      await act(RC_VERIFIER, id, { action: 'verify' })
      const body = { action: 'approve', approvedAmount: '250.00' }
      expect((await act(APPROVER, id, body)).status).toBe(404)
      expect((await act(HQ_VERIFIER, id, body)).status).toBe(409)
      expect(await appRow(id)).toMatchObject({ status: 'under_verification', currentStep: 2 })
      await act(HQ_VERIFIER, id, { action: 'verify' })
      expect((await act(HQ_VERIFIER, id, body)).status).toBe(403)
      expect((await act(FINANCE, id, body)).status).toBe(404)
      await withRole(SECOND_APPROVER, 'approver', 'RC05', async () => {
        expect(await queueIds(SECOND_APPROVER)).not.toContain(id)
        expect((await getAs(SECOND_APPROVER, id)).status).toBe(404)
        expect((await act(SECOND_APPROVER, id, body)).status).toBe(404)
      })
      expect(await appRow(id)).toMatchObject({ status: 'pending_approval', approvedSen: null })
    })

    it('opens files to the approver and Finance only once the claim reaches them', async () => {
      const id = await submittedClaim()
      const receipt = await docId(id, 'financial_documents')
      const medical = await docId(id, 'doctor_confirmation')
      expect([await link(RC_VERIFIER, receipt), await link(APPROVER, receipt), await link(APPROVER, medical), await link(FINANCE, receipt)]).toEqual([200, 404, 404, 404])
      await act(RC_VERIFIER, id, { action: 'verify' })
      await act(HQ_VERIFIER, id, { action: 'verify' })
      expect([await link(APPROVER, receipt), await link(APPROVER, medical), await link(FINANCE, receipt)]).toEqual([200, 200, 404])
      await act(APPROVER, id, { action: 'approve', approvedAmount: '250.00' })
      expect([await link(APPROVER, medical), await link(FINANCE, receipt), await link(FINANCE, medical)]).toEqual([200, 200, 404])
    })

    it('at the overseas approver step only return and reject work for now', async () => {
      const [v] = await db
        .select({ id: schema.serviceRuleVersions.id, serviceId: schema.serviceRuleVersions.serviceId })
        .from(schema.serviceRuleVersions)
        .innerJoin(schema.services, eq(schema.services.id, schema.serviceRuleVersions.serviceId))
        .where(eq(schema.services.code, 'a-overseas'))
      // A synthetic overseas application already at step 3, with its own events.
      const [o] = await db
        .insert(schema.applications)
        .values({ applicantUserId: await userId(A), rcId: await rcId('RC20'), serviceId: v!.serviceId, ruleVersionId: v!.id, status: 'pending_approval', currentStep: 3, claimedSen: 0 })
        .returning({ id: schema.applications.id })
      await db.insert(schema.workflowEvents).values({ applicationId: o!.id, actorUserId: await userId(A), actorRole: 'applicant', action: 'submit', fromStatus: 'draft', toStatus: 'submitted' })
      const seen = (await (await getAs(APPROVER, o!.id)).json()) as { review: { actions: string[]; laterActions: string[] } }
      expect(seen.review).toMatchObject({ actions: ['return', 'reject'], laterActions: ['hand_over'] })
      expect((await act(APPROVER, o!.id, { action: 'hand_over' })).status).toBe(409)
      expect((await act(APPROVER, o!.id, { action: 'approve' })).status).toBe(409)
      expect((await act(APPROVER, o!.id, { action: 'reject', reasonCode: 'NOT_ELIGIBLE', comment: 'Available in Malaysia.' })).status).toBe(200)
    })

    // Last two: they publish new medical rule versions, which later submissions would pin. a new medical rule version, which later submissions would pin.
    it('refuses an amount above the pinned version\'s cap, within the claim', async () => {
      await publishRuleVersion(db, 'a', { ...MEDICAL_RULES_V1, entitlementCapSen: 15_000, effectiveFrom: '2022-01-02', changeReason: 'Synthetic cap for this test.' }, { publishedBy: null })
      const id = await pendingClaim()
      const over = await act(APPROVER, id, { action: 'approve', approvedAmount: '150.01', comment: 'x' })
      expect(over.status).toBe(400)
      expect(((await over.json()) as { error: string }).error).toMatch(/RM 150.00 limit/)
      expect(await appRow(id)).toMatchObject({ status: 'pending_approval', approvedSen: null })
      expect((await act(APPROVER, id, { action: 'approve', approvedAmount: '150.00', comment: 'Limited to the cap.' })).status).toBe(200)
      expect((await appRow(id)).approvedSen).toBe(15_000)
    })

    it('with two approver steps, one press moves one step, the second can only lower, and a return clears the amount', async () => {
      const [first, second, approver, finance] = MEDICAL_RULES_V1.steps
      await publishRuleVersion(db, 'a', { ...MEDICAL_RULES_V1, effectiveFrom: '2022-01-03', changeReason: 'Synthetic two-approver route.', steps: [first!, second!, approver!, approver!, finance!] }, { publishedBy: null })
      const id = await pendingClaim()
      const body = { action: 'approve', approvedAmount: '200.00', comment: 'Lower.', seenEventId: (await events(id)).at(-1)!.id }
      const res = await Promise.all([act(APPROVER, id, body), act(APPROVER, id, body)])
      expect(res.map((r) => r.status).sort()).toEqual([200, 409])
      expect(await appRow(id)).toMatchObject({ status: 'pending_approval', currentStep: 4, approvedSen: 20_000 })
      // Not final yet, so the applicant isn't told it is approved.
      expect(((await (await getAs(A, id)).json()) as { application: { approval: unknown } }).application.approval).toBeNull()
      expect((await act(APPROVER, id, { action: 'approve', approvedAmount: '250.00' })).status).toBe(400)
      expect((await act(APPROVER, id, { action: 'return', reasonCode: 'OTHER', comment: 'Please check.' })).status).toBe(200)
      expect(await appRow(id)).toMatchObject({ status: 'returned', approvedSen: null })
    })
  })
})
