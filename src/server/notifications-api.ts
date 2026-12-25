// /api/v1/notifications routes (ticket 10, ARCHITECTURE §4). Any signed-in
// user, for their own notifications only.
import { MESSAGES, sameOrigin, withApiAuth, type AuthDeps } from './auth/handlers.ts'
import { listNotifications, markNotificationRead } from './notifications.ts'

const json = (body: unknown, status: number) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } })

/** GET /api/v1/notifications: mine, newest first, with the unread count. */
export function handleNotifications(request: Request, deps: AuthDeps): Promise<Response> {
  return withApiAuth(request, deps, 'any', async (p, db) => json(await listNotifications(db, p), 200))
}

/** POST /api/v1/notifications/{id}/read: 204, or 404 for one that isn't mine. */
export function handleNotificationRead(request: Request, deps: AuthDeps, id: string): Promise<Response> {
  if (!sameOrigin(request)) return Promise.resolve(json({ error: MESSAGES.forbidden }, 403))
  return withApiAuth(request, deps, 'any', async (p, db) =>
    (await markNotificationRead(db, p, id)) ? new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } }) : json({ error: 'Notification not found.' }, 404),
  )
}
