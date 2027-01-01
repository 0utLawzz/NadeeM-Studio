# Security policy

This project is under active development; the local hardening branch is the current review target. Hosting and production SaaS isolation are not yet verified.

Report a suspected vulnerability privately using GitHub's Security tab and private vulnerability reporting if enabled, or a trusted existing maintainer contact. Do not open a public issue containing exploit details, tokens, databases, personal data or private media. Include affected revision, redacted reproduction steps, expected and observed behavior, and potential impact. Do not test against real customer accounts or third-party systems without authorization.

Keep .env, access tokens, encryption keys, private database/uploads, backup archives and private screenshots out of GitHub. If a secret is exposed, notify the maintainer, revoke/rotate the exposed credential and assess affected data; deleting a Git commit does not revoke a credential.

Dry-run lock, approval binding, exact destination verification, atomic publish claims, reconciliation and delete guards are mandatory. See [recovery guidance](docs/DELETE_PROTECTION.md). No response or remediation SLA is promised.
