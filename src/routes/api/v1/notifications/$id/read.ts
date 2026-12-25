import { createFileRoute } from '@tanstack/react-router'
import { authDepsFromEnv } from '~/server/auth/deps'
import { handleNotificationRead } from '~/server/notifications-api'

// POST /api/v1/notifications/{id}/read (ARCHITECTURE §4): the recipient only (ticket 10).
export const Route = createFileRoute('/api/v1/notifications/$id/read')({
  server: { handlers: { POST: ({ request, params }) => handleNotificationRead(request, authDepsFromEnv(), params.id) } },
})
