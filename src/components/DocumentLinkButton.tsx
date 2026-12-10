import { useState } from 'react'

/**
 * Opens one uploaded document through a 5-minute link from the server, which
 * checks role and sensitivity first (ticket 6). Shared by the applicant's page
 * and the staff review page (ticket 7).
 */
export function DocumentLinkButton({ d, onError }: { d: { id: string }; onError: (m: string) => void }) {
  const [busy, setBusy] = useState(false)
  async function open() {
    setBusy(true)
    // Open the window first, inside the tap, so phone browsers don't block it.
    const win = window.open('', '_blank')
    try {
      const res = await fetch(`/api/v1/documents/${d.id}/link`)
      const body = (await res.json().catch(() => ({}))) as { url?: string; error?: string }
      if (!res.ok || !body.url) throw new Error(body.error ?? 'The document could not be opened.')
      if (win) {
        win.opener = null
        win.location.href = body.url
      } else window.location.href = body.url
    } catch (e) {
      win?.close()
      onError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <button type="button" className="link-btn" onClick={open} disabled={busy}>
      {busy ? 'Opening…' : 'View'}
    </button>
  )
}
