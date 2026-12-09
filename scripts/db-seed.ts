/**
 * Loads the synthetic seed into the database at DATABASE_URL (ticket 1).
 * Development branches only; the pilot is seeded by Aisya (AGENTS.md).
 * Run: npm run db:seed
 */
import { drizzle } from 'drizzle-orm/node-postgres'
import pg from 'pg'
import * as schema from '../src/db/schema.ts'
import { seed } from '../src/db/seed.ts'
import { publishMedicalKew8 } from '../src/db/seed-finance-documents.ts'

const url = process.env.DATABASE_URL
if (!url) {
  console.error('DATABASE_URL is not set. Use a development branch URL in .env.local.')
  process.exit(1)
}
const pool = new pg.Pool({ connectionString: url })
try {
  const db = drizzle(pool, { schema })
  await seed(db)
  // Ticket 17: medical rule version 2 adds the Kew.8. Kept out of seed() so
  // earlier tickets' tests still see version 1.
  await publishMedicalKew8(db)
  console.log('Synthetic seed loaded.')
} finally {
  await pool.end()
}
