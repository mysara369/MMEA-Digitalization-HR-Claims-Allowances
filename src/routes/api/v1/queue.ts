import { createFileRoute } from '@tanstack/react-router'
import { authDepsFromEnv } from '~/server/auth/deps'
import { handleQueue } from '~/server/auth/handlers'

// GET /api/v1/queue (ARCHITECTURE §4): verifier, approver and Finance only.
// Ticket 3 adds the guard; ticket 7 returns the routed items.
export const Route = createFileRoute('/api/v1/queue')({
  server: { handlers: { GET: ({ request }) => handleQueue(request, authDepsFromEnv()) } },
})
