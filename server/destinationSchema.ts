// Phase A of multi-destination publishing: ADDITIVE schema only.
//
// What this file does:
// - Creates new tables: destinations, reel_assets, destination_posts, cross_brand_grants.
// - Creates triggers that enforce same-brand posting and the sample-content rule in the database.
// - Copies ("mirrors") existing legacy posts into the new tables, once per post.
//
// What this file does NOT do:
// - It never changes or deletes an existing table, column, row or approval.
// - It never creates an approval. Legacy approvals stay in the approvals table untouched,
//   and legacy posts get NO destination approval. Every legacy item must be approved again
//   for each destination before it can publish.
// - It does not switch the app to the new tables. The current UI and publisher still use posts.
//
// Safe to run on every start: every statement is idempotent (IF NOT EXISTS / INSERT OR IGNORE).

import type Database from 'better-sqlite3';

// The status a legacy post is shown with in the new tables. Anything that was approved,
// scheduled, rendering or failed is shown as in_review, because its approval is not carried over.
export const LEGACY_STATUS_SQL = `
  CASE
    WHEN p.status = 'published' OR p.meta_post_id IS NOT NULL OR p.meta_video_id IS NOT NULL THEN 'published'
    WHEN p.status = 'draft' THEN 'draft'
    ELSE 'in_review'
  END`;

