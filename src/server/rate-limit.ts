// Rate limits (ticket 3, book 4.4), counted in `rate_limit_bucket` so every
// server instance shares them. Fixed windows: one row per key per window,
// incremented by a single atomic upsert.
import { and, eq, lt, sql } from 'drizzle-orm'
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core'
import * as schema from '../db/schema.ts'

export type AppDb = PgDatabase<PgQueryResultHKT, typeof schema>

export interface RateLimit {
  /** Key prefix, e.g. `signin:acct`. */
  name: string
  limit: number
  windowSeconds: number
}

/**
 * The pilot's limits. Security settings, not service rules, so they live here.
 * Sign-in: per account, refused attempts only (so a user signing in often is
 * never blocked), and an unknown account is limited exactly like a real one;
 * per client address, every attempt.
 */
export const LIMITS = {
  signInPerAccount: { name: 'signin:acct', limit: 5, windowSeconds: 15 * 60 },
  // Generous per address: a remote station or base may share one public IP
  // for many officers. The per-account limit is what stops password guessing.
  signInPerClient: { name: 'signin:ip', limit: 100, windowSeconds: 15 * 60 },
  apiPerUser: { name: 'api:user', limit: 120, windowSeconds: 60 },
  /** Wired to POST /applications/{id}/documents by ticket 6. */
  uploadPerUser: { name: 'upload:user', limit: 30, windowSeconds: 60 * 60 },
} as const satisfies Record<string, RateLimit>

export interface RateLimitResult {
  allowed: boolean
  count: number
  retryAfterSeconds: number
}

/** Old windows are swept when a new window opens; a day covers every limit above. */
const KEEP_SECONDS = 24 * 60 * 60

/**
 * Counts one hit against `limit` for `subject` and says whether it is allowed.
 * `subject` must not be personal data in clear (hash emails and IPs first:
 * see `hashKey` in auth/handlers.ts).
 */
function windowOf(limit: RateLimit, now: Date) {
  const windowMs = limit.windowSeconds * 1000
  const windowStart = new Date(Math.floor(now.getTime() / windowMs) * windowMs)
  const retryAfterSeconds = Math.max(1, Math.ceil((windowStart.getTime() + windowMs - now.getTime()) / 1000))
  return { windowStart, retryAfterSeconds }
}

/**
 * Reads the count without adding to it. Used for the per-account sign-in
 * limit, which counts only refusals: check first, `hitRateLimit` after a
 * refusal. Concurrent guesses can overshoot by a few; the per-client limit,
 * which counts every attempt atomically, bounds that.
 */
export async function peekRateLimit(db: AppDb, limit: RateLimit, subject: string, now: Date = new Date()): Promise<RateLimitResult> {
  const { windowStart, retryAfterSeconds } = windowOf(limit, now)
  const t = schema.rateLimitBucket
  const [row] = await db
    .select({ count: t.count })
    .from(t)
    .where(and(eq(t.key, `${limit.name}:${subject}`), eq(t.windowStart, windowStart)))
  const count = row?.count ?? 0
  return { allowed: count < limit.limit, count, retryAfterSeconds }
}

export async function hitRateLimit(db: AppDb, limit: RateLimit, subject: string, now: Date = new Date()): Promise<RateLimitResult> {
  const { windowStart, retryAfterSeconds } = windowOf(limit, now)
  const t = schema.rateLimitBucket
  const [row] = await db
    .insert(t)
    .values({ key: `${limit.name}:${subject}`, windowStart, count: 1 })
    .onConflictDoUpdate({ target: [t.key, t.windowStart], set: { count: sql`${t.count} + 1` } })
    .returning({ count: t.count })
  const count = row?.count ?? 1
  if (count === 1) {
    // Counters only, never audit data: old windows can go.
    await db.delete(t).where(lt(t.windowStart, new Date(now.getTime() - KEEP_SECONDS * 1000)))
  }
  return { allowed: count <= limit.limit, count, retryAfterSeconds }
}
