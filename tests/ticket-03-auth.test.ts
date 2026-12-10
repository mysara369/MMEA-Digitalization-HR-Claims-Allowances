// Ticket 3: sign-in, roles and rate limits (ARCHITECTURE §3 Sign in, §5
// `users`, `role_assignments`, `rate_limit_bucket`, §7 Neon Auth).
// The handlers are the same functions the routes call. Database tests run on a
// throwaway Postgres, like tickets 1 and 2; Neon Auth is exercised over real
// HTTP against a local stand-in, and the sign-in flow uses the local test
// provider so no real identity service is needed. Synthetic data only.
import { randomBytes } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { eq, like } from 'drizzle-orm'
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import pg from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createIdentityProvider, IdentityProviderError, testAccountEmail, type IdentityProvider } from '~/adapters/identity'
import { LocalTestProvider, localSubject } from '~/adapters/identity/local-test-provider'
import { NeonAuthProvider } from '~/adapters/identity/neon-auth-provider'
import * as schema from '~/db/schema'
import { seed, SYNTHETIC_USERS } from '~/db/seed'
import { handleQueue } from '~/server/review-api'
import { HOME_BY_ROLE, PAGE_ROLES, ROLES } from '~/lib/pages'
import { authDepsFromEnv } from '~/server/auth/deps'
import { authenticate, handleMe, handleSignIn, handleSignOut, MESSAGES, pageAccess, type AuthDeps } from '~/server/auth/handlers'
import { hasRole, homePath, type Principal } from '~/server/auth/principal'
import { createSessionToken, readSessionCookie, SESSION_TTL_SECONDS, sessionSetCookie, verifySessionToken } from '~/server/auth/session'
import { linkTestAccounts } from '~/server/auth/test-accounts'
import { hitRateLimit, LIMITS } from '~/server/rate-limit'

const SECRET = 'synthetic-session-secret-0123456789abcdef'
const PASSWORD = 'synthetic-test-password'
const ORIGIN = 'https://eharmony.test.local'
const UUID = '6f1c1e9a-2b7d-4c3e-9f10-1a2b3c4d5e6f'

/** The home page each seeded test account must land on. */
const EXPECTED_HOME: Record<string, string> = {
  'SYN-0001': '/applications',
  'SYN-0002': '/applications',
  'SYN-0003': '/applications',
  'SYN-0101': '/queue',
  'SYN-0102': '/queue',
  'SYN-0103': '/queue',
  'SYN-0201': '/queue',
  'SYN-0301': '/queue',
  'SYN-0401': '/dashboard',
  'SYN-0501': '/audit',
  'SYN-0601': '/admin',
}

let ipCounter = 0
/** A fresh client address per call unless one is given, so per-client limits only bite where a test wants them. */
function signInRequest(body: unknown, opts: { ip?: string; origin?: string | null; contentType?: string } = {}) {
  const headers: Record<string, string> = {
    'content-type': opts.contentType ?? 'application/json',
    'x-vercel-forwarded-for': opts.ip ?? `198.51.100.${++ipCounter % 250}`,
  }
  if (opts.origin !== null) headers.origin = opts.origin ?? ORIGIN
  return new Request(`${ORIGIN}/api/auth/sign-in`, { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) })
}

function apiRequest(path: string, cookie?: string) {
  return new Request(`${ORIGIN}${path}`, { headers: cookie ? { cookie } : {} })
}

/** `name=value` from a Set-Cookie header. */
const cookieOf = (res: Response) => res.headers.get('set-cookie')!.split(';')[0]!

function principal(roles: Principal['roles']): Principal {
  return { userId: UUID, serviceNo: 'SYN-9999', fullName: 'Synthetic', rcId: 20, roles }
}

