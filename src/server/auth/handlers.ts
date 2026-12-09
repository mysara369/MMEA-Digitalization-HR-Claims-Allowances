// Sign-in, sign-out and the API guard (ARCHITECTURE §3 Sign in, §4, §5).
// Plain Request → Response functions, so the routes stay thin and the tests
// drive exactly what the deployment runs.
//
// Rules kept here:
// - One message for every refused sign-in: wrong password, unknown account,
//   deactivated user, unlinked account or no role (book 4.4).
// - Rate limits are checked before the password: per account (refusals only)
//   and per client address (every attempt).
// - No email, password, IP or token is ever logged or stored in clear.
import { createHmac } from 'node:crypto'
import { z } from 'zod'
import { IdentityProviderError, type IdentityProvider } from '../../adapters/identity/identity-provider.ts'
import { hitRateLimit, LIMITS, peekRateLimit, type AppDb } from '../rate-limit.ts'
import { PAGE_ROLES, type GuardedPage } from '../../lib/pages.ts'
import { findUserIdBySubject, hasAnyRole, homePath, loadPrincipal, type Principal, type Role } from './principal.ts'
import { createSessionToken, readSessionCookie, sessionClearCookie, sessionSetCookie, verifySessionToken } from './session.ts'

export const MESSAGES = {
  signInFailed: 'Sign-in failed. Check your email and password and try again.',
  tooManyAttempts: 'Too many sign-in attempts. Please wait and try again later.',
  tooManyRequests: 'Too many requests. Please wait a moment and try again.',
  unavailable: 'Sign-in is not available right now. Please try again later.',
  badRequest: 'Enter your email and password.',
  signInRequired: 'Please sign in to continue.',
  forbidden: 'You do not have access to this.',
} as const

export interface AuthDeps {
  db: AppDb | null
  provider: IdentityProvider | null
  secret: string | undefined
  /** Cookie gets `Secure` and the `__Host-` prefix. True on any deployment. */
  secure: boolean
  now?: () => Date
  /** Private log. Receives no personal data. */
  log?: (event: Record<string, unknown>) => void
}

const signInBody = z.object({
  email: z.string().trim().toLowerCase().max(254).pipe(z.email()),
  password: z.string().min(1).max(256),
})

const json = (body: unknown, status: number, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { 'cache-control': 'no-store', ...headers } })

/** Rate-limit keys never hold an email or IP in clear. Domain-separated from the cookie signature. */
export function hashKey(secret: string, value: string): string {
  return createHmac('sha256', secret).update(`rate-limit:${value}`).digest('base64url').slice(0, 32)
}

/**
 * The client address the platform reports, used only (hashed) as a rate-limit
 * key. Vercel sets `x-vercel-forwarded-for` and `x-real-ip` itself; a client
 * can't. `x-forwarded-for` is not read, because off Vercel a client can set
 * it. Null when unknown: the per-client limit is then skipped rather than
 * putting every user in one shared bucket.
 */
export function clientAddress(request: Request): string | null {
  const vercel = request.headers.get('x-vercel-forwarded-for')?.split(',')[0]?.trim()
  return vercel || request.headers.get('x-real-ip')?.trim() || null
}

/**
 * Refuses cross-site posts (login CSRF). Browsers send Origin on POST, and
 * Sec-Fetch-Site where supported; either one saying "another site" refuses.
 */
export function sameOrigin(request: Request): boolean {
  const origin = request.headers.get('origin')
  if (origin !== null && origin !== new URL(request.url).origin) return false
  const site = request.headers.get('sec-fetch-site')
  return site === null || site === 'same-origin' || site === 'none'
}

const defaultLog = (event: Record<string, unknown>) => console.info(JSON.stringify(event))

