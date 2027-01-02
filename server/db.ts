import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { redactText, redactValue, sha256Hex } from './crypto.ts';
import { applyDestinationSchema } from './destinationSchema.ts';

export const DATA_DIR =
  (process.env['DATA_DIR'] || '').trim() ||
  (process.env['VERCEL'] ? (process.env.HOSTED_NEON_REVIEW === 'true' ? '/tmp/nadeem-studio-neon-review' : '/tmp/nadeem-studio-data') : path.resolve('data'));
export const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
export const DB_PATH = path.join(DATA_DIR, 'studio.db');

export type ConnectionStatus = 'disconnected' | 'unverified' | 'verified' | 'expired' | 'error';
export type PostMediaType = 'reel' | 'image' | 'text';
export type PostStage = 'production' | 'publishing';
export type PostStatus =
  | 'draft'
  | 'in_review'
  | 'approved'
  | 'scheduled'
  | 'publishing'
  | 'dry_run_verified'
  | 'published'
  | 'failed';
export type PublishMode = 'dry_run' | 'live';
export type LogLevel = 'info' | 'warn' | 'error';

export interface ProfileRow {
  id: string;
  name: string;
  platform: string;
  handle: string;
  page_id: string | null;
  page_name: string | null;
  page_category: string | null;
  page_link: string | null;
  avatar_url: string | null;
  followers_count: number | null;
  fan_count: number | null;
  token_encrypted: string | null;
  token_source: 'oauth' | 'manual' | null;
  token_expires_at: string | null;
  token_last_4: string | null;
  token_scopes_json: string;
  page_tasks_json: string;
  connection_status: ConnectionStatus;
  last_verified_at: string | null;
  last_error: string | null;
  is_default: number;
  created_at: string;
  updated_at: string;
}

export interface SafeProfile {
  id: string;
  name: string;
  platform: string;
  handle: string;
  page_id: string | null;
  page_name: string | null;
  page_category: string | null;
  page_link: string | null;
  avatar_url: string | null;
  followers_count: number | null;
  fan_count: number | null;
  has_token: boolean;
  token_source: 'oauth' | 'manual' | null;
  token_expires_at: string | null;
  token_last_4: string | null;
  token_scopes: string[];
  page_tasks: string[];
  connection_status: ConnectionStatus;
  last_verified_at: string | null;
  last_error: string | null;
  is_default: boolean;
  created_at: string;
  updated_at: string;
}

export interface PostRow {
  id: string;
  profile_id: string;
  title: string;
  caption: string;
  hashtags: string;
  media_type: PostMediaType;
  media_filename: string | null;
  media_original_name: string | null;
  media_mime: string | null;
  media_size_bytes: number | null;
  media_url: string | null;
  stage: PostStage;
  status: PostStatus;
  publish_mode: PublishMode;
  scheduled_for: string | null;
  approved_at: string | null;
  approved_by: string | null;
  idempotency_key: string;
  content_hash: string;
  retry_count: number;
  max_retries: number;
  next_retry_at: string | null;
  last_error: string | null;
  last_error_code: string | null;
  meta_video_id: string | null;
  meta_post_id: string | null;
  meta_permalink_url: string | null;
  published_at: string | null;
  upload_phase: string | null;
  metrics_views: number | null;
  metrics_reach: number | null;
  metrics_engagement: number | null;
  metrics_likes: number | null;
  metrics_comments: number | null;
  metrics_shares: number | null;
  metrics_avg_watch_ms: number | null;
  metrics_synced_at: string | null;
  metrics_source: 'api' | null;
  is_sample: number;
  needs_reconciliation: number;
  created_at: string;
  updated_at: string;
}

export interface PublishAttemptRow {
  id: string;
  post_id: string;
  attempt_number: number;
  mode: PublishMode;
  phase: string;
  outcome: 'success' | 'failed' | 'skipped' | 'blocked';
  http_status: number | null;
  meta_error_code: string | null;
  error_message: string | null;
  duration_ms: number | null;
  request_summary: string | null;
  response_summary: string | null;
  created_at: string;
}

export interface ActivityLogRow {
  id: string;
  level: LogLevel;
  category: string;
  profile_id: string | null;
  post_id: string | null;
  message: string;
  details_json: string | null;
  created_at: string;
}

let dbInstance: Database.Database | null = null;

export function ensureDataDirs(): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

