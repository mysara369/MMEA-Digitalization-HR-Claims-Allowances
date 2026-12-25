// Ticket 9: Finance marks paid (ARCHITECTURE §4 action `mark_paid`, §2.3 outbox, §6).
//
// Done-check:
// - Main path: Finance marks an approved claim paid with the payment date and
//   reference: status Paid, one audit event, one outbox row.
// - Failure path: a claim that isn't approved is refused; Finance's request
//   for a medical document link is refused; nobody pays their own claim or one
//   they verified or approved; paying twice writes one record.
//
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
import { statusLabel } from '~/lib/status-labels'
import { listOwnApplications } from '~/server/applications'
import { handleCreateApplication, handleDocumentLink, handleGetApplication, handleSubmit, handleUpload, type ApplicationDeps } from '~/server/applications-api'
import { handleSignIn } from '~/server/auth/handlers'
import { linkTestAccounts } from '~/server/auth/test-accounts'
import { checkPayment } from '~/server/payment'
import { handleAction, handleQueue } from '~/server/review-api'
import { malaysiaDate } from '~/server/rules'
import { decideTransition } from '~/server/workflow'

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
const OTHER = 'SYN-0401'

describe('ticket 9: payment details (pure)', () => {
  const check = (paidOn?: string, ref?: string) => checkPayment(paidOn, ref, '2026-12-20', '2026-12-25')
  it('takes a date from the approval to today, and a plain reference', () => {
    for (const d of ['2026-12-20', '2026-12-25']) expect(check(d, 'EFT 2026/00123-A')).toEqual({ ok: true, paidOn: d, paymentReference: 'EFT 2026/00123-A' })
  })
  it('refuses a missing, unreal, future or too-early date, and a missing or free-text reference', () => {
    for (const d of [undefined, '', '25/12/2026', '2026-02-30', '2026-12-26', '2026-12-19']) expect(check(d, 'EFT123').ok).toBe(false)
    for (const r of [undefined, '', 'ab', '<b>x</b>', 'Ref: Ali 1', 'Ali Ahmad', '850101-14-5678', 'x'.repeat(41), 'a\nb1']) expect(check('2026-12-25', r).ok).toBe(false)
  })
  it('the engine refuses any Finance action, a return too, by someone who approved it', () => {
    const rule = { steps: [{ stepOrder: 1, role: 'finance' as const, allowedActions: ['mark_paid' as const, 'return' as const] }], returnReasonCodes: [{ code: 'OTHER' }], separateVerifierApprover: false }
    const app = { status: 'sent_to_finance' as const, currentStep: 1, applicantUserId: 'a' }
    const req = { action: 'return' as const, actorUserId: 'f', actorRole: 'finance' as const, reasonCode: 'OTHER', comment: 'x' }
    expect(decideTransition(rule, app, req, [{ action: 'approve', actorUserId: 'f' }])).toMatchObject({ ok: false, refusal: 'separation_of_duties' })
    expect(decideTransition(rule, app, req, [{ action: 'approve', actorUserId: 'g' }])).toMatchObject({ ok: true, toStatus: 'returned' })
  })
  it('shows Completed as Paid only when Finance paid it', () => {
    expect([statusLabel('completed', true), statusLabel('completed'), statusLabel('sent_to_finance', true)]).toEqual(['Paid', 'Completed', 'Sent to Finance'])
  })
})

const baseDbUrl = process.env.TEST_DATABASE_URL
if (!baseDbUrl && process.env.CI) throw new Error('TEST_DATABASE_URL must be set in CI: marking paid must be tested')
const dbSuite = baseDbUrl ? describe : describe.skip

