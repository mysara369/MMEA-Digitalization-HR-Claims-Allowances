# Finance print documents: Kew.8 (design for ticket 17)

Version 0.1 · 9 Dec 2026 · Owner: Aisya Maisarah, MMEA HR · Status: **approved by Camai 9 Dec 2026; built in ticket 17, except appending the uploaded files (§7)**
Builds on: ARCHITECTURE §2.3 (outbound designed, not wired), §3 (Application review), §4, §5, §6. Sources for the services: `docs/sources/warm-clothing.md`, `docs/sources/ceremonial-attire.md`.

## 1. Why

JANM's current rules still expect a **Kew.8** (*Penyata Perubahan Mengenai Pendapatan Seseorang Pegawai*, Kew. B.-P.a. 16/6) for a change in an officer's emoluments, so Finance can't act on an eHARMONY approval alone. MMEA's own processes say the same for the allowances: for warm clothing (BSM-CP-PK-2026/19) and ceremonial attire (BSM-CP-PK-2026/18), PSM *prepares the Kew.8* after the KP approves, and records it in the service book.

So eHARMONY prints the Kew.8 for HR, pre-filled from the verified and approved application, instead of HR re-typing it. This is a **transitional paper bridge** while the circular stands:

- HRMIS stays the System of Record. eHARMONY doesn't store salary or pay numbers, and doesn't write to HRMIS or iGFMAS.
- The printed Kew.8 is signed and stamped by the Ketua Jabatan by hand. eHARMONY's approval is not claimed as a legal signature (BRIEF Out; decision 11).
- When JANM accepts the approval record (or an HRMIS e-Kew.8) instead, the template is switched off in the rule version. No code changes.

## 2. Which services need it

| Service | Kew.8? | Source | What Finance gets |
|---|---|---|---|
| (b2) Warm clothing allowance | **Yes** | BSM-CP-PK-2026/19 step 5: "PSM prepares the Kew.8" | Kew.8 (this design) |
| (b1) Ceremonial attire | **Yes** | BSM-CP-PK-2026/18 step 3: "PSM prepares and submits the Kew.8" | Kew.8 (this design) |
| (a) Medical claim (1/09, 2/09) | **Yes** (decided by Camai, 9 Dec 2026) | MMEA practice: Finance pays on a Kew.8 together with the officer's forms and supporting documents. BSM-CP-PK-2026/20 step 5 ("PSM sends the approval to the PTJ finance manager for payment") doesn't name the Kew.8, so cite the JANM requirement in `circular_ref` (Q6) | **Finance pack** (§4a): Kew.8 + the submitted Borang 1/09 or 2/09 + the receipts and other supporting documents Finance may see |
| (a-overseas) Borang 3/09 | No | Ends at hand-over to JPA | Nothing to Finance |

All three paid services (a, b2, b1) print a Kew.8. b2 and b1 send the Kew.8 alone; (a) sends it as the cover of a Finance pack.

**Medical privacy in the pack.** Ticket 9 already says Finance sees amounts and receipts but not medical reports. The pack therefore includes only the documents whose sensitivity the pinned rule version lets Finance open. Receipts, the claim form and the approval go in; a clinical or specialist report (sensitivity `medical`) stays out unless a rule version says Finance may open it. If Finance in fact needs the clinical report to pay (Q1), that's a rule-version change, not code, and needs HR and audit to agree because it widens who sees medical data.

## 3. Field mapping: Kew. B.-P.a. 16/6, front page

Source key: **Claim** = the verified application in eHARMONY. **Ref** = the read-only `personnel_ref` copy from HRMIS. **Config** = database configuration (RC or service settings), never code. **HRMIS-only** = data eHARMONY must not store (ARCHITECTURE §2.1, `docs/data-dictionary.md`). **Hand** = written on paper after printing.

### Header

| Kew.8 field | Source | eHARMONY field | Notes |
|---|---|---|---|
| Alamat Negeri / Bandaran/Negeri | Config | `responsibility_centres` → new `finance_office` setting | Per RC (state base or HQ). Synthetic placeholder in the pilot |
| Alamat Perbendaharaan | Config | `finance_office.treasury_address` | The paying office (JANM state / AO) for the RC's PTJ |
| Kementerian/Jabatan | Config | Agency setting | "Kementerian Dalam Negeri / Agensi Penguatkuasaan Maritim Malaysia" |
| Caw. Perenc. Perkhidmatan Awam / J.P. Pencen line | Fixed form text | n/a | Printed as on the form |

