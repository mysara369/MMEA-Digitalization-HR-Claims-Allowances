import { sql } from 'drizzle-orm'
import { createDb } from '../db/client'
import { getBuildInfo, type BuildInfo } from './build-info'
import { readServerEnv } from './env'

export type DatabaseStatus = 'ok' | 'not_configured' | 'unreachable'

export interface Health extends BuildInfo {
  database: DatabaseStatus
  checkedAt: string
}

type Probe = (databaseUrl: string) => Promise<void>

const defaultProbe: Probe = async (databaseUrl) => {
  await createDb(databaseUrl).execute(sql`select 1`)
}

/**
 * Build version and database reachability. Returns no personal data and never
 * echoes the connection string or the driver's error text.
 */
export async function getHealth(
  source: Record<string, string | undefined> = process.env,
  probe: Probe = defaultProbe,
): Promise<Health> {
  const env = readServerEnv(source)
  let database: DatabaseStatus = 'not_configured'
  if (env.DATABASE_URL) {
    try {
      await probe(env.DATABASE_URL)
      database = 'ok'
    } catch {
      console.error('health: database probe failed')
      database = 'unreachable'
    }
  }
  return { ...getBuildInfo(env), database, checkedAt: new Date().toISOString() }
}