export function applyDestinationSchema(db: Database.Database): "created"|"exists"|"skipped_duplicates" {
  // Run in one transaction so a failure leaves nothing half-created.
  db.transaction(() => {
    db.exec(`
      -- One row per publishing account. Facebook Pages and YouTube channels are both "platforms".
      -- "publisher" is the adapter that sends the post: direct API, Buffer, or manual (no sending).
      -- There is deliberately NO limit on how many destinations a brand may have.
      CREATE TABLE IF NOT EXISTS destinations (
        id TEXT PRIMARY KEY,
        profile_id TEXT NOT NULL REFERENCES profiles(id),
        platform TEXT NOT NULL,
        publisher TEXT NOT NULL DEFAULT 'manual',
        label TEXT NOT NULL,
        external_id TEXT,
        weekly_target INTEGER NOT NULL DEFAULT 14 CHECK (weekly_target BETWEEN 1 AND 56),
        low_water_pct INTEGER NOT NULL DEFAULT 25 CHECK (low_water_pct IN (10, 25)),
        slot_times TEXT NOT NULL DEFAULT '09:00,20:00',
        timezone TEXT NOT NULL DEFAULT 'Asia/Karachi',
        is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
        connection_status TEXT NOT NULL DEFAULT 'disconnected',
        legacy_default INTEGER NOT NULL DEFAULT 0 CHECK (legacy_default IN (0, 1)),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_destinations_profile ON destinations(profile_id, is_active);

      -- One rendered master per asset. Its brand is fixed when it is created.
      CREATE TABLE IF NOT EXISTS reel_assets (
        id TEXT PRIMARY KEY,
        brand_profile_id TEXT NOT NULL REFERENCES profiles(id),
        kind TEXT NOT NULL CHECK (kind IN ('reel', 'image', 'text')),
        title TEXT NOT NULL,
        media_filename TEXT,
        media_hash TEXT,
        status TEXT NOT NULL CHECK (status IN ('draft', 'in_review', 'approved', 'returned', 'legacy_unverified')),
        final_approved_at TEXT,
        final_approved_by TEXT,
        is_sample INTEGER NOT NULL DEFAULT 0 CHECK (is_sample IN (0, 1)),
        legacy_post_id TEXT UNIQUE,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_reel_assets_brand ON reel_assets(brand_profile_id, final_approved_at);

      -- One row per (asset, destination). Captions, approvals, slots and publishing state live here.
      CREATE TABLE IF NOT EXISTS destination_posts (
        id TEXT PRIMARY KEY,
        asset_id TEXT NOT NULL REFERENCES reel_assets(id),
        destination_id TEXT NOT NULL REFERENCES destinations(id),
        caption TEXT NOT NULL DEFAULT '',
        hashtags TEXT NOT NULL DEFAULT '',
        content_hash TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN (
          'draft', 'in_review', 'planned', 'approved', 'scheduled', 'publishing',
          'dry_run_verified', 'published', 'failed', 'cancelled')),
        queue_position INTEGER,
        planned_at TEXT,
        approved_at TEXT,
        approved_by TEXT,
        idempotency_key TEXT NOT NULL UNIQUE,
        meta_post_id TEXT,
        meta_video_id TEXT,
        meta_permalink_url TEXT,
        needs_reconciliation INTEGER NOT NULL DEFAULT 0 CHECK (needs_reconciliation IN (0, 1)),
        last_error TEXT,
        last_error_code TEXT,
        published_at TEXT,
        legacy_post_id TEXT UNIQUE,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (asset_id, destination_id)
      );
      CREATE INDEX IF NOT EXISTS idx_destination_posts_queue ON destination_posts(destination_id, status, queue_position);
      CREATE INDEX IF NOT EXISTS idx_destination_posts_planned ON destination_posts(destination_id, planned_at);

      -- Explicit permission to post an asset to a destination of ANOTHER brand.
      -- basis 'brand_specific_render' must name the separately approved render it uses.
      CREATE TABLE IF NOT EXISTS cross_brand_grants (
        asset_id TEXT NOT NULL REFERENCES reel_assets(id),
        destination_id TEXT NOT NULL REFERENCES destinations(id),
        basis TEXT NOT NULL CHECK (basis IN ('branding_compatible', 'brand_specific_render')),
        brand_specific_asset_id TEXT REFERENCES reel_assets(id),
        granted_by TEXT NOT NULL,
        granted_at TEXT NOT NULL,
        PRIMARY KEY (asset_id, destination_id),
        CHECK ((basis = 'brand_specific_render') = (brand_specific_asset_id IS NOT NULL))
      );
    `);

    // Same-brand rule, enforced by the database itself. Cross-brand rows need a grant.
    // Legacy mirror rows (legacy_post_id set) are always same-brand, so they skip the check.
    db.exec(`
      CREATE TRIGGER IF NOT EXISTS trg_destination_posts_same_brand
      BEFORE INSERT ON destination_posts
      WHEN NEW.legacy_post_id IS NULL
        AND (SELECT brand_profile_id FROM reel_assets WHERE id = NEW.asset_id)
            <> (SELECT profile_id FROM destinations WHERE id = NEW.destination_id)
        AND NOT EXISTS (SELECT 1 FROM cross_brand_grants g
                        WHERE g.asset_id = NEW.asset_id AND g.destination_id = NEW.destination_id)
      BEGIN
        SELECT RAISE(ABORT, 'Cross-brand posting needs an explicit grant.');
      END;

      -- Samples (demo content) can never be placed in a destination queue.
      CREATE TRIGGER IF NOT EXISTS trg_destination_posts_no_sample
      BEFORE INSERT ON destination_posts
      WHEN NEW.legacy_post_id IS NULL
        AND (SELECT is_sample FROM reel_assets WHERE id = NEW.asset_id) = 1
      BEGIN
        SELECT RAISE(ABORT, 'Demo content cannot be queued for publishing.');
      END;

      -- Returning a reel for revision withdraws EVERY unpublished destination's approval, in the
      -- database itself, so no code path can forget it. Published posts are never touched, and a post
      -- already in flight ('publishing') is left for the publisher to finish or flag.
      CREATE TRIGGER IF NOT EXISTS trg_reel_return_withdraws_approvals
      AFTER UPDATE OF status ON reel_assets
      WHEN NEW.status = 'returned' AND OLD.status <> 'returned'
      BEGIN
        UPDATE approvals
           SET invalidated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
               invalidated_reason = 'reel returned for revision'
         WHERE entity_type = 'destination_post'
           AND invalidated_at IS NULL
           AND entity_id IN (SELECT id FROM destination_posts
                             WHERE asset_id = NEW.id AND status NOT IN ('published', 'publishing'));
        UPDATE destination_posts
           SET status = 'in_review', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE asset_id = NEW.id AND status IN ('planned', 'approved', 'scheduled', 'dry_run_verified');
      END;

      -- A grant is only valid for an asset and destination that exist in different brands.
      CREATE TRIGGER IF NOT EXISTS trg_cross_brand_grants_needs_other_brand
      BEFORE INSERT ON cross_brand_grants
      WHEN (SELECT brand_profile_id FROM reel_assets WHERE id = NEW.asset_id)
           = (SELECT profile_id FROM destinations WHERE id = NEW.destination_id)
      BEGIN
        SELECT RAISE(ABORT, 'A cross-brand grant must point to a destination of another brand.');
      END;
    `);

    backfillLegacy(db);
  })();
  return ensureExternalAccountIndex(db);
}

