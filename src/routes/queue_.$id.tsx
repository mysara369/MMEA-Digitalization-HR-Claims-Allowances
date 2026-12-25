import { createFileRoute, Link, notFound, redirect, useRouter } from '@tanstack/react-router'
import { useState } from 'react'
import { DocumentLinkButton } from '~/components/DocumentLinkButton'
import { SignedInPage } from '~/components/SignedInPage'
import { guardPage } from '~/functions/auth'
import { fetchReview } from '~/functions/review'
import { PATIENT_NAME_FIELD } from '~/lib/form-fields'
import { formatSen, stepLabel } from '~/lib/service-labels'
import { actionLabel, formatBytes, formatTimestamp, statusLabel } from '~/lib/status-labels'
import type { ReviewView } from '~/server/review'

// Application review (ARCHITECTURE §3; ticket 7). Phone first. Shows the claim,
// its documents (each opened through the server's role and sensitivity check),
// the audit history, and the actions this user may take now. The server
// repeats every check when an action is sent.
//
// Ticket 17 adds the Finance print documents (Print Kew.8) to this page, from
// the pinned rule version's list, once the application reaches their status.
export const Route = createFileRoute('/queue_/$id')({
  beforeLoad: () => guardPage('/queue'),
  loader: async ({ params }) => {
    const data = await fetchReview({ data: { id: params.id } })
    if ('signedOut' in data) throw redirect({ to: '/sign-in' })
    if ('notFound' in data) throw notFound()
    return data
  },
  head: () => ({ meta: [{ title: 'Review · eHARMONY' }] }),
  component: Page,
  errorComponent: ({ error }) => (
    <main className="page">
      <h1>This application can't be shown right now</h1>
      <p className="error" role="alert">
        {error instanceof Error ? error.message : 'Please try again later.'}
      </p>
      <p>
        <a href="/queue">Back to the work queue</a>
      </p>
    </main>
  ),
  notFoundComponent: () => (
    <main className="page">
      <h1>Application not found</h1>
      <p>
        <a href="/queue">Back to the work queue</a>
      </p>
    </main>
  ),
})

function Page() {
  const { access } = Route.useRouteContext()
  const { review: r } = Route.useLoaderData()
  const a = r.application
  const [error, setError] = useState<string | null>(null)
  const labelOf = (key: string) => a.rules.checklist.find((i) => i.key === key)?.label ?? key
  return (
    <SignedInPage access={access} title={a.applicant.fullName}>
      <p>
        <span className="pill pill-mute" data-testid="status">
          {statusLabel(a.status)}
        </span>{' '}
        <span className="muted small-note">
          {a.service.name} · pinned to rule version {a.rules.version}
          {r.step && ` · step ${r.step.order}, ${stepLabel(r.step.role)}${r.step.holder === 'hq' ? ' (HQ)' : ''}`}
        </span>
      </p>

      <dl className="kv" data-testid="details">
        <div>
          <dt>Service number</dt>
          <dd>{a.applicant.serviceNo}</dd>
        </div>
        <div>
          <dt>Responsibility centre</dt>
          <dd>{a.applicant.rcName}</dd>
        </div>
        {a.questions.map((q) => (
          <div key={q.field}>
            <dt>{q.label}</dt>
            <dd>{q.options.find((o) => o.value === a.form[q.field])?.label ?? '—'}</dd>
          </div>
        ))}
        {a.form[PATIENT_NAME_FIELD] && (
          <div>
            <dt>Patient</dt>
            <dd>{a.form[PATIENT_NAME_FIELD]}</dd>
          </div>
        )}
        <div>
          <dt>Claimed</dt>
          <dd>{a.claimedSen === null ? '—' : formatSen(a.claimedSen)}</dd>
        </div>
        {a.approvedSen !== null && (
          <div>
            <dt>Approved</dt>
            <dd>{formatSen(a.approvedSen)}</dd>
          </div>
        )}
      </dl>
      {a.rules.entitlementCapSen === null ? (
        <p className="muted small-note">No single cap in this rule version: check item limits against the guide.</p>
      ) : (
        <p className="muted small-note">Cap in rule version {a.rules.version}: {formatSen(a.rules.entitlementCapSen)}.</p>
      )}

      <h2 className="h2">Documents</h2>
      <ul className="chk" data-testid="documents">
        {r.documents.map((d) => (
          <li key={d.id} className="file-row">
            <span>
              {labelOf(d.docType)}
              {d.medical && <span className="tag">Medical, restricted</span>}
              <span className="muted small-note">
                {' '}
                · {formatBytes(d.sizeBytes)}
                {d.pageCount ? ` · ${d.pageCount} page${d.pageCount === 1 ? '' : 's'}` : ''}
              </span>
            </span>
            {d.canOpen ? <DocumentLinkButton d={d} onError={setError} /> : <span className="muted small-note">Hidden for your role</span>}
          </li>
        ))}
      </ul>
      {a.missing.length > 0 && <p className="warnbox">Missing for these answers: {a.missing.map((m) => m.label).join(', ')}</p>}

      <h2 className="h2">History</h2>
      <ol className="route" data-testid="history">
        {r.history.map((h, i) => (
          <li key={i}>
            <b>{actionLabel(h.action)}</b>{' '}
            <span className="muted small-note">
              {formatTimestamp(h.at)} · {h.actorName} ({h.actorRole}){h.channel ? ` · ${h.channel}` : ''}
            </span>
            {h.reasonLabel && <div className="small-note">Reason: {h.reasonLabel}</div>}
            {h.comment && <q className="small-note">{h.comment}</q>}
          </li>
        ))}
      </ol>

      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {r.actions.length > 0 ? <Actions r={r} /> : <p className="warnbox" data-testid="cannot-act">You can view this application but not act on it. {r.cannotAct}</p>}

      <p>
        <Link to="/queue">Back to the work queue</Link>
      </p>
    </SignedInPage>
  )
}

