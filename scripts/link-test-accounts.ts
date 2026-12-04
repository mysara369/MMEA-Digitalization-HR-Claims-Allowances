/**
 * Links the synthetic test accounts (one per role) to sign-in accounts (ticket 3).
 * Development branches only; on the pilot, Aisya runs it (AGENTS.md).
 *
 * - With NEON_AUTH_BASE_URL set: creates each account in Neon Auth (email
 *   syn-0001@eharmony.test and so on) with TEST_ACCOUNTS_PASSWORD, and stores
 *   its Neon Auth user id in users.auth_subject.
 * - Without it: links the accounts for local sign-in with
 *   LOCAL_TEST_ACCOUNTS_PASSWORD (local development only).
 *
 * Run: npm run auth:link-test-accounts
 */
import { drizzle } from 'drizzle-orm/node-postgres'
import pg from 'pg'
import { localSubject } from '../src/adapters/identity/local-test-provider.ts'
import * as schema from '../src/db/schema.ts'
import { linkTestAccounts, neonAuthSubject } from '../src/server/auth/test-accounts.ts'

const url = process.env.DATABASE_URL
if (!url) {
  console.error('DATABASE_URL is not set. Use a development branch URL in .env.local.')
  process.exit(1)
}
const neonAuth = process.env.NEON_AUTH_BASE_URL?.trim()
const password = process.env.TEST_ACCOUNTS_PASSWORD?.trim()
const origin = process.env.APP_ORIGIN?.trim() || 'http://localhost:3000'
if (neonAuth && (!password || password.length < 12)) {
  console.error('Set TEST_ACCOUNTS_PASSWORD (at least 12 characters, kept in your password manager) to create the Neon Auth test accounts.')
  process.exit(1)
}

const pool = new pg.Pool({ connectionString: url })
try {
  const linked = await linkTestAccounts(drizzle(pool, { schema }), (serviceNo, email) =>
    neonAuth ? neonAuthSubject(neonAuth, origin, email, password!, serviceNo) : Promise.resolve(localSubject(serviceNo)),
  )
  console.log(`Linked ${linked.length} test accounts (${neonAuth ? 'Neon Auth' : 'local sign-in'}):`)
  for (const a of linked) console.log(`  ${a.email}  ${a.roles.join(', ')}`)
} finally {
  await pool.end()
}
