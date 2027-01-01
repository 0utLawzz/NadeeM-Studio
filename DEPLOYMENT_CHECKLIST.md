# Vercel Preview Deployment Checklist & Migration Guide

> **Historical planning only:** Do not deploy the current runtime. PostgreSQL is only a connectivity probe; durable online storage, sessions and remote worker protocol remain incomplete. See [current project memory](docs/PROJECT_MEMORY.md).

This checklist prepares **NadeeM Studio** for a **protected Vercel Preview deployment** with `DRY_RUN_MODE=true` hard-locked. **Do not deploy to production or publish publicly to Facebook until every step below is reviewed and verified.**

---

## 1. Required Environment Variables (Set in Vercel Project Settings → Environment Variables)

Never commit real values to Git. Configure these for **Preview** first:

| Variable | Required | Purpose |
| :--- | :--- | :--- |
| `STUDIO_ADMIN_PASSCODE` | Yes | Admin passcode (≥10 chars) protecting all dashboard & API routes |
| `CRON_SECRET` | Yes | Random secret (≥16 chars, `openssl rand -hex 32`) protecting `/api/cron/publish` |
| `APP_URL` | Yes | Exact preview origin without trailing slash (e.g. `https://<preview>.vercel.app`) |
| `META_APP_ID` | Yes | Meta Developer App ID |
| `META_APP_SECRET` | Yes | Meta Developer App Secret (used for OAuth exchange & HMAC `appsecret_proof`) |
| `META_GRAPH_API_VERSION` | Optional | Defaults to `v27.0` |
| `TOKEN_ENCRYPTION_KEY` | Yes | 64-char hex key (`openssl rand -hex 32`) for AES-256-GCM Page token encryption |
| `DRY_RUN_MODE` | Yes | Keep **`true`** for preview (enforces a hard server-side publishing lock) |
| `DATABASE_URL` | Yes (Vercel) | PostgreSQL URL from a free-tier host (Neon, Supabase, or Vercel Postgres) |
| `BLOB_READ_WRITE_TOKEN` | Yes (Vercel) | Vercel Blob token for persistent MP4/image storage |

---

## 2. Database Migration (SQLite → PostgreSQL)

Vercel serverless functions cannot keep a persistent local SQLite file (`data/studio.db`).

1. Provision a **free-tier PostgreSQL database** (Neon, Supabase, or Vercel Postgres).
2. Run the included schema migration once:
   ```bash
   psql "$DATABASE_URL" -f migrations/001_postgres_init.sql
   ```
3. Set `DATABASE_URL` in Vercel **Preview** environment variables.
4. *(Note on full query migration)*: `server/postgresStore.ts` provides the pooled connection & connectivity probe (`DATABASE_URL`). Local dev and automated unit tests (`scripts/test-backend.ts`) continue to run cleanly against SQLite. Complete switching all runtime `db.prepare(...)` calls in `server/db.ts` and `server.ts` to async `pool.query(...)` before enabling multi-instance production writes on Vercel.

---

## 3. Object Storage Migration (Local Disk → Vercel Blob)

1. In your Vercel project, enable **Storage → Blob** (free tier available) to generate `BLOB_READ_WRITE_TOKEN`.
2. Add `BLOB_READ_WRITE_TOKEN` to **Preview** environment variables.
3. Once set, `server/mediaStorage.ts` automatically stores uploaded MP4/JPG/PNG/WEBP files in Vercel Blob via direct REST API (zero extra paid SDK dependency) and validates URLs against `*.blob.vercel-storage.com`.
4. Note: Vercel serverless request bodies cap around **4.5 MB** on Hobby/Pro. For large Reels MP4 uploads (>4 MB), use client-side direct presigned upload tokens to Blob/R2 before persisting metadata in Postgres.

---

## 4. Durable Scheduled Jobs (Vercel Plan Note)

- The in-process `setInterval` scheduler is **automatically disabled** when `process.env.VERCEL` is set.
- `vercel.json` configures a Vercel Hobby-compatible daily cron calling **`GET /api/cron/publish`**.
- **For higher frequency (every 5–15 min) on a free plan**, keep the Hobby cron or add a free GitHub Actions schedule calling:
  ```bash
  curl -sf -X POST -H "Authorization: Bearer $CRON_SECRET" "https://<preview>.vercel.app/api/cron/publish"
  ```
- Every run preserves `idempotency_key` duplicate prevention, `content_hash` guards, and exponential backoff retries.

---

## 5. Meta OAuth Callback URLs

Under **Meta for Developers → App → Facebook Login → Settings → Valid OAuth Redirect URIs**, keep existing URLs intact and add your Vercel Preview URL:

- AI Studio Dev: `https://ais-dev-2zl2e5wefkfl5zhfaxdd5u-149498834315.asia-southeast1.run.app/auth/callback`
- AI Studio Shared: `https://ais-pre-2zl2e5wefkfl5zhfaxdd5u-149498834315.asia-southeast1.run.app/auth/callback`
- Vercel Preview: `https://<your-preview-domain>.vercel.app/auth/callback`

---

## 6. Create Review Branch & Open Pull Request

After syncing this workspace to GitHub via the AI Studio **GitHub** button, create a separate review branch locally and open a PR for inspection:

```bash
git checkout -b chore/vercel-preview-hardening
git status  # verify NO .env files or data/ directory appear
git add .
git commit -m "chore: harden auth, dry-run lock, blob/pg adapters, and vercel config"
git push -u origin chore/vercel-preview-hardening
# Then open a Pull Request in GitHub and review before deploying a protected Vercel preview.
```

---

## 7. Protected Vercel Preview Verification

1. Enable **Vercel Deployment Protection** (Password / Vercel Authentication) on Preview deployments.
2. Confirm `DRY_RUN_MODE=true` shows **Dry-Run Hard Lock Active** in **Setup & Logs**.
3. Sign in with `STUDIO_ADMIN_PASSCODE`.
4. Confirm unauthenticated `GET /api/overview` returns `401 Unauthorized`.
5. Confirm unauthenticated `POST /api/cron/publish` returns `401 Unauthorized`.
6. Click **Verify App Credentials** and run a **Dry-Run Validation** on an approved draft (no public Facebook post created).
7. Download the redacted diagnostics JSON report and verify zero secrets or tokens appear.