dbSuite('ticket 9: Finance marks paid, on Postgres', () => {
  const dbName = `eharmony_t9_${randomBytes(4).toString('hex')}`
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

  /** Approve, reject and mark paid carry the latest event, as the review page sends it, unless the test gives its own. */
  async function act(serviceNo: string, id: string, body: Record<string, unknown>, opts: { ua?: string; origin?: string } = {}) {
    return handleAction(await req(serviceNo, 'POST', `/api/v1/applications/${id}/actions`, { json: { ...(['approve', 'reject', 'mark_paid'].includes(body.action as string) ? { seenEventId: (await events(id)).at(-1)?.id } : {}), ...body }, ...opts }), deps, id)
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

  const link = async (serviceNo: string, documentId: string) => (await handleDocumentLink(await req(serviceNo, 'GET', `/api/v1/documents/${documentId}/link`), deps, documentId)).status
  const docId = async (id: string, docType: string) =>
    (await db.select().from(schema.applicationDocuments).where(and(eq(schema.applicationDocuments.applicationId, id), eq(schema.applicationDocuments.docType, docType))))[0]!.id

  const today = malaysiaDate()
  const PAY = { action: 'mark_paid', paidOn: today, paymentReference: 'EFT/2026/0001' }
  const outbox = (id: string) => db.select().from(schema.integrationOutbox).where(eq(schema.integrationOutbox.applicationId, id))

  /** An approved claim (RM 200.00 of RM 250.00), waiting at Finance. */
  async function approvedClaim(serviceNo = A): Promise<string> {
    const id = await pendingClaim(serviceNo)
    expect((await act(APPROVER, id, { action: 'approve', approvedAmount: '200.00', comment: 'The RM 50 vitamins are not eligible.' })).status).toBe(200)
    return id
  }

  async function expectUnpaid(id: string, status = 'sent_to_finance') {
    expect((await appRow(id)).status).toBe(status)
    expect((await events(id)).filter((e) => e.action === 'mark_paid')).toHaveLength(0)
    expect(await outbox(id)).toHaveLength(0)
  }

  describe('main path', () => {
    it('Finance marks an approved claim paid: Paid, one audit event, one outbox row', async () => {
      const id = await approvedClaim()
      const queue = (await (await handleQueue(await req(FINANCE, 'GET', '/api/v1/queue'), deps)).json()) as { items: { id: string; approvedSen: number }[] }
      expect(queue.items.find((i) => i.id === id)).toMatchObject({ approvedSen: 20_000 })
      const seen = (await (await getAs(FINANCE, id)).json()) as { review: { actions: string[]; cannotAct: string | null } }
      expect(seen.review).toMatchObject({ actions: ['mark_paid'], cannotAct: null })

      const res = await act(FINANCE, id, { ...PAY, comment: 'Batch 7.' })
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ id, status: 'completed', currentStep: null })
      expect(await appRow(id)).toMatchObject({ status: 'completed', currentStep: null, claimedSen: 25_000, approvedSen: 20_000 })
      const ev = await events(id)
      expect(ev.map((e) => e.action)).toEqual(['create', 'submit', 'verify', 'verify', 'approve', 'mark_paid'])
      expect(ev[5]).toMatchObject({
        actorUserId: await userId(FINANCE),
        actorRole: 'finance',
        fromStatus: 'sent_to_finance',
        toStatus: 'completed',
        channel: 'desktop',
        comment: `Paid RM 200.00 on ${today}, reference EFT/2026/0001. Batch 7.`,
      })
      const rows = await outbox(id)
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({ target: 'hrmis', recordType: 'claim_paid', status: 'pending', exportedAt: null })
      // Exactly these fields: no names, form answers or documents.
      expect(rows[0]!.payload).toEqual({
        applicationId: id,
        serviceNo: A,
        rcCode: 'RC20',
        serviceCode: 'a',
        ruleVersion: 1,
        circularRef: expect.any(String),
        claimedSen: 25_000,
        paidSen: 20_000,
        approvedOn: today,
        paidOn: today,
        paymentReference: 'EFT/2026/0001',
      })
      expect(JSON.stringify(logs)).not.toContain('EFT/2026')
    })

    it('the applicant sees Paid with the amount and date, not the reference; Finance can look back', async () => {
      const id = await approvedClaim()
      const list = async () => (await listOwnApplications(db, { userId: await userId(A), roles: [{ role: 'applicant', rcId: null, serviceId: null }] } as never)).find((a) => a.id === id)
      expect(await list()).toMatchObject({ status: 'sent_to_finance', paid: false })
      expect((await act(FINANCE, id, PAY)).status).toBe(200)
      expect(await list()).toMatchObject({ status: 'completed', paid: true })
      const text = await (await getAs(A, id)).text()
      expect((JSON.parse(text) as { application: unknown }).application).toMatchObject({ status: 'completed', payment: { paidSen: 20_000, paidOn: today } })
      expect(text).not.toContain('EFT/2026')
      expect(await queueIds(FINANCE)).not.toContain(id)
      const back = (await (await getAs(FINANCE, id)).json()) as { review: { actions: string[] } }
      expect(back.review.actions).toEqual([])
    })
  })

  describe('failure path', () => {
    it('refuses a claim that is not approved: at HR, at the approver, rejected', async () => {
      const id = await submittedClaim()
      expect((await act(FINANCE, id, PAY)).status).toBe(404)
      await act(RC_VERIFIER, id, { action: 'verify' })
      await act(HQ_VERIFIER, id, { action: 'verify' })
      expect((await act(FINANCE, id, PAY)).status).toBe(404)
      expect((await act(APPROVER, id, PAY)).status).toBe(409)
      await expectUnpaid(id, 'pending_approval')
      await act(APPROVER, id, { action: 'reject', reasonCode: 'NOT_ELIGIBLE', comment: 'Not covered.' })
      expect((await act(FINANCE, id, PAY)).status).toBe(404)
      await expectUnpaid(id, 'rejected')
    })

    it('Finance opens the receipt but never a medical document, before or after paying', async () => {
      const id = await approvedClaim()
      const receipt = await docId(id, 'financial_documents')
      const medical = await docId(id, 'doctor_confirmation')
      expect([await link(FINANCE, receipt), await link(FINANCE, medical)]).toEqual([200, 404])
      const seen = (await (await getAs(FINANCE, id)).json()) as { review: { documents: { id: string; canOpen: boolean }[] } }
      expect(seen.review.documents.find((d) => d.id === medical)!.canOpen).toBe(false)
      await act(FINANCE, id, PAY)
      expect([await link(FINANCE, receipt), await link(FINANCE, medical)]).toEqual([200, 404])
    })

    it('paying twice at once, then again: one succeeds, one event, one outbox row', async () => {
      const id = await approvedClaim()
      const body = { ...PAY, seenEventId: (await events(id)).at(-1)!.id }
      const res = await Promise.all([act(FINANCE, id, body), act(FINANCE, id, body)])
      expect(res.map((r) => r.status).sort()).toEqual([200, 409])
      expect((await act(FINANCE, id, PAY)).status).toBe(409)
      expect((await events(id)).filter((e) => e.action === 'mark_paid')).toHaveLength(1)
      expect(await outbox(id)).toHaveLength(1)
    })

    it('refuses missing or wrong payment details, a changed amount and a stale page, and writes nothing', async () => {
      const id = await approvedClaim()
      const tomorrow = malaysiaDate(new Date(Date.now() + 86_400_000))
      const yesterday = malaysiaDate(new Date(Date.now() - 86_400_000))
      for (const body of [
        { action: 'mark_paid' },
        { ...PAY, paidOn: undefined },
        { ...PAY, paymentReference: undefined },
        { ...PAY, paidOn: tomorrow },
        { ...PAY, paidOn: yesterday }, // before the approval
        { ...PAY, paidOn: '2026-02-30' },
        { ...PAY, paymentReference: 'Ref: a name' },
        { ...PAY, approvedAmount: '250.00' },
        { ...PAY, paidSen: 25_000 },
        { ...PAY, seenEventId: undefined },
      ]) {
        expect((await act(FINANCE, id, body)).status).toBe(400)
      }
      expect((await act(FINANCE, id, { ...PAY, seenEventId: 1 })).status).toBe(409)
      expect((await act(FINANCE, id, { action: 'return', reasonCode: 'OTHER', comment: 'x' })).status).toBe(409)
      await expectUnpaid(id)
      const other = await pendingClaim()
      expect((await act(APPROVER, other, { action: 'approve', approvedAmount: '250.00', paymentReference: 'EFT1' })).status).toBe(400)
    })

    it('nobody else can mark it paid: applicant, HR, approver, or Finance of another RC', async () => {
      const id = await approvedClaim()
      expect((await act(A, id, PAY)).status).toBe(403)
      expect((await act(RC_VERIFIER, id, PAY)).status).toBe(403)
      expect((await act(APPROVER, id, PAY)).status).toBe(409)
      await withRole(OTHER, 'finance', 'RC05', async () => {
        expect(await queueIds(OTHER)).not.toContain(id)
        expect((await getAs(OTHER, id)).status).toBe(404)
        expect((await act(OTHER, id, PAY)).status).toBe(404)
      })
      expect((await act(FINANCE, id, PAY, { origin: 'https://evil.example' })).status).toBe(403)
      await expectUnpaid(id)
    })

    it('Finance cannot pay their own claim', async () => {
      await withRole(FINANCE, 'applicant', 'RC01', async () => {
        await withRole(RC_VERIFIER, 'verifier', 'RC01', async () => {
          await withRole(APPROVER, 'approver', 'RC01', async () => {
            const id = await approvedClaim(FINANCE)
            expect(await queueIds(FINANCE)).not.toContain(id)
            const res = await act(FINANCE, id, PAY)
            expect(res.status).toBe(403)
            expect(await res.json()).toMatchObject({ refusal: 'self_action' })
            await expectUnpaid(id)
          })
        })
      })
    })

    it('someone who verified or approved the claim cannot pay it, and it is not in their queue', async () => {
      const id = await approvedClaim()
      for (const who of [HQ_VERIFIER, APPROVER]) {
        await withRole(who, 'finance', null, async () => {
          expect(await queueIds(who)).not.toContain(id)
          const seen = (await (await getAs(who, id)).json()) as { review: { actions: string[]; cannotAct: string } }
          expect(seen.review.actions).toEqual([])
          expect(seen.review.cannotAct).toMatch(/another Finance officer/)
          const res = await act(who, id, PAY)
          expect(res.status).toBe(403)
          expect(await res.json()).toMatchObject({ refusal: 'separation_of_duties', error: expect.stringMatching(/another Finance officer/) })
        })
      }
      await expectUnpaid(id)
      expect((await act(FINANCE, id, PAY)).status).toBe(200)
    })
  })
})
