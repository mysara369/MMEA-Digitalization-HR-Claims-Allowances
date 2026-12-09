// Ticket 17: Finance print documents, the Kew.8 (ARCHITECTURE §3 Application
// review, §4 finance-documents route, §5 `document_templates`,
// `generate_document`, `document_ref`; design: docs/finance-documents-kew8.md).
//
// Done-check:
// - Main path: an approved medical claim at the Finance step prints a Kew.8
//   with the officer, the change, the approved amount, the HR attestation and
//   the enclosures Finance may see, and writes one `generate_document` event
//   whose hash matches the bytes returned.
// - Failure path: the applicant, a role or RC out of scope, a claim not yet
//   approved, a rule version without a Kew.8 and an unknown template are all
//   refused, with no audit event; no medical report or salary is printed; the
//   audit event and the template can't be edited.
//
// Tickets 6–9 aren't built yet, so the test writes the applications and
// their events directly, as those tickets will. Synthetic data only.
import { randomBytes } from 'node:crypto'
import { inflateSync } from 'node:zlib'
import { and, eq } from 'drizzle-orm'
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import * as schema from '~/db/schema'
import { seed } from '~/db/seed'
import { KEW8_TEMPLATE_V1, kew8Allowance, MEDICAL_RULES_V2, publishMedicalKew8 } from '~/db/seed-finance-documents'
import { MEDICAL_RULES_V1 } from '~/db/seed-rules'
import type { AuthDeps } from '~/server/auth/handlers'
import { createSessionToken } from '~/server/auth/session'
import { handleFinanceDocument } from '~/server/finance-documents/handler'
import { pdfSafe } from '~/server/finance-documents/layouts'
import { applicationReference, reachedStatus, renderTemplate } from '~/server/finance-documents/service'
import { formatSen, type PrintContext } from '~/server/finance-documents/sources'
import { templateInput, type TemplateRow } from '~/server/finance-documents/templates'
import { ruleVersionInput } from '~/server/rules'
import { dropTestDatabase } from './helpers/drop-test-database'

const SECRET = 'synthetic-session-secret-0123456789abcdef'
const ORIGIN = 'https://eharmony.test.local'

/** The text drawn on every page of a pdf-lib PDF: inflate each stream and decode its hex strings. */
function pdfText(bytes: Uint8Array): string {
  const buf = Buffer.from(bytes)
  const out: string[] = []
  let at = 0
  for (;;) {
    const start = buf.indexOf('stream\n', at)
    if (start < 0) break
    const end = buf.indexOf('\nendstream', start)
    if (end < 0) break
    let body: Buffer
    try {
      body = inflateSync(buf.subarray(start + 7, end))
    } catch {
      body = buf.subarray(start + 7, end)
    }
    for (const m of body.toString('latin1').matchAll(/<([0-9A-Fa-f]+)> Tj/g)) out.push(Buffer.from(m[1]!, 'hex').toString('latin1'))
    at = end + '\nendstream'.length
  }
  return out.join('\n')
}

const KEW8_ROW: TemplateRow = {
  ...templateInput.parse(KEW8_TEMPLATE_V1),
  id: '00000000-0000-4000-8000-000000000001',
  version: 1,
  publishedAt: new Date('2026-12-09T00:00:00Z'),
}

const CTX: PrintContext = {
  reference: 'APP-1A2B3C4D',
  approvedSen: 123456,
  approvalDate: '2026-12-08',
  officer: { fullName: 'Pegawai Ujian A', post: 'Synthetic boat crew', grade: 'SYN-G1' },
  financeOffice: { state: 'Synthetic State RC20', town: 'Synthetic Town RC20', treasuryAddress: 'Synthetic JANM Accounting Office for RC20' },
  changeLabel: 'Elaun-elaun: Bantuan Pakaian Panas (bayaran sekali)',
  verifications: [{ name: 'Penyemak Ujian', serviceNo: 'SYN-0101', rcCode: 'RC20', at: new Date('2026-12-07T02:00:00Z') }],
  enclosures: [],
  printedAt: new Date('2026-12-09T03:00:00Z'),
  printId: '11111111-2222-4333-8444-555555555555',
}

