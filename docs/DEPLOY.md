# Deploy pipeline (ticket 0)

Builds ARCHITECTURE §7 (Neon, Vercel) and §8. Owner of deploys and credentials: Aisya.

## How it works

| Event | What happens | Database |
|---|---|---|
| Pull request opened or updated | GitHub Actions runs `checks` (secret check, build, type check, lint, tests). Vercel builds a **preview** and posts its URL on the PR | Neon branch created for that preview by the Neon integration |
| Merge to `main` | Vercel builds and deploys the **pilot** (Vercel's "production" target) | Neon `main` branch, synthetic data only |
| Check fails | Branch protection blocks the merge | — |

The health page (`/health`, JSON at `/api/health`) shows the version, commit, environment (pilot, preview or local) and whether the database is reachable. It is public and shows no personal data.

There is no MMEA production environment in version 1 (ARCHITECTURE §8).

## One-time setup (Aisya)

1. **Vercel project** (done 4 Dec 2026): `eharmony-pilot` in the Camai team, linked to this GitHub repo. Framework TanStack Start; build command `npm run build` (Nitro produces the Vercel output); Node 22.x; function region Singapore (`sin1`, to be confirmed with MMEA ICT); Vercel Authentication on previews. Pilot URL: `eharmony-pilot-camai.vercel.app`. The mockups project `eharmony-mockups` is separate and unchanged.
2. **Neon**: in the Vercel project, Storage → Connect Database → Neon (Vercel Marketplace). Region: AWS Singapore (`ap-southeast-1`). Turn on "Create database branch for deployment" for **Preview** so each preview gets its own Neon branch. This sets `DATABASE_URL` as a server-side env var. Nobody copies the connection string into Git or chat.
3. **Local development**: create a Neon branch named `dev` from `main` and put its URL in `.env.local` (git-ignored). Agents only ever get this development URL.
4. **Branch protection on `main`**: require a pull request and require the status check `checks` to pass before merging.
5. **Deployment protection**: Vercel Authentication is on for previews, so preview URLs open only for members of the Camai team. The pilot URL is public; it holds synthetic data only.

## Rules

- Server-only env vars only. Anything prefixed `VITE_` is shipped to every browser; `npm run check:secrets` fails the build if one looks like a secret (CI and Vercel builds both run it).
- Never `drizzle-kit push`. Generate migration files (`npm run db:generate`), rehearse on a Neon branch, back up before a pilot migration (from ticket 1).
- The deploy token and Neon credentials stay with Aisya.

## Database migrations and seed (ticket 1)

| Command | Does |
|---|---|
| `npm run db:generate` | Writes a new migration file in `src/db/migrations` from `src/db/schema.ts`. Commit it. |
| `npm run db:migrate` | Applies pending migration files to `DATABASE_URL`. Development branch only for agents. |
| `npm run db:seed` | Loads the synthetic seed (34 placeholder RCs, one `SYN-` test user per role). Safe to run twice. |
| `npm run test:db` | Runs the guard tests on a throwaway database created from `TEST_DATABASE_URL` (local Postgres or a Neon dev branch). CI runs them on every PR. |

Never `drizzle-kit push`. CI runs `drizzle-kit check` and fails if the schema and the migration files disagree.

**Pilot migration routine (Aisya):** 1) export a backup of Neon `main` (or create a Neon branch from it as a restore point); 2) create a Neon branch from `main` and run `npm run db:migrate` against it; 3) smoke-test the preview; 4) run the same command against `main`. Migrations are additive, so rollback is "restore the branch", never a hand-edited down-migration.

**App role (one-time, after the first migration).** Migration `0001_guards.sql` creates a NOLOGIN role `eharmony_app` with SELECT and INSERT only on `workflow_events`. In the Neon console, create a login role for the app (for example `eharmony_web`), then run `GRANT eharmony_app TO eharmony_web;` and use that role's connection string as the app's `DATABASE_URL`. Keep the owner role (which runs migrations) out of the app. The append-only trigger protects the audit trail either way, but the app should not run as the table owner.
