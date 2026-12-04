// Links the synthetic test accounts (one per role, src/db/seed.ts) to their
// identity-provider accounts by setting `users.auth_subject` (ticket 3).
// Linking is always explicit: sign-in never links an account by its email,
// because then anyone who registered a matching email would get its roles.
import { eq } from 'drizzle-orm'
import { testAccountEmail } from '../../adapters/identity/identity-provider.ts'
import * as schema from '../../db/schema.ts'
import { SYNTHETIC_USERS } from '../../db/seed.ts'
import type { AppDb } from '../rate-limit.ts'

export interface LinkedAccount {
  serviceNo: string
  email: string
  roles: string[]
}

/** Sets each seeded test user's auth_subject to `subjectFor(serviceNo, email)`. */
export async function linkTestAccounts(db: AppDb, subjectFor: (serviceNo: string, email: string) => Promise<string>): Promise<LinkedAccount[]> {
  const linked: LinkedAccount[] = []
  for (const u of SYNTHETIC_USERS) {
    const email = testAccountEmail(u.serviceNo)
    const subject = await subjectFor(u.serviceNo, email)
    const updated = await db.update(schema.users).set({ authSubject: subject }).where(eq(schema.users.serviceNo, u.serviceNo)).returning({ id: schema.users.id })
    if (updated.length !== 1) throw new Error(`Test user ${u.serviceNo} is not seeded. Run npm run db:seed first.`)
    linked.push({ serviceNo: u.serviceNo, email, roles: u.roles.map((r) => r.role) })
  }
  return linked
}

/**
 * Creates (or, if it exists, signs in to) a Neon Auth account and returns its
 * user id. Used only by scripts/link-test-accounts.ts, on a development branch.
 */
export async function neonAuthSubject(baseUrl: string, origin: string, email: string, password: string, serviceNo: string): Promise<string> {
  const base = baseUrl.replace(/\/+$/, '')
  const post = (path: string, body: unknown) =>
    fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify(body) })
  let res = await post('/sign-up/email', { email, password, name: `Synthetic test account ${serviceNo}` })
  if (!res.ok) res = await post('/sign-in/email', { email, password })
  if (!res.ok) throw new Error(`Neon Auth refused ${email} (HTTP ${res.status}). If it exists with another password, reset it in the Neon console.`)
  const body = (await res.json()) as { user?: { id?: unknown } }
  if (typeof body.user?.id !== 'string') throw new Error(`Neon Auth gave no user id for ${email}`)
  return body.user.id
}
