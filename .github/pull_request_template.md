## Ticket
Closes #
ARCHITECTURE sections built:

## What changed and why (plain English)

## Alignment (ARCHITECTURE "Source of truth and alignment rule")
- [ ] This PR builds only what its ticket and the named sections say
- [ ] If it needed something ARCHITECTURE.md doesn't say, ARCHITECTURE.md is updated here
- [ ] If it changes scope, `docs/TRACEABILITY.md` and the affected doc (BRIEF, PILOT-REFERENCE, mockups) are updated here
- [ ] Test names in `docs/TRACEABILITY.md` replaced with real test file paths for this ticket

## Definition of done (PILOT-REFERENCE §6)
- [ ] Seen working in the browser (on a phone for applicant and approver screens)
- [ ] Tests: main path, and at least one failure path including a refused cross-user access
- [ ] Inputs validated on the server (Zod); private data has a role and ownership check
- [ ] Helpful error messages; no personal or medical data in logs
- [ ] No secrets in code or the browser; synthetic data only
- [ ] Every state change writes an audit event
- [ ] Reviewed by a different model; every finding fixed or answered
