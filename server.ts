import 'dotenv/config';
import { registerProductionRoutes } from './server/production.ts';
import { registerDestinationRoutes } from './server/destinationRoutes.ts';
import { managedByDestination } from './server/destinations.ts';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import cookieParser from 'cookie-parser';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import multer from 'multer';
import { z } from 'zod';
import {
  decryptSecret,
  encryptSecret,
  getEncryptionKey,
  getTokenLast4,
  redactText,
  redactValue,
} from './server/crypto.ts';
import {
  UPLOADS_DIR,
  computeContentHash,
  ensureDataDirs,
  getDb,
  getMetaApiVersion,
  getSetting,
  isDryRunEnabled,
  logActivity,
  setSetting,
  toSafeProfile,
  type ActivityLogRow,
  type PostRow,
  type ProfileRow,
  type PublishAttemptRow,
} from './server/db.ts';
import {
  MetaApiError,
  OPTIONAL_META_SCOPES,
  REQUIRED_META_SCOPES,
  buildMetaOAuthUrl,
  checkReelStatus,
  discoverPages,
  exchangeCodeForUserToken,
  exchangeForLongLivedToken,
  fetchPostMetricsFromMeta,
  verifyMetaAppCredentials,
  verifyPageToken,
} from './server/metaClient.ts';
import {
  SESSION_COOKIE_NAME,
  STATE_COOKIE_NAME,
  consumeOAuthState,
  createOAuthSession,
  createOAuthState,
  deleteOAuthSession,
  getAppUrl,
  getOAuthSession,
  getRedirectUri,
  isAllowedRequestOrigin,
  isTrustedMutationOrigin,
  renderOAuthCallbackHtml,
  storeSessionPages,
} from './server/oauthHelpers.ts';
import {
  claimInitialAdminPassword,
  createAdminSession,
  getAuthSetupState,
  isCronAuthorized,
  isHardDryRunLocked,
  revokeAdminBearer,
  validateAdminBearer,
  verifyAdminLogin,
} from './server/auth.ts';
import {
  getActiveStorageBackend,
  uploadMediaObject,
} from './server/mediaStorage.ts';
import { isPostgresConfigured } from './server/postgresStore.ts';
import { hostedNeonReview, prepareHostedNeonReview, hostedMediaUrl } from './server/hostedNeonReview.ts';
import { clearReconciliationFlag, executePostPublish, recoverInterruptedPublishing, resolveSafeUploadPath } from './server/publisher.ts';
import { hasValidApproval, invalidatePostApprovals, isDemoOrSample, recordApproval } from './server/approvals.ts';
import { runSchedulerTick, startScheduler } from './server/scheduler.ts';

ensureDataDirs();
const db = getDb();
// Posts left in 'publishing' by a crash are marked for a manual Facebook check. They are never auto-retried.
recoverInterruptedPublishing(db);
if (!process.env['VERCEL'] && process.env['DISABLE_IN_PROCESS_SCHEDULER'] !== 'true') {
  startScheduler(db);
}

const app = express();
// Required so Express trusts X-Forwarded-Proto: https behind AI Studio Nginx proxy for Secure cookies
app.set('trust proxy', 1);
app.use(express.json({ limit: '2mb' }));
app.use(cookieParser());
// Hosted evaluation is deliberately read-only until durable storage and worker integration ship.
// Never accept admin setup, OAuth callbacks, uploads, schedules or publishing on temporary SQLite.
if (process.env['VERCEL']) {
  app.use((req, res, next) => {
    if (req.path === '/api/health' && req.method === 'GET') { next(); return; }
    res.setHeader('Cache-Control', 'no-store');
    const configured = (process.env['STUDIO_ADMIN_PASSCODE'] || '').trim().length >= 10;
    if (!configured) { res.status(503).json({ error: 'Hosted Studio is locked until an administrator passcode is configured.' }); return; }
    const authWrite = req.method === 'POST' && ['/api/studio-auth/login', '/api/studio-auth/logout'].includes(req.path);
    const requestPath = req.path.toLowerCase();
    const blockedRead = ['/auth', '/api/auth', '/api/cron', '/api/youtube'].some(prefix => requestPath === prefix || requestPath.startsWith(prefix + '/'));
    if (!authWrite && (req.method !== 'GET' || blockedRead)) {
      res.status(503).json({ error: 'Hosted evaluation is read-only. Use Local Studio for production, account connections and posting.' }); return;
    }
    next();
  });
}
// Secret configuration, databases and repository files are never web resources.
app.use((req,res,next)=>{
  if (/^\/(?:\.env(?:[./]|$)|\.git(?:[./]|$)|data(?:\/|$)|backups(?:\/|$))/i.test(req.path)) {
    res.status(404).json({error:'Not found.'}); return;
  }
  next();
});

const BASE_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: true,
  sameSite: 'none' as const,
  path: '/',
};

const STATE_COOKIE_BASE = {
  httpOnly: true,
  secure: true,
  sameSite: 'none' as const,
  path: '/auth/callback',
};

const ALLOWED_MEDIA_MIMES: Record<string, string> = {
  'video/mp4': '.mp4',
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
};

const uploadStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    ensureDataDirs();
    cb(null, UPLOADS_DIR);
  },
  filename: (_req, file, cb) => {
    const extFromMime = ALLOWED_MEDIA_MIMES[file.mimetype];
    const ext = extFromMime || path.extname(file.originalname).toLowerCase();
    cb(null, `${Date.now()}_${crypto.randomBytes(12).toString('hex')}${ext}`);
  },
});

const uploadMiddleware = multer({
  storage: uploadStorage,
  limits: { fileSize: 100 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const okMime = Boolean(ALLOWED_MEDIA_MIMES[file.mimetype]);
    const okExt = ['.mp4', '.jpg', '.jpeg', '.png', '.webp'].includes(ext);
    if (!okMime || !okExt) {
      cb(new Error('Only MP4 videos and JPG, PNG, or WEBP images are supported.'));
      return;
    }
    cb(null, true);
  },
});

function requireSameOrigin(req: Request, res: Response, next: NextFunction): void {
  if (!isTrustedMutationOrigin(req.headers.origin)) {
    res.status(403).json({ error: 'Forbidden request origin.' });
    return;
  }
  next();
}

function getEnvReadiness() {
  const encryption = getEncryptionKey().status;
  const authState = getAuthSetupState(db);
  return {
    meta_app_id_set: Boolean((process.env['META_APP_ID'] || '').trim()),
    meta_app_secret_set: Boolean((process.env['META_APP_SECRET'] || '').trim()),
    token_encryption_key_persistent: encryption.persistent,
    token_encryption_source: encryption.source,
    app_url_set: Boolean((process.env['APP_URL'] || '').trim()),
    app_url: getAppUrl(),
    redirect_uri: getRedirectUri('/auth/callback'),
    meta_graph_api_version: getMetaApiVersion(db),
    dry_run_mode: isDryRunEnabled(db),
    dry_run_env_locked: isHardDryRunLocked(),
    database_backend: isPostgresConfigured() ? 'postgres_ready' : 'sqlite_local',
    postgres_configured: isPostgresConfigured(),
    storage_backend: getActiveStorageBackend(),
    blob_storage_configured: getActiveStorageBackend() === 'vercel_blob',
    cron_secret_set: (process.env['CRON_SECRET'] || '').trim().length >= 16,
    admin_auth_mode: authState.mode,
    vercel_runtime: Boolean(process.env['VERCEL']),
  };
}

// Public health check
app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    service: 'nadeem-studio',
    hosted_preview: Boolean(process.env['VERCEL']),
    ...(process.env['VERCEL'] ? { durable_storage_ready: false, neon_review_configured: hostedNeonReview } : {}),
    dry_run_mode: isDryRunEnabled(db),
    dry_run_env_locked: isHardDryRunLocked(),
    storage_backend: getActiveStorageBackend(),
    postgres_configured: isPostgresConfigured(),
  });
});

// Durable scheduled-job endpoint (Vercel Cron / external cron with Authorization: Bearer $CRON_SECRET)
app.all('/api/cron/publish', async (req, res) => {
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed.' });
    return;
  }
  if (!isCronAuthorized(req.headers.authorization)) {
    res.status(401).json({ error: 'Unauthorized cron request.' });
    return;
  }
  try {
    await runSchedulerTick(db);
    logActivity(db, {
      level: 'info',
      category: 'cron',
      message: `Durable scheduled tick completed (${isDryRunEnabled(db) ? 'Dry-Run Mode' : 'Live Confirm Mode'}).`,
    });
    res.json({
      ok: true,
      dry_run_mode: isDryRunEnabled(db),
      executed_at: new Date().toISOString(),
    });
  } catch (err) {
    res.status(500).json({
      error: redactText(err instanceof Error ? err.message : 'Cron execution failed.'),
    });
  }
});

