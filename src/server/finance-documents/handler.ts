// GET /api/v1/applications/{id}/finance-documents/{templateCode} (ticket 17).
// Returns the PDF (e.g. the Kew.8) for HR and Finance in the application's RC
// and service scope. Refusals: 401 signed out, 403 a role that never prints,
// 404 anything the caller may not see, 409 not yet approved and sent to Finance.
import { z } from 'zod'
import { withApiAuth, type AuthDeps } from '../auth/handlers.ts'
import { channelOf, printFinanceDocument } from './service.ts'

const params = z.object({ id: z.uuid(), templateCode: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/) })

const noStore = { 'cache-control': 'no-store' }

export function handleFinanceDocument(request: Request, deps: AuthDeps, raw: { id: string; templateCode: string }): Promise<Response> {
  return withApiAuth(request, deps, ['verifier', 'approver', 'finance'], async (principal, db) => {
    const p = params.safeParse(raw)
    if (!p.success) return Response.json({ error: 'Not found.' }, { status: 404, headers: noStore })
    const result = await printFinanceDocument(db, principal, p.data.id, p.data.templateCode, { channel: channelOf(request), now: deps.now?.() })
    if (!result.ok) return Response.json({ error: result.message }, { status: result.refusal === 'not_found' ? 404 : 409, headers: noStore })
    return new Response(new Uint8Array(result.pdf), {
      status: 200,
      headers: {
        ...noStore,
        'content-type': 'application/pdf',
        'content-disposition': `attachment; filename="${result.fileName}"`,
        'x-content-type-options': 'nosniff',
      },
    })
  })
}
