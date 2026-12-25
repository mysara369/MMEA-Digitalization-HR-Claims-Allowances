import { createServerFn } from '@tanstack/react-start'
import { getRequest } from '@tanstack/react-start/server'
import { z } from 'zod'
import { authDepsFromEnv } from '~/server/auth/deps'
import { authenticate } from '~/server/auth/handlers'
import { ApplicationError, getOwnApplication, listOwnApplications, type ApplicationSummary, type OwnApplicationView } from '~/server/applications'
import { listServices } from '~/server/services'

// Page data for My applications and New application (ticket 6). Each runs on
// the server and checks the session again; writes go through /api/v1.

function depsOrFail() {
  const deps = authDepsFromEnv()
  if (!deps.db) throw new Error('Applications are not available right now. Please try again later.')
  return deps as typeof deps & { db: NonNullable<typeof deps.db> }
}

export const fetchMyApplications = createServerFn({ method: 'GET' }).handler(async (): Promise<{ applications: ApplicationSummary[] } | { signedOut: true }> => {
  const deps = depsOrFail()
  const p = await authenticate(getRequest(), deps)
  if (!p) return { signedOut: true }
  return { applications: await listOwnApplications(deps.db, p) }
})

/** The services an applicant can start now: open, with rules in force. */
export const fetchStartableServices = createServerFn({ method: 'GET' }).handler(
  async (): Promise<{ services: { code: string; name: string; description: string | null }[] } | { signedOut: true }> => {
    const deps = depsOrFail()
    const p = await authenticate(getRequest(), deps)
    if (!p) return { signedOut: true }
    const all = await listServices(deps.db)
    return { services: all.filter((s) => s.availability === 'open').map((s) => ({ code: s.code, name: s.name, description: s.description })) }
  },
)

export const fetchApplication = createServerFn({ method: 'GET' })
  .validator(z.object({ id: z.string().max(64) }))
  .handler(async ({ data }): Promise<{ application: OwnApplicationView } | { signedOut: true } | { notFound: true } | { unavailable: string }> => {
    const deps = depsOrFail()
    const p = await authenticate(getRequest(), deps)
    if (!p) return { signedOut: true }
    try {
      return { application: await getOwnApplication(deps.db, p, data.id) }
    } catch (e) {
      if (e instanceof ApplicationError && e.code === 'not_found') return { notFound: true }
      // The service's rules are no longer in force: say so instead of failing the page.
      if (e instanceof ApplicationError && e.code === 'service_closed') return { unavailable: e.message }
      throw e
    }
  })
