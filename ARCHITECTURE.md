# ARCHITECTURE: eHARMONY pilot (draft v0.1)

3 Dec 2026 · Owner: Aisya Maisarah, MMEA HR · Status: **draft, for review before the first ticket**
Reads with: `BRIEF.md` (what and why), `AGENTS.md` (house rules), `PILOT-REFERENCE.md` (rules, KPIs, decisions, definition of done).
Follows *Build With Me* 4.3: pages, server routes, tables, outside services, and what runs where. Anything the brief asks for that this can't place yet is in §9.

## 1. The shape in one picture

```
 Phone / laptop browser  (responsive web; no native app)
   │  pages only. No database access, no secrets, no rules
   ▼
 eHARMONY server  (TanStack Start server code, TypeScript)
   ├── Domain services: applications, workflow engine, rules, audit, reporting
   │     ▲ used by both ▼
   ├── Page server functions (for our own UI)
   └── Public API  /api/v1/*  + OpenAPI spec   (for other systems and the sandbox)
   │
   ├──► PostgreSQL (Neon)        transactions, rules, audit events
   ├──► Object storage (private) uploaded documents; DB keeps only the key
   ├──► Personnel adapter ──► Mock HRMIS API (synthetic)  … later: real HRMIS, if approved
   └──► Notifications            in-app now; email/SMS channel = open decision
```

**What runs where (book 2.2):** the browser shows pages and sends requests. Everything that decides anything runs on the server: sign-in checks, role and ownership checks, rule checks, state changes, audit writes, file access and calls to outside services.

## 2. Boundaries that keep it from becoming a silo

1. **HRMIS is the System of Record.** eHARMONY keeps only a read-only `personnel_ref` copy (service number, name, RC, grade, post) with `source` and `synced_at`. Nobody edits it in eHARMONY.
2. **One personnel adapter interface**, `PersonnelSource` (`getByServiceNo`, `listByRc`). The pilot uses `MockHrmisAdapter`, which calls a mock HRMIS API (`/mock-hrmis/v1`) over HTTP, so the network boundary is real. A real HRMIS adapter replaces it later with no change to the domain code.
3. **Outbound is designed, not wired.** Final outcomes that belong in HRMIS or with JPA (resignation recorded, pension file handed over, claim paid) write an `integration_outbox` row in an agreed format. In version 1, a person exports it (CSV/PDF handover pack). Nothing is sent to an external system.
4. **API first.** The UI and `/api/v1` call the same domain services, so the API can't drift from the app. The OpenAPI spec is published with the code and is the core of the replication toolkit.
5. **Field names map to HRMIS** where an HRMIS field exists. The mapping table lives in `docs/data-dictionary.md`.

## 3. Pages

| Page | Who | Notes |
|---|---|---|
| Sign in | All | Generic errors; don't reveal whether an account exists |
| Services and guidelines | All | Per service: rules, checklist, circular references, version in force |
| New application | Applicant | Form plus uploads; completeness check before submit |
| My applications + timeline | Applicant | Status, current holder, dated steps |
| Work queue | Verifier, approver, Finance | Only items routed to the user's role and RC scope |
| Application review | Verifier, approver, Finance | Documents (role-gated), history, approve / return / reject with comment |
| Dashboard | HR management | Volume, TAT per stage, returns, amounts by service and RC. Totals only |
| Audit trail | Auditor | Search by application, user or date; export |
| Service rules admin | System admin | Edit checklist, route, entitlement; creates a new rule version |
| Users and roles admin | System admin | Assign roles with RC and service scope |

Applicant and approver pages are built for phones first.

## 4. Server routes and API

All `/api/v1` routes require authentication and return only the fields the caller needs (book 4.4).

| Route | Does | Access |
|---|---|---|
| `GET /services`, `GET /services/{id}` | Services, current rules, checklist | Any signed-in user |
| `POST /applications` | Create draft | Applicant |
| `POST /applications/{id}/documents` | Upload (type and size limits, rate-limited) | Owner, while in Draft or Returned |
| `POST /applications/{id}/submit` | Completeness check, then Submitted | Owner |
| `GET /applications/{id}` | Detail and timeline | Owner, or an assigned actor |
| `POST /applications/{id}/actions` | `verify`, `return`, `approve`, `reject`, `mark_paid`, `hand_over` | Only the role for the current step; never the applicant |
| `GET /documents/{id}/link` | Short-lived signed link | Role and sensitivity check |
| `GET /queue` | My pending work | Verifier, approver, Finance |
| `GET /reports/tat`, `/reports/volume`, `/reports/amounts` | Dashboard data | Management |
| `GET /audit` | Audit events | Auditor |
| `PUT /admin/services/{id}/rules` | New rule version | System admin |
| `GET /mock-hrmis/v1/personnel/{serviceNo}` | Synthetic personnel | Internal (adapter only) |

Status codes and errors follow book 4.5. Users see a helpful message; the detail goes to private logs, never with medical or personal data.

## 5. Tables (first draft, book 3.3)

