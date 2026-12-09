// Builds the dependencies for one applications request from server env (read
// per request, never at module scope). Submit and upload need real
// transactions with row locks, so these routes use the transactional client,
// which is closed when the request ends.
import { createPersonnelSource } from '../adapters/personnel/index.ts'
import { createDocumentStore } from '../adapters/storage/index.ts'
import { createTransactionalDb } from '../db/client.ts'
import type { ApplicationDeps } from './applications-api.ts'
import { authDepsFromEnv } from './auth/deps.ts'
import { readServerEnv } from './env.ts'

export async function withApplicationDeps(
  fn: (deps: ApplicationDeps) => Promise<Response>,
  source: Record<string, string | undefined> = process.env,
): Promise<Response> {
  const env = readServerEnv(source)
  const conn = env.DATABASE_URL ? createTransactionalDb(env.DATABASE_URL) : null
  try {
    return await fn({ ...authDepsFromEnv(source), db: conn?.db ?? null, store: createDocumentStore(source), personnel: createPersonnelSource(source) })
  } finally {
    await conn?.close()
  }
}
