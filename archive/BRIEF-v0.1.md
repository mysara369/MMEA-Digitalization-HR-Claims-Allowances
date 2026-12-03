# BRIEF: eHARMONY MVP build kickoff

**eHARMONY: MMEA Digital HR Claims & Allowances**
Owner: Aisya Maisarah (MMEA HR) · Version 0.1 · 3 Dec 2026
Read this first. It says what to build, what not to build, and which decisions are still open.

---

## 1. What we are building

eHARMONY is an API-ready web and mobile MVP that lets MMEA personnel, HR officers and approvers **submit, verify, approve, track and report** a small set of HR services electronically, with supporting documents, remote approval, central guidelines, dashboards and a full audit trail.

It is an **agency-level transaction and service layer**. It is **not** an HR system, and it does **not** replace HRMIS.

**Deliverable (due January 2027):** a working pilot tested on the selected services, plus the documentation MMEA HR and ICT need to run, administer and scale it. A secondary output is a **sandbox and replication toolkit**: synthetic data, a reference data model, an API spec and workflow templates that other agencies can test and adapt.

**Context:** 5,600 personnel, about 235 HR officers, 34 responsibility centres (HQ, state bases, academy, remote maritime posts). The current baseline is about 30 days from complete submission to bank payment and about 40 reams of paper a month. The workforce is planned to grow past 9,000 by 2040.

## 2. Non-negotiables

1. **HRMIS is the System of Record.** eHARMONY reads personnel data (in the MVP, from synthetic data or a mock API) and holds only transaction data: applications, documents, workflow state and audit events. It never becomes the master copy of a personnel record. Final outcomes such as a termination or a pension award are recorded in HRMIS and BPK, not here.
2. **No new silo.** Every function must be reachable through a documented API. The data model must map to HRMIS fields where they exist. Avoid any feature that duplicates an existing central system (HRMIS leave module, JPA pension processing, TERAS, MyTax).
3. **Synthetic data only** until MMEA ICT security and data-governance approvals are in place. No real personnel, medical or salary data in development or demos.
4. **Keep the controls, redesign how they are delivered.** Every rule must be tagged as one of: *mandatory control*, *configurable control*, *inherited practice*, or *digital redesign opportunity*. Mandatory JPA and JANM controls are never removed.
5. **Rules are configuration, not code.** Approver chains, document checklists, eligibility rules and SLAs differ by service and do change (see ceremonial attire, §5). They must be editable without a code release.
6. **Measure from day one.** Every state change is timestamped so turnaround time, rework and paper avoided can be reported. This is the evidence for the capstone.

## 3. Users and roles

| Role | What they do |
|---|---|
| Applicant (MMEA personnel) | Reads guidelines, submits applications and documents, tracks status, fixes returned applications |
| HR officer / verifier (RC level) | Checks completeness and eligibility, returns or forwards |
| Approving authority | Approves or rejects remotely. Labels from the masterlist are **KP, KJ, PSM** (definitions to be confirmed, §8) |
| Finance officer | Verifies and processes payment for claims and allowances |
| HR management / top management | Dashboards: volumes, TAT, bottlenecks, spend by service and RC |
| System admin (MMEA HR/ICT) | Maintains service rules, guidelines, users and roles |

Role-based access applies throughout. Medical documents are visible only to roles that need them.

## 4. Core workflow

**Submit → Verify → Approve → Track/Notify → Report/Audit**

Proposed states (to be adjusted per service in configuration):

`Draft → Submitted → Under verification → (Returned for correction ↺) → Verified → Pending approval → Approved / Rejected → Sent to Finance or handed over to JPA/HRMIS → Completed`

- Each transition records **who, role, when, action, comment** in an append-only audit log.
- Notifications go to the applicant and the next actor at every transition. The channel is an open decision.
- The process ends when payment is made (claims) or the file is handed over (HR services). The Sprint document notes that claims need a consolidated Finance approval before they are complete.

## 5. Pilot services

Source: the Lampiran A masterlist mapping (project thread "Map guidelines for 5 pilot HR services"). The masterlist gives the governing rules, forms and approver. It does **not** give eligibility criteria, verifier roles or turnaround standards. Those are in the BSM-CP-PK process documents and SS checklists, which have **not** been obtained yet.

| Service | Governing rules | Forms | Approver | Build status |
|---|---|---|---|---|
| **(a) Medical expenses claim** (PK-2024/20) | MyPPSM, Kemudahan Perubatan | Lampiran SR.2.1.1(J), (K), (L); SR.2.3.1 | KP | Ready to design once the process doc is in |
| **(b1) Ceremonial attire / black tie** (PK-2024/18) | MyPPSM SR.1.2.2; MOF letter 18 Jun 2007; AKP 8/2020; APMM Bekalan circulars 2015 and 2023; **JPA letter 6 Aug 2026 on eligibility** | BSM-CP-BO-2026/18 | PSM | ⚠ Rules recently changed. Keep eligibility fully configurable |
| **(b2) Warm clothing allowance** (PK-2024/19) | Treasury circular WP 1.4 | BSM-CP-BO-2026/19 | KP | Ready to design |
| **(b3) Coat** | **No masterlist entry** | none | none | ⛔ Blocked until a source guideline is found |
| **(c) Sick leave** (rows 42, 43, 44, 47) | MyPPSM SR 5.4.9, 5.4.8, 5.4.7, 5.1.2; SPP Bil. 4/2009; JPA SE 18 Feb 2022 | Only BSM-CP-BO-2026/43 | KJ up to 90 days; KP for 91–180 days; KDN for extended | ⚠ Scope open (§8) |
| **(d) Resignation** (rows 55, 56) | PP Bil. 1/2015; P.U.(A) 1/2012 reg. 54–57 | Lampiran C, E, A | KP | ⚠ Scope open (§8) |
| **(e) Pension** (rows 57–60, 63; related 06, 08, 54) | Pension Act 1980 s.6A, 10, 12, 14, 18; P.U.(A) 176/80; MyPPSM PP.1.2.1; WP 6.4 | JPA.BP.SPPP / UMUM / SPT forms | KJ & JPA | ⚠ Scope open (§8) |