/** 12050 → "120.50", for the amount box. */
const senToInput = (sen: number) => `${Math.trunc(sen / 100)}.${String(sen % 100).padStart(2, '0')}`

const BUTTONS: Record<string, { label: string; busy: string; className: string }> = {
  reject: { label: 'Reject', busy: 'Rejecting…', className: 'btn btn-bad' },
  return: { label: 'Return', busy: 'Returning…', className: 'btn' },
  verify: { label: 'Verify and forward', busy: 'Verifying…', className: 'btn btn-go' },
  approve: { label: 'Approve', busy: 'Approving…', className: 'btn btn-go' },
}
/** Brings the rejection warning into view: on a phone it opens below the fold. */
const showInView = (el: HTMLElement | null) => el?.scrollIntoView({ block: 'nearest' })

const BUTTON_ORDER = ['reject', 'return', 'verify', 'approve']

function Actions({ r }: { r: ReviewView }) {
  const router = useRouter()
  const claimedSen = r.application.claimedSen ?? 0
  const capSen = r.application.rules.entitlementCapSen
  const maxSen = Math.min(claimedSen, capSen ?? claimedSen, r.application.approvedSen ?? claimedSen)
  const [reasonCode, setReasonCode] = useState('')
  const [comment, setComment] = useState('')
  const [amount, setAmount] = useState(senToInput(maxSen))
  const [confirmReject, setConfirmReject] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const canApprove = r.actions.includes('approve')
  const canReject = r.actions.includes('reject')
  const needsReason = canReject ? 'needed to return or reject' : 'needed to return'

  async function act(action: string) {
    setError(null)
    if ((action === 'return' || action === 'reject') && (!reasonCode || !comment.trim())) {
      setConfirmReject(false)
      setError(`Choose a reason and write a comment telling the applicant ${action === 'reject' ? 'why it is rejected' : 'what to fix'}.`)
      return
    }
    // Rejecting ends the application, so it takes a second press.
    if (action === 'reject' && !confirmReject) {
      setConfirmReject(true)
      return
    }
    setBusy(action)
    try {
      const res = await fetch(`/api/v1/applications/${r.application.id}/actions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          action,
          ...(action === 'return' || action === 'reject' ? { reasonCode } : {}),
          ...(action === 'approve' && claimedSen > 0 ? { approvedAmount: amount } : {}),
          comment: comment.trim() || undefined,
          seenEventId: r.lastEventId,
        }),
      })
      const body = (await res.json().catch(() => ({}))) as { error?: string }
      if (!res.ok) throw new Error(body.error ?? 'The action could not be saved. Please try again.')
      await router.navigate({ to: '/queue' })
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      setConfirmReject(false)
      setBusy(null)
    }
  }

  return (
    <div className="form app-form" data-testid="actions">
      {canApprove && claimedSen > 0 && (
        <label>
          Approved amount (RM) <span className="muted small-note">(up to {formatSen(maxSen)}; less than claimed needs a comment)</span>
          <input type="text" inputMode="decimal" autoComplete="off" maxLength={20} value={amount} onChange={(e) => setAmount(e.target.value)} />
        </label>
      )}
      {(r.actions.includes('return') || canReject) && (
        <label>
          Reason <span className="muted small-note">({needsReason})</span>
          <select value={reasonCode} onChange={(e) => setReasonCode(e.target.value)}>
            <option value="">Choose a reason</option>
            {r.reasonCodes.map((c) => (
              <option key={c.code} value={c.code}>
                {c.label}
              </option>
            ))}
          </select>
        </label>
      )}
      <label>
        Comment <span className="muted small-note">({needsReason}{r.actions.includes('verify') ? '; optional to verify' : '; the applicant sees it'})</span>
        <textarea rows={3} maxLength={2000} value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Tell the applicant exactly what to fix, or why" />
      </label>
      {r.laterActions.includes('hand_over') && <p className="warnbox">Supporting this application and handing it over to JPA opens in a later release. You can return or reject it now.</p>}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {confirmReject ? (
        <div ref={showInView} role="alertdialog" aria-label="Confirm rejection" data-testid="confirm-reject">
          <p className="warnbox">Rejecting ends this application. The applicant can't resubmit it and would have to start a new one.</p>
          <div className="sticky-actions">
            <button type="button" className="btn" disabled={busy !== null} onClick={() => setConfirmReject(false)}>
              Go back
            </button>
            <button type="button" className="btn btn-bad" disabled={busy !== null} onClick={() => act('reject')}>
              {busy === 'reject' ? 'Rejecting…' : 'Reject for good'}
            </button>
          </div>
        </div>
      ) : (
        <div className="sticky-actions">
          {BUTTON_ORDER.filter((k) => (r.actions as string[]).includes(k)).map((k) => (
            <button key={k} type="button" className={BUTTONS[k]!.className} disabled={busy !== null} onClick={() => act(k)}>
              {busy === k ? BUTTONS[k]!.busy : BUTTONS[k]!.label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
