# Multi-destination publishing: data model and plan

**Historical design proposal:** Phase A and subsequent local multi-destination implementation are now complete. For verified current behavior and unresolved hosted/adapters work see [project memory](PROJECT_MEMORY.md) and [local completion](LOCAL_COMPLETION.md). This proposal is not an authorization to send publicly.

The latest decisions from the owner are in section 7. Where they differ from the first draft below, section 7 wins.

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

### Inventory counting (confirmed: rolling 7 days, Asia/Karachi)
- **Open posts** are those in status `planned`, `approved`, `scheduled`, `publishing` or `dry_run_verified`.
- **Rolling window:** open posts whose `planned_at` is in `[now, now + 7 days)`. The start is included, the end excluded. Past posts never count.
- **Threshold:** `max(1, floor(weekly_target × low_water_pct / 100))`. With 14 at 25%, the line is 3; at 10%, it is 1.
- **Refill:** starts when open count is at or below the line, and fills up to exactly 100% of the target, then stops.
- **Calendar-week view** (reporting only): Monday 00:00 to Sunday 23:59, Asia/Karachi. It does not drive refill.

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
3. For each existing `posts` row, create one `reel_assets` row and one `destination_posts` row on the profile's destination. Status is mapped conservatively and **approval is not copied** (see section 7a).
4. Keep `posts` untouched so the existing UI keeps working during the transition. Nothing is deleted.
5. Test the migration on a **copy** of a real database first. Never run it first on the live file.

## 6. Implementation plan and acceptance tests

Each phase ends with passing tests and a commit. No phase is deployed.

| Phase | What gets built | Acceptance tests (synthetic data) |
|---|---|---|
| A. Schema and migration | New tables, migration, one destination per profile | **Done:** 32 checks in `npm run test:phase-a` (legacy copies, idempotency, no manufactured approvals, DB rules) |
| B. Destinations | Create, edit, disable destinations; per-destination targets and times | Validation (targets 1–56, 10 or 25, valid times); a disabled destination is never planned; a new destination starts empty |
| C. Fan-out | Choose a final-approved reel and one or more destinations; write a caption per destination | Fan-out refused for unapproved or sample reels; one row per (reel, destination); a second fan-out to the same destination is refused |
| D. Per-account approval and queue | Approve per destination; FIFO by approval time; quotas; refill thresholds | Approving in one account does not approve another; FIFO order verified with three reels; refill starts at the threshold and stops at 100%; weekly window boundaries in Asia/Karachi |
| E. Publishing per account | Dry-run publish per destination; failure isolation | Two accounts, one forced to fail: the other still verifies; the failed one is not retried automatically; the five-way concurrency test runs per destination |
| F. UI | Four steps with a destination picker; per-account captions and calendar; mobile layout | Route tests for every endpoint; manual check on desktop and phone width; no horizontal scrolling |
| G. Buffer adapter (optional, later) | Sends approved destination posts to Buffer and records Buffer's acknowledgement | Only after credentials and a written approval. Until then, no Buffer code runs |

## 7. Decisions (confirmed by the owner)

1. **Accounts per brand:** no hard-coded limit. Facebook Pages and YouTube channels are platforms. Buffer and native APIs are publishing adapters (`destinations.publisher`), so the model stays open to new platforms without schema changes.
2. **Inventory:** rolling 7-day window, Asia/Karachi, default 14 posts (two a day), configurable. Refill at 25% or 10%, stop at 100%. Exact counting and rounding are in section 3 and pinned by tests.
3. **Cross-brand reuse:** same brand by default. Another brand's account needs an explicit grant (`cross_brand_grants`), either "branding compatible" or a separately approved brand-specific render. The database refuses cross-brand rows without a grant. Nothing is posted automatically across brands.
4. **Edits and returns:**
   - A caption or hashtag edit invalidates only that destination's approval (its content hash changes; other destinations are unaffected).
   - Editing or returning the reel invalidates every unpublished destination's approval. A database trigger does the withdrawal on return, so code cannot forget it.

## 7a. Phase A: what was built, and the schema gaps

Built (additive only; see `server/destinationSchema.ts`, `server/destinationRules.ts`, `scripts/test-destination-phase-a.ts`):
- New tables `destinations`, `reel_assets`, `destination_posts`, `cross_brand_grants`, plus triggers for same-brand, demo exclusion, grant validity and return-withdraws-approvals.
- One default destination per brand, copying the brand's publish target, low-water line and slot times.
- Each legacy post mirrored once as an asset and a destination post. Mirrors are never overwritten afterwards.
- **No approval is created for any legacy item.** Existing `approvals` rows are left exactly as they were.
- Legacy statuses are shown conservatively: draft stays draft; published and anything with a Facebook ID is published; everything else (including approved, scheduled and failed) becomes in_review, so it must be approved again per destination. Uncertain-outcome flags carry over.

Schema gaps to decide on before Phase B:
- **The mirror is a one-time snapshot.** Edits or approvals made on the legacy `posts` side after mirroring do not reach `destination_posts`. Nothing publishes from the new tables until Phase D switches writers, so this is safe for now but must be closed in Phase D.
- **Legacy approvals are not re-bound to destinations.** Their content hashes belong to `posts`, not to destination hashes, so each legacy item needs one fresh approval per destination. This is intentional; the UI must show it.
- **Asset media hash is empty for legacy items.** `destination_posts.content_hash` uses it, so hashing at render time (Phase C) must be added before new approvals can bind to a file.
- **Approval entity types are not enforced by the database.** `approvals.entity_id` has no foreign key, so a typo would be silent. Acceptable for now; can add a check in Phase D.
- **Return does not clear "publishing" items.** An item already in flight is left for the publisher to finish or flag. That matches the current safety rules but should be shown in the UI.
- **Rollback** (if ever needed, before any destination data is used): drop the four new tables and three triggers. No existing table or column is changed.

## 8. What this plan does not change

- Dry-run stays on. Nothing here sends anything to Facebook or Buffer.
- The hosted design (Vercel, Neon, private storage, PC worker) stays a separate proposal.
- **The migration runs automatically on every start of this branch.** On a real installation, take a backup first (`npm run backup:studio`). Phase A is additive, but it does write the new tables into that database.
- The existing single-destination flow keeps working until Phase D is complete and tested.
