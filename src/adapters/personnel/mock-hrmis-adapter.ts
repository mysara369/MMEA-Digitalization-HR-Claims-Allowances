// MockHrmisAdapter (ARCHITECTURE §2.2): calls the mock HRMIS API over HTTP, so
// the network boundary is real. A real HRMIS adapter implements the same
// PersonnelSource interface and replaces this one in createPersonnelSource().
import { z } from 'zod'
import { PersonnelSourceError, type Dependant, type Personnel, type PersonnelSource } from './personnel-source.ts'

const personnelSchema = z.object({
  serviceNo: z.string().min(1),
  fullName: z.string().min(1),
  rcCode: z.string().min(1),
  grade: z.string().nullable().optional().transform((v) => v ?? null),
  post: z.string().nullable().optional().transform((v) => v ?? null),
})

const dependantsSchema = z.object({
  items: z.array(
    z.object({
      dependantId: z.string().min(1),
      fullName: z.string().min(1),
      relationship: z.enum(['spouse', 'child']),
    }),
  ),
})

const rcPageSchema = z.object({
  items: z.array(personnelSchema),
  nextPage: z.number().int().positive().nullable(),
})

export interface MockHrmisAdapterOptions {
  /** e.g. https://pilot.example/mock-hrmis/v1 (no trailing slash needed). */
  baseUrl: string
  apiKey?: string
  timeoutMs?: number
  fetch?: typeof fetch
}

/** Most pages a single listByRc will follow; the largest RC fits in a handful. */
const MAX_PAGES = 100

export class MockHrmisAdapter implements PersonnelSource {
  readonly sourceName = 'mock-hrmis'
  readonly #baseUrl: string
  readonly #apiKey?: string
  readonly #timeoutMs: number
  readonly #fetch: typeof fetch

  constructor(opts: MockHrmisAdapterOptions) {
    this.#baseUrl = opts.baseUrl.replace(/\/+$/, '')
    this.#apiKey = opts.apiKey
    this.#timeoutMs = opts.timeoutMs ?? 5000
    this.#fetch = opts.fetch ?? fetch
  }

  async getByServiceNo(serviceNo: string): Promise<Personnel | null> {
    const body = await this.#get(`/personnel/${encodeURIComponent(serviceNo)}`)
    if (body === null) return null
    const p = this.#parse(personnelSchema, body)
    // Never accept a record for someone other than the officer asked for.
    if (p.serviceNo !== serviceNo) throw new PersonnelSourceError('bad_response')
    return p
  }

  async listByRc(rcCode: string): Promise<Personnel[] | null> {
    const out: Personnel[] = []
    let page: number | null = 1
    for (let i = 0; page !== null; i++) {
      if (i >= MAX_PAGES) throw new PersonnelSourceError('bad_response')
      const body = await this.#get(`/rcs/${encodeURIComponent(rcCode)}/personnel?page=${page}`)
      if (body === null) return page === 1 ? null : out
      const parsed = this.#parse(rcPageSchema, body)
      out.push(...parsed.items)
      page = parsed.nextPage
    }
    return out
  }

  async getDependants(serviceNo: string): Promise<Dependant[] | null> {
    const body = await this.#get(`/personnel/${encodeURIComponent(serviceNo)}/dependants`)
    if (body === null) return null
    return this.#parse(dependantsSchema, body).items
  }

  /** GET only: this adapter has no way to send anything to HRMIS. Returns null on 404. */
  async #get(path: string): Promise<unknown> {
    let res: Response
    try {
      res = await this.#fetch(`${this.#baseUrl}${path}`, {
        method: 'GET',
        headers: { accept: 'application/json', ...(this.#apiKey ? { authorization: `Bearer ${this.#apiKey}` } : {}) },
        signal: AbortSignal.timeout(this.#timeoutMs),
      })
    } catch {
      throw new PersonnelSourceError('unavailable')
    }
    if (res.status === 404) return null
    if (res.status === 401 || res.status === 403) throw new PersonnelSourceError('unauthorized', res.status)
    if (!res.ok) throw new PersonnelSourceError('unavailable', res.status)
    try {
      return await res.json()
    } catch {
      throw new PersonnelSourceError('bad_response', res.status)
    }
  }

  #parse<T>(schema: z.ZodType<T>, body: unknown): T {
    const r = schema.safeParse(body)
    if (!r.success) throw new PersonnelSourceError('bad_response')
    return r.data
  }
}
