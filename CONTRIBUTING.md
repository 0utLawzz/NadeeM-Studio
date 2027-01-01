# Contributing

Please start with [project memory](docs/PROJECT_MEMORY.md), [installation](INSTALL.md), and [security](SECURITY.md).

- Discuss the requirement and work on a separate branch or worktree; do not overwrite shared local files or merge the default branch without maintainer review.
- Keep each change narrowly scoped; describe test results, limitations and migration/rollback considerations in a pull request.
- Preserve the same four stages, existing approval, demo-exclusion, duplicate-prevention, delete-protection and hard dry-run checks.
- Use synthetic data and a scratch database. Never publish externally during tests, include private media, change real environment variables, or disclose credentials.
- Run TypeScript, production build, backend, schema, route, concurrency and backup tests; run the renderer integration for production changes.
- For UI changes verify keyboard use, readable light/dark contrast, mobile layouts and actual workflow. Do not invent analytics or render percentages.
- Update project memory and relevant documentation when a decision or implementation milestone changes.
- Contributions are subject to maintainer review. No open-source license has been selected; discuss permission with the maintainer before distributing or reusing code.

Use the issue and PR templates for non-sensitive reports. Security concerns must be reported privately.