| Table | Holds | Notes |
|---|---|---|
| `responsibility_centres` | 34 RCs | Reference |
| `personnel_ref` | Read-only copy from (mock) HRMIS | `source`, `synced_at` |
| `users` | Sign-in identity → `personnel_ref` | Auth via Neon Auth (pilot) |
| `role_assignments` | user, role, RC scope, service scope | Roles decided here, not in screens (book 3.6) |
| `services` | The pilot services | |
| `service_rule_versions` | Checklist, route, entitlement, SLA, `circular_ref`, `control_tag`, `effective_from` | **Versioned.** A rule change creates a new version and never edits the old one |
| `route_steps` | order, role, allowed actions, SLA days | Belongs to a rule version |
| `applications` | applicant, RC, service, **rule version at submit**, status, current step, `claimed_sen`, `approved_sen` | Whole sen (integers). Pinned to the rules in force when submitted |
| `application_documents` | storage key, type, `sensitivity` (e.g. medical), size, hash | Files are never in the database |
| `workflow_events` | application, actor, role, action, from → to status, comment, timestamp | **Append-only audit trail.** Also the source of every TAT figure |
| `notifications` | recipient, event, read flag | In-app channel |
| `guidelines` | Documents and links per service | Centralised references |
| `integration_outbox` | Outcome records due to HRMIS or JPA, export status | Exported by hand in version 1 |
| `rate_limit_bucket` | Counters for sign-in, upload, API | Book 4.4 |

**Database-level guards** (not just app code):
- The app's database role has no `UPDATE` or `DELETE` on `workflow_events`, and a trigger rejects both.
- Each status change and its `workflow_events` row are written in **one transaction**, with a row lock on the application, so two approvers can't act at once (book 3.5).
- Check constraints: amounts ≥ 0; `approved_sen` ≤ the entitlement in the pinned rule version, where the rule has a cap.
- The self-approval check (actor ≠ applicant) runs on the server and is repeated in the action transaction.

## 6. Workflow engine

- A state machine driven by `route_steps` of the application's pinned rule version. Adding warm clothing (b2) or ceremonial attire (b1) should be **configuration plus seed data, not new code**. That's the test of this design.
- Transitions allowed: Draft → Submitted → Under verification → (Returned ↺ Submitted) → Verified → Pending approval → Approved / Rejected → Sent to Finance or Handed over → Completed. Each service's route picks the steps it uses.
- Every transition: check role and scope → check step order → write the status and the event in one transaction → queue notifications.
- TAT per stage comes from the time between consecutive `workflow_events`, through SQL views. There's no separate metrics store.

## 7. Outside services

| Service | Used for | Secret? | Notes |
|---|---|---|---|
| Neon (PostgreSQL) | Database, branches for previews and migrations | Yes, connection string | Server only |
| Object storage (Vercel Blob, Cloudflare R2 or S3, to be chosen) | Documents | Yes | Private bucket; signed links only after a role check; never log a link |
| Neon Auth | Pilot sign-in, test accounts | Yes | Real deployment: identity source per MMEA ICT (open decision) |
| Vercel | Hosting, preview per branch | Deploy token stays with Aisya | Pilot only; see §8 |
| Email/SMS provider | Notifications | Yes | Open decision; in-app first |
| Sentry (optional) | Error alerts | Yes | Turn off request bodies; no personal or medical data |

No paid AI calls and no payments.

## 8. Environments and deploys (book 4.11)

| Environment | Database | Data | Who deploys |
|---|---|---|---|
| Local | Neon dev branch | Synthetic seed | Agent (dev credentials only) |
| Preview (per branch / PR) | Neon branch | Synthetic seed | Automatic on push |
| Pilot | Neon main | **Synthetic only** | Aisya, by merging to main after smoke test and review |
| MMEA production (real data) | Per MMEA ICT | Real | **Not in version 1.** Needs hosting and security approval |

- Choose the nearest region for every hosted service (to be confirmed with MMEA ICT).
- Migrations: generate a file and rehearse it on a Neon branch. Never `drizzle-kit push`. Export a backup before every pilot migration. Keep migrations additive so a rollback stays safe.
- **Portability:** standard PostgreSQL, plain TypeScript, a Git repo and an OpenAPI spec. If MMEA ICT requires on-premise or a government cloud, the app moves; only the hosting adapters change.

## 9. Brief items not yet placed (open decisions)

1. Final hosting and identity for real data (PILOT-REFERENCE decisions 8, 9).
2. Whether an in-system approval plus audit trail replaces a wet signature (decision 11). Until then, the action is recorded but isn't claimed as legally binding.
3. The meaning of KP, KJ, PSM and PPSM. This decides the `role_assignments` roles (decision 5).
4. TAT targets per service. SLA fields exist but stay empty (decision 6).
5. Notification channel beyond in-app (decision 10).
6. Scope of (c), (d) and (e). The engine supports a "hand over" end step, but those services aren't seeded until decided (decisions 1, 2).
7. Document retention and classification (decision 12).
8. Sandbox for other agencies: same codebase, separate deployment, synthetic data, API keys. Planned after the pilot, not in the first tickets.

## 10. Repo layout (proposed)

```
/                  BRIEF.md  AGENTS.md  ARCHITECTURE.md  PILOT-REFERENCE.md
                   CLAUDE.md (one line: "Read AGENTS.md"), added with the first code ticket
/docs              data-dictionary.md  openapi.yaml
/src/routes        pages and /api/v1 routes (thin)
/src/server        domain services: applications, workflow, rules, audit, reports
/src/adapters      personnel (mock HRMIS), storage, notifications
/src/db            Drizzle schema, migrations, synthetic seed
/tests             main path + failure path per ticket, incl. cross-user refusal
```
