import { createFileRoute } from '@tanstack/react-router'
import { isLocalDevelopment } from '~/adapters/identity'
import { LocalTestStore } from '~/adapters/storage/local-test-store'
import { readServerEnv } from '~/server/env'

// Local development only: serves a file from the in-memory test store when
// the link's signature and expiry check out. Answers 404 on Vercel and in any
// production build, where documents live in private Blob storage.
export const Route = createFileRoute('/api/local-files')({
  server: {
    handlers: {
      GET: ({ request }) => {
        const env = readServerEnv()
        if (!isLocalDevelopment() || !env.SESSION_SECRET) return new Response('Not found', { status: 404 })
        const q = new URL(request.url).searchParams
        const file = new LocalTestStore(env.SESSION_SECRET).read(q.get('key') ?? '', q.get('exp') ?? '', q.get('sig') ?? '')
        if (!file) return new Response('Not found', { status: 404 })
        return new Response(new Uint8Array(file.bytes), {
          headers: { 'content-type': file.contentType, 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff', 'content-disposition': 'inline' },
        })
      },
    },
  },
})
