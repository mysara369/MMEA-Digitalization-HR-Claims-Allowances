import { neon, Pool } from '@neondatabase/serverless'
import { drizzle } from 'drizzle-orm/neon-http'
import { drizzle as drizzlePool } from 'drizzle-orm/neon-serverless'
import * as schema from './schema'

/**
 * Creates a Drizzle client for one request. Server only: the connection string
 * comes from server env and never reaches the browser.
 *
 * HTTP driver: one round trip per query, no interactive transactions. Fine
 * for reads and single writes (sign-in, services page).
 */
export function createDb(databaseUrl: string) {
  return drizzle(neon(databaseUrl), { schema })
}

export type Db = ReturnType<typeof createDb>

/**
 * A client that supports interactive transactions with row locks (ticket 6:
 * submit writes the status and its audit event in one transaction, with the
 * application row locked). Uses Neon's WebSocket pool. The caller must call
 * `close()` before the request ends, so no connection outlives it.
 */
export function createTransactionalDb(databaseUrl: string) {
  const pool = new Pool({ connectionString: databaseUrl, max: 1 })
  // A dropped idle connection emits 'error'; without a listener that would crash the function.
  pool.on('error', () => {})
  return { db: drizzlePool(pool, { schema }), close: () => pool.end() }
}
