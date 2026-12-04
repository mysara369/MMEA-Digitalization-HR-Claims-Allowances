// Refreshes eHARMONY's read-only copy of an officer from HRMIS (ARCHITECTURE
// §2.1). This is the ONLY code that writes personnel_ref (apart from the
// synthetic seed), and no route calls it directly: sign-in (ticket 3) and the
// users admin (ticket 12) will call it on the server. A static test enforces
// this (tests/ticket-02-personnel-adapter.test.ts).
//
// Only the §2.1 fields are copied: service number, name, RC, grade, post.
// Dependants are never copied; they are read on demand.
import { eq } from 'drizzle-orm'
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core'
import type { PersonnelSource } from '../adapters/personnel/personnel-source.ts'
import * as schema from '../db/schema.ts'

type Db = PgDatabase<PgQueryResultHKT, typeof schema>

export type PersonnelRef = typeof schema.personnelRef.$inferSelect

export type RefreshResult =
  | { status: 'refreshed'; personnel: PersonnelRef }
  /** HRMIS has no such officer. An existing copy is left alone (users reference it); the caller decides, e.g. sign-in refuses. */
  | { status: 'not_found' }

export class UnknownRcError extends Error {
  constructor(readonly rcCode: string) {
    super(`HRMIS returned RC ${rcCode}, which eHARMONY does not know`)
    this.name = 'UnknownRcError'
  }
}

export async function refreshPersonnelRef(db: Db, source: PersonnelSource, serviceNo: string, now: Date = new Date()): Promise<RefreshResult> {
  const p = await source.getByServiceNo(serviceNo)
  if (!p) return { status: 'not_found' }

  const [rc] = await db
    .select({ id: schema.responsibilityCentres.id })
    .from(schema.responsibilityCentres)
    .where(eq(schema.responsibilityCentres.code, p.rcCode))
  if (!rc) throw new UnknownRcError(p.rcCode)

  const values = { fullName: p.fullName, rcId: rc.id, grade: p.grade, post: p.post, source: source.sourceName, syncedAt: now }
  const [row] = await db
    .insert(schema.personnelRef)
    .values({ serviceNo: p.serviceNo, ...values })
    .onConflictDoUpdate({ target: schema.personnelRef.serviceNo, set: values })
    .returning()
  return { status: 'refreshed', personnel: row! }
}
