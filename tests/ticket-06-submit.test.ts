// Ticket 6: submit, with private uploads and a completeness check
// (ARCHITECTURE §3 New application, §4 `POST /applications`, `/documents`,
// `/submit`, `GET /documents/{id}/link`, `GET /me/dependants`, §5
// `applications`, `application_documents`, §7 object storage).
//
// Done-check:
// - Main path: submit a claim with a PDF from a phone: status is Submitted
//   and exactly one `submit` event is written (with the `create` event of
//   the draft before it).
// - Failure path: a missing required document is refused with the list of
//   what's missing; a wrong file type or a file over the limit is refused;
//   applicant B gets "not found" for applicant A's application and document
//   link; Finance can't get a link to a medical document.
//
// The handlers are the functions the routes call. Storage is the in-memory
// test store; HRMIS dependants come from a stand-in source. Synthetic data
// and synthetic files only.
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { and, eq, sql } from 'drizzle-orm'
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import pg from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { testAccountEmail } from '~/adapters/identity'
import { LocalTestProvider, localSubject } from '~/adapters/identity/local-test-provider'
import { PersonnelSourceError, type PersonnelSource } from '~/adapters/personnel/personnel-source'
import { createDocumentStore } from '~/adapters/storage'
import { DocumentStoreError, type DocumentStore } from '~/adapters/storage/document-store'
import { LocalTestStore } from '~/adapters/storage/local-test-store'
import * as schema from '~/db/schema'
import { seed } from '~/db/seed'
import { MEDICAL_RULES_V1 } from '~/db/seed-rules'
import { missingItems, questionsFor } from '~/lib/form-fields'
import { effectiveSensitivity, MAX_DOCUMENTS_PER_ITEM, MAX_OPEN_DRAFTS, mayOpenDocument, submitApplication } from '~/server/applications'
import {
  channelOf,
  handleCreateApplication,
  handleDocumentLink,
  handleGetApplication,
  handleMyDependants,
  handleRemoveDocument,
  handleSaveDraft,
  handleSubmit,
  handleUpload,
  type ApplicationDeps,
} from '~/server/applications-api'
import { handleSignIn } from '~/server/auth/handlers'
import { loadPrincipal, type Principal } from '~/server/auth/principal'
import { linkTestAccounts } from '~/server/auth/test-accounts'
import { hitRateLimit, LIMITS } from '~/server/rate-limit'
import { checkUploadedFile, MAX_UPLOAD_BYTES, parseRinggitToSen, pdfPageCount } from '~/server/upload-file'

const SECRET = 'synthetic-session-secret-0123456789abcdef'
const PASSWORD = 'synthetic-test-password'
const ORIGIN = 'https://eharmony.test.local'
const PHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'
const DESKTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36'

// Synthetic files: no real document content.
const PDF_2_PAGES = new TextEncoder().encode(
  '%PDF-1.4\n1 0 obj <</Type /Catalog /Pages 2 0 R>> endobj\n2 0 obj <</Type /Pages /Kids [3 0 R 4 0 R] /Count 2>> endobj\n3 0 obj <</Type /Page /Parent 2 0 R>> endobj\n4 0 obj <</Type/Page/Parent 2 0 R>> endobj\ntrailer <</Root 1 0 R>>\n%%EOF\n',
)
const PDF_WITH_SCRIPT = new TextEncoder().encode('%PDF-1.4\n1 0 obj <</Type /Catalog /OpenAction <</S /JavaScript /JS (app.alert(1))>> >> endobj\n%%EOF\n')
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9])
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52])
const TEXT = new TextEncoder().encode('synthetic plain text, not a document')
const EXE = new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00])

const FORM_1_09_SELF = { claim_form: '1_09', patient_relationship: 'self', police_case: 'no', child_in_school_18_to_20: 'no' }

