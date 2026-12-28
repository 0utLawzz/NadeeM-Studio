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

export interface Profile {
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

export interface DiscoveredPage {
  id: string;
  name: string;
  category: string | null;
  link: string | null;
  picture_url: string | null;
  followers_count: number | null;
  fan_count: number | null;
  tasks: string[];
  can_publish: boolean;
  can_analyze: boolean;
}

export interface Post {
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
  created_at: string;
  updated_at: string;
}

export interface PublishAttempt {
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

export interface ActivityLog {
  id: string;
  level: LogLevel;
  category: string;
  profile_id: string | null;
  post_id: string | null;
  message: string;
  details_json: string | null;
  created_at: string;
}

export interface EnvReadiness {
  meta_app_id_set: boolean;
  meta_app_secret_set: boolean;
  token_encryption_key_persistent: boolean;
  token_encryption_source: 'env_hex' | 'env_passphrase' | 'ephemeral_memory';
  app_url_set: boolean;
  app_url: string;
  redirect_uri: string;
  meta_graph_api_version: string;
  dry_run_mode: boolean;
  dry_run_env_locked?: boolean;
  database_backend?: 'postgres_ready' | 'sqlite_local';
  postgres_configured?: boolean;
  storage_backend?: 'vercel_blob' | 'local_disk';
  blob_storage_configured?: boolean;
  cron_secret_set?: boolean;
  admin_auth_mode?: 'env_passcode' | 'claimed_hash' | 'needs_setup';
  vercel_runtime?: boolean;
}

export interface OverviewResponse {
  env: EnvReadiness;
  profiles: Profile[];
  counts: {
    total: number;
    production: number;
    publishing_queue: number;
    drafts: number;
    in_review: number;
    approved: number;
    scheduled: number;
    dry_run_verified: number;
    published: number;
    failed: number;
  };
  metrics: {
    synced_posts: number;
    total_views: number | null;
    total_reach: number | null;
    total_engagement: number | null;
  };
  recent_logs: ActivityLog[];
}

export interface SetupChecklist {
  env: EnvReadiness;
  required_permissions: string[];
  optional_permissions: string[];
  required_env_vars: Array<{
    name: string;
    configured: boolean;
    description: string;
  }>;
  endpoints: Record<string, string>;
  manual_steps: string[];
}

export interface StudioSettings {
  dry_run_mode: boolean;
  meta_graph_api_version: string;
  default_timezone: string;
  max_retries: number;
}
