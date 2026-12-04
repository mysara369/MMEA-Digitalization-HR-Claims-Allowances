# Source summary: warm clothing allowance (b2)

4 Dec 2026 · For ticket 15 (b2 by configuration). Public sources only. MMEA's internal process documents are cited by reference and not copied here, because this repository is public.

## Sources

| Document | Kind | Where |
|---|---|---|
| Pekeliling Perbendaharaan WP1.4, *Kadar dan syarat tuntutan elaun, kemudahan dan bayaran kepada pegawai perkhidmatan awam kerana menjalankan tugas rasmi*, in force 1 Jan 2024, para 6.7 | Public (Treasury) | `public/guidelines/pekeliling-perbendaharaan-wp-1-4-2024.pdf`; guideline row ready in `WARM_CLOTHING_GUIDELINES` (`src/db/seed-guidelines.ts`) |
| BSM-CP-PK-2026/19 (process), BSM-CP-SS-2026/19 (checklist), BSM-CP-CA-2026/19 (flowchart), BSM-CP-BO-2024/09 (application form) | MMEA internal | Not in the repo. Cite in `circular_ref`; upload to private storage after ticket 6 if HR wants them on the page |

## What WP1.4 para 6.7 says

- **Who:** an officer required to serve or attend a course **abroad in a temperate or cold country or area**. Officers already posted abroad are excluded (separate instructions).
- **Temperate or cold:** north of the Tropic of Cancer or south of the Tropic of Capricorn.
- **Rate:** **RM 1,500** (150,000 sen), **once in three years**.
- **When to claim:** before leaving, or at the latest **three months after returning**.
- **Approval:** the Controlling Officer (Pegawai Pengawal) may approve. The approval must be **recorded in the officer's service book**.

## What this means for the rule version (ticket 15)

| Rule | Configuration | Note |
|---|---|---|
| Entitlement | `entitlementCapSen: 150000` | A flat rate, not a cap. The amount claimed should equal the rate |
| Once in three years | Needs the officer's last approval date | eHARMONY only knows claims made in eHARMONY. The full history is in the service book (HRMIS). Until the adapter can read it, the verifier confirms it (the internal form already asks HR to state this) |
| Claim window | Return date + 3 months | A submit-time check against the duty dates on the form |
| Destination | North of the Tropic of Cancer or south of Capricorn | Verifier checks against the overseas travel approval. A country list would be configuration, not code |
| Route | HR checks → recommendation to the KP → KP approves → HR prepares Kew.8 and records the approval in the service book | Summarised from the internal process. The approver label (KP) depends on decision 5 |

## Conflicts to resolve

1. **Last step.** The internal process ends with HR preparing a Kew.8 (a pay-change form) and recording the approval in the service book. It does not end with a Finance payment. ARCHITECTURE §6 says claims finish with Finance `mark_paid` ("Paid"). For b2, the last step may need to be an HR `hand_over` that writes an `integration_outbox` record for HRMIS or payroll (§2.3). This is ARCHITECTURE §9 item 18.
2. **Reference numbers.** PILOT-REFERENCE §1 lists b2 as "PK-2024/19" with form "BSM-CP-BO-2026/19". The uploaded documents are BSM-CP-PK-2026/19 and BSM-CP-BO-**2024/09**, and the checklist is headed BSM-CP-SS-**2024**/19. Confirm the current numbers with BSM.
3. **Who approves.** WP1.4 lets the Controlling Officer approve. The internal process sends it to the KP. Confirm that the KP holds this approval power (in writing) for MMEA.
4. **Bank details.** The internal checklist asks for a bank document showing the officer's name, IC number and account number. Bank details belong to payroll (HRMIS). eHARMONY should not collect them again: a digital redesign opportunity (control tag `digital_redesign_opportunity`). In the pilot, synthetic data only.
5. **WP1.4 scope.** WP1.4 excludes the armed forces and police. MMEA is neither, so it applies, but HR should confirm that no MMEA-specific instruction overrides it.
