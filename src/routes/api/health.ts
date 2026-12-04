import { createFileRoute } from '@tanstack/react-router'
import { getHealth } from '~/server/health'

// Public, unauthenticated: build version and DB reachability only (ARCHITECTURE §4).
export const Route = createFileRoute('/api/health')({
  server: {
    handlers: {
      GET: async () => {
        const health = await getHealth()
        return Response.json(health, {
          status: health.database === 'unreachable' ? 503 : 200,
          headers: { 'cache-control': 'no-store' },
        })
      },
    },
  },
})
