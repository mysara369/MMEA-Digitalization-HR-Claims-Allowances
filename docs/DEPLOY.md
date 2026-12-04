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
2. **Neon** (done 4 Dec 2026): Neon project `eharmony-pilot`, region AWS Singapore (`aws-ap-southeast-1`), Postgres 17, database `eharmony`. Branches: `main` (pilot), `preview` (shared by all Vercel previews), `rehearsal-ticket-1` (where ticket 1's migrations were rehearsed). The app connects as login role `eharmony_web` (member of `eharmony_app`, plus read-only defaults), never as the owner `eharmony_owner`. `DATABASE_URL` is set in Vercel as a sensitive variable: `main` for Production, `preview` for Preview, each with its own password. The Neon Vercel integration is **not** installed, so previews share one branch instead of getting one each; install the integration later if per-PR branches are needed.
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

**App role (one-time, after the first migration; done on `main` 4 Dec 2026).** Migration `0001_guards.sql` creates a NOLOGIN role `eharmony_app` with SELECT and INSERT only on `workflow_events`. In the Neon console, create a login role for the app (for example `eharmony_web`), then run `GRANT eharmony_app TO eharmony_web;` and use that role's connection string as the app's `DATABASE_URL`. Keep the owner role (which runs migrations) out of the app. The append-only trigger protects the audit trail either way, but the app should not run as the table owner.

## Mock HRMIS key (ticket 2)

The mock HRMIS at `/mock-hrmis/v1` serves synthetic personnel to the personnel adapter only. On Vercel (preview and pilot) it answers `503` until a key is set, so the synthetic personnel list is never open to the internet.

1. Generate a key: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.
2. In the Vercel project, Settings → Environment Variables, add `HRMIS_API_KEY` for Preview and Production (mark it Sensitive). Use a different value for each.
3. Leave `HRMIS_BASE_URL` unset: the adapter then calls this deployment's own mock at `https://$VERCEL_URL/mock-hrmis/v1`.

**Known check for ticket 3.** If Vercel Deployment Protection is on for previews, the server's call to its own preview URL may be stopped by Vercel before it reaches the mock (the adapter reports `unauthorized`). Ticket 3 is the first to call the adapter on a deployment; if it happens, use Vercel's "Protection Bypass for Automation" secret rather than turning protection off.

## Pilot database log

| Date | Change | How | Rehearsed on |
|---|---|---|---|
| 4 Dec 2026 | Migrations `0000_schema`, `0001_guards` applied to `main`; `eharmony_web` created and granted `eharmony_app` | Each file's statements in one transaction through the Neon SQL API, with the matching `drizzle.__drizzle_migrations` rows (same hash `drizzle-kit migrate` writes), so `npm run db:migrate` sees both as applied. `main` was empty, so no backup was needed | `rehearsal-ticket-1` (14 tables, 3 triggers, app role can't UPDATE/DELETE `workflow_events`) |

The synthetic seed (`npm run db:seed`) has not been loaded on the pilot yet.
