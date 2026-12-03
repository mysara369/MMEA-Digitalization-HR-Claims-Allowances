import { createFileRoute } from '@tanstack/react-router'
import { fetchHealth } from '~/functions/health'

export const Route = createFileRoute('/health')({
  loader: () => fetchHealth(),
  component: HealthPage,
  head: () => ({ meta: [{ title: 'Health · eHARMONY' }] }),
})

const dbLabel = { ok: 'Connected', not_configured: 'Not configured', unreachable: 'Unreachable' } as const

function HealthPage() {
  const h = Route.useLoaderData()
  const rows: Array<[string, string]> = [
    ['Version', `${h.version} (${h.commit})`],
    ['Environment', h.environment],
    ['Branch', h.branch ?? '—'],
    ['Database', dbLabel[h.database]],
    ['Checked at', h.checkedAt],
  ]
  return (
    <main className="page">
      <h1>System health</h1>
      <p className="muted">Synthetic data only. HRMIS remains the System of Record.</p>
      <dl className="kv" data-testid="health">
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
    </main>
  )
}