describe('ticket 6: file checks and amounts (pure)', () => {
  it('takes the type from the bytes and counts PDF pages', () => {
    expect(checkUploadedFile(PDF_2_PAGES)).toEqual({ ok: true, mimeType: 'application/pdf', extension: 'pdf', pageCount: 2 })
    expect(checkUploadedFile(JPEG)).toMatchObject({ ok: true, mimeType: 'image/jpeg', pageCount: 1 })
    expect(checkUploadedFile(PNG)).toMatchObject({ ok: true, mimeType: 'image/png', pageCount: 1 })
  })

  it('refuses empty, oversized, wrong-type and scripted files', () => {
    expect(checkUploadedFile(new Uint8Array())).toMatchObject({ ok: false, refusal: 'empty' })
    const big = new Uint8Array(MAX_UPLOAD_BYTES + 1)
    big.set(PDF_2_PAGES)
    expect(checkUploadedFile(big)).toMatchObject({ ok: false, refusal: 'too_large' })
    expect(checkUploadedFile(TEXT)).toMatchObject({ ok: false, refusal: 'wrong_type' })
    expect(checkUploadedFile(EXE)).toMatchObject({ ok: false, refusal: 'wrong_type' })
    expect(checkUploadedFile(PDF_WITH_SCRIPT)).toMatchObject({ ok: false, refusal: 'active_content' })
  })

  it('counts pages from the page tree when pages are compressed, and stores no implausible count', () => {
    const compressed = new TextEncoder().encode('%PDF-1.7\n2 0 obj <</Type /Pages /Kids [3 0 R] /Count 7>> endobj\n%%EOF\n')
    expect(pdfPageCount(compressed)).toBe(7)
    expect(pdfPageCount(new TextEncoder().encode(`%PDF-1.4\n${'<</Type /Page>>'.repeat(501)}`))).toBeNull()
    expect(pdfPageCount(new TextEncoder().encode('%PDF-1.4\n%%EOF'))).toBeNull()
  })

  it('parses ringgit to whole sen with integer arithmetic', () => {
    expect(parseRinggitToSen('1,234.50')).toBe(123_450)
    expect(parseRinggitToSen('RM 0.05')).toBe(5)
    expect(parseRinggitToSen('120')).toBe(12_000)
    expect(parseRinggitToSen('0.1')).toBe(10)
    expect(parseRinggitToSen('19.99')).toBe(1_999) // a float would give 1998.9999…
    for (const bad of ['', '-5', '1.234', '1,23', 'abc', '1e3', '12.', '.5', '1 000']) expect(parseRinggitToSen(bad)).toBeNull()
  })

  it('asks the questions the checklist conditions read, from the rule config', () => {
    const qs = questionsFor(MEDICAL_RULES_V1.checklist)
    expect(qs.map((q) => q.field)).toEqual(['claim_form', 'police_case', 'patient_relationship', 'child_in_school_18_to_20'])
    expect(qs.find((q) => q.field === 'claim_form')!.options.map((o) => o.value)).toEqual(['1_09', '2_09'])
    expect(qs.find((q) => q.field === 'patient_relationship')!.options[0]!.value).toBe('self')
    expect(qs.find((q) => q.field === 'police_case')!.options.map((o) => o.value)).toEqual(['yes', 'no'])
    // A service added by configuration gets its question without code.
    // …and no "none of these" escape: the applicant must pick a value the rules name.
    expect(questionsFor([{ key: 'x', label: 'X', required: true, requiredWhen: { field: 'posting_type', in: ['cold_climate', 'standard'] } }])[0]!.options.map((o) => o.value)).toEqual([
      'cold_climate',
      'standard',
    ])
  })

  it('lists what is missing for the answers given', () => {
    const missing = (form: Record<string, string>, have: string[]) => missingItems(MEDICAL_RULES_V1.checklist, form, new Set(have)).map((i) => i.key)
    expect(missing(FORM_1_09_SELF, [])).toEqual(['form_1_09', 'doctor_confirmation', 'financial_documents'])
    expect(missing({ ...FORM_1_09_SELF, claim_form: '2_09', police_case: 'yes' }, ['financial_documents'])).toEqual(['form_2_09', 'clinical_report', 'police_report'])
    expect(missing({ ...FORM_1_09_SELF, patient_relationship: 'spouse' }, ['form_1_09', 'doctor_confirmation', 'financial_documents'])).toEqual(['patient_ic', 'marriage_cert'])
  })

  it('records phone or desktop from the browser hints', () => {
    expect(channelOf(new Request(ORIGIN, { headers: { 'user-agent': PHONE_UA } }))).toBe('phone')
    expect(channelOf(new Request(ORIGIN, { headers: { 'sec-ch-ua-mobile': '?1' } }))).toBe('phone')
    expect(channelOf(new Request(ORIGIN, { headers: { 'user-agent': DESKTOP_UA } }))).toBe('desktop')
  })

  it('does not hard-code checklist text in the page', () => {
    const page = readFileSync('src/routes/applications_.$id.tsx', 'utf8')
    for (const item of MEDICAL_RULES_V1.checklist) expect(page).not.toContain(item.label)
  })
})

describe('ticket 6: document stores', () => {
  it('local test store: signed, expiring, one-object links', async () => {
    const files = new Map()
    const store = new LocalTestStore(SECRET, { files })
    await store.put('applications/a/1.pdf', PDF_2_PAGES, 'application/pdf')
    await expect(store.put('applications/a/1.pdf', PDF_2_PAGES, 'application/pdf')).rejects.toBeInstanceOf(DocumentStoreError)
    const now = new Date('2026-12-09T08:00:00Z')
    const link = await store.signedLink('applications/a/1.pdf', new Date(now.getTime() + 300_000))
    const q = new URL(link, ORIGIN).searchParams
    expect(store.read(q.get('key')!, q.get('exp')!, q.get('sig')!, now)?.contentType).toBe('application/pdf')
    expect(store.read(q.get('key')!, q.get('exp')!, q.get('sig')!, new Date(now.getTime() + 300_001))).toBeNull()
    expect(store.read('applications/a/2.pdf', q.get('exp')!, q.get('sig')!, now)).toBeNull()
    expect(store.read(q.get('key')!, String(Number(q.get('exp')) + 1), q.get('sig')!, now)).toBeNull()
    expect(new LocalTestStore('another-secret-0123456789abcdef0123', { files }).read(q.get('key')!, q.get('exp')!, q.get('sig')!, now)).toBeNull()
  })

  it('uses Vercel Blob where a store is connected, the local store only on a developer machine, and nothing otherwise', () => {
    expect(createDocumentStore({ BLOB_STORE_ID: 'store_synthetic', VERCEL_ENV: 'production' })?.storeName).toBe('vercel-blob')
    expect(createDocumentStore({ VERCEL_ENV: 'preview', SESSION_SECRET: SECRET })).toBeNull()
    expect(createDocumentStore({ NODE_ENV: 'production', SESSION_SECRET: SECRET })).toBeNull()
    expect(createDocumentStore({ SESSION_SECRET: SECRET })?.storeName).toBe('local-test')
  })
})

