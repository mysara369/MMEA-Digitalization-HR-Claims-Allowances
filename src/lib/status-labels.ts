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

export function statusLabel(status: string): string {
  return LABELS[status] ?? status.replace(/_/g, ' ')
}

/** "2026-12-09T08:15:00Z" → "9 Dec 2026", in Malaysian time. */
export function formatTimestamp(iso: string): string {
  return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kuala_Lumpur' })
}

/** 1536000 → "1.5 MB". */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}
