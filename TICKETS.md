# Tickets

Index of the build tickets. Each is a GitHub Issue that names the ARCHITECTURE sections it builds and a done-check with a main path and a failure path test (AGENTS.md, PILOT-REFERENCE §6). Build in this order, one ticket per branch, so the app works after every one. How each ticket traces to a brief goal: `docs/TRACEABILITY.md`. Section coverage: ARCHITECTURE §11.

| # | Ticket | ARCHITECTURE | Issue |
|---|---|---|---|
| 0 | Setup and deploy pipeline | §1, §7 (Neon, Vercel), §8, §10 | #2 |
| 1 | Database schema and guards | §5 | #3 |
| 2 | Mock HRMIS and personnel adapter | §2 | #4 |
| 3 | Sign-in, roles and rate limits | §3 (Sign in), §5 (`users`, `role_assignments`, `rate_limit_bucket`), §7 (Neon Auth) | #5 |
| 4 | Medical claims rules, versioned | §5 (`services`, `service_rule_versions`, `route_steps`), §6 | #6 |
| 5 | Services and guidelines page | §3 (Services and guidelines), §4 (`GET /services`), §5 (`guidelines`) | #7 |
| 6 | Submit, with private uploads and a completeness check | §3 (New application), §4 (`POST /applications`, `/documents`, `/submit`, `GET /documents/{id}/link`, `GET /me/dependants`), §5 (`applications`, `application_documents`), §7 (object storage) | #8 |
| 7 | Verifier queue and return | §3 (Work queue, Application review), §4 (`GET /queue`, actions `verify`, `return`), §6 | #9 |
| 8 | Approver action, with the lock and self-approval block | §5 (database guards), §6, §4 (actions `approve`, `reject`, `return`) | #10 |
| 9 | Finance marks paid | §6, §4 (action `mark_paid`), §2 (outbox) | #11 |
| 10 | Timeline and in-app notifications | §3 (My applications, header bell), §4 (`GET /applications/{id}`, `/notifications`), §6, §7 (in-app) | #12 |
| 11 | Dashboard and audit trail | §3 (Dashboard, Audit trail), §4 (`/reports/*`, `/audit`), §6 (TAT views) | #13 |
| 12 | Rules and users admin | §3 (Service rules admin, Users and roles admin), §4 (admin routes), §5 | #14 |
| 13 | Handover export | §2 (outbound designed, not wired), §3 (Handover exports), §4 (`/outbox`) | #15 |
| 14 | Public API and spec | §2 (API first), §4 | #16 |
| 15 | Warm clothing and ceremonial attire through settings only | §6 (configuration, not new code) | #17 |
| 17 | Finance print documents (Kew.8). Built early, on Camai's ask, against tickets 6–9's tables; the button and file appending follow tickets 6–9 | §3 (Application review), §4 (`GET /applications/{id}/finance-documents/{templateCode}`), §5 (`document_templates`, `generate_document`, `document_ref`); design: `docs/finance-documents-kew8.md` | #32 |
| 16 | Resignation scope decision (agency side only, no code) | ARCHITECTURE §9 item 6; PILOT-REFERENCE §4 decisions 1, 17 | #18 |

Folded in: rate limits in 3; private storage and signed links in 6; row lock, self-approval block and separation of duties in 8; ceremonial attire (b1) in 15, after decision 4.

Deferred, no ticket: sick leave (c) and pension (e) (PILOT-REFERENCE §4, decisions 1 and 2).