**Suggested build order:** (a) and (b2) first, because they are true claims that fit the 30-day TAT baseline and have stable rules. Then (b1). Hold (b3), (c), (d) and (e) until the decisions in §8 are made.

## 6. MVP scope

**Must have**
- Sign-in and role-based access
- Per-service guideline page and document checklist (centralised guidelines)
- Application form and document upload; the applicant sees missing items before submitting
- Configurable multi-level routing with return-for-correction
- Remote approve, reject or return with comments, usable on a phone
- Status tracker for applicants ("Where is my claim?" answered on screen)
- Notifications at each transition
- Append-only audit trail, viewable and exportable
- Dashboard: volume, TAT per stage, returns/rework, pending by actor, amount by service and RC
- API for every core resource (applications, documents, status, audit) with a published spec
- Mock HRMIS personnel API serving synthetic data

**Should have**
- CSV/PDF export for Finance and audit
- SLA timers and overdue flags (once SLAs are agreed)
- Admin screens for editing service rules and approver chains

**Not in the MVP**
- Real HRMIS, iGFMAS or payment integration (design the interface only)
- Payroll, leave balances or any other personnel master data
- Services beyond the selected five
- Legally binding digital signatures (pending the decision in §8)

## 7. KPIs and what the system must capture

| KPI | Baseline | Captured by |
|---|---|---|
| End-to-end TAT, claims (a, b) | ~30 days, submission to payment (indicative) | Timestamps on every state change |
| TAT per stage (bottlenecks) | None | Same |
| Rework / return rate | 3–5 errors per employee per month (observation only, unvalidated) | Count of "Returned" transitions and their reasons |
| Accessibility | None | Submissions by RC and location type; mobile vs desktop; user survey |
| Governance / auditability | Paper trail only | % of actions with a complete audit record (target 100%) |
| Admin burden | 1:60 HR-to-personnel ratio at HQ | HR handling time per application (estimated from stage times) |
| Paper avoided | ~40 reams/month | Pages uploaded instead of printed (estimate) |
| Budget/manpower data | Not available | Claim amounts by service, RC and period |

Sick leave, resignation and pension need their own KPI, for example "decision within X working days" or "complete file sent to JPA by date Y". **No turnaround standard exists in the masterlist for any of the five services.**

## 8. Open decisions (not settled; owner: Aisya)

**Scope**
1. **Pension (e) and resignation (d):** these are JPA- and HRMIS-owned processes, not claims. Recommendation: limit eHARMONY to the agency side (document checklist, completeness check, KP approval for resignation, tracking, handover to JPA/HRMIS). Alternatively, swap them for real claims. Either way, consider renaming the pilot to "5 HR services".
2. **Sick leave (c):** routine sick leave is probably already in the HRMIS leave module (to be confirmed for APMM). Recommendation: narrow it to the paper-heavy, multi-level cases: over 90 days, extended sick leave (KDN), and Tibi/Kusta/Barah.
3. **Coat (b3):** find the governing guideline (possibly a Bekalan circular or WP 1.4), or drop it from the pilot.
4. **Ceremonial attire (b1):** confirm the eligibility rules after the JPA letter of 6 Aug 2026.
5. **Role labels:** confirm what KP, KJ, PSM and PPSM stand for in APMM before building the role matrix.
6. **Turnaround targets:** agree a target SLA per service with HR and Finance.
7. **Missing inputs:** obtain the BSM-CP-PK process documents and SS checklists for eligibility and verifier steps.

**Technical** (the source documents specify none of these)

8. Frontend, backend and database stack
9. Mobile approach: responsive web or PWA, or a native app
10. Hosting: MMEA ICT on-premise or a government cloud environment, and who runs it after handover
11. Authentication: standalone accounts or an existing government or agency identity
12. Notification channel: email, SMS, in-app, push
13. Electronic approval and signature: is an in-system approval with an audit trail acceptable to JPA, JANM and audit in place of a wet signature? Check with MMEA legal and ICT, and the applicable law on electronic records and signatures in government.
14. Document storage, retention period and security classification, under MMEA ICT security policy
15. API style and the standard the spec should follow, aligned with any government interoperability guidelines MMEA ICT must follow

## 9. Stakeholders who must sign off

- **Co-design and govern:** MMEA HR Division, Finance Division, ICT Division, Top Management
- **Align and seek approval:** JPA, JANM, MOF, government digital and cyber authorities (needed for real integration and scaling, not for the synthetic MVP)
- **Test and enable:** claimants, RC HR officers, Finance processing officers

## 10. Approach

Validate → build small → test with users → measure → improve → scale.

Suggested first sprint:
1. Close decisions 1–5 and 8–10.
2. Build the data model (application, service rule, workflow step, document, audit event, personnel reference) and the mock HRMIS API.
3. Build service (a) end to end, including the dashboard.
4. Test with a small group (applicant, RC verifier, approver, Finance) and record the stage timings.

## 11. Source documents

- `20261006_Aisya Capstone_Sprint Refined.docx`: problem, baseline evidence, deliverable, Parts A–C
- `00_eHARMONY_Claude_Migration_Context.docx`: current authoritative scope, system overview, stakeholder map, handover rules
- Project thread "Map guidelines for 5 pilot HR services": Lampiran A masterlist mapping and the issues listed above
