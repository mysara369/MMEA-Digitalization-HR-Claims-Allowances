import { createFileRoute } from '@tanstack/react-router'
import { authDepsFromEnv } from '~/server/auth/deps'
import { handleSignOut } from '~/server/auth/handlers'

export const Route = createFileRoute('/api/auth/sign-out')({
  server: { handlers: { POST: ({ request }) => handleSignOut(request, authDepsFromEnv()) } },
})
