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

function Actions({ r }: { r: ReviewView }) {
  const router = useRouter()
  const [reasonCode, setReasonCode] = useState('')
  const [comment, setComment] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const canReturn = r.actions.includes('return')

  async function act(action: string) {
    setError(null)
    if (action === 'return' && (!reasonCode || !comment.trim())) {
      setError('Choose a reason and write a comment telling the applicant what to fix.')
      return
    }
    setBusy(action)
    try {
      const res = await fetch(`/api/v1/applications/${r.application.id}/actions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action, ...(action === 'return' ? { reasonCode } : {}), comment: comment.trim() || undefined }),
      })
      const body = (await res.json().catch(() => ({}))) as { error?: string }
      if (!res.ok) throw new Error(body.error ?? 'The action could not be saved. Please try again.')
      await router.navigate({ to: '/queue' })
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      setBusy(null)
    }
  }

  return (
    <div className="form app-form" data-testid="actions">
      {canReturn && (
        <label>
          Reason <span className="muted small-note">(needed to return)</span>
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
        Comment <span className="muted small-note">(needed to return; optional to verify)</span>
        <textarea rows={3} maxLength={2000} value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Tell the applicant exactly what to fix" />
      </label>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="sticky-actions">
        {canReturn && (
          <button type="button" className="btn" disabled={busy !== null} onClick={() => act('return')}>
            {busy === 'return' ? 'Returning…' : 'Return'}
          </button>
        )}
        {r.actions.includes('verify') && (
          <button type="button" className="btn btn-go" disabled={busy !== null} onClick={() => act('verify')}>
            {busy === 'verify' ? 'Verifying…' : 'Verify and forward'}
          </button>
        )}
      </div>
    </div>
  )
}
