import { defineConfig } from 'drizzle-kit'

// Migrations are generated as files and rehearsed on a Neon branch (ARCHITECTURE §8).
// Never use `drizzle-kit push`. DATABASE_URL must be a development branch.
export default defineConfig({
  schema: './src/db/schema.ts',
  out: './src/db/migrations',
  dialect: 'postgresql',
  dbCredentials: { url: process.env.DATABASE_URL ?? '' },
  strict: true,
  verbose: true,
})
