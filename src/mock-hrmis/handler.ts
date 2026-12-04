// Mock HRMIS API, /mock-hrmis/v1 (ARCHITECTURE §2.2, §4). Read-only: it
// answers GET and refuses every other method, like the real HRMIS will for
// eHARMONY. It is a plain Request → Response function so the route and the
// tests run the same code over real HTTP.
import { timingSafeEqual } from 'node:crypto'
import { mockHrmisData } from './dataset.ts'

export const MOCK_HRMIS_PREFIX = '/mock-hrmis/v1'
export const MAX_PAGE_SIZE = 200

export interface MockHrmisConfig {
  /** Shared key the adapter must send as a bearer token. */
  apiKey?: string
  /** On a deployed environment the mock refuses to serve without a key, so synthetic personnel are never open to the internet. */
  requireKey: boolean
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return Response.json(body, { status, headers: { 'cache-control': 'no-store', ...headers } })
}

const notFound = () => json({ error: 'not_found' }, 404)

function keyMatches(header: string | null, key: string): boolean {
  const presented = header?.startsWith('Bearer ') ? header.slice('Bearer '.length) : ''
  const a = Buffer.from(presented)
  const b = Buffer.from(key)
  return a.length === b.length && timingSafeEqual(a, b)
}

function pageParams(url: URL): { page: number; pageSize: number } | null {
  const page = Number(url.searchParams.get('page') ?? '1')
  const pageSize = Number(url.searchParams.get('pageSize') ?? String(MAX_PAGE_SIZE))
  if (!Number.isInteger(page) || page < 1 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > MAX_PAGE_SIZE) return null
  return { page, pageSize }
}

export async function handleMockHrmisRequest(request: Request, config: MockHrmisConfig): Promise<Response> {
  if (request.method !== 'GET') {
    return json({ error: 'method_not_allowed', detail: 'HRMIS is the System of Record. This API is read-only.' }, 405, { allow: 'GET' })
  }
  if (config.apiKey) {
    if (!keyMatches(request.headers.get('authorization'), config.apiKey)) return json({ error: 'unauthorized' }, 401)
  } else if (config.requireKey) {
    return json({ error: 'not_configured' }, 503)
  }

  const url = new URL(request.url)
  if (!url.pathname.startsWith(`${MOCK_HRMIS_PREFIX}/`)) return notFound()
  const parts = url.pathname.slice(MOCK_HRMIS_PREFIX.length + 1).split('/').map(decodeURIComponent)
  const data = mockHrmisData()

  // GET /personnel/{serviceNo}
  if (parts.length === 2 && parts[0] === 'personnel') {
    const officer = data.officers.get(parts[1]!)
    return officer ? json(officer) : notFound()
  }
  // GET /personnel/{serviceNo}/dependants
  if (parts.length === 3 && parts[0] === 'personnel' && parts[2] === 'dependants') {
    const deps = data.dependants.get(parts[1]!)
    return deps ? json({ serviceNo: parts[1], items: deps }) : notFound()
  }
  // GET /rcs/{rcCode}/personnel?page=&pageSize=
  if (parts.length === 3 && parts[0] === 'rcs' && parts[2] === 'personnel') {
    const all = data.byRc.get(parts[1]!)
    if (!all) return notFound()
    const p = pageParams(url)
    if (!p) return json({ error: 'bad_request', detail: `page >= 1, 1 <= pageSize <= ${MAX_PAGE_SIZE}` }, 400)
    const start = (p.page - 1) * p.pageSize
    const items = all.slice(start, start + p.pageSize)
    const nextPage = start + p.pageSize < all.length ? p.page + 1 : null
    return json({ rcCode: parts[1], total: all.length, page: p.page, nextPage, items })
  }
  return notFound()
}
