import { Link, createFileRoute } from '@tanstack/react-router'

export const Route = createFileRoute('/')({
  component: Home,
})

function Home() {
  return (
    <main className="page">
      <h1>eHARMONY</h1>
      <p>
        MMEA digital HR claims and allowances: pilot. Submit, verify, approve, track and report, with HRMIS as the
        System of Record.
      </p>
      <p className="notice">Pilot environment. Synthetic data only: do not enter real personnel, medical or salary data.</p>
      <p>
        <a href="/sign-in">Sign in</a> · <Link to="/health">System health</Link>
      </p>
    </main>
  )
}