export function getDb(customPath?: string): Database.Database {
  if (dbInstance && !customPath) return dbInstance;
  ensureDataDirs();
  const target = customPath ?? DB_PATH;
  const db = new Database(target);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  initSchema(db);
  if (!customPath) {
    if (!(process.env.VERCEL && process.env.HOSTED_NEON_REVIEW === 'true')) seedInitialData(db);
    dbInstance = db;
  }
  return db;
}

export function initSchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS profiles (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      platform TEXT NOT NULL DEFAULT 'facebook_page',
      handle TEXT NOT NULL DEFAULT '',
      page_id TEXT,
      page_name TEXT,
      page_category TEXT,
      page_link TEXT,
      avatar_url TEXT,
      followers_count INTEGER,
      fan_count INTEGER,
      token_encrypted TEXT,
      token_source TEXT,
      token_expires_at TEXT,
      token_last_4 TEXT,
      token_scopes_json TEXT NOT NULL DEFAULT '[]',
      page_tasks_json TEXT NOT NULL DEFAULT '[]',
      connection_status TEXT NOT NULL DEFAULT 'disconnected',
      last_verified_at TEXT,
      last_error TEXT,
      is_default INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS posts (
      id TEXT PRIMARY KEY,
      profile_id TEXT NOT NULL,
      title TEXT NOT NULL,
      caption TEXT NOT NULL DEFAULT '',
      hashtags TEXT NOT NULL DEFAULT '',
      media_type TEXT NOT NULL CHECK (media_type IN ('reel', 'image', 'text')),
      media_filename TEXT,
      media_original_name TEXT,
      media_mime TEXT,
      media_size_bytes INTEGER,
      media_url TEXT,
      stage TEXT NOT NULL DEFAULT 'production' CHECK (stage IN ('production', 'publishing')),
      status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','in_review','approved','scheduled','publishing','dry_run_verified','published','failed')),
      publish_mode TEXT NOT NULL DEFAULT 'dry_run' CHECK (publish_mode IN ('dry_run','live')),
      scheduled_for TEXT,
      approved_at TEXT,
      approved_by TEXT,
      idempotency_key TEXT NOT NULL UNIQUE,
      content_hash TEXT NOT NULL,
      retry_count INTEGER NOT NULL DEFAULT 0,
      max_retries INTEGER NOT NULL DEFAULT 3,
      next_retry_at TEXT,
      last_error TEXT,
      last_error_code TEXT,
      meta_video_id TEXT,
      meta_post_id TEXT,
      meta_permalink_url TEXT,
      published_at TEXT,
      upload_phase TEXT,
      metrics_views INTEGER,
      metrics_reach INTEGER,
      metrics_engagement INTEGER,
      metrics_likes INTEGER,
      metrics_comments INTEGER,
      metrics_shares INTEGER,
      metrics_avg_watch_ms INTEGER,
      metrics_synced_at TEXT,
      metrics_source TEXT,
      is_sample INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (profile_id) REFERENCES profiles(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_posts_profile_status ON posts(profile_id, status);
    CREATE INDEX IF NOT EXISTS idx_posts_stage ON posts(stage);
    CREATE INDEX IF NOT EXISTS idx_posts_content_hash ON posts(profile_id, content_hash);
    CREATE INDEX IF NOT EXISTS idx_posts_scheduled ON posts(status, scheduled_for);

    CREATE TABLE IF NOT EXISTS publish_attempts (
      id TEXT PRIMARY KEY,
      post_id TEXT NOT NULL,
      attempt_number INTEGER NOT NULL,
      mode TEXT NOT NULL,
      phase TEXT NOT NULL,
      outcome TEXT NOT NULL,
      http_status INTEGER,
      meta_error_code TEXT,
      error_message TEXT,
      duration_ms INTEGER,
      request_summary TEXT,
      response_summary TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_attempts_post ON publish_attempts(post_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS activity_logs (
      id TEXT PRIMARY KEY,
      level TEXT NOT NULL CHECK (level IN ('info', 'warn', 'error')),
      category TEXT NOT NULL,
      profile_id TEXT,
      post_id TEXT,
      message TEXT NOT NULL,
      details_json TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_logs_created ON activity_logs(created_at DESC);

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    -- Local production intake (Step 1 to Step 3). Moved here from server/production.ts so
    -- every module shares one schema definition and migrations run in one place.
    CREATE TABLE IF NOT EXISTS studio_intake (
      id TEXT PRIMARY KEY,
      profile_id TEXT NOT NULL,
      spec TEXT NOT NULL,
      stage TEXT NOT NULL DEFAULT 'intake',
      image TEXT,
      audio TEXT,
      post_id TEXT,
      planned_at TEXT,
      error TEXT,
      started_at TEXT,
      updated_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    -- Per-profile queue settings. production_target and publish_target are independent buffers.
    CREATE TABLE IF NOT EXISTS studio_pipeline_settings (
      profile_id TEXT PRIMARY KEY,
      target INTEGER NOT NULL DEFAULT 14,
      low INTEGER NOT NULL DEFAULT 25,
      render_auto INTEGER NOT NULL DEFAULT 0,
      publish_auto INTEGER NOT NULL DEFAULT 0,
      render_refilling INTEGER NOT NULL DEFAULT 0,
      publish_refilling INTEGER NOT NULL DEFAULT 0,
      times TEXT NOT NULL DEFAULT '09:00,20:00'
    );

    -- Explicit, content-bound approvals. An approval is valid only while its content_hash
    -- matches the post's current content_hash and invalidated_at is NULL.
    CREATE TABLE IF NOT EXISTS approvals (
      id TEXT PRIMARY KEY,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      action TEXT NOT NULL CHECK (action IN ('intake_approve','final_approve','queue_approve','live_consent')),
      actor TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      note TEXT,
      created_at TEXT NOT NULL,
      invalidated_at TEXT,
      invalidated_reason TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_approvals_entity ON approvals(entity_id, action, invalidated_at);
  `);
  addColumnIfMissing(db, 'posts', 'needs_reconciliation', 'INTEGER NOT NULL DEFAULT 0');
  addColumnIfMissing(db, 'studio_intake', 'revision_note', 'TEXT');
  addColumnIfMissing(db, 'studio_intake', 'attempt_count', 'INTEGER NOT NULL DEFAULT 0');
  addColumnIfMissing(db, 'studio_intake', 'render_finished_at', 'TEXT');
  // Add all three queue columns first, then carry the old values over once (only on the first upgrade).
  const addedTargets = addColumnIfMissing(db, 'studio_pipeline_settings', 'production_target', 'INTEGER NOT NULL DEFAULT 14');
  addColumnIfMissing(db, 'studio_pipeline_settings', 'publish_target', 'INTEGER NOT NULL DEFAULT 14');
  addColumnIfMissing(db, 'studio_pipeline_settings', 'low_water_pct', 'INTEGER NOT NULL DEFAULT 25');
  if (addedTargets) {
    // One-time carry-over: the old single "target" and "low" values become the new per-buffer values.
    db.exec(`UPDATE studio_pipeline_settings SET production_target = target, publish_target = target,
      low_water_pct = CASE WHEN low <= 17 THEN 10 ELSE 25 END`);
  }
  // Phase A multi-destination tables: additive only, idempotent, safe on every start.
  applyDestinationSchema(db);
  // Prevent accidental destructive SQL through the Studio connection, even if a future route
  // attempts to delete content or history. Recovery/retention is handled through offline backups.
  // A privileged OS/SQLite administrator can still alter the database: this is app-level protection.
  const protectedTables = ['profiles','posts','publish_attempts','activity_logs','settings',
    'studio_intake','studio_pipeline_settings','approvals','destinations','reel_assets',
    'destination_posts','cross_brand_grants'];
  for (const table of protectedTables) {
    db.exec(`CREATE TRIGGER IF NOT EXISTS protect_delete_${table}
      BEFORE DELETE ON ${table}
      BEGIN SELECT RAISE(ABORT,'Studio delete protection is ON. Records are preserved.'); END;`);
  }
  db.pragma('recursive_triggers = ON');
}

// SQLite has no "ADD COLUMN IF NOT EXISTS", so check PRAGMA table_info first.
// Safe to run on every start: it is a no-op once the column exists.
// Returns true only when the column was added by this call.
function addColumnIfMissing(db: Database.Database, table: string, column: string, definition: string): boolean {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (cols.some((c) => c.name === column)) return false;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  return true;
}

export function computeContentHash(params: {
  profileId: string;
  mediaType: string;
  title: string;
  caption: string;
  hashtags: string;
  mediaOriginalName?: string | null;
  mediaSizeBytes?: number | null;
}): string {
  const normalized = JSON.stringify({
    profileId: params.profileId,
    mediaType: params.mediaType,
    title: params.title.trim().toLowerCase(),
    caption: params.caption.trim().toLowerCase(),
    hashtags: params.hashtags.trim().toLowerCase(),
    mediaName: (params.mediaOriginalName || '').toLowerCase(),
    mediaSize: params.mediaSizeBytes || 0,
  });
  return sha256Hex(normalized);
}

export function seedInitialData(db: Database.Database): void {
  const now = new Date().toISOString();
  const envDryRun = (process.env['DRY_RUN_MODE'] ?? 'true').toLowerCase() !== 'false';
  const defaultSettings: Array<[string, string]> = [
    ['dry_run_mode', envDryRun ? 'true' : 'false'],
    ['meta_graph_api_version', (process.env['META_GRAPH_API_VERSION'] || 'v27.0').trim()],
    ['default_timezone', 'UTC'],
    ['max_retries', '3'],
  ];

  const insertSetting = db.prepare(
    'INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES (?, ?, ?)',
  );
  for (const [k, v] of defaultSettings) {
    insertSetting.run(k, v, now);
  }

  const profileCount = (db.prepare('SELECT COUNT(*) AS count FROM profiles').get() as { count: number }).count;
  if (profileCount === 0) {
    const profileId = 'profile_nadeem_says';
    db.prepare(`
      INSERT INTO profiles (
        id, name, platform, handle, page_id, page_name, page_category, page_link,
        avatar_url, followers_count, fan_count, token_encrypted, token_source,
        token_expires_at, token_last_4, token_scopes_json, page_tasks_json,
        connection_status, last_verified_at, last_error, is_default, created_at, updated_at
      ) VALUES (?, ?, 'facebook_page', ?, NULL, NULL, 'Creator / Public Figure', NULL, ?, NULL, NULL, NULL, NULL, NULL, NULL, '[]', '[]', 'disconnected', NULL, NULL, 1, ?, ?)
    `).run(
      profileId,
      'NadeeM Says',
      '@nadeemsays',
      '/src/assets/images/nadeem_says_avatar_1798416921895.jpg',
      now,
      now,
    );

    const insertPost = db.prepare(`
      INSERT INTO posts (
        id, profile_id, title, caption, hashtags, media_type,
        media_filename, media_original_name, media_mime, media_size_bytes, media_url,
        stage, status, publish_mode, scheduled_for, approved_at, approved_by,
        idempotency_key, content_hash, retry_count, max_retries, is_sample,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, NULL, ?, ?, ?, 'dry_run', NULL, ?, ?, ?, ?, 0, 3, 1, ?, ?)
    `);

    const reelCaption =
      'A quick look inside the new production-to-publishing workflow for NadeeM Says. Every Reel is staged, previewed, approved, and validated in dry-run mode before reaching the Meta Graph API.';
    const reelTags = '#NadeeMSays #BehindTheScenes #ContentWorkflow #Reels';
    insertPost.run(
      'sample_reel_workflow',
      profileId,
      'Behind the Scenes: Studio Workflow',
      reelCaption,
      reelTags,
      'reel',
      'studio-workflow-cover-sample.jpg',
      'image/jpeg',
      '/src/assets/images/reel_draft_cover_1798416919680.jpg',
      'production',
      'draft',
      null,
      null,
      'idem_sample_reel_workflow',
      computeContentHash({
        profileId,
        mediaType: 'reel',
        title: 'Behind the Scenes: Studio Workflow',
        caption: reelCaption,
        hashtags: reelTags,
      }),
      now,
      now,
    );

    const featureCaption =
      'Launching NadeeM Studio for direct Facebook Page and Reels publishing. Official Meta OAuth, encrypted Page tokens, approval gates, dry-run validation, and real Graph API analytics — with zero third-party scheduling dependency.';
    const featureTags = '#NadeeMStudio #MetaGraphAPI #CreatorTools #Launch';
    insertPost.run(
      'sample_feature_launch',
      profileId,
      'Feature Post: Direct Meta Publishing Studio',
      featureCaption,
      featureTags,
      'image',
      'feature-post-visual.jpg',
      'image/jpeg',
      '/src/assets/images/feature_post_visual_1798416921667.jpg',
      'production',
      'in_review',
      null,
      null,
      'idem_sample_feature_launch',
      computeContentHash({
        profileId,
        mediaType: 'image',
        title: 'Feature Post: Direct Meta Publishing Studio',
        caption: featureCaption,
        hashtags: featureTags,
      }),
      now,
      now,
    );

    const dryRunCaption =
      'Zero accidental posts, zero invented numbers. Production drafts stay completely separate from publishing until explicitly approved and verified against real Meta Graph API endpoints.';
    const dryRunTags = '#DryRunFirst #VerifiedMetrics #SocialPublishing';
    insertPost.run(
      'sample_feature_dryrun',
      profileId,
      'Feature Post: Dry-Run First & Real Metrics',
      dryRunCaption,
      dryRunTags,
      'text',
      null,
      null,
      null,
      'publishing',
      'approved',
      now,
      'Studio seed (sample)',
      'idem_sample_feature_dryrun',
      computeContentHash({
        profileId,
        mediaType: 'text',
        title: 'Feature Post: Dry-Run First & Real Metrics',
        caption: dryRunCaption,
        hashtags: dryRunTags,
      }),
      now,
      now,
    );

    logActivity(db, {
      level: 'info',
      category: 'system',
      profileId,
      message:
        'Studio initialized in dry-run mode. NadeeM Says profile is disconnected until Meta OAuth or a manual Page token is verified.',
    });
  }
}

export function toSafeProfile(row: ProfileRow): SafeProfile {
  let scopes: string[] = [];
  let tasks: string[] = [];
  try {
    scopes = JSON.parse(row.token_scopes_json || '[]') as string[];
  } catch {
    scopes = [];
  }
  try {
    tasks = JSON.parse(row.page_tasks_json || '[]') as string[];
  } catch {
    tasks = [];
  }

  return {
    id: row.id,
    name: row.name,
    platform: row.platform,
    handle: row.handle,
    page_id: row.page_id,
    page_name: row.page_name,
    page_category: row.page_category,
    page_link: row.page_link,
    avatar_url: row.avatar_url,
    followers_count: row.followers_count,
    fan_count: row.fan_count,
    has_token: Boolean(row.token_encrypted),
    token_source: row.token_source,
    token_expires_at: row.token_expires_at,
    token_last_4: row.token_last_4,
    token_scopes: scopes,
    page_tasks: tasks,
    connection_status: row.connection_status,
    last_verified_at: row.last_verified_at,
    last_error: row.last_error,
    is_default: Boolean(row.is_default),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function logActivity(
  db: Database.Database,
  entry: {
    level: LogLevel;
    category: string;
    profileId?: string | null;
    postId?: string | null;
    message: string;
    details?: unknown;
  },
): void {
  const id = `log_${crypto.randomUUID()}`;
  const cleanMessage = redactText(entry.message).slice(0, 1500);
  const cleanDetails =
    entry.details === undefined ? null : JSON.stringify(redactValue(entry.details));
  db.prepare(`
    INSERT INTO activity_logs (id, level, category, profile_id, post_id, message, details_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    entry.level,
    entry.category,
    entry.profileId ?? null,
    entry.postId ?? null,
    cleanMessage,
    cleanDetails,
    new Date().toISOString(),
  );
}

export function getSetting(db: Database.Database, key: string, fallback = ''): string {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as
    | { value: string }
    | undefined;
  return row ? row.value : fallback;
}

export function setSetting(db: Database.Database, key: string, value: string): void {
  db.prepare(
    'INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
  ).run(key, value, new Date().toISOString());
}

export function isDryRunEnabled(db: Database.Database): boolean {
  const envRaw = (process.env['DRY_RUN_MODE'] ?? '').trim().toLowerCase();
  // Enforced server-side publishing lock: DRY_RUN_MODE=true (or omitted on Vercel) cannot be overridden via UI or DB.
  if (envRaw === 'true' || envRaw === '1' || envRaw === 'yes') return true;
  if (envRaw === '' && process.env['VERCEL']) return true;
  return getSetting(db, 'dry_run_mode', 'true') !== 'false';
}

export function getMetaApiVersion(db: Database.Database): string {
  const fromEnv = (process.env['META_GRAPH_API_VERSION'] || '').trim();
  if (/^v\d+\.\d+$/.test(fromEnv)) return fromEnv;
  const fromDb = getSetting(db, 'meta_graph_api_version', 'v27.0').trim();
  return /^v\d+\.\d+$/.test(fromDb) ? fromDb : 'v27.0';
}

