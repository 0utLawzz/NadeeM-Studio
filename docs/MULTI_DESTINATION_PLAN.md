# Multi-destination publishing: data model and plan

**Status: design only. Nothing in this document is implemented or running.** It describes what would be built, in what order, and how each step is tested. All publishing stays dry-run. No live credentials are used.

## 1. Goal in plain words

One approved, rendered reel can be sent to several accounts (for example, three Facebook Pages of the same brand). Each account:

- has its **own caption and hashtags** for that reel,
- needs its **own approval** before it can be published,
- has its **own calendar** (posting times in Pakistan time),
- has its **own weekly quota** (default 14 per week),
- has its **own FIFO queue** (oldest approved reel goes first),
- has its **own refill thresholds** (25% or 10% of its target),
- succeeds or fails **on its own**. One account's failure must not stop the others.

The reel itself is rendered and approved **once**.

## 2. Why the current model is not enough

Today one row in `posts` is both the content and the one publishing target. The profile's settings (targets, thresholds, times) are per profile, not per account. Adding a second destination to that row would mix captions, approvals and quotas together. So the content and the destination need to be separate records.

## 3. Proposed data model

All tables are new. The existing `posts` table stays as it is for the first release; a migration (section 5) creates one destination row per existing profile and links existing posts to it.

### `destinations`
One row per publishing account.

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT PK | |
| `profile_id` | TEXT FK → profiles | the brand this account belongs to |
| `platform` | TEXT | `facebook_page` now; `buffer` later |
| `label` | TEXT | shown in the UI, for example "Page A" |
| `external_id` | TEXT NULL | Page ID; never a token |
| `weekly_target` | INTEGER | default 14, range 1–56 |
| `low_water_pct` | INTEGER | 10 or 25, default 25 |
| `slot_times` | TEXT | for example `09:00,20:00` |
| `timezone` | TEXT | default `Asia/Karachi` |
| `is_active` | INTEGER | 0 or 1 |
| `connection_status` | TEXT | `verified`, `disconnected`, … |
| `created_at`, `updated_at` | TEXT | ISO time |

### `reel_assets`
The rendered master file. One per approved render.

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT PK | |
| `intake_id` | TEXT | the Step 1 item it came from |
| `media_filename` | TEXT | file on the local disk or in private storage |
| `media_hash` | TEXT | SHA-256 of the MP4 |
| `final_approved_at` | TEXT NULL | set by Step 3; ordering key for FIFO |
| `final_approved_by` | TEXT NULL | session name |
| `is_sample` | INTEGER | 1 means demo; can never be fanned out |
| `status` | TEXT | `in_review`, `approved`, `returned` |
| `created_at`, `updated_at` | TEXT | |

### `destination_posts`
One row per (reel, account). This is where captions, approvals, slots and publishing state live.

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT PK | |
| `asset_id` | TEXT FK → reel_assets | |
| `destination_id` | TEXT FK → destinations | |
| `caption`, `hashtags` | TEXT | **per account**, may differ |
| `content_hash` | TEXT | hash of asset hash + caption + hashtags |
| `status` | TEXT | `planned`, `approved`, `scheduled`, `publishing`, `dry_run_verified`, `published`, `failed`, `cancelled` |
| `queue_position` | INTEGER NULL | FIFO order inside the destination |
| `planned_at` | TEXT NULL | the open slot it was given |
| `approved_at`, `approved_by` | TEXT NULL | per-account approval |
| `idempotency_key` | TEXT UNIQUE | hash of (destination_id, asset_id, content_hash) |
| `meta_post_id` | TEXT NULL | set only after Facebook confirms |
| `needs_reconciliation` | INTEGER | 0 or 1, same rule as today |
| `last_error`, `last_error_code` | TEXT NULL | |
| `created_at`, `updated_at` | TEXT | |

Constraint: `UNIQUE(asset_id, destination_id)`, so one reel can only be queued once per account.

### `approvals` (existing table, extended use)
Approvals keep their current shape, with two new entity types:

- `entity_type = 'reel_asset'` with action `final_approve` (one per reel),
- `entity_type = 'destination_post'` with actions `queue_approve` and `live_consent` (one per account per reel).

Each approval stores the content hash it approved. Changing a caption, or returning the reel, invalidates the matching approvals, as it does today.

