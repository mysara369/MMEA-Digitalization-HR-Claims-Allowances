import { createFileRoute, redirect } from '@tanstack/react-router'
import { useState } from 'react'
import { SignedInPage } from '~/components/SignedInPage'
import { guardPage } from '~/functions/auth'
import { fetchServices } from '~/functions/services'
import { AVAILABILITY_LABELS, conditionLabel, formatDate, formatSen, routeStepLabel } from '~/lib/service-labels'
import type { ServiceView } from '~/server/services'

// Services and guidelines (ARCHITECTURE §3; ticket 5). Every signed-in user.
// Everything about a service's rules comes from the database: the published
// rule version in force and the guidelines table. Layout follows the mockup.
export const Route = createFileRoute('/services')({
  beforeLoad: () => guardPage('/services'),
  loader: async () => {
    const data = await fetchServices()
    if ('signedOut' in data) throw redirect({ to: '/sign-in' })
    return data
  },
  head: () => ({ meta: [{ title: 'Services and guidelines · eHARMONY' }] }),
  component: Page,
})

function Page() {
  const { access } = Route.useRouteContext()
  const { services } = Route.useLoaderData()
  const [q, setQ] = useState('')
  const needle = q.trim().toLowerCase()
  const shown = needle ? services.filter((s) => `${s.name} ${s.description ?? ''} ${s.code}`.toLowerCase().includes(needle)) : services
  return (
    <SignedInPage access={access} title="Services and guidelines">
      <p className="muted">Read the rules and checklist before you start, so your first submission is complete.</p>
      <input
        type="search"
        className="search"
        placeholder="Search services"
        aria-label="Search services"
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      {shown.length === 0 && <p className="muted">No service matches your search.</p>}
      {shown.map((s, i) => (s.availability === 'open' ? <OpenService key={s.code} s={s} startOpen={i === 0 && !needle} /> : <ClosedService key={s.code} s={s} />))}
      <p className="muted small-note">
        This page reads the published service rules, so a rule change shows here on the day it takes effect.
      </p>
    </SignedInPage>
  )
}

function ClosedService({ s }: { s: ServiceView }) {
  return (
    <section className="svc svc-closed" data-testid={`service-${s.code}`}>
      <div className="svc-head">
        <div>
          <b>{s.name}</b>
          {s.description && <div className="muted small-note">{s.description}</div>}
        </div>
        <span className="pill pill-mute">{AVAILABILITY_LABELS[s.availability]}</span>
      </div>
    </section>
  )
}

function OpenService({ s, startOpen }: { s: ServiceView; startOpen: boolean }) {
  const r = s.rules!
  return (
    <details className="svc" open={startOpen} data-testid={`service-${s.code}`}>
      <summary className="svc-head">
        <div>
          <b>{s.name}</b>
          {r.circularRef && <div className="muted small-note">{r.circularRef}</div>}
        </div>
        <span className="pill pill-ok">{AVAILABILITY_LABELS.open}</span>
      </summary>
      <div className="svc-body">
        <p className="muted small-note" data-testid="rule-version">
          Rule version {r.version}, in force since {formatDate(r.effectiveFrom)}
        </p>
        {s.description && (
          <>
            <h3>About this service</h3>
            <p>{s.description}</p>
          </>
        )}
        <h3>What you need</h3>
        <ul className="chk" data-testid="checklist">
          {r.checklist.map((c) => (
            <li key={c.key}>
              <span>
                {c.label}
                {c.medical && <span className="tag">Medical, restricted</span>}
                {!c.required && <span className="muted"> (optional)</span>}
                {c.requiredWhen && <span className="muted small-note"> · {conditionLabel(c.requiredWhen)}</span>}
              </span>
            </li>
          ))}
        </ul>
        <h3>Route</h3>
        <ol className="route" data-testid="route">
          {r.route.map((step) => (
            <li key={step.stepOrder}>{routeStepLabel(step)}</li>
          ))}
        </ol>
        <h3>Limits</h3>
        <p>
          {r.entitlementCapSen === null ? 'No single cap in the rules.' : `Up to ${formatSen(r.entitlementCapSen)} per claim.`}{' '}
          {r.slaDays === null ? 'Target turnaround not set yet.' : `Target turnaround ${r.slaDays} working days.`}
        </p>
        {r.changeNote && (
          <p className="notice small-note" data-testid="change-note">
            About this version: {r.changeNote}
          </p>
        )}
        <h3>Rules and references</h3>
        {s.guidelines.length === 0 ? (
          <p className="muted">No documents published yet.</p>
        ) : (
          <ul className="guides" data-testid="guidelines">
            {s.guidelines.map((g) => (
              <li key={g.title}>
                {g.url ? (
                  <a href={g.url} target="_blank" rel="noopener noreferrer">
                    {g.title}
                  </a>
                ) : (
                  g.title
                )}
                {g.circularRef && <span className="muted small-note"> · {g.circularRef}</span>}
              </li>
            ))}
          </ul>
        )}
        <p className="muted small-note">Online applications open with the next release (ticket 6).</p>
      </div>
    </details>
  )
}
