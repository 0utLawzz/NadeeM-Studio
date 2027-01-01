# Installation and local operation

## Requirements

- Git and Node.js/npm (the integration was verified with Node.js 26.15.0 on Windows).
- Python virtual environment with Manim and working Cairo/Pango dependencies, plus FFmpeg available on PATH.
- Local writable private storage, browser, and sufficient disk space for video outputs and backups.
- Meta Developer app and Page access, or a Google Cloud Web OAuth client with YouTube Data API v3 enabled, are optional for rendering and dry-run verification. Configure only from private Studio environment, not in source code. [YouTube configuration instructions](docs/YOUTUBE_ADAPTER.md).

## Fresh installation (PowerShell)

```powershell
git clone https://github.com/0utLawzz/NadeeM-Studio.git
cd NadeeM-Studio
git switch local-production-pipeline
npm ci
Copy-Item .env.example .env
```

Only copy the example if .env does not already exist. A fresh Windows dependency install may require Visual Studio Build Tools with C++/Windows SDK and Python for native SQLite compilation. If a bundled native binary is available, a diagnostic fallback is `npm ci --ignore-scripts`; use it only after verifying SQLite loads and the build/tests pass. Do not change dependency versions simply to bypass installation failures.

Create or supply the private environment file locally. Use a unique long passcode (at least ten characters), a stable random 32-byte token-encryption key, and a separate random cron secret. Keep all real values out of screenshots, issue reports, Git and chat. Set APP_URL to the actual local origin if using OAuth. Configure Meta App ID/secret only if needed. For the direct YouTube adapter, set server-side YOUTUBE_CLIENT_ID and YOUTUBE_CLIENT_SECRET, register the exact APP_URL/auth/youtube/callback in Google Cloud, then explicitly connect the exact selected channel. Keep the existing token encryption key stable. Keep DRY_RUN_MODE=true throughout setup and testing. Changing the encryption key after connecting accounts makes previously encrypted credentials unreadable.

For Python rendering, use an existing verified Manim toolkit or install a dedicated virtual environment according to the [Manim installation instructions](https://docs.manim.community/en/stable/installation.html). Ensure the selected Python can import Manim and FFmpeg can run:

```powershell
$env:STUDIO_PYTHON='C:\path\to\venv\Scripts\python.exe'
& $env:STUDIO_PYTHON -c "import manim; print(manim.__version__)"
ffmpeg -version
npm run lint
npm run build
$env:NODE_ENV='production'
$env:PORT='3188'
$env:DRY_RUN_MODE='true'
npx tsx server.ts
```

The local server binds to 127.0.0.1. Open http://127.0.0.1:3188. On first launch claim a passcode if required; after a restart sign in again. To confirm safe startup, visit http://127.0.0.1:3188/api/health and check that both dry_run_mode and dry_run_env_locked are true.

## First run

1. Create/select the brand profile.
2. Enter content or import CSV and approve the exact intake item.
3. Render and inspect the playable MP4 in Final Review.
4. Approve or return with a revision note.
5. Choose destinations, verify exact Page or YouTube channel identity, choose YouTube video metadata if applicable, set individual quotas/times and plan. Planning is local only.
6. Validate via dry run. External publishing requires separate explicit authorization and a verified real destination. Never disable the hard lock for QA.

## Testing and recovery

Run the checks documented in [README.md](README.md). For the real-render integration, configure STUDIO_PYTHON and FFmpeg and run `npm run test:destinations` only from an isolated test checkout with no real credentials. Use a new temporary DATA_DIR or the tests' built-in scratch folders. Never point tests at live data.

Before updating an existing installation, confirm no active render or publishing operation, record the source revision, and back up SQLite/uploads to an external private folder. Verify the backup and capture the environment separately using [delete protection and recovery](docs/DELETE_PROTECTION.md). Never overwrite live data with a test restore.

## Hosted operation

Not ready for Vercel or public hosting. The current runtime is SQLite and in-memory sessions; PostgreSQL adapter is not a durable production implementation. See [deployment checklist](DEPLOYMENT_CHECKLIST.md) as historical planning only. No real secrets or public media should be uploaded as part of a preview.
