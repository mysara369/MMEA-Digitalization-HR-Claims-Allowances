import { createFileRoute } from '@tanstack/react-router'
import { handleUpload } from '~/server/applications-api'
import { withApplicationDeps } from '~/server/applications-deps'

// POST /api/v1/applications/{id}/documents (ARCHITECTURE §4): upload, with type and size limits, rate-limited (ticket 6).
export const Route = createFileRoute('/api/v1/applications/$id/documents/')({
  server: { handlers: { POST: ({ request, params }) => withApplicationDeps((deps) => handleUpload(request, deps, params.id)) } },
})
