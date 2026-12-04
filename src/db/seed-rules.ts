// Synthetic seed for service rules (ticket 4, ARCHITECTURE §5, §6).
//
// Sources (public JPA documents, cited, not copied into the repo):
// - MyPPSM Pekeliling Perkhidmatan Sumber Manusia, Kemudahan Perubatan,
//   Versi 1.0 (2022), in force 1 Jan 2022: Ceraian SR.2.1.1 (eligibility,
//   para 4–5; Ketua Jabatan duties, para 7; guides, Lampiran SR.2.1.1(A)–(I);
//   forms 1/09, 2/09, 3/09 at Lampiran SR.2.1.1(J), (K), (L)).
// - Perintah Am Bab F (Perubatan) 1974.
// MMEA's internal process (BSM-CP-PK-2026/20), checklist (BSM-CP-SS-2026/33)
// and flowchart are internal: they shaped the route and checklist below but
// are NOT committed to this repository.
//
// Two services, because the forms end in different places:
// - (a) Medical expenses claim, Borang 1/09 and 2/09: Ketua Jabatan (KP)
//   approves and Finance at the PTJ pays.
// - (a-overseas) Overseas treatment, Borang 3/09: a pre-approval. KP only
//   supports it ("DISOKONG"); it goes to JPA (Pengarah Bahagian Saraan) and the
//   Jemaah Pegawai Bagi Rawatan Di Luar Negeri approves (SR.2.1.1(I) para 3).
//   eHARMONY ends at the hand-over to JPA.
//
// Route (internal process): the PTJ (RC HR) checks completeness → CP (HQ HR)
// obtains KKM support where needed and recommends to KP by Minit Bebas → KP
// decides → Finance at the PTJ pays. Both HR checks use the `verifier` role
// until decision 5 settles the role labels; which verifier holds which step
// is RC scope (ticket 3/7).
//
// No single entitlement cap: limits depend on the item (e.g. orthopaedic
// equipment over RM10,000 needs KKM support before KP approves; ceiling prices
// for prostheses, wheelchairs and low-vision aids). So entitlementCapSen is
// null; those limits are for the verifier to check against the guide.
// Equipment over RM1,000 must be recorded in the service book (SR.2.1.1
// para 7(viii)): an HRMIS hand-over item for tickets 9 and 13.
//
// Form fields the checklist conditions read (ticket 6 must collect them):
// - claim_form: '1_09' | '2_09'
// - patient_relationship: 'self' | 'spouse' | 'child' | 'adopted_child' | 'parent' | 'adoptive_parent'
// - police_case: 'yes' when 2/09 treatment followed an accident or crime
// - child_in_school_18_to_20: 'yes' when the patient is a child aged 18–20 still at school
//
// PLACEHOLDERS, each a versioned value, not code:
// - separateVerifierApprover true is the proposed rule (decision 15).
// - returnReasonCodes are a starter list (decision 16).
// - slaDays stay empty until decision 6.
import { eq } from 'drizzle-orm'
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core'
import { publishRuleVersion, type RuleVersionInput } from '../server/rules.ts'
import * as schema from './schema.ts'

type Db = PgDatabase<PgQueryResultHKT, typeof schema>
type Item = RuleVersionInput['checklist'][number]

const ELIGIBILITY =
  'Who can claim: serving officers (permanent, contract or temporary) for themselves, their spouse, and children under 18 (under 21 if still at school; no age limit for a child with a disability). ' +
  'Legal parents are covered only for officers under SSB/SSM, and never for overseas treatment, prevention or equipment. ' +
  'Pensioners claim through JPA, not MMEA. Source: MyPPSM Kemudahan Perubatan v1.0 (2022), SR.2.1.1 para 4–5.'

export const MEDICAL_SERVICE = {
  code: 'a',
  name: 'Medical expenses claim',
  status: 'open',
  description: `Tuntutan perbelanjaan kemudahan perubatan, Borang Perubatan 1/09 (medicine, equipment, medical service or treatment) and 2/09 (emergency treatment at a private hospital or clinic). ${ELIGIBILITY}`,
} as const

export const OVERSEAS_SERVICE = {
  code: 'a-overseas',
  name: 'Overseas medical treatment (pre-approval)',
  status: 'open',
  description:
    'Permohonan rawatan di luar negeri, Borang Perubatan 3/09. Apply before treatment, after a Medical Board confirms the treatment is not available in Malaysia and the Director-General of Health certifies it. ' +
    'MMEA checks and supports the application; JPA submits it to the Jemaah Pegawai Bagi Rawatan Di Luar Negeri, which decides. Not available for parents. ' +
    ELIGIBILITY,
} as const

