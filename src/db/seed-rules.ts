// Synthetic seed for service rules (ticket 4, ARCHITECTURE §5, §6).
//
// Service (a), medical expenses claim, PK-2024/20, rule version 1. The values
// come from the Lampiran A masterlist and the mockups. The BSM-CP-PK process
// documents (decision 7) are not in hand yet, so the checklist may change:
// that is a new version, never an edit.
//
// PLACEHOLDERS, each a versioned value, not code:
// - entitlementCapSen 300_000 (RM 3,000.00) is a sample cap from the mockups,
//   not from a circular. Confirm with HR and Finance.
// - separateVerifierApprover true is the proposed rule (decision 15).
//   Confirm with HR and audit.
// - returnReasonCodes are a starter list (decision 16). Confirm with RC HR verifiers.
// - slaDays stay empty until decision 6.
import { eq } from 'drizzle-orm'
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core'
import { publishRuleVersion, type RuleVersionInput } from '../server/rules.ts'
import * as schema from './schema.ts'

type Db = PgDatabase<PgQueryResultHKT, typeof schema>

export const MEDICAL_SERVICE = {
  code: 'a',
  name: 'Medical expenses claim',
  status: 'open',
  description: 'Tuntutan bayaran balik perubatan (PK-2024/20). Reimbursement of medical expenses for the officer and eligible family members.',
} as const

export const MEDICAL_RULES_V1: RuleVersionInput = {
  checklist: [
    { key: 'receipt', label: 'Official receipt showing the total paid', required: true, sensitivity: 'normal', controlTag: 'mandatory_control' },
    { key: 'form_j', label: 'Claim form, Lampiran SR.2.1.1(J)', required: true, sensitivity: 'normal', controlTag: 'mandatory_control' },
    { key: 'medical_report', label: 'Medical report or referral letter', required: true, sensitivity: 'medical', controlTag: 'configurable_control' },
    {
      key: 'form_k',
      label: 'Lampiran SR.2.1.1(K), for a private facility only',
      required: true,
      requiredWhen: { field: 'facility_type', equals: 'private' },
      sensitivity: 'normal',
      controlTag: 'mandatory_control',
    },
  ],
  entitlementCapSen: 300_000,
  slaDays: null,
  circularRef: 'PK-2024/20; MyPPSM, Kemudahan Perubatan; Lampiran SR.2.1.1(J), (K), (L); SR.2.3.1',
  documentAccess: { medical: ['verifier', 'approver'], normal: ['verifier', 'approver', 'finance'] },
  returnReasonCodes: [
    { code: 'DOC_MISSING', label: 'A required document is missing' },
    { code: 'DOC_UNREADABLE', label: 'A document is unclear or unreadable' },
    { code: 'WRONG_FORM', label: 'Wrong or outdated form' },
    { code: 'AMOUNT_MISMATCH', label: 'Amount claimed does not match the receipt' },
    { code: 'NOT_ELIGIBLE', label: 'Patient or treatment is not eligible' },
    { code: 'OVER_ENTITLEMENT', label: 'Amount is above the entitlement' },
    { code: 'OTHER', label: 'Other (explain in the comment)' },
  ],
  separateVerifierApprover: true,
  effectiveFrom: '2026-01-01',
  changeReason:
    'Synthetic seed, version 1. Placeholders to confirm: cap RM 3,000.00 (HR and Finance), verifier and approver must differ (decision 15), starter reason codes (decision 16). Checklist may change when the BSM-CP-PK documents arrive (decision 7).',
  steps: [
    { role: 'verifier', allowedActions: ['verify', 'return'] },
    { role: 'approver', allowedActions: ['approve', 'return', 'reject'] },
    { role: 'finance', allowedActions: ['mark_paid'] },
  ],
}

/** Seeds service (a) and publishes its rule version 1 once. Safe to run twice. */
export async function seedServiceRules(db: Db): Promise<void> {
  await db.insert(schema.services).values(MEDICAL_SERVICE).onConflictDoNothing()
  const [svc] = await db.select({ id: schema.services.id }).from(schema.services).where(eq(schema.services.code, MEDICAL_SERVICE.code))
  if (!svc) throw new Error('Seed: service (a) missing')
  const existing = await db.$count(schema.serviceRuleVersions, eq(schema.serviceRuleVersions.serviceId, svc.id))
  if (existing === 0) await publishRuleVersion(db, MEDICAL_SERVICE.code, MEDICAL_RULES_V1, { publishedBy: null })
}