// HttpOnly same-origin media cookie: native video/image tags cannot add Authorization headers.
const STUDIO_MEDIA_COOKIE='studio_media_session';
const mediaCookieOptions = { httpOnly:true, sameSite:'strict' as const, secure: (process.env['APP_URL']||'').startsWith('https:'), path:'/api/media' };
// Studio dashboard authentication routes (public before auth gate)
app.get('/api/studio-auth/status', (req, res) => {
  const setup = getAuthSetupState(db);
  const session = validateAdminBearer(req.headers.authorization);
  res.json({
    setup_mode: setup.mode,
    configured: setup.configured,
    authenticated: session.authenticated,
    expires_at: session.expiresAt,
  });
});

app.post('/api/studio-auth/setup', requireSameOrigin, (req, res) => {
  const schema = z.object({ passcode: z.string().min(10).max(128) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Passcode must be at least 10 characters.' });
    return;
  }
  const claimed = claimInitialAdminPassword(db, parsed.data.passcode);
  if (!claimed.ok) {
    res.status(409).json({ error: claimed.error || 'Already configured.' });
    return;
  }
  const session = createAdminSession('Studio Owner');
  logActivity(db, {
    level: 'info',
    category: 'security',
    message: 'Initial Studio admin passcode was claimed and hashed with scrypt.',
  });
  res.cookie(STUDIO_MEDIA_COOKIE,session.token,{...mediaCookieOptions,expires:new Date(session.expiresAt)});
  res.status(201).json({ ok: true, token: session.token, expires_at: session.expiresAt });
});

app.post('/api/studio-auth/login', requireSameOrigin, (req, res) => {
  const schema = z.object({ passcode: z.string().min(1).max(128) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Enter your Studio passcode.' });
    return;
  }
  if (!verifyAdminLogin(db, parsed.data.passcode)) {
    logActivity(db, {
      level: 'warn',
      category: 'security',
      message: 'Failed Studio admin sign-in attempt.',
    });
    res.status(401).json({ error: 'Invalid Studio passcode.' });
    return;
  }
  const session = createAdminSession('Studio Admin');
  res.cookie(STUDIO_MEDIA_COOKIE,session.token,{...mediaCookieOptions,expires:new Date(session.expiresAt)});
  res.json({ ok: true, token: session.token, expires_at: session.expiresAt });
});

app.post('/api/studio-auth/logout', requireSameOrigin, (req, res) => {
  revokeAdminBearer(req.headers.authorization);
  res.clearCookie(STUDIO_MEDIA_COOKIE,mediaCookieOptions);
  res.json({ ok: true });
});

// Safe uploaded media streaming with strict path confinement (supports local preview <img>/<video>)
app.get('/api/media/:filename', async (req, res) => {
  const session=validateAdminBearer(req.headers.authorization || (req.cookies?.[STUDIO_MEDIA_COOKIE] ? 'Bearer '+req.cookies[STUDIO_MEDIA_COOKIE] : undefined));
  if(!session.authenticated){res.status(401).json({error:'Authentication required.'});return;}
  res.setHeader('Cache-Control','private, no-store');
  try {
    const raw = req.params['filename'] || '';
    if (!raw || raw.startsWith('.') || raw.includes('..') || raw.includes('/') || raw.includes('\\')) {
      res.status(400).json({ error: 'Invalid media filename.' });
      return;
    }
    if (hostedNeonReview) {
      await prepareHostedNeonReview(db);
      const url = hostedMediaUrl(raw);
      if (!url) { res.status(404).json({error:'Media file not found.'}); return; }
      res.setHeader('Referrer-Policy','no-referrer');
      res.redirect(302,url); return;
    }
    const resolved = resolveSafeUploadPath(raw);
    if (!fs.existsSync(resolved)) {
      res.status(404).json({ error: 'Media file not found.' });
      return;
    }
    const stat=fs.lstatSync(resolved);
    const safeBase=fs.realpathSync(UPLOADS_DIR);
    const actual=fs.realpathSync(resolved);
    if(!stat.isFile()||stat.isSymbolicLink()||!actual.startsWith(safeBase+path.sep)){
      res.status(404).json({error:'Media file not found.'});return;
    }
    res.sendFile(actual);
  } catch {
    res.status(400).json({ error: 'Invalid media request.' });
  }
});

// Enforce server-side admin authorization on all remaining sensitive /api/* routes
app.use('/api', async (req, res, next) => {
  const session = validateAdminBearer(req.headers.authorization);
  if (!session.authenticated) {
    res.status(401).json({ error: 'Authentication required. Please sign in to NadeeM Studio.' });
    return;
  }
  // Audit records use this verified name, never a name sent in the request body.
  res.locals['actor'] = session.actor || 'Studio Admin';
  if (hostedNeonReview) {
    try { await prepareHostedNeonReview(db); } catch { res.status(503).json({error:'Neon private review data is unavailable.'}); return; }
  }
  next();
});

registerProductionRoutes(app, requireSameOrigin);
registerDestinationRoutes(app, requireSameOrigin);
// Overview dashboard stats (strictly real counts & synced-only metrics)
app.get('/api/overview', (req, res) => {
  const profileId = typeof req.query['profileId'] === 'string' ? req.query['profileId'] : null;
  const profiles = (
    db.prepare('SELECT * FROM profiles ORDER BY is_default DESC, created_at ASC').all() as ProfileRow[]
  ).map(toSafeProfile);

  const whereClause = profileId ? 'WHERE profile_id = ?' : '';
  const whereArgs = profileId ? [profileId] : [];

  const counts = db
    .prepare(
      `SELECT
         COUNT(*) AS total,
         SUM(CASE WHEN stage = 'production' THEN 1 ELSE 0 END) AS production,
         SUM(CASE WHEN stage = 'publishing' THEN 1 ELSE 0 END) AS publishing_queue,
         SUM(CASE WHEN status = 'draft' THEN 1 ELSE 0 END) AS drafts,
         SUM(CASE WHEN status = 'in_review' THEN 1 ELSE 0 END) AS in_review,
         SUM(CASE WHEN status = 'approved' THEN 1 ELSE 0 END) AS approved,
         SUM(CASE WHEN status = 'scheduled' THEN 1 ELSE 0 END) AS scheduled,
         SUM(CASE WHEN status = 'dry_run_verified' THEN 1 ELSE 0 END) AS dry_run_verified,
         SUM(CASE WHEN status = 'published' THEN 1 ELSE 0 END) AS published,
         SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed
       FROM posts ${whereClause}`,
    )
    .get(...whereArgs) as Record<string, number | null>;

  const syncedMetrics = db
    .prepare(
      `SELECT
         COUNT(*) AS synced_posts,
         SUM(metrics_views) AS total_views,
         SUM(metrics_reach) AS total_reach,
         SUM(metrics_engagement) AS total_engagement
       FROM posts
       ${profileId ? 'WHERE profile_id = ? AND' : 'WHERE'} status = 'published' AND metrics_source = 'api'`,
    )
    .get(...whereArgs) as {
    synced_posts: number;
    total_views: number | null;
    total_reach: number | null;
    total_engagement: number | null;
  };

  const recentLogs = db
    .prepare(
      `SELECT * FROM activity_logs
       ${profileId ? 'WHERE profile_id = ?' : ''}
       ORDER BY created_at DESC LIMIT 8`,
    )
    .all(...whereArgs) as ActivityLogRow[];

  res.json({
    env: getEnvReadiness(),
    profiles,
    counts: {
      total: counts['total'] ?? 0,
      production: counts['production'] ?? 0,
      publishing_queue: counts['publishing_queue'] ?? 0,
      drafts: counts['drafts'] ?? 0,
      in_review: counts['in_review'] ?? 0,
      approved: counts['approved'] ?? 0,
      scheduled: counts['scheduled'] ?? 0,
      dry_run_verified: counts['dry_run_verified'] ?? 0,
      published: counts['published'] ?? 0,
      failed: counts['failed'] ?? 0,
    },
    metrics: {
      synced_posts: syncedMetrics.synced_posts,
      total_views: syncedMetrics.synced_posts > 0 ? syncedMetrics.total_views : null,
      total_reach: syncedMetrics.synced_posts > 0 ? syncedMetrics.total_reach : null,
      total_engagement: syncedMetrics.synced_posts > 0 ? syncedMetrics.total_engagement : null,
    },
    recent_logs: recentLogs,
  });
});

// ========================
// Brand Profiles API
// ========================
const createProfileSchema = z.object({
  name: z.string().trim().min(2).max(80),
  handle: z.string().trim().max(80).optional().default(''),
  page_category: z.string().trim().max(80).optional().default('Brand Page'),
});

app.get('/api/profiles', (_req, res) => {
  const rows = db
    .prepare('SELECT * FROM profiles ORDER BY is_default DESC, created_at ASC')
    .all() as ProfileRow[];
  res.json({ profiles: rows.map(toSafeProfile) });
});

app.post('/api/profiles', requireSameOrigin, (req, res) => {
  const parsed = createProfileSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid profile data.' });
    return;
  }
  const now = new Date().toISOString();
  const id = `profile_${crypto.randomBytes(6).toString('hex')}`;
  const handle =
    parsed.data.handle ||
    `@${parsed.data.name.toLowerCase().replace(/[^a-z0-9]/g, '')}`;

  db.prepare(`
    INSERT INTO profiles (
      id, name, platform, handle, page_category, connection_status,
      is_default, created_at, updated_at
    ) VALUES (?, ?, 'facebook_page', ?, ?, 'disconnected', 0, ?, ?)
  `).run(id, parsed.data.name, handle, parsed.data.page_category, now, now);

  logActivity(db, {
    level: 'info',
    category: 'profile',
    profileId: id,
    message: `Added brand profile "${parsed.data.name}" (${handle}).`,
  });

  const created = db.prepare('SELECT * FROM profiles WHERE id = ?').get(id) as ProfileRow;
  res.status(201).json({ profile: toSafeProfile(created) });
});

app.patch('/api/profiles/:id', requireSameOrigin, (req, res) => {
  const id = req.params['id'];
  const existing = db.prepare('SELECT * FROM profiles WHERE id = ?').get(id) as
    | ProfileRow
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Profile not found.' });
    return;
  }
  const schema = z.object({
    name: z.string().trim().min(2).max(80).optional(),
    handle: z.string().trim().max(80).optional(),
    page_category: z.string().trim().max(80).optional(),
    is_default: z.boolean().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid profile update payload.' });
    return;
  }
  if (parsed.data.is_default) {
    db.prepare('UPDATE profiles SET is_default = 0').run();
  }
  const now = new Date().toISOString();
  db.prepare(`
    UPDATE profiles SET
      name = ?, handle = ?, page_category = ?, is_default = ?, updated_at = ?
    WHERE id = ?
  `).run(
    parsed.data.name ?? existing.name,
    parsed.data.handle ?? existing.handle,
    parsed.data.page_category ?? existing.page_category,
    parsed.data.is_default ? 1 : existing.is_default,
    now,
    id,
  );
  const updated = db.prepare('SELECT * FROM profiles WHERE id = ?').get(id) as ProfileRow;
  res.json({ profile: toSafeProfile(updated) });
});

// Permanent deletion of records or attached files is intentionally unavailable.
// Account pause in Step 4 preserves history, and explicit disconnect only revokes the stored token.
app.delete('/api/profiles/:id', requireSameOrigin, (req, res) => {
  const existing = db.prepare('SELECT id FROM profiles WHERE id = ?').get(req.params['id']);
  if (!existing) { res.status(404).json({ error: 'Profile not found.' }); return; }
  res.status(409).json({ error: 'Delete protection is ON. Pause the publishing destination instead; the profile and history are preserved.' });
});

// Manual Page Access Token fallback (verified against live Meta Graph API before saving!)
app.post('/api/profiles/:id/manual-token', requireSameOrigin, async (req, res) => {
  const id = req.params['id'];
  const existing = db.prepare('SELECT * FROM profiles WHERE id = ?').get(id) as
    | ProfileRow
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Profile not found.' });
    return;
  }

  const schema = z.object({
    page_token: z.string().trim().min(20, 'Please enter a valid Meta Page access token.'),
    expected_page_id: z.string().trim().regex(/^\d*$/).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid token input.' });
    return;
  }

  const version = getMetaApiVersion(db);
  try {
    const result = await verifyPageToken({
      version,
      pageToken: parsed.data.page_token,
      expectedPageId: parsed.data.expected_page_id || null,
    });

    const encrypted = encryptSecret(parsed.data.page_token);
    const last4 = getTokenLast4(parsed.data.page_token);
    const now = new Date().toISOString();
    const status = result.missingScopes.length > 0 ? 'unverified' : 'verified';
    const warning =
      result.missingScopes.length > 0
        ? `Missing required scopes: ${result.missingScopes.join(', ')}`
        : null;

    db.prepare(`
      UPDATE profiles SET
        page_id = ?,
        page_name = ?,
        page_category = COALESCE(?, page_category),
        page_link = ?,
        avatar_url = COALESCE(?, avatar_url),
        followers_count = ?,
        fan_count = ?,
        token_encrypted = ?,
        token_source = 'manual',
        token_expires_at = ?,
        token_last_4 = ?,
        token_scopes_json = ?,
        connection_status = ?,
        last_verified_at = ?,
        last_error = ?,
        updated_at = ?
      WHERE id = ?
    `).run(
      result.pageId,
      result.pageName,
      result.category,
      result.link,
      existing.avatar_url || result.pictureUrl,
      result.followersCount,
      result.fanCount,
      encrypted,
      result.expiresAt,
      last4,
      JSON.stringify(result.scopes),
      status,
      result.verifiedAt,
      warning,
      now,
      id,
    );

    logActivity(db, {
      level: warning ? 'warn' : 'info',
      category: 'token',
      profileId: id,
      message: `Manual Page token verified against Meta Graph API (${version}) for "${result.pageName}" (${result.pageId}, ending ****${last4}).`,
      details: {
        token_source: 'manual',
        checked_via_debug_token: result.checkedViaDebugToken,
        scopes: result.scopes,
        missing_scopes: result.missingScopes,
        expires_at: result.expiresAt,
      },
    });

    const updated = db.prepare('SELECT * FROM profiles WHERE id = ?').get(id) as ProfileRow;
    res.json({
      profile: toSafeProfile(updated),
      verification: result,
    });
  } catch (err) {
    const isMeta = err instanceof MetaApiError;
    const message = redactText(err instanceof Error ? err.message : 'Token verification failed.');
    db.prepare(`UPDATE profiles SET connection_status = 'error', last_error = ?, updated_at = ? WHERE id = ?`).run(
      message,
      new Date().toISOString(),
      id,
    );
    logActivity(db, {
      level: 'error',
      category: 'token',
      profileId: id,
      message: `Manual Page token verification failed: ${message}`,
      details: isMeta ? { code: err.code, remediation: err.remediation } : undefined,
    });
    res.status(isMeta ? Math.min(err.status, 500) : 400).json({
      error: message,
      code: isMeta ? err.code : 'TOKEN_VERIFY_ERROR',
      remediation: isMeta ? err.remediation : 'Ensure this is a valid Facebook Page Access Token.',
    });
  }
});

// Verify currently stored Page token against live Meta Graph API
app.post('/api/profiles/:id/verify', requireSameOrigin, async (req, res) => {
  const id = req.params['id'];
  const existing = db.prepare('SELECT * FROM profiles WHERE id = ?').get(id) as
    | ProfileRow
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Profile not found.' });
    return;
  }
  if (!existing.token_encrypted) {
    res.status(400).json({
      error: 'No Page token is stored for this profile. Connect via Meta OAuth or paste a Page token first.',
    });
    return;
  }

  const version = getMetaApiVersion(db);
  try {
    const token = decryptSecret(existing.token_encrypted);
    const result = await verifyPageToken({
      version,
      pageToken: token,
      expectedPageId: existing.page_id,
    });
    const status = result.missingScopes.length > 0 ? 'unverified' : 'verified';
    const warning =
      result.missingScopes.length > 0
        ? `Missing required scopes: ${result.missingScopes.join(', ')}`
        : null;

    db.prepare(`
      UPDATE profiles SET
        page_id = ?, page_name = ?, page_category = COALESCE(?, page_category),
        page_link = ?, followers_count = ?, fan_count = ?,
        token_expires_at = ?, token_scopes_json = ?,
        connection_status = ?, last_verified_at = ?, last_error = ?, updated_at = ?
      WHERE id = ?
    `).run(
      result.pageId,
      result.pageName,
      result.category,
      result.link,
      result.followersCount,
      result.fanCount,
      result.expiresAt,
      JSON.stringify(result.scopes),
      status,
      result.verifiedAt,
      warning,
      new Date().toISOString(),
      id,
    );

    logActivity(db, {
      level: warning ? 'warn' : 'info',
      category: 'verification',
      profileId: id,
      message: `Live Graph API check succeeded for "${result.pageName}" (${result.pageId}).`,
      details: {
        api_version: version,
        scopes: result.scopes,
        missing_scopes: result.missingScopes,
        checked_via_debug_token: result.checkedViaDebugToken,
      },
    });

    const updated = db.prepare('SELECT * FROM profiles WHERE id = ?').get(id) as ProfileRow;
    res.json({ profile: toSafeProfile(updated), verification: result });
  } catch (err) {
    const isMeta = err instanceof MetaApiError;
    const message = redactText(err instanceof Error ? err.message : 'Verification failed.');
    const nextStatus = isMeta && err.code === '190' ? 'expired' : 'error';
    db.prepare(
      `UPDATE profiles SET connection_status = ?, last_error = ?, updated_at = ? WHERE id = ?`,
    ).run(nextStatus, message, new Date().toISOString(), id);

    logActivity(db, {
      level: 'error',
      category: 'verification',
      profileId: id,
      message: `Live verification failed: ${message}`,
    });

    res.status(isMeta ? Math.min(err.status, 500) : 500).json({
      error: message,
      code: isMeta ? err.code : 'VERIFY_ERROR',
      remediation: isMeta ? err.remediation : 'Reconnect Facebook or replace the Page token.',
    });
  }
});