describe('ticket 3: session cookie', () => {
  const now = new Date('2026-12-04T08:00:00Z')

  it('round-trips the user id and nothing else', () => {
    const token = createSessionToken(UUID, SECRET, now)
    expect(verifySessionToken(token, SECRET, now)).toBe(UUID)
    const payload = JSON.parse(Buffer.from(token.split('.')[0]!, 'base64url').toString())
    expect(Object.keys(payload).sort()).toEqual(['exp', 'iat', 'uid', 'v'])
  })

  it('refuses a tampered, re-signed, expired or malformed token', () => {
    const token = createSessionToken(UUID, SECRET, now)
    const [data, mac] = token.split('.') as [string, string]
    const forged = Buffer.from(JSON.stringify({ v: 1, uid: '00000000-0000-4000-8000-000000000000', iat: 0, exp: 9e9 })).toString('base64url')
    expect(verifySessionToken(`${forged}.${mac}`, SECRET, now)).toBeNull()
    expect(verifySessionToken(createSessionToken(UUID, 'another-secret-0123456789abcdef0123', now), SECRET, now)).toBeNull()
    expect(verifySessionToken(token, SECRET, new Date(now.getTime() + SESSION_TTL_SECONDS * 1000))).toBeNull()
    for (const bad of ['', 'x', `${data}`, `${data}.${mac}.x`, `${data}.${mac.slice(1)}`]) expect(verifySessionToken(bad, SECRET, now)).toBeNull()
  })

  it('on a deployment the cookie is __Host-, Secure, HttpOnly and SameSite=Lax', () => {
    const c = sessionSetCookie('t', true)
    expect(c).toMatch(/^__Host-eh_session=t; /)
    for (const attr of ['Path=/', 'HttpOnly', 'SameSite=Lax', 'Secure', `Max-Age=${SESSION_TTL_SECONDS}`]) expect(c).toContain(attr)
    expect(c).not.toContain('Domain')
    expect(readSessionCookie('a=1; __Host-eh_session=abc.def; b=2', true)).toBe('abc.def')
    expect(readSessionCookie('eh_session=abc.def', true)).toBeNull()
  })
})

describe('ticket 3: roles and scope', () => {
  it('the shared role list matches the database enum', () => {
    expect([...ROLES]).toEqual(schema.role.enumValues)
    for (const r of ROLES) expect(PAGE_ROLES[HOME_BY_ROLE[r]]).toContain(r)
  })

  it('an assignment covers its own RC and service; null scope covers all', () => {
    const p = principal([
      { role: 'verifier', rcId: 20, serviceId: 1 },
      { role: 'finance', rcId: null, serviceId: null },
    ])
    expect(hasRole(p, 'verifier', { rcId: 20, serviceId: 1 })).toBe(true)
    expect(hasRole(p, 'verifier', { rcId: 5, serviceId: 1 })).toBe(false)
    expect(hasRole(p, 'verifier', { rcId: 20, serviceId: 2 })).toBe(false)
    expect(hasRole(p, 'finance', { rcId: 5, serviceId: 9 })).toBe(true)
    expect(hasRole(p, 'approver')).toBe(false)
  })

  it('lands on work before own applications, and nowhere without a role', () => {
    expect(homePath(principal([{ role: 'applicant', rcId: 20, serviceId: null }, { role: 'approver', rcId: 20, serviceId: null }]))).toBe('/queue')
    expect(homePath(principal([]))).toBeNull()
  })

  it('pages: signed out, wrong role and right role', () => {
    const applicant = principal([{ role: 'applicant', rcId: 20, serviceId: null }])
    expect(pageAccess(null, '/queue')).toEqual({ status: 'signed_out' })
    expect(pageAccess(applicant, '/queue')).toMatchObject({ status: 'forbidden', home: '/applications' })
    expect(pageAccess(applicant, '/audit').status).toBe('forbidden')
    expect(pageAccess(applicant, '/applications').status).toBe('ok')
  })
})

