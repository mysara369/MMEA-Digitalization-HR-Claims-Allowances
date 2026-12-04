// IdentityProvider (ARCHITECTURE §3 Sign in, §7 Neon Auth). eHARMONY asks one
// question of the identity service: "is this password right for this account,
// and if so, who is it?". The pilot answers it with Neon Auth; the identity
// source for real data (decision 9) implements the same interface later.

export interface VerifiedIdentity {
  /** The identity service's stable id for the account. Matched to `users.auth_subject`. */
  subject: string
}

export interface IdentityProvider {
  readonly providerName: string
  /**
   * Checks the credentials. Returns null for a wrong password, an unknown
   * account or any other refusal: the caller must not be able to tell them
   * apart. Throws IdentityProviderError only when the service can't answer.
   */
  verifyPassword(email: string, password: string, ctx: { origin: string }): Promise<VerifiedIdentity | null>
}

/** The identity service couldn't answer (down, timed out, malformed reply). Never carries a credential. */
export class IdentityProviderError extends Error {
  readonly reason: 'unavailable' | 'bad_response'
  constructor(reason: 'unavailable' | 'bad_response') {
    super(`identity provider ${reason}`)
    this.reason = reason
    this.name = 'IdentityProviderError'
  }
}

/** Email addresses of the synthetic test accounts: `syn-0001@eharmony.test` ↔ `SYN-0001`. */
export const TEST_ACCOUNT_DOMAIN = 'eharmony.test'

export function testAccountEmail(serviceNo: string): string {
  return `${serviceNo.toLowerCase()}@${TEST_ACCOUNT_DOMAIN}`
}
