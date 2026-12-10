import { createFileRoute } from '@tanstack/react-router'
import { withApplicationDeps } from '~/server/applications-deps'
import { handleAction } from '~/server/review-api'

// POST /api/v1/applications/{id}/actions (ARCHITECTURE §4): verify or return at a verifier step (ticket 7).
// Uses the transactional client: the action locks the row and writes the status and its audit event together.
export const Route = createFileRoute('/api/v1/applications/$id/actions')({
  server: { handlers: { POST: ({ request, params }) => withApplicationDeps((deps) => handleAction(request, deps, params.id)) } },
})
