# NadeeM Studio

Local-first, multi-brand social content production and publishing workspace. One dashboard manages script intake, approval, video rendering, final review, per-account planning and explicitly authorized publishing.

## Start here

- [Installation and operation](INSTALL.md)
- [Four-stage workflow](LOCAL_PRODUCTION_PIPELINE.md)
- [Current implementation and QA](docs/LOCAL_COMPLETION.md)
- [Project memory and handoff](docs/PROJECT_MEMORY.md)
- [Recovery and delete protection](docs/DELETE_PROTECTION.md)
- [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Code of conduct](CODE_OF_CONDUCT.md)

## What works

| Area | Current status |
|---|---|
| Content | Manual intake, CSV import (including Google Sheets exported as CSV), optional image/audio, per-brand themes |
| Production | Content-bound first approval, local Python/Manim and FFmpeg rendering, measured elapsed time, real MP4 previews |
| Review | Final approval or return with revision note, approval invalidation on edits |
| Publishing | Per-account captions, approvals, quotas, Karachi-time calendar, FIFO refill, pause/resume |
| Direct Facebook | Verified Page connection, explicit manual live consent, duplicate protection, uncertain-result reconciliation |
| Direct YouTube | Account-specific metadata and Google OAuth/resumable upload adapter implemented and mock-tested; real owner authorization required |
| Dashboard | Real stage counts, light/dark themes, responsive layout |
| Recovery | Verified SQLite/media backups, protected deletion, encrypted local environment recovery on Windows |

YouTube API adapter is implemented locally and mock-tested, not live-authorized. See [YouTube setup and verification](docs/YOUTUBE_ADAPTER.md). Buffer is setup-only; manual destinations never send. The online dashboard, durable PostgreSQL storage and remote render-worker heartbeat are not yet complete. Local planning does not schedule a post on Facebook. Do not treat this repository as a production-ready hosted SaaS.

## Quick start

Follow [INSTALL.md](INSTALL.md) for prerequisites and Windows instructions. In a fresh, isolated local checkout:

```powershell
Copy-Item .env.example .env
# Configure local secrets privately; keep DRY_RUN_MODE=true.
npm ci
npm run build
$env:NODE_ENV='production'
$env:DRY_RUN_MODE='true'
$env:PORT='3188'
npx tsx server.ts
```

Open http://127.0.0.1:3188. Keep automatic external sending disabled, and never use real accounts in developer tests.

## Verification

```text
npm run lint
npm run build
npx tsx scripts/test-backend.ts
npm run test:phase-a
npm run test:routes
npm run test:concurrency
npm run test:backup
npm run test:youtube
```

Real rendering integration additionally requires a working Manim Python and FFmpeg (see INSTALL.md). The latest verified local UI release passed 98 checks, including the actual renderer integration. See the implementation checkpoint for coverage and limitations.

## Licensing

No repository license has been selected. Do not assume an open-source grant or commercial redistribution rights. Licensing remains a maintainer decision.