describe('ticket 3: identity provider choice', () => {
  it('Neon Auth when configured; the local test provider only on a developer machine', () => {
    expect(createIdentityProvider({ NEON_AUTH_BASE_URL: 'https://auth.example.test/neondb/auth' })?.providerName).toBe('neon-auth')
    expect(createIdentityProvider({ LOCAL_TEST_ACCOUNTS_PASSWORD: PASSWORD })?.providerName).toBe('local-test')
    expect(createIdentityProvider({ LOCAL_TEST_ACCOUNTS_PASSWORD: PASSWORD, VERCEL_ENV: 'preview' })).toBeNull()
    expect(createIdentityProvider({ LOCAL_TEST_ACCOUNTS_PASSWORD: PASSWORD, NODE_ENV: 'production' })).toBeNull()
    expect(createIdentityProvider({})).toBeNull()
  })

  it('refuses a short session secret and a non-https Neon Auth URL', () => {
    expect(() => authDepsFromEnv({ SESSION_SECRET: 'short' })).toThrow()
    expect(() => authDepsFromEnv({ NEON_AUTH_BASE_URL: 'http://auth.example.test' })).toThrow()
    expect(authDepsFromEnv({ VERCEL_ENV: 'preview' }).secure).toBe(true)
  })

  it('local test provider: only seeded SYN- accounts, only with the right password', async () => {
    const p = new LocalTestProvider(PASSWORD)
    expect(await p.verifyPassword(testAccountEmail('SYN-0101'), PASSWORD)).toEqual({ subject: localSubject('SYN-0101') })
    expect(await p.verifyPassword(testAccountEmail('SYN-0101'), 'wrong')).toBeNull()
    expect(await p.verifyPassword('syn-9999@eharmony.test', PASSWORD)).toBeNull()
  })
})

