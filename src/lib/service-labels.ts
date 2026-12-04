// Display wording for the services page (ticket 5). Pure functions: the
// browser may import this. Values come from the server; this only words them.

const ROLE_LABELS: Record<string, string> = {
  verifier: 'RC HR verifier',
  approver: 'Approving officer',
  finance: 'Finance',
  admin: 'HR administration',
}

export function stepLabel(role: string): string {
  return ROLE_LABELS[role] ?? role
}

/** Whole sen to "RM 1,234.56", with integer arithmetic only. */
export function formatSen(sen: number): string {
  const abs = Math.abs(sen)
  const ringgit = String(Math.trunc(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  const rest = String(abs % 100).padStart(2, '0')
  return `${sen < 0 ? '-' : ''}RM ${ringgit}.${rest}`
}

const ACTION_LABELS: Record<string, string> = {
  verify: 'checks',
  approve: 'approves',
  mark_paid: 'records payment',
  hand_over: 'supports and hands over',
}

/** "RC HR verifier, checks". */
export function routeStepLabel(step: { role: string; forwardAction: string | null }): string {
  const action = step.forwardAction ? ACTION_LABELS[step.forwardAction] ?? step.forwardAction.replace(/_/g, ' ') : null
  return action ? `${stepLabel(step.role)}, ${action}` : stepLabel(step.role)
}

// Wording for the form fields that checklist conditions read (ticket 4's
// seed). An unknown field or value is still shown, in plain words, so a new
// service (ticket 15) works without a code change; adding a label here only
// improves the wording. Known limitation: if wording must change without a
// release, the label belongs in the rule config (ticket 12).
const FIELD_LABELS: Record<string, string> = {
  claim_form: 'Only for',
  patient_relationship: 'Only when the patient is your',
  police_case: 'Only when it is an accident or crime case',
  child_in_school_18_to_20: 'Only for a child aged 18 to 20 still at school',
}
const VALUE_LABELS: Record<string, string> = {
  '1_09': 'Borang 1/09',
  '2_09': 'Borang 2/09',
  '3_09': 'Borang 3/09',
  adopted_child: 'adopted child',
  adoptive_parent: 'adoptive parent',
  self: 'self',
}
/** Conditions that are yes/no flags: the field label says it all. */
const FLAG_FIELDS = new Set(['police_case', 'child_in_school_18_to_20'])

function words(v: string): string {
  return VALUE_LABELS[v] ?? v.replace(/_/g, ' ')
}

function orList(values: string[]): string {
  if (values.length <= 1) return values.join('')
  return `${values.slice(0, -1).join(', ')} or ${values.at(-1)}`
}

/** { field: 'claim_form', in: ['2_09'] } → "Only for Borang 2/09". */
export function conditionLabel(c: { field: string; in: string[] }): string {
  if (FLAG_FIELDS.has(c.field) && c.in.length === 1 && c.in[0] === 'yes') return FIELD_LABELS[c.field]!
  const lead = FIELD_LABELS[c.field] ?? `Only when ${c.field.replace(/_/g, ' ')} is`
  return `${lead} ${orList(c.in.map(words))}`
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** "2026-01-01" → "1 Jan 2026". The date is already a Malaysian date. */
export function formatDate(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number)
  return `${d} ${MONTHS[(m ?? 1) - 1]} ${y}`
}

export const AVAILABILITY_LABELS = {
  open: 'Open',
  rules_pending: 'Rules not published',
  scope_pending: 'Scope pending',
} as const
