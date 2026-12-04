import { createFileRoute } from '@tanstack/react-router'
import { authDepsFromEnv } from '~/server/auth/deps'
import { handleGetService } from '~/server/services-api'

// GET /api/v1/services/{id} (ARCHITECTURE §4). The id is the service code, e.g. `a`. Any signed-in user.
export const Route = createFileRoute('/api/v1/services/$id')({
  server: { handlers: { GET: ({ request, params }) => handleGetService(request, authDepsFromEnv(), params.id) } },
})
