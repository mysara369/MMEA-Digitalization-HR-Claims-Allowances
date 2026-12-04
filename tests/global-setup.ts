// Runs once before any test file (vitest globalSetup).
//
// Roles are cluster-wide in PostgreSQL. Each database test file migrates its
// own throwaway database in parallel, and 0001_guards.sql creates the
// `eharmony_app` role "if not exists". Two files doing that at the same
// moment on a fresh cluster (as in CI) race, and one fails with a duplicate
// role. Creating the role here first, once, removes the race. Real
// deployments run migrations one at a time, so they are not affected.
import pg from 'pg'

export default async function setup(): Promise<void> {
  const url = process.env.TEST_DATABASE_URL
  if (!url) return
  const client = new pg.Client({ connectionString: url })
  await client.connect()
  try {
    await client.query(`DO $$
BEGIN
  CREATE ROLE eharmony_app NOLOGIN;
EXCEPTION WHEN duplicate_object OR unique_violation THEN
  NULL;
END
$$`)
  } finally {
    await client.end()
  }
}
