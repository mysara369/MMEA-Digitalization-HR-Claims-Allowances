# BRIEF: eHARMONY (MMEA Digital HR Claims & Allowances)  (one page, no more)

Version 0.4 · 9 Dec 2026 · Owner: Aisya Maisarah, MMEA HR
Detail behind each line (rules, forms, KPIs, open decisions, build plan): `PILOT-REFERENCE.md`. House rules for the AI: `AGENTS.md`. How each goal traces to a ticket and a test: `docs/TRACEABILITY.md`.

## Purpose
For: an MMEA officer posted to a state base or a remote maritime station, far from HQ, who has paid a medical bill and holds the receipt. They are one of 5,600 personnel across 34 responsibility centres, served by about 235 HR officers who route paper by hand.
Problem today: "I don't know what I'm entitled to or which form to use. I have to be in the office to claim. Once it's in, nobody can tell me where it is, and payment takes about 30 days."
Success looks like: the officer submits from their phone and sees every step until payment. HR management can see turnaround time per stage, by service and responsibility centre, without asking anyone.

## Scope
In (version 1):
- Guideline page and document checklist for each pilot service
- Submit with document upload and a server-side completeness check
- Configurable Verify → Approve routing, with return for correction
- Remote approve, reject or return on a phone
- Status timeline and notifications for the applicant and the next actor
- Append-only audit trail; dashboard (volume, TAT per stage, returns, amounts)
- A documented API for every core resource; a mock HRMIS API serving synthetic personnel
- Three claims and allowances, in build order: (a) medical expenses claim (Borang 1/09 and 2/09), with overseas treatment (Borang 3/09) as a pre-approval MMEA supports and hands over to JPA, (b2) warm clothing allowance, (b1) ceremonial attire allowance. Narrowed from five services on 9 Dec 2026 (PILOT-REFERENCE §4, decisions 1, 2, 17)

Out (not in version 1), with the reason:
- Live HRMIS, iGFMAS or other central-system integration, because it needs JPA, JANM and MMEA ICT approval; revisit with pilot evidence and an agreement in place. Build the interface only, against the mock.
- Making payments, because Finance pays through existing systems; eHARMONY records the "paid" status only.
- (c) Sick leave, (d) resignation and (e) pension file handover, deferred, not rejected: the capstone has to deliver a working, measured pilot by January 2027, and there is time to build and measure three services well, not five. Revisit after one measured pilot cycle: each can be added as configuration on the same engine (rules, checklist, route and a "hand over" end step), with no new system. Even then, pension decisions and awards stay with JPA (Pension Act 1980), the record of termination stays in HRMIS, and routine sick leave stays in the HRMIS leave module.
- Coat allowance, because no governing guideline has been found; revisit when the source circular is found.
- Legally binding digital signature, because acceptance by JPA, JANM and audit is unconfirmed; revisit after that ruling. The in-system approval plus its audit record is the MVP mechanism.
- A native mobile app, because the web app works on phones; revisit if field units need offline use.
- The other 65+ HR services, because the pilot must prove the model first; revisit after one measured pilot cycle.
- Real personnel, medical or salary data, because ICT security and data-governance approval is pending; revisit when approved.
- Personnel master data (posts, grades, service records), because HRMIS is the System of Record. Never.

## Functionality (user stories)
- As an applicant, I can read a service's rules and checklist before I start, so that my first submission is complete.
- As an applicant, I can submit with photos or PDFs from my phone, so that I don't have to travel to the HR office.
- As an applicant, I can see my application's status and who holds it now, so that I never have to ask "where is my claim?".
- As an HR verifier, I can return an application with a reason, so that the applicant fixes it instead of starting over.
- As an approving officer, I can approve, reject or return from my phone, so that applications don't wait for me to be at my desk.
- As a Finance officer, I can see approved claims and mark them paid, so that the applicant's timeline is complete.
- As HR management, I can see volume, TAT per stage and amounts by service and responsibility centre, so that I can find bottlenecks and plan the budget.
- As an auditor, I can see every action on an application (who, role, when, what), so that each decision can be traced.
- As a system admin, I can change a service's checklist, approver chain or rules without a code release, so that circular changes (such as JPA's 6 Aug 2024 letter) apply the same day.

## Data, money and people
We store: applications, uploaded documents, service rules (checklists, approver chains, eligibility), workflow steps, audit events, notifications, and a read-only personnel reference copied from the (mock) HRMIS.
Money: we record claimed and approved amounts, in whole sen, and the "paid" status. We never pay out.
Personal data: names, service numbers, postings, claim details and **medical documents**. Applicants see only their own applications. Verifiers and approvers see only applications routed to them. Medical documents are shown only to roles that need them for that service. Dashboards show totals, never named medical detail.

## Rules that must never break
- No one verifies or approves their own application.
- Only the role mapped to a service step can act on that step.
- Audit events are never edited or deleted.
- An application never skips a step in its service's route.
- Amounts are whole sen; an approved amount never exceeds the configured entitlement.
- eHARMONY never writes to HRMIS or any other external system in version 1.
- Synthetic data only, in every environment, until approval.

## Done means
On a phone, as an applicant: submit a medical claim with a PDF and see "Submitted". As the verifier: return it with a reason. As the applicant: fix and resubmit. As the approver, on a phone: approve. As Finance: mark it paid. As the applicant: see "Paid" with a dated timeline of every step. As a second applicant: try to open the first applicant's claim and be refused. As management: see that claim's TAT per stage on the dashboard. As the auditor: see every one of those actions in the audit trail.
