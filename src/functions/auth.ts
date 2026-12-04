import { redirect } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { getRequest } from '@tanstack/react-start/server'
import { z } from 'zod'
import { authDepsFromEnv } from '~/server/auth/deps'
import { authenticate, pageAccess } from '~/server/auth/handlers'
import { GUARDED_PAGES, type GuardedPage } from '~/lib/pages'

const pageSchema = z.object({ page: z.enum(GUARDED_PAGES) })

/** Runs on the server: reads the session cookie and the user's roles from the database. */
export const fetchPageAccess = createServerFn({ method: 'GET' })
  .validator(pageSchema)
  .handler(async ({ data }) => pageAccess(await authenticate(getRequest(), authDepsFromEnv()), data.page))

/** For a page's beforeLoad: signed out goes to /sign-in; otherwise the page gets its access. */
export async function guardPage(page: GuardedPage) {
  const access = await fetchPageAccess({ data: { page } })
  if (access.status === 'signed_out') throw redirect({ to: '/sign-in' })
  return { access }
}
