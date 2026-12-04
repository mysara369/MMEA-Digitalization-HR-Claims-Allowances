import { createFileRoute } from '@tanstack/react-router'
import { SignedInPage } from '~/components/SignedInPage'
import { guardPage } from '~/functions/auth'

// Role home page (ticket 3). Placeholder until its own ticket; the guard is real.
export const Route = createFileRoute('/applications')({
  beforeLoad: () => guardPage('/applications'),
  head: () => ({ meta: [{ title: 'My applications · eHARMONY' }] }),
  component: Page,
})

function Page() {
  const { access } = Route.useRouteContext()
  return (
    <SignedInPage access={access} title="My applications">
      <p data-testid="home">Your applications and their timeline appear here (ticket 10). New applications open with ticket 6.</p>
    </SignedInPage>
  )
}
