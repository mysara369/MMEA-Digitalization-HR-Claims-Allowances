import { createFileRoute, redirect, useNavigate } from '@tanstack/react-router'
import { useState } from 'react'
import { SignedInPage } from '~/components/SignedInPage'
import { guardPage } from '~/functions/auth'
import { fetchStartableServices } from '~/functions/applications'

// New application, step 1: choose an open service (ARCHITECTURE §3). The
// server checks again that it is open and that you may apply.
export const Route = createFileRoute('/applications_/new')({
  beforeLoad: () => guardPage('/applications'),
  loader: async () => {
    const data = await fetchStartableServices()
    if ('signedOut' in data) throw redirect({ to: '/sign-in' })
    return data
  },
  head: () => ({ meta: [{ title: 'New application · eHARMONY' }] }),
  component: Page,
})

function Page() {
  const { access } = Route.useRouteContext()
  const { services } = Route.useLoaderData()
  const navigate = useNavigate()
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function start(code: string) {
    setBusy(code)
    setError(null)
    try {
      const res = await fetch('/api/v1/applications', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ serviceCode: code }) })
      const body = (await res.json().catch(() => ({}))) as { id?: string; error?: string }
      if (!res.ok || !body.id) throw new Error(body.error ?? 'The application could not be started. Please try again.')
      await navigate({ to: '/applications/$id', params: { id: body.id } })
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      setBusy(null)
    }
  }

  return (
    <SignedInPage access={access} title="New application">
      <p className="muted">Choose the service. You can read each service's rules and checklist on the Services page first.</p>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {services.length === 0 && <p className="muted">No service is open for applications right now.</p>}
      {services.map((s) => (
        <section key={s.code} className="svc" data-testid={`start-${s.code}`}>
          <div className="svc-head">
            <div>
              <b>{s.name}</b>
            </div>
            <button type="button" className="btn btn-go" disabled={busy !== null} onClick={() => start(s.code)}>
              {busy === s.code ? 'Starting…' : 'Start'}
            </button>
          </div>
        </section>
      ))}
    </SignedInPage>
  )
}
