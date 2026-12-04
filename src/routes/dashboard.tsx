import { createFileRoute } from '@tanstack/react-router'
import { SignedInPage } from '~/components/SignedInPage'
import { guardPage } from '~/functions/auth'

// Role home page (ticket 3). Placeholder until its own ticket; the guard is real.
export const Route = createFileRoute('/dashboard')({
  beforeLoad: () => guardPage('/dashboard'),
  head: () => ({ meta: [{ title: 'Dashboard · eHARMONY' }] }),
  component: Page,
})

function Page() {
  const { access } = Route.useRouteContext()
  return (
    <SignedInPage access={access} title="Dashboard">
      <p data-testid="home">Volume, turnaround time per stage and amounts by service and RC appear here (ticket 11).</p>
    </SignedInPage>
  )
}
