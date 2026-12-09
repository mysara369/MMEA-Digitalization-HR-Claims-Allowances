// Picks the document store for this deployment (ARCHITECTURE §7). The pilot
// uses a private Vercel Blob store; local development uses the in-memory test
// store. Anything else answers "not available" rather than storing files
// somewhere unapproved.
import { isLocalDevelopment } from '../identity/index.ts'
import { LocalTestStore } from './local-test-store.ts'
import { VercelBlobStore } from './vercel-blob-store.ts'
import type { DocumentStore } from './document-store.ts'

export type { DocumentStore } from './document-store.ts'
export { DocumentStoreError } from './document-store.ts'

export function createDocumentStore(source: Record<string, string | undefined> = process.env): DocumentStore | null {
  const storeId = source.BLOB_STORE_ID?.trim()
  const token = source.BLOB_READ_WRITE_TOKEN?.trim()
  if (storeId || token) return new VercelBlobStore({ ...(storeId ? { storeId } : {}), ...(token ? { token } : {}) })
  const secret = source.SESSION_SECRET?.trim()
  if (isLocalDevelopment(source) && secret) return new LocalTestStore(secret)
  return null
}
