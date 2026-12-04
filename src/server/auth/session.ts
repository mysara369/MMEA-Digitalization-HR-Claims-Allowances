// Session cookie (ticket 3; approach agreed 4 Dec 2026: signed cookie, no
// sessions table). The cookie holds only the user id and an expiry, signed with
// SESSION_SECRET (HMAC-SHA256). It decides nothing on its own: every request
// re-reads `users.is_active` and `role_assignments` (see principal.ts), so a
// deactivated user or a removed role takes effect at once.
import { createHmac, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'

export const SESSION_TTL_SECONDS = 8 * 60 * 60

const payloadSchema = z.object({ v: z.literal(1), uid: z.uuid(), iat: z.number().int(), exp: z.number().int() })

/** `__Host-` keeps the cookie on this exact host, over HTTPS, at path `/`. */
export function sessionCookieName(secure: boolean): string {
  return secure ? '__Host-eh_session' : 'eh_session'
}

function sign(data: string, secret: string): string {
  return createHmac('sha256', secret).update(data).digest('base64url')
}

export function createSessionToken(userId: string, secret: string, now: Date = new Date()): string {
  const iat = Math.floor(now.getTime() / 1000)
  const data = Buffer.from(JSON.stringify({ v: 1, uid: userId, iat, exp: iat + SESSION_TTL_SECONDS })).toString('base64url')
  return `${data}.${sign(data, secret)}`
}

/** The user id in a valid, unexpired token, else null. Never throws on bad input. */
export function verifySessionToken(token: string, secret: string, now: Date = new Date()): string | null {
  const parts = token.split('.')
  if (parts.length !== 2) return null
  const [data, mac] = parts as [string, string]
  const expected = Buffer.from(sign(data, secret))
  const given = Buffer.from(mac)
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null
  let payload: unknown
  try {
    payload = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'))
  } catch {
    return null
  }
  const parsed = payloadSchema.safeParse(payload)
  if (!parsed.success) return null
  const nowSec = Math.floor(now.getTime() / 1000)
  if (parsed.data.exp <= nowSec || parsed.data.iat > nowSec + 60) return null
  return parsed.data.uid
}

export function sessionSetCookie(token: string, secure: boolean): string {
  return [`${sessionCookieName(secure)}=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${SESSION_TTL_SECONDS}`, ...(secure ? ['Secure'] : [])].join('; ')
}

export function sessionClearCookie(secure: boolean): string {
  return [`${sessionCookieName(secure)}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0', ...(secure ? ['Secure'] : [])].join('; ')
}

/** Reads the session token from a Cookie header. */
export function readSessionCookie(cookieHeader: string | null, secure: boolean): string | null {
  if (!cookieHeader) return null
  const name = sessionCookieName(secure)
  for (const part of cookieHeader.split(';')) {
    const i = part.indexOf('=')
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim() || null
  }
  return null
}
