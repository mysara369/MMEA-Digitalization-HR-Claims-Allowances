import { createFileRoute } from '@tanstack/react-router'
import { authDepsFromEnv } from '~/server/auth/deps'
import { handleQueue } from '~/server/review-api'

// GET /api/v1/queue (ARCHITECTURE §4): verifier, approver and Finance only.
// Applications waiting at a step the caller holds, in their RC and service scope (ticket 7).
export const Route = createFileRoute('/api/v1/queue')({
  server: { handlers: { GET: ({ request }) => handleQueue(request, authDepsFromEnv()) } },
})
