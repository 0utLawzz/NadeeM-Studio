# Local production pipeline (phase 1)

This page explains how the local studio works, what protects it, and what is still missing. It describes the code on the `claude-studio-hardening` branch. This original workflow document is a historical checkpoint. See [current project memory](docs/PROJECT_MEMORY.md) for updated destination and publishing behavior. Default operation remains hard-locked dry-run.

## Start on Windows
Follow the portable [installation instructions](INSTALL.md); an existing local workspace may supply a launcher. The local-only service listens on 127.0.0.1:3188 and uses the Studio's private admin login. Keep `DRY_RUN_MODE=true` for local and preview use. The owner sets the first-run passcode; it is never stored in source.

Rendering needs a shared Python/Manim/FFmpeg toolchain. By default the worker looks for the sibling `Manim Creator Toolkit` folder two levels above `Dashboard`. Set `STUDIO_PYTHON` to use another verified Python. FFmpeg is found in the toolchain's `bin` folder or on PATH.

Build with `npm ci` then `npm run build`. Run with `NODE_ENV=production npx tsx server.ts`.

## The four steps

1. **Content Intake.** Enter a title, script lines, caption, hashtags, theme and duration by hand, or import a CSV (Excel and Google Sheets: export as CSV). An optional PNG or JPEG and optional authorized audio can be attached. Nothing leaves this step until someone approves it. Editing is allowed here only.
2. **Production Queue.** Only approved items are rendered, one Manim job at a time. The queue respects the profile's production target. Interrupted renders return to the queue after a restart. The header shows whether the local renderer is available. It does **not** show a remote heartbeat.
3. **Final Review.** Play the MP4, read the caption, then either approve or **return for revision**. Returning requires a written note of at least 3 characters. It withdraws every approval for that content and sends the item back to Step 1. Final approval is bound to the exact content that was rendered.
4. **Publishing Board.** Approved reels are planned into open slots for each profile. The planner refills to the publishing target, stops at 100%, and restarts when the count falls to the low-water line. It only plans; it never marks anything as scheduled on Facebook.

### Targets and thresholds (per profile)
| Setting | Default | Allowed |
|---|---|---|
| Production inventory target | 14 | 1–56 |
| Publishing weekly target | 14 (2 per day) | 1–56 |
| Refill when at or below | 25% of target | 10% or 25% |

Existing databases keep their old single target: it is copied into both new targets on first start. The 10% or 25% refill rule is then applied to the publishing queue.

## Publishing safety (server-side rules)

The UI is not trusted to enforce these. The server checks each rule:

- **Approvals are bound to content.** Each approval stores a hash of the content it approved. Changing the content invalidates the approval. Renders need a Step 1 approval for the current text; publishing needs a Step 3 or queue approval for the current post.
- **Demo and sample content never reaches publishing.** It is refused at approval, queueing, scheduling and publish.
- **One publish at a time.** Publishing claims the post in the database before it calls Facebook. A second trigger (double click, scheduler, retry) sends nothing. A test fires five simultaneous live requests and checks that exactly one reaches Facebook.
- **Uncertain results are never retried automatically.** If a Facebook request times out, loses its connection or returns a 5xx after it was sent, the post is flagged `needs_reconciliation`. Retry is blocked until a person checks the Facebook Page and calls "confirm not posted".
- **Interrupted publishes are flagged on startup.** A post left in "publishing" by a crash is marked failed and flagged for a Facebook check.
- **Live publishing needs explicit consent.** Live mode needs the global dry-run lock off, a confirmation on the request, and a `live_consent` record for the current content.
- **Every decision is logged** with the signed-in session name, never a name sent by the browser.

## Backup and restore

Make a backup before any update, before moving the folder, and before any test that uses real data.

```
npm run backup:studio -- backup --data "<DATA_DIR folder>" --out "<new empty folder>"
npm run backup:studio -- verify --from "<backup folder>"
npm run backup:studio -- restore --from "<backup folder>" --to "<new empty folder>"
```

- The database is copied with SQLite's online backup, so it is safe while the app is running.
- Uploads are copied. Renders are **not** copied; they can be regenerated.
- Secrets and `.env` are **not** copied. Keep them separately.
- Each backup has a `manifest.json` with a SHA-256 hash for every file. `verify` and `restore` refuse a backup with any missing, changed or extra file.
- Restore runs an integrity check on the database before it writes anything. It never writes into a non-empty folder unless `--force` is given, and then it moves the old folder aside rather than deleting it.

Test: `npm run test:backup` (11 checks, temp folders only).

## Tests

| Command | What it checks | Needs |
|---|---|---|
| `npx tsc --noEmit` | Types | nothing |
| `npm run build` | Frontend build | nothing |
| `npx tsx scripts/test-backend.ts` | Crypto, auth, dry-run lock, publishing rules (13 checks) | nothing |
| `npm run test:routes` | Real server on a random port: approvals, demo refusal, returns, uncertain publishes, planner (16 checks) | nothing; uses a fake renderer |
| `npm run test:concurrency` | Five simultaneous live publishes reach Facebook once (3 checks) | nothing; Facebook is stubbed in-process |
| `npm run test:backup` | Backup, verify, restore, tamper detection (11 checks) | nothing |
| `npm run test:phase-a` | Multi-destination schema: legacy copies, idempotent migration, DB rules, inventory rounding (32 checks) | nothing |
| `scripts/test-pipeline.ps1` | Real Manim and FFmpeg render of three examples (Windows) | Windows office PC with the toolchain |

All tests use synthetic content and temp folders. The concurrency test turns the dry-run flag off **only inside its own process** and replaces the Facebook call with a stub that refuses any host except `graph.facebook.com`. No real token is used.

**The Windows render test (`scripts/test-pipeline.ps1`) has not been run on this branch yet.** It needs to run on the office PC before the branch is merged.

## Current boundaries and follow-up

- **One destination per post (still).** Phase A adds the multi-destination tables and mirrors legacy posts into them, but publishing still uses the old `posts` table. Fan-out, per-account approvals and queues come in later phases. See `docs/MULTI_DESTINATION_PLAN.md`.
- **The database migration runs on every start.** It is additive. Back up the data folder before the first start of this branch on a real installation.
- **No Buffer connection.** The Buffer adapter is not implemented. No credentials exist, so nothing here claims that Buffer works.
- **No Google Sheets live link.** Import is CSV only (Excel and Sheets must be exported to CSV first).
- **No hosted deployment.** The hosted design (Vercel UI and API, Neon Postgres, private media storage, and an outbound-polling PC worker with leases and heartbeat) is a proposal. Nothing is deployed and the PC exposes no listener.
- **Audio** is silent unless the user supplies audio. Voice generation providers would need separate access and terms.
- **Per-profile logos, Blender/Remotion tools and automatic asset generation** are not implemented.
- **Auto-render resumes only after the service starts.** Starting the service automatically at Windows boot is not verified.
- **No secrets, databases, private media, or job manifests** are stored in this Git branch.
