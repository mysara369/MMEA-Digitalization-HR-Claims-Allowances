import { createFileRoute } from '@tanstack/react-router'
import { handleRemoveDocument } from '~/server/applications-api'
import { withApplicationDeps } from '~/server/applications-deps'

// DELETE /api/v1/applications/{id}/documents/{documentId}: take a document off a draft; the file is kept (ticket 6).
export const Route = createFileRoute('/api/v1/applications/$id/documents/$documentId')({
  server: { handlers: { DELETE: ({ request, params }) => withApplicationDeps((deps) => handleRemoveDocument(request, deps, params.id, params.documentId)) } },
})