describe('ticket 17: Kew.8 rendering and configuration (pure)', () => {
  it('formats whole sen as ringgit without floating point', () => {
    expect(formatSen(0)).toBe('RM0.00')
    expect(formatSen(5)).toBe('RM0.05')
    expect(formatSen(123456)).toBe('RM1,234.56')
    expect(formatSen(100000000)).toBe('RM1,000,000.00')
    expect(() => formatSen(1.5)).toThrow()
    expect(() => formatSen(-1)).toThrow()
  })

  it('prints only once the application has reached the configured status', () => {
    expect(reachedStatus('sent_to_finance', 'sent_to_finance')).toBe(true)
    expect(reachedStatus('completed', 'sent_to_finance')).toBe(true)
    expect(reachedStatus('pending_approval', 'sent_to_finance')).toBe(false)
    for (const s of ['draft', 'returned', 'rejected'] as const) expect(reachedStatus(s, 'pending_approval')).toBe(false)
  })

  it('draws the Kew.8 front page: officer, change, amount, attestation, and HRMIS-only boxes left blank', async () => {
    const pdf = await renderTemplate(KEW8_ROW, CTX)
    expect(Buffer.from(pdf.subarray(0, 5)).toString()).toBe('%PDF-')
    const text = pdfText(pdf)
    for (const s of [
      '(Kew. B.-P.a. 16/6)',
      'PENYATA PERUBAHAN MENGENAI PENDAPATAN SESEORANG PEGAWAI',
      'Synthetic JANM Accounting Office for RC20',
      'Pegawai Ujian A',
      'Synthetic boat crew, Gred SYN-G1',
      'Elaun-elaun: Bantuan Pakaian',
      '08/12/2026',
      'RM1,234.56',
      'APP-1A2B3C4D',
      '[Isi dari HRMIS]',
      'Disemak dan disahkan oleh (eHARMONY)',
      'Penyemak Ujian (SYN-0101), Penyemak HR, RC20, 07/12/2026 10:00',
      'Bukan tandatangan digital',
      'Tandatangan Ketua Jabatan',
      'cetakan 11111111-2222-4333-8444-555555555555',
    ])
      expect(text).toContain(s)
    // No enclosure page when nothing goes with it.
    expect(text).not.toContain('Lampiran kepada')
  })

  it('gives the same bytes for the same inputs, so a print can be traced by its hash', async () => {
    expect(Buffer.from(await renderTemplate(KEW8_ROW, CTX)).equals(Buffer.from(await renderTemplate(KEW8_ROW, CTX)))).toBe(true)
    expect(Buffer.from(await renderTemplate(KEW8_ROW, { ...CTX, printId: 'another' })).equals(Buffer.from(await renderTemplate(KEW8_ROW, CTX)))).toBe(false)
  })

  it('replaces characters the PDF fonts cannot draw instead of failing', () => {
    expect(pdfSafe('Ali\nbin Abu ✓')).toBe('Ali bin Abu ?')
  })

  it('refuses a template that reads an unknown source, draws an unknown slot, or misuses fixed text', () => {
    const bad = (fields: unknown[]) => templateInput.safeParse({ ...KEW8_TEMPLATE_V1, fields }).success
    expect(bad([{ slot: 'officer.name', source: 'ref.full_name' }])).toBe(true)
    expect(bad([{ slot: 'officer.name', source: 'ref.salary' }])).toBe(false)
    expect(bad([{ slot: 'officer.salary', source: 'ref.full_name' }])).toBe(false)
    expect(bad([{ slot: 'officer.name', source: 'const' }])).toBe(false)
    expect(bad([{ slot: 'officer.name', source: 'ref.full_name', value: 'x' }])).toBe(false)
    expect(bad([{ slot: 'officer.name', source: 'ref.full_name' }, { slot: 'officer.name', source: 'ref.full_name' }])).toBe(false)
  })

  it('refuses a rule version whose Finance pack lists an item not on the checklist', () => {
    expect(ruleVersionInput.safeParse(MEDICAL_RULES_V2).success).toBe(true)
    const wrong = { ...MEDICAL_RULES_V2, financeDocuments: [{ ...MEDICAL_RULES_V2.financeDocuments![0]!, attach: ['no_such_item'] }] }
    expect(ruleVersionInput.safeParse(wrong).success).toBe(false)
    // The allowance entry ticket 15 uses is valid as it is.
    expect(ruleVersionInput.safeParse({ ...MEDICAL_RULES_V1, financeDocuments: [kew8Allowance('Elaun-elaun: Bantuan Pakaian Panas')] }).success).toBe(true)
  })
})

