// Ticket 2: mock HRMIS and personnel adapter (ARCHITECTURE §2).
// The adapter talks to the mock over real HTTP (a local server on a random
// port runs the same handler as the /mock-hrmis/v1 route). The personnel_ref
// refresh runs against a real, throwaway Postgres, like ticket 1.
import { randomBytes } from 'node:crypto'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createPersonnelSource, hrmisBaseUrl } from '~/adapters/personnel'
import { MockHrmisAdapter } from '~/adapters/personnel/mock-hrmis-adapter'
import { PersonnelSourceError, type PersonnelSource } from '~/adapters/personnel/personnel-source'
import * as schema from '~/db/schema'
import { seed, SYNTHETIC_USERS, syntheticRcs } from '~/db/seed'
import { mockHrmisConfig } from '~/mock-hrmis/config'
import { MOCK_HEADCOUNT, mockHrmisData } from '~/mock-hrmis/dataset'
import { handleMockHrmisRequest, type MockHrmisConfig } from '~/mock-hrmis/handler'
import { refreshPersonnelRef } from '~/server/personnel-sync'
import { dropTestDatabase } from './helpers/drop-test-database'

const KEY = 'synthetic-test-key-0123456789abcdef0123'

/** Serves the mock HRMIS handler over real HTTP on a random local port. */
async function startMock(config: MockHrmisConfig): Promise<{ server: Server; baseUrl: string }> {
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const request = new Request(`http://localhost${req.url}`, {
      method: req.method,
      headers: req.headers as Record<string, string>,
      body: req.method === 'GET' || req.method === 'HEAD' ? undefined : Buffer.concat(chunks),
    })
    const response = await handleMockHrmisRequest(request, config)
    res.writeHead(response.status, Object.fromEntries(response.headers))
    res.end(Buffer.from(await response.arrayBuffer()))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return { server, baseUrl: `http://127.0.0.1:${port}/mock-hrmis/v1` }
}

const close = (s: Server) => new Promise<void>((resolve) => s.close(() => resolve()))

describe('ticket 2: mock HRMIS data', () => {
  it('holds 5,600 synthetic personnel across the 34 RCs, every one SYN-', () => {
    const data = mockHrmisData()
    expect(data.officers.size).toBe(MOCK_HEADCOUNT)
    expect(data.byRc.size).toBe(34)
    for (const rc of syntheticRcs()) expect(data.byRc.get(rc.code)!.length).toBeGreaterThan(0)
    for (const o of data.officers.values()) expect(o.serviceNo).toMatch(/^SYN-/)
    for (const deps of data.dependants.values()) for (const d of deps) expect(d.dependantId).toMatch(/^SYN-D-/)
  })

  it('the seeded test users exist in HRMIS with the same details', () => {
    const data = mockHrmisData()
    for (const u of SYNTHETIC_USERS) {
      expect(data.officers.get(u.serviceNo)).toEqual({ serviceNo: u.serviceNo, fullName: u.fullName, rcCode: u.rc, grade: u.grade, post: u.post })
    }
  })
})

describe('ticket 2: personnel adapter over HTTP', () => {
  let server: Server
  let source: PersonnelSource

  beforeAll(async () => {
    const mock = await startMock({ apiKey: KEY, requireKey: true })
    server = mock.server
    source = new MockHrmisAdapter({ baseUrl: mock.baseUrl, apiKey: KEY })
  })
  afterAll(() => close(server))

  it('main path: getByServiceNo returns a synthetic officer', async () => {
    expect(await source.getByServiceNo('SYN-0001')).toEqual({
      serviceNo: 'SYN-0001',
      fullName: 'Pegawai Ujian A',
      rcCode: 'RC20',
      grade: 'SYN-G1',
      post: 'Synthetic boat crew',
    })
  })

  it('listByRc follows pages and returns everyone in the RC', async () => {
    const hq = await source.listByRc('RC01')
    expect(hq).toHaveLength(mockHrmisData().byRc.get('RC01')!.length)
    expect(hq!.length).toBeGreaterThan(200) // more than one page
    expect(new Set(hq!.map((p) => p.serviceNo)).size).toBe(hq!.length)
    expect(hq!.every((p) => p.rcCode === 'RC01')).toBe(true)
  })

  it('getDependants reads the family record on demand', async () => {
    const deps = await source.getDependants('SYN-0001')
    expect(deps).toHaveLength(3)
    expect(deps!.map((d) => d.relationship)).toEqual(['spouse', 'child', 'child'])
    expect(await source.getDependants('SYN-0002')).toEqual([])
  })

  it('failure path: an unknown service number, RC or family record is not found', async () => {
    expect(await source.getByServiceNo('SYN-9999999')).toBeNull()
    expect(await source.getDependants('SYN-9999999')).toBeNull()
    expect(await source.listByRc('RC99')).toBeNull()
    // A non-synthetic number is simply not in the mock.
    expect(await source.getByServiceNo('123456')).toBeNull()
  })

  it('failure path: a wrong or missing key is refused, and the error carries no body', async () => {
    const noKey = new MockHrmisAdapter({ baseUrl: hrmisUrl(server) })
    await expect(noKey.getByServiceNo('SYN-0001')).rejects.toMatchObject({ name: 'PersonnelSourceError', reason: 'unauthorized' })
    const wrong = new MockHrmisAdapter({ baseUrl: hrmisUrl(server), apiKey: 'x'.repeat(KEY.length) })
    await expect(wrong.getByServiceNo('SYN-0001')).rejects.toBeInstanceOf(PersonnelSourceError)
  })

  it('failure path: the mock API refuses every write method with 405', async () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const res = await fetch(`${hrmisUrl(server)}/personnel/SYN-0001`, {
        method,
        headers: { authorization: `Bearer ${KEY}`, 'content-type': 'application/json' },
        body: method === 'DELETE' ? undefined : JSON.stringify({ fullName: 'Changed' }),
      })
      expect(res.status, method).toBe(405)
      expect(res.headers.get('allow')).toBe('GET')
    }
    expect(mockHrmisData().officers.get('SYN-0001')!.fullName).toBe('Pegawai Ujian A')
  })

  it('failure path: the adapter interface has no write method', () => {
    const methods = Object.getOwnPropertyNames(MockHrmisAdapter.prototype).filter((m) => m !== 'constructor')
    expect(methods.sort()).toEqual(['getByServiceNo', 'getDependants', 'listByRc'])
  })
})

