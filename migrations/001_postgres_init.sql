-- NadeeM Studio PostgreSQL Schema (Compatible with Neon, Supabase, and Vercel Postgres free tiers)
-- Run once against DATABASE_URL before enabling persistent Vercel Preview/Production deployment.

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
  token_expires_at TIMESTAMPTZ,
  token_last_4 TEXT,
  token_scopes_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  page_tasks_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  connection_status TEXT NOT NULL DEFAULT 'disconnected'
    CHECK (connection_status IN ('disconnected','unverified','verified','expired','error')),
  last_verified_at TIMESTAMPTZ,
  last_error TEXT,
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS posts (
  id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  caption TEXT NOT NULL DEFAULT '',
  hashtags TEXT NOT NULL DEFAULT '',
  media_type TEXT NOT NULL CHECK (media_type IN ('reel', 'image', 'text')),
  media_filename TEXT,
  media_original_name TEXT,
  media_mime TEXT,
  media_size_bytes BIGINT,
  media_url TEXT,
  stage TEXT NOT NULL DEFAULT 'production' CHECK (stage IN ('production', 'publishing')),
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','in_review','approved','scheduled','publishing','dry_run_verified','published','failed')),
  publish_mode TEXT NOT NULL DEFAULT 'dry_run' CHECK (publish_mode IN ('dry_run','live')),
  scheduled_for TIMESTAMPTZ,
  approved_at TIMESTAMPTZ,
  approved_by TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  content_hash TEXT NOT NULL,
  retry_count INTEGER NOT NULL DEFAULT 0,
  max_retries INTEGER NOT NULL DEFAULT 3,
  next_retry_at TIMESTAMPTZ,
  last_error TEXT,
  last_error_code TEXT,
  meta_video_id TEXT,
  meta_post_id TEXT,
  meta_permalink_url TEXT,
  published_at TIMESTAMPTZ,
  upload_phase TEXT,
  metrics_views BIGINT,
  metrics_reach BIGINT,
  metrics_engagement BIGINT,
  metrics_likes BIGINT,
  metrics_comments BIGINT,
  metrics_shares BIGINT,
  metrics_avg_watch_ms BIGINT,
  metrics_synced_at TIMESTAMPTZ,
  metrics_source TEXT,
  is_sample BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_posts_profile_status ON posts(profile_id, status);
CREATE INDEX IF NOT EXISTS idx_posts_stage ON posts(stage);
CREATE INDEX IF NOT EXISTS idx_posts_content_hash ON posts(profile_id, content_hash);
CREATE INDEX IF NOT EXISTS idx_posts_scheduled ON posts(status, scheduled_for);

CREATE TABLE IF NOT EXISTS publish_attempts (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  attempt_number INTEGER NOT NULL,
  mode TEXT NOT NULL,
  phase TEXT NOT NULL,
  outcome TEXT NOT NULL,
  http_status INTEGER,
  meta_error_code TEXT,
  error_message TEXT,
  duration_ms INTEGER,
  request_summary JSONB,
  response_summary JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_attempts_post ON publish_attempts(post_id, created_at DESC);

CREATE TABLE IF NOT EXISTS activity_logs (
  id TEXT PRIMARY KEY,
  level TEXT NOT NULL CHECK (level IN ('info', 'warn', 'error')),
  category TEXT NOT NULL,
  profile_id TEXT,
  post_id TEXT,
  message TEXT NOT NULL,
  details_json JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_logs_created ON activity_logs(created_at DESC);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Seed initial disconnected NadeeM Says profile
INSERT INTO profiles (id, name, platform, handle, page_category, connection_status, is_default)
VALUES ('profile_nadeem_says', 'NadeeM Says', 'facebook_page', '@nadeemsays', 'Creator / Public Figure', 'disconnected', TRUE)
ON CONFLICT (id) DO NOTHING;

-- Default safe settings (hard DRY_RUN_MODE env lock still overrides this at runtime)
INSERT INTO settings (key, value) VALUES
  ('dry_run_mode', 'true'),
  ('meta_graph_api_version', 'v27.0'),
  ('default_timezone', 'UTC'),
  ('max_retries', '3')
ON CONFLICT (key) DO NOTHING;
