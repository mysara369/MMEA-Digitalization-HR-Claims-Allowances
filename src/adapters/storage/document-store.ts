// The one object-storage interface (ARCHITECTURE §7; ticket 6). Domain code
// depends on this and nothing else, so the pilot's Vercel Blob store can be
// replaced (for example by storage MMEA ICT approves for real data, decision
// 8) with a new class plus one line in `createDocumentStore()`.
//
// Rules every implementation keeps:
// - The store is private: no object is readable without a signed link.
// - Keys are chosen by the server and hold no personal data or file names.
// - A signed link is short-lived, for one object, read only, and is never
//   logged or stored.
// - There is no delete: removing a document from a draft only marks its row
//   (retention is decision 12).

export interface DocumentStore {
  /** Shown in private logs, e.g. "vercel-blob". */
  readonly storeName: string
  /** Stores the bytes under `key`. Refuses to overwrite an existing key. */
  put(key: string, bytes: Uint8Array, contentType: string): Promise<void>
  /** A read-only link to one object, valid until `validUntil`. */
  signedLink(key: string, validUntil: Date): Promise<string>
}

/**
 * Storage could not be reached or refused the request. The message is
 * generic on purpose: it never carries a key, a link or a response body.
 */
export class DocumentStoreError extends Error {
  readonly reason: 'unavailable' | 'conflict' | 'not_found'
  constructor(reason: 'unavailable' | 'conflict' | 'not_found') {
    super(`Document store error: ${reason}`)
    this.name = 'DocumentStoreError'
    this.reason = reason
  }
}
