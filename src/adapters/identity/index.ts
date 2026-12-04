// Picks the identity provider for this deployment (ARCHITECTURE §7). Neon Auth
// for the pilot; the real identity source (decision 9) is added here later.
import { readServerEnv } from '../../server/env.ts'
import type { IdentityProvider } from './identity-provider.ts'
import { LocalTestProvider } from './local-test-provider.ts'
import { NeonAuthProvider } from './neon-auth-provider.ts'

export type { IdentityProvider, VerifiedIdentity } from './identity-provider.ts'
export { IdentityProviderError, TEST_ACCOUNT_DOMAIN, testAccountEmail } from './identity-provider.ts'

/** True only on a developer's machine: not on Vercel and not a production build. */
export function isLocalDevelopment(source: Record<string, string | undefined> = process.env): boolean {
  const env = readServerEnv(source)
  return env.VERCEL_ENV === undefined && env.NODE_ENV !== 'production'
}

/** Null when no provider is configured: sign-in then answers "not available". */
export function createIdentityProvider(source: Record<string, string | undefined> = process.env): IdentityProvider | null {
  const env = readServerEnv(source)
  if (env.NEON_AUTH_BASE_URL) return new NeonAuthProvider({ baseUrl: env.NEON_AUTH_BASE_URL })
  if (env.LOCAL_TEST_ACCOUNTS_PASSWORD && isLocalDevelopment(source)) return new LocalTestProvider(env.LOCAL_TEST_ACCOUNTS_PASSWORD)
  return null
}
