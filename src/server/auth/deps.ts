// Builds the auth dependencies for one request from server env (read per
// request, never at module scope).
import { createIdentityProvider, isLocalDevelopment } from '../../adapters/identity/index.ts'
import { createDb } from '../../db/client.ts'
import { readServerEnv } from '../env.ts'
import type { AuthDeps } from './handlers.ts'

export function authDepsFromEnv(source: Record<string, string | undefined> = process.env): AuthDeps {
  const env = readServerEnv(source)
  return {
    db: env.DATABASE_URL ? createDb(env.DATABASE_URL) : null,
    provider: createIdentityProvider(source),
    secret: env.SESSION_SECRET,
    secure: !isLocalDevelopment(source),
  }
}
