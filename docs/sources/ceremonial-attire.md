# Source summary: ceremonial attire allowance (b1)

4 Dec 2026 · For ticket 15 and decision 4. This repository is public. It holds the public JPA circular, the reference numbers of the other sources, and the MMEA rates by rank, which Camai agreed can be public because they are published in circulars (9 Dec 2026). The internal process documents and the rest of the agency correspondence are kept in the project's private files.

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

## Rates by rank (MMEA, decided 9 Dec 2026)

Rates from APMM circular APMM.BEK.300-1/46/10 Jld.2 (03), 12 Oct 2023. The same rates apply in the Peninsula, Sabah and Sarawak. Each item can be claimed once in three years.

| Group | No.1 | Mess Kit | Bush Jacket | Evidence |
|---|---|---|---|---|
| Officers (Pegawai) | RM 3,500 for No.1 and Mess Kit together | (included) | RM 260 | No.1 and Mess Kit: claim form and receipt certified by the head of department, branch or section, plus the official invitation or duty order. Bush Jacket: claim form and certified receipt only |
| Warrant officers (Pegawai Waran) | RM 1,750 | On hold pending JPA | RM 260 | Same as officers |
| Other ranks (Laskar Kelas II to Bintara Kanan) | RM 1,000 | — | — | Claim form and certified receipt, plus the official invitation or duty order |

In whole sen for the rule version: 350000, 175000, 100000, 26000.

**Ranks by group.** Ranks and grades come from Pekeliling Perkhidmatan Bil. 5 Tahun 2024, Jadual 1: the SSPA regrading of the Penguat Kuasa Maritim schemes, effective 1 Dec 2024. Only the rank table is reproduced here. Grades are shown as SSM → SSPA.

| Group | Rank | Grade |
|---|---|---|
| Officers | Laksamana Maritim | VUT5 |
| | Laksamana Madya Maritim | VUT6 |
| | Laksamana Muda Maritim | VUT7 |
| | Laksamana Pertama Maritim | T24 → T14 |
| | Kepten Maritim | T22 → T13 |
| | Komander Maritim | T20 → T12 |
| | Leftenan Komander Maritim | T18 → T11 |
| | Leftenan Maritim | T16 → T10 |
| | Leftenan Madya Maritim | T14 → T9 |
| | Leftenan Muda Maritim | T13 → T8 |
| Warrant officers | Pegawai Waran I Maritim | T12 → T7 |
| | Pegawai Waran II Maritim | T10 → T6 |
| Other ranks | Bintara Kanan Maritim | T8 → T5 |
| | Bintara Muda Maritim | T5/6 → T4 |
| | Laskar Kanan Maritim | T4 → T3 |
| | Laskar Kelas I Maritim | T2 → T2 |
| | Laskar Kelas II Maritim | T1 → T1 |

**For ticket 15:**
- The same code means different ranks before and after 1 Dec 2024. For example, T8 is Bintara Kanan under SSM but Leftenan Muda under SSPA. So eligibility must key on the **rank**, or on the grade *with its scheme*, as read from HRMIS. A bare grade code is not enough.
- The HRMIS grade field format is still a placeholder (data dictionary; ARCHITECTURE §9 item 14).

## Open points for ticket 15

1. **Eligibility (decision 4): decided 9 Dec 2026.** Eligible ranks and rates follow **APMM circular APMM.BEK.300-1/46/10 Jld.2 (03) of 12 Oct 2023** (see "Rates by rank" below). Camai agreed the rates and ranks can be public, because they are published in circulars.
   - **Residual risk.** JPA's letter of 6 Aug 2024 reads differently. HR should keep a written basis for following the APMM circular, so an audit can see why.
2. **Several allowances in one service.** One form covers ceremonial dress, an MMEA-specific item, black tie, and attending a ceremony (officer and spouse). Each has its own rate and conditions. Today's rule version has a single `entitlementCapSen`. Ticket 15 must pick one of two options:
   - one service per allowance, or
   - a design change for per-type rates (ARCHITECTURE §5).
3. **Last step.** As with warm clothing, the internal process ends with a Kew.8 and a service-book record, not a Finance payment (ARCHITECTURE §9 item 18).
4. **Reference numbers.** PILOT-REFERENCE lists the form as "BSM-CP-BO-2026/18". The form uploaded is BSM-CP-BO-2024/10.
5. **Data HRMIS already holds.** The bank details and the three-year claim history are in HRMIS (payroll and the service book). Read them through the adapter rather than collecting them again.