app.delete('/api/profiles/:id/token', requireSameOrigin, (req, res) => {
  const id = req.params['id'];
  const existing = db.prepare('SELECT * FROM profiles WHERE id = ?').get(id) as
    | ProfileRow
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Profile not found.' });
    return;
  }
  db.prepare(`
    UPDATE profiles SET
      token_encrypted = NULL, token_source = NULL, token_expires_at = NULL,
      token_last_4 = NULL, token_scopes_json = '[]', page_tasks_json = '[]',
      connection_status = 'disconnected', last_error = NULL, updated_at = ?
    WHERE id = ?
  `).run(new Date().toISOString(), id);

  logActivity(db, {
    level: 'warn',
    category: 'token',
    profileId: id,
    message: `Disconnected and wiped stored Page access token for "${existing.name}".`,
  });
  const updated = db.prepare('SELECT * FROM profiles WHERE id = ?').get(id) as ProfileRow;
  res.json({ profile: toSafeProfile(updated) });
});

// ========================
// Official Meta OAuth Routes (Popup Flow per oauth-integration skill)
// ========================
app.get('/api/auth/url', (req, res) => {
  const clientId = (process.env['META_APP_ID'] || '').trim();
  const appSecret = (process.env['META_APP_SECRET'] || '').trim();
  if (!clientId || !appSecret) {
    res.status(500).json({
      error:
        'META_APP_ID and META_APP_SECRET are not configured in Settings > Secrets. You can add them or use the Manual Page Token fallback.',
      missing_env: true,
    });
    return;
  }

  const profileId =
    typeof req.query['profileId'] === 'string' && req.query['profileId'].trim()
      ? req.query['profileId'].trim()
      : 'profile_nadeem_says';

  const { state, nonce } = createOAuthState(profileId);
  res.cookie(STATE_COOKIE_NAME, nonce, {
    ...STATE_COOKIE_BASE,
    maxAge: 10 * 60 * 1000,
  });

  const url = buildMetaOAuthUrl({
    version: getMetaApiVersion(db),
    clientId,
    redirectUri: getRedirectUri('/auth/callback'),
    state,
  });
  res.json({ url, redirect_uri: getRedirectUri('/auth/callback') });
});