function hrmisUrl(server: Server): string {
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/mock-hrmis/v1`
}

describe('ticket 2: adapter error handling (no network)', () => {
  const fakeFetch = (status: number, body: unknown): typeof fetch => async () => Response.json(body, { status })

  it('HRMIS down: unavailable, without leaking anything', async () => {
    const down = new MockHrmisAdapter({ baseUrl: 'http://127.0.0.1:1/mock-hrmis/v1', timeoutMs: 500 })
    await expect(down.getByServiceNo('SYN-0001')).rejects.toMatchObject({ reason: 'unavailable' })
    const err = await new MockHrmisAdapter({ baseUrl: 'http://x', fetch: fakeFetch(500, { fullName: 'Pegawai Ujian A' }) }).getByServiceNo('SYN-0001').catch((e: Error) => e)
    expect(String(err)).not.toContain('Pegawai')
  })

  it('a malformed or mismatched record is refused', async () => {
    await expect(new MockHrmisAdapter({ baseUrl: 'http://x', fetch: fakeFetch(200, { serviceNo: 'SYN-0001' }) }).getByServiceNo('SYN-0001')).rejects.toMatchObject({ reason: 'bad_response' })
    const other = { serviceNo: 'SYN-0002', fullName: 'Pegawai Ujian B', rcCode: 'RC20', grade: null, post: null }
    await expect(new MockHrmisAdapter({ baseUrl: 'http://x', fetch: fakeFetch(200, other) }).getByServiceNo('SYN-0001')).rejects.toMatchObject({ reason: 'bad_response' })
  })

  it('the adapter only ever sends GET', async () => {
    const methods: string[] = []
    const spy: typeof fetch = async (_url, init) => {
      methods.push(init?.method ?? 'GET')
      return Response.json({ error: 'not_found' }, { status: 404 })
    }
    const a = new MockHrmisAdapter({ baseUrl: 'http://x', fetch: spy })
    await a.getByServiceNo('SYN-0001')
    await a.listByRc('RC01')
    await a.getDependants('SYN-0001')
    expect(methods).toEqual(['GET', 'GET', 'GET'])
  })
})

describe('ticket 2: configuration', () => {
  it('defaults to this deployment’s own mock, and HRMIS_BASE_URL swaps it', () => {
    expect(hrmisBaseUrl({})).toBe('http://localhost:3000/mock-hrmis/v1')
    expect(hrmisBaseUrl({ VERCEL_URL: 'eharmony-abc.vercel.app' })).toBe('https://eharmony-abc.vercel.app/mock-hrmis/v1')
    expect(hrmisBaseUrl({ HRMIS_BASE_URL: 'https://hrmis.example.invalid/api', VERCEL_URL: 'x' })).toBe('https://hrmis.example.invalid/api')
    expect(createPersonnelSource({}).sourceName).toBe('mock-hrmis')
  })

  it('on Vercel the mock serves nothing until a key is set', async () => {
    expect(mockHrmisConfig({ VERCEL_ENV: 'production' })).toEqual({ apiKey: undefined, requireKey: true })
    expect(mockHrmisConfig({ VERCEL_ENV: 'preview' }).requireKey).toBe(true)
    expect(mockHrmisConfig({}).requireKey).toBe(false)
    const res = await handleMockHrmisRequest(new Request('http://x/mock-hrmis/v1/personnel/SYN-0001'), { requireKey: true })
    expect(res.status).toBe(503)
    expect(await res.text()).not.toContain('Pegawai')
  })

  it('a short HRMIS_API_KEY is refused', () => {
    expect(() => hrmisBaseUrl({ HRMIS_API_KEY: 'short' })).toThrow(/32/)
  })
})

describe('ticket 2: nothing but the refresh writes personnel_ref', () => {
  /** Every .ts/.tsx file under src. */
  function sourceFiles(dir = 'src'): string[] {
    return readdirSync(dir).flatMap((name) => {
      const p = join(dir, name)
      if (statSync(p).isDirectory()) return name === 'migrations' ? [] : sourceFiles(p)
      return /\.tsx?$/.test(name) ? [p] : []
    })
  }
  const ALLOWED = new Set([join('src', 'server', 'personnel-sync.ts'), join('src', 'db', 'seed.ts')])

  it('failure path: no other file inserts, updates or deletes personnel_ref', () => {
    const writes = /\.(insert|update|delete)\(\s*(schema\.)?personnelRef\b|(insert\s+into|update|delete\s+from)\s+"?personnel_ref\b/i
    const offenders = sourceFiles().filter((f) => !ALLOWED.has(f) && writes.test(readFileSync(f, 'utf8')))
    expect(offenders).toEqual([])
  })

  it('failure path: no route imports the refresh', () => {
    const offenders = sourceFiles(join('src', 'routes')).filter((f) => /personnel-sync/.test(readFileSync(f, 'utf8')))
    expect(offenders).toEqual([])
  })
})

const baseUrl = process.env.TEST_DATABASE_URL
if (!baseUrl && process.env.CI) throw new Error('TEST_DATABASE_URL must be set in CI: the personnel_ref refresh must be tested')
const dbSuite = baseUrl ? describe : describe.skip

dbSuite('ticket 2: personnel_ref refresh (real Postgres)', () => {
  const dbName = `eharmony_t2_${randomBytes(4).toString('hex')}`
  let admin: pg.Client
  let pool: pg.Pool
  let db: NodePgDatabase<typeof schema>
  let server: Server
  let source: PersonnelSource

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
    await migrate(db, { migrationsFolder: 'src/db/migrations' })
    await seed(db)
    const mock = await startMock({ apiKey: KEY, requireKey: true })
    server = mock.server
    source = new MockHrmisAdapter({ baseUrl: mock.baseUrl, apiKey: KEY })
  })

  afterAll(async () => {
    await close(server)
    await pool?.end()
    if (admin) await dropTestDatabase(admin, dbName)
    await admin?.end()
  })

  it('main path: an officer fetched over HTTP lands in personnel_ref with source and synced_at', async () => {
    const at = new Date('2026-12-04T08:00:00Z')
    const r = await refreshPersonnelRef(db, source, 'SYN-1000', at)
    expect(r.status).toBe('refreshed')
    const [row] = await db.select().from(schema.personnelRef).where(eq(schema.personnelRef.serviceNo, 'SYN-1000'))
    expect(row).toMatchObject({ serviceNo: 'SYN-1000', fullName: 'Pegawai Sintetik 1000', source: 'mock-hrmis', syncedAt: at })
    const [rc] = await db.select().from(schema.responsibilityCentres).where(eq(schema.responsibilityCentres.id, row!.rcId))
    expect(rc!.code).toBe(mockHrmisData().officers.get('SYN-1000')!.rcCode)
  })

  it('a second refresh updates synced_at, never duplicates', async () => {
    const later = new Date('2026-12-05T08:00:00Z')
    await refreshPersonnelRef(db, source, 'SYN-1000', later)
    const rows = await db.select().from(schema.personnelRef).where(eq(schema.personnelRef.serviceNo, 'SYN-1000'))
    expect(rows).toHaveLength(1)
    expect(rows[0]!.syncedAt).toEqual(later)
  })

  it('failure path: an unknown service number is not found and writes nothing', async () => {
    const before = await db.$count(schema.personnelRef)
    expect(await refreshPersonnelRef(db, source, 'SYN-9999999')).toEqual({ status: 'not_found' })
    expect(await db.$count(schema.personnelRef)).toBe(before)
  })

  it('dependants are not stored: no table has a dependant column', async () => {
    const { rows } = await pool.query<{ table_name: string; column_name: string }>(
      `SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public' AND (column_name ILIKE '%dependant%' OR table_name ILIKE '%dependant%')`,
    )
    expect(rows).toEqual([])
  })
})
