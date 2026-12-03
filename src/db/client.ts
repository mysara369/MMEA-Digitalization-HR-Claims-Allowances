import { neon } from '@neondatabase/serverless'
import { drizzle } from 'drizzle-orm/neon-http'
import * as schema from './schema'

/**
 * Creates a Drizzle client for one request. Server only: the connection string
 * comes from server env and never reaches the browser.
 */
export function createDb(databaseUrl: string) {
  return drizzle(neon(databaseUrl), { schema })
}

export type Db = ReturnType<typeof createDb>