// Register BOTH /auth/callback and /auth/callback/ per oauth-integration skill
app.get(['/auth/callback', '/auth/callback/'], async (req, res) => {
  const error = typeof req.query['error'] === 'string' ? req.query['error'] : undefined;
  const errorDesc =
    typeof req.query['error_description'] === 'string' ? req.query['error_description'] : undefined;
  const code = typeof req.query['code'] === 'string' ? req.query['code'] : undefined;
  const state = typeof req.query['state'] === 'string' ? req.query['state'] : undefined;
  const stateNonce = req.cookies?.[STATE_COOKIE_NAME] as string | undefined;

  res.clearCookie(STATE_COOKIE_NAME, STATE_COOKIE_BASE);

  const stateResult = consumeOAuthState(state, stateNonce);
  if (error || !code || !stateResult.valid || !stateResult.profileId) {
    const msg = errorDesc || error || 'Invalid or expired OAuth state. Ensure third-party cookies are allowed and retry.';
    logActivity(db, {
      level: 'warn',
      category: 'oauth',
      message: `Meta OAuth callback rejected: ${msg}`,
    });
    res.status(400).type('html').send(renderOAuthCallbackHtml(false, msg));
    return;
  }

  try {
    const version = getMetaApiVersion(db);
    const shortToken = await exchangeCodeForUserToken({
      version,
      code,
      redirectUri: getRedirectUri('/auth/callback'),
    });
    const longToken = await exchangeForLongLivedToken({
      version,
      shortLivedToken: shortToken.accessToken,
    });

    const sessionId = createOAuthSession(longToken.accessToken, stateResult.profileId);
    res.cookie(SESSION_COOKIE_NAME, sessionId, {
      ...BASE_COOKIE_OPTIONS,
      maxAge: 60 * 60 * 1000,
    });

    logActivity(db, {
      level: 'info',
      category: 'oauth',
      profileId: stateResult.profileId,
      message: 'Meta OAuth login succeeded. Temporary encrypted session opened for Page discovery.',
    });
    res.type('html').send(renderOAuthCallbackHtml(true));
  } catch (err) {
    const msg = redactText(err instanceof Error ? err.message : 'Meta token exchange failed.');
    logActivity(db, {
      level: 'error',
      category: 'oauth',
      profileId: stateResult.profileId,
      message: `Meta OAuth token exchange failed: ${msg}`,
    });
    // Return HTTP 500 (never 502/503/504, which Nginx intercepts with warmup.html)
    res.status(500).type('html').send(renderOAuthCallbackHtml(false, msg));
  }
});

app.get('/api/auth/status', (req, res) => {
  const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  const session = getOAuthSession(sid);
  res.json({
    connected: Boolean(session),
    profile_id: session?.profileId ?? null,
    expires_at: session ? new Date(session.expiresAt).toISOString() : null,
  });
});

app.get('/api/auth/pages', async (req, res) => {
  const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  const session = getOAuthSession(sid);
  if (!sid || !session) {
    res.status(401).json({
      error: 'No active Meta OAuth session. Click "Connect Facebook" first.',
    });
    return;
  }
  try {
    const discovered = await discoverPages({
      version: getMetaApiVersion(db),
      userToken: session.userAccessToken,
    });
    // Keep Page access tokens strictly server-side (encrypted in session map)
    storeSessionPages(
      sid,
      discovered.map((p) => ({
        id: p.id,
        name: p.name,
        category: p.category,
        link: p.link,
        picture_url: p.picture_url,
        followers_count: p.followers_count,
        fan_count: p.fan_count,
        tasks: p.tasks,
        can_publish:
          p.tasks.includes('CREATE_CONTENT') || p.tasks.includes('MANAGE'),
        can_analyze: p.tasks.includes('ANALYZE') || p.tasks.includes('MANAGE'),
        access_token_encrypted: encryptSecret(p.access_token),
      })),
    );

    logActivity(db, {
      level: 'info',
      category: 'oauth',
      profileId: session.profileId,
      message: `Discovered ${discovered.length} authorized Facebook Page(s) from /me/accounts.`,
    });

    res.json({
      pages: discovered.map((p) => ({
        id: p.id,
        name: p.name,
        category: p.category,
        link: p.link,
        picture_url: p.picture_url,
        followers_count: p.followers_count,
        fan_count: p.fan_count,
        tasks: p.tasks,
        can_publish: p.tasks.includes('CREATE_CONTENT') || p.tasks.includes('MANAGE'),
        can_analyze: p.tasks.includes('ANALYZE') || p.tasks.includes('MANAGE'),
      })),
    });
  } catch (err) {
    const isMeta = err instanceof MetaApiError;
    const message = redactText(err instanceof Error ? err.message : 'Failed to discover Pages.');
    res.status(isMeta ? Math.min(err.status, 500) : 500).json({
      error: message,
      remediation: isMeta ? err.remediation : 'Ensure pages_show_list permission was granted.',
    });
  }
});

