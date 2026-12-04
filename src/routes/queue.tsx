import { createFileRoute } from '@tanstack/react-router'
import { SignedInPage } from '~/components/SignedInPage'
import { guardPage } from '~/functions/auth'

// Role home page (ticket 3). Placeholder until its own ticket; the guard is real.
export const Route = createFileRoute('/queue')({
  beforeLoad: () => guardPage('/queue'),
  head: () => ({ meta: [{ title: 'Work queue · eHARMONY' }] }),
  component: Page,
})

function Page() {
  const { access } = Route.useRouteContext()
  return (
    <SignedInPage access={access} title="Work queue">
      <p data-testid="home">Applications routed to your role and responsibility centre appear here (ticket 7).</p>
    </SignedInPage>
  )
}
