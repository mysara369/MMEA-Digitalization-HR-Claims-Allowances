# eHARMONY: MMEA Digital HR Claims & Allowances (pilot)

An API-ready web/mobile MVP for MMEA HR services: Submit → Verify → Approve → Track/Notify → Report/Audit. HRMIS remains the System of Record; eHARMONY is an agency-level transaction layer. **Synthetic data only, in every environment.**

Start with `BRIEF.md`, then `AGENTS.md` (house rules), `ARCHITECTURE.md` (source of truth for the build), `TICKETS.md` and `docs/TRACEABILITY.md`.

## Run it locally

Needs Node 22 (`.nvmrc`).

```bash
npm ci
cp .env.example .env.local   # optional: add a Neon *development* branch URL
npm run dev                  # http://localhost:3000, health page at /health
```

Without `DATABASE_URL` the app runs and `/health` shows "Database: Not configured".

## Checks (the same ones CI runs on every pull request)

```bash
npm run check:secrets   # fails if any VITE_ variable looks like a secret
npm run build
npm run typecheck
npm run lint
npm test
```

## Deploys

Every pull request gets a Vercel preview; merging to `main` deploys the pilot. Setup and who does what: `docs/DEPLOY.md`.