### Officer

| Kew.8 field | Source | eHARMONY field | Notes |
|---|---|---|---|
| Nama Pegawai | Ref | `personnel_ref.full_name` | Read at print time from the copy (refreshed from HRMIS) |
| Jawatan | Ref | `personnel_ref.post` (+ `grade`) | e.g. "Pegawai Penguatkuasa Maritim, Gred …" |
| Nombor Gaji Berkhidmatan | **HRMIS-only** | none | Not in `personnel_ref` on purpose. **Pilot: printed as an empty box marked "Isi dari HRMIS"**. Later option (needs ICT approval): read on demand through `PersonnelSource` at print time, never stored (see §6) |

### Change table (one row per approved allowance)

| Kew.8 column | Source | eHARMONY field | Notes |
|---|---|---|---|
| Butir-butir Perubahan | Config + Claim | Rule version `finance_documents[].change_label`, e.g. "Elaun-elaun: Bantuan Pakaian Panas (bayaran sekali)" or "Bayaran balik perubatan (Borang 2/09)" | Allowances fall under **Elaun-elaun → "Semua jenis elaun"** in the form's Panduan. The medical wording is for PSM to confirm (Q2). Label comes from the rule version so a circular change needs no code. Never the diagnosis, treatment or patient's condition |
| Tarikh | Claim | Approval date: `workflow_events.created_at` of the `approve` event (Malaysian date) | Or the effective date the KP's approval states, if different (Q3) |
| Gaji Bulanan | **HRMIS-only** | none | Basic pay is not stored. Left for hand entry or "—" for a one-off allowance (Q2) |
| Catatan | Claim | `applications.approved_sen` formatted as RM, plus the eHARMONY reference | e.g. "Bayaran sekali RM1,000.00. Rujukan eHARMONY: APP-…" Amount always from `approved_sen`, never the claimed amount |
| No. Surat Kebenaran | Claim + Hand | eHARMONY reference, plus the KP approval minute number if HR records it at approval | The in-system approval is the authority; the minute number is optional text on the `approve` event's comment until a field is agreed |

### Footer

| Kew.8 field | Source | Notes |
|---|---|---|
| Tarikh (print date) | System | Date of printing, Malaysian time |
| Disemak oleh (added block, not on the paper form) | System | The HR verifier's **electronic attestation** (§5a): name, role, date and time of the `verify` event, eHARMONY reference and the audit hash |
| Tandatangan Ketua Jabatan, Cop Rasmi Jabatan | **Hand** | Left blank. Wet signature and stamp |
| Footer line (not on the paper form) | System | "Dijana oleh eHARMONY · APP-… · templat kew8 v1 · dokumen bukan untuk pindaan". Lets Finance trace the print back to the audit record |

### Inner page ("Penyata Mengenai Pelantikan, Perkhidmatan dan Gaji", Seksyen A–C)

Not mapped yet. The image received is too small to read the fields, and the inner page appears to cover appointment, confirmation and pension status, which belong to HRMIS and aren't changed by an allowance. **Proposed: front page only for b2 and b1**, unless PSM confirms the inner page is also filled for allowances (Q4). If it is, a clear scan of a blank inner page is needed to map it.

## 4. A generic mechanism, not a Kew.8 feature

So other documents Finance needs on paper can reuse it:

1. **`document_templates` table (versioned like rules).** `code` (`kew8`), `version`, `title`, `form_ref` ("Kew. B.-P.a. 16/6"), the page layout (field positions on the page) and a field map from template fields to *allowed sources*: `claim.*`, `ref.*`, `config.*`, `event.*`, `system.*`, `hand` (blank box). A published template version is frozen, as rule versions are. Sources are a fixed allow-list in code, so a template can't pull medical documents, dependant data or anything outside the list.
2. **The rule version decides which documents a service produces.** New field on `service_rule_versions`: `finance_documents: [{ template: 'kew8', fromStatus: 'sent_to_finance', roles: ['verifier', 'finance'], changeLabel: '…', attach: [] }]`. (a) gets one from rule version 2 (`MEDICAL_RULES_V2`, `src/db/seed-finance-documents.ts`); b2 and b1 get one each in ticket 15 (`kew8Allowance()`). The entry on the application's **pinned** version applies, so a claim submitted under version 1 has no Kew.8. Turning the Kew.8 off when JANM changes the rule is a new rule version.
3. **Rendering on the server, on demand.** `GET /api/v1/applications/{id}/finance-documents/{templateCode}` (returns `application/pdf`). Role and scope check (§3), ownership/assignment check, status check (`from_status` or later), then the PDF is drawn from the pinned rule version, the template version and the data. Library: `pdf-lib` (pure TypeScript, no headless browser, runs on Vercel and on premise). The applicant can't print it; medical sensitivity never applies because only the listed sources are readable.
4. **The PDF isn't stored.** It's rebuilt from frozen data (pinned rule version, frozen template version, append-only events, `approved_sen`), so the same inputs give the same bytes (a test checks this). Each print has its own print id and time on the page, so each print has its own hash. That's why this design **doesn't depend on ticket 6's storage choice**.

