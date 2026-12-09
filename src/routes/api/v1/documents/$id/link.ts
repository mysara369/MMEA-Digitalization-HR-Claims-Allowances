import { createFileRoute } from '@tanstack/react-router'
import { handleDocumentLink } from '~/server/applications-api'
import { withApplicationDeps } from '~/server/applications-deps'

// GET /api/v1/documents/{id}/link (ARCHITECTURE §4): 5-minute signed link after the role and sensitivity check (ticket 6).
export const Route = createFileRoute('/api/v1/documents/$id/link')({
  server: { handlers: { GET: ({ request, params }) => withApplicationDeps((deps) => handleDocumentLink(request, deps, params.id)) } },
})
