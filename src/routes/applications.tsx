import { createFileRoute, Link, redirect } from '@tanstack/react-router'
import { SignedInPage } from '~/components/SignedInPage'
import { guardPage } from '~/functions/auth'
import { fetchMyApplications } from '~/functions/applications'
import { formatSen } from '~/lib/service-labels'
import { formatTimestamp, statusLabel } from '~/lib/status-labels'

// My applications (ARCHITECTURE §3). Ticket 6: the list and a way to start or
// continue one. Ticket 10: who has each one now, and what to fix.
export const Route = createFileRoute('/applications')({
  beforeLoad: () => guardPage('/applications'),
  loader: async () => {
    const data = await fetchMyApplications()
    if ('signedOut' in data) throw redirect({ to: '/sign-in' })
    return data
  },
  head: () => ({ meta: [{ title: 'My applications · eHARMONY' }] }),
  component: Page,
})

function Page() {
  const { access } = Route.useRouteContext()
  const { applications } = Route.useLoaderData()
  return (
    <SignedInPage access={access} title="My applications">
      <p data-testid="home">
        <Link to="/applications/new" className="btn btn-go">
          Start a new application
        </Link>
      </p>
      {applications.length === 0 ? (
        <p className="muted">You have no applications yet.</p>
      ) : (
        <ul className="apps" data-testid="my-applications">
          {applications.map((a) => (
            <li key={a.id}>
              <Link to="/applications/$id" params={{ id: a.id }}>
                <b>{a.serviceName}</b>
              </Link>
              <span className="pill pill-mute">{statusLabel(a.status, a.paid)}</span>
              {a.toFix && (
                <div className="small-note item-missing">
                  <b>{a.toFix.reasonLabel}</b>: {a.toFix.comment}
                </div>
              )}
              <div className="small-note">{a.holder ? `With: ${a.holder}` : 'Closed'}</div>
              <div className="muted small-note">
                {a.submittedAt ? `Submitted ${formatTimestamp(a.submittedAt)}` : `Started ${formatTimestamp(a.createdAt)}`}
                {a.claimedSen > 0 && ` · ${formatSen(a.claimedSen)}`}
              </div>
            </li>
          ))}
        </ul>
      )}
    </SignedInPage>
  )
}