const baseDbUrl = process.env.TEST_DATABASE_URL
if (!baseDbUrl && process.env.CI) throw new Error('TEST_DATABASE_URL must be set in CI: the Kew.8 route must be tested')

describe.skipIf(!baseDbUrl)('ticket 17: printing a Kew.8 on Postgres', () => {
  const dbName = `eharmony_t17_${randomBytes(4).toString('hex')}`
  let admin: pg.Client
  let pool: pg.Pool
  let db: NodePgDatabase<typeof schema>
  let deps: AuthDeps
  const now = new Date('2026-12-09T03:00:00Z')

  const user = async (serviceNo: string) => (await db.select().from(schema.users).where(eq(schema.users.serviceNo, serviceNo)))[0]!.id
  const rc = async (code: string) => (await db.select().from(schema.responsibilityCentres).where(eq(schema.responsibilityCentres.code, code)))[0]!.id
  const cookie = async (serviceNo: string) => `__Host-eh_session=${createSessionToken(await user(serviceNo), SECRET, now)}`
  const print = async (appId: string, as: string | null, template = 'kew8', headers: Record<string, string> = {}) =>
    handleFinanceDocument(
      new Request(`${ORIGIN}/api/v1/applications/${appId}/finance-documents/${template}`, { headers: { ...(as ? { cookie: await cookie(as) } : {}), ...headers } }),
      deps,
      { id: appId, templateCode: template },
    )
  const printEvents = (appId: string) =>
    db.select().from(schema.workflowEvents).where(and(eq(schema.workflowEvents.applicationId, appId), eq(schema.workflowEvents.action, 'generate_document')))

  /** Writes a medical claim and its trail as tickets 6–8 will. */
  async function medicalClaim(opts: { applicant: string; status: 'pending_approval' | 'sent_to_finance'; version: number }) {
    const [svc] = await db.select().from(schema.services).where(eq(schema.services.code, 'a'))
    const [rule] = await db
      .select()
      .from(schema.serviceRuleVersions)
      .where(and(eq(schema.serviceRuleVersions.serviceId, svc!.id), eq(schema.serviceRuleVersions.version, opts.version)))
    const applicant = await user(opts.applicant)
    const approved = opts.status === 'sent_to_finance'
    const [app] = await db
      .insert(schema.applications)
      .values({
        applicantUserId: applicant,
        rcId: await rc('RC20'),
        serviceId: svc!.id,
        ruleVersionId: rule!.id,
        status: opts.status,
        currentStep: approved ? 4 : 3,
        claimedSen: 150000,
        approvedSen: approved ? 120000 : null,
        submittedAt: new Date('2026-12-01T01:00:00Z'),
      })
      .returning()
    const ev = (actor: string, role: 'applicant' | 'verifier' | 'approver', action: 'submit' | 'verify' | 'approve', from: string, to: string, at: string) => ({
      applicationId: app!.id,
      actorUserId: actor,
      actorRole: role,
      action,
      fromStatus: from as 'draft',
      toStatus: to as 'submitted',
      createdAt: new Date(at),
    })
    const verifier = await user('SYN-0101')
    const events = [
      ev(applicant, 'applicant', 'submit', 'draft', 'submitted', '2026-12-01T01:00:00Z'),
      ev(verifier, 'verifier', 'verify', 'submitted', 'under_verification', '2026-12-02T01:00:00Z'),
      ev(verifier, 'verifier', 'verify', 'under_verification', 'pending_approval', '2026-12-03T01:00:00Z'),
    ]
    if (approved) events.push(ev(await user('SYN-0201'), 'approver', 'approve', 'pending_approval', 'sent_to_finance', '2026-12-04T01:00:00Z'))
    await db.insert(schema.workflowEvents).values(events)
    const doc = (docType: string, sensitivity: 'normal' | 'medical', n: number) => ({
      applicationId: app!.id,
      storageKey: `synthetic/${app!.id}/${docType}`,
      docType,
      sensitivity,
      mimeType: 'application/pdf',
      sizeBytes: 1000 + n,
      sha256: String(n).repeat(64).slice(0, 64),
      pageCount: n,
      uploadedBy: applicant,
      createdAt: new Date(`2026-12-01T0${n}:00:00Z`),
    })
    await db.insert(schema.applicationDocuments).values([
      doc('form_2_09', 'normal', 1),
      doc('financial_documents', 'normal', 2),
      doc('clinical_report', 'medical', 3),
      doc('patient_ic', 'normal', 4),
    ])
    return app!
  }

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
    await publishMedicalKew8(db)
    // A verifier in another RC, for the scope test.
    await db.insert(schema.roleAssignments).values({ userId: await user('SYN-0003'), role: 'verifier', rcId: await rc('RC05'), serviceId: null })
    deps = { db, provider: null, secret: SECRET, secure: true, now: () => now }
  })

  afterAll(async () => {
    await pool?.end()
    if (admin) {
      await dropTestDatabase(admin, dbName)
      await admin.end()
    }
  })

  describe('main path', () => {
    it('Finance prints the Kew.8 for an approved medical claim, with the Finance pack list and one audit event', async () => {
      const app = await medicalClaim({ applicant: 'SYN-0001', status: 'sent_to_finance', version: 2 })
      const res = await print(app.id, 'SYN-0301')
      expect(res.status).toBe(200)
      expect(res.headers.get('content-type')).toBe('application/pdf')
      expect(res.headers.get('cache-control')).toBe('no-store')
      expect(res.headers.get('content-disposition')).toBe(`attachment; filename="kew8-${applicationReference(app.id)}.pdf"`)
      const pdf = new Uint8Array(await res.arrayBuffer())
      const text = pdfText(pdf)
      for (const s of [
        'Pegawai Ujian A',
        'Synthetic boat crew, Gred SYN-G1',
        'Synthetic JANM Accounting Office for RC20',
        'Bayaran balik perbelanjaan perubatan',
        '04/12/2026',
        'RM1,200.00',
        applicationReference(app.id),
        'Penyemak Ujian (SYN-0101)',
        '[Isi dari HRMIS]',
        'Lampiran kepada Kew. B.-P.a. 16/6',
        'Borang Perubatan 2/09',
        'Financial documents',
      ])
        expect(text).toContain(s)
      // Medical reports and items not listed for Finance stay out.
      expect(text).not.toContain('Clinical report')
      expect(text).not.toContain('identity card')

      const events = await printEvents(app.id)
      expect(events).toHaveLength(1)
      const e = events[0]!
      expect(e).toMatchObject({ actorRole: 'finance', fromStatus: 'sent_to_finance', toStatus: 'sent_to_finance', channel: 'desktop' })
      const { createHash } = await import('node:crypto')
      expect(e.documentRef).toContain(`sha256:${createHash('sha256').update(pdf).digest('hex')}`)
      expect(e.documentRef).toMatch(/^kew8@v1 print:[0-9a-f-]{36} sha256:[0-9a-f]{64} docs:/)
      const enclosedIds = e.documentRef!.split('docs:')[1]!.split(',')
      const docs = await db.select().from(schema.applicationDocuments).where(eq(schema.applicationDocuments.applicationId, app.id))
      expect(enclosedIds.map((id) => docs.find((d) => d.id === id)!.docType).sort()).toEqual(['financial_documents', 'form_2_09'])
      expect(text).toContain(`cetakan ${e.documentRef!.split(' ')[1]!.slice(6)}`)

      // The application itself is unchanged.
      const [after] = await db.select().from(schema.applications).where(eq(schema.applications.id, app.id))
      expect(after!.status).toBe('sent_to_finance')
    })

    it('the HR verifier in the RC prints it too, from a phone; each reprint is its own audit event', async () => {
      const app = await medicalClaim({ applicant: 'SYN-0002', status: 'sent_to_finance', version: 2 })
      expect((await print(app.id, 'SYN-0101', 'kew8', { 'sec-ch-ua-mobile': '?1' })).status).toBe(200)
      expect((await print(app.id, 'SYN-0101')).status).toBe(200)
      const events = await printEvents(app.id)
      expect(events.map((e) => [e.actorRole, e.channel])).toEqual([
        ['verifier', 'phone'],
        ['verifier', 'desktop'],
      ])
      expect(new Set(events.map((e) => e.documentRef)).size).toBe(2)
    })

    it('publishing the medical Kew.8 rule twice adds one version only', async () => {
      await publishMedicalKew8(db)
      const [svc] = await db.select().from(schema.services).where(eq(schema.services.code, 'a'))
      expect(await db.$count(schema.serviceRuleVersions, eq(schema.serviceRuleVersions.serviceId, svc!.id))).toBe(2)
      expect(await db.$count(schema.documentTemplates)).toBe(1)
    })
  })

  describe('failure path', () => {
    it('refuses everyone who may not print it, and writes no audit event', async () => {
      const app = await medicalClaim({ applicant: 'SYN-0001', status: 'sent_to_finance', version: 2 })
      expect((await print(app.id, null)).status).toBe(401)
      expect((await print(app.id, 'SYN-0001')).status).toBe(403) // the applicant
      expect((await print(app.id, 'SYN-0002')).status).toBe(403) // another applicant
      expect((await print(app.id, 'SYN-0401')).status).toBe(403) // management
      expect((await print(app.id, 'SYN-0003')).status).toBe(404) // a verifier in another RC
      expect((await print(app.id, 'SYN-0201')).status).toBe(404) // approver: not a printing role for this rule
      expect((await print(app.id, 'SYN-0301', 'kew9')).status).toBe(404)
      expect((await print('not-a-uuid', 'SYN-0301')).status).toBe(404)
      expect((await print('6f1c1e9a-2b7d-4c3e-9f10-1a2b3c4d5e6f', 'SYN-0301')).status).toBe(404)
      expect(await printEvents(app.id)).toHaveLength(0)
    })

    it('an HR verifier cannot print for their own claim', async () => {
      const app = await medicalClaim({ applicant: 'SYN-0101', status: 'sent_to_finance', version: 2 })
      expect((await print(app.id, 'SYN-0101')).status).toBe(404)
      expect((await print(app.id, 'SYN-0301')).status).toBe(200)
    })

    it('refuses a claim that is not yet approved and sent to Finance', async () => {
      const app = await medicalClaim({ applicant: 'SYN-0002', status: 'pending_approval', version: 2 })
      const res = await print(app.id, 'SYN-0301')
      expect(res.status).toBe(409)
      expect(await printEvents(app.id)).toHaveLength(0)
    })

    it('a claim pinned to a rule version without the Kew.8 has nothing to print', async () => {
      const app = await medicalClaim({ applicant: 'SYN-0002', status: 'sent_to_finance', version: 1 })
      expect((await print(app.id, 'SYN-0301')).status).toBe(404)
    })

    it('the print event is append-only and must carry its document reference', async () => {
      const app = await medicalClaim({ applicant: 'SYN-0002', status: 'sent_to_finance', version: 2 })
      expect((await print(app.id, 'SYN-0301')).status).toBe(200)
      const [e] = await printEvents(app.id)
      await expect(db.update(schema.workflowEvents).set({ documentRef: 'forged' }).where(eq(schema.workflowEvents.id, e!.id))).rejects.toThrow()
      await expect(db.delete(schema.workflowEvents).where(eq(schema.workflowEvents.id, e!.id))).rejects.toThrow()
      const base = { applicationId: app.id, actorUserId: await user('SYN-0301'), actorRole: 'finance' as const, action: 'generate_document' as const }
      await expect(db.insert(schema.workflowEvents).values({ ...base, fromStatus: 'sent_to_finance', toStatus: 'sent_to_finance' })).rejects.toThrow()
      await expect(
        db.insert(schema.workflowEvents).values({ ...base, fromStatus: 'sent_to_finance', toStatus: 'completed', documentRef: 'kew8@v1' }),
      ).rejects.toThrow()
      await expect(
        db.insert(schema.workflowEvents).values({ ...base, action: 'verify', fromStatus: 'submitted', toStatus: 'under_verification', documentRef: 'kew8@v1' }),
      ).rejects.toThrow()
    })

    it('a published template is read-only for every role, the owner included', async () => {
      const refused = (q: Promise<unknown>) => q.then(() => 'allowed', (e: { cause?: { message?: string } }) => e.cause?.message ?? '')
      expect(await refused(db.update(schema.documentTemplates).set({ title: 'Edited' }))).toMatch(/read-only/)
      expect(await refused(db.delete(schema.documentTemplates))).toMatch(/read-only/)
      expect(await refused(db.execute('TRUNCATE document_templates'))).toMatch(/read-only/)
    })
  })
})
