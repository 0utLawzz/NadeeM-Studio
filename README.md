# NadeeM Studio

Social Media Publishing Studio for **Facebook Pages and Reels** (initially configured for **NadeeM Says**, with multi-brand profile support).

## Features
- **Profile-Based Meta OAuth & Manual Token Fallback:** Official Meta OAuth 2.0 popup flow with browser-bound CSRF state, server-side Page discovery (`/me/accounts`), and AES-256-GCM encrypted Page access tokens at rest (never sent to the browser).
- **Real Dashboard Authentication:** `scrypt`-hashed Studio passcode login with in-memory Bearer sessions protecting every sensitive `/api/*` route, plus a one-time atomic first-run claim screen when `STUDIO_ADMIN_PASSCODE` is unset in local preview.
- **Hard Publishing Lock:** Setting `DRY_RUN_MODE=true` strictly blocks public Facebook publishing at the server level (cannot be bypassed from the UI or database).
- **Production vs. Publishing Workflow:** Draft → In Review → Approved → Publishing Queue → Dry-Run Verified / Scheduled → Published Live / Failed.
- **Duplicate Prevention & Safe Retries:** Unique `idempotency_key`, SHA-256 `content_hash` collision checks, attempt audit history, exponential backoff retries, and durable `/api/cron/publish` endpoint protected by `CRON_SECRET`.
- **Verified Metrics Only:** Syncs real views, reach, engagement, and watch time from Meta Graph API (`v27.0`) after live publishing — never invents metrics.
- **Redacted Diagnostics:** Automatic credential/token redaction across logs, errors, and downloadable JSON diagnostics exports.

## Local Development

```bash
cp .env.example .env
# Fill in STUDIO_ADMIN_PASSCODE, TOKEN_ENCRYPTION_KEY, META_APP_ID, META_APP_SECRET (keep DRY_RUN_MODE=true)
npm install
npm run dev
```

## Build, Lint & Tests

```bash
npm run build
npm run lint
npx tsx scripts/test-backend.ts
```

## Vercel Preview Deployment

See **[DEPLOYMENT_CHECKLIST.md](./DEPLOYMENT_CHECKLIST.md)** for PostgreSQL migration (`migrations/001_postgres_init.sql`), Vercel Blob object storage (`BLOB_READ_WRITE_TOKEN`), durable cron setup (`/api/cron/publish`), Meta OAuth callback URLs, and GitHub PR review steps.

---

*Built for safe dry-run-first Facebook publishing. Social updates & credit on [X](https://x.com).*
