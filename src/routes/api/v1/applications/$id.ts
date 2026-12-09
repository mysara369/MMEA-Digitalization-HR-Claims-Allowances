import { createFileRoute } from '@tanstack/react-router'
import { handleGetApplication, handleSaveDraft } from '~/server/applications-api'
import { withApplicationDeps } from '~/server/applications-deps'

// GET /api/v1/applications/{id}: own application. PATCH: save the draft (ticket 6).
export const Route = createFileRoute('/api/v1/applications/$id')({
  server: {
    handlers: {
      GET: ({ request, params }) => withApplicationDeps((deps) => handleGetApplication(request, deps, params.id)),
      PATCH: ({ request, params }) => withApplicationDeps((deps) => handleSaveDraft(request, deps, params.id)),
    },
  },
})