describe('ticket 3: Neon Auth over HTTP (local stand-in)', () => {
  let server: Server
  let baseUrl: string
  const seen: { path: string; origin?: string; body: unknown }[] = []
  let mode: 'ok' | 'wrong' | 'unverified' | 'down' | 'garbage' | 'slow' = 'ok'

  beforeAll(async () => {
    server = createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const c of req) chunks.push(c as Buffer)
      seen.push({ path: req.url!, origin: req.headers.origin, body: JSON.parse(Buffer.concat(chunks).toString() || 'null') })
      const send = (status: number, body: string) => {
        res.writeHead(status, { 'content-type': 'application/json' })
        res.end(body)
      }
      if (mode === 'ok') return send(200, JSON.stringify({ redirect: false, token: 'neon-session', user: { id: 'neon-user-1', email: 'x' } }))
      if (mode === 'wrong') return send(401, JSON.stringify({ code: 'INVALID_EMAIL_OR_PASSWORD', message: 'Invalid email or password' }))
      if (mode === 'unverified') return send(403, JSON.stringify({ code: 'EMAIL_NOT_VERIFIED' }))
      if (mode === 'down') return send(502, 'bad gateway')
      if (mode === 'garbage') return send(200, '{"no":"user"}')
      setTimeout(() => send(200, '{}'), 500)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/neondb/auth/`
  })
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())))

  it('main path: posts the credentials with our origin and returns the subject', async () => {
    mode = 'ok'
    const p = new NeonAuthProvider({ baseUrl })
    expect(await p.verifyPassword('syn-0001@eharmony.test', PASSWORD, { origin: ORIGIN })).toEqual({ subject: 'neon-user-1' })
    expect(seen.at(-1)).toEqual({ path: '/neondb/auth/sign-in/email', origin: ORIGIN, body: { email: 'syn-0001@eharmony.test', password: PASSWORD, rememberMe: false } })
  })

  it('wrong password and unverified account both read as "no"', async () => {
    const p = new NeonAuthProvider({ baseUrl })
    for (const m of ['wrong', 'unverified'] as const) {
      mode = m
      expect(await p.verifyPassword('syn-0001@eharmony.test', 'nope', { origin: ORIGIN })).toBeNull()
    }
  })

  it('outage, bad reply or timeout is an error, never a "no" and never the reply text', async () => {
    const p = new NeonAuthProvider({ baseUrl, timeoutMs: 100 })
    for (const m of ['down', 'garbage', 'slow'] as const) {
      mode = m
      const err = await p.verifyPassword('syn-0001@eharmony.test', PASSWORD, { origin: ORIGIN }).catch((e: unknown) => e)
      expect(err).toBeInstanceOf(IdentityProviderError)
      expect(String((err as Error).message)).not.toMatch(/gateway|syn-0001|password/i)
    }
  })
})

const baseDbUrl = process.env.TEST_DATABASE_URL
if (!baseDbUrl && process.env.CI) throw new Error('TEST_DATABASE_URL must be set in CI: sign-in and rate limits must be tested')
const dbSuite = baseDbUrl ? describe : describe.skip

dbSuite('ticket 3: sign-in, roles and rate limits on Postgres', () => {
  const dbName = `eharmony_t3_${randomBytes(4).toString('hex')}`
  let admin: pg.Client
  let pool: pg.Pool
  let db: NodePgDatabase<typeof schema>
  let deps: AuthDeps
  let logs: Record<string, unknown>[]
  let clock: Date

  const signIn = (serviceNoOrEmail: string, password = PASSWORD, opts: Parameters<typeof signInRequest>[1] = {}) =>
    handleSignIn(signInRequest({ email: serviceNoOrEmail.includes('@') ? serviceNoOrEmail : testAccountEmail(serviceNoOrEmail), password }, opts), deps)

  async function cookieFor(serviceNo: string) {
    const res = await signIn(serviceNo)
    expect(res.status).toBe(200)
    return cookieOf(res)
  }

  const userId = async (serviceNo: string) => (await db.select().from(schema.users).where(eq(schema.users.serviceNo, serviceNo)))[0]!.id

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: baseDbUrl })
    await admin.connect()
    await admin.query(`CREATE DATABASE ${dbName}`)
    const url = new URL(baseDbUrl!)
    url.pathname = `/${dbName}`
    pool = new pg.Pool({ connectionString: url.toString(), max: 4 })
    // DROP DATABASE ... WITH (FORCE) at the end ends idle connections; that's expected.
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
    clock = new Date('2026-12-04T08:00:00Z')
    deps = { db, provider: new LocalTestProvider(PASSWORD), secret: SECRET, secure: true, now: () => clock, log: (e) => logs.push(e) }
  })

  describe('main path', () => {
    it.each(SYNTHETIC_USERS.map((u) => [u.serviceNo, EXPECTED_HOME[u.serviceNo]!]))('%s signs in and lands on %s', async (serviceNo, home) => {
      const res = await signIn(serviceNo)
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ home })
      expect(res.headers.get('cache-control')).toBe('no-store')

      const cookie = cookieOf(res)
      const me = await handleMe(apiRequest('/api/v1/me', cookie), deps)
      expect(me.status).toBe(200)
      expect(await me.json()).toMatchObject({ serviceNo, home })

      const principal = await authenticate(apiRequest(home, cookie), deps)
      expect(pageAccess(principal, home as keyof typeof PAGE_ROLES).status).toBe('ok')
    })

    it('every role has a test account', () => {
      const roles = new Set(SYNTHETIC_USERS.flatMap((u) => u.roles.map((r) => r.role)))
      expect([...roles].sort()).toEqual([...ROLES].sort())
    })

    it('a verifier gets the queue (empty: nothing has been submitted here)', async () => {
      const res = await handleQueue(apiRequest('/api/v1/queue', await cookieFor('SYN-0101')), deps)
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ items: [] })
    })

    it('sign-out clears the cookie', async () => {
      const res = await handleSignOut(new Request(`${ORIGIN}/api/auth/sign-out`, { method: 'POST', headers: { origin: ORIGIN } }), deps)
      expect(res.status).toBe(204)
      expect(res.headers.get('set-cookie')).toMatch(/^__Host-eh_session=; .*Max-Age=0/)
    })
  })

  describe('failure path: generic sign-in errors', () => {
    it('a wrong password and an unknown account get the same answer', async () => {
      const wrong = await signIn('SYN-0001', 'not-the-password')
      const unknown = await signIn('syn-9999@eharmony.test')
      const outsider = await signIn('someone@example.com', 'not-the-password')
      for (const res of [wrong, unknown, outsider]) {
        expect(res.status).toBe(401)
        expect(await res.json()).toEqual({ error: MESSAGES.signInFailed })
        expect(res.headers.get('set-cookie')).toBeNull()
      }
    })

    it('a deactivated user, an unlinked account and a user with no role get the same answer too', async () => {
      const id = await userId('SYN-0003')
      await db.update(schema.users).set({ isActive: false }).where(eq(schema.users.id, id))
      const inactive = await signIn('SYN-0003')
      await db.update(schema.users).set({ isActive: true, authSubject: null }).where(eq(schema.users.id, id))
      const unlinked = await signIn('SYN-0003')
      await db.update(schema.users).set({ authSubject: localSubject('SYN-0003') }).where(eq(schema.users.id, id))
      const saved = await db.delete(schema.roleAssignments).where(eq(schema.roleAssignments.userId, id)).returning()
      const noRole = await signIn('SYN-0003')
      await db.insert(schema.roleAssignments).values(saved)
      for (const res of [inactive, unlinked, noRole]) {
        expect(res.status).toBe(401)
        expect(await res.json()).toEqual({ error: MESSAGES.signInFailed })
      }
      expect((await signIn('SYN-0003')).status).toBe(200)
    })

    it('refuses a cross-site post, a form post and a malformed body', async () => {
      expect((await handleSignIn(signInRequest({ email: 'syn-0001@eharmony.test', password: PASSWORD }, { origin: 'https://evil.example' }), deps)).status).toBe(403)
      expect((await handleSignIn(signInRequest('email=x&password=y', { contentType: 'application/x-www-form-urlencoded' }), deps)).status).toBe(415)
      const crossSite = signInRequest({ email: 'syn-0001@eharmony.test', password: PASSWORD }, { origin: null })
      crossSite.headers.set('sec-fetch-site', 'cross-site')
      expect((await handleSignIn(crossSite, deps)).status).toBe(403)
      expect((await handleSignIn(signInRequest('{not json'), deps)).status).toBe(400)
      expect((await handleSignIn(signInRequest({ email: 'not-an-email', password: PASSWORD }), deps)).status).toBe(400)
      expect((await handleSignIn(signInRequest({ email: 'syn-0001@eharmony.test', password: '' }), deps)).status).toBe(400)
    })

    it('an identity outage is "not available", never "wrong password"', async () => {
      const down: IdentityProvider = { providerName: 'down', verifyPassword: async () => Promise.reject(new IdentityProviderError('unavailable')) }
      const res = await handleSignIn(signInRequest({ email: 'syn-0001@eharmony.test', password: PASSWORD }), { ...deps, provider: down })
      expect(res.status).toBe(503)
      expect(await res.json()).toEqual({ error: MESSAGES.unavailable })
    })

    it('sign-in is off (503), not open, when the secret or provider is missing', async () => {
      expect((await handleSignIn(signInRequest({ email: 'syn-0001@eharmony.test', password: PASSWORD }), { ...deps, secret: undefined })).status).toBe(503)
      expect((await handleSignIn(signInRequest({ email: 'syn-0001@eharmony.test', password: PASSWORD }), { ...deps, provider: null })).status).toBe(503)
    })

    it('logs and rate-limit keys hold no email, password or IP', async () => {
      await signIn('SYN-0001', 'not-the-password', { ip: '203.0.113.7' })
      await signIn('SYN-0001', PASSWORD, { ip: '203.0.113.7' })
      const text = JSON.stringify(logs) + JSON.stringify(await db.select().from(schema.rateLimitBucket))
      for (const secret of ['syn-0001', 'eharmony.test', 'not-the-password', PASSWORD, '203.0.113.7']) expect(text).not.toContain(secret)
      expect(logs.map((l) => l.outcome)).toEqual(['refused', 'ok'])
    })
  })

  describe('failure path: rate limits', () => {
    it('the 6th attempt on one account within 15 minutes gets 429, even from new addresses and with the right password', async () => {
      for (let i = 0; i < LIMITS.signInPerAccount.limit; i++) expect((await signIn('SYN-0001', 'not-the-password')).status).toBe(401)
      const over = await signIn('SYN-0001', PASSWORD)
      expect(over.status).toBe(429)
      expect(await over.json()).toEqual({ error: MESSAGES.tooManyAttempts })
      expect(Number(over.headers.get('retry-after'))).toBeGreaterThan(0)
      // Other accounts are not affected.
      expect((await signIn('SYN-0002')).status).toBe(200)
      // The next window opens again.
      clock = new Date(clock.getTime() + LIMITS.signInPerAccount.windowSeconds * 1000)
      expect((await signIn('SYN-0001')).status).toBe(200)
    })

    it('successful sign-ins never lock an account out', async () => {
      for (let i = 0; i < LIMITS.signInPerAccount.limit + 3; i++) expect((await signIn('SYN-0001')).status).toBe(200)
    })

    it('without a platform-set address the per-client limit is skipped, not shared; x-forwarded-for is ignored', async () => {
      for (let i = 0; i < LIMITS.signInPerClient.limit + 1; i++) {
        const req = new Request(`${ORIGIN}/api/auth/sign-in`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: ORIGIN, 'x-forwarded-for': '192.0.2.99' },
          body: JSON.stringify({ email: `guess${i}@example.com`, password: 'x' }),
        })
        expect((await handleSignIn(req, deps)).status).toBe(401)
      }
      expect(await db.select().from(schema.rateLimitBucket).where(like(schema.rateLimitBucket.key, 'signin:ip:%'))).toEqual([])
    })

    it('an unknown account is limited exactly like a real one', async () => {
      for (let i = 0; i < LIMITS.signInPerAccount.limit; i++) await signIn('syn-9999@eharmony.test')
      expect((await signIn('syn-9999@eharmony.test')).status).toBe(429)
    })

    it('one address trying many accounts gets 429 after 100 attempts', async () => {
      const ip = '192.0.2.44'
      for (let i = 0; i < LIMITS.signInPerClient.limit; i++) expect((await signIn(`guess${i}@example.com`, 'x', { ip })).status).toBe(401)
      expect((await signIn('SYN-0001', PASSWORD, { ip })).status).toBe(429)
      expect((await signIn('SYN-0001', PASSWORD)).status).toBe(200)
    })

    it('the API allows 120 calls a minute per user, then 429', async () => {
      const cookie = await cookieFor('SYN-0101')
      for (let i = 0; i < LIMITS.apiPerUser.limit; i++) expect((await handleMe(apiRequest('/api/v1/me', cookie), deps)).status).toBe(200)
      expect((await handleMe(apiRequest('/api/v1/me', cookie), deps)).status).toBe(429)
    })

    it('counts concurrent hits exactly (one atomic upsert)', async () => {
      const limit = { name: 'test:concurrent', limit: 3, windowSeconds: 60 }
      const results = await Promise.all(Array.from({ length: 10 }, () => hitRateLimit(db, limit, 'k', clock)))
      expect(results.map((r) => r.count).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
      expect(results.filter((r) => r.allowed)).toHaveLength(3)
    })

    it('the upload limiter (wired by ticket 6) allows 30 an hour', async () => {
      for (let i = 0; i < LIMITS.uploadPerUser.limit; i++) expect((await hitRateLimit(db, LIMITS.uploadPerUser, UUID, clock)).allowed).toBe(true)
      expect((await hitRateLimit(db, LIMITS.uploadPerUser, UUID, clock)).allowed).toBe(false)
    })

    it('sweeps windows older than a day', async () => {
      await db.insert(schema.rateLimitBucket).values({ key: 'old', windowStart: new Date(clock.getTime() - 2 * 86_400_000), count: 3 })
      await hitRateLimit(db, LIMITS.apiPerUser, 'fresh', clock)
      expect(await db.select().from(schema.rateLimitBucket).where(eq(schema.rateLimitBucket.key, 'old'))).toEqual([])
    })
  })

  describe('failure path: role guard and refused cross-user access', () => {
    it('an applicant calling GET /queue gets 403', async () => {
      const res = await handleQueue(apiRequest('/api/v1/queue', await cookieFor('SYN-0001')), deps)
      expect(res.status).toBe(403)
      expect(await res.json()).toEqual({ error: MESSAGES.forbidden })
    })

    it('management, auditor and admin are refused the queue too', async () => {
      for (const no of ['SYN-0401', 'SYN-0501', 'SYN-0601']) expect((await handleQueue(apiRequest('/api/v1/queue', await cookieFor(no)), deps)).status).toBe(403)
    })

    it('no cookie, a forged cookie or an expired one gets 401', async () => {
      expect((await handleQueue(apiRequest('/api/v1/queue'), deps)).status).toBe(401)
      const forged = `__Host-eh_session=${createSessionToken(await userId('SYN-0101'), 'attacker-secret-0123456789abcdef01234', clock)}`
      expect((await handleQueue(apiRequest('/api/v1/queue', forged), deps)).status).toBe(401)
      const cookie = await cookieFor('SYN-0101')
      clock = new Date(clock.getTime() + SESSION_TTL_SECONDS * 1000)
      expect((await handleQueue(apiRequest('/api/v1/queue', cookie), deps)).status).toBe(401)
    })

    it('deactivating a user or removing a role takes effect on the next request', async () => {
      const cookie = await cookieFor('SYN-0201')
      const id = await userId('SYN-0201')
      const saved = await db.delete(schema.roleAssignments).where(eq(schema.roleAssignments.userId, id)).returning()
      expect((await handleQueue(apiRequest('/api/v1/queue', cookie), deps)).status).toBe(403)
      await db.insert(schema.roleAssignments).values(saved)
      expect((await handleQueue(apiRequest('/api/v1/queue', cookie), deps)).status).toBe(200)
      await db.update(schema.users).set({ isActive: false }).where(eq(schema.users.id, id))
      expect((await handleQueue(apiRequest('/api/v1/queue', cookie), deps)).status).toBe(401)
      await db.update(schema.users).set({ isActive: true }).where(eq(schema.users.id, id))
    })

    it("one applicant's cookie is only ever that applicant", async () => {
      const a = await handleMe(apiRequest('/api/v1/me', await cookieFor('SYN-0001')), deps)
      const b = await handleMe(apiRequest('/api/v1/me', await cookieFor('SYN-0002')), deps)
      expect((await a.json()).serviceNo).toBe('SYN-0001')
      expect((await b.json()).serviceNo).toBe('SYN-0002')
    })

    it('the app role can use rate_limit_bucket but still cannot rewrite audit events', async () => {
      const { rows } = await pool.query<{ privilege_type: string }>(
        `SELECT privilege_type FROM information_schema.role_table_grants WHERE grantee = 'eharmony_app' AND table_name = 'rate_limit_bucket'`,
      )
      expect(rows.map((r) => r.privilege_type)).toEqual(expect.arrayContaining(['SELECT', 'INSERT', 'UPDATE', 'DELETE']))
      const ev = await pool.query<{ can: boolean }>(`SELECT has_table_privilege('eharmony_app', 'workflow_events', 'UPDATE') AS can`)
      expect(ev.rows[0]!.can).toBe(false)
    })
  })
})
