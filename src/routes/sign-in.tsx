import { createFileRoute } from '@tanstack/react-router'
import { useState, useSyncExternalStore, type FormEvent } from 'react'

// Sign in (ARCHITECTURE §3). The form posts to our own server; the message for
// a refused sign-in is the same whatever the reason (the server decides it).
export const Route = createFileRoute('/sign-in')({
  head: () => ({ meta: [{ title: 'Sign in · eHARMONY' }] }),
  component: SignIn,
})

const noSubscribe = () => () => undefined

function SignIn() {
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // The button works only once the page script has loaded, so the browser
  // never submits the form by itself (which would put the password in a URL).
  const ready = useSyncExternalStore(noSubscribe, () => true, () => false)

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    const form = new FormData(e.currentTarget)
    try {
      const res = await fetch('/api/auth/sign-in', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: form.get('email'), password: form.get('password') }),
      })
      const body = (await res.json().catch(() => ({}))) as { home?: string; error?: string }
      if (res.ok && body.home) {
        window.location.assign(body.home)
        return
      }
      setError(body.error ?? 'Sign-in failed. Please try again.')
    } catch {
      setError('Sign-in is not available right now. Please try again later.')
    }
    setBusy(false)
  }

  return (
    <main className="page narrow">
      <h1>Sign in to eHARMONY</h1>
      <p className="notice">Pilot environment. Use your synthetic test account only.</p>
      <form className="form" method="post" onSubmit={onSubmit} noValidate>
        <label>
          Email
          <input name="email" type="email" autoComplete="username" required />
        </label>
        <label>
          Password
          <input name="password" type="password" autoComplete="current-password" required />
        </label>
        {error && (
          <p className="error" role="alert" data-testid="sign-in-error">
            {error}
          </p>
        )}
        <button type="submit" disabled={busy || !ready}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
    </main>
  )
}
