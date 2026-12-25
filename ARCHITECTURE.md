# ARCHITECTURE: eHARMONY pilot (draft v0.2)

3 Dec 2026 · Owner: Aisya Maisarah, MMEA HR · Status: **draft, for review before the first ticket**
Reads with: `BRIEF.md` (what and why), `AGENTS.md` (house rules), `PILOT-REFERENCE.md` (rules, KPIs, decisions, definition of done).
Follows *Build With Me* 4.3: pages, server routes, tables, outside services, and what runs where. Anything the brief asks for that this can't place yet is in §9.

**Source of truth and alignment rule (v0.2).** This file is the source of truth for what gets built. `docs/TRACEABILITY.md` traces every brief goal and KPI → rule → section here → screen → ticket → test, and `TICKETS.md` indexes the tickets (GitHub Issues).
1. Every ticket names the sections it builds, and its done-check comes from those sections.
2. If a ticket needs something this file doesn't say, the same pull request updates this file.
3. Any pull request that changes scope also updates `docs/TRACEABILITY.md` and the affected document (BRIEF, PILOT-REFERENCE, mockups).
4. Every section has at least one ticket (§11). Anything without one stays in §9 as an open decision.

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
2. **One personnel adapter interface**, `PersonnelSource` (`getByServiceNo`, `listByRc`, `getDependants`). The pilot uses `MockHrmisAdapter`, which calls a mock HRMIS API (`/mock-hrmis/v1`) over HTTP, so the network boundary is real. A real HRMIS adapter replaces it later with no change to the domain code. Dependants (for medical claims on a family member) are read from the HRMIS family record when the applicant fills in the form and are **not** copied into `personnel_ref`; the application keeps only the patient's relationship and name as submitted.
3. **Outbound is designed, not wired.** Final outcomes that belong in HRMIS or with JPA (resignation recorded, pension file handed over, claim paid) write an `integration_outbox` row in an agreed format. In version 1, a person exports it (CSV/PDF handover pack). Nothing is sent to an external system.
4. **API first.** The UI and `/api/v1` call the same domain services, so the API can't drift from the app. The OpenAPI spec is published with the code and is the core of the replication toolkit.
5. **Field names map to HRMIS** where an HRMIS field exists. The mapping table lives in `docs/data-dictionary.md`.
6. **How the boundary is held (ticket 2).** `PersonnelSource` and `MockHrmisAdapter` live in `src/adapters/personnel`; `createPersonnelSource()` is the only place that picks the adapter, so a real HRMIS adapter is a new class plus one line there. The adapter sends only `GET`, validates every response (Zod) and never puts a response body in an error. `personnel_ref` is written only by `refreshPersonnelRef()` in `src/server/personnel-sync.ts` (and the synthetic seed); no route imports it, and a test fails the build if any other file writes the table. If HRMIS no longer has an officer, the copy is left in place (users reference it) and the caller decides. The mock's data (5,600 synthetic `SYN-` personnel across the 34 RCs, with synthetic spouses and children, no IC numbers, dates of birth, salary or medical data) lives in `src/mock-hrmis`, outside eHARMONY's database. Config: `HRMIS_BASE_URL` (default: this deployment's own mock) and `HRMIS_API_KEY`.

## 3. Pages

| Page | Who | Notes |
|---|---|---|
| Sign in | All | Generic errors; don't reveal whether an account exists |
| Services and guidelines | All | Per service: who can claim, checklist, route, cap, circular references, version in force, guidelines. Closed services are listed as "Scope pending" |
| New application | Applicant | Form plus uploads; completeness check before submit |
| My applications + timeline | Applicant | Status, current holder, dated steps |
| Work queue | Verifier, approver, Finance | Only items routed to the user's role and RC scope |
| Application review | Verifier, approver, Finance | Documents (role-gated), history, approve / return / reject with comment |
| Dashboard | HR management | Volume, TAT per stage, returns, amounts by service and RC. Totals only |
| Audit trail | Auditor | Search by application, user or date; export |
| Service rules admin | System admin | Edit checklist, route, entitlement; creates a new rule version |
| Users and roles admin | System admin | Assign roles with RC and service scope; flags a verifier/approver conflict for the same RC and service |
| Handover exports | System admin, HR | Lists `integration_outbox` records due to HRMIS, JPA or Finance; exports a CSV/PDF pack and marks it exported. **No mockup yet** (§9) |

**How sign-in works (ticket 3; approach agreed 4 Dec 2026).**
- The sign-in form posts to our own server (`POST /api/auth/sign-in`). The browser never calls the identity service. The server checks the password through one `IdentityProvider` interface (`src/adapters/identity`): `NeonAuthProvider` for the pilot, and the real identity source (decision 9) later as a new class plus one line in `createIdentityProvider()`. A `LocalTestProvider` for the seeded `SYN-` accounts is used only on a developer's machine, never on Vercel or in a production build.
- **One message** for every refused sign-in: wrong password, unknown account, unverified or deactivated account, an account not linked to a user, or a user with no role. An identity-service outage is "not available" (503), never "wrong password".
- **Session:** a signed cookie (HMAC-SHA256 with `SESSION_SECRET`), `__Host-`, `HttpOnly`, `Secure`, `SameSite=Lax` and 8 hours, holding only the user id and its expiry. No sessions table. Every request re-reads `users.is_active` and `role_assignments`, so a deactivation or a role change takes effect on the next request. Signing out clears the cookie. Known limit: sign-out can't revoke a copied cookie, which stays valid until it expires (at most 8 hours) unless the user is deactivated; a sessions table is the upgrade if instant server-side revocation is needed (for example, for admin and auditor).
- **Linking:** `users.auth_subject` holds the identity service's user id. It is set only by `npm run auth:link-test-accounts` (and later the Users admin, ticket 12). Sign-in never links an account by its email, because then anyone who registered a matching email would get that user's roles. Test accounts are `syn-0001@eharmony.test` and so on, one per role.
- **Role guard:** `withApiAuth()` on every `/api/v1` route answers 401 (not signed in), 429 (over the API limit) or 403 (wrong role); record-level scope uses `hasRole(p, role, { rcId, serviceId })` from `role_assignments`, where a null RC or service means all. Pages run the same check on the server (`beforeLoad`) and show "No access" to the wrong role. Each role lands on its home page: verifier, approver and Finance on the Work queue, management on the Dashboard, the auditor on the Audit trail, the admin on Admin, and an applicant on My applications.
- Sign-in attempts are logged privately (outcome only: no email, password, IP or token). They are not audit events, because `workflow_events` belongs to an application.

**How the services page works (ticket 5).** `/services` and `GET /api/v1/services` call the same domain functions in `src/server/services.ts`. Everything about a service's rules comes from the published rule version in force today (Malaysian date) and the `guidelines` table; the page holds no rule text. What applicants see is a view of the rule: checklist (with medical items marked), route roles, cap, SLA, circular reference and the version's change note, which names any placeholder values. Who may open each document sensitivity and the return reason codes are left out (staff screens show them). "Who can claim" is the service's `description`, a plain-language summary; the binding conditions stay in the versioned rule and the circulars. A service is *open* only if `services.status` is open **and** a published version is in force; otherwise it shows "Scope pending" (closed) or "Rules not published". `assertServiceOpen()` is the server check that ticket 6's create-draft calls. Every signed-in role can open the page.

**How New application works (ticket 6).** An applicant starts a draft for an open service (`POST /applications`, which calls `assertServiceOpen()` and writes the draft with a `create` event in its own RC from `personnel_ref`). The form shows their HRMIS details read-only and asks only the questions the rule version's checklist conditions read (`requiredWhen.field`, e.g. claim form, who was treated, police case), with the condition values as options (`src/lib/form-fields.ts`). The answers and the patient's name are kept in `applications.form_data`; dependants come from `GET /me/dependants` (the adapter, read on demand, never stored). Each file is uploaded against one checklist item, through our server: the server checks ownership, that the application is Draft or Returned, the upload rate limit (30 an hour), the size (4 MB, because Vercel refuses a request body over 4.5 MB) and the real type from the file's bytes (PDF, JPEG or PNG; a PDF with JavaScript or a launch action is refused), records `page_count`, and stores it under a random key (`applications/{id}/{uuid}.{ext}`, no file name). Sensitivity comes from the checklist item, never from the browser. The phone page redraws photos at most 2000 px as JPEG before upload, which keeps them under the limit and drops camera data such as location. Removing a file sets `removed_at`; the row and the stored file stay (decision 12). `submit` locks the application row, pins the version in force (first submit only; a resubmit after a return keeps it and goes back to step 1), checks every question, the amount (parsed to whole sen; required when the route has a `mark_paid` step) and every required document, and refuses with the list of what's missing (422). Then it writes the status and one `submit` event with the channel (phone or desktop, from the browser's hints) in the same transaction. Document links (`GET /documents/{id}/link`) last 5 minutes: the applicant may open their own; anyone else needs a role that the pinned version's `documentAccess` lists for the document's sensitivity, held for the application's RC and service, on a submitted application (`mayOpenDocument()` in `src/server/applications.ts`), and since ticket 8 staff must also be able to see the application itself. Sensitivity follows the pinned version: at first submit a document whose item the pinned version marks medical, or no longer lists, is tightened to medical, and the link check takes the stricter of the stored and pinned values. Caps, because nothing is ever deleted: 10 files per checklist item, 40 per application, 10 open drafts per applicant. Known deviation from "rules live in config": the extra form options ("Myself", "No") and the rule that a patient other than yourself needs a name are in `src/lib/form-fields.ts` until ticket 12 adds form options to the rule version; any other condition field offers only the values the rules name, so no document can be skipped by answering "none of these". The PDF script check and page count are heuristics. Every refusal is "not found", and no link is logged. These routes use a transactional database client (Neon's WebSocket pool, closed at the end of each request); the rest keep the HTTP client.

**How the work queue and review work (ticket 7; second HR check decided 9 Dec 2026).** `/queue`, `GET /api/v1/queue`, the review page (`/queue/{id}`), staff reads of `GET /api/v1/applications/{id}` and `POST /api/v1/applications/{id}/actions` all call `src/server/review.ts`.
- **Seeing.** Never a draft. A verifier in the application's RC and service scope may open it (HR's own file, at either check); an approver or Finance officer only while they hold its current step or once they have acted on it, so they don't see claims (and patients' names) still at HR. Anyone else gets "not found", the same answer as an id that doesn't exist. Document links follow the same rule (ticket 8, `src/server/step-access.ts`). Documents open through ticket 6's link check; the review marks the ones the user's role can't open as hidden (Finance never opens medical documents).
- **Holding a step.** The route's first verifier step belongs to a verifier assigned to the applicant's own RC (PTJ); a later verifier step belongs to a verifier assigned to every RC (CP at HQ); approver and Finance steps use the ordinary RC and service scope. One person can't verify both HR checks of one submission (a resubmit starts a new one). This rule is in code until decision 5 settles the role labels; the upgrade is a per-step scope field in `route_steps` (a new rule version). If an RC has no RC-scoped verifier, its step-1 items wait unseen, so ticket 12's users admin should flag RCs without one.
- **Queue.** Items waiting at a step the user holds, never their own, oldest first, with the time since the last event and the step's SLA (empty until decision 6). The database applies status, step role, scope and the step-holder rule, and drops a verifier step the user can't take because they verified the earlier check, before the 200-item limit, so a backlog never hides items they could act on.
- **Acting.** One transaction: lock the row, check scope and step holder again, run `decideTransition()` on the pinned rule version with the full event history, then write the status and one `workflow_events` row with the comment, reason code and channel. Refusals write nothing. Tickets 7 to 9 opened the verifier, approver and Finance steps; `hand_over` (ticket 13) answers 409 until then. While Returned, the applicant's page shows the latest return's reason and comment; the applicant fixes and resubmits the same application (ticket 6), back to step 1.
- **Approving (ticket 8; decided 25 Dec 2026).** `approve` takes `approvedAmount` in ringgit, parsed to whole sen on the server and written to `applications.approved_sen`: more than zero, at most the claim and the pinned version's cap (the database repeats both checks), and a comment when it is lower than the claim. The server puts both amounts in the approve event's comment ("Approved RM 200.00 of RM 250.00 claimed. …"), because the audit log is append-only and `applications` is not. `reject` and `return` need a reason code and a comment; `reject` ends the application, and the page asks for a second press. While `separate_verifier_approver` is on, a person who verified the application can't approve, return or reject it, and it isn't in their queue. `approve` and `reject` also need `seenEventId`, the latest event on the review page the approver decided from: if anything has happened since, the answer is 409, so nobody decides on documents they haven't seen. A return or reject clears `approved_sen`, and on a route with two approver steps the second can't approve more than the first. If two approvers act at once, the row lock lets one through and the other gets 409. The applicant sees the approved amount and comment, or the rejection reason. At the overseas route's approver step only `return` and `reject` work until `hand_over` arrives with ticket 13.
- **Marking paid (ticket 9; decided 25 Dec 2026).** Finance pays through its own system first, then records it: `mark_paid` takes `paidOn` (from the approval date to today, Malaysian dates) and `paymentReference` (3 to 40 letters, digits, spaces, `/`, `.`, `-`, with at least one digit and no IC number), an optional comment and `seenEventId`. The amount is always `approved_sen`, never the browser's. In one transaction it sets Completed (shown as **Paid**), writes one `mark_paid` event whose comment holds the amount, date and reference, and writes one `integration_outbox` row (`claim_paid`, target `hrmis`; fields in `docs/data-dictionary.md`; no names, form answers or documents). Turnaround to payment should use `paidOn`; the event's time is when it was recorded. Someone who verified or approved the application can't record its payment, and it isn't in their queue: a fixed control, not a rule setting. The page asks for a second press, because it can't be undone. The applicant sees the amount and payment date, not the reference, so no applicant page may show the `mark_paid` event's comment (ticket 10). Known limits: the medical route gives Finance only `mark_paid`, so a claim Finance finds wrong can't be sent back until a new rule version adds `return`; if the only Finance officer in scope is the claimant, or verified or approved the claim, nobody can pay it, so ticket 12's users admin should flag an RC without a second one; a wrong date or reference can't be corrected in the app; and MMEA Finance has yet to confirm which reference to record.
- Ticket 17 adds the Finance print documents (Print Kew.8) to the review page. A print writes an audit event, so the page must reload after printing or `mark_paid` answers 409 (stale page).

Notifications are a bell in the page header on every signed-in page (no separate page). The applicant's timeline sits inside "My applications".

**How the timeline and notifications work (ticket 10; decided 25 Dec 2026).**
- **My applications.** Each application shows its status and who has it now; returned ones come first, with the officer's reason and comment. An application's page adds every dated step from `workflow_events`. Events don't store the step, so it is replayed from the pinned route.
- **What the applicant sees.** The role and office of whoever acted ("HR verifier, RC20"), never an officer's name; auditors and staff still see names. Only `return`, `reject` and `approve` comments are shown, because the form tells the officer the applicant sees them. A `verify` comment and the `mark_paid` comment are not shown.
- **Who is notified.** `submit` and every staff action notify the applicant and every active officer who can take the next step: they hold it (`holdsStep`), it isn't their own application, and no earlier decision bars them (`mayTakeStep` in `src/server/step-access.ts`, the same rule as the queue). Rows are written in the action's transaction (`src/server/notifications.ts`). Creating a draft notifies nobody.
- **What a notification says.** The row holds only the recipient and the event. The wording is made when it is read and names the service and the step, never a person, reason, comment or amount. One about work shows only while the application still waits at that step and the reader still holds it, so it clears for everyone once one officer has acted.
- **Limits.** The bell loads the newest 100 and refreshes on page load and when the tab is shown again, not live. Steps taken before ticket 10 went live have a timeline but no notifications.

Applicant and approver pages are built for phones first.

## 4. Server routes and API

All `/api/v1` routes require authentication and return only the fields the caller needs (book 4.4).

| Route | Does | Access |
|---|---|---|
| `GET /services`, `GET /services/{id}` | Services, the rules in force (applicant view), guidelines. `{id}` is the service code, e.g. `a` (ticket 5) | Any signed-in user |
| `POST /applications` | Create draft | Applicant |
| `PATCH /applications/{id}` | Save the draft's answers and amount (no status change) | Owner, while in Draft or Returned (ticket 6) |
| `POST /applications/{id}/documents` | Upload (type and size limits, rate-limited) | Owner, while in Draft or Returned |
| `DELETE /applications/{id}/documents/{documentId}` | Take a document off the application: sets `removed_at`; nothing is deleted from storage | Owner, while in Draft or Returned (ticket 6) |
| `POST /applications/{id}/submit` | Completeness check, then Submitted | Owner |
| `GET /applications/{id}` | Detail and timeline | Owner, or an assigned actor (ticket 6: owner only, with the checklist and what's missing; ticket 7 adds assigned actors; ticket 10 adds `holder` and `timeline` to the owner's view) |
| `POST /applications/{id}/actions` | `verify`, `return`, `approve` (with `approvedAmount` and `seenEventId`), `reject` (with `seenEventId`), `mark_paid` (with `paidOn`, `paymentReference` and `seenEventId`), `hand_over` | Only the role for the current step; never the applicant |
| `GET /documents/{id}/link` | Short-lived signed link | Role and sensitivity check |
| `GET /queue` | My pending work: items waiting at a step I hold, oldest first (ticket 7, §3) | Verifier, approver, Finance |
| `GET /notifications`, `POST /notifications/{id}/read` | My in-app notifications, newest first, with the unread count; mark one read (204) | The recipient only; anyone else gets 404 (ticket 10) |
| `GET /me/dependants` | Dependants from the HRMIS family record, via the adapter | The signed-in applicant, for their own record only |
| `GET /reports/tat`, `/reports/volume`, `/reports/amounts` | Dashboard data | Management |
| `GET /audit` | Audit events | Auditor |
| `PUT /admin/services/{id}/rules` | New rule version | System admin |
| `GET /admin/users`, `PUT /admin/users/{id}/roles` | Role assignments with RC and service scope | System admin |
| `GET /outbox`, `POST /outbox/export` | Handover records and export pack | System admin, HR |
| `GET /mock-hrmis/v1/personnel/{serviceNo}`, `…/personnel/{serviceNo}/dependants`, `…/rcs/{rcCode}/personnel?page=&pageSize=` | Synthetic personnel and family records (the three `PersonnelSource` reads). Every other method gets 405: HRMIS is read-only to eHARMONY | Internal (adapter only): bearer `HRMIS_API_KEY`; on Vercel it answers 503 until the key is set (ticket 2) |
| `POST /api/auth/sign-in`, `POST /api/auth/sign-out` | Checks the password with the identity provider, applies the sign-in rate limits, sets or clears the session cookie. JSON only, same origin only. Outside `/api/v1` because it serves our own sign-in page | Public (ticket 3) |
| `GET /api/v1/me` | The signed-in user's service number, name, roles and home page | Any signed-in user (ticket 3) |
| `GET /health` (page), `GET /api/health` | Build version, commit, environment and database reachability. Outside `/api/v1`; returns no personal data and never the connection string | Public (no sign-in), so a deploy can be checked from a phone (ticket 0) |

The OpenAPI spec for these routes is `docs/openapi.yaml` (§10). Status codes and errors follow book 4.5. Users see a helpful message; the detail goes to private logs, never with medical or personal data.

## 5. Tables (first draft, book 3.3)

| Table | Holds | Notes |
|---|---|---|
| `responsibility_centres` | 34 RCs, with `location_type` (HQ, state base, remote station) | Reference. `location_type` feeds the accessibility KPI |
| `personnel_ref` | Read-only copy from (mock) HRMIS | `source`, `synced_at` |
| `users` | Sign-in identity → `personnel_ref` | Auth via Neon Auth (pilot). `auth_subject` = the identity service's user id, set by explicit linking only (§3). `is_active` is checked on every request |
| `role_assignments` | user, role, RC scope, service scope | Roles decided here, not in screens (book 3.6) |
| `services` | The pilot services | |
| `service_rule_versions` | Checklist (each item with its `control_tag`, and an optional `requiredWhen` condition: a form field and the values that make the item required, such as the clinical report only when `claim_form` is `2_09`), route, entitlement, SLA, `circular_ref`, which roles may open each document sensitivity, return reason codes, `separate_verifier_approver`, `effective_from`, `change_reason`, `published_at`, `published_by` | **Versioned.** A rule change creates a new version and never edits the old one. A version with no `published_at` is a draft; once published it is frozen (database guard below). The version in force on a date is the newest published version with `effective_from` on or before it (Malaysian date) (ticket 4) |
| `route_steps` | order, role (verifier, approver or Finance), allowed actions, SLA days | Belongs to a rule version. Numbered 1..n with no gap; exactly one forward action per step (`verify`, `approve`, `mark_paid` or `hand_over`) plus any of `return`, `reject` |
| `applications` | applicant, RC, service, **rule version at submit**, status, current step, `claimed_sen`, `approved_sen`, `form_data` | Whole sen (integers). Pinned to the rules in force when submitted. `form_data` holds the answers the checklist conditions read and the patient's name as submitted, flat strings checked against the rule version (ticket 6) |
| `application_documents` | storage key, type, `sensitivity` (e.g. medical), size, hash, `page_count`, `removed_at` | Files are never in the database. `page_count` feeds the paper-avoided KPI. Never deleted: the app role has no `DELETE` or `TRUNCATE` on it, and a trigger refuses any change to a stored document's record for every role, except setting `removed_at` once (removing it from a draft) and tightening `sensitivity` to medical (`0004`, ticket 6) |
| `workflow_events` | application, actor, role, action, from → to status, comment, `reason_code` (for returns and rejections), `channel` (phone or desktop), timestamp | **Append-only audit trail.** Also the source of every TAT figure |
| `notifications` | recipient, event, `read_at` | In-app channel. One per recipient and event (unique). Wording is made when read (§3) |
| `guidelines` | Documents and links per service | Centralised references. Not versioned: they are reference copies, and the binding rule text is in the rule version. Pilot rows point at **public** government documents served from `public/guidelines/` (PDF metadata stripped). These static files are the one deliberate exception to sign-in: they are published circulars and blank forms with no personal data, and anyone may already download them from JPA and the Treasury. Anything not public goes through the server with a role check (ticket 6). MMEA's internal BSM-CP documents are never committed (the repository is public); they are cited in `circular_ref` and can move to private storage with signed links after ticket 6 |
| `integration_outbox` | Outcome records due to HRMIS or JPA, export status | Exported by hand in version 1 |
| `rate_limit_bucket` | Counters for sign-in, upload, API | Book 4.4. Fixed windows, one atomic upsert per hit; windows older than a day are swept. Keys hold an HMAC of the email or IP, never the value. Limits (ticket 3, `src/server/rate-limit.ts`): sign-in 5 refused attempts per 15 minutes per account (successful sign-ins don't count; unknown accounts are limited like real ones) and 100 attempts per 15 minutes per client address (a remote station may share one IP; the address is the one Vercel sets, never a client-supplied `X-Forwarded-For`), both checked before the password. Accepted trade-off: anyone can lock a known account out of sign-in for 15 minutes with 5 bad attempts; API 120 a minute per user; uploads 30 an hour per user (wired by ticket 6). Over the limit: 429 with `Retry-After` |

**Database-level guards** (not just app code):
- The app's database role (`eharmony_app`, a NOLOGIN group role the app's login role belongs to) has no `UPDATE`, `DELETE` or `TRUNCATE` on `workflow_events`, and a trigger rejects all three for every role, the table owner included. An application with audit events can't be deleted (foreign key).
- Each status change and its `workflow_events` row are written in **one transaction**, with a row lock on the application, so two approvers can't act at once (book 3.5).
- Check constraints: amounts ≥ 0 and `approved_sen` ≤ `claimed_sen`. The cap from the pinned rule version lives in another table, so a plain check constraint can't see it: a trigger enforces `approved_sen` ≤ the entitlement where the rule has a cap, and the action transaction repeats the check.
- Once pinned at submit, an application's rule version never changes, and it must belong to the application's own service (trigger), so a cap can't be escaped by re-pinning. A non-Draft application must have a pinned version, and only a **published** version can be pinned (ticket 4).
- **Published rules are read-only (ticket 4, `0003_rule_guards.sql`).** A rule version is inserted as a draft, gets its route steps, then is published by setting `published_at`; it can't be inserted already published, or published without route steps numbered 1..n, or with an `effective_from` earlier than the latest published version. After that a trigger refuses `UPDATE` and `DELETE` of the version and any change to its route steps, for every role; `TRUNCATE` is refused on both tables. The publish service (`src/server/rules.ts`) also refuses a new version that drops, or makes optional, a *mandatory control* the previous version required, and checks each step's actions against its role. Those two rules are in the service only, not the database, so **every publish (including ticket 12's) must go through `publishRuleVersion()`**.
- A `return` or `reject` event needs a `reason_code` and a non-empty comment (check constraint on `workflow_events`).
- Pilot only: `personnel_ref.service_no` must start `SYN-` (check constraint), so real service numbers can't be loaded. A real-data deployment drops it in its own migration.
- Money columns are `bigint` whole sen. Migration files live in `src/db/migrations` (`0001_guards.sql` holds the triggers and grants); every later migration that adds a table grants `eharmony_app` only what it needs.
- The self-approval check (actor ≠ applicant) runs on the server and is repeated in the action transaction.
- Separation of duties: one user can't hold both the verifier and approver role for the same RC and service. The admin screen refuses it and the action transaction checks that the approver did not verify the same application. *Proposed; confirm with HR and audit (§9).* Because it is unconfirmed, the action-time check is a versioned setting, `separate_verifier_approver` (on in version 1), so HR can change it by publishing a new version, not by a code release (ticket 4).

## 6. Workflow engine

- A state machine driven by `route_steps` of the application's pinned rule version. The core is a pure function, `decideTransition()` in `src/server/workflow.ts` (ticket 4): it takes the pinned version's route, the application's status and current step, the action, the actor's role and the earlier events, and returns the next status and step or a refusal (`not_in_route`, `wrong_role`, `self_action`, `separation_of_duties`, `reason_required`, `unknown_reason_code`, `invalid_state`, `not_actionable`). It writes nothing; tickets 7–9 call it inside the action transaction after the role-and-scope check from ticket 3.
- **Step rules (ticket 4).** Submit (Draft or Returned) goes to step 1 as Submitted. A forward action moves to the next step, whose status follows its role: verifier → Under verification, approver → Pending approval, Finance → Sent to Finance. A forward action on the last step gives Completed (Paid for claims). The engine goes straight to the next step's waiting status, so Verified, Approved and Handed over are not stored as statuses; the event's action (`verify`, `approve`, `hand_over`) records that step. Separation of duties applies to any forward action on an approver step (not by someone who verified it, while the setting is on) and on a Finance step (never by someone who verified or approved it), and the caller must pass the application's event history. `return` goes back to the applicant (a resubmit starts again at step 1); `reject` ends it. The engine never chooses a step itself except the next one, so a step can't be skipped. Adding warm clothing (b2) or ceremonial attire (b1) should be **configuration plus seed data, not new code**. That's the test of this design.
- Transitions allowed: Draft → Submitted → Under verification → (Returned ↺ Submitted) → Verified → Pending approval → Approved / Rejected → Sent to Finance or Handed over → Completed. Each service's route picks the steps it uses.
- **Labels the user sees.** For claims (a, b2, b1), Completed is shown as **Paid** and is reached only by Finance's `mark_paid`. Verified moves straight to Pending approval when the route has an approver, so the mockups show "Pending approval" after "Verify". Each return and rejection needs a comment and a `reason_code` from the pinned rule version, which feeds the "why applications were returned" chart.
- **Notifications.** Each transition notifies the applicant and the users who hold the next step's role in that RC and service scope (in-app, §7).
- Every transition: check role and scope → check step order → write the status and the event in one transaction → queue notifications.
- TAT per stage comes from the time between consecutive `workflow_events`, through SQL views. There's no separate metrics store.

## 7. Outside services

| Service | Used for | Secret? | Notes |
|---|---|---|---|
| Neon (PostgreSQL) | Database, branches for previews and migrations | Yes, connection string | Server only |
| Object storage: **Vercel Blob, private store, Singapore (`sin1`)** (chosen 9 Dec 2026) | Documents | No long-lived key on Vercel: the SDK uses the deployment's short-lived OIDC token with `BLOB_STORE_ID`, which Vercel adds when the store is connected to the project | Private store; files are written and read only by the server, behind `DocumentStore` (`src/adapters/storage`); 5-minute signed links to one object only after the role and sensitivity check; never log a link; CDN cache for a file capped at 60 seconds. Same region as Neon and the functions. Synthetic files only: real (TERHAD) documents need hosting MMEA ICT approves (decision 8), which is a new `DocumentStore` class plus one line in `createDocumentStore()`. Local development uses an in-memory test store that never runs on Vercel |
| Neon Auth | Pilot sign-in, test accounts | Yes: `NEON_AUTH_BASE_URL` (server-only); our own `SESSION_SECRET` signs the cookie | Called only by the server, behind `IdentityProvider` (§3). Add the deployment's domain to the branch's trusted domains. Real deployment: identity source per MMEA ICT (open decision 9) |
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

- **Pipeline (ticket 0, details in `docs/DEPLOY.md`).** GitHub Actions runs the `checks` job on every pull request: VITE_ secret check, build, type check, lint, tests. Branch protection on `main` requires it. Vercel builds a preview per pull request (with its own Neon branch through the Neon integration) and deploys the pilot on merge to `main`. Vercel's "production" target is the pilot, never MMEA production.
- **Secrets.** Server-only env vars, read per request in `src/server`. The build fails if any `VITE_` variable looks like a secret. The browser bundle can't import `src/server`, `src/db`, `src/adapters` or `src/mock-hrmis` (TanStack Start import protection).
- Choose the nearest region for every hosted service (proposed: Singapore, Vercel `sin1` and Neon AWS `ap-southeast-1`; to be confirmed with MMEA ICT).
- Migrations: generate a file and rehearse it on a Neon branch. Never `drizzle-kit push`. Export a backup before every pilot migration. Keep migrations additive so a rollback stays safe.
- **Portability:** standard PostgreSQL, plain TypeScript, a Git repo and an OpenAPI spec. If MMEA ICT requires on-premise or a government cloud, the app moves; only the hosting adapters change.

## 9. Brief items not yet placed (open decisions)

1. Final hosting and identity for real data (PILOT-REFERENCE decisions 8, 9).
2. Whether an in-system approval plus audit trail replaces a wet signature (decision 11). Until then, the action is recorded but isn't claimed as legally binding.
3. The meaning of KP, KJ, PSM and PPSM. This decides the `role_assignments` roles (decision 5).
4. TAT targets per service. SLA fields exist but stay empty (decision 6).
5. Notification channel beyond in-app (decision 10).
6. Scope of (c), (d) and (e). **Interim decision, 3 Dec 2026:** none is built in version 1's first tickets. Ticket 16 (no code) sets out the agency-side checklist and handover for resignation (d); sick leave (c) and pension (e) are deferred. The engine keeps the "hand over" end step, but none of them is seeded until decided (decisions 1, 2).
7. Document retention and classification (decision 12).
8. Sandbox for other agencies: same codebase, separate deployment, synthetic data, API keys. Planned after the pilot, not in the first tickets.
9. Separation of duties between verifier and approver (§5): proposed, confirm with HR and audit (PILOT-REFERENCE decision 15). Held as the versioned setting `separate_verifier_approver` (on) until then.
10. Return and rejection reason codes: a starter list is seeded per service; confirm with RC HR verifiers (decision 16).
11. Accessibility KPI: device channel and RC location type are captured (§5), but the user survey is outside the system and runs with UAT.
12. Handover exports page has no mockup yet. Add one before ticket 13 is built.
13. Ceremonial attire (b1) eligibility after the JPA letter of 6 Aug 2024 (decision 4). **Decided 9 Dec 2026:** eligibility and rates follow APMM's circular of 12 Oct 2023; ticket 15 still needs MMEA's rank table. Open points: `docs/sources/ceremonial-attire.md`.
14. HRMIS field names, formats and access route (API, file extract or a JPA-managed interface) for the real adapter. `docs/data-dictionary.md` holds placeholders until JPA and MMEA ICT confirm them (ticket 2). No real adapter is built in version 1.
15. Medical claim limits. **Settled 4 Dec 2026 from MyPPSM Kemudahan Perubatan v1.0 (2022) SR.2.1.1:** there is no single cap, so `entitlement_cap_sen` is empty for (a). Limits depend on the item (e.g. KKM support before KP approves orthopaedic equipment over RM10,000; ceiling prices for prostheses, wheelchairs and low-vision aids) and stay with the verifier and the guide. If per-item limits are wanted in the system later, that needs a new rule field. Equipment over RM1,000 must also be recorded in the service book: an HRMIS hand-over item for tickets 9 and 13.
17. Medical services seeded (ticket 4 follow-up, 4 Dec 2026). (a) covers Borang 1/09 and 2/09 and ends at Paid. Overseas treatment, Borang 3/09, is a separate service, `a-overseas`, because it is a pre-approval that JPA's Jemaah Pegawai decides (SR.2.1.1(I)); MMEA's route ends when KP supports it and it is handed over to JPA. Both routes have two HR checks (PTJ, then CP at HQ, which recommends to KP); both use the `verifier` role until decision 5, and which verifier holds which step is RC scope (tickets 3, 7). Lampiran SR.2.3.1 is a hospital guarantee letter, not a claim document, so it is not on the checklist.
16. Rule changes in the audit trail: a published version records who published it, when and why (`published_by`, `published_at`, `change_reason`) and can't be changed. `workflow_events` belongs to applications, so the audit trail page (ticket 11) must also list rule publishes from `service_rule_versions`, as the mockup shows.
17. Source documents for the pilot services (4 Dec 2026). The medical sources (MyPPSM Kemudahan Perubatan v1.0 (2022), Bab F, Borang 1/09, 2/09, 3/09, SR.2.3.1, internal BSM-CP-PK-2026/20) differ from the v1 seed in cap, forms, checklist and route; ticket 4's follow-up corrects v1 before the pilot is seeded. Camai chose to cover all three medical forms: 1/09 and 2/09 in service (a), and 3/09 as a separate pre-approval service (a-overseas) that ends at hand-over to JPA. The services page shows both, each with its own guidelines. Warm clothing sources are summarised in `docs/sources/warm-clothing.md` for ticket 15.
18. Warm clothing completion: the internal process ends with HR preparing a Kew.8 and recording the approval in the service book, not with a Finance payment. Ticket 15 must decide whether b2's last step is Finance `mark_paid` or an HR `hand_over` with an `integration_outbox` record for HRMIS (see `docs/sources/warm-clothing.md`).

## 10. Repo layout (proposed)

```
/                  BRIEF.md  AGENTS.md  ARCHITECTURE.md  PILOT-REFERENCE.md
                   CLAUDE.md (one line: "Read AGENTS.md"), added in ticket 0
/docs              data-dictionary.md  openapi.yaml  DEPLOY.md
/src/routes        pages and /api/v1 routes (thin)
/src/functions     page server functions (thin; call /src/server)
/src/server        domain services: applications, workflow, rules, audit, reports
/src/adapters      personnel (mock HRMIS), storage, notifications
/src/mock-hrmis    stand-in for HRMIS: synthetic dataset and the /mock-hrmis/v1 handler (ticket 2)
/src/db            Drizzle schema, migrations, synthetic seed
/tests             main path + failure path per ticket, incl. cross-user refusal
/scripts           repo checks run by CI (e.g. the VITE_ secret check)
/.github           CI workflow, PR template
```

## 11. Section to ticket map

Every section has at least one ticket. Ticket numbers are the build order in `TICKETS.md`; each ticket is a GitHub Issue.

| Section | Tickets |
|---|---|
| §1 Shape | 0 |
| §2 Boundaries | 2, 9, 13, 14 |
| §3 Pages | 3, 5, 6, 10, 11, 12, 13 |
| §4 Routes and API | 5, 6, 7, 8, 9, 10, 11, 12, 13, 14 |
| §5 Tables and guards | 1, 3, 4, 5, 6, 8, 12 |
| §6 Workflow engine | 4, 7, 8, 9, 10, 11, 15 |
| §7 Outside services | 0 (Neon, Vercel), 3 (Neon Auth), 6 (object storage), 10 (in-app notifications) |
| §8 Environments | 0 |
| §9 Open decisions | 16 (resignation scope); the rest are in PILOT-REFERENCE §4 |
| §10 Repo layout | 0 |
