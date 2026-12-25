// Ticket 10: applicant timeline and in-app notifications (ARCHITECTURE §3 My
// applications and header bell, §4 `/notifications`, §6).
//
// Done-check:
// - Main path: after each transition the applicant and the next actor each
//   have one notification, and the timeline shows every dated step.
// - Failure path: nobody can read or mark someone else's notification;
//   applicant B gets "not found" for applicant A's application.
//
// Applicants see roles, never officers' names (decided 25 Dec 2026).
// The handlers are the functions the routes call. Synthetic data only.
import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import pg from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { testAccountEmail } from '~/adapters/identity'
import { LocalTestProvider, localSubject } from '~/adapters/identity/local-test-provider'
import { LocalTestStore } from '~/adapters/storage/local-test-store'
import * as schema from '~/db/schema'
import { seed } from '~/db/seed'
import { handleCreateApplication, handleGetApplication, handleSubmit, handleUpload, type ApplicationDeps } from '~/server/applications-api'
import { handleSignIn } from '~/server/auth/handlers'
import { listOwnApplications, type OwnApplicationView } from '~/server/applications'
import { loadPrincipal } from '~/server/auth/principal'
import { linkTestAccounts } from '~/server/auth/test-accounts'
import { handleNotificationRead, handleNotifications } from '~/server/notifications-api'
import { handleAction } from '~/server/review-api'
import { malaysiaDate } from '~/server/rules'

const SECRET = 'synthetic-session-secret-0123456789abcdef'
const PASSWORD = 'synthetic-test-password'
const ORIGIN = 'https://eharmony.test.local'
const DESKTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36'

const PDF = new TextEncoder().encode('%PDF-1.4\n1 0 obj <</Type /Catalog /Pages 2 0 R>> endobj\n2 0 obj <</Type /Pages /Kids [3 0 R] /Count 1>> endobj\n3 0 obj <</Type /Page /Parent 2 0 R>> endobj\ntrailer <</Root 1 0 R>>\n%%EOF\n')
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9])
const FORM = { claim_form: '1_09', patient_relationship: 'self', police_case: 'no', child_in_school_18_to_20: 'no' }

// Applicant A (RC20); RC20 verifier; HQ verifier (all RCs); RC20 approver; Finance (all RCs).
const A = 'SYN-0001'
const RC_VERIFIER = 'SYN-0101'
const HQ_VERIFIER = 'SYN-0102'
const APPROVER = 'SYN-0201'
const FINANCE = 'SYN-0301'
// Applicant B (RC20); a verifier in RC05; management.
const B = 'SYN-0002'
const OTHER_RC_VERIFIER = 'SYN-0103'
const MANAGEMENT = 'SYN-0401'

const baseDbUrl = process.env.TEST_DATABASE_URL
if (!baseDbUrl && process.env.CI) throw new Error('TEST_DATABASE_URL must be set in CI: notifications must be tested')
const dbSuite = baseDbUrl ? describe : describe.skip

