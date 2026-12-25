# Data dictionary: eHARMONY field → HRMIS field

Version 0.1 · ticket 2 · ARCHITECTURE §2.1, §2.5

HRMIS is the System of Record. eHARMONY keeps only the read-only `personnel_ref` copy below and reads dependants on demand. This table is the contract a real HRMIS adapter must meet: it maps each HRMIS field onto the `PersonnelSource` types in `src/adapters/personnel/personnel-source.ts`, and nothing in the domain code changes.

**The HRMIS column is a placeholder.** The real HRMIS 2.0 field names, formats and access route (API, file extract or JPA-managed interface) are not confirmed. Fill it in with JPA and MMEA ICT before any real adapter is built (ARCHITECTURE §9 item 14). Until then the mock API uses the eHARMONY names.

## Personnel (`personnel_ref`, copied on refresh)

| eHARMONY (`PersonnelSource`) | `personnel_ref` column | Mock HRMIS API field | HRMIS field (to confirm) | Notes |
|---|---|---|---|---|
| `serviceNo` | `service_no` (PK) | `serviceNo` | Service number (No. Perkhidmatan) | Pilot guard: must start `SYN-` (constraint `personnel_ref_synthetic_only`) |
| `fullName` | `full_name` | `fullName` | Name as in service record | Shown on forms read-only; never edited in eHARMONY |
| `rcCode` | `rc_id` → `responsibility_centres.code` | `rcCode` | Place of duty / PTJ code | Real RC codes replace the 34 placeholders when MMEA HR confirms the list. A refresh fails if HRMIS sends an RC eHARMONY doesn't know |
| `grade` | `grade` | `grade` | Service grade (Gred) | Nullable |
| `post` | `post` | `post` | Post / appointment (Jawatan) | Nullable |
| (adapter's `sourceName`) | `source` | n/a | n/a | `mock-hrmis` in the pilot |
| (refresh time) | `synced_at` | n/a | n/a | Set on every refresh |

Not copied, on purpose: IC number, date of birth, address, salary, bank details, medical history, service history. If a service needs one of these later, add it to this table and to ARCHITECTURE §2.1 first, in the same PR.

## Dependants (read on demand, never stored)

| eHARMONY (`Dependant`) | Mock HRMIS API field | HRMIS field (to confirm) | Notes |
|---|---|---|---|
| `dependantId` | `dependantId` | Family record ID | Synthetic in the pilot: `SYN-D-…` |
| `fullName` | `fullName` | Family member name | The application keeps the patient's name as submitted (ticket 6) |
| `relationship` | `relationship` (`spouse`, `child`) | Relationship code | Map HRMIS codes onto this list. Eligibility rules (for example a child's age limit) are service rules in the database, not adapter logic; if they need a date of birth, add the field here first |

## Payment record (`integration_outbox`, `record_type` = `claim_paid`)

Written once when Finance marks a claim paid (ticket 9), target `hrmis`. A person exports it (ticket 13); nothing is sent. Shape: `claimPaidPayload` in `src/server/payment.ts`. No names, form answers or documents.

| Payload field | HRMIS field (to confirm) | Notes |
|---|---|---|
| `applicationId` | none | eHARMONY's own id, for tracing back |
| `serviceNo` | Service number (No. Perkhidmatan) | |
| `rcCode` | Place of duty / PTJ code | At the time of the claim |
| `serviceCode`, `ruleVersion`, `circularRef` | Claim type and governing rule | The rule version the claim was decided under |
| `claimedSen`, `paidSen` | Amounts | Whole sen; `paidSen` is the approved amount |
| `approvedOn`, `paidOn` | Approval and payment dates | Malaysian dates, `YYYY-MM-DD` |
| `paymentReference` | Payment reference | Typed by Finance from its own system. MMEA Finance to confirm which number |

## Mock HRMIS API (`/mock-hrmis/v1`)

| Request | Response |
|---|---|
| `GET /personnel/{serviceNo}` | Personnel record, or 404 |
| `GET /personnel/{serviceNo}/dependants` | `{ serviceNo, items: Dependant[] }`, or 404 if the officer is unknown |
| `GET /rcs/{rcCode}/personnel?page=1&pageSize=200` | `{ rcCode, total, page, nextPage, items }`, or 404 if the RC is unknown. `pageSize` at most 200 |
| Any other method | 405, `Allow: GET` |

Auth: `Authorization: Bearer <HRMIS_API_KEY>`. 401 on a wrong key; 503 on Vercel if no key is configured.
