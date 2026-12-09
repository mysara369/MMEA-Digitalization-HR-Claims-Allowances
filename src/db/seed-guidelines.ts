// Synthetic seed for the services page (ticket 5, ARCHITECTURE §3, §5 `guidelines`).
//
// 1. Closed services. Sick leave (c), resignation (d) and pension (e) are
//    deferred: on 9 Dec 2026 version 1 was narrowed to three claims (a, b2,
//    b1) because of the capstone's time limit (PILOT-REFERENCE §4, decisions
//    1, 2, 17). They stay listed, so the scale-up path is visible, but are
//    seeded closed: `assertServiceOpen()` refuses them.
//    Warm clothing (b2) and ceremonial attire (b1) are NOT seeded here.
//    Ticket 15 adds them, with their rules, as configuration.
//
// 2. Guidelines. Only PUBLIC government documents (JPA circulars and forms,
//    Treasury circulars) are served, as files in `public/guidelines/`, with
//    their PDF metadata stripped. MMEA's internal BSM-CP process documents
//    are never committed (the repository is public). They are named in the
//    rule version's `circular_ref` and can go to private storage after ticket 6.
//
// Guidelines are reference documents, not rules: they are not versioned.
// The binding rule text sits in the versioned rule (ticket 4).
import { eq } from 'drizzle-orm'
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core'
import * as schema from './schema.ts'

type Db = PgDatabase<PgQueryResultHKT, typeof schema>

export const CLOSED_SERVICES = [
  {
    code: 'c',
    name: 'Extended sick leave',
    status: 'closed',
    description: 'Cuti sakit lanjutan. Deferred: not in version 1 of the pilot, which covers three claims and allowances. A candidate for the next cycle.',
  },
  {
    code: 'd',
    name: 'Resignation',
    status: 'closed',
    description: 'Peletakan jawatan. Deferred: not in version 1 of the pilot, which covers three claims and allowances. A candidate for the next cycle.',
  },
  {
    code: 'e',
    name: 'Pension file handover',
    status: 'closed',
    description: 'Persaraan. Deferred: not in version 1 of the pilot, which covers three claims and allowances. A candidate for the next cycle.',
  },
] as const

export interface GuidelineSeed {
  title: string
  circularRef: string
  /** A file under public/guidelines/, served as-is. */
  url: string
}

const MYPPSM: GuidelineSeed = {
  title: 'Pekeliling Perkhidmatan Sumber Manusia: Kemudahan Perubatan, Versi 1.0 (2022)',
  circularRef: 'MyPPSM Kemudahan Perubatan v1.0 (2022), Ceraian SR.2.1.1',
  url: '/guidelines/myppsm-kemudahan-perubatan-v1-2022.pdf',
}
const BAB_F: GuidelineSeed = {
  title: 'Perintah-Perintah Am Bab F (Perubatan) 1974',
  circularRef: 'Perintah Am Bab F 1974',
  url: '/guidelines/perintah-am-bab-f-1974.pdf',
}

/** Medical expenses claim (a): Borang 1/09 and 2/09. Public JPA documents. */
export const MEDICAL_GUIDELINES: GuidelineSeed[] = [
  MYPPSM,
  BAB_F,
  {
    title: 'Borang Perubatan 1/09: ubat, alat, perkhidmatan perubatan atau rawatan',
    circularRef: 'Lampiran SR.2.1.1(J)',
    url: '/guidelines/lampiran-sr-2-1-1-j-borang-perubatan-1-09.pdf',
  },
  {
    title: 'Borang Perubatan 2/09: rawatan kecemasan di hospital atau klinik swasta',
    circularRef: 'Lampiran SR.2.1.1(K)',
    url: '/guidelines/lampiran-sr-2-1-1-k-borang-perubatan-2-09.pdf',
  },
  {
    title: 'Surat pengesahan diri dan pengakuan pegawai (letter for a government hospital, e.g. for a legal parent)',
    circularRef: 'Lampiran SR.2.3.1',
    url: '/guidelines/lampiran-sr-2-3-1-surat-pengesahan-diri.pdf',
  },
]

/** Overseas medical treatment (a-overseas): Borang 3/09. Public JPA documents. */
export const OVERSEAS_GUIDELINES: GuidelineSeed[] = [
  MYPPSM,
  BAB_F,
  {
    title: 'Borang Perubatan 3/09: rawatan di luar negeri',
    circularRef: 'Lampiran SR.2.1.1(L)',
    url: '/guidelines/lampiran-sr-2-1-1-l-borang-perubatan-3-09.pdf',
  },
]

/**
 * Warm clothing allowance (b2). Public Treasury circular. NOT seeded here:
 * ticket 15 seeds b2 with its rules and these guidelines (see
 * docs/sources/warm-clothing.md).
 */
export const WARM_CLOTHING_GUIDELINES: GuidelineSeed[] = [
  {
    title: 'Pekeliling Perbendaharaan WP1.4: kadar dan syarat tuntutan elaun kerana menjalankan tugas rasmi (1 Jan 2024)',
    circularRef: 'WP1.4, para 6.7 (Elaun Pakaian Panas)',
    url: '/guidelines/pekeliling-perbendaharaan-wp-1-4-2024.pdf',
  },
]

/**
 * Ceremonial attire allowance (b1). Public JPA circular only. NOT seeded here:
 * ticket 15 seeds b1 once decision 4 is settled (see
 * docs/sources/ceremonial-attire.md). MMEA and Treasury letters on b1 are
 * agency correspondence and stay out of this public repository.
 */
export const CEREMONIAL_ATTIRE_GUIDELINES: GuidelineSeed[] = [
  {
    title: 'Pekeliling Perkhidmatan Sumber Manusia: Kemudahan Pakaian Dalam Perkhidmatan Awam, Versi 1.0 (2022)',
    circularRef: 'MyPPSM Kemudahan Pakaian v1.0 (2022), Ceraian SR.1.2.2',
    url: '/guidelines/myppsm-kemudahan-pakaian-v1-2022.pdf',
  },
]

/** Seeds guidelines for a service once (only if it has none). Safe to run twice. */
export async function seedGuidelinesFor(db: Db, serviceCode: string, rows: GuidelineSeed[]): Promise<void> {
  const [svc] = await db.select({ id: schema.services.id }).from(schema.services).where(eq(schema.services.code, serviceCode))
  if (!svc) throw new Error(`Seed: service (${serviceCode}) missing`)
  const existing = await db.$count(schema.guidelines, eq(schema.guidelines.serviceId, svc.id))
  if (existing > 0) return
  await db.insert(schema.guidelines).values(rows.map((g, i) => ({ ...g, serviceId: svc.id, sortOrder: i + 1 })))
}

/** Closed services (c, d, e) and the medical guidelines. Runs after the service rules seed (ticket 4 seeds a and a-overseas). */
export async function seedServicesPage(db: Db): Promise<void> {
  await db.insert(schema.services).values([...CLOSED_SERVICES]).onConflictDoNothing()
  await seedGuidelinesFor(db, 'a', MEDICAL_GUIDELINES)
  await seedGuidelinesFor(db, 'a-overseas', OVERSEAS_GUIDELINES)
}
