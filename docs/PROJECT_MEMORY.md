# Project memory (maintainer and agent handoff)

Last verified development checkpoint: 2027-01-01, approved UI refinement 6956826 and direct YouTube adapter ede936f, integrated and verified on an isolated branch. This is version-controlled project knowledge, not a user-data store or an automated AI memory database. Keep it safe for public source review.

## Stable product decisions

- One shared dashboard and toolchain; add brand profiles rather than duplicate software. Per-brand identity and theme are configurable; publishing destinations remain separate and exact.
- Four stages: content intake/approval, production queue, playable final review/approval, destination publishing board. No skipping gates; content edits invalidate relevant approvals.
- Per-profile render stock and per-account publishing quota are independent. Default publishing target 14 per week, Karachi time slots, 25% or 10% low-water refill, FIFO, pause/resume. Do not exceed configured target.
- Production runs on a local PC using Python/Manim and FFmpeg. Visible status is measured elapsed time and actual outcome, not an invented percentage. Preview must play actual media.
- Dashboard uses compact pill-navigation/sidebar, colorful restrained accents and persistent light/dark modes. Real data only; distinguish unavailable metrics.
- External sending requires exact destination and explicit human authorization. Hard dry-run lock, duplicate protection, content hash, demo exclusion, and manual reconciliation after uncertain results cannot be bypassed.
- Keep source, secrets and operational data separate. Protect against destructive UI/API operations; backup/verify before upgrades. No real credentials or client information in Git.

## Current implementation and evidence

- Local SQLite app, Express/React, authenticated media and admin access. Real Windows UI and actual Manim render verified. 98 automated checks passed (13 backend, 32 schema, 20 routes, 3 concurrency, 11 backup, 19 destination integration); compiled TypeScript and production build passed.
- Multi-account per-brand fanout, independent account approvals and calendar planning. Direct Facebook adapter verified in a separate authorized live test; hard dry-run restored immediately afterward. In this document no real account or post identifiers are recorded.
- Direct YouTube is implemented on the same final-approved render/fanout pipeline: exact-channel OAuth, encrypted refresh credential, explicit YouTube title/privacy/category/kids/synthetic metadata, per-account approvals, resumable transfer, duplicate and uncertain-state protection, acknowledged result and status/statistics. Integrated local suite 116/116 passed (13 backend, 32 schema, 20 route, 3 concurrency, 11 backup, 19 actual-render destination, 18 YouTube mock with 37 mocked HTTPS requests); TypeScript/build passed. Real Google project configuration and explicit owner connection/upload verification are pending. Read [YouTube adapter](YOUTUBE_ADAPTER.md). Buffer remains setup-only; manual destination never transmits.
- Running local deployment must be updated only after backup, clean diff, verification, and maintainer approval. See [local completion](LOCAL_COMPLETION.md).

## Open roadmap

1. Complete authorized Google Cloud project setup, selected-channel OAuth and first real YouTube validation; complete and independently verify Buffer adapter. Preserve independent approval and consent gates.
2. Implement durable online dashboard storage/auth, remote local render-worker protocol, authenticated heartbeat/offline status and resumable jobs. Current SQLite and in-memory session model is not safe for Vercel.
3. Add optional direct Sheets integration; CSV exported from Sheets is supported now.
4. Validate multiple tenants and hosted data isolation, backup restore, accessibility, installation and commercial licensing before sale.
5. Real browser regression tests and CI coverage should grow with features.

## How to maintain this document

After each tested change, update only the relevant state, evidence, remaining risks, and next action. Include date, source revision or PR, exact test command/count and limitations; distinguish proposed from verified. Link detailed design or tests rather than duplicating long logs. Treat older docs as historical where they conflict with current code. Do not include raw secrets, account IDs, private paths, personal records, production media, private conversation text or unverified claims. Agents should read this on entry and use it as a handoff, not as permission to take external actions.