### Quota counting
A destination's quota is the number of its `destination_posts` in status `planned`, `approved`, `scheduled`, `publishing`, `dry_run_verified` or `published` whose `planned_at` falls in the current week window. The week window is Monday 00:00 to Sunday 23:59 in `timezone`. The window is fixed so the planner and the UI always agree.

## 4. Rules the server enforces

1. **Fan-out needs a final approval.** A `destination_posts` row can only be created from a `reel_assets` row whose status is `approved`.
2. **Sample content is never fanned out.** `is_sample = 1` is refused at creation.
3. **Each account approves separately.** Publishing a `destination_post` needs a valid `queue_approve` for its own content hash.
4. **Returning the reel withdraws all its account approvals.** Every `destination_posts` row for that reel goes back to `planned` with its approval cleared. Already published posts are not changed.
5. **FIFO per account.** The planner takes the lowest `queue_position` among approved posts. Position is set when a post is approved for that account, so older approvals go first.
6. **Refill rule per account.** When the account's open plan count is at or below `weekly_target × low_water_pct / 100` (at least 1), the planner fills open slots until the count reaches 100% of the target. It then stops.
7. **Independent failure.** A failed or uncertain publish marks only that `destination_posts` row. Other accounts keep going.
8. **Same publishing safety as today.** Atomic claim per row, idempotency key, `needs_reconciliation` flag, no automatic retry of uncertain results, and live consent per row.

## 5. Migration (existing data)

1. Create `destinations`, `reel_assets`, `destination_posts`.
2. For each existing profile, create one destination with that profile's current targets and thresholds.
3. For each existing `posts` row that has media and a stage of `publishing` or `production`, create a `reel_assets` row (same file, same hash where known) and one `destination_posts` row on the profile's destination. Copy the status, caption and approval data.
4. Keep `posts` untouched so the existing UI keeps working during the transition. Nothing is deleted.
5. Test the migration on a **copy** of a real database first. Never run it first on the live file.

## 6. Implementation plan and acceptance tests

Each phase ends with passing tests and a commit. No phase is deployed.

| Phase | What gets built | Acceptance tests (synthetic data) |
|---|---|---|
| A. Schema and migration | New tables, migration, one destination per profile | Migration on a copy keeps every existing post; row counts match; UNIQUE constraints hold |
| B. Destinations | Create, edit, disable destinations; per-destination targets and times | Validation (targets 1–56, 10 or 25, valid times); a disabled destination is never planned; a new destination starts empty |
| C. Fan-out | Choose a final-approved reel and one or more destinations; write a caption per destination | Fan-out refused for unapproved or sample reels; one row per (reel, destination); a second fan-out to the same destination is refused |
| D. Per-account approval and queue | Approve per destination; FIFO by approval time; quotas; refill thresholds | Approving in one account does not approve another; FIFO order verified with three reels; refill starts at the threshold and stops at 100%; weekly window boundaries in Asia/Karachi |
| E. Publishing per account | Dry-run publish per destination; failure isolation | Two accounts, one forced to fail: the other still verifies; the failed one is not retried automatically; the five-way concurrency test runs per destination |
| F. UI | Four steps with a destination picker; per-account captions and calendar; mobile layout | Route tests for every endpoint; manual check on desktop and phone width; no horizontal scrolling |
| G. Buffer adapter (optional, later) | Sends approved destination posts to Buffer and records Buffer's acknowledgement | Only after credentials and a written approval. Until then, no Buffer code runs |

## 7. Open decisions (for the owner)

1. **How many accounts per brand, and which platforms?** This decides whether `destinations` needs per-platform rules beyond Facebook Pages.
2. **Should quotas be per calendar week (Monday start) or a rolling seven days?** This plan assumes calendar weeks in Asia/Karachi.
3. **Can the same reel go to accounts of different brands?** This plan assumes no: a reel belongs to one brand profile. Cross-brand sharing would need a rule about brand colours and logos.
4. **When one account's caption is changed, should the others be held?** This plan assumes no: only that account's approval is withdrawn.

## 8. What this plan does not change

- Dry-run stays on. Nothing here sends anything to Facebook or Buffer.
- The hosted design (Vercel, Neon, private storage, PC worker) stays a separate proposal.
- The existing single-destination flow keeps working until Phase D is complete and tested.