describe('ticket 6: who may open a document (pure)', () => {
  const access = MEDICAL_RULES_V1.documentAccess as Record<string, string[]>
  const app = { applicantUserId: 'owner', rcId: 20, serviceId: 1, status: 'submitted' as const }
  const who = (role: Principal['roles'][number]['role'], rcId: number | null, userId = 'staff'): Principal => ({ userId, serviceNo: 'SYN-9999', fullName: 'Synthetic', rcId: 20, roles: [{ role, rcId, serviceId: null }] })

  it('lets the owner, and in-scope verifiers and approvers, open medical documents; never Finance', () => {
    expect(mayOpenDocument(who('applicant', 20, 'owner'), app, 'medical', access)).toBe(true)
    expect(mayOpenDocument(who('verifier', 20), app, 'medical', access)).toBe(true)
    expect(mayOpenDocument(who('approver', null), app, 'medical', access)).toBe(true)
    expect(mayOpenDocument(who('finance', null), app, 'medical', access)).toBe(false)
    expect(mayOpenDocument(who('finance', null), app, 'normal', access)).toBe(true)
  })

  it('treats a document as medical when the pinned rules say so or no longer list its item', () => {
    const checklist = MEDICAL_RULES_V1.checklist as never
    expect(effectiveSensitivity('normal', 'financial_documents', checklist)).toBe('normal')
    expect(effectiveSensitivity('normal', 'clinical_report', checklist)).toBe('medical')
    expect(effectiveSensitivity('normal', 'item_dropped_in_v2', checklist)).toBe('medical')
    expect(effectiveSensitivity('medical', 'financial_documents', checklist)).toBe('medical')
  })

  it('refuses staff outside the RC, other roles, and anyone but the owner on a draft', () => {
    expect(mayOpenDocument(who('verifier', 5), app, 'normal', access)).toBe(false)
    expect(mayOpenDocument(who('auditor', null), app, 'normal', access)).toBe(false)
    expect(mayOpenDocument(who('applicant', 20), app, 'normal', access)).toBe(false)
    expect(mayOpenDocument(who('verifier', 20), { ...app, status: 'draft' }, 'normal', access)).toBe(false)
    expect(mayOpenDocument(who('verifier', 20), app, 'normal', null)).toBe(false)
  })
})

const baseDbUrl = process.env.TEST_DATABASE_URL
if (!baseDbUrl && process.env.CI) throw new Error('TEST_DATABASE_URL must be set in CI: submit and uploads must be tested')
const dbSuite = baseDbUrl ? describe : describe.skip

