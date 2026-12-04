import { createFileRoute } from '@tanstack/react-router'
import { authDepsFromEnv } from '~/server/auth/deps'
import { handleSignIn } from '~/server/auth/handlers'

// Sign in (ARCHITECTURE §3, §4). The server checks the password with the
// identity provider, applies the rate limits and sets the session cookie.
export const Route = createFileRoute('/api/auth/sign-in')({
  server: { handlers: { POST: ({ request }) => handleSignIn(request, authDepsFromEnv()) } },
})
