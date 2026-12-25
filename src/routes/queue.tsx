import { createFileRoute, Link, redirect } from '@tanstack/react-router'
import { SignedInPage } from '~/components/SignedInPage'
import { guardPage } from '~/functions/auth'
import { fetchQueue } from '~/functions/review'
import { formatSen, stepLabel } from '~/lib/service-labels'
import { formatTimestamp, statusLabel, waitingFor } from '~/lib/status-labels'

// Work queue (ARCHITECTURE §3; ticket 7). Only applications waiting at a step
// this user holds, in their RC and service scope, oldest first. The server
// decides the list; the page only shows it.
export const Route = createFileRoute('/queue')({
  beforeLoad: () => guardPage('/queue'),
  loader: async () => {
    const data = await fetchQueue()
    if ('signedOut' in data) throw redirect({ to: '/sign-in' })
    return data
  },
  head: () => ({ meta: [{ title: 'Work queue · eHARMONY' }] }),
  component: Page,
})

function Page() {
  const { access } = Route.useRouteContext()
  const { items, now } = Route.useLoaderData()
  return (
    <SignedInPage access={access} title="Work queue">
      <p className="muted small-note" data-testid="home">
        Applications waiting at your step, in your responsibility centres and services. Oldest first.
      </p>
      {items.length === 0 ? (
        <div className="kv" style={{ textAlign: 'center' }} data-testid="queue-empty">
          <b>Nothing waiting for you</b>
          <span className="muted small-note">New items arrive here when they reach your step.</span>
        </div>
      ) : (
        <ul className="apps" data-testid="queue">
          {items.map((i) => {
            const overdue = i.slaDays !== null && Date.parse(now) - Date.parse(i.waitingSince) > i.slaDays * 86_400_000
            return (
              <li key={i.id}>
                <Link to="/queue/$id" params={{ id: i.id }}>
                  <b>{i.applicant.fullName}</b>
                </Link>
                <span className="pill pill-mute">{statusLabel(i.status)}</span>
                <div className="muted small-note">
                  {i.service.name} · {i.rcCode} · {i.applicant.serviceNo}
                  {i.approvedSen !== null ? ` · ${formatSen(i.approvedSen)} approved` : i.claimedSen > 0 && ` · ${formatSen(i.claimedSen)}`}
                </div>
                <div className="muted small-note">
                  Step {i.step.order}, {stepLabel(i.step.role)} · waiting {waitingFor(i.waitingSince, now)} (since {formatTimestamp(i.waitingSince)})
                  {overdue && <span className="tag">Over {i.slaDays}-day target</span>}
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </SignedInPage>
  )
}
