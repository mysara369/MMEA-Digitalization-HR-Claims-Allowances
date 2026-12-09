import { createFileRoute } from '@tanstack/react-router'
import { handleSubmit } from '~/server/applications-api'
import { withApplicationDeps } from '~/server/applications-deps'

// POST /api/v1/applications/{id}/submit (ARCHITECTURE §4): completeness check, then Submitted (ticket 6).
export const Route = createFileRoute('/api/v1/applications/$id/submit')({
  server: { handlers: { POST: ({ request, params }) => withApplicationDeps((deps) => handleSubmit(request, deps, params.id)) } },
})
