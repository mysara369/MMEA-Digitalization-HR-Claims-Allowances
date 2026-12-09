# eHARMONY pilot reference

Companion to BRIEF.md (what we build) and AGENTS.md (house rules). This file holds the detail: positioning, service rules, KPIs, open decisions, the tech stack and how we build.
Version 0.4 · 9 Dec 2026 · Owner: Aisya Maisarah, MMEA HR. Build method follows the course book *Build With Me*.

## 1. Positioning (non-negotiable)
- eHARMONY is an **agency-level transaction and service layer**, not an HR system. HRMIS stays the System of Record. Final outcomes (termination, pension award) are recorded in HRMIS and BPK.
- **No new silo.** Every function is reachable through a documented API, and the data model maps to HRMIS fields where they exist. Nothing duplicates HRMIS leave, JPA pension processing, TERAS or MyTax.
- **Keep the controls, redesign their delivery.** Each service rule is tagged *mandatory control*, *configurable control*, *inherited practice* or *digital redesign opportunity*. Mandatory JPA and JANM controls are never removed.
- **Deliverable (January 2027):** a working pilot plus handover documentation for MMEA HR and ICT, and a sandbox and replication toolkit (synthetic data, data model, API spec, workflow templates) for other agencies.
- Aligned with RMK13 public-service reform and GovTech; primary impact SDG 16 (effective, accountable, transparent institutions).

## 2. Roles
| Role | Does |
|---|---|
| Applicant | Reads guidelines, submits, tracks, fixes returned applications |
| HR verifier (RC level) | Checks completeness and eligibility; returns or forwards |
| Approving officer | Approves, rejects or returns. Masterlist labels **KP, KJ, PSM** are unconfirmed (§4) |
| Finance officer | Verifies and marks claims paid |
| HR / top management | Dashboards only |
| Auditor | Reads audit trail |
| System admin (HR/ICT) | Maintains service rules, guidelines, users, roles |

Proposed states (configurable per service): `Draft → Submitted → Under verification → (Returned ↺) → Verified → Pending approval → Approved / Rejected → Sent to Finance or handed over to JPA/HRMIS → Completed`. Each transition writes an audit event (who, role, when, action, comment) and notifies the applicant and the next actor.

## 3. Pilot services (from the Lampiran A masterlist)
The masterlist gives rules, forms and approver only. Eligibility, verifier steps and TAT standards are in the BSM-CP-PK process documents and SS checklists, **not yet obtained**.