const DEPENDANT_PROOFS: Item[] = [
  {
    key: 'patient_ic',
    label: "Copy of the patient's identity card (spouse or legal parent)",
    required: true,
    requiredWhen: { field: 'patient_relationship', in: ['spouse', 'parent', 'adoptive_parent'] },
    sensitivity: 'normal',
    controlTag: 'inherited_practice',
  },
  {
    key: 'child_birth_cert',
    label: "Copy of the child's birth certificate, MyKid or identity card",
    required: true,
    requiredWhen: { field: 'patient_relationship', in: ['child', 'adopted_child'] },
    sensitivity: 'normal',
    controlTag: 'inherited_practice',
  },
  {
    key: 'adoption_cert',
    label: 'Copy of the adoption certificate (adopted child or adoptive parent)',
    required: true,
    requiredWhen: { field: 'patient_relationship', in: ['adopted_child', 'adoptive_parent'] },
    sensitivity: 'normal',
    controlTag: 'inherited_practice',
  },
  {
    key: 'marriage_cert',
    label: 'Copy of the marriage certificate or card',
    required: true,
    requiredWhen: { field: 'patient_relationship', in: ['spouse'] },
    sensitivity: 'normal',
    controlTag: 'inherited_practice',
  },
  {
    key: 'school_letter',
    label: 'Letter from the school or higher-education institution (child aged 18 to 20 still studying)',
    required: true,
    requiredWhen: { field: 'child_in_school_18_to_20', in: ['yes'] },
    sensitivity: 'normal',
    controlTag: 'mandatory_control',
  },
]

const FINANCIAL_DOCS: Item = {
  key: 'financial_documents',
  label: 'Financial documents (receipt, invoice, quotation or similar)',
  required: true,
  sensitivity: 'normal',
  controlTag: 'mandatory_control',
}

const REASON_CODES: RuleVersionInput['returnReasonCodes'] = [
  { code: 'DOC_MISSING', label: 'A required document is missing' },
  { code: 'DOC_UNREADABLE', label: 'A document is unclear or unreadable' },
  { code: 'WRONG_FORM', label: 'Wrong or outdated form' },
  { code: 'AMOUNT_MISMATCH', label: 'Amount claimed does not match the financial documents' },
  { code: 'NOT_ELIGIBLE', label: 'Patient or treatment is not eligible' },
  { code: 'KKM_SUPPORT_NEEDED', label: 'KKM support or certification is needed first' },
  { code: 'OTHER', label: 'Other (explain in the comment)' },
]

const CIRCULAR_REF =
  'MyPPSM Kemudahan Perubatan v1.0 (2022), Ceraian SR.2.1.1; Perintah Am Bab F (Perubatan) 1974; Pekeliling Perkhidmatan Bil. 21/2009; masterlist PK-2024/20'

export const MEDICAL_RULES_V1: RuleVersionInput = {
  checklist: [
    {
      key: 'form_1_09',
      label: 'Borang Perubatan 1/09, Lampiran SR.2.1.1(J)',
      required: true,
      requiredWhen: { field: 'claim_form', in: ['1_09'] },
      sensitivity: 'normal',
      controlTag: 'mandatory_control',
    },
    {
      key: 'doctor_confirmation',
      label: 'Confirmation letter from the government medical officer or specialist (Borang 1/09)',
      required: true,
      requiredWhen: { field: 'claim_form', in: ['1_09'] },
      sensitivity: 'medical',
      controlTag: 'mandatory_control',
    },
    {
      key: 'form_2_09',
      label: 'Borang Perubatan 2/09, Lampiran SR.2.1.1(K), emergency treatment at a private hospital or clinic',
      required: true,
      requiredWhen: { field: 'claim_form', in: ['2_09'] },
      sensitivity: 'normal',
      controlTag: 'mandatory_control',
    },
    {
      key: 'clinical_report',
      label: 'Clinical report from the private hospital or clinic (Borang 2/09)',
      required: true,
      requiredWhen: { field: 'claim_form', in: ['2_09'] },
      sensitivity: 'medical',
      controlTag: 'mandatory_control',
    },
    {
      key: 'police_report',
      label: 'Police report (Borang 2/09, accident or crime cases)',
      required: true,
      requiredWhen: { field: 'police_case', in: ['yes'] },
      sensitivity: 'normal',
      controlTag: 'mandatory_control',
    },
    FINANCIAL_DOCS,
    ...DEPENDANT_PROOFS,
    {
      key: 'kkm_support',
      label: 'KKM support or certification letter, where the guide requires it (e.g. orthopaedic equipment over RM10,000)',
      required: false,
      sensitivity: 'medical',
      controlTag: 'mandatory_control',
    },
    {
      key: 'dg_health_letter',
      label: 'Letter from the Director-General of Health, where the guide requires it',
      required: false,
      sensitivity: 'medical',
      controlTag: 'mandatory_control',
    },
  ],
  entitlementCapSen: null,
  slaDays: null,
  circularRef: `${CIRCULAR_REF}; Lampiran SR.2.1.1(J), (K)`,
  documentAccess: { medical: ['verifier', 'approver'], normal: ['verifier', 'approver', 'finance'] },
  returnReasonCodes: REASON_CODES,
  separateVerifierApprover: true,
  effectiveFrom: '2022-01-01',
  changeReason:
    'Version 1, from MyPPSM Kemudahan Perubatan v1.0 (2022) SR.2.1.1 and MMEA\'s internal process. No single cap: limits depend on the item. Placeholders to confirm: verifier and approver must differ (decision 15), starter reason codes (decision 16), role labels for the PTJ and CP checks (decision 5).',
  steps: [
    // 1. PTJ (RC HR) checks the application against the checklist.
    { role: 'verifier', allowedActions: ['verify', 'return'] },
    // 2. CP (HQ HR) gets KKM support where needed and recommends to KP.
    { role: 'verifier', allowedActions: ['verify', 'return'] },
    // 3. KP decides.
    { role: 'approver', allowedActions: ['approve', 'return', 'reject'] },
    // 4. Finance at the PTJ pays (recorded only; eHARMONY never pays).
    { role: 'finance', allowedActions: ['mark_paid'] },
  ],
}

