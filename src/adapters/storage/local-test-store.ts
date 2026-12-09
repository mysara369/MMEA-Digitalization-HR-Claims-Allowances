// Local development and tests only: keeps files in memory (or a temp folder)
// and signs links to a dev-only route with an HMAC. Never chosen on Vercel or
// in a production build (see createDocumentStore).
import { createHmac, timingSafeEqual } from 'node:crypto'
import { DocumentStoreError, type DocumentStore } from './document-store.ts'

interface Stored {
  bytes: Uint8Array
  contentType: string
}

/** One shared map per process, so the dev-only file route sees what the upload route stored. */
const shared = new Map<string, Stored>()

export const LOCAL_FILE_ROUTE = '/api/local-files'

export class LocalTestStore implements DocumentStore {
  readonly storeName = 'local-test'

  private readonly secret: string
  private readonly files: Map<string, Stored>
  constructor(secret: string, opts: { files?: Map<string, Stored> } = {}) {
    this.secret = secret
    this.files = opts.files ?? shared
  }

  async put(key: string, bytes: Uint8Array, contentType: string): Promise<void> {
    if (this.files.has(key)) throw new DocumentStoreError('conflict')
    this.files.set(key, { bytes: new Uint8Array(bytes), contentType })
  }

  async signedLink(key: string, validUntil: Date): Promise<string> {
    if (!this.files.has(key)) throw new DocumentStoreError('not_found')
    const exp = String(validUntil.getTime())
    // Same-origin path: the dev server serves it (src/routes/api/local-files.ts).
    return `${LOCAL_FILE_ROUTE}?${new URLSearchParams({ key, exp, sig: this.sign(key, exp) })}`
  }

  /** The file behind a link this store signed, or null if the link is wrong or expired. */
  read(key: string, exp: string, sig: string, now: Date = new Date()): Stored | null {
    if (!/^\d{1,15}$/.test(exp) || Number(exp) <= now.getTime()) return null
    const want = Buffer.from(this.sign(key, exp))
    const got = Buffer.from(sig)
    if (want.length !== got.length || !timingSafeEqual(want, got)) return null
    return this.files.get(key) ?? null
  }

  private sign(key: string, exp: string): string {
    return createHmac('sha256', this.secret).update(`local-file:${key}:${exp}`).digest('base64url')
  }
}
