# Source summary: ceremonial attire allowance (b1)

4 Dec 2026 · For ticket 15 and decision 4. This repository is public, so it holds only facts from the public JPA circular and the reference numbers of the other sources. What the agency letters and MMEA's internal documents say is kept in the project's private files (decision, 9 Dec 2026).

## Sources

| Document | Kind | In the repo |
|---|---|---|
| MyPPSM *Kemudahan Pakaian Dalam Perkhidmatan Awam* v1.0 (2022), Ceraian SR.1.2.2, with amendments of 23 Mar 2023 and 14 Dec 2023 | Public (JPA) | `public/guidelines/myppsm-kemudahan-pakaian-v1-2022.pdf`; guideline row ready in `CEREMONIAL_ATTIRE_GUIDELINES` |
| Treasury letter, 18 Jun 2007 | Agency correspondence | Reference only |
| APMM circular, 30 Sep 2015 | Agency correspondence | Reference only |
| Arahan Ketua Pengarah APMM Bil. 8/2020 | MMEA internal | Reference only |
| APMM circular, 12 Oct 2023 | MMEA internal | Reference only |
| JPA letter to APMM, 6 Aug 2024 | Agency correspondence | Reference only |
| BSM-CP-PK-2026/18, BSM-CP-SS-2026/18, BSM-CP-CA-2026/18, form BSM-CP-BO-2024/10 | MMEA internal | Reference only |

## What MyPPSM SR.1.2.2 says

The service covers three allowances. Each is a reimbursement against a receipt.

| Allowance | Who | Rate (from 1 Jan 2023) |
|---|---|---|
| Bayaran Pakaian Istiadat (day and night ceremonial dress, mess kit) | Officers whose service has a ceremonial dress | RM 3,500 |
| Bantuan Bayaran Pakaian Black Tie | Officers required to wear ceremonial dress at official functions | RM 1,000 |
| Bayaran Pakaian Menghadiri Upacara Rasmi (national dress, dark lounge suit or batik) | Officers receiving a federal or state award; Grade 29 and above on Parliament or state assembly duty; the officer's spouse at an award ceremony | RM 650 (officer), RM 450 (spouse) |

**General conditions.**
- Each allowance can be claimed once every three years.
- A claim needs a receipt, plus the invitation or the duty order.
- Each use is recorded in the service book.

**Specific conditions.**
- Day and night dress can be claimed together or separately within the three years.
- An officer who has been paid for ceremonial dress can't claim the attending-a-ceremony allowance in the same three years.
- The three years run from the first claim.
- A spouse who is a civil servant claims through their own department.

## Open points for ticket 15

1. **Eligibility (decision 4): decided 9 Dec 2026.** The agency documents disagree on which ranks are eligible at MMEA. Camai decided that eligible ranks and rates follow **APMM circular APMM.BEK.300-1/46/10 Jld.2 (03) of 12 Oct 2023**. The ranks and rates by rank are kept in the private project files, and MMEA's rank table is still to come.
   - **Residual risk.** A later JPA letter (6 Aug 2024) reads differently. Before go-live, HR should keep a written basis for following the APMM circular, so an audit can see why.
   - **Public repo.** Ticket 15 will put the rates by rank into the b1 rule version. If that seed sits in this public repo, the rates become public. Either agree that's acceptable, or load b1's rule values from a private source (for example, through the rules admin, ticket 12) instead of the committed seed.
2. **Several allowances in one service.** One form covers ceremonial dress, an MMEA-specific item, black tie, and attending a ceremony (officer and spouse). Each has its own rate and conditions. Today's rule version has a single `entitlementCapSen`. Ticket 15 must pick one of two options:
   - one service per allowance, or
   - a design change for per-type rates (ARCHITECTURE §5).
3. **Last step.** As with warm clothing, the internal process ends with a Kew.8 and a service-book record, not a Finance payment (ARCHITECTURE §9 item 18).
4. **Reference numbers.** PILOT-REFERENCE lists the form as "BSM-CP-BO-2026/18". The form uploaded is BSM-CP-BO-2024/10.
5. **Data HRMIS already holds.** The bank details and the three-year claim history are in HRMIS (payroll and the service book). Read them through the adapter rather than collecting them again.
