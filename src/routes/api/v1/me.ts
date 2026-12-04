import { createFileRoute } from '@tanstack/react-router'
import { authDepsFromEnv } from '~/server/auth/deps'
import { handleMe } from '~/server/auth/handlers'

// GET /api/v1/me: the signed-in user, their roles and home page (ticket 3).
export const Route = createFileRoute('/api/v1/me')({
  server: { handlers: { GET: ({ request }) => handleMe(request, authDepsFromEnv()) } },
})
