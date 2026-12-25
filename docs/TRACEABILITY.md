# Traceability: goal → rule → architecture → screen → ticket → test

Version 0.1 · 3 Dec 2026 · Owner: Aisya Maisarah, MMEA HR
Reads with: `BRIEF.md` (goals and KPIs), `PILOT-REFERENCE.md` (rules and decisions), `ARCHITECTURE.md` (source of truth for the build), the screen mockups (`mockups/eharmony-screens.html`, live at eharmony-mockups.vercel.app), `TICKETS.md` (ticket index, GitHub Issues).

**How to read it.** Each row runs from a goal or KPI in the brief to the rule behind it, the architecture section that builds it, the screen that shows it, the ticket that builds it and the test that proves it. A **blank or "GAP"** cell is a gap: fix it in the docs or log it as an open decision.
**How to keep it true.** Any pull request that changes scope updates this file and the affected document in the same PR (ARCHITECTURE alignment rule, rule 3). Test names are planned names until the ticket is built; replace each with the real test file path when it merges.

## A. Goals and KPIs

| # | Goal or KPI (BRIEF / PILOT-REFERENCE §5) | Rule or decision | ARCHITECTURE | Screen | Ticket | Test (main path / failure path) |
|---|---|---|---|---|---|---|
| G1 | Officer knows what they're entitled to and which form to use | Rules and checklist come from the versioned rule in force; control tags per item (PR §1) | §3 Services, §5 `service_rule_versions`, `guidelines` | Services and guidelines | 4, 5 | Ticket 5: `tests/ticket-05-services.test.ts` (checklist, route and version come from the DB, and a new version shows on its effective date; signed-out 401 or redirect; closed service refused by `assertServiceOpen`) |
| G2 | Submit from a phone, no travel. KPI: accessibility | Server-side completeness check; file limits; synthetic data only | §3 New application, §4 submit routes, §7 storage | New application | 6 | `tests/ticket-06-submit.test.ts` (submit with a PDF from a phone → Submitted, pinned, one submit event / missing document refused with the list; wrong type, over 4 MB and scripted PDF refused; applicant B gets "not found"; Finance can't get a medical link) |
| G3 | First submission complete. KPI: rework / return rate | Return needs a comment and a reason code (decision 16) | §5 `reason_code`, §6 | Application review (return); Dashboard "why returned" | 7, 11 | Ticket 7: `tests/ticket-07-queue-review.test.ts` (return → applicant sees the reason, fixes and resubmits the same application / return without a comment or reason code refused, nothing written) |
| G4 | "Where is my claim?" answered on screen. KPI: end-to-end TAT | Every state change writes a timestamped event | §3 My applications, §6 | My applications | 10 | `tests/ticket-10-notifications.test.ts` (submit → return → resubmit → verify twice → approve → paid: every dated step and the current holder, roles only / applicant B gets "not found") |
| G5 | Applicant and next actor are told | In-app now; channel open (decision 10) | §6 notifications, §7 | Header bell (all screens) | 10 | `tests/ticket-10-notifications.test.ts` (each transition tells the applicant and the next actor once; an alert clears once someone has acted / nobody can read or mark another's; officers who can't act and refused actions notify nobody) |
| G6 | Approve, reject or return on a phone | E-approval vs wet signature open (decision 11) | §3 Review, §6 | Application review | 8 | `tests/ticket-08-approver.test.ts` (approve from a phone → Sent to Finance, amount and one audit event; lower amount needs a comment; return and reject / the second of two approvals at once gets 409) |
| G7 | Finance completes the timeline; eHARMONY never pays | BRIEF Out: payments | §6 `mark_paid`, §2.3 outbox | Application review (Finance) | 9 | `tests/ticket-09-finance.test.ts` (mark paid with date and reference → Paid, one audit event, one outbox row / not approved, no details, a second press, own claim and other-RC Finance refused) |
| G8 | KPI: TAT per stage, by service and RC; admin burden | Targets open (decision 6); SLA fields stay empty | §6 TAT views | Dashboard | 11 | Seeded events give known TAT / non-management gets 403 |
| G9 | KPI: budget data (amounts by service, RC, period) | Whole sen; approved ≤ entitlement | §5 amounts, §4 `/reports/amounts` | Dashboard | 1, 11 | Amounts report totals / no names in response |
| G10 | KPI: auditability, 100% of actions with a complete audit event | Audit is append-only | §5 guards, §6 | Audit trail | 1, 11 | Every "Done means" action in the trail / UPDATE and DELETE refused |
| G11 | Circular changes apply the same day (JPA 6 Aug 2024) | Rules live in DB config, versioned, never edited | §5, §3 rules admin | Service rules admin | 4, 12 | `tests/ticket-04-service-rules.test.ts` (version in force by date; application pinned to v1 keeps it and its cap after v2 is published / published version and its route steps can't be updated or deleted, even by the app role; a new version can't drop or weaken a mandatory control) · ticket 12: the admin screen |
| G12 | KPI: accessibility by RC, location type and device | Survey runs with UAT, outside the system (§9 item 11) | §5 `channel`, `location_type` | Dashboard pilot evidence panel: **GAP, not in mockup** | 11 | Panel shows phone vs desktop by location type / totals only |
| G13 | KPI: paper avoided | Pages uploaded is an estimate | §5 `page_count` | Dashboard pilot evidence panel: **GAP, not in mockup** | 6, 11 | Page count summed / no file contents read by reports |
| G14 | No new silo: HRMIS is the System of Record | Read-only reference; never write outside | §2.1, §2.2, §2.5 | New application (details read-only); Users admin (people read-only) | 2 | `tests/ticket-02-personnel-adapter.test.ts` (`getByServiceNo` over HTTP → `personnel_ref` with `source`, `synced_at` / unknown service number not found; mock refuses write methods with 405; adapter has no write method and sends only GET; no file but the refresh writes `personnel_ref`; no dependant column in any table) |
| G15 | A documented API for every core resource | API first; same domain services | §2.4, §4 | none (API) | 14 | Done-means via API / undocumented route fails contract test |
| G16 | Outcomes handed over, never sent | Outbound designed, not wired (BRIEF Out: live integration) | §2.3, §3 Handover exports, §4 `/outbox` | Handover exports: **GAP, no mockup** (§9 item 12) | 9, 13 | Export pack has HRMIS field names / no outbound call |
| G17 | (b2) and (b1) by configuration, not new code | Eligibility for (b1) open (decision 4) | §6 | Services and guidelines | 15 | b2 submit → Paid with no `src/server` change / above cap refused |
| G18 | Resignation (d): agency-side checklist and handover only | Decisions 1, 17 | §9 item 6 | Services (listed, closed) | 16 | n/a: paper decision |
| G19 | Sick leave (c) and pension (e) deferred | Decisions 1, 2 | §9 item 6 | Services (listed, closed) | none, deferred | n/a |
| G20 | Safe sign-in | Generic errors; rate limits (book 4.4); session re-checked against `users` and `role_assignments` on every request | §3 Sign in (how sign-in works), §4 `/api/auth/*`, `GET /api/v1/me`, §5 `users`, `role_assignments`, `rate_limit_bucket`, §7 Neon Auth | Sign in; role home pages (placeholders until their tickets) | 3 | `tests/ticket-03-auth.test.ts` (each test account signs in and lands on its role's home / wrong password, unknown, deactivated, unlinked and role-less accounts get the same message; 6th attempt per account and 101st per address get 429; API over 120 a minute gets 429; applicant, management, auditor and admin get 403 on `GET /queue`; forged or expired cookie gets 401; role removal applies on the next request) |
| G21 | Every merge deploys; synthetic data only in every environment | Production gate; deploys by Aisya; no secret in a `VITE_` variable | §4 (`/health`), §8, §10 | Health page (`/health`), not in mockup: an ops page, not a user screen | 0 | `tests/ticket-00-health.test.ts` (pilot build shows version / unreachable DB reported without leaking) · `tests/ticket-00-vite-secrets.test.ts` (secret-looking `VITE_` fails) · manual: PR preview URL, merge → pilot `/health`, failing check blocks merge (`docs/DEPLOY.md`) |

## B. Rules that must never break (BRIEF)

| Rule | Where it's enforced | Ticket | Test |
|---|---|---|---|
| No one verifies or approves their own application | §5 self-approval check, repeated in the transaction; §6 engine refuses `self_action` | 4, 7, 8 | Ticket 4: `tests/ticket-04-service-rules.test.ts` (engine refuses a verifier acting on their own application); ticket 7: `tests/ticket-07-queue-review.test.ts` (a verifier who is also an applicant can't verify or return their own claim, and it isn't in their queue); ticket 8: `tests/ticket-08-approver.test.ts` (an approver can't approve, return or reject their own claim) |
| Only the role mapped to a step can act on it | §3 role guard (`withApiAuth`, `hasRole` with RC and service scope), §6 role and scope check | 3, 7, 8 | Ticket 3: `tests/ticket-03-auth.test.ts` (wrong role gets 403; scope covers own RC and service only). Ticket 7: `tests/ticket-07-queue-review.test.ts` (other-RC verifier gets "not found" and an empty queue; the HQ verifier can't take step 1; one person can't verify both HR checks; Finance gets view-only with medical documents hidden). Ticket 8: approver step |
| Audit events are never edited or deleted | §5 no grant + trigger | 1 | `tests/ticket-01-schema-guards.test.ts` (UPDATE, DELETE, TRUNCATE refused; app role has no grant) |
| An application never skips a step | §6 transitions from pinned `route_steps` | 4, 8 | Ticket 4: `tests/ticket-04-service-rules.test.ts` (approve at the verifier step, and mark paid before approval, refused by the engine); ticket 8: `tests/ticket-08-approver.test.ts` (approve while Under verification refused) |
| Whole sen; approved ≤ entitlement | §5 check constraints + cap trigger | 1, 8 | DB: `tests/ticket-01-schema-guards.test.ts`; server: `tests/ticket-08-approver.test.ts` (above the claim or the cap refused) |
| Never writes to HRMIS or any external system | §2.2, §2.3 | 2, 13 | Ticket 2: `tests/ticket-02-personnel-adapter.test.ts` (no write method, GET only, mock 405); ticket 13: no outbound call |
| Synthetic data only, every environment | §8 | 0, 1, 2 | `personnel_ref_synthetic_only` constraint; `tests/ticket-01-schema-guards.test.ts`; `tests/ticket-02-personnel-adapter.test.ts` (every mock officer and dependant is `SYN-`) |
| Applicants see only their own applications | §4 owner check | 6, 10 | Ticket 6: `tests/ticket-06-submit.test.ts` (applicant B, and an applicant in another RC, get "not found" for A's application, uploads, submit and document links) |
| Medical documents only to roles that need them | §4 signed link after role and sensitivity check; §7 private Blob store | 6, 9 | Ticket 6: `tests/ticket-06-submit.test.ts` (Finance gets "not found" for a medical document, a link for a receipt; staff can't open a draft's documents). Ticket 9: `tests/ticket-09-finance.test.ts` (the same at the Finance step, before and after paying) |
| Dashboards show totals, never named medical detail | §3 Dashboard | 11 | Report responses contain no names or medical fields |
| Whoever verified or approved a claim doesn't record its payment | §3 Marking paid, §6 engine | 9 | `tests/ticket-09-finance.test.ts` (verifier and approver who also hold Finance are refused, and it isn't in their queue) |
| Verifier and approver are different people for the same RC and service | §5 separation of duties (proposed, decision 15); versioned setting `separate_verifier_approver` | 4, 8, 12 | Ticket 4: `tests/ticket-04-service-rules.test.ts` (approver who verified refused when on, allowed when a version switches it off); ticket 8: `tests/ticket-08-approver.test.ts` (someone who verified the claim can't decide it); ticket 12: conflicting role assignment refused |

## C. Screens (mockups) → tickets

| Screen | ARCHITECTURE §3 | Ticket |
|---|---|---|
| Sign in | yes | 3 |
| Services and guidelines | yes | 5 |
| New application | yes | 6 |
| My applications (with timeline) | yes | 10 |
| Work queue | yes | 7 (verifier), 8 (approver), 9 (Finance) |
| Application review | yes | 7, 8, 9 |
| Dashboard | yes | 11 |
| Audit trail | yes | 11 |
| Service rules admin | yes | 12 |
| Users and roles admin | yes | 12 |
| Header bell (notifications) | yes (note under §3) | 10 |
| Handover exports | yes (added in v0.2) | 13. **Mockup missing** |

## D. Gaps found in this pass (3 Dec 2026)

**Fixed in the docs**
1. The mockups read dependants from the HRMIS family record, but the adapter had no method for it. Added `getDependants` and `GET /me/dependants`, read on demand, not stored (ARCHITECTURE §2, §4).
2. The rework KPI and the dashboard's "why returned" chart need a return reason, but the schema only had a free-text comment. Added `reason_code` (§5, §6).
3. The accessibility and paper-avoided KPIs had nothing capturing them. Added `channel`, `location_type` and `page_count` (§5).
4. The cap rule said "check constraint", which can't read another table in PostgreSQL. Now a trigger, repeated in the action transaction (§5).
5. The mockups show a verifier/approver conflict check that the architecture didn't have. Added as a proposed separation-of-duties rule (§5) and decision 15.
6. Status names differed: the brief and mockups say "Paid", the architecture says "Completed". §6 now says claims show Completed as Paid.
7. The handover export (ticket 13) and in-app notifications (ticket 10) had no page or route. Added the Handover exports page and `/outbox`, `/notifications` routes (§3, §4).
8. Control tags were on the rule version, but the mockup tags each checklist item. Moved to per item (§5).
9. The aligned ticket list had no place for ceremonial attire (b1), which the brief builds third. Folded into ticket 15, gated on decision 4.
10. The brief still listed sick leave, resignation and pension for build. Updated to the 3 Dec interim decision: resignation designed on paper (ticket 16), the other two deferred.

**Still open (need a decision or later work)**
- Decision 15: separation of duties between verifier and approver. Confirm with HR and audit. Until then it is the versioned setting `separate_verifier_approver`, on in version 1 (ticket 4).
- Medical claim limits: no single cap (MyPPSM SR.2.1.1); per-item limits stay with the verifier for now (ARCHITECTURE §9 item 15).
- Overseas treatment (Borang 3/09) is seeded as its own pre-approval service ending at the hand-over to JPA (ARCHITECTURE §9 item 17). The services page (ticket 5) lists it; the hand-over record is ticket 13.
- Rule publishes in the audit trail: ticket 11 must list them from `service_rule_versions` (ARCHITECTURE §9 item 16).
- Decision 16: return reason codes. Confirm with RC HR verifiers.
- Decision 17: capstone framing of "5 HR services" now that three are built and one is designed on paper.
- Mockups: add the Handover exports screen and the dashboard's pilot evidence panel (G12, G13, G16) before tickets 11 and 13.
- Accessibility survey: runs with UAT, outside the system (ARCHITECTURE §9 item 11).
