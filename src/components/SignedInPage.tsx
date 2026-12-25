import { Link } from '@tanstack/react-router'
import { useState, type ReactNode } from 'react'
import { NotificationBell } from '~/components/NotificationBell'
import type { PageAccess } from '~/server/auth/handlers'

/** Header with the user's name and sign-out, then the page, or a refusal if the role doesn't fit. */
export function SignedInPage({ access, title, children }: { access: Exclude<PageAccess, { status: 'signed_out' }>; title: string; children: ReactNode }) {
  const [signingOut, setSigningOut] = useState(false)
  async function signOut() {
    setSigningOut(true)
    await fetch('/api/auth/sign-out', { method: 'POST' }).catch(() => undefined)
    window.location.assign('/sign-in')
  }
  return (
    <>
      <header className="topbar">
        <strong>eHARMONY</strong>
        <Link to="/services" className="topbar-nav">
          Services
        </Link>
        <span className="topbar-user">{access.fullName}</span>
        <NotificationBell />
        <button type="button" className="link-button" onClick={signOut} disabled={signingOut}>
          Sign out
        </button>
      </header>
      <main className="page">
        {access.status === 'forbidden' ? (
          <>
            <h1>No access</h1>
            <p data-testid="forbidden">Your role doesn't include this page.</p>
            {access.home && <a href={access.home}>Go to your home page</a>}
          </>
        ) : (
          <>
            <h1>{title}</h1>
            {children}
          </>
        )}
        <p className="muted small">
          Pilot. Synthetic data only. <Link to="/health">System health</Link>
        </p>
      </main>
    </>
  )
}
