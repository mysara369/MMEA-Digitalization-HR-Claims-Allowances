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

**Known check for the first ticket that calls the adapter on a deployment** (ticket 6, `GET /me/dependants`; ticket 3 doesn't call it). If Vercel Deployment Protection is on for previews, the server's call to its own preview URL may be stopped by Vercel before it reaches the mock (the adapter reports `unauthorized`). If it happens, use Vercel's "Protection Bypass for Automation" secret rather than turning protection off.

## Sign-in and test accounts (ticket 3)

Sign-in is off (the page says "not available") until both settings below exist.

1. **Neon Auth**: turn on Auth for the Neon project (Neon console → Auth). Each branch gets its own Auth URL. Add the pilot domain (`eharmony-pilot-camai.vercel.app`) and `http://localhost:3000` as trusted domains. For the synthetic `@eharmony.test` accounts, turn off email verification (no mail can reach them).
2. **Vercel env vars** (Settings → Environment Variables, mark both Sensitive): `NEON_AUTH_BASE_URL` = the branch's Auth URL; `SESSION_SECRET` = a fresh random value (`node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`), different for Preview and Production. Never a `VITE_` variable.
3. **Test accounts** (one per role, `syn-0001@eharmony.test` … `syn-0601@eharmony.test`, plus a second and third verifier from ticket 7: `syn-0102` for HQ, `syn-0103` for another RC): with `DATABASE_URL`, `NEON_AUTH_BASE_URL`, `TEST_ACCOUNTS_PASSWORD` and `APP_ORIGIN` set for the branch, run `npm run db:seed` then `npm run auth:link-test-accounts`. It creates each account in Neon Auth (or signs in if it exists) and stores its Neon Auth user id in `users.auth_subject`. It only updates `auth_subject` on the eleven seeded `SYN-` users; nothing is deleted. All eleven accounts share `TEST_ACCOUNTS_PASSWORD` (synthetic accounts only). If an account already exists in Neon Auth with another password, the script stops with an error: reset that password in the Neon console and run it again. Agents run it on the dev branch; Aisya runs it on the pilot.
4. **After creating the accounts**, turn off public sign-up in Neon Auth if the console allows it. An account someone else registers can't sign in to eHARMONY anyway (it is linked to no user), but there is no reason to collect them.
5. **Local development without Neon Auth**: leave `NEON_AUTH_BASE_URL` empty, set `SESSION_SECRET` and `LOCAL_TEST_ACCOUNTS_PASSWORD` in `.env.local`, and run `npm run auth:link-test-accounts` (it links the accounts for local sign-in). This mode never runs on Vercel or in a production build.

**Rate limits** live in `rate_limit_bucket` (ARCHITECTURE §5). To unlock an account during testing, wait 15 minutes; on a development branch you may also `DELETE FROM rate_limit_bucket WHERE key LIKE 'signin:%'` (counters only, no audit data).

## Document storage (ticket 6)

Uploaded documents go to a **private Vercel Blob store in Singapore** (decision of 9 Dec 2026, ARCHITECTURE §7). Until it is connected, uploads and document links on Vercel answer "not available" (503); nothing is stored anywhere else.

**One-time setup (Aisya, in Vercel):**
1. Project `eharmony-pilot` → Storage → Create → Blob. Set access to **Private** and region to **Singapore (sin1)**. Name it `eharmony-documents-pilot`.
2. Connect it to the project for **Production** only. Vercel adds `BLOB_STORE_ID`; on Vercel the app authenticates with the deployment's short-lived OIDC token, so no read-write token is needed. If Vercel also adds `BLOB_READ_WRITE_TOKEN`, keep it Sensitive and never copy it anywhere else.
3. For previews, create a second private store (`eharmony-documents-preview`, Singapore) and connect it to **Preview** only, so preview uploads never sit with pilot files.
4. Redeploy, sign in as `syn-0001@eharmony.test` on a phone, submit a medical claim with a synthetic PDF, and check that the verifier can open the medical document and Finance can't.

**Rules:** synthetic files only (the repository and pilot are public-facing); never make the store public; never put a document URL or link in a log, ticket or chat. Real documents (TERHAD, medical) need hosting MMEA ICT approves (decision 8) and a retention rule (decision 12).

**Local development:** without a Blob store, `createDocumentStore()` uses an in-memory test store (files are lost when the dev server stops) and serves links from `/api/local-files`, which answers 404 on Vercel and in production builds.

## Pilot database log

| Date | Change | How | Rehearsed on |
|---|---|---|---|
| 4 Dec 2026 | Migrations `0000_schema`, `0001_guards` applied to `main`; `eharmony_web` created and granted `eharmony_app` | Each file's statements in one transaction through the Neon SQL API, with the matching `drizzle.__drizzle_migrations` rows (same hash `drizzle-kit migrate` writes), so `npm run db:migrate` sees both as applied. `main` was empty, so no backup was needed | `rehearsal-ticket-1` (14 tables, 3 triggers, app role can't UPDATE/DELETE `workflow_events`) |
| 9 Dec 2026 | Neon Auth turned on for `main` (database `eharmony`, Better Auth); trusted domain `https://eharmony-pilot-camai.vercel.app`; 9 test accounts `syn-0001@eharmony.test` … `syn-0601@eharmony.test` created with one shared password (held by Aisya); `users.auth_subject` set on the 9 `SYN-` users (only where it was empty); public sign-up then turned off | Accounts created through the Neon Auth API (`neonAuthSubject` in `src/server/auth/test-accounts.ts`), `auth_subject` set with one `UPDATE` through the Neon SQL API (the agent's container can't reach Postgres directly, so the link script's two halves ran separately). Nothing deleted. Undo: `UPDATE users SET auth_subject = NULL WHERE service_no LIKE 'SYN-%'` and turn Neon Auth off | `dev-ticket-3-sign-in`: all 7 roles signed in through real Neon Auth and landed on their home pages; wrong password and unknown account got the same message |
| 9 Dec 2026 | Migration `0004_application_form_and_document_removal` applied to `main` before merging ticket 6 (Camai approved in the ticket 6 thread). Restore point: branch `restore-point-before-ticket-6`. `main` had 0 applications and 0 documents, so no rows were touched. `preview` is not migrated: it is still at `0001` (it also lacks ticket 4's `0002`, `0003`), so applications pages on previews fail until it is brought up to date | Additive only: `applications.form_data` (jsonb, default `{}`) and `application_documents.removed_at`; `REVOKE DELETE, TRUNCATE ON application_documents FROM eharmony_app`; trigger `application_documents_guard` (a document's record can't be changed, except removing it once and tightening it to medical). No row is changed or lost. Undo: drop the trigger and its function, drop the two columns, and `GRANT DELETE ON application_documents TO eharmony_app`. Applied through the Neon SQL API in one transaction with its `drizzle.__drizzle_migrations` row (hash `4f86a638…`) | `dev-ticket-6-submit`: both columns and the trigger present, 0 applications before and after. On `main` after applying: 5 rows in `drizzle.__drizzle_migrations`, both columns, the trigger, and `eharmony_app` has no DELETE on `application_documents` |

As of 9 Dec 2026 `main` also holds the synthetic seed (9 users, 9 role assignments) and ticket 4's migrations (4 in `drizzle.__drizzle_migrations`); those were applied outside this log.

**To turn sign-in on for the pilot (Aisya, in Vercel, Production only):** set `NEON_AUTH_BASE_URL` = `https://ep-aged-waterfall-bic9ne1j.neonauth.c-5.ap-southeast-1.aws.neon.tech/eharmony/auth` and a fresh `SESSION_SECRET` (Sensitive), then redeploy. Previews use their own Neon branches, which don't have Neon Auth, so sign-in there says "not available".