export async function handleSignIn(request: Request, deps: AuthDeps): Promise<Response> {
  const log = deps.log ?? defaultLog
  const now = deps.now ?? (() => new Date())
  if (!sameOrigin(request)) return json({ error: MESSAGES.forbidden }, 403)
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) return json({ error: MESSAGES.badRequest }, 415)

  let raw: unknown
  try {
    raw = await request.json()
  } catch {
    return json({ error: MESSAGES.badRequest }, 400)
  }
  const body = signInBody.safeParse(raw)
  if (!body.success) return json({ error: MESSAGES.badRequest }, 400)

  const { db, provider, secret } = deps
  if (!db || !provider || !secret) {
    log({ event: 'sign_in', outcome: 'not_configured' })
    return json({ error: MESSAGES.unavailable }, 503)
  }

  const at = now()
  const accountKey = hashKey(secret, body.data.email)
  const address = clientAddress(request)
  const perAccount = await peekRateLimit(db, LIMITS.signInPerAccount, accountKey, at)
  const perClient = address ? await hitRateLimit(db, LIMITS.signInPerClient, hashKey(secret, address), at) : { allowed: true, retryAfterSeconds: 0 }
  if (!perAccount.allowed || !perClient.allowed) {
    log({ event: 'sign_in', outcome: 'rate_limited', by: perAccount.allowed ? 'client' : 'account' })
    const retry = Math.max(perAccount.allowed ? 0 : perAccount.retryAfterSeconds, perClient.allowed ? 0 : perClient.retryAfterSeconds)
    return json({ error: MESSAGES.tooManyAttempts }, 429, { 'retry-after': String(retry) })
  }

  let principal: Principal | null
  try {
    const identity = await provider.verifyPassword(body.data.email, body.data.password, { origin: new URL(request.url).origin })
    const userId = identity ? await findUserIdBySubject(db, identity.subject) : null
    principal = userId ? await loadPrincipal(db, userId) : null
  } catch (e) {
    if (e instanceof IdentityProviderError) {
      log({ event: 'sign_in', outcome: 'provider_error', reason: e.reason, provider: provider.providerName })
      return json({ error: MESSAGES.unavailable }, 503)
    }
    throw e
  }
  const home = principal ? homePath(principal) : null
  if (!principal || !home) {
    await hitRateLimit(db, LIMITS.signInPerAccount, accountKey, at)
    log({ event: 'sign_in', outcome: 'refused', provider: provider.providerName })
    return json({ error: MESSAGES.signInFailed }, 401)
  }

  log({ event: 'sign_in', outcome: 'ok', userId: principal.userId, provider: provider.providerName })
  return json({ home }, 200, { 'set-cookie': sessionSetCookie(createSessionToken(principal.userId, secret, at), deps.secure) })
}

export async function handleSignOut(request: Request, deps: AuthDeps): Promise<Response> {
  if (!sameOrigin(request)) return json({ error: MESSAGES.forbidden }, 403)
  return new Response(null, { status: 204, headers: { 'cache-control': 'no-store', 'set-cookie': sessionClearCookie(deps.secure) } })
}

/** The signed-in, active principal for this request, or null. */
export async function authenticate(request: Request, deps: AuthDeps): Promise<Principal | null> {
  if (!deps.db || !deps.secret) return null
  const token = readSessionCookie(request.headers.get('cookie'), deps.secure)
  const userId = token ? verifySessionToken(token, deps.secret, (deps.now ?? (() => new Date()))()) : null
  return userId ? loadPrincipal(deps.db, userId) : null
}

/**
 * Guard for every /api/v1 route: signed in (401), within the API rate limit
 * (429), and holding one of `roles` (403). Pass `'any'` for routes every
 * signed-in user may call. Scope checks on a specific record stay in the
 * domain service, with `hasRole(p, role, { rcId, serviceId })`.
 */
export async function withApiAuth(
  request: Request,
  deps: AuthDeps,
  roles: readonly Role[] | 'any',
  handler: (p: Principal, db: AppDb) => Promise<Response>,
): Promise<Response> {
  if (!deps.db) return json({ error: MESSAGES.unavailable }, 503)
  const principal = await authenticate(request, deps)
  if (!principal) return json({ error: MESSAGES.signInRequired }, 401)
  const limit = await hitRateLimit(deps.db, LIMITS.apiPerUser, principal.userId, (deps.now ?? (() => new Date()))())
  if (!limit.allowed) return json({ error: MESSAGES.tooManyRequests }, 429, { 'retry-after': String(limit.retryAfterSeconds) })
  if (roles !== 'any' && !hasAnyRole(principal, roles)) return json({ error: MESSAGES.forbidden }, 403)
  return handler(principal, deps.db)
}

/** GET /api/v1/me: who I am and where my home page is. */
export function handleMe(request: Request, deps: AuthDeps): Promise<Response> {
  return withApiAuth(request, deps, 'any', async (p) =>
    json({ serviceNo: p.serviceNo, fullName: p.fullName, home: homePath(p), roles: p.roles }, 200),
  )
}

/** GET /api/v1/queue: guarded now; ticket 7 fills it with the items routed to my role and scope. */
export function handleQueue(request: Request, deps: AuthDeps): Promise<Response> {
  return withApiAuth(request, deps, PAGE_ROLES['/queue'], async () => json({ items: [] }, 200))
}

export type PageAccess =
  | { status: 'signed_out' }
  | { status: 'forbidden'; home: string | null; fullName: string }
  | { status: 'ok'; home: string | null; fullName: string; serviceNo: string }

/** What a signed-in page may show. The page's data calls check again on the server. */
export function pageAccess(principal: Principal | null, page: GuardedPage): PageAccess {
  if (!principal) return { status: 'signed_out' }
  const home = homePath(principal)
  if (!hasAnyRole(principal, PAGE_ROLES[page])) return { status: 'forbidden', home, fullName: principal.fullName }
  return { status: 'ok', home, fullName: principal.fullName, serviceNo: principal.serviceNo }
}
