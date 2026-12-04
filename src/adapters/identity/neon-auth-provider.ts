// NeonAuthProvider: checks a password against Neon Auth (managed Better Auth)
// from the server, so the browser never talks to the identity service and the
// server can rate-limit and keep its errors generic (ARCHITECTURE §3, §7).
import { z } from 'zod'
import { IdentityProviderError, type IdentityProvider, type VerifiedIdentity } from './identity-provider.ts'

const signInResponse = z.object({ user: z.object({ id: z.string().min(1) }) })

export interface NeonAuthProviderOptions {
  /** NEON_AUTH_BASE_URL, e.g. https://ep-xxx.neonauth.ap-southeast-1.aws.neon.tech/neondb/auth */
  baseUrl: string
  timeoutMs?: number
  fetch?: typeof fetch
}

export class NeonAuthProvider implements IdentityProvider {
  readonly providerName = 'neon-auth'
  readonly #baseUrl: string
  readonly #timeoutMs: number
  readonly #fetch: typeof fetch

  constructor(opts: NeonAuthProviderOptions) {
    this.#baseUrl = opts.baseUrl.replace(/\/+$/, '')
    this.#timeoutMs = opts.timeoutMs ?? 5000
    this.#fetch = opts.fetch ?? fetch
  }

  async verifyPassword(email: string, password: string, ctx: { origin: string }): Promise<VerifiedIdentity | null> {
    let res: Response
    try {
      res = await this.#fetch(`${this.#baseUrl}/sign-in/email`, {
        method: 'POST',
        // Neon Auth only accepts requests from the branch's trusted domains.
        headers: { 'content-type': 'application/json', accept: 'application/json', origin: ctx.origin },
        body: JSON.stringify({ email, password, rememberMe: false }),
        redirect: 'manual',
        signal: AbortSignal.timeout(this.#timeoutMs),
      })
    } catch {
      // Network error or timeout. The error text could echo the URL; drop it.
      throw new IdentityProviderError('unavailable')
    }
    // 400/401/403/404/422: bad credentials, unknown account, unverified email...
    // all mean "no", and all look the same to the caller. 429 and 5xx mean the
    // service couldn't answer.
    if (res.status === 429 || res.status >= 500) throw new IdentityProviderError('unavailable')
    if (res.status >= 400) return null
    if (res.status !== 200) throw new IdentityProviderError('bad_response')
    let body: unknown
    try {
      body = await res.json()
    } catch {
      throw new IdentityProviderError('bad_response')
    }
    const parsed = signInResponse.safeParse(body)
    if (!parsed.success) throw new IdentityProviderError('bad_response')
    return { subject: parsed.data.user.id }
  }
}