| Service | Governing rules | Forms | Approver | Status |
|---|---|---|---|---|
| (a) Medical expenses (PK-2024/20) | MyPPSM Kemudahan Perubatan v1.0 (2022), SR.2.1.1; Perintah Am Bab F 1974 | Borang 1/09 (J) and 2/09 (K, emergency at a private facility); 3/09 (L, overseas, a pre-approval decided by JPA's Jemaah Pegawai, seeded as its own service). SR.2.3.1 is a hospital guarantee letter, not a claim form | KP (1/09, 2/09); KP supports, JPA decides (3/09) | Build first. Internal process and checklist obtained 4 Dec 2026 (kept out of the repo) |
| (b2) Warm clothing (PK-2024/19) | Treasury circular WP 1.4 | BSM-CP-BO-2026/19 | KP | Build second |
| (b1) Ceremonial attire (PK-2024/18) | MyPPSM SR.1.2.2; MOF letter 18 Jun 2007; AKP 8/2020; APMM Bekalan circulars 2015, 2023; **JPA letter 6 Aug 2024** | BSM-CP-BO-2026/18 | PSM | Rules recently changed; keep eligibility fully configurable |
| (b3) Coat | No masterlist row | none | none | Out until a source is found |
| (c) Sick leave (rows 42, 43, 44, 47) | MyPPSM SR 5.4.9, 5.4.8, 5.4.7, 5.1.2; SPP Bil. 4/2009; JPA SE 18 Feb 2022 | Only BSM-CP-BO-2026/43 | KJ ≤90 days; KP 91–180; KDN extended | Deferred (9 Dec 2026, decision 1); not in version 1 |
| (d) Resignation (rows 55, 56) | PP Bil. 1/2015; P.U.(A) 1/2012 reg. 54–57 | Lampiran C, E, A | KP | Deferred (9 Dec 2026, decision 1); not in version 1 |
| (e) Pension (rows 57–60, 63; related 06, 08, 54) | Pension Act 1980 s.6A, 10, 12, 14, 18; P.U.(A) 176/80; MyPPSM PP.1.2.1; WP 6.4 | JPA.BP.SPPP / UMUM / SPT | KJ & JPA | Deferred (9 Dec 2026, decision 1); not in version 1 |

## 4. Open decisions (owner: Aisya)
**Scope**
1. Pension (e) and resignation (d): limit to the agency side (checklist, completeness, KP approval for resignation, tracking, handover to JPA/HRMIS), or swap for real claims. Consider renaming the pilot "5 HR services". *Recommended: agency side only.* **Interim, 3 Dec 2026:** no code for (d) or (e) in the first tickets. Ticket 16 is a paper scope decision for resignation (agency-side checklist and handover only); pension is deferred. **Decided 9 Dec 2026:** (c), (d) and (e) are all out of version 1, deferred, not rejected: the capstone has to deliver a working, measured pilot by January 2027, and there is time to build and measure three services well, not five. Ticket 16 (resignation on paper) is closed as out of scope. The agency-side recommendation above still stands for when they are taken up.
2. Sick leave (c): confirm HRMIS covers routine sick leave in APMM. *Recommended: narrow to >90 days, extended (KDN) and Tibi/Kusta/Barah.* **Interim, 3 Dec 2026:** deferred. **Decided 9 Dec 2026:** out of version 1 (see decision 1); the narrowing recommendation stands for a later cycle.
3. Coat (b3): find the governing circular or drop it.
4. Ceremonial attire (b1): confirm eligibility after the JPA letter of 6 Aug 2024. **Decided 9 Dec 2026:** eligible ranks and rates follow APMM circular APMM.BEK.300-1/46/10 Jld.2 (03) of 12 Oct 2023; MMEA's rank table to follow. **Sources received 4 Dec 2026.** Public facts and open points: `docs/sources/ceremonial-attire.md`; what the agency letters say is in the private project files.
5. Confirm what KP, KJ, PSM and PPSM stand for in APMM.
6. Agree a target TAT per service with HR and Finance.
7. Obtain the BSM-CP-PK process documents and SS checklists. **Done for (a), 4 Dec 2026** (BSM-CP-PK-2026/20, BSM-CP-SS-2026/33); **received for (b2) and (b1), 4 Dec 2026** (BSM-CP-PK-2026/19 and 2026/18).

**Technical**
8. Hosting for the pilot and after handover. The book's default is Vercel plus Neon (commercial cloud). That is reasonable for a synthetic-data pilot, but production with real data needs MMEA ICT's decision (on-premise or a government cloud) and its security approval. The stack uses standard PostgreSQL, so it can move.
9. Sign-in for the pilot: Neon Auth with test accounts (book default), and later the agency or government identity MMEA ICT requires.
10. Notification channel: email, in-app, SMS or push.
11. Electronic approval vs wet signature: get a ruling from MMEA legal, ICT, JPA and JANM, citing the applicable law on electronic records and signatures in government.
12. Document retention period and security classification under MMEA ICT security policy.
13. API style and any government interoperability standard MMEA ICT must follow.
14. Reviewer model: which different model reviews every change (gate, §6).

**Added with the alignment pass (3 Dec 2026), see `docs/TRACEABILITY.md`**
15. Separation of duties: may one person hold both verifier and approver for the same RC and service? *Proposed: no.* Confirm with HR and audit.
16. Return and rejection reason codes per service (feeds the rework KPI). A starter list is seeded; confirm with RC HR verifiers.
17. Capstone framing: the topic said "5 selected HR services". **Decided 9 Dec 2026:** the pilot tests 3 selected HR claims and allowances (a, b2, b1) end to end. Sick leave, resignation and pension are deferred, not rejected, and are named as the first scale-up candidates. The capstone documents describe the pilot this way.

## 5. KPIs and what the system must capture
| KPI | Baseline | Captured by |
|---|---|---|
| End-to-end TAT, claims (a, b) | ~30 days, submission to payment (indicative) | Timestamp on every state change |
| TAT per stage | None | Same |
| Rework / return rate | 3–5 errors per employee per month (unvalidated observation) | Count and reason of "Returned" |
| Accessibility | None | Submissions by RC and location type; phone vs desktop; user survey |
| Auditability | Paper only | % of actions with a complete audit event (target 100%) |
| Admin burden | 1:60 HR ratio at HQ | HR handling time per application, from stage times |
| Paper avoided | ~40 reams/month | Pages uploaded instead of printed (estimate) |
| Budget data | Not available | Amounts by service, RC and period |

When (c), (d) and (e) are taken up, they need their own KPI, for example "decision within X working days" or "complete file to JPA by date Y". No service has a TAT standard in the masterlist.

## 6. How we build (from *Build With Me*)

**Tech stack (book default, confirm hosting via decision 8):** TanStack Start + TypeScript, PostgreSQL on Neon, Drizzle, Zod for server-side validation, Neon Auth, object storage for documents (private, served only through the server), Git and GitHub, Vercel for preview and pilot hosting. Sentry is optional; if used, it must not record medical or personal data. No Stripe and no paid AI calls are needed.

**The five gates (never skipped):**
- **Money:** any pay-per-use key has a hard spending limit.
- **Secrets:** passwords in a password manager; app keys in server-side environment variables only.
- **Production:** the agent gets development credentials only. Production and deploys go through Aisya's deploy routine.
- **Deletes:** "Let's discuss approach" before anything destructive. Try it on a copy (Neon branch) first, with a backup already in place.
- **Review:** a different model reviews every change, from the raw diff and the ticket, before merge.

**The ticket loop:** brief → ticket → ticket review (by a second model, before code) → build on a branch → check it yourself → code review by a different model → fix → review again → merge.
Each ticket has: one outcome in the user's words, acceptance criteria, what is out of scope, data touched, and risk. Under an hour each, ordered so the app works after every one.

**Definition of done, for every ticket:**
- It does what the ticket says, and you saw it work in the browser (on a phone for applicant and approver screens).
- Automated tests cover the main path and at least one failure path, including a refused cross-user access.
- Inputs are validated on the server; private data has a role and ownership check.
- Errors show a helpful message and log the detail privately, with no personal or medical data in logs.
- No secrets in the code or the browser.
- Every state change writes an audit event.
- A different model reviewed it, and every finding is fixed or answered.
- Committed with a clear message saying why.

**Before each merge:** run the smoke test (book 4.12), adapted: live URL on phone and laptop; sign in; applicant A cannot open applicant B's application; one full claim from submit to paid; a friendly error page; the error reached the logs. Then the security checklist (book 4.4), item by item, with a file path or "missing" for each.

**Security of this app, beyond the book's checklist:** medical documents in private storage only, served through a server route with a role check; rate limits on sign-in and uploads; file type and size limits on uploads.

**User acceptance testing:** one real person per role (claimant at a remote RC, RC HR verifier, approver, Finance officer), each given a task and watched. Record the stage timings as pilot evidence.

## 7. Build sequence
1. Close decisions 1–5, 8, 9 and 14.
2. Ask the agent for a one-page architecture from BRIEF.md (pages, server routes, tables, outside services); check it against the brief.
3. Schema first: personnel_ref, services, service_rules, route_steps, role_assignments, applications, application_documents, workflow_events (audit), notifications. Roles are decided in the schema.
4. Split into tickets (a shop-sized first build is 8–15). **Done 3 Dec 2026:** 16 build tickets plus one scope ticket (ticket 16, closed as out of scope on 9 Dec 2026), indexed in `TICKETS.md` and traced in `docs/TRACEABILITY.md`. Suggested first tickets: mock HRMIS API with synthetic personnel; sign-in and roles; service config tables seeded for (a); guideline and checklist page; submit with upload; verifier queue with return; approver action on phone; Finance mark-paid; applicant timeline; audit trail view; TAT dashboard.
5. Build service (a) end to end, run UAT, then add (b2) and (b1) as configuration, not new code.

## 8. Stakeholders
- **Co-design and govern:** MMEA HR, Finance, ICT, Top Management.
- **Align and seek approval:** JPA, JANM, MOF, government digital and cyber authorities (for real integration and scale).
- **Test and enable:** claimants, RC HR officers, Finance processing officers.

## 9. Sources
- `20261006_Aisya Capstone_Sprint Refined.docx`: problem, baseline, deliverable, Parts A–C
- `00_eHARMONY_Claude_Migration_Context.docx`: authoritative scope, system overview, stakeholder map
- Thread "Map guidelines for 5 pilot HR services": masterlist mapping and open issues
- `build-with-me (1).html`: build method (brief template, gates, ticket loop, definition of done, stack)
- `archive/BRIEF-v0.1.md`: the earlier long-form brief
