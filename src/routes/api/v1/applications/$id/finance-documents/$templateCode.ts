import { createFileRoute } from '@tanstack/react-router'
import { authDepsFromEnv } from '~/server/auth/deps'
import { handleFinanceDocument } from '~/server/finance-documents/handler'

// GET /api/v1/applications/{id}/finance-documents/{templateCode} (ARCHITECTURE §4, ticket 17):
// a Finance print document such as the Kew.8, as a PDF. HR verifier and Finance in scope; never the applicant.
export const Route = createFileRoute('/api/v1/applications/$id/finance-documents/$templateCode')({
  server: { handlers: { GET: ({ request, params }) => handleFinanceDocument(request, authDepsFromEnv(), params) } },
})
