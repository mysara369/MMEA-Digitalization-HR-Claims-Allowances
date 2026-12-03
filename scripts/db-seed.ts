/**
 * Loads the synthetic seed into the database at DATABASE_URL (ticket 1).
 * Development branches only; the pilot is seeded by Aisya (AGENTS.md).
 * Run: npm run db:seed
 */
import { drizzle } from 'drizzle-orm/node-postgres'
import pg from 'pg'
import * as schema from '../src/db/schema.ts'
import { seed } from '../src/db/seed.ts'

const url = process.env.DATABASE_URL
if (!url) {
  console.error('DATABASE_URL is not set. Use a development branch URL in .env.local.')
  process.exit(1)
}
const pool = new pg.Pool({ connectionString: url })
try {
  await seed(drizzle(pool, { schema }))
  console.log('Synthetic seed loaded.')
} finally {
  await pool.end()
}
