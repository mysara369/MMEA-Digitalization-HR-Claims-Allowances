import { createFileRoute } from '@tanstack/react-router'
import { SignedInPage } from '~/components/SignedInPage'
import { guardPage } from '~/functions/auth'

// Role home page (ticket 3). Placeholder until its own ticket; the guard is real.
export const Route = createFileRoute('/admin')({
  beforeLoad: () => guardPage('/admin'),
  head: () => ({ meta: [{ title: 'Administration · eHARMONY' }] }),
  component: Page,
})

function Page() {
  const { access } = Route.useRouteContext()
  return (
    <SignedInPage access={access} title="Administration">
      <p data-testid="home">Service rules and users and roles are managed here (ticket 12).</p>
    </SignedInPage>
  )
}
