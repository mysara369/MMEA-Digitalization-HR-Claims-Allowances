// GET /api/v1/services and /api/v1/services/{code} (ARCHITECTURE §4; ticket 5).
// Any signed-in user. The page and the API call the same domain functions.
import { withApiAuth, type AuthDeps } from './auth/handlers.ts'
import { getService, listServices, serviceCode } from './services.ts'

const json = (body: unknown, status: number) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } })

export function handleListServices(request: Request, deps: AuthDeps): Promise<Response> {
  return withApiAuth(request, deps, 'any', async (_p, db) => json({ services: await listServices(db) }, 200))
}

export function handleGetService(request: Request, deps: AuthDeps, code: string): Promise<Response> {
  return withApiAuth(request, deps, 'any', async (_p, db) => {
    if (!serviceCode.safeParse(code).success) return json({ error: 'Unknown service.' }, 400)
    const service = await getService(db, code)
    return service ? json({ service }, 200) : json({ error: 'Unknown service.' }, 404)
  })
}