dbSuite('ticket 10: timeline and notifications, on Postgres', () => {
  const dbName = `eharmony_t10_${randomBytes(4).toString('hex')}`
  let admin: pg.Client
  let pool: pg.Pool
  let db: NodePgDatabase<typeof schema>
  let deps: ApplicationDeps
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

  /** Approve, reject and mark paid carry the latest event, as the review page sends it, unless the test gives its own. */
  async function act(serviceNo: string, id: string, body: Record<string, unknown>, opts: { ua?: string; origin?: string } = {}) {
    return handleAction(await req(serviceNo, 'POST', `/api/v1/applications/${id}/actions`, { json: { ...(['approve', 'reject', 'mark_paid'].includes(body.action as string) ? { seenEventId: (await events(id)).at(-1)?.id } : {}), ...body }, ...opts }), deps, id)
  }

  async function getAs(serviceNo: string, id: string) {
    return handleGetApplication(await req(serviceNo, 'GET', `/api/v1/applications/${id}`), deps, id)
  }

  const events = (id: string) => db.select().from(schema.workflowEvents).where(eq(schema.workflowEvents.applicationId, id)).orderBy(schema.workflowEvents.id)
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
    deps = { db, provider: new LocalTestProvider(PASSWORD), secret: SECRET, secure: true, store: new LocalTestStore(SECRET, { files: new Map() }), personnel: null, log: () => undefined }
  })

  /** A claim both HR checks have verified: waiting at the approver. */
  async function pendingClaim(serviceNo = A): Promise<string> {
    const id = await submittedClaim(serviceNo)
    expect((await act(RC_VERIFIER, id, { action: 'verify' })).status).toBe(200)
    expect((await act(HQ_VERIFIER, id, { action: 'verify' })).status).toBe(200)
    return id
  }

  /** Runs `fn` while `serviceNo` also holds `role` for `rc` (null: every RC). */
  async function withRole(serviceNo: string, role: 'applicant' | 'verifier' | 'approver' | 'finance', rc: string | null, fn: () => Promise<void>) {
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

  const today = malaysiaDate()
  const PAY = { action: 'mark_paid', paidOn: today, paymentReference: 'EFT/2026/0001' }
  type Item = { id: string; kind: string; applicationId: string; text: string; read: boolean }

  async function bell(serviceNo: string, id?: string): Promise<{ items: Item[]; unread: number }> {
    const res = await handleNotifications(await req(serviceNo, 'GET', '/api/v1/notifications'), deps)
    expect(res.status).toBe(200)
    const data = (await res.json()) as { items: Item[]; unread: number }
    return id ? { ...data, items: data.items.filter((i) => i.applicationId === id) } : data
  }
  const read = async (serviceNo: string, notificationId: string, origin?: string) =>
    (await handleNotificationRead(await req(serviceNo, 'POST', `/api/v1/notifications/${notificationId}/read`, { origin }), deps, notificationId)).status

  /** Who was notified of the latest event, by service number. */
  async function told(id: string): Promise<string[]> {
    const last = (await events(id)).at(-1)!
    const rows = await db
      .select({ no: schema.users.serviceNo })
      .from(schema.notifications)
      .innerJoin(schema.users, eq(schema.users.id, schema.notifications.recipientUserId))
      .where(eq(schema.notifications.workflowEventId, last.id))
    return rows.map((r) => r.no).sort()
  }
  const own = async (id: string) => ((await (await getAs(A, id)).json()) as { application: OwnApplicationView }).application
  const holder = async (id: string) => (await own(id)).holder

  describe('main path', () => {
    it('each transition tells the applicant and the next actor once, and the timeline shows every dated step', async () => {
      const id = await submittedClaim()
      expect(await told(id)).toEqual([A, RC_VERIFIER])
      expect(await holder(id)).toBe('HR verifier, RC20')

      await act(RC_VERIFIER, id, { action: 'return', reasonCode: 'DOC_MISSING', comment: 'Add the stamped receipt.' })
      expect(await told(id)).toEqual([A])
      expect(await holder(id)).toBe('You (to correct)')
      const principal = (await loadPrincipal(db, await userId(A)))!
      expect((await listOwnApplications(db, principal))[0]).toMatchObject({ id, holder: 'You (to correct)', toFix: { reasonLabel: 'A required document is missing', comment: 'Add the stamped receipt.' } })

      expect((await submit(id)).status).toBe(200)
      expect(await told(id)).toEqual([A, RC_VERIFIER])
      await act(RC_VERIFIER, id, { action: 'verify', comment: 'Internal note for HQ.' })
      expect(await told(id)).toEqual([A, HQ_VERIFIER])
      expect(await holder(id)).toBe('HR verifier, HQ')
      await act(HQ_VERIFIER, id, { action: 'verify' })
      expect(await told(id)).toEqual([A, APPROVER])
      expect(await holder(id)).toBe('Approving officer')
      await act(APPROVER, id, { action: 'approve', approvedAmount: '200.00', comment: 'Vitamins are not eligible.' })
      expect(await told(id)).toEqual([A, FINANCE])
      expect(await holder(id)).toBe('Finance')
      expect((await act(FINANCE, id, { ...PAY, comment: 'Batch note.' })).status).toBe(200)
      expect(await told(id)).toEqual([A])

      const a = await own(id)
      expect(a.holder).toBeNull()
      expect(a.timeline.map((e) => [e.action, e.by])).toEqual([
        ['create', 'You'],
        ['submit', 'You'],
        ['return', 'HR verifier, RC20'],
        ['submit', 'You'],
        ['verify', 'HR verifier, RC20'],
        ['verify', 'HR verifier, HQ'],
        ['approve', 'Approving officer'],
        ['mark_paid', 'Finance'],
      ])
      expect(a.timeline.map((e) => e.at)).toEqual((await events(id)).map((e) => e.createdAt.toISOString()))
      expect(a.timeline[2]).toMatchObject({ comment: 'Add the stamped receipt.', reasonLabel: 'A required document is missing' })
      expect(a.timeline[6]!.comment).toContain('Vitamins are not eligible.')
    })

    it("keeps officers' names, verify and payment comments and the payment reference from the applicant", async () => {
      const id = await submittedClaim()
      await act(RC_VERIFIER, id, { action: 'verify', comment: 'Internal note for HQ.' })
      await act(HQ_VERIFIER, id, { action: 'verify' })
      await act(APPROVER, id, { action: 'approve', approvedAmount: '250.00' })
      await act(FINANCE, id, { ...PAY, comment: 'Batch note.' })
      const seen = await (await getAs(A, id)).text()
      for (const hidden of ['Internal note', 'Batch note', 'EFT/2026/0001', 'Penyemak', 'Pelulus', 'Kewangan']) expect(seen).not.toContain(hidden)
    })

    it('an alert about work names only the service and the step, and clears once an officer has acted', async () => {
      const id = await pendingClaim()
      const [item] = (await bell(APPROVER, id)).items
      expect(item).toMatchObject({ kind: 'work', read: false, text: expect.stringMatching(/an application is waiting for your approval\.$/) })
      expect(JSON.stringify(item)).not.toMatch(/Pegawai|SYN-|RM /)
      await act(APPROVER, id, { action: 'approve', approvedAmount: '250.00' })
      expect((await bell(APPROVER, id)).items).toEqual([])
      expect((await bell(FINANCE, id)).items).toHaveLength(1)
      expect((await bell(A, id)).items.map((i) => i.text.split('your application ')[1])).toEqual(['was approved.', 'passed an HR check.', 'passed an HR check.', 'was submitted.'])
    })

    it('a rejection ends it: the applicant is told and sees why, and the officer alert clears', async () => {
      const id = await pendingClaim()
      expect((await act(APPROVER, id, { action: 'reject', reasonCode: 'NOT_ELIGIBLE', comment: 'The treatment is not covered.' })).status).toBe(200)
      expect(await told(id)).toEqual([A])
      expect((await bell(APPROVER, id)).items).toEqual([])
      expect((await bell(A, id)).items[0]!.text).toMatch(/was rejected\.$/)
      const a = await own(id)
      expect(a.holder).toBeNull()
      expect(a.timeline.at(-1)).toMatchObject({ action: 'reject', by: 'Approving officer', reasonLabel: 'Patient or treatment is not eligible', comment: 'The treatment is not covered.' })
    })

    it('marking one read lowers the unread count once', async () => {
      const id = await submittedClaim()
      const before = await bell(A)
      const n = before.items.find((i) => i.applicationId === id)!
      expect(await read(A, n.id)).toBe(204)
      expect(await read(A, n.id)).toBe(204)
      const after = await bell(A)
      expect(after.unread).toBe(before.unread - 1)
      expect(after.items.find((i) => i.id === n.id)!.read).toBe(true)
    })
  })

  describe('who is not told', () => {
    it('officers who could not act: another RC, an inactive account, the applicant as verifier, whoever checked it before', async () => {
      await withRole(A, 'verifier', 'RC20', async () => {
        await withRole(MANAGEMENT, 'verifier', 'RC20', async () => {
          await db.update(schema.users).set({ isActive: false }).where(eq(schema.users.serviceNo, MANAGEMENT))
          try {
            const id = await submittedClaim()
            expect(await told(id)).toEqual([A, RC_VERIFIER])
            expect((await bell(A, id)).items.map((i) => i.kind)).toEqual(['own'])
            expect((await bell(OTHER_RC_VERIFIER, id)).items).toEqual([])
          } finally {
            await db.update(schema.users).set({ isActive: true }).where(eq(schema.users.serviceNo, MANAGEMENT))
          }
        })
      })
      await withRole(RC_VERIFIER, 'verifier', null, async () => {
        await withRole(RC_VERIFIER, 'approver', 'RC20', async () => {
          await withRole(APPROVER, 'finance', null, async () => {
            const id = await submittedClaim()
            await act(RC_VERIFIER, id, { action: 'verify' })
            expect(await told(id)).toEqual([A, HQ_VERIFIER])
            await act(HQ_VERIFIER, id, { action: 'verify' })
            expect(await told(id)).toEqual([A, APPROVER])
            await act(APPROVER, id, { action: 'approve', approvedAmount: '250.00' })
            expect(await told(id)).toEqual([A, FINANCE])
          })
        })
      })
    })

    it('every officer who can act is told, and an alert goes when the role goes', async () => {
      let id = ''
      await withRole(MANAGEMENT, 'verifier', 'RC20', async () => {
        id = await submittedClaim()
        expect(await told(id)).toEqual([A, RC_VERIFIER, MANAGEMENT])
        expect((await bell(MANAGEMENT, id)).items).toHaveLength(1)
      })
      expect((await bell(MANAGEMENT, id)).items).toEqual([])
    })

    it('an officer whose role covers only another service is not told', async () => {
      const [other] = await db.select().from(schema.services).where(eq(schema.services.code, 'a-overseas'))
      const [row] = await db
        .insert(schema.roleAssignments)
        .values({ userId: await userId(MANAGEMENT), role: 'verifier', rcId: await rcId('RC20'), serviceId: other!.id })
        .returning({ id: schema.roleAssignments.id })
      try {
        expect(await told(await submittedClaim())).toEqual([A, RC_VERIFIER])
      } finally {
        await db.delete(schema.roleAssignments).where(eq(schema.roleAssignments.id, row!.id))
      }
    })

    it('a refused action tells nobody', async () => {
      const id = await submittedClaim()
      const count = () => db.$count(schema.notifications)
      const before = await count()
      expect((await act(APPROVER, id, { action: 'approve', approvedAmount: '250.00' })).status).toBe(404)
      expect((await act(RC_VERIFIER, id, { action: 'return' })).status).toBe(400)
      expect(await count()).toBe(before)
    })
  })

  describe('failure path', () => {
    it("nobody can read or mark someone else's notification", async () => {
      const id = await submittedClaim()
      const n = (await bell(A, id)).items[0]!
      for (const other of [B, RC_VERIFIER]) {
        expect((await bell(other)).items.map((i) => i.id)).not.toContain(n.id)
        expect(await read(other, n.id)).toBe(404)
      }
      expect(await read(A, 'not-an-id')).toBe(404)
      expect(await read(A, n.id, 'https://evil.example')).toBe(403)
      expect((await bell(A, id)).items[0]!.read).toBe(false)
    })

    it('signed out gets 401', async () => {
      expect((await handleNotifications(await req(null, 'GET', '/api/v1/notifications'), deps)).status).toBe(401)
      expect((await handleNotificationRead(await req(null, 'POST', '/api/v1/notifications/x/read'), deps, 'x')).status).toBe(401)
    })

    it("applicant B gets not found for applicant A's application", async () => {
      const id = await submittedClaim()
      const res = await getAs(B, id)
      expect(res.status).toBe(404)
      expect(await res.text()).not.toContain('timeline')
    })
  })
})
