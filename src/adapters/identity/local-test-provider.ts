// LocalTestProvider: lets a developer sign in as the synthetic test accounts on
// their own machine before Neon Auth is set up for their branch. It knows only
// the seeded `SYN-` accounts and one shared password from the local env.
// createIdentityProvider() never picks it on Vercel or in a production build.
import { timingSafeEqual, createHash } from 'node:crypto'
import { SYNTHETIC_USERS } from '../../db/seed.ts'
import { testAccountEmail, type IdentityProvider, type VerifiedIdentity } from './identity-provider.ts'

/** `users.auth_subject` of a local test account. */
export function localSubject(serviceNo: string): string {
  return `local:${serviceNo}`
}

const digest = (s: string) => createHash('sha256').update(s).digest()

export class LocalTestProvider implements IdentityProvider {
  readonly providerName = 'local-test'
  readonly #password: string

  constructor(password: string) {
    this.#password = password
  }

  async verifyPassword(email: string, password: string): Promise<VerifiedIdentity | null> {
    const user = SYNTHETIC_USERS.find((u) => testAccountEmail(u.serviceNo) === email)
    // Compare even when the account is unknown, so timing doesn't tell them apart.
    const ok = timingSafeEqual(digest(password), digest(this.#password))
    return user && ok ? { subject: localSubject(user.serviceNo) } : null
  }
}
