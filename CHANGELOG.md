# Changelog

All notable changes to **NadeeM Studio** are recorded in this file.

## [0.2.0] - 2026-12-28

### Added
- **Real Dashboard Authentication (`server/auth.ts`, `src/components/StudioAuthGate.tsx`)**:
  - Added `scrypt`-hashed Studio admin authentication (`STUDIO_ADMIN_PASSCODE`) with server-side opaque Bearer session tokens held strictly in browser memory (never `localStorage`/`sessionStorage`).
  - Added atomic one-time first-run passcode claim screen when `STUDIO_ADMIN_PASSCODE` is unset in preview; configured env passcode always overrides any claimed hash.
  - Enforced server-side authorization middleware across all sensitive `/api/*` routes (profiles, posts, logs, settings, diagnostics, setup, Meta checks, OAuth URL/Page selection) and authenticated Blob download for diagnostics export.
- **Hard `DRY_RUN_MODE=true` Publishing Lock**:
  - Enforced `DRY_RUN_MODE=true` directly from server environment (and default-on on Vercel); `PATCH /api/settings` returns HTTP `409` if attempting to unlock from the UI while env-locked.
- **Vercel Preview Readiness & Durable Cron**:
  - Added `api/index.ts`, `vercel.json` (build config, API/OAuth rewrites, SPA fallback, Hobby-compatible cron schedule), `migrations/001_postgres_init.sql`, `server/postgresStore.ts`, `server/mediaStorage.ts` (Vercel Blob REST adapter + local dev fallback), `DEPLOYMENT_CHECKLIST.md`, and `README.md`.
  - Added `GET|POST /api/cron/publish` protected by constant-time `CRON_SECRET` Bearer verification; auto-disables in-process `setInterval` scheduler when running on Vercel.
  - Hardened `.gitignore` (`.vercel/`, `*.db*`, `server.js`) and updated `.env.example` with placeholders only.
  - Expanded backend verification tests (`scripts/test-backend.ts`) to cover auth hashing, one-time claim lock, Bearer sessions, `CRON_SECRET`, hard dry-run lock, and Vercel Blob URL allowlisting.

## [0.1.1] - 2026-12-28

### Added
- **Live Meta App Credential Check (`POST /api/meta/check-app-credentials`)**:
  - Verifies server-side `META_APP_ID` and `META_APP_SECRET` directly against Meta Graph API (`oauth/access_token?grant_type=client_credentials`) and reads app metadata without exposing secrets or app tokens.
  - Added **Verify App Credentials** button under Setup & Diagnostics → Server Environment Readiness.

## [0.1.0] - 2026-12-27

### Added
- **Full-Stack Express + SQLite Backend (`server.ts`, `server/`)**:
  - Persistent SQLite database (`data/studio.db`, WAL mode, foreign keys, parameterized queries) for brand profiles, publishing queue posts, publish attempts, redacted activity logs, and studio settings.
  - AES-256-GCM encryption at rest for Meta Page and User access tokens (`TOKEN_ENCRYPTION_KEY`) with automatic secret redaction across logs, errors, and diagnostic exports.
  - Official Meta OAuth 2.0 popup flow (`/api/auth/url`, `/auth/callback`, `/auth/callback/`, `/api/auth/pages`, `/api/auth/select-page`, `/api/auth/logout`) with browser-bound CSRF `state` + `oauth_state_nonce` cookie (`SameSite=None; Secure; HttpOnly`), `APP_URL`-derived redirect URI, and `Origin` header validation on cookie-authenticated mutations.
  - Manual Page Access Token fallback endpoint (`POST /api/profiles/:id/manual-token`) with immediate Graph API verification and encrypted storage.
  - Official Meta Graph API `v27.0` client (`server/metaClient.ts`) supporting `appsecret_proof`, token inspection (`/debug_token`), permissions check (`/me/permissions`), Page verification, Photo posts (`/{page_id}/photos`), Feed posts (`/{page_id}/feed`), 3-phase Facebook Reels upload (`/{page_id}/video_reels` + `rupload.facebook.com`), Reel status polling, and live post/reel insights sync (never inventing metrics).
  - Duplicate prevention (`idempotency_key` unique DB constraint + `content_hash`), retry handling with exponential backoff, structured error code mapping, and background scheduler (`server/scheduler.ts`).
  - Dry-run mode enabled by default (`DRY_RUN_MODE=true`) requiring explicit verification and confirmation before any live public publish.
  - Safe multipart file upload (`multer`) with MIME/extension validation, size caps, and path-traversal-confined media serving (`/api/media/:filename`).
  - Downloadable redacted diagnostics report (`GET /api/diagnostics/export`) and Meta Developer App setup checklist API (`GET /api/setup/checklist`).
- **Frontend Studio Dashboard (`src/`)**:
  - Responsive workspace with collapsible sidebar, breadcrumb top bar, active brand profile switcher, and footer credit to X.
  - Views for Overview, Production Drafts, Publishing Queue, Analytics (real API metrics only), Profiles & Meta OAuth, Activity Logs & Diagnostics, Meta Setup Guide, and Feature Announcement Social Drafts (including ready-to-copy X posts).
  - Live Facebook Feed / 9:16 Reel preview modal, separate Production → Review → Approved → Publishing Queue workflow, schedule controls, dry-run/live confirmation gate, and manual retry / sync triggers.
- **Branding & SEO Metadata**:
  - Generated custom studio app icon (favicon / apple-touch-icon), OpenGraph social preview banner, NadeeM Says profile avatar, and draft media covers via `generate_image`.
  - Complete HTML meta tags, OpenGraph, Twitter/X Cards, and Schema.org `WebApplication` JSON-LD in `index.html`.
- **Verification**:
  - Automated backend unit/integration smoke test suite (`scripts/test-backend.ts`) covering encryption, redaction, idempotency, dry-run publishing, error mapping, and path confinement.
