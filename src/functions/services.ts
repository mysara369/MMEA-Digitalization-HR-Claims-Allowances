import { createServerFn } from '@tanstack/react-start'
import { getRequest } from '@tanstack/react-start/server'
import { authDepsFromEnv } from '~/server/auth/deps'
import { authenticate } from '~/server/auth/handlers'
import { listServices, type ServiceView } from '~/server/services'

/**
 * Runs on the server: checks the session again (the page guard is not
 * enough on its own) and reads the services and rules in force from the database.
 */
export const fetchServices = createServerFn({ method: 'GET' }).handler(async (): Promise<{ services: ServiceView[] } | { signedOut: true }> => {
  const deps = authDepsFromEnv()
  const principal = await authenticate(getRequest(), deps)
  if (!principal || !deps.db) return { signedOut: true }
  return { services: await listServices(deps.db) }
})
