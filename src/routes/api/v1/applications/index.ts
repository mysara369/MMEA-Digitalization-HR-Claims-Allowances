import { createFileRoute } from '@tanstack/react-router'
import { handleCreateApplication } from '~/server/applications-api'
import { withApplicationDeps } from '~/server/applications-deps'

// POST /api/v1/applications (ARCHITECTURE §4): start a draft. Applicant (ticket 6).
export const Route = createFileRoute('/api/v1/applications/')({
  server: { handlers: { POST: ({ request }) => withApplicationDeps((deps) => handleCreateApplication(request, deps)) } },
})
