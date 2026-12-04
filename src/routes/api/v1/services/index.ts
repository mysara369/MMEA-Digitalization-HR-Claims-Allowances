import { createFileRoute } from '@tanstack/react-router'
import { authDepsFromEnv } from '~/server/auth/deps'
import { handleListServices } from '~/server/services-api'

// GET /api/v1/services (ARCHITECTURE §4): services, the rules in force and guidelines. Any signed-in user.
export const Route = createFileRoute('/api/v1/services/')({
  server: { handlers: { GET: ({ request }) => handleListServices(request, authDepsFromEnv()) } },
})
