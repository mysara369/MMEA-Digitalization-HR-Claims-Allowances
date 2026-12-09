// Synthetic seed (ticket 1). Synthetic data only: no real names, service
// numbers, medical or salary data (AGENTS.md). Every service number starts
// `SYN-`, and the database refuses any that doesn't (personnel_ref_synthetic_only).
//
// The 34 RCs are placeholders with realistic location types. The real RC list
// replaces them once MMEA HR confirms it (it is reference data, not personal data).
// Services, rules and routes: see seed-rules.ts (ticket 4). Closed services
// and guidelines: see seed-guidelines.ts (ticket 5).
import { eq } from 'drizzle-orm'
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core'
import * as schema from './schema.ts'
import { seedServicesPage } from './seed-guidelines.ts'
import { seedServiceRules } from './seed-rules.ts'

type LocationType = (typeof schema.locationType.enumValues)[number]
type Role = (typeof schema.role.enumValues)[number]

/** 1 HQ, 13 state bases, 20 remote stations = 34 RCs. */
export function syntheticRcs(): { code: string; name: string; locationType: LocationType }[] {
  return Array.from({ length: 34 }, (_, i) => {
    const n = i + 1
    const locationType: LocationType = n === 1 ? 'hq' : n <= 14 ? 'state_base' : 'remote_station'
    const label = locationType === 'hq' ? 'HQ' : locationType === 'state_base' ? 'State base' : 'Remote station'
    const code = `RC${String(n).padStart(2, '0')}`
    return { code, name: `Synthetic ${label} ${code}`, locationType }
  })
}

/** Test users, one per role, plus a second applicant and one in another RC for cross-user tests. */
export const SYNTHETIC_USERS: { serviceNo: string; fullName: string; rc: string; grade: string; post: string; roles: { role: Role; rc: string | null }[] }[] = [
  { serviceNo: 'SYN-0001', fullName: 'Pegawai Ujian A', rc: 'RC20', grade: 'SYN-G1', post: 'Synthetic boat crew', roles: [{ role: 'applicant', rc: 'RC20' }] },
  { serviceNo: 'SYN-0002', fullName: 'Pegawai Ujian B', rc: 'RC20', grade: 'SYN-G1', post: 'Synthetic boat crew', roles: [{ role: 'applicant', rc: 'RC20' }] },
  { serviceNo: 'SYN-0003', fullName: 'Pegawai Ujian C', rc: 'RC05', grade: 'SYN-G2', post: 'Synthetic clerk', roles: [{ role: 'applicant', rc: 'RC05' }] },
  { serviceNo: 'SYN-0101', fullName: 'Penyemak Ujian', rc: 'RC20', grade: 'SYN-G3', post: 'Synthetic HR officer', roles: [{ role: 'verifier', rc: 'RC20' }] },
  // Medical claims have two HR checks (decision of 9 Dec 2026, ticket 7): step 1 by a verifier assigned to the
  // applicant's RC, step 2 by an HQ verifier assigned to every RC. SYN-0103 is a verifier in another RC.
  { serviceNo: 'SYN-0102', fullName: 'Penyemak Ujian HQ', rc: 'RC01', grade: 'SYN-G4', post: 'Synthetic HQ HR officer', roles: [{ role: 'verifier', rc: null }] },
  { serviceNo: 'SYN-0103', fullName: 'Penyemak Ujian Lain', rc: 'RC05', grade: 'SYN-G3', post: 'Synthetic HR officer', roles: [{ role: 'verifier', rc: 'RC05' }] },
  { serviceNo: 'SYN-0201', fullName: 'Pelulus Ujian', rc: 'RC20', grade: 'SYN-G5', post: 'Synthetic commanding officer', roles: [{ role: 'approver', rc: 'RC20' }] },
  { serviceNo: 'SYN-0301', fullName: 'Kewangan Ujian', rc: 'RC01', grade: 'SYN-G3', post: 'Synthetic finance officer', roles: [{ role: 'finance', rc: null }] },
  { serviceNo: 'SYN-0401', fullName: 'Pengurusan Ujian', rc: 'RC01', grade: 'SYN-G6', post: 'Synthetic HR director', roles: [{ role: 'management', rc: null }] },
  { serviceNo: 'SYN-0501', fullName: 'Juruaudit Ujian', rc: 'RC01', grade: 'SYN-G4', post: 'Synthetic auditor', roles: [{ role: 'auditor', rc: null }] },
  { serviceNo: 'SYN-0601', fullName: 'Pentadbir Ujian', rc: 'RC01', grade: 'SYN-G4', post: 'Synthetic system admin', roles: [{ role: 'admin', rc: null }] },
]

type Db = PgDatabase<PgQueryResultHKT, typeof schema>

/** Loads the synthetic seed. Safe to run twice: existing rows are left alone. */
export async function seed(db: Db): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.insert(schema.responsibilityCentres).values(syntheticRcs()).onConflictDoNothing()
    const rcs = await tx.select({ id: schema.responsibilityCentres.id, code: schema.responsibilityCentres.code }).from(schema.responsibilityCentres)
    const rcId = (code: string) => {
      const rc = rcs.find((r) => r.code === code)
      if (!rc) throw new Error(`Seed: unknown RC ${code}`)
      return rc.id
    }

    const syncedAt = new Date()
    for (const u of SYNTHETIC_USERS) {
      await tx
        .insert(schema.personnelRef)
        .values({ serviceNo: u.serviceNo, fullName: u.fullName, rcId: rcId(u.rc), grade: u.grade, post: u.post, source: 'mock-hrmis', syncedAt })
        .onConflictDoNothing()
      await tx.insert(schema.users).values({ serviceNo: u.serviceNo }).onConflictDoNothing()
      const [user] = await tx.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.serviceNo, u.serviceNo))
      if (!user) throw new Error(`Seed: user ${u.serviceNo} missing`)
      for (const r of u.roles) {
        await tx
          .insert(schema.roleAssignments)
          .values({ userId: user.id, role: r.role, rcId: r.rc ? rcId(r.rc) : null, serviceId: null })
          .onConflictDoNothing()
      }
    }

    await seedServiceRules(tx)
    await seedServicesPage(tx)
  })
}
