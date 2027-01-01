# Agent instructions

Before modifying this repository, read README.md, INSTALL.md, docs/PROJECT_MEMORY.md and the relevant workflow/security docs.

- Treat the current real code and test evidence as authoritative; older plans may be stale.
- Work in isolated branches/worktrees and scratch databases. Coordinate concurrent work; never overwrite another agent's uncommitted changes.
- Never read or expose actual secret values unless strictly necessary for an authorized task; never place them, real post/media data, DBs or machine-specific paths in commits.
- Preserve dry-run hard lock, content-bound approvals, explicit live authorization, exact verified destination, atomic publish claims, uncertain-outcome reconciliation, and delete protection.
- Never publish, deploy, merge the default branch, change live configuration or restart a running instance on the basis of a test. These require separate authorization and verified backup/cutover checks.
- Prefer existing architecture and renderer. Do not fake progress, metrics or supported adapters. Provide accessible responsive UI and real preview.
- Run the relevant documented tests, record actual results and unresolved limitations, and update docs/PROJECT_MEMORY.md when decisions change. Keep the handoff concise and non-sensitive.
