import { createFileRoute } from '@tanstack/react-router'
import { SignedInPage } from '~/components/SignedInPage'
import { guardPage } from '~/functions/auth'

// Role home page (ticket 3). Placeholder until its own ticket; the guard is real.
export const Route = createFileRoute('/audit')({
  beforeLoad: () => guardPage('/audit'),
  head: () => ({ meta: [{ title: 'Audit trail · eHARMONY' }] }),
  component: Page,
})

function Page() {
  const { access } = Route.useRouteContext()
  return (
    <SignedInPage access={access} title="Audit trail">
      <p data-testid="home">Search every action by application, user or date here (ticket 11).</p>
    </SignedInPage>
  )
}
