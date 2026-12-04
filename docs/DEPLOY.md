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