export const OVERSEAS_RULES_V1: RuleVersionInput = {
  checklist: [
    { key: 'form_3_09', label: 'Borang Perubatan 3/09, Lampiran SR.2.1.1(L)', required: true, sensitivity: 'normal', controlTag: 'mandatory_control' },
    { key: 'medical_board_report', label: 'Medical Board report', required: true, sensitivity: 'medical', controlTag: 'mandatory_control' },
    {
      key: 'dg_health_letter',
      label: 'Certification from the Director-General of Health that the treatment is not available from the Government',
      required: true,
      sensitivity: 'medical',
      controlTag: 'mandatory_control',
    },
    {
      key: 'doctor_confirmation',
      label: 'Confirmation letter from the government medical officer or specialist',
      required: true,
      sensitivity: 'medical',
      controlTag: 'mandatory_control',
    },
    { ...FINANCIAL_DOCS, label: 'Cost estimate or quotation from the overseas hospital, and economy airfare' },
    ...DEPENDANT_PROOFS.filter((d) => d.key !== 'adoption_cert').map((d) =>
      d.key === 'patient_ic' ? { ...d, label: "Copy of the spouse's identity card", requiredWhen: { field: 'patient_relationship', in: ['spouse'] } } : d,
    ),
    {
      key: 'adoption_cert',
      label: 'Copy of the adoption certificate (adopted child)',
      required: true,
      requiredWhen: { field: 'patient_relationship', in: ['adopted_child'] },
      sensitivity: 'normal',
      controlTag: 'inherited_practice',
    },
  ],
  entitlementCapSen: null,
  slaDays: null,
  circularRef: `${CIRCULAR_REF}; Lampiran SR.2.1.1(I), (L)`,
  documentAccess: { medical: ['verifier', 'approver'], normal: ['verifier', 'approver'] },
  returnReasonCodes: REASON_CODES.filter((r) => r.code !== 'AMOUNT_MISMATCH'),
  separateVerifierApprover: true,
  effectiveFrom: '2022-01-01',
  changeReason:
    'Version 1, from MyPPSM Kemudahan Perubatan v1.0 (2022) SR.2.1.1(I) and MMEA\'s internal process. MMEA supports and hands over to JPA; the Jemaah Pegawai decides outside eHARMONY. Placeholders to confirm: decisions 5, 15 and 16.',
  steps: [
    // 1. PTJ (RC HR) checks the application.
    { role: 'verifier', allowedActions: ['verify', 'return'] },
    // 2. CP (HQ HR) checks and recommends to KP.
    { role: 'verifier', allowedActions: ['verify', 'return'] },
    // 3. KP supports (hand over to JPA, Bahagian Saraan) or does not support.
    { role: 'approver', allowedActions: ['hand_over', 'return', 'reject'] },
  ],
}

async function seedService(db: Db, service: typeof MEDICAL_SERVICE | typeof OVERSEAS_SERVICE, rules: RuleVersionInput): Promise<void> {
  await db.insert(schema.services).values(service).onConflictDoNothing()
  const [svc] = await db.select({ id: schema.services.id }).from(schema.services).where(eq(schema.services.code, service.code))
  if (!svc) throw new Error(`Seed: service ${service.code} missing`)
  const existing = await db.$count(schema.serviceRuleVersions, eq(schema.serviceRuleVersions.serviceId, svc.id))
  if (existing === 0) await publishRuleVersion(db, service.code, rules, { publishedBy: null })
}

/** Seeds the medical services and publishes each one's rule version 1 once. Safe to run twice. */
export async function seedServiceRules(db: Db): Promise<void> {
  await seedService(db, MEDICAL_SERVICE, MEDICAL_RULES_V1)
  await seedService(db, OVERSEAS_SERVICE, OVERSEAS_RULES_V1)
}
