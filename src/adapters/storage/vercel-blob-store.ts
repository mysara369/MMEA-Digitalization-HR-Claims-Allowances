// Pilot storage: a PRIVATE Vercel Blob store in Singapore (sin1), next to the
// Neon database and the app's functions (decision of 9 Dec 2026, ARCHITECTURE
// §7). Synthetic documents only until MMEA ICT approves hosting for real
// data (decision 8).
//
// Auth: on Vercel the SDK uses the deployment's short-lived OIDC token with
// BLOB_STORE_ID, which Vercel adds when the store is connected to the
// project, so there is no long-lived key to leak. BLOB_READ_WRITE_TOKEN is
// accepted as a fallback for local development against a real store.
import { issueSignedToken, presignUrl, put } from '@vercel/blob'
import { DocumentStoreError, type DocumentStore } from './document-store.ts'

/**
 * Private files never sit in Vercel's CDN cache for long. The minimum the
 * API accepts is 60 seconds; links last 5 minutes anyway.
 */
const CACHE_SECONDS = 60

export class VercelBlobStore implements DocumentStore {
  readonly storeName = 'vercel-blob'

  private readonly auth: { token?: string; storeId?: string }
  constructor(auth: { token?: string; storeId?: string } = {}) {
    this.auth = auth
  }

  async put(key: string, bytes: Uint8Array, contentType: string): Promise<void> {
    try {
      await put(key, Buffer.from(bytes), {
        access: 'private',
        contentType,
        addRandomSuffix: false,
        allowOverwrite: false,
        cacheControlMaxAge: CACHE_SECONDS,
        ...this.auth,
      })
    } catch {
      // Keys are random, so an existing key means a fault, not a retry case.
      throw new DocumentStoreError('unavailable')
    }
  }

  async signedLink(key: string, validUntil: Date): Promise<string> {
    try {
      // The delegation is scoped to this one object and to reading it.
      const token = await issueSignedToken({ pathname: key, operations: ['get'], validUntil: validUntil.getTime(), ...this.auth })
      // useCache false: read from origin storage, so no cached copy outlives the link.
      const { presignedUrl } = await presignUrl(token, { operation: 'get', pathname: key, access: 'private', validUntil: validUntil.getTime(), useCache: false })
      return presignedUrl
    } catch {
      throw new DocumentStoreError('unavailable')
    }
  }
}
