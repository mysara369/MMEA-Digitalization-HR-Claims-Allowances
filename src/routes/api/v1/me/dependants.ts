import { createFileRoute } from '@tanstack/react-router'
import { handleMyDependants } from '~/server/applications-api'
import { withApplicationDeps } from '~/server/applications-deps'

// GET /api/v1/me/dependants (ARCHITECTURE §4): the applicant's own dependants from HRMIS, via the adapter (ticket 6).
export const Route = createFileRoute('/api/v1/me/dependants')({
  server: { handlers: { GET: ({ request }) => withApplicationDeps((deps) => handleMyDependants(request, deps)) } },
})