dbSuite('ticket 6: submit with private uploads, on Postgres', () => {
  const dbName = `eharmony_t6_${randomBytes(4).toString('hex')}`
  let admin: pg.Client
  let pool: pg.Pool
  let db: NodePgDatabase<typeof schema>
  let deps: ApplicationDeps
  let files: Map<string, { bytes: Uint8Array; contentType: string }>
  let logs: Record<string, unknown>[]
  const cookies: Record<string, string> = {}
  let dependantsSource: PersonnelSource

  async function cookieFor(serviceNo: string) {
    if (cookies[serviceNo]) return cookies[serviceNo]
    const res = await handleSignIn(
      new Request(`${ORIGIN}/api/auth/sign-in`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: ORIGIN, 'x-vercel-forwarded-for': '198.51.100.9' },
        body: JSON.stringify({ email: testAccountEmail(serviceNo), password: PASSWORD }),
      }),
      deps,
    )
    expect(res.status).toBe(200)
    cookies[serviceNo] = res.headers.get('set-cookie')!.split(';')[0]!
    return cookies[serviceNo]
  }

  async function req(serviceNo: string | null, method: string, path: string, opts: { json?: unknown; body?: BodyInit; ua?: string; origin?: string | null; noLength?: boolean } = {}) {
    const headers: Record<string, string> = { 'user-agent': opts.ua ?? DESKTOP_UA }
    if (serviceNo) headers.cookie = await cookieFor(serviceNo)
    if (opts.origin !== null) headers.origin = opts.origin ?? ORIGIN
    if (opts.json !== undefined) headers['content-type'] = 'application/json'
    if (opts.body instanceof FormData) {
      // Serialise the form as a browser does, with its Content-Length.
      const encoded = new Request(ORIGIN, { method: 'POST', body: opts.body })
      const bytes = await encoded.arrayBuffer()
      headers['content-type'] = encoded.headers.get('content-type')!
      if (!opts.noLength) headers['content-length'] = String(bytes.byteLength)
      return new Request(`${ORIGIN}${path}`, { method, headers, body: bytes })
    }
    return new Request(`${ORIGIN}${path}`, { method, headers, body: opts.json !== undefined ? JSON.stringify(opts.json) : opts.body })
  }

  async function create(serviceNo = 'SYN-0001', serviceCode = 'a', ua?: string): Promise<string> {
    const res = await handleCreateApplication(await req(serviceNo, 'POST', '/api/v1/applications', { json: { serviceCode }, ua }), deps)
    expect(res.status).toBe(201)
    return ((await res.json()) as { id: string }).id
  }

  async function upload(id: string, docType: string, bytes: Uint8Array, serviceNo = 'SYN-0001', ua?: string) {
    const fd = new FormData()
    fd.set('docType', docType)
    fd.set('file', new Blob([new Uint8Array(bytes)]), 'IMG_0001 synthetic.jpg')
    return handleUpload(await req(serviceNo, 'POST', `/api/v1/applications/${id}/documents`, { body: fd, ua }), deps, id)
  }

  async function uploadOk(id: string, docType: string, bytes: Uint8Array, ua?: string): Promise<string> {
    const res = await upload(id, docType, bytes, 'SYN-0001', ua)
    expect(res.status).toBe(201)
    return ((await res.json()) as { document: { id: string } }).document.id
  }

  async function submit(id: string, body: unknown, serviceNo = 'SYN-0001', ua?: string) {
    return handleSubmit(await req(serviceNo, 'POST', `/api/v1/applications/${id}/submit`, { json: body, ua }), deps, id)
  }

  async function link(documentId: string, serviceNo: string) {
    return handleDocumentLink(await req(serviceNo, 'GET', `/api/v1/documents/${documentId}/link`), deps, documentId)
  }

  const events = (id: string) => db.select().from(schema.workflowEvents).where(eq(schema.workflowEvents.applicationId, id))
  const appRow = async (id: string) => (await db.select().from(schema.applications).where(eq(schema.applications.id, id)))[0]!

  /** A complete 1/09 claim for oneself, ready to submit. Returns the document ids. */
  async function readyClaim(ua?: string) {
    const id = await create('SYN-0001', 'a', ua)
    const form = await uploadOk(id, 'form_1_09', PDF_2_PAGES, ua)
    const medical = await uploadOk(id, 'doctor_confirmation', JPEG, ua)
    const receipt = await uploadOk(id, 'financial_documents', PNG, ua)
    return { id, form, medical, receipt }
  }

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
    // Each test starts drafts of its own; close earlier ones so the open-draft cap doesn't bite.
    await db.execute(sql`UPDATE applications a SET status = 'rejected', rule_version_id = (SELECT id FROM service_rule_versions v WHERE v.service_id = a.service_id AND v.published_at IS NOT NULL ORDER BY version LIMIT 1) WHERE status = 'draft'`)
    files = new Map()
    logs = []
    dependantsSource = {
      sourceName: 'synthetic',
      getByServiceNo: async () => null,
      listByRc: async () => null,
      getDependants: async (serviceNo) => (serviceNo === 'SYN-0001' ? [{ dependantId: 'SYN-D-1', fullName: 'Pasangan Ujian A', relationship: 'spouse' }] : []),
    }
    deps = {
      db,
      provider: new LocalTestProvider(PASSWORD),
      secret: SECRET,
      secure: true,
      store: new LocalTestStore(SECRET, { files }),
      personnel: { ...dependantsSource, getDependants: (s) => dependantsSource.getDependants(s) },
      log: (e) => logs.push(e),
    }
  })

  describe('main path', () => {
    it('submits a claim with a PDF from a phone: Submitted, pinned, whole sen, one submit event', async () => {
      const { id, form, medical } = await readyClaim(PHONE_UA)
      const res = await submit(id, { form: FORM_1_09_SELF, claimedAmount: '1,234.50' }, 'SYN-0001', PHONE_UA)
      expect(res.status).toBe(200)
      expect(await res.json()).toMatchObject({ id, status: 'submitted', currentStep: 1, ruleVersion: 1 })

      const app = await appRow(id)
      expect(app).toMatchObject({ status: 'submitted', currentStep: 1, claimedSen: 123_450, formData: FORM_1_09_SELF })
      expect(app.ruleVersionId).not.toBeNull()
      expect(app.submittedAt).not.toBeNull()

      const ev = await events(id)
      expect(ev.filter((e) => e.action === 'submit')).toHaveLength(1)
      expect(ev.find((e) => e.action === 'submit')).toMatchObject({ fromStatus: 'draft', toStatus: 'submitted', actorRole: 'applicant', channel: 'phone' })
      expect(ev.map((e) => e.action)).toEqual(['create', 'submit'])

      const docs = await db.select().from(schema.applicationDocuments).where(eq(schema.applicationDocuments.applicationId, id))
      expect(docs.find((d) => d.id === form)).toMatchObject({ mimeType: 'application/pdf', pageCount: 2, sensitivity: 'normal', sizeBytes: PDF_2_PAGES.byteLength })
      expect(docs.find((d) => d.id === medical)).toMatchObject({ sensitivity: 'medical', mimeType: 'image/jpeg' })
      // Only the key is in the database; the key names no person or file.
      for (const d of docs) {
        expect(d.storageKey).toMatch(new RegExp(`^applications/${id}/[0-9a-f-]{36}\\.(pdf|jpg|png)$`))
        expect(files.has(d.storageKey)).toBe(true)
        expect(d.sha256).toMatch(/^[0-9a-f]{64}$/)
      }
    })

    it('shows the applicant the checklist, their HRMIS details and what is still missing', async () => {
      const id = await create()
      await uploadOk(id, 'form_1_09', PDF_2_PAGES)
      const saved = await handleSaveDraft(await req('SYN-0001', 'PATCH', `/api/v1/applications/${id}`, { json: { form: { claim_form: '1_09' }, claimedAmount: '50' } }), deps, id)
      expect(saved.status).toBe(200)
      const res = await handleGetApplication(await req('SYN-0001', 'GET', `/api/v1/applications/${id}`), deps, id)
      const { application: a } = (await res.json()) as { application: Record<string, unknown> & { missing: { key: string }[]; applicant: Record<string, string> } }
      expect(a.applicant).toEqual({ serviceNo: 'SYN-0001', fullName: 'Pegawai Ujian A', rcCode: 'RC20', rcName: 'Synthetic Remote station RC20' })
      expect(a.claimedSen).toBe(5_000)
      expect(a.missing.map((m) => m.key)).toEqual(['doctor_confirmation', 'financial_documents'])
      expect(JSON.stringify(a)).not.toContain('storage') // no storage key reaches the browser
    })

    it('gives a short-lived link to the owner and the in-scope verifier, and to the approver and Finance at their own steps', async () => {
      const { id, medical, receipt } = await readyClaim()
      expect((await submit(id, { form: FORM_1_09_SELF, claimedAmount: '80' })).status).toBe(200)
      const now = Date.now()
      // Still at HR: not yet for the approver or Finance (ticket 8).
      for (const who of ['SYN-0201', 'SYN-0301']) expect((await link(receipt, who)).status).toBe(404)
      const at = (status: 'pending_approval' | 'sent_to_finance', currentStep: number) => db.update(schema.applications).set({ status, currentStep }).where(eq(schema.applications.id, id))
      await at('pending_approval', 3)
      for (const who of ['SYN-0001', 'SYN-0101', 'SYN-0201']) {
        const res = await link(medical, who)
        expect(res.status).toBe(200)
        const body = (await res.json()) as { url: string; expiresAt: string }
        expect(Date.parse(body.expiresAt) - now).toBeLessThanOrEqual(5 * 60 * 1000 + 5_000)
        const q = new URL(body.url, ORIGIN).searchParams
        expect((deps.store as LocalTestStore).read(q.get('key')!, q.get('exp')!, q.get('sig')!)?.contentType).toBe('image/jpeg')
      }
      await at('sent_to_finance', 4)
      expect((await link(receipt, 'SYN-0301')).status).toBe(200)
      // The private log records the issue, never the link.
      const issued = logs.filter((l) => l.event === 'document_link' && l.outcome === 'issued')
      expect(issued.length).toBe(4)
      expect(JSON.stringify(logs)).not.toMatch(/sig=|applications\//)
    })

    it('reads dependants from the HRMIS family record for the signed-in applicant only', async () => {
      const res = await handleMyDependants(await req('SYN-0001', 'GET', '/api/v1/me/dependants'), deps)
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ dependants: [{ dependantId: 'SYN-D-1', fullName: 'Pasangan Ujian A', relationship: 'spouse' }] })
      const other = await handleMyDependants(await req('SYN-0002', 'GET', '/api/v1/me/dependants'), deps)
      expect(await other.json()).toEqual({ dependants: [] })
    })

    it('a claim for a spouse keeps the patient name and needs the spouse documents', async () => {
      const { id } = await readyClaim()
      const form = { ...FORM_1_09_SELF, patient_relationship: 'spouse' }
      expect((await submit(id, { form, claimedAmount: '10' })).status).toBe(400) // no patient name
      const res = await submit(id, { form: { ...form, patient_name: '  Pasangan   Ujian A ' }, claimedAmount: '10' })
      expect(res.status).toBe(422)
      expect(((await res.json()) as { missing: { key: string }[] }).missing.map((m) => m.key)).toEqual(['patient_ic', 'marriage_cert'])
      await uploadOk(id, 'patient_ic', JPEG)
      await uploadOk(id, 'marriage_cert', JPEG)
      expect((await submit(id, { form: { ...form, patient_name: '  Pasangan   Ujian A ' }, claimedAmount: '10' })).status).toBe(200)
      expect((await appRow(id)).formData).toMatchObject({ patient_relationship: 'spouse', patient_name: 'Pasangan Ujian A' })
    })

    it('a returned application is resubmitted on the same id, back to step 1, keeping its pinned rules', async () => {
      const { id } = await readyClaim()
      expect((await submit(id, { form: FORM_1_09_SELF, claimedAmount: '80' })).status).toBe(200)
      const first = await appRow(id)
      // Stand-in for ticket 7's return action.
      await db.update(schema.applications).set({ status: 'returned', currentStep: null }).where(eq(schema.applications.id, id))
      await uploadOk(id, 'financial_documents', JPEG)
      const res = await submit(id, { form: FORM_1_09_SELF, claimedAmount: '85' })
      expect(res.status).toBe(200)
      const again = await appRow(id)
      expect(again).toMatchObject({ status: 'submitted', currentStep: 1, ruleVersionId: first.ruleVersionId, claimedSen: 8_500 })
      expect(again.submittedAt).toEqual(first.submittedAt)
      expect((await events(id)).filter((e) => e.action === 'submit').map((e) => e.fromStatus)).toEqual(['draft', 'returned'])
    })

    it('removing a document marks it; the row and the file stay, and it no longer counts', async () => {
      const { id, receipt } = await readyClaim()
      const res = await handleRemoveDocument(await req('SYN-0001', 'DELETE', `/api/v1/applications/${id}/documents/${receipt}`), deps, id, receipt)
      expect(res.status).toBe(204)
      const [row] = await db.select().from(schema.applicationDocuments).where(eq(schema.applicationDocuments.id, receipt))
      expect(row!.removedAt).not.toBeNull()
      expect(files.has(row!.storageKey)).toBe(true)
      expect((await link(receipt, 'SYN-0001')).status).toBe(404)
      const sub = await submit(id, { form: FORM_1_09_SELF, claimedAmount: '80' })
      expect(sub.status).toBe(422)
      expect(((await sub.json()) as { missing: { key: string }[] }).missing.map((m) => m.key)).toEqual(['financial_documents'])
    })
  })

  describe('failure path', () => {
    it('refuses a submit with a missing required document, with the list of what is missing', async () => {
      const id = await create()
      await uploadOk(id, 'financial_documents', PNG)
      const res = await submit(id, { form: { ...FORM_1_09_SELF, claim_form: '2_09', police_case: 'yes' }, claimedAmount: '300' })
      expect(res.status).toBe(422)
      const body = (await res.json()) as { error: string; missing: { key: string; label: string }[] }
      expect(body.missing.map((m) => m.key)).toEqual(['form_2_09', 'clinical_report', 'police_report'])
      expect(body.missing[1]!.label).toBe(MEDICAL_RULES_V1.checklist.find((i) => i.key === 'clinical_report')!.label)
      expect(body.error).toBe('3 required documents are missing.')
      expect((await appRow(id)).status).toBe('draft')
      expect((await events(id)).map((e) => e.action)).toEqual(['create'])
    })

    it('refuses a wrong file type, a file over the limit, a scripted PDF and an unknown checklist item', async () => {
      const id = await create()
      for (const bad of [TEXT, EXE, PDF_WITH_SCRIPT]) {
        const res = await upload(id, 'financial_documents', bad)
        expect(res.status).toBe(422)
      }
      const big = new Uint8Array(MAX_UPLOAD_BYTES + 1)
      big.set(PDF_2_PAGES)
      const tooBig = await upload(id, 'financial_documents', big)
      expect(tooBig.status).toBe(422)
      expect(((await tooBig.json()) as { error: string }).error).toMatch(/larger than 4 MB/)
      expect((await upload(id, 'not_on_the_checklist', PDF_2_PAGES)).status).toBe(400)
      expect(files.size).toBe(0)
      expect(await db.select().from(schema.applicationDocuments).where(eq(schema.applicationDocuments.applicationId, id))).toEqual([])
    })

    it("applicant B gets 'not found' for applicant A's application, documents and links", async () => {
      const { id, receipt } = await readyClaim()
      for (const b of ['SYN-0002', 'SYN-0003']) {
        expect((await handleGetApplication(await req(b, 'GET', `/api/v1/applications/${id}`), deps, id)).status).toBe(404)
        expect((await upload(id, 'financial_documents', PNG, b)).status).toBe(404)
        expect((await submit(id, { form: FORM_1_09_SELF, claimedAmount: '1' }, b)).status).toBe(404)
        expect((await handleSaveDraft(await req(b, 'PATCH', `/api/v1/applications/${id}`, { json: { form: {} } }), deps, id)).status).toBe(404)
        expect((await handleRemoveDocument(await req(b, 'DELETE', `/api/v1/applications/${id}/documents/${receipt}`), deps, id, receipt)).status).toBe(404)
        expect((await link(receipt, b)).status).toBe(404)
      }
      // Staff can't see a draft's documents either.
      expect((await link(receipt, 'SYN-0101')).status).toBe(404)
      // A malformed or unknown id is the same "not found".
      expect((await link('not-a-uuid', 'SYN-0001')).status).toBe(404)
      expect((await handleGetApplication(await req('SYN-0001', 'GET', '/api/v1/applications/x'), deps, 'x')).status).toBe(404)
    })

    it('Finance cannot get a link to a medical document', async () => {
      const { id, medical } = await readyClaim()
      expect((await submit(id, { form: FORM_1_09_SELF, claimedAmount: '80' })).status).toBe(200)
      const res = await link(medical, 'SYN-0301')
      expect(res.status).toBe(404)
      expect(logs.some((l) => l.event === 'document_link' && l.outcome === 'refused')).toBe(true)
    })

    it('a submitted application can no longer be changed', async () => {
      const { id, receipt } = await readyClaim()
      expect((await submit(id, { form: FORM_1_09_SELF, claimedAmount: '80' })).status).toBe(200)
      expect((await upload(id, 'financial_documents', PNG)).status).toBe(409)
      expect((await submit(id, { form: FORM_1_09_SELF, claimedAmount: '80' })).status).toBe(409)
      expect((await handleSaveDraft(await req('SYN-0001', 'PATCH', `/api/v1/applications/${id}`, { json: { form: {} } }), deps, id)).status).toBe(409)
      expect((await handleRemoveDocument(await req('SYN-0001', 'DELETE', `/api/v1/applications/${id}/documents/${receipt}`), deps, id, receipt)).status).toBe(409)
      expect((await events(id)).filter((e) => e.action === 'submit')).toHaveLength(1)
    })

    it('two submits at once: the row lock lets exactly one through', async () => {
      const { id } = await readyClaim()
      const p = (await loadPrincipal(db, (await appRow(id)).applicantUserId))!
      const results = await Promise.allSettled([
        submitApplication(db, p, id, { form: FORM_1_09_SELF, claimedAmount: '80' }, 'phone'),
        submitApplication(db, p, id, { form: FORM_1_09_SELF, claimedAmount: '80' }, 'phone'),
      ])
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
      expect(results.find((r) => r.status === 'rejected')).toMatchObject({ reason: { code: 'not_editable' } })
      expect((await events(id)).filter((e) => e.action === 'submit')).toHaveLength(1)
    })

    it('checks answers and the amount on the server', async () => {
      const { id } = await readyClaim()
      const tries: [unknown, number][] = [
        [{ form: FORM_1_09_SELF }, 400], // no amount
        [{ form: FORM_1_09_SELF, claimedAmount: '0' }, 400],
        [{ form: FORM_1_09_SELF, claimedAmount: '12.345' }, 400],
        [{ form: FORM_1_09_SELF, claimedAmount: 12 }, 400], // a number, not the typed text
        [{ form: { ...FORM_1_09_SELF, claim_form: '9_99' }, claimedAmount: '1' }, 400],
        [{ form: { ...FORM_1_09_SELF, entitlement: 'unlimited' }, claimedAmount: '1' }, 400],
        [{ form: { claim_form: '1_09' }, claimedAmount: '1' }, 400], // unanswered questions
        [{ form: FORM_1_09_SELF, claimedAmount: '1', approvedSen: 100 }, 400], // unknown keys refused
      ]
      for (const [body, status] of tries) expect((await submit(id, body)).status).toBe(status)
      expect((await appRow(id)).status).toBe('draft')
    })

    it('refuses closed and unknown services, signed-out callers, other roles and cross-site posts', async () => {
      expect((await handleCreateApplication(await req('SYN-0001', 'POST', '/api/v1/applications', { json: { serviceCode: 'c' } }), deps)).status).toBe(409)
      expect((await handleCreateApplication(await req('SYN-0001', 'POST', '/api/v1/applications', { json: { serviceCode: 'zz' } }), deps)).status).toBe(404)
      expect((await handleCreateApplication(await req(null, 'POST', '/api/v1/applications', { json: { serviceCode: 'a' } }), deps)).status).toBe(401)
      expect((await handleCreateApplication(await req('SYN-0401', 'POST', '/api/v1/applications', { json: { serviceCode: 'a' } }), deps)).status).toBe(403)
      expect((await handleCreateApplication(await req('SYN-0101', 'POST', '/api/v1/applications', { json: { serviceCode: 'a' } }), deps)).status).toBe(403)
      expect((await handleCreateApplication(await req('SYN-0001', 'POST', '/api/v1/applications', { json: { serviceCode: 'a' }, origin: 'https://evil.example' }), deps)).status).toBe(403)
    })

    it('limits uploads to 30 an hour per user', async () => {
      const id = await create()
      const now = new Date()
      const p = (await loadPrincipal(db, (await appRow(id)).applicantUserId))!
      for (let i = 0; i < LIMITS.uploadPerUser.limit; i++) await hitRateLimit(db, LIMITS.uploadPerUser, p.userId, now)
      const res = await upload(id, 'financial_documents', PNG)
      expect(res.status).toBe(429)
      expect(res.headers.get('retry-after')).toMatch(/^\d+$/)
    })

    it('answers "not available" when storage or HRMIS is down, without storing a row', async () => {
      const id = await create()
      const down: DocumentStore = {
        storeName: 'down',
        put: async () => {
          throw new DocumentStoreError('unavailable')
        },
        signedLink: async () => {
          throw new DocumentStoreError('unavailable')
        },
      }
      deps.store = down
      expect((await upload(id, 'financial_documents', PNG)).status).toBe(503)
      expect(await db.select().from(schema.applicationDocuments).where(eq(schema.applicationDocuments.applicationId, id))).toEqual([])
      deps.store = null
      expect((await upload(id, 'financial_documents', PNG)).status).toBe(503)
      dependantsSource.getDependants = async () => {
        throw new PersonnelSourceError('unavailable')
      }
      expect((await handleMyDependants(await req('SYN-0001', 'GET', '/api/v1/me/dependants'), deps)).status).toBe(503)
    })

    it('refuses an upload without Content-Length, a save without the form, and more than the per-item cap', async () => {
      const id = await create()
      const fd = new FormData()
      fd.set('docType', 'financial_documents')
      fd.set('file', new Blob([new Uint8Array(PNG)]), 'x.png')
      expect((await handleUpload(await req('SYN-0001', 'POST', `/api/v1/applications/${id}/documents`, { body: fd, noLength: true }), deps, id)).status).toBe(411)
      expect((await handleSaveDraft(await req('SYN-0001', 'PATCH', `/api/v1/applications/${id}`, { json: { claimedAmount: '5' } }), deps, id)).status).toBe(400)
      for (let i = 0; i < MAX_DOCUMENTS_PER_ITEM; i++) await uploadOk(id, 'financial_documents', PNG)
      const over = await upload(id, 'financial_documents', PNG)
      expect(over.status).toBe(400)
      expect(((await over.json()) as { error: string }).error).toMatch(/Up to 10 files per checklist item/)
    })

    it('limits open drafts per applicant', async () => {
      for (let i = 0; i < MAX_OPEN_DRAFTS; i++) await create()
      const res = await handleCreateApplication(await req('SYN-0001', 'POST', '/api/v1/applications', { json: { serviceCode: 'a' } }), deps)
      expect(res.status).toBe(400)
      expect(((await res.json()) as { error: string }).error).toMatch(/already have 10 drafts/)
    })

    it('tightens a document to medical at submit when the pinned rules reclassify its item', async () => {
      const { id, receipt } = await readyClaim()
      // A newer version, in force today, makes receipts medical; the first submit pins it.
      const [svcA] = await db.select().from(schema.services).where(eq(schema.services.code, 'a'))
      const reclassified = MEDICAL_RULES_V1.checklist.map((i) => (i.key === 'financial_documents' ? { ...i, sensitivity: 'medical' as const } : i))
      const { publishRuleVersion, malaysiaDate } = await import('~/server/rules')
      const v2 = await publishRuleVersion(db, 'a', { ...MEDICAL_RULES_V1, checklist: reclassified, effectiveFrom: malaysiaDate(), changeReason: 'Synthetic test: receipts are medical' }, { publishedBy: null })
      expect(v2.serviceId).toBe(svcA!.id)
      expect((await submit(id, { form: FORM_1_09_SELF, claimedAmount: '80' })).status).toBe(200)
      expect((await appRow(id)).ruleVersionId).toBe(v2.id)
      const [doc] = await db.select().from(schema.applicationDocuments).where(eq(schema.applicationDocuments.id, receipt))
      expect(doc!.sensitivity).toBe('medical')
      expect((await link(receipt, 'SYN-0301')).status).toBe(404)
      expect((await link(receipt, 'SYN-0101')).status).toBe(200)
    })

    it('a stored document record cannot be rewritten, un-removed or loosened, even by the table owner', async () => {
      const { receipt, medical } = await readyClaim()
      const refused = async (q: Promise<unknown>, why: RegExp) => {
        const e = await q.then(() => null, (err: unknown) => err as Error & { cause?: Error })
        expect(String(e?.cause?.message ?? e?.message)).toMatch(why)
      }
      await refused(db.update(schema.applicationDocuments).set({ storageKey: 'applications/elsewhere.pdf' }).where(eq(schema.applicationDocuments.id, receipt)), /cannot be changed/)
      await refused(db.update(schema.applicationDocuments).set({ sensitivity: 'normal' }).where(eq(schema.applicationDocuments.id, medical)), /only be tightened/)
      await db.update(schema.applicationDocuments).set({ removedAt: new Date() }).where(eq(schema.applicationDocuments.id, receipt))
      await refused(db.update(schema.applicationDocuments).set({ removedAt: null }).where(eq(schema.applicationDocuments.id, receipt)), /stays removed/)
    })

    it('the app role cannot delete documents or change audit events', async () => {
      const { id } = await readyClaim()
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        await client.query('SET LOCAL ROLE eharmony_app')
        await expect(client.query('DELETE FROM application_documents WHERE application_id = $1', [id])).rejects.toThrow(/permission denied/)
        await client.query('ROLLBACK')
      } finally {
        client.release()
      }
      const [{ n }] = (await db.execute(sql`SELECT count(*)::int AS n FROM application_documents WHERE application_id = ${id}`)).rows as [{ n: number }]
      expect(n).toBe(3)
      expect(await db.select().from(schema.workflowEvents).where(and(eq(schema.workflowEvents.applicationId, id), eq(schema.workflowEvents.action, 'create')))).toHaveLength(1)
    })
  })
})