// Mirror legacy posts. INSERT OR IGNORE means a post that is already mirrored is never changed,
// so later edits on the legacy side cannot silently alter destination rows.
function backfillLegacy(db: Database.Database): void {
  const stamp = new Date().toISOString();

  // 1. One default destination per brand profile, carrying the profile's current queue settings.
  db.prepare(`
    INSERT OR IGNORE INTO destinations (
      id, profile_id, platform, publisher, label, external_id,
      weekly_target, low_water_pct, slot_times, timezone, is_active,
      connection_status, legacy_default, created_at, updated_at)
    SELECT
      'dest_legacy_' || pr.id, pr.id, 'facebook_page', 'direct_meta',
      COALESCE(NULLIF(pr.page_name, ''), pr.name), pr.page_id,
      COALESCE(s.publish_target, 14), COALESCE(s.low_water_pct, 25),
      COALESCE(s.times, '09:00,20:00'), 'Asia/Karachi', 1,
      pr.connection_status, 1, ?, ?
    FROM profiles pr
    LEFT JOIN studio_pipeline_settings s ON s.profile_id = pr.id
  `).run(stamp, stamp);

  // If a new profile points at an already registered Page after the unique index exists,
  // keep a paused conflict placeholder, never fail migration or silently use another account.
  db.prepare(`INSERT OR IGNORE INTO destinations(id,profile_id,platform,publisher,label,external_id,weekly_target,low_water_pct,slot_times,timezone,is_active,connection_status,legacy_default,created_at,updated_at)
    SELECT 'dest_legacy_'||pr.id,pr.id,'facebook_page','direct_meta',COALESCE(NULLIF(pr.page_name,''),pr.name),NULL,COALESCE(s.publish_target,14),COALESCE(s.low_water_pct,25),COALESCE(s.times,'09:00,20:00'),'Asia/Karachi',0,'conflict',1,?,?
    FROM profiles pr LEFT JOIN studio_pipeline_settings s ON s.profile_id=pr.id
    WHERE NOT EXISTS (SELECT 1 FROM destinations d WHERE d.id='dest_legacy_'||pr.id)`).run(stamp,stamp);

  // 2. One asset per legacy post.
  db.prepare(`
    INSERT OR IGNORE INTO reel_assets (
      id, brand_profile_id, kind, title, media_filename, media_hash, status,
      final_approved_at, final_approved_by, is_sample, legacy_post_id, created_at, updated_at)
    SELECT
      'asset_legacy_' || p.id, p.profile_id, p.media_type, p.title, p.media_filename, NULL,
      'legacy_unverified', NULL, NULL, p.is_sample, p.id, p.created_at, p.updated_at
    FROM posts p
  `).run();

  // 3. One destination post per legacy post, on that brand's default destination.
  //    Approval is deliberately NOT copied: approved_at and approved_by stay empty.
  db.prepare(`
    INSERT OR IGNORE INTO destination_posts (
      id, asset_id, destination_id, caption, hashtags, content_hash, status,
      queue_position, planned_at, approved_at, approved_by, idempotency_key,
      meta_post_id, meta_video_id, meta_permalink_url, needs_reconciliation,
      last_error, last_error_code, published_at, legacy_post_id, created_at, updated_at)
    SELECT
      'dp_legacy_' || p.id, 'asset_legacy_' || p.id, 'dest_legacy_' || p.profile_id,
      p.caption, p.hashtags, p.content_hash, ${LEGACY_STATUS_SQL},
      NULL, p.scheduled_for, NULL, NULL, 'legacy:' || p.idempotency_key,
      p.meta_post_id, p.meta_video_id, p.meta_permalink_url, p.needs_reconciliation,
      p.last_error, p.last_error_code, p.published_at, p.id, p.created_at, p.updated_at
    FROM posts p
  `).run();
}

export function ensureExternalAccountIndex(db:Database.Database): "created"|"exists"|"skipped_duplicates" {
 if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='uq_destinations_platform_external'").get())return 'exists';
 if(db.prepare("SELECT 1 FROM destinations WHERE external_id IS NOT NULL GROUP BY platform,external_id HAVING COUNT(*)>1 LIMIT 1").get())return 'skipped_duplicates';
 db.exec("CREATE UNIQUE INDEX IF NOT EXISTS uq_destinations_platform_external ON destinations(platform,external_id) WHERE external_id IS NOT NULL");
 return 'created';
}
