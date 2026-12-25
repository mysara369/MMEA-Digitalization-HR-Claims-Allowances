import { createFileRoute, Link, notFound, redirect, useRouter } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { DocumentLinkButton } from '~/components/DocumentLinkButton'
import { SignedInPage } from '~/components/SignedInPage'
import { guardPage } from '~/functions/auth'
import { fetchReview } from '~/functions/review'
import { PATIENT_NAME_FIELD } from '~/lib/form-fields'
import { formatDate, formatSen, stepLabel } from '~/lib/service-labels'
import { actionLabel, formatBytes, formatTimestamp, malaysianDay, statusLabel } from '~/lib/status-labels'
import type { ReviewView } from '~/server/review'

// Application review (ARCHITECTURE §3; tickets 7 to 9). Phone first. Shows the claim,
// its documents (each opened through the server's role and sensitivity check),
// the audit history, and the actions this user may take now. The server
// repeats every check when an action is sent.
//
// Ticket 17 adds the Finance print documents (Print Kew.8) to this page, from
// the pinned rule version's list, once the application reaches their status.
export const Route = createFileRoute('/queue_/$id')({
  // The bell links straight from one application to another: start afresh, so nothing typed for one carries to the next.
  remountDeps: ({ params }) => params,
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
          {statusLabel(a.status, a.payment !== null)}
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
        {a.payment && (
          <div>
            <dt>Paid</dt>
            <dd>
              {formatSen(a.payment.paidSen)} on {formatDate(a.payment.paidOn)}
            </dd>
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
  mark_paid: { label: 'Mark paid', busy: 'Saving…', className: 'btn btn-go' },
}
/** Brings a confirmation into view: on a phone it opens below the fold. */
const showInView = (el: HTMLElement | null) => el?.scrollIntoView({ block: 'nearest' })

const BUTTON_ORDER = ['reject', 'return', 'verify', 'approve', 'mark_paid']

function Actions({ r }: { r: ReviewView }) {
  const router = useRouter()
  const claimedSen = r.application.claimedSen ?? 0
  const capSen = r.application.rules.entitlementCapSen
  const maxSen = Math.min(claimedSen, capSen ?? claimedSen, r.application.approvedSen ?? claimedSen)
  const [reasonCode, setReasonCode] = useState('')
  const [comment, setComment] = useState('')
  const [amount, setAmount] = useState(senToInput(maxSen))
  const [paidOn, setPaidOn] = useState('')
  const [reference, setReference] = useState('')
  const [confirming, setConfirming] = useState<'reject' | 'mark_paid' | null>(null)
  // The confirm button opens where the first press was, so it wakes a moment later: a double tap must not confirm.
  const [armed, setArmed] = useState(false)
  useEffect(() => {
    if (!confirming) return
    const t = setTimeout(() => setArmed(true), 700)
    return () => {
      clearTimeout(t)
      setArmed(false)
    }
  }, [confirming])
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const canApprove = r.actions.includes('approve')
  const canReject = r.actions.includes('reject')
  const canPay = r.actions.includes('mark_paid')
  const needsReason = canReject ? 'needed to return or reject' : 'needed to return'

  async function act(action: string) {
    setError(null)
    if ((action === 'return' || action === 'reject') && (!reasonCode || !comment.trim())) {
      setConfirming(null)
      setError(`Choose a reason and write a comment telling the applicant ${action === 'reject' ? 'why it is rejected' : 'what to fix'}.`)
      return
    }
    if (action === 'mark_paid' && (!paidOn || !reference.trim())) {
      setConfirming(null)
      setError('Enter the payment date and the payment reference.')
      return
    }
    // Rejecting or marking paid ends the application, so it takes a second press.
    if ((action === 'reject' || action === 'mark_paid') && confirming !== action) {
      setConfirming(action)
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
          ...(action === 'mark_paid' ? { paidOn, paymentReference: reference.trim() } : {}),
          comment: comment.trim() || undefined,
          seenEventId: r.lastEventId,
        }),
      })
      const body = (await res.json().catch(() => ({}))) as { error?: string }
      if (!res.ok) throw new Error(body.error ?? 'The action could not be saved. Please try again.')
      await router.navigate({ to: '/queue' })
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      setConfirming(null)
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
      {canPay && (
        <>
          <p className="muted small-note">Pay the approved {formatSen(r.application.approvedSen ?? 0)} through your Finance system first, then record it here. eHARMONY moves no money.</p>
          <label>
            Payment date
            <input type="date" min={r.application.approval ? malaysianDay(r.application.approval.at) : undefined} max={malaysianDay(new Date())} value={paidOn} disabled={confirming !== null} onChange={(e) => setPaidOn(e.target.value)} />
          </label>
          <label>
            Payment reference <span className="muted small-note">(from the Finance system; no names)</span>
            <input type="text" autoComplete="off" maxLength={40} value={reference} disabled={confirming !== null} onChange={(e) => setReference(e.target.value)} />
          </label>
        </>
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
        Comment{' '}
        <span className="muted small-note">
          {canPay ? '(optional; kept in the audit trail)' : `(${needsReason}${r.actions.includes('verify') ? '; optional to verify' : '; the applicant sees it'})`}
        </span>
        <textarea rows={3} maxLength={2000} value={comment} onChange={(e) => setComment(e.target.value)} placeholder={canPay ? undefined : 'Tell the applicant exactly what to fix, or why'} />
      </label>
      {r.laterActions.includes('hand_over') && <p className="warnbox">Supporting this application and handing it over to JPA opens in a later release. You can return or reject it now.</p>}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {confirming === 'mark_paid' ? (
        <div ref={showInView} role="alertdialog" aria-label="Confirm payment" data-testid="confirm-paid">
          <p className="warnbox">
            Record {formatSen(r.application.approvedSen ?? 0)} as paid on {formatDate(paidOn)}, reference {reference.trim()}? This closes the claim and can't be undone.
          </p>
          <div className="sticky-actions">
            <button type="button" className="btn" disabled={busy !== null} onClick={() => setConfirming(null)}>
              Go back
            </button>
            <button type="button" className="btn btn-go" disabled={busy !== null || !armed} onClick={() => act('mark_paid')}>
              {busy === 'mark_paid' ? 'Saving…' : 'Confirm paid'}
            </button>
          </div>
        </div>
      ) : confirming === 'reject' ? (
        <div ref={showInView} role="alertdialog" aria-label="Confirm rejection" data-testid="confirm-reject">
          <p className="warnbox">Rejecting ends this application. The applicant can't resubmit it and would have to start a new one.</p>
          <div className="sticky-actions">
            <button type="button" className="btn" disabled={busy !== null} onClick={() => setConfirming(null)}>
              Go back
            </button>
            <button type="button" className="btn btn-bad" disabled={busy !== null || !armed} onClick={() => act('reject')}>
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
