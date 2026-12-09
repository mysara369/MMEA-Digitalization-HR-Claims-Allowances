// The questions a New application form asks, derived from the rule version's
// checklist (ticket 6). Pure functions shared by the server (which enforces
// them) and the page (which only displays them): nothing here is trusted
// from the browser.
//
// A question exists for every form field a checklist condition reads
// (`requiredWhen.field`), with the values the conditions name as its options.
// So a new service (ticket 15) gets its questions from configuration alone.
// The few extra options below (the answer that triggers no document, such as
// "self" or "no") and the wording are presentation; if they must change
// without a release, they belong in the rule config (ticket 12).

export interface ChecklistLike {
  key: string
  label: string
  required: boolean
  requiredWhen?: { field: string; in: string[] } | null
}

export interface Question {
  field: string
  label: string
  options: { value: string; label: string }[]
}

/** The answer that names the patient: a medical claim on a family member keeps their name as submitted (ARCHITECTURE §2.2). */
export const PATIENT_RELATIONSHIP_FIELD = 'patient_relationship'
export const PATIENT_NAME_FIELD = 'patient_name'
export const PATIENT_NAME_MAX = 120

/**
 * Options that make no document required, by field. Yes/no fields get "no"
 * automatically. Any other field gets no extra option, so the applicant must
 * pick one of the values the rules name and can't skip a document by
 * answering "none of these". Known deviation from "rules live in config":
 * this list and the patient-name rule below are code until ticket 12 adds
 * form options to the rule version.
 */
const EXTRA_OPTIONS: Record<string, string[]> = {
  patient_relationship: ['self'],
}

const QUESTION_LABELS: Record<string, string> = {
  claim_form: 'Which form are you claiming under?',
  patient_relationship: 'Who was treated?',
  police_case: 'Did the treatment follow an accident or a crime that was reported to the police?',
  child_in_school_18_to_20: 'Is the patient your child aged 18 to 20 who is still at school or studying?',
}

const OPTION_LABELS: Record<string, string> = {
  '1_09': 'Borang 1/09: medicine, equipment, medical service or treatment',
  '2_09': 'Borang 2/09: emergency treatment at a private hospital or clinic',
  '3_09': 'Borang 3/09',
  self: 'Myself',
  spouse: 'My spouse',
  child: 'My child',
  adopted_child: 'My adopted child',
  parent: 'My parent',
  adoptive_parent: 'My adoptive parent',
  yes: 'Yes',
  no: 'No',
  other: 'None of these',
}

const plain = (v: string) => v.replace(/_/g, ' ')

/** Values form fields and their answers may take. Same shape the rule config uses. */
export const FIELD_PATTERN = /^[a-z][a-z0-9_]{0,39}$/
export const VALUE_PATTERN = /^[a-z0-9][a-z0-9_]{0,39}$/

/** The questions for a checklist, in the order the checklist first uses them. */
export function questionsFor(checklist: readonly ChecklistLike[]): Question[] {
  const values = new Map<string, string[]>()
  for (const item of checklist) {
    const c = item.requiredWhen
    if (!item.required || !c) continue
    const seen = values.get(c.field) ?? []
    for (const v of c.in) if (!seen.includes(v)) seen.push(v)
    values.set(c.field, seen)
  }
  return [...values].map(([field, named]) => {
    const extra = named.length === 1 && named[0] === 'yes' ? ['no'] : (EXTRA_OPTIONS[field] ?? [])
    const all = [...extra.filter((v) => !named.includes(v) && v === 'self'), ...named, ...extra.filter((v) => !named.includes(v) && v !== 'self')]
    return {
      field,
      label: QUESTION_LABELS[field] ?? `${plain(field)[0]!.toUpperCase()}${plain(field).slice(1)}?`,
      options: all.map((v) => ({ value: v, label: OPTION_LABELS[v] ?? plain(v) })),
    }
  })
}

/** Whether a checklist item is required for these answers. */
export function isRequired(item: ChecklistLike, form: Readonly<Record<string, string>>): boolean {
  if (!item.required) return false
  const c = item.requiredWhen
  return !c || c.in.includes(form[c.field] ?? '')
}

/** Whether the form needs the patient's name: a patient question answered with anyone but "self". */
export function needsPatientName(questions: readonly Question[], form: Readonly<Record<string, string>>): boolean {
  if (!questions.some((q) => q.field === PATIENT_RELATIONSHIP_FIELD)) return false
  const answer = form[PATIENT_RELATIONSHIP_FIELD]
  return !!answer && answer !== 'self'
}

/**
 * Required checklist items with no document yet. `uploadedKeys` are the
 * checklist keys of the application's current (not removed) documents.
 */
export function missingItems<T extends ChecklistLike>(checklist: readonly T[], form: Readonly<Record<string, string>>, uploadedKeys: ReadonlySet<string>): T[] {
  return checklist.filter((i) => isRequired(i, form) && !uploadedKeys.has(i.key))
}
