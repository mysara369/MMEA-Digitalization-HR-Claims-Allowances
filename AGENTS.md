# House rules for eHARMONY
(Claude Code: CLAUDE.md should contain one line: "Read AGENTS.md".)

- Read BRIEF.md first. Anything listed as Out stays out. Detail is in PILOT-REFERENCE.md.
- Discuss the approach and wait for my OK before writing code. Build one ticket at a time, on its own branch.
- HRMIS is the System of Record. Never store personnel master data beyond the read-only reference, and never write to an external system.
- Synthetic data only. Never add real names, service numbers, medical or salary data, in code, seeds, tests or screenshots.
- Money is whole sen (an integer), never a floating-point number.
- Service rules (checklists, approver chains, eligibility, SLAs) live in database config, not in code.
- All database and file access is on the server, with a role check and an ownership or assignment check. Medical documents need the role the service allows.
- The audit log is append-only: no update or delete on audit events, ever.
- Validate every input on the server (Zod). Amounts and entitlements come from the database, never the browser.
- Never put a secret in code, Git, a chat or a VITE_ variable.
- You get development credentials only. Never run a migration, delete or deploy on production. Propose; I approve.
- Before any delete, overwrite, reset, migration or bulk edit, tell me: what changes, what could be lost, how to undo it, and how you'll try it on a copy first.
- Every ticket meets the definition of done in PILOT-REFERENCE §6 before merge, including review by a different model.
- One idea per commit; the message says why. Explain each change in plain English before committing.
