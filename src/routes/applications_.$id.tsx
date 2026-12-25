import { createFileRoute, Link, notFound, redirect, useRouter } from '@tanstack/react-router'
import { useEffect, useMemo, useState } from 'react'
import { DocumentLinkButton } from '~/components/DocumentLinkButton'
import { SignedInPage } from '~/components/SignedInPage'
import { fetchApplication } from '~/functions/applications'
import { guardPage } from '~/functions/auth'
import { isRequired, missingItems, needsPatientName, PATIENT_NAME_FIELD, PATIENT_NAME_MAX, PATIENT_RELATIONSHIP_FIELD } from '~/lib/form-fields'
import { conditionLabel, formatDate, formatSen } from '~/lib/service-labels'
import { actionLabel, formatBytes, formatTimestamp, statusLabel } from '~/lib/status-labels'
import type { ApplicationView, DocumentView, OwnApplicationView } from '~/server/applications'

// New application, step 2: the form, uploads and the completeness check
// (ARCHITECTURE §3; ticket 6). Phone first. Everything shown here comes from
// the server: personal details from the HRMIS copy, the checklist and its
// conditions from the rule version. The page's own check is a convenience;
// the server checks completeness, the amount and every file again.
export const Route = createFileRoute('/applications_/$id')({
  // The bell links straight from one application to another: start afresh, so nothing typed for one carries to the next.
  remountDeps: ({ params }) => params,
  beforeLoad: () => guardPage('/applications'),
  loader: async ({ params }) => {
    const data = await fetchApplication({ data: { id: params.id } })
    if ('signedOut' in data) throw redirect({ to: '/sign-in' })
    if ('notFound' in data) throw notFound()
    if ('unavailable' in data) throw new Error(data.unavailable)
    return data
  },
  head: () => ({ meta: [{ title: 'Application · eHARMONY' }] }),
  component: Page,
  errorComponent: ({ error }) => (
    <main className="page">
      <h1>This application can't be shown right now</h1>
      <p className="error" role="alert">
        {error instanceof Error ? error.message : "Please try again later."}
      </p>
      <p>
        <a href="/applications">Back to my applications</a>
      </p>
    </main>
  ),
  notFoundComponent: () => (
    <main className="page">
      <h1>Application not found</h1>
      <p>
        <a href="/applications">Back to my applications</a>
      </p>
    </main>
  ),
})

const EDITABLE = ['draft', 'returned']

/** Longest side of a photo after shrinking. Enough to read a receipt. */
const MAX_PHOTO_SIDE = 2000

/**
 * Re-draws a photo at most 2000 px on its longest side as a JPEG. Phone
 * photos then fit the 4 MB limit, and the copy carries no camera data
 * (location, device). PDFs and anything the browser can't draw go as they are;
 * the server decides.
 */
async function shrinkPhoto(file: File): Promise<Blob> {
  if (!file.type.startsWith('image/')) return file
  try {
    const bitmap = await createImageBitmap(file)
    const scale = Math.min(1, MAX_PHOTO_SIDE / Math.max(bitmap.width, bitmap.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(bitmap.width * scale)
    canvas.height = Math.round(bitmap.height * scale)
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    bitmap.close()
    const out = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85))
    return out ?? file
  } catch {
    return file
  }
}

function senToInput(sen: number | null): string {
  if (sen === null) return ''
  return `${Math.trunc(sen / 100)}.${String(sen % 100).padStart(2, '0')}`
}

function Page() {
  const { access } = Route.useRouteContext()
  const { application: a } = Route.useLoaderData()
  return (
    <SignedInPage access={access} title={a.service.name}>
      <p>
        <span className="pill pill-mute" data-testid="status">
          {statusLabel(a.status, a.payment !== null)}
        </span>{' '}
        <span className="muted small-note">Rule version {a.rules.version}</span>
      </p>
      <p data-testid="holder">{a.holder ? <>With: <b>{a.holder}</b></> : 'Closed. Nothing more to do.'}</p>
      {EDITABLE.includes(a.status) ? <EditForm key={`${a.id}:${a.status}`} a={a} /> : <Submitted a={a} />}
      {a.status === 'returned' && <Timeline a={a} />}
      <p>
        <Link to="/applications">Back to my applications</Link>
      </p>
    </SignedInPage>
  )
}

function Details({ a }: { a: ApplicationView }) {
  return (
    <>
      <h2 className="h2">Your details</h2>
      <p className="muted small-note">From HRMIS. If something is wrong, ask your RC HR office to correct it in HRMIS.</p>
      <dl className="kv" data-testid="details">
        <div>
          <dt>Name</dt>
          <dd>{a.applicant.fullName}</dd>
        </div>
        <div>
          <dt>Service number</dt>
          <dd>{a.applicant.serviceNo}</dd>
        </div>
        <div>
          <dt>Responsibility centre</dt>
          <dd>{a.applicant.rcName}</dd>
        </div>
      </dl>
    </>
  )
}

