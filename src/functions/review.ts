import { createServerFn } from '@tanstack/react-start'
import { getRequest } from '@tanstack/react-start/server'
import { z } from 'zod'
import { authDepsFromEnv } from '~/server/auth/deps'
import { authenticate } from '~/server/auth/handlers'
import { getReview, listQueue, ReviewError, type QueueItem, type ReviewView } from '~/server/review'

// Page data for the Work queue and Application review (ticket 7). Each runs on
// the server and checks the session and scope again; actions go through /api/v1.

function depsOrFail() {
  const deps = authDepsFromEnv()
  if (!deps.db) throw new Error('The work queue is not available right now. Please try again later.')
  return deps as typeof deps & { db: NonNullable<typeof deps.db> }
}

export const fetchQueue = createServerFn({ method: 'GET' }).handler(async (): Promise<{ items: QueueItem[]; now: string } | { signedOut: true }> => {
  const deps = depsOrFail()
  const p = await authenticate(getRequest(), deps)
  if (!p) return { signedOut: true }
  return { items: await listQueue(deps.db, p), now: new Date().toISOString() }
})

export const fetchReview = createServerFn({ method: 'GET' })
  .validator(z.object({ id: z.string().max(64) }))
  .handler(async ({ data }): Promise<{ review: ReviewView } | { signedOut: true } | { notFound: true }> => {
    const deps = depsOrFail()
    const p = await authenticate(getRequest(), deps)
    if (!p) return { signedOut: true }
    try {
      return { review: await getReview(deps.db, p, data.id) }
    } catch (e) {
      if (e instanceof ReviewError && e.code === 'not_found') return { notFound: true }
      throw e
    }
  })