## 4a. Finance pack (medical claims)

For (a), "Print for Finance" gives **one PDF**: the Kew.8 first, then the officer's submitted Borang 1/09 or 2/09 and the supporting documents, in checklist order. The rule version's `finance_documents` entry says which checklist items to append (`attach: ['claim_form', 'receipts', …]`); the renderer also drops any item whose sensitivity Finance can't open, so a wrong setting can't leak a medical report.

- Uploaded PDFs are appended page by page; photos (JPG/PNG) are placed one per page. The files are read through ticket 6's storage adapter on the server; nothing new is stored.
- The pack is a print, not a copy of record: the originals stay in private storage, and the pack's hash and the list of document ids it included go in the audit event.
- This makes ticket 17 depend on ticket 6 being built (it reads uploaded files) but **not on which storage provider ticket 6 chooses**.

## 5. Audit trail

Every generation is an audit event, written before the PDF is returned:

- New `workflow_action` value **`generate_document`**: `from_status` = `to_status` (it's not a transition, so the engine and TAT views ignore it), actor, role, channel, timestamp.
- New nullable column on `workflow_events`, **`document_ref`**: `kew8@v1 print:<id> sha256:<hash> docs:<ids>`, the template and its version, the print id printed in the page footer, a hash of the PDF bytes, and for a Finance pack the ids of the documents listed. If a paper Kew.8 is ever disputed, its footer print id finds the event: who printed it, when, from which template, and the file's hash.
- Database guards (`0004`): `document_ref` is required for `generate_document` and refused on any other action, and a print event can't change the status. The append-only trigger covers it like every other event.
- A reprint is a new event, so the auditor sees every print, by whom and when. No limit on reprints in the pilot; the trail shows them.
- Both changes are additive (one migration: `ALTER TYPE … ADD VALUE`, `ADD COLUMN`). The append-only trigger is unchanged.

## 5a. HR verifier's signature (decided: electronic attestation now, GPKI later)

Camai asked for a digital signature by the HR verifier. Three things shape it:

1. **The form's signatory is the Ketua Jabatan**, not the verifier ("Tandatangan Ketua Jabatan, Cop Rasmi Jabatan"). A verifier's mark can show who checked it, but it can't replace the Ketua Jabatan's signature unless JANM agrees.
2. **A legally recognised digital signature in government is GPKI** (Government Public Key Infrastructure, run by Jabatan Digital Negara, under the Digital Signature Act 1997). Each signer needs a GPKI certificate (token or soft cert) and the system needs ICT approval to integrate with it. BRIEF keeps "legally binding digital signature" Out until JPA, JANM and audit rule on it (decision 11).
3. **A scanned signature image** looks like a signature but anyone with the file can copy it. It isn't a digital signature and audit is likely to question it.

**Decided by Camai, 9 Dec 2026, for version 1:** an *electronic attestation* block, "Disemak dan disahkan oleh (eHARMONY)", printed from the verifier's `verify` event: name, role, RC, date and time, the eHARMONY reference and the `document_ref` hash, with the line "Pengesahan elektronik eHARMONY. Bukan tandatangan digital di bawah Akta Tandatangan Digital 1997." The Ketua Jabatan still signs and stamps by hand. This needs no new approval, is backed by the append-only audit trail, and is honest about what it is.

**Later, after decision 11:** the same template gets a GPKI signing step (the PDF is signed with the verifier's or Ketua Jabatan's GPKI certificate, and the signed PDF is stored, which then does depend on ticket 6's storage). The template mechanism doesn't change.

## 6. Where it fits, and what it changes

**Route for a, b2 and b1** (settles ARCHITECTURE §9 item 18): PTJ/PSM verify → CP verify → KP approve → **Sent to Finance** (HR prints the Kew.8, or the Finance pack for medical, gets it signed and sends it on) → Finance `mark_paid` → Paid. The service-book record goes to `integration_outbox` for HRMIS (ticket 13). So b2 and b1 keep `mark_paid` as the last step, and the Kew.8 is a print at the Finance step, not a separate hand-over step.

| Ticket | Change |
|---|---|
| **17 (new): Finance print documents (Kew.8)** | Builds §4 and §5 above. After ticket 9, before 13 |
| 6 Submit, uploads | **No change to scope.** The Kew.8 isn't stored, so the storage decision isn't blocked. The medical Finance pack reads uploaded files through ticket 6's storage adapter, so ticket 17 is built after 6 (it already is, after 9). Only if Finance or audit needs the *signed* Kew.8 kept in eHARMONY (Q5) does it become a document type uploaded at the Finance step, using ticket 6's private storage |
| 9 Finance marks paid | No code change. The Finance step's screen gets the "Print Kew.8" button from ticket 17 |
| 13 Handover export | Reuses ticket 17's PDF renderer for its PDF pack |
| 15 b2 and b1 by settings | Their rule versions include the `finance_documents` entry. Still settings only, once ticket 17 exists |
| 4 Medical rules | A new published rule version for (a) adds the `finance_documents` entry (Kew.8 + pack). Settings only, through `publishRuleVersion()` |

**HRMIS-only fields.** Pay number and monthly salary are exactly what the brief keeps out (no salary data; HRMIS owns it). In the pilot they print as marked blank boxes and HR copies them from HRMIS. Reading them on demand through the adapter at print time is possible later, but it adds salary to what eHARMONY reads, so it needs ICT and data-governance approval first and a row in `docs/data-dictionary.md`.

## 7. What is built, and what is left (9 Dec 2026)

Built in ticket 17:
- `document_templates` (frozen once published, `0005`), the Kew.8 template v1, the allow-listed sources, the `kew8-front-v1` drawing (pdf-lib), and synthetic paying offices per RC (`responsibility_centres.finance_office`).
- `GET /api/v1/applications/{id}/finance-documents/{templateCode}`, with the role, RC and service scope, self, status and pinned-rule checks, and the `generate_document` audit event.
- Medical rule version 2 with the Kew.8 and its Finance pack, published by `npm run db:seed` (not by `seed()`, so earlier tickets' tests keep version 1).
- The Finance pack's **enclosure page**: a list of the claim form and receipts going with the Kew.8 (label, upload date, pages, hash), filtered by what Finance may open.

Left, and why:
- **Appending the uploaded files themselves** to the medical pack. The files live in ticket 6's private storage, which isn't built yet. When it is, the renderer reads each listed document through ticket 6's storage adapter and appends its pages after the enclosure page. Nothing else changes: the rule, the filter and the audit event already cover it.
- **The "Print Kew.8" button.** The Application review screen comes with tickets 7–9; the button calls this route.
- **b2 and b1 entries.** Ticket 15 adds `kew8Allowance('Elaun-elaun: …')` to their rule versions.
- **TAT views (ticket 11)** must skip `generate_document` events.
- **Pilot data.** Camai runs `npm run db:migrate` and `npm run db:seed` on the pilot after merge (AGENTS.md: the agent doesn't migrate production).

## 8. Open questions for Camai (and PSM / PTJ finance)

- **Q1.** Medical claims (a): **answered 9 Dec 2026, a Kew.8 is needed, with the forms and supporting documents.** Still to confirm: does Finance need the clinical or specialist report, or only the claim form, receipts and approval?
- **Q2.** For a one-off allowance or a medical reimbursement, how does PSM fill "Butir-butir Perubahan" and "Gaji Bulanan" today: basic pay, the amount, or blank? A redacted or synthetic filled example would settle the layout.
- **Q3.** Which date goes under "Tarikh": the KP approval date or an effective date in the approval?
- **Q4.** Is the inner page (Seksyen A–C) filled for allowances? If yes, a clear scan of a blank one is needed.
- **Q5.** Does Finance or audit need the signed Kew.8 scanned back into eHARMONY? If yes, it uses ticket 6 storage.
- **Q7.** Signature: **electronic attestation chosen for version 1 (9 Dec 2026).** Still to ask JANM whether a GPKI-signed Kew.8 would replace the wet signature (feeds decision 11).
- **Q6.** The JANM circular number that requires the Kew.8, to cite in `form_ref` and `circular_ref`.
