// Synthetic seed for Finance print documents (ticket 17, ARCHITECTURE §5
// `document_templates`; design: docs/finance-documents-kew8.md).
//
// - The Kew.8 template, version 1: Kew. B.-P.a. 16/6, front page only.
// - A synthetic paying office for each RC (printed in the Kew.8 header).
//   Placeholders: the real JANM offices replace them when MMEA Finance
//   confirms them. Reference data, not personal data.
// - Medical claims (a), rule version 2: version 1 plus the Kew.8 and its
//   Finance pack (decided by Camai, 9 Dec 2026). Published by
//   `publishMedicalKew8()`, which `npm run db:seed` runs after `seed()`, so
//   earlier tickets' tests keep seeing version 1.
//
// Warm clothing (b2) and ceremonial attire (b1) add `KEW8_ALLOWANCE` entries
// to their own rule versions in ticket 15.
import { and, desc, eq, isNotNull, isNull } from 'drizzle-orm'
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core'
import { publishTemplate, type TemplateInput } from '../server/finance-documents/templates.ts'
import { publishRuleVersion, type RuleVersionInput } from '../server/rules.ts'
import * as schema from './schema.ts'
import { MEDICAL_RULES_V1, MEDICAL_SERVICE } from './seed-rules.ts'

type Db = PgDatabase<PgQueryResultHKT, typeof schema>

/** Marks a box HR fills in by hand from HRMIS. eHARMONY never stores these values. */
const FROM_HRMIS = 'Isi dari HRMIS'

export const KEW8_TEMPLATE_V1: TemplateInput = {
  code: 'kew8',
  title: 'Penyata Perubahan Mengenai Pendapatan Seseorang Pegawai',
  formRef: 'Kew. B.-P.a. 16/6',
  layout: 'kew8-front-v1',
  changeReason:
    'Version 1: front page of Kew. B.-P.a. 16/6, as JANM still requires a Kew.8 before Finance pays (ticket 17). ' +
    'Pay number and monthly pay are HRMIS-only and left for HR to fill in. The inner page (Seksyen A-C) is not included (open question Q4).',
  fields: [
    { slot: 'header.state', source: 'rc.finance_state' },
    { slot: 'header.town', source: 'rc.finance_town' },
    { slot: 'header.treasury', source: 'rc.treasury_address' },
    { slot: 'header.ministry', source: 'const', value: 'Kementerian Dalam Negeri / Agensi Penguatkuasaan Maritim Malaysia' },
    {
      slot: 'header.addressee',
      source: 'const',
      value: 'Caw. Perenc. Perkhidmatan Awam, Malaysia (J.P. Pencen/Jabatan/Kawasan, Malaysia (Bukan Pengguna))',
    },
    { slot: 'intro', source: 'const', value: 'Perubahan berikut telah dilakukan. Sila bayar pegawai yang berkenaan seperti berikut:' },
    { slot: 'officer.name', source: 'ref.full_name' },
    { slot: 'officer.post', source: 'ref.post_and_grade' },
    { slot: 'officer.pay_no', source: 'hand', note: FROM_HRMIS },
    { slot: 'row.details', source: 'rule.change_label' },
    { slot: 'row.date', source: 'claim.approval_date' },
    { slot: 'row.monthly_pay', source: 'hand', note: FROM_HRMIS },
    { slot: 'row.remarks', source: 'claim.remarks' },
    { slot: 'row.approval_ref', source: 'claim.reference' },
    { slot: 'footer.date', source: 'system.print_date' },
    { slot: 'attestation', source: 'event.verifications' },
    { slot: 'enclosures', source: 'claim.enclosures' },
  ],
}

/** The Kew.8 entry for a one-off allowance (b2, b1). Ticket 15 adds it to their rule versions. */
export function kew8Allowance(changeLabel: string): schema.FinanceDocumentRule {
  return { template: 'kew8', fromStatus: 'sent_to_finance', roles: ['verifier', 'finance'], changeLabel, attach: [] }
}

export const MEDICAL_RULES_V2: RuleVersionInput = {
  ...MEDICAL_RULES_V1,
  financeDocuments: [
    {
      template: 'kew8',
      fromStatus: 'sent_to_finance',
      roles: ['verifier', 'finance'],
      changeLabel: 'Bayaran balik perbelanjaan perubatan',
      // The claim form and the receipts. Medical reports are not listed, and the
      // renderer would drop them anyway: documentAccess doesn't give Finance `medical`.
      attach: ['form_1_09', 'form_2_09', 'financial_documents'],
    },
  ],
  effectiveFrom: '2026-12-09',
  changeReason:
    'Version 2: Finance pays on a Kew.8 with the claim form and supporting documents (decided by Camai, 9 Dec 2026; ticket 17). ' +
    'The rest is unchanged from version 1. Medical reports stay out of the Finance pack (documentAccess). JANM circular to cite: open question Q6.',
}

/** Synthetic paying office for an RC. */
export function syntheticFinanceOffice(code: string): schema.FinanceOffice {
  return {
    state: `Synthetic State ${code}`,
    town: `Synthetic Town ${code}`,
    treasuryAddress: `Synthetic JANM Accounting Office for ${code}`,
  }
}

/** The Kew.8 template and the RCs' paying offices. Safe to run twice; never overwrites. */
export async function seedFinanceDocuments(db: Db): Promise<void> {
  const existing = await db.$count(schema.documentTemplates, eq(schema.documentTemplates.code, KEW8_TEMPLATE_V1.code))
  if (existing === 0) await publishTemplate(db, KEW8_TEMPLATE_V1)
  const rcs = await db
    .select({ id: schema.responsibilityCentres.id, code: schema.responsibilityCentres.code })
    .from(schema.responsibilityCentres)
    .where(isNull(schema.responsibilityCentres.financeOffice))
  for (const rc of rcs) {
    await db
      .update(schema.responsibilityCentres)
      .set({ financeOffice: syntheticFinanceOffice(rc.code) })
      .where(and(eq(schema.responsibilityCentres.id, rc.id), isNull(schema.responsibilityCentres.financeOffice)))
  }
}

/**
 * Publishes medical rule version 2 (with the Kew.8) unless the latest published
 * version already has it. Applications pinned to version 1 keep version 1.
 */
export async function publishMedicalKew8(db: Db, opts: { now?: Date } = {}): Promise<void> {
  const [svc] = await db.select({ id: schema.services.id }).from(schema.services).where(eq(schema.services.code, MEDICAL_SERVICE.code))
  if (!svc) throw new Error('Seed: medical service missing; run seed() first')
  const [latest] = await db
    .select({ financeDocuments: schema.serviceRuleVersions.financeDocuments })
    .from(schema.serviceRuleVersions)
    .where(and(eq(schema.serviceRuleVersions.serviceId, svc.id), isNotNull(schema.serviceRuleVersions.publishedAt)))
    .orderBy(desc(schema.serviceRuleVersions.version))
    .limit(1)
  if (latest?.financeDocuments.some((d) => d.template === 'kew8')) return
  await publishRuleVersion(db, MEDICAL_SERVICE.code, MEDICAL_RULES_V2, { publishedBy: null, now: opts.now })
}
