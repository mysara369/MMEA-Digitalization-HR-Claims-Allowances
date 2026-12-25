import { createFileRoute } from '@tanstack/react-router'
import { authDepsFromEnv } from '~/server/auth/deps'
import { handleNotifications } from '~/server/notifications-api'

// GET /api/v1/notifications (ARCHITECTURE §4): the caller's own, for the header bell (ticket 10).
export const Route = createFileRoute('/api/v1/notifications/')({
  server: { handlers: { GET: ({ request }) => handleNotifications(request, authDepsFromEnv()) } },
})