// Strict Origin validation required on SameSite=None cookie-authenticated mutation
app.post('/api/auth/select-page', async (req, res) => {
  if (!isAllowedRequestOrigin(req.headers.origin) && (process.env['APP_URL'] || '').trim()) {
    res.status(403).json({ error: 'Forbidden origin.' });
    return;
  }
  const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  const session = getOAuthSession(sid);
  if (!session) {
    res.status(401).json({ error: 'Meta OAuth session expired. Reconnect Facebook.' });
    return;
  }

  const schema = z.object({
    profileId: z.string().trim().min(1),
    pageId: z.string().trim().regex(/^\d+$/),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid profileId or pageId.' });
    return;
  }

  const candidate = session.pagesById.get(parsed.data.pageId);
  if (!candidate) {
    res.status(404).json({ error: 'Selected Page was not found in the active discovery session.' });
    return;
  }

  const profile = db.prepare('SELECT * FROM profiles WHERE id = ?').get(parsed.data.profileId) as
    | ProfileRow
    | undefined;
  if (!profile) {
    res.status(404).json({ error: 'Brand profile not found.' });
    return;
  }

  try {
    const rawPageToken = decryptSecret(candidate.access_token_encrypted);
    const verification = await verifyPageToken({
      version: getMetaApiVersion(db),
      pageToken: rawPageToken,
      expectedPageId: candidate.id,
    });
    const status = verification.missingScopes.length > 0 ? 'unverified' : 'verified';
    const warning =
      verification.missingScopes.length > 0
        ? `Missing required scopes: ${verification.missingScopes.join(', ')}`
        : null;

    db.prepare(`
      UPDATE profiles SET
        page_id = ?, page_name = ?, page_category = ?, page_link = ?,
        avatar_url = COALESCE(?, avatar_url), followers_count = ?, fan_count = ?,
        token_encrypted = ?, token_source = 'oauth', token_expires_at = ?,
        token_last_4 = ?, token_scopes_json = ?, page_tasks_json = ?,
        connection_status = ?, last_verified_at = ?, last_error = ?, updated_at = ?
      WHERE id = ?
    `).run(
      verification.pageId,
      verification.pageName,
      verification.category || candidate.category,
      verification.link || candidate.link,
      profile.avatar_url || candidate.picture_url,
      verification.followersCount ?? candidate.followers_count,
      verification.fanCount ?? candidate.fan_count,
      encryptSecret(rawPageToken),
      verification.expiresAt,
      getTokenLast4(rawPageToken),
      JSON.stringify(verification.scopes),
      JSON.stringify(candidate.tasks),
      status,
      verification.verifiedAt,
      warning,
      new Date().toISOString(),
      profile.id,
    );

    logActivity(db, {
      level: warning ? 'warn' : 'info',
      category: 'oauth',
      profileId: profile.id,
      message: `Connected Facebook Page "${verification.pageName}" (${verification.pageId}) via Meta OAuth and stored encrypted Page token (****${getTokenLast4(rawPageToken)}).`,
      details: {
        scopes: verification.scopes,
        missing_scopes: verification.missingScopes,
        tasks: candidate.tasks,
        checked_via_debug_token: verification.checkedViaDebugToken,
      },
    });

    const updated = db.prepare('SELECT * FROM profiles WHERE id = ?').get(profile.id) as ProfileRow;
    res.json({ profile: toSafeProfile(updated), verification });
  } catch (err) {
    const isMeta = err instanceof MetaApiError;
    const message = redactText(err instanceof Error ? err.message : 'Could not verify selected Page.');
    res.status(isMeta ? Math.min(err.status, 500) : 500).json({ error: message });
  }
});

app.post('/api/auth/logout', (req, res) => {
  if (!isAllowedRequestOrigin(req.headers.origin) && (process.env['APP_URL'] || '').trim()) {
    res.status(403).json({ error: 'Forbidden origin.' });
    return;
  }
  const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  deleteOAuthSession(sid);
  res.clearCookie(SESSION_COOKIE_NAME, BASE_COOKIE_OPTIONS);
  res.json({ ok: true });
});

// ========================
// Publishing Queue & Posts API
// ========================
app.get('/api/posts', (req, res) => {
  const profileId = typeof req.query['profileId'] === 'string' ? req.query['profileId'] : null;
  const stage = typeof req.query['stage'] === 'string' ? req.query['stage'] : null;
  const status = typeof req.query['status'] === 'string' ? req.query['status'] : null;
  const q = typeof req.query['q'] === 'string' ? req.query['q'].trim().toLowerCase() : '';

  const clauses: string[] = [];
  const params: unknown[] = [];
  if (profileId) {
    clauses.push('profile_id = ?');
    params.push(profileId);
  }
  if (stage === 'production' || stage === 'publishing') {
    clauses.push('stage = ?');
    params.push(stage);
  }
  if (status && status !== 'all') {
    clauses.push('status = ?');
    params.push(status);
  }
  if (q) {
    clauses.push('(LOWER(title) LIKE ? OR LOWER(caption) LIKE ? OR LOWER(hashtags) LIKE ?)');
    const like = `%${q}%`;
    params.push(like, like, like);
  }

  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = db
    .prepare(`SELECT * FROM posts ${where} ORDER BY created_at DESC LIMIT 200`)
    .all(...params) as PostRow[];
  res.json({ posts: rows });
});

app.get('/api/posts/:id', (req, res) => {
  const post = db.prepare('SELECT * FROM posts WHERE id = ?').get(req.params['id']) as
    | PostRow
    | undefined;
  if (!post) {
    res.status(404).json({ error: 'Post not found.' });
    return;
  }
  const attempts = db
    .prepare('SELECT * FROM publish_attempts WHERE post_id = ? ORDER BY created_at DESC LIMIT 50')
    .all(post.id) as PublishAttemptRow[];
  res.json({ post, attempts });
});

app.post(
  '/api/posts',
  requireSameOrigin,
  (req, res, next) => {
    uploadMiddleware.single('media')(req, res, (err: unknown) => {
      if (err) {
        const msg = err instanceof Error ? err.message : 'Upload failed.';
        res.status(400).json({ error: msg });
        return;
      }
      next();
    });
  },
  async (req, res) => {
    const schema = z.object({
      profile_id: z.string().trim().min(1),
      title: z.string().trim().min(2).max(160),
      caption: z.string().max(2200).default(''),
      hashtags: z.string().max(500).default(''),
      media_type: z.enum(['reel', 'image', 'text']),
      scheduled_for: z.string().trim().optional().nullable(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      if (req.file) fs.unlink(req.file.path, () => {});
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid post payload.' });
      return;
    }

    const profile = db
      .prepare('SELECT * FROM profiles WHERE id = ?')
      .get(parsed.data.profile_id) as ProfileRow | undefined;
    if (!profile) {
      if (req.file) fs.unlink(req.file.path, () => {});
      res.status(404).json({ error: 'Selected brand profile does not exist.' });
      return;
    }

    if (parsed.data.media_type === 'reel' && req.file && req.file.mimetype !== 'video/mp4') {
      fs.unlink(req.file.path, () => {});
      res.status(400).json({ error: 'Facebook Reels require an MP4 video file.' });
      return;
    }

    let storedMedia: { filename: string; url: string; sizeBytes: number; mimeType: string } | null = null;
    if (req.file) {
      try {
        storedMedia = await uploadMediaObject({
          localTempPath: req.file.path,
          filename: req.file.filename,
          mimeType: req.file.mimetype,
          sizeBytes: req.file.size,
        });
      } catch (err) {
        res.status(500).json({
          error: redactText(err instanceof Error ? err.message : 'Media upload storage failed.'),
        });
        return;
      }
    }

    const now = new Date().toISOString();
    const id = `post_${crypto.randomBytes(6).toString('hex')}`;
    const idempotencyKey = `idem_${id}_${crypto.randomBytes(4).toString('hex')}`;
    const contentHash = computeContentHash({
      profileId: profile.id,
      mediaType: parsed.data.media_type,
      title: parsed.data.title,
      caption: parsed.data.caption,
      hashtags: parsed.data.hashtags,
      mediaOriginalName: req.file?.originalname ?? null,
      mediaSizeBytes: req.file?.size ?? null,
    });

    const possibleDup = db
      .prepare(
        `SELECT id, title, status FROM posts WHERE profile_id = ? AND content_hash = ? LIMIT 1`,
      )
      .get(profile.id, contentHash) as { id: string; title: string; status: string } | undefined;

    const scheduledFor =
      parsed.data.scheduled_for && parsed.data.scheduled_for.length > 0
        ? new Date(parsed.data.scheduled_for).toISOString()
        : null;

    db.prepare(`
      INSERT INTO posts (
        id, profile_id, title, caption, hashtags, media_type,
        media_filename, media_original_name, media_mime, media_size_bytes, media_url,
        stage, status, publish_mode, scheduled_for, idempotency_key, content_hash,
        max_retries, is_sample, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'production', 'draft', ?, ?, ?, ?, ?, 0, ?, ?)
    `).run(
      id,
      profile.id,
      parsed.data.title,
      parsed.data.caption,
      parsed.data.hashtags,
      parsed.data.media_type,
      storedMedia?.filename ?? null,
      req.file?.originalname ?? null,
      storedMedia?.mimeType ?? null,
      storedMedia?.sizeBytes ?? null,
      storedMedia?.url ?? null,
      isDryRunEnabled(db) ? 'dry_run' : 'live',
      scheduledFor && !Number.isNaN(Date.parse(scheduledFor)) ? scheduledFor : null,
      idempotencyKey,
      contentHash,
      Number(getSetting(db, 'max_retries', '3')) || 3,
      now,
      now,
    );

    logActivity(db, {
      level: 'info',
      category: 'production',
      profileId: profile.id,
      postId: id,
      message: `Created ${parsed.data.media_type} draft "${parsed.data.title}" in Production.${possibleDup ? ` Note: matches hash of "${possibleDup.title}".` : ''}`,
    });

    const created = db.prepare('SELECT * FROM posts WHERE id = ?').get(id) as PostRow;
    res.status(201).json({ post: created, duplicate_warning: possibleDup ?? null });
  },
);

app.patch('/api/posts/:id', requireSameOrigin, (req, res) => {
  const existing = db.prepare('SELECT * FROM posts WHERE id = ?').get(req.params['id']) as
    | PostRow
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Post not found.' });
    return;
  }
  if (managedByDestination(db,existing.id)) {res.status(409).json({error:'This reel is managed by the account Publishing Board.'});return;}
  if (existing.status === 'published' || existing.status === 'publishing') {
    res.status(400).json({ error: 'Cannot edit a post that is publishing or already published.' });
    return;
  }
  // Once Meta has accepted a post (including a scheduled one), local edits would not change it on Facebook.
  if (existing.meta_post_id || existing.meta_video_id) {
    res.status(409).json({ error: 'This post already exists on Facebook. Edit it there, or delete it before changing it here.' });
    return;
  }

  const schema = z.object({
    title: z.string().trim().min(2).max(160).optional(),
    caption: z.string().max(2200).optional(),
    hashtags: z.string().max(500).optional(),
    scheduled_for: z.string().trim().nullable().optional(),
    profile_id: z.string().trim().min(1).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid update.' });
    return;
  }

  const nextProfileId = parsed.data.profile_id ?? existing.profile_id;
  const nextTitle = parsed.data.title ?? existing.title;
  const nextCaption = parsed.data.caption ?? existing.caption;
  const nextHashtags = parsed.data.hashtags ?? existing.hashtags;
  const nextScheduled =
    parsed.data.scheduled_for === undefined
      ? existing.scheduled_for
      : parsed.data.scheduled_for
        ? new Date(parsed.data.scheduled_for).toISOString()
        : null;

  const contentHash = computeContentHash({
    profileId: nextProfileId,
    mediaType: existing.media_type,
    title: nextTitle,
    caption: nextCaption,
    hashtags: nextHashtags,
    mediaOriginalName: existing.media_original_name,
    mediaSizeBytes: existing.media_size_bytes,
  });

  // Any change to approved content withdraws the approval and sends the post back to review.
  const contentChanged = contentHash !== existing.content_hash;
  const approvedStates = ['approved', 'scheduled', 'dry_run_verified', 'failed'];
  db.transaction(() => {
    db.prepare(`
      UPDATE posts SET
        profile_id = ?, title = ?, caption = ?, hashtags = ?, scheduled_for = ?,
        content_hash = ?, updated_at = ?
      WHERE id = ?
    `).run(
      nextProfileId,
      nextTitle,
      nextCaption,
      nextHashtags,
      nextScheduled,
      contentHash,
      new Date().toISOString(),
      existing.id,
    );
    if (contentChanged && approvedStates.includes(existing.status)) {
      invalidatePostApprovals(db, existing.id, 'content edited after approval');
    }
  })();

  const updated = db.prepare('SELECT * FROM posts WHERE id = ?').get(existing.id) as PostRow;
  res.json({ post: updated });
});

// Separate Production -> Review -> Approved -> Publishing Queue workflow
app.post('/api/posts/:id/transition', requireSameOrigin, (req, res) => {
  const existing = db.prepare('SELECT * FROM posts WHERE id = ?').get(req.params['id']) as
    | PostRow
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Post not found.' });
    return;
  }
  if (managedByDestination(db,existing.id)) {res.status(409).json({error:'This reel is managed by the account Publishing Board.'});return;}
  if (existing.status === 'published' || existing.status === 'publishing') {
    res.status(400).json({ error: 'Published posts cannot change workflow state.' });
    return;
  }

  const schema = z.object({
    action: z.enum([
      'submit_for_review',
      'approve_to_queue',
      'schedule',
      'return_to_production',
    ]),
    scheduled_for: z.string().trim().optional().nullable(),
    // Ignored: the approver is always the verified session, never a name sent in the request.
    approved_by: z.string().trim().max(80).optional(),
    confirm_live_publish: z.boolean().optional().default(false),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid workflow transition.' });
    return;
  }

  const now = new Date().toISOString();
  const { action } = parsed.data;
  const actor = String(res.locals['actor'] || 'Studio Admin');
  const blockDemo = () => {
    if (isDemoOrSample(existing)) {
      res.status(409).json({ error: 'Demo content cannot enter the Publishing Queue. Create a real post to publish.' });
      return true;
    }
    return false;
  };

  // Step A: a draft must be submitted for review before it can be approved.
  if (action === 'submit_for_review') {
    if (existing.status !== 'draft') {
      res.status(409).json({ error: 'Only drafts can be submitted for review.' });
      return;
    }
    db.prepare(
      `UPDATE posts SET stage = 'production', status = 'in_review', updated_at = ? WHERE id = ?`,
    ).run(now, existing.id);
    logActivity(db, {
      level: 'info',
      category: 'workflow',
      profileId: existing.profile_id,
      postId: existing.id,
      message: `Submitted "${existing.title}" for production review.`,
    });
  // Step B: approval. Only from review, only for real content, and recorded with the actor and content hash.
  } else if (action === 'approve_to_queue') {
    if (blockDemo()) return;
    if (existing.status !== 'in_review') {
      res.status(409).json({ error: 'Submit the draft for review before approving it.' });
      return;
    }
    db.transaction(() => {
      recordApproval(db, { entityType: 'post', entityId: existing.id, action: 'queue_approve', actor, contentHash: existing.content_hash });
      db.prepare(
        `UPDATE posts SET stage = 'publishing', status = 'approved', approved_at = ?, approved_by = ?, last_error = NULL, updated_at = ? WHERE id = ?`,
      ).run(now, actor, now, existing.id);
    })();
    logActivity(db, {
      level: 'info',
      category: 'workflow',
      profileId: existing.profile_id,
      postId: existing.id,
      message: `"${existing.title}" approved by ${actor} and moved to the Publishing Queue.`,
    });
  // Step C: scheduling needs a valid approval for the current content. Live scheduling also needs consent.
  } else if (action === 'schedule') {
    if (blockDemo()) return;
    if (!['approved', 'scheduled'].includes(existing.status) || existing.stage !== 'publishing') {
      res.status(409).json({ error: 'Approve this post before scheduling it.' });
      return;
    }
    if (!hasValidApproval(db, existing.id, existing.content_hash, ['queue_approve', 'final_approve'])) {
      res.status(409).json({ error: 'The approval is missing or out of date for this content. Approve it again.' });
      return;
    }
    const targetIso = parsed.data.scheduled_for
      ? new Date(parsed.data.scheduled_for).toISOString()
      : existing.scheduled_for;
    if (!targetIso || Number.isNaN(Date.parse(targetIso))) {
      res.status(400).json({ error: 'Provide a valid future schedule date and time.' });
      return;
    }
    const liveMode = existing.publish_mode === 'live' && !isDryRunEnabled(db);
    if (liveMode && !parsed.data.confirm_live_publish) {
      res.status(409).json({ error: 'Live publishing needs explicit confirmation for this post.' });
      return;
    }
    db.transaction(() => {
      // Consent is stored against the content hash, so it stops applying if the content changes.
      if (liveMode) {
        recordApproval(db, { entityType: 'post', entityId: existing.id, action: 'live_consent', actor, contentHash: existing.content_hash });
      }
      db.prepare(
        `UPDATE posts SET stage = 'publishing', status = 'scheduled', scheduled_for = ?, approved_at = COALESCE(approved_at, ?), updated_at = ? WHERE id = ?`,
      ).run(targetIso, now, now, existing.id);
    })();
    logActivity(db, {
      level: 'info',
      category: 'workflow',
      profileId: existing.profile_id,
      postId: existing.id,
      message: `Scheduled "${existing.title}" for ${targetIso} (${liveMode ? 'Live Mode, consent recorded' : 'Dry-Run Mode'}).`,
    });
  // Any step back withdraws the approval for this content.
  } else if (action === 'return_to_production') {
    db.transaction(() => {
      invalidatePostApprovals(db, existing.id, 'returned to production');
      db.prepare(
        `UPDATE posts SET stage = 'production', status = 'draft', approved_at = NULL, next_retry_at = NULL, updated_at = ? WHERE id = ?`,
      ).run(now, existing.id);
    })();
    logActivity(db, {
      level: 'info',
      category: 'workflow',
      profileId: existing.profile_id,
      postId: existing.id,
      message: `Returned "${existing.title}" from Publishing Queue back to Production Drafts.`,
    });
  }

  const updated = db.prepare('SELECT * FROM posts WHERE id = ?').get(existing.id) as PostRow;
  res.json({ post: updated });
});

app.post('/api/posts/:id/publish', requireSameOrigin, async (req, res) => {
  const schema = z.object({
    mode: z.enum(['dry_run', 'live']).default('dry_run'),
    confirm_live_publish: z.boolean().optional().default(false),
  });
  const parsed = schema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid publish request.' });
    return;
  }

  try {
    const outcome = await executePostPublish(db, req.params['id'] || '', {
      requestedMode: parsed.data.mode,
      confirmLivePublish: parsed.data.confirm_live_publish,
      trigger: 'manual',
    });
    res.status(outcome.ok ? 200 : 400).json(outcome);
  } catch (err) {
    res.status(500).json({
      error: redactText(err instanceof Error ? err.message : 'Publishing error.'),
    });
  }
});

// A person confirms on Facebook that the earlier attempt did NOT create a post. Only then is a retry allowed.
app.post('/api/posts/:id/confirm-not-posted', requireSameOrigin, (req, res) => {
  const post = db.prepare('SELECT * FROM posts WHERE id = ?').get(req.params['id']) as PostRow | undefined;
  if (!post) { res.status(404).json({ error: 'Post not found.' }); return; }
  if (req.body?.confirmed !== true) {
    res.status(400).json({ error: 'Confirm that you checked the Facebook Page and the post is not there.' });
    return;
  }
  if (!clearReconciliationFlag(db, post.id)) {
    res.status(409).json({ error: 'This post does not need a Facebook check.' });
    return;
  }
  logActivity(db, {
    level: 'warn',
    category: 'publish_reconcile',
    profileId: post.profile_id,
    postId: post.id,
    message: `${String(res.locals['actor'] || 'Studio Admin')} confirmed the uncertain publish did not reach Facebook. Retry is now allowed.`,
  });
  res.json({ ok: true });
});

app.post('/api/posts/:id/retry', requireSameOrigin, async (req, res) => {
  const post = db.prepare('SELECT * FROM posts WHERE id = ?').get(req.params['id']) as
    | PostRow
    | undefined;
  if (!post) {
    res.status(404).json({ error: 'Post not found.' });
    return;
  }
  if (post.needs_reconciliation === 1) {
    res.status(409).json({ error: 'Check the Facebook Page first, then confirm the post is not there before retrying.' });
    return;
  }
  const mode =
    req.body?.mode === 'live' && !isDryRunEnabled(db) && Boolean(req.body?.confirm_live_publish)
      ? 'live'
      : 'dry_run';
  const outcome = await executePostPublish(db, post.id, {
    requestedMode: mode,
    confirmLivePublish: Boolean(req.body?.confirm_live_publish),
    trigger: 'retry',
  });
  res.status(outcome.ok ? 200 : 400).json(outcome);
});

app.post('/api/posts/:id/sync-metrics', requireSameOrigin, async (req, res) => {
  const post = db.prepare('SELECT * FROM posts WHERE id = ?').get(req.params['id']) as
    | PostRow
    | undefined;
  if (!post) {
    res.status(404).json({ error: 'Post not found.' });
    return;
  }
  if (!post.meta_post_id && !post.meta_video_id) {
    res.status(400).json({
      error:
        'Metrics can only be synced from Meta after a post is genuinely published live (no dry-run or placeholder metrics are invented).',
    });
    return;
  }
  const profile = db.prepare('SELECT * FROM profiles WHERE id = ?').get(post.profile_id) as
    | ProfileRow
    | undefined;
  if (!profile?.token_encrypted) {
    res.status(400).json({ error: 'No stored Page access token for this profile.' });
    return;
  }

  try {
    const token = decryptSecret(profile.token_encrypted);
    const metrics = await fetchPostMetricsFromMeta({
      version: getMetaApiVersion(db),
      pageToken: token,
      mediaType: post.media_type,
      metaPostId: post.meta_post_id,
      metaVideoId: post.meta_video_id,
    });
    const now = new Date().toISOString();
    db.prepare(`
      UPDATE posts SET
        metrics_views = ?,
        metrics_reach = ?,
        metrics_engagement = ?,
        metrics_likes = ?,
        metrics_comments = ?,
        metrics_shares = ?,
        metrics_avg_watch_ms = ?,
        meta_permalink_url = COALESCE(?, meta_permalink_url),
        metrics_synced_at = ?,
        metrics_source = 'api',
        updated_at = ?
      WHERE id = ?
    `).run(
      metrics.views,
      metrics.reach,
      metrics.engagement,
      metrics.likes,
      metrics.comments,
      metrics.shares,
      metrics.avgWatchMs,
      metrics.permalinkUrl,
      now,
      now,
      post.id,
    );

    logActivity(db, {
      level: metrics.notes.length > 0 ? 'warn' : 'info',
      category: 'metrics',
      profileId: profile.id,
      postId: post.id,
      message: `Synced live metrics from Meta Graph API for "${post.title}".`,
      details: { notes: metrics.notes },
    });

    const updated = db.prepare('SELECT * FROM posts WHERE id = ?').get(post.id) as PostRow;
    res.json({ post: updated, notes: metrics.notes });
  } catch (err) {
    const msg = redactText(err instanceof Error ? err.message : 'Metrics sync failed.');
    res.status(500).json({ error: msg });
  }
});

app.post('/api/posts/:id/check-reel-status', requireSameOrigin, async (req, res) => {
  const post = db.prepare('SELECT * FROM posts WHERE id = ?').get(req.params['id']) as
    | PostRow
    | undefined;
  if (!post?.meta_video_id) {
    res.status(400).json({ error: 'This post does not have a live Meta video_id yet.' });
    return;
  }
  const profile = db.prepare('SELECT * FROM profiles WHERE id = ?').get(post.profile_id) as
    | ProfileRow
    | undefined;
  if (!profile?.token_encrypted) {
    res.status(400).json({ error: 'Profile Page token is missing.' });
    return;
  }
  try {
    const info = await checkReelStatus({
      version: getMetaApiVersion(db),
      videoId: post.meta_video_id,
      pageToken: decryptSecret(profile.token_encrypted),
    });
    db.prepare(
      `UPDATE posts SET upload_phase = ?, meta_permalink_url = COALESCE(?, meta_permalink_url), updated_at = ? WHERE id = ?`,
    ).run(info.videoPhase, info.permalinkUrl, new Date().toISOString(), post.id);
    const updated = db.prepare('SELECT * FROM posts WHERE id = ?').get(post.id) as PostRow;
    res.json({ post: updated, reel_status: info });
  } catch (err) {
    res.status(500).json({
      error: redactText(err instanceof Error ? err.message : 'Could not check Reel status.'),
    });
  }
});

app.delete('/api/posts/:id', requireSameOrigin, (req, res) => {
  const existing = db.prepare('SELECT id FROM posts WHERE id = ?').get(req.params['id']);
  if (!existing) { res.status(404).json({ error: 'Post not found.' }); return; }
  res.status(409).json({ error: 'Delete protection is ON. This post, its media and its audit history are preserved. Return it for revision or pause the destination instead.' });
});

// ========================
// Logs, Settings, Setup Checklist & Redacted Diagnostics
// ========================
app.get('/api/logs', (req, res) => {
  const level = typeof req.query['level'] === 'string' ? req.query['level'] : '';
  const profileId = typeof req.query['profileId'] === 'string' ? req.query['profileId'] : '';
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (level === 'info' || level === 'warn' || level === 'error') {
    clauses.push('level = ?');
    params.push(level);
  }
  if (profileId) {
    clauses.push('profile_id = ?');
    params.push(profileId);
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const logs = db
    .prepare(`SELECT * FROM activity_logs ${where} ORDER BY created_at DESC LIMIT 200`)
    .all(...params) as ActivityLogRow[];
  res.json({ logs });
});

app.get('/api/settings', (_req, res) => {
  res.json({
    settings: {
      dry_run_mode: isDryRunEnabled(db),
      meta_graph_api_version: getMetaApiVersion(db),
      default_timezone: getSetting(db, 'default_timezone', 'UTC'),
      max_retries: Number(getSetting(db, 'max_retries', '3')) || 3,
    },
    env: getEnvReadiness(),
  });
});

app.patch('/api/settings', requireSameOrigin, (req, res) => {
  const schema = z.object({
    dry_run_mode: z.boolean().optional(),
    meta_graph_api_version: z.string().regex(/^v\d+\.\d+$/).optional(),
    default_timezone: z.string().trim().min(1).max(60).optional(),
    max_retries: z.number().int().min(1).max(6).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid settings.' });
    return;
  }

  if (parsed.data.dry_run_mode !== undefined) {
    if (parsed.data.dry_run_mode === false && isHardDryRunLocked()) {
      res.status(409).json({
        error:
          'Dry-Run Mode is hard-locked by DRY_RUN_MODE=true in server environment variables. Remove or change that env var intentionally to enable live-confirm mode.',
      });
      return;
    }
    setSetting(db, 'dry_run_mode', parsed.data.dry_run_mode ? 'true' : 'false');
    logActivity(db, {
      level: parsed.data.dry_run_mode ? 'info' : 'warn',
      category: 'settings',
      message: parsed.data.dry_run_mode
        ? 'Dry-Run Mode enabled. Public Facebook publishing is blocked.'
        : 'Dry-Run Mode disabled. Verified live publishing now requires explicit confirmation per post.',
    });
  }
  if (parsed.data.meta_graph_api_version) {
    setSetting(db, 'meta_graph_api_version', parsed.data.meta_graph_api_version);
  }
  if (parsed.data.default_timezone) {
    setSetting(db, 'default_timezone', parsed.data.default_timezone);
  }
  if (parsed.data.max_retries !== undefined) {
    setSetting(db, 'max_retries', String(parsed.data.max_retries));
  }

  res.json({
    settings: {
      dry_run_mode: isDryRunEnabled(db),
      meta_graph_api_version: getMetaApiVersion(db),
      default_timezone: getSetting(db, 'default_timezone', 'UTC'),
      max_retries: Number(getSetting(db, 'max_retries', '3')) || 3,
    },
    env: getEnvReadiness(),
  });
});

app.get('/api/setup/checklist', (_req, res) => {
  const env = getEnvReadiness();
  res.json({
    env,
    required_permissions: REQUIRED_META_SCOPES,
    optional_permissions: OPTIONAL_META_SCOPES,
    required_env_vars: [
      {
        name: 'META_APP_ID',
        configured: env.meta_app_id_set,
        description: 'App ID from Meta for Developers > App Settings > Basic.',
      },
      {
        name: 'META_APP_SECRET',
        configured: env.meta_app_secret_set,
        description: 'App Secret (server-side only; used for token exchange and HMAC appsecret_proof).',
      },
      {
        name: 'TOKEN_ENCRYPTION_KEY',
        configured: env.token_encryption_key_persistent,
        description: '64-char hex key or strong passphrase for persistent AES-256-GCM Page token storage.',
      },
      {
        name: 'META_GRAPH_API_VERSION',
        configured: true,
        description: `Currently targeting Meta Graph API ${env.meta_graph_api_version}.`,
      },
      {
        name: 'DRY_RUN_MODE',
        configured: true,
        description: `Currently ${env.dry_run_mode ? 'true (safe test mode)' : 'false (live confirm mode)'}.`,
      },
    ],
    endpoints: {
      oauth_authorize: `https://www.facebook.com/${env.meta_graph_api_version}/dialog/oauth`,
      oauth_token: `https://graph.facebook.com/${env.meta_graph_api_version}/oauth/access_token`,
      debug_token: `https://graph.facebook.com/${env.meta_graph_api_version}/debug_token`,
      discover_pages: `https://graph.facebook.com/${env.meta_graph_api_version}/me/accounts`,
      publish_feed: `POST https://graph.facebook.com/${env.meta_graph_api_version}/{page_id}/feed`,
      publish_photo: `POST https://graph.facebook.com/${env.meta_graph_api_version}/{page_id}/photos`,
      publish_reel_start_finish: `POST https://graph.facebook.com/${env.meta_graph_api_version}/{page_id}/video_reels`,
      publish_reel_upload: 'POST https://rupload.facebook.com/video-upload/{version}/{video_id} (dynamic upload_url)',
      reel_insights: `GET https://graph.facebook.com/${env.meta_graph_api_version}/{video_id}/video_insights`,
    },
    manual_steps: [
      'Create or select your Meta Developer App (Business type) at developers.facebook.com/apps.',
      'Add the "Facebook Login for Business" or "Facebook Login" product.',
      'Under Valid OAuth Redirect URIs, add both the Development and Shared /auth/callback URLs shown above.',
      'Set META_APP_ID, META_APP_SECRET, and TOKEN_ENCRYPTION_KEY in AI Studio Settings > Secrets.',
      'Grant pages_show_list, pages_read_engagement, pages_manage_posts, and read_insights (add testers in Dev Mode or submit App Review for Live Mode).',
      'Click "Connect Facebook" inside Profiles to authorize NadeeM Says, select the Page, and verify live permissions.',
      'Keep Dry-Run Mode ON until a full dry-run verification completes and live API connectivity shows Verified.',
    ],
  });
});

app.post('/api/meta/check-app-credentials', requireSameOrigin, async (_req, res) => {
  const version = getMetaApiVersion(db);
  try {
    const result = await verifyMetaAppCredentials({ version });
    logActivity(db, {
      level: 'info',
      category: 'verification',
      message: `Meta app credentials verified against Graph API ${version}${result.appName ? ` (App: "${result.appName}")` : ''}.`,
      details: { api_version: result.apiVersion, app_name: result.appName },
    });
    res.json(result);
  } catch (err) {
    const isMeta = err instanceof MetaApiError;
    const message = redactText(err instanceof Error ? err.message : 'Meta app credential check failed.');
    logActivity(db, {
      level: 'error',
      category: 'verification',
      message: `Meta app credential check failed: ${message}`,
      details: isMeta ? { code: err.code, remediation: err.remediation } : undefined,
    });
    res.status(isMeta ? Math.min(err.status, 500) : 400).json({
      ok: false,
      error: message,
      code: isMeta ? err.code : 'CREDENTIAL_CHECK_ERROR',
      remediation: isMeta
        ? err.remediation
        : 'Confirm META_APP_ID and META_APP_SECRET match your Meta Developer App settings.',
    });
  }
});

function buildRedactedDiagnostics() {
  const env = getEnvReadiness();
  const profiles = (
    db.prepare('SELECT * FROM profiles ORDER BY is_default DESC, created_at ASC').all() as ProfileRow[]
  ).map((p) => {
    const safe = toSafeProfile(p);
    return {
      id: safe.id,
      name: safe.name,
      page_id: safe.page_id,
      page_name: safe.page_name,
      connection_status: safe.connection_status,
      has_token: safe.has_token,
      token_source: safe.token_source,
      token_last_4: safe.token_last_4,
      token_expires_at: safe.token_expires_at,
      token_scopes: safe.token_scopes,
      page_tasks: safe.page_tasks,
      last_verified_at: safe.last_verified_at,
      last_error: safe.last_error ? redactText(safe.last_error) : null,
    };
  });

  const postStats = db
    .prepare(
      `SELECT stage, status, COUNT(*) AS count FROM posts GROUP BY stage, status`,
    )
    .all();

  const recentAttempts = (
    db.prepare('SELECT * FROM publish_attempts ORDER BY created_at DESC LIMIT 30').all() as PublishAttemptRow[]
  ).map((a) => ({
    ...a,
    error_message: a.error_message ? redactText(a.error_message) : null,
    request_summary: a.request_summary ? redactValue(JSON.parse(a.request_summary)) : null,
    response_summary: a.response_summary ? redactValue(JSON.parse(a.response_summary)) : null,
  }));

  const recentLogs = (
    db.prepare('SELECT * FROM activity_logs ORDER BY created_at DESC LIMIT 50').all() as ActivityLogRow[]
  ).map((l) => ({
    id: l.id,
    level: l.level,
    category: l.category,
    profile_id: l.profile_id,
    post_id: l.post_id,
    message: redactText(l.message),
    details: l.details_json ? redactValue(JSON.parse(l.details_json)) : null,
    created_at: l.created_at,
  }));

  return redactValue({
    report_version: '1.0',
    generated_at: new Date().toISOString(),
    app: 'NadeeM Studio',
    credentials_included: false,
    environment: env,
    required_scopes: REQUIRED_META_SCOPES,
    profiles,
    queue_summary: postStats,
    recent_publish_attempts: recentAttempts,
    recent_logs: recentLogs,
  });
}

app.get('/api/diagnostics', (_req, res) => {
  res.json(buildRedactedDiagnostics());
});

app.get('/api/diagnostics/export', (_req, res) => {
  const report = buildRedactedDiagnostics();
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="nadeem-studio-diagnostics-${stamp}.json"`,
  );
  res.send(JSON.stringify(report, null, 2));
});

// JSON error fallback for API routes
app.use('/api', (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  const message = redactText(err instanceof Error ? err.message : 'Unexpected server error.');
  res.status(500).json({ error: message });
});

async function startServer() {
  const port = Number(process.env['PORT'] || 3000);
  if (process.env['NODE_ENV'] !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve('dist');
    app.use(express.static(distPath));
    app.get(/.*/, (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(port, '127.0.0.1', () => {
    console.log(`NadeeM Studio server listening on http://127.0.0.1:${port}`);
  });
}

export { app };

if (!process.env['VERCEL']) {
  startServer();
}


