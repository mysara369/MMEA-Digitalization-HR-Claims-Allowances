// Drops a throwaway test database after its pool has ended.
//
// pool.end() resolves once each client has sent its terminate message, but
// the server may still be closing those backends. DROP DATABASE ... WITH
// (FORCE) then kills them, and the half-closed client emits "terminating
// connection due to administrator command" with no listener: an unhandled
// error that fails the run (seen in CI on PR 26). Waiting until the server
// shows no backend on the database removes the race; FORCE stays as a last
// resort if one lingers.
import type pg from 'pg'

export async function dropTestDatabase(admin: pg.Client, dbName: string): Promise<void> {
  for (let i = 0; i < 50; i++) {
    const { rows } = await admin.query<{ n: number }>('SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = $1', [dbName])
    if (rows[0]!.n === 0) break
    await new Promise((r) => setTimeout(r, 100))
  }
  await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`)
}
