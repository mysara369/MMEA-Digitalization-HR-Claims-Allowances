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

/** A paused or cold Neon branch must not hold the health page open. */
export const PROBE_TIMEOUT_MS = 4000

function withTimeout(p: Promise<void>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error('probe timed out'), { name: 'TimeoutError' })), ms)
  })
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer))
}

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
  timeoutMs: number = PROBE_TIMEOUT_MS,
): Promise<Health> {
  const env = readServerEnv(source)
  let database: DatabaseStatus = 'not_configured'
  if (env.DATABASE_URL) {
    try {
      await withTimeout(probe(env.DATABASE_URL), timeoutMs)
      database = 'ok'
    } catch (err) {
      // Class and code only: a driver message can contain the connection string.
      const e = err as { name?: unknown; code?: unknown }
      console.error('health: database probe failed', { name: String(e?.name ?? 'Error'), code: e?.code ? String(e.code) : undefined })
      database = 'unreachable'
    }
  }
  return { ...getBuildInfo(env), database, checkedAt: new Date().toISOString() }
}
