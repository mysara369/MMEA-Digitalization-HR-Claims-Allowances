// What an applicant sees for each status (ARCHITECTURE §6 "Labels the user
// sees"). Pure: the browser may import it.
const LABELS: Record<string, string> = {
  draft: 'Draft',
  submitted: 'Submitted',
  under_verification: 'Under verification',
  returned: 'Returned to you',
  verified: 'Verified',
  pending_approval: 'Pending approval',
  approved: 'Approved',
  rejected: 'Rejected',
  sent_to_finance: 'Sent to Finance',
  handed_over: 'Handed over',
  completed: 'Completed',
}

/** `paid`: Finance marked it paid, so Completed reads "Paid" (§6). */
export function statusLabel(status: string, paid = false): string {
  if (status === 'completed' && paid) return 'Paid'
  return LABELS[status] ?? status.replace(/_/g, ' ')
}

/** "2026-12-09T08:15:00Z" → "9 Dec 2026", in Malaysian time. */
export function formatTimestamp(iso: string): string {
  return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kuala_Lumpur' })
}

/** The Malaysian calendar date, "2026-12-09", for a date box. */
export function malaysianDay(at: string | Date): string {
  return new Date(at).toLocaleDateString('en-CA', { timeZone: 'Asia/Kuala_Lumpur' })
}

/** 1536000 → "1.5 MB". */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

/** How long something has waited, in words: "3 hours", "2 days". */
export function waitingFor(sinceIso: string, nowIso: string): string {
  const ms = Math.max(0, Date.parse(nowIso) - Date.parse(sinceIso))
  const hours = Math.floor(ms / 3_600_000)
  if (hours < 1) return 'under an hour'
  if (hours < 48) return `${hours} hour${hours === 1 ? '' : 's'}`
  const days = Math.floor(hours / 24)
  return `${days} days`
}

const ACTION_LABELS: Record<string, string> = {
  create: 'Draft started',
  submit: 'Submitted',
  verify: 'Verified',
  return: 'Returned for correction',
  approve: 'Approved',
  reject: 'Rejected',
  mark_paid: 'Marked paid',
  hand_over: 'Handed over',
}

/** What an audit event did, in words. */
export function actionLabel(action: string): string {
  return ACTION_LABELS[action] ?? action.replace(/_/g, ' ')
}
