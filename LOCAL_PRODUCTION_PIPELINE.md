# Local production pipeline (phase 1)

## Start on Windows
Open the existing shared workspace launcher `OPEN STUDIO.cmd`. The local-only service listens on 127.0.0.1:3188 and uses the Studio's private admin login. Keep DRY_RUN_MODE=true for local and preview use. The user owns the first-run passcode; it is not in source. Use a shared Python/Manim/FFmpeg toolchain. By default the worker expects the sibling Manim Creator Toolkit directory two levels above Dashboard; STUDIO_PYTHON can point to another verified Python environment. FFmpeg is resolved from the toolchain bin folder or PATH. Build with npm ci and npm run build; run via NODE_ENV=production and npx tsx server.ts.

## Four-step workflow
1. Content intake: manual title/lines/caption/hashtags/theme/duration; optional PNG/JPEG and user-supplied audio. CSV template/import, Excel and Google Sheets export as CSV. Every item remains in intake until explicitly approved.
2. Production queue: approved items only; one local Manim job at a time; durable SQLite state, capacity limits and optional automatic refill. Interrupted jobs return to queue on server restart. No network-based generation in phase 1.
3. Final approval: rendered MP4 preview; read caption, approve or return for revision. Every generated post is initially in review. No live publishing.
4. Publishing board: approved ready items and separately planned slots. Local planner uses per-profile target, low-water threshold, posting times in Pakistan time and oldest approved first. An optional local auto-plan refills proposed slots only. No external publication is performed by the planner.

Tests: scripts/test-pipeline.ps1 launches an isolated local database/server, imports three examples, rejects render before approval, renders three actual MP4s, verifies media URLs, approves one and plans only that one. Demo seeding intentionally uses the test output and inserts local sample reviews only.

## Current boundaries / follow-up
- Existing app supports multiple brand profiles. Each has independent pipeline settings and inventory. Multiple publishing destinations per single content item require a fan-out table with independent destination approvals/slots and idempotency keys.
- Current worker online state indicates this local toolchain availability, NOT remote heartbeat. Hosted dashboard is not deployed. Proposed online topology: authenticated Vercel UI/API, durable database and private asset storage, outbound PC worker polling with scoped client credentials, heartbeat/last-seen, leases/idempotency, checkpointed retry. No exposed Office-PC listener. Online access needs protected media URLs and production-safe auth; the local-only media route is not suitable for public deployment.
- Existing direct Meta publishing remains dry-run locked. Buffer connector and actual external scheduling integration are not implemented in this branch. Keep planned vs scheduled vs published distinctly represented, and reconcile external statuses before claiming publication.
- Current local UI supports Manim renderer and three theme presets; per-profile uploaded logos, tool selection (Blender/Remotion), auto asset generation, editing an imported content record and native Google Sheets sync are follow-ups. Audio is silent unless user supplies audio. A provider like ElevenLabs needs separately configured access and terms.
- Queue targets currently share one numeric target and low-water percentage across both buffers; separate configurable targets and thresholds can extend the settings model. Automatic local render resumes after the user starts the service; OS startup automation and remote liveness still need verification.
- No secrets, databases, private media, or job manifests are included in this Git branch.

