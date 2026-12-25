// /api/v1 routes for the work queue and staff actions (ticket 7, ARCHITECTURE §4).
// Plain Request → Response functions over review.ts, so the routes stay thin
// and the tests drive exactly what the deployment runs. The private log gets
// ids and outcomes only, never a comment (it may hold medical detail).
import { channelOf } from './applications-api.ts'
import { MESSAGES, sameOrigin, withApiAuth, type AuthDeps } from './auth/handlers.ts'
import { PAGE_ROLES } from '../lib/pages.ts'
import { actOnApplication, listQueue, ReviewError, type ReviewErrorCode } from './review.ts'

const json = (body: unknown, status: number, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { 'cache-control': 'no-store', ...headers } })

const STATUS: Record<ReviewErrorCode, number> = {
  not_found: 404,
  not_your_step: 403,
  invalid: 400,
  conflict: 409,
  not_yet_available: 409,
}

const defaultLog = (event: Record<string, unknown>) => console.info(JSON.stringify(event))

/** GET /api/v1/queue: applications waiting at a step I hold, in my RC and service scope, oldest first. */
export function handleQueue(request: Request, deps: AuthDeps): Promise<Response> {
  return withApiAuth(request, deps, PAGE_ROLES['/queue'], async (p, db) => json({ items: await listQueue(db, p) }, 200))
}

/**
 * POST /api/v1/applications/{id}/actions: `{ action, reasonCode?, comment? }`.
 * With `approvedAmount` for `approve`, and `paidOn` and `paymentReference` for `mark_paid`.
 */
export function handleAction(request: Request, deps: AuthDeps, id: string): Promise<Response> {
  const log = deps.log ?? defaultLog
  if (!sameOrigin(request)) return Promise.resolve(json({ error: MESSAGES.forbidden }, 403))
  return withApiAuth(request, deps, PAGE_ROLES['/queue'], async (p, db) => {
    if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) return json({ error: 'Send the action as JSON.' }, 400)
    let body: unknown
    try {
      body = await request.json()
    } catch {
      return json({ error: 'The action could not be read.' }, 400)
    }
    try {
      const result = await actOnApplication(db, p, id, body as never, channelOf(request))
      log({ event: 'workflow_action', outcome: 'ok', applicationId: id, userId: p.userId, toStatus: result.status })
      return json(result, 200)
    } catch (e) {
      if (e instanceof ReviewError) {
        log({ event: 'workflow_action', outcome: 'refused', applicationId: id.slice(0, 40), userId: p.userId, refusal: e.refusal ?? e.code })
        return json({ error: e.message, refusal: e.code === 'not_found' ? undefined : (e.refusal ?? undefined) }, STATUS[e.code])
      }
      throw e
    }
  })
}