/** Every dated step, oldest first. The payment's own date comes from the payment record, not the event. */
function Timeline({ a }: { a: OwnApplicationView }) {
  return (
    <>
      <h2 className="h2">Timeline</h2>
      <ol className="tl" data-testid="timeline">
        {a.timeline.map((e, i) => (
          <li key={i} className={e.action === 'return' || e.action === 'reject' ? 'back' : e.action === 'approve' || e.action === 'mark_paid' ? 'end' : undefined}>
            <b>{e.action === 'mark_paid' ? 'Paid' : e.action === 'submit' && a.timeline.slice(0, i).some((x) => x.action === 'submit') ? 'Resubmitted' : actionLabel(e.action)}</b>
            <span className="muted small-note">
              {formatTimestamp(e.at)} · {e.by}
            </span>
            {e.action === 'mark_paid' && a.payment && (
              <span className="small-note">
                {formatSen(a.payment.paidSen)}, paid on {formatDate(a.payment.paidOn)}
              </span>
            )}
            {e.reasonLabel && <span className="small-note">Reason: {e.reasonLabel}</span>}
            {e.comment && <q className="small-note">{e.comment}</q>}
          </li>
        ))}
      </ol>
    </>
  )
}

function EditForm({ a }: { a: ApplicationView }) {
  const router = useRouter()
  const [form, setForm] = useState<Record<string, string>>(a.form)
  const [amount, setAmount] = useState(senToInput(a.claimedSen))
  const [docs, setDocs] = useState<DocumentView[]>(a.documents)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [serverMissing, setServerMissing] = useState<{ key: string; label: string }[] | null>(null)
  const [dependants, setDependants] = useState<{ fullName: string; relationship: string }[] | null>(null)

  const relationship = form[PATIENT_RELATIONSHIP_FIELD]
  const wantsName = needsPatientName(a.questions, form)
  const uploaded = useMemo(() => new Set(docs.map((d) => d.docType)), [docs])
  const missing = missingItems(a.rules.checklist, form, uploaded)
  const unanswered = a.questions.filter((q) => !form[q.field])
  // Show required items for these answers, optional items, and anything already uploaded.
  const shown = a.rules.checklist.filter((i) => isRequired(i, form) || !i.required || uploaded.has(i.key))

  useEffect(() => {
    if (!wantsName || dependants !== null) return
    fetch('/api/v1/me/dependants')
      .then(async (r) => (r.ok ? ((await r.json()) as { dependants: { fullName: string; relationship: string }[] }).dependants : []))
      .then(setDependants)
      .catch(() => setDependants([]))
  }, [wantsName, dependants])

  const matching = (dependants ?? []).filter((d) => d.relationship === relationship || (relationship === 'adopted_child' && d.relationship === 'child'))

  function answer(field: string, value: string) {
    setForm((f) => {
      const next = { ...f, [field]: value }
      if (field === PATIENT_RELATIONSHIP_FIELD) delete next[PATIENT_NAME_FIELD]
      return next
    })
    setServerMissing(null)
  }

  function payload() {
    const f = { ...form }
    if (!wantsName) delete f[PATIENT_NAME_FIELD]
    return JSON.stringify({ form: f, claimedAmount: amount })
  }

  async function call(label: string, run: () => Promise<void>) {
    setBusy(label)
    setError(null)
    setNotice(null)
    try {
      await run()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(null)
    }
  }

  const save = () =>
    call('save', async () => {
      const res = await fetch(`/api/v1/applications/${a.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: payload() })
      const body = (await res.json().catch(() => ({}))) as { error?: string }
      if (!res.ok) throw new Error(body.error ?? 'The draft could not be saved.')
      setNotice('Draft saved.')
    })

  const submit = () =>
    call('submit', async () => {
      const res = await fetch(`/api/v1/applications/${a.id}/submit`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: payload() })
      const body = (await res.json().catch(() => ({}))) as { error?: string; missing?: { key: string; label: string }[] }
      if (!res.ok) {
        if (body.missing) setServerMissing(body.missing)
        throw new Error(body.error ?? 'The application could not be submitted.')
      }
      await router.invalidate()
    })

  const upload = (docType: string, file: File) =>
    call(`upload:${docType}`, async () => {
      const blob = await shrinkPhoto(file)
      const fd = new FormData()
      fd.set('docType', docType)
      fd.set('file', blob, blob.type === 'application/pdf' ? 'document.pdf' : 'photo.jpg')
      const res = await fetch(`/api/v1/applications/${a.id}/documents`, { method: 'POST', body: fd })
      const body = (await res.json().catch(() => ({}))) as { document?: DocumentView; error?: string }
      if (!res.ok || !body.document) throw new Error(body.error ?? 'The file could not be uploaded.')
      setDocs((d) => [...d, body.document!])
      setServerMissing(null)
    })

  const remove = (d: DocumentView) =>
    call(`remove:${d.id}`, async () => {
      const res = await fetch(`/api/v1/applications/${a.id}/documents/${d.id}`, { method: 'DELETE' })
      if (!res.ok && res.status !== 404) {
        const body = (await res.json().catch(() => ({}))) as { error?: string }
        throw new Error(body.error ?? 'The document could not be removed.')
      }
      setDocs((list) => list.filter((x) => x.id !== d.id))
    })

  const ready = missing.length === 0 && unanswered.length === 0 && (!wantsName || !!form[PATIENT_NAME_FIELD]?.trim()) && (!a.amountRequired || amount.trim() !== '')

  return (
    <div className="form app-form">
      {a.status === 'returned' && (
        <div className="notice" data-testid="returned">
          <p style={{ margin: 0 }}>This application was returned to you. Fix what was asked for, then submit it again.</p>
          {a.lastReturn && (
            <p style={{ margin: '0.5rem 0 0' }}>
              <b>{a.lastReturn.reasonLabel}</b>: {a.lastReturn.comment}
            </p>
          )}
        </div>
      )}
      <Details a={a} />

      {a.questions.length > 0 && <h2 className="h2">About the claim</h2>}
      {a.questions.map((q) => (
        <fieldset key={q.field} className="q" data-testid={`q-${q.field}`}>
          <legend>{q.label}</legend>
          {q.options.map((o) => (
            <label key={o.value} className="opt">
              <input type="radio" name={q.field} value={o.value} checked={form[q.field] === o.value} onChange={() => answer(q.field, o.value)} />
              {o.label}
            </label>
          ))}
        </fieldset>
      ))}

      {wantsName && (
        <label>
          Patient's name
          {matching.length > 0 && (
            <select value={matching.some((d) => d.fullName === form[PATIENT_NAME_FIELD]) ? form[PATIENT_NAME_FIELD] : ''} onChange={(e) => answer(PATIENT_NAME_FIELD, e.target.value)}>
              <option value="">Choose from your HRMIS family record…</option>
              {matching.map((d) => (
                <option key={d.fullName} value={d.fullName}>
                  {d.fullName}
                </option>
              ))}
            </select>
          )}
          <input
            type="text"
            maxLength={PATIENT_NAME_MAX}
            autoComplete="off"
            placeholder={matching.length > 0 ? 'Or type the name' : 'Name as on the identity document'}
            value={form[PATIENT_NAME_FIELD] ?? ''}
            onChange={(e) => answer(PATIENT_NAME_FIELD, e.target.value)}
          />
        </label>
      )}

      <label>
        {a.amountRequired ? 'Amount claimed (RM)' : 'Estimated cost (RM, optional)'}
        <input type="text" inputMode="decimal" placeholder="0.00" value={amount} onChange={(e) => setAmount(e.target.value)} data-testid="amount" />
      </label>

      <h2 className="h2">Documents</h2>
      <p className="muted small-note">PDF, JPEG or PNG, up to 4 MB each. Photos are shrunk on your phone before upload. Medical documents can be opened only by the HR verifier and approver, never by Finance.</p>
      <ul className="chk upload-list" data-testid="checklist">
        {shown.map((item) => {
          const mine = docs.filter((d) => d.docType === item.key)
          const needed = isRequired(item, form)
          return (
            <li key={item.key} data-testid={`item-${item.key}`} className={needed && mine.length === 0 ? 'item-missing' : undefined}>
              <div>
                {mine.length > 0 ? '✓ ' : needed ? '• ' : ''}
                {item.label}
                {item.medical && <span className="tag">Medical, restricted</span>}
                {!item.required && <span className="muted"> (optional)</span>}
                {item.requiredWhen && <span className="muted small-note"> · {conditionLabel(item.requiredWhen)}</span>}
              </div>
              {mine.map((d) => (
                <div key={d.id} className="file-row">
                  <span className="muted small-note">
                    {d.mimeType === 'application/pdf' ? 'PDF' : 'Photo'}, {formatBytes(d.sizeBytes)}
                    {d.pageCount ? `, ${d.pageCount} page${d.pageCount === 1 ? '' : 's'}` : ''}
                  </span>
                  <DocumentLinkButton d={d} onError={setError} />
                  <button type="button" className="link-btn" disabled={busy !== null} onClick={() => remove(d)}>
                    Remove
                  </button>
                </div>
              ))}
              <label className="file-pick">
                <span>{busy === `upload:${item.key}` ? 'Uploading…' : mine.length > 0 ? 'Add another file' : 'Add photo or PDF'}</span>
                <input
                  type="file"
                  accept="application/pdf,image/jpeg,image/png,image/*"
                  disabled={busy !== null}
                  onChange={(e) => {
                    const f = e.target.files?.[0]
                    e.target.value = ''
                    if (f) void upload(item.key, f)
                  }}
                />
              </label>
            </li>
          )
        })}
      </ul>

      <div className={ready ? 'checkbox-ok' : 'warnbox'} data-testid="completeness">
        {ready ? (
          <>
            <b>Ready to submit.</b> The server checks it again when you press Submit.
          </>
        ) : (
          <>
            <b>Still needed:</b>{' '}
            {[
              ...unanswered.map((q) => q.label),
              ...(wantsName && !form[PATIENT_NAME_FIELD]?.trim() ? ["Patient's name"] : []),
              ...(a.amountRequired && !amount.trim() ? ['Amount claimed'] : []),
              ...missing.map((m) => m.label),
            ].join(' · ')}
          </>
        )}
      </div>
      {serverMissing && serverMissing.length > 0 && (
        <div className="error" role="alert" data-testid="server-missing">
          The server found these documents missing: {serverMissing.map((m) => m.label).join(' · ')}
        </div>
      )}
      {error && (
        <p className="error" role="alert" data-testid="error">
          {error}
        </p>
      )}
      {notice && <p className="muted">{notice}</p>}
      <div className="sticky-actions">
        <button type="button" className="btn" disabled={busy !== null} onClick={save}>
          {busy === 'save' ? 'Saving…' : 'Save draft'}
        </button>
        <button type="button" className="btn btn-go" disabled={busy !== null || !ready} onClick={submit} data-testid="submit">
          {busy === 'submit' ? 'Submitting…' : a.status === 'returned' ? 'Submit again' : 'Submit'}
        </button>
      </div>
    </div>
  )
}

const NEXT: Record<string, string> = {
  submitted: 'Your RC HR verifier checks it next. You can follow it on My applications.',
  under_verification: 'HR is checking it. You can follow it on My applications.',
  pending_approval: 'HR has verified it, and it is waiting for the approving officer.',
}

function Submitted({ a }: { a: OwnApplicationView }) {
  const [error, setError] = useState<string | null>(null)
  const labelOf = (key: string) => a.rules.checklist.find((i) => i.key === key)?.label ?? key
  return (
    <div className="app-form">
      {a.rejection ? (
        <div className="warnbox" data-testid="rejected">
          <p style={{ margin: 0 }}>This application was rejected on {formatTimestamp(a.rejection.at)} and is closed.</p>
          <p style={{ margin: '6px 0 0' }}>
            <b>{a.rejection.reasonLabel}</b>: {a.rejection.comment}
          </p>
        </div>
      ) : a.payment ? (
        <div className="checkbox-ok" data-testid="paid">
          <b>
            Paid {formatSen(a.payment.paidSen)} on {formatDate(a.payment.paidOn)}.
          </b>{' '}
          Finance paid it through its own system and recorded it here.
          {a.approval && <p style={{ margin: '6px 0 0' }}>{a.approval.comment}</p>}
        </div>
      ) : a.approval ? (
        <div className="checkbox-ok" data-testid="approved">
          <b>Approved on {formatTimestamp(a.approval.at)}.</b> {a.approval.comment}
        </div>
      ) : (
        <p className="checkbox-ok" data-testid="submitted">
          <b>Submitted{a.submittedAt ? ` on ${formatTimestamp(a.submittedAt)}` : ''}.</b> {NEXT[a.status] ?? 'You can follow it on My applications.'}
        </p>
      )}
      <Timeline a={a} />
      <Details a={a} />
      <h2 className="h2">What you sent</h2>
      <dl className="kv">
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
          <dt>Amount</dt>
          <dd>{formatSen(a.claimedSen ?? 0)}</dd>
        </div>
      </dl>
      <ul className="chk">
        {a.documents.map((d) => (
          <li key={d.id} className="file-row">
            <span>
              {labelOf(d.docType)}
              {d.medical && <span className="tag">Medical, restricted</span>}
            </span>
            <DocumentLinkButton d={d} onError={setError} />
          </li>
        ))}
      </ul>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}
