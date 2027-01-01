# Local Studio completion checkpoint (2027-01-01)

This branch extends the existing Phase A schema. It is a **local** Studio, not a deployed cloud dashboard.

- Production steps 1–3 stay local with intake approval, real Manim rendering, actual MP4 preview, final approval.
- Step 4 has separate destination accounts, editable quotas and PKT slot times, pause/resume, account-specific captions, approvals, draft creation, and local FIFO calendar.
- An approved reel is bound to its actual MP4 bytes before account drafts are made. Account edits invalidate that account only, returning the reel invalidates unpublished destination approvals; no legacy duplicate sending via the old publisher.
- Existing profiles retain official OAuth or verified manual Facebook Page token connection. Direct Meta publishing uses the credential for the exact verified Page ID, dry-run checks, explicit consent and atomic claim. Uncertain results require a manual platform check before retry. No account timer sends externally.
- Manual destinations never send. Direct YouTube OAuth and resumable upload are implemented, tested against mocks and intentionally not live-authorized. Buffer remains setup-only. Cross-brand posting is refused by the current UI and service rather than silently granting permission.
- Preview requires an authenticated media session (HttpOnly cookie or bearer). Reloading after a server restart requires sign-in.
- Local publishing plan is NOT Facebook or YouTube native scheduling. The actual live action is explicitly manual; do not interpret a calendar slot as published.
- Hosted Postgres, authenticated durable online queue and remote PC worker heartbeat are pending. Do not deploy this SQLite implementation on Vercel.
- Windows: use existing verified shared Manim toolkit. For a clean install when the SQLite package's bundled prebuild is available, npm ci --ignore-scripts may avoid needing the C++ SDK; verify native sqlite and Vite immediately. This workaround was not independently reinstalled here, the existing exact local dependencies were used.
- QA commands: npm run lint, npm run build, npx tsx scripts/test-backend.ts, npm run test:phase-a, npm run test:routes, npm run test:concurrency, npm run test:backup, npm run test:youtube. Real renderer QA: set STUDIO_PYTHON to shared toolkit .venv/Scripts/python.exe and run npm run test:destinations (isolated temporary data, no public posts).

Verified Windows result: 13 backend, 32 Phase A, 16 legacy routes, 3 concurrency, 11 backup, 19 multi-account integration checks. Actual 8-second Windows Manim MP4 (220,082 bytes) rendered and was previewed; browser desktop 1440px/mobile 390px passed, no JS errors or horizontal overflow. Anonymous media returned HTTP 401. No live Meta connection or public posting was used in QA.

## Render status
A navy-and-teal production panel shows the active title, an accessible indeterminate animation and elapsed seconds obtained from the render start timestamp. On completion or failure a dismissible status panel shows the measured duration, actual outcome, and a one-click route to Step 3 or the production error/retry queue. Completion time is persisted with the render attempt. No estimated percentage, ETA, browser permission or external notification is needed. Desktop/mobile success and failure flows were verified against an isolated synthetic renderer.

## Approved SaaS design integration
The approved compact layout is now implemented in the working React Studio. A navy sidebar, pastel/cream-to-lavender/mint hero, colored icon and metric accents, rounded stage board, genuine posting calendar and stage-count donut replace the old overview. The light/dark choice is stored as a non-secret local UI preference. Each task opens its real production stage; the Publishing Queue includes the actual account board. Overview data comes from authenticated pipeline and destination-board endpoints across selected brand profiles; failed reads and unavailable metrics are explicitly marked, not fabricated. Legacy records remain available and are labeled separately. No server routes, credentials, or database business rules changed.

Validation on Windows: TypeScript/build, 13 backend, 32 schema, 20 route, 3 concurrency, 11 backup and 19 destination integration checks passed (98). Real Manim render took 11 seconds in isolated test. Browser QA used a verified restore of captured actual data with credentials cleared only in scratch. Both themes, persistence across reload, task/step and account-board navigation, composer, real MP4 thumbnails, mobile drawer/no horizontal overflow and legacy filter contrast verified. Dark main card text contrast 13.54:1. No external posting; any external asset requests intercepted.

## 2027-01-01 Frosted workspace refinement

The reference-inspired redesign uses a centered rounded, softly colored gradient workspace with translucent cards, compact segmented navigation, dark/equivalent light controls, four-column desktop Kanban and functional List/Board/Calendar modes. The drawer retains all original navigation, including diagnostics and sign-out. Existing production and publishing actions and server data remain unchanged. Browser QA verified both themes, persisted preference, all three board modes, review navigation, publishing board, composer, mobile drawer and no horizontal overflow. No outbound publishing or real credentials used in QA.
