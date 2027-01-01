import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { decryptSecret, redactText } from './crypto.ts';
import {
  UPLOADS_DIR,
  getMetaApiVersion,
  isDryRunEnabled,
  logActivity,
  type PostRow,
  type ProfileRow,
  type PublishMode,
} from './db.ts';
import {
  MetaApiError,
  publishFeedTextPost,
  publishPhotoPost,
  publishReelThreePhase,
} from './metaClient.ts';
import { isAllowedBlobUrl, readMediaBuffer } from './mediaStorage.ts';
import { hasValidApproval, isDemoOrSample } from './approvals.ts';
import { legacyDestinationAllowed, managedByDestination } from './destinations.ts';

export interface PublishOutcome {
  ok: boolean;
  mode: PublishMode;
  status: string;
  duplicateBlocked?: boolean;
  message: string;
  checks?: Array<{ name: string; ok: boolean; detail: string }>;
  metaPostId?: string | null;
  metaVideoId?: string | null;
  metaPermalinkUrl?: string | null;
  errorCode?: string | null;
  remediation?: string | null;
  post: PostRow;
}

function buildCombinedCaption(post: PostRow): string {
  const parts = [post.caption.trim(), post.hashtags.trim()].filter(Boolean);
  return parts.join('\n\n');
}

export function resolveSafeUploadPath(filename: string): string {
  const safeBase = path.resolve(UPLOADS_DIR);
  const resolved = path.resolve(safeBase, path.basename(filename));
  if (!resolved.startsWith(safeBase + path.sep)) {
    throw new Error('Invalid upload file path.');
  }
  return resolved;
}

function recordAttempt(
  db: Database.Database,
  params: {
    postId: string;
    attemptNumber: number;
    mode: PublishMode;
    phase: string;
    outcome: 'success' | 'failed' | 'skipped' | 'blocked';
    httpStatus?: number | null;
    metaErrorCode?: string | null;
    errorMessage?: string | null;
    durationMs: number;
    requestSummary?: Record<string, unknown>;
    responseSummary?: Record<string, unknown>;
  },
): void {
  db.prepare(`
    INSERT INTO publish_attempts (
      id, post_id, attempt_number, mode, phase, outcome, http_status,
      meta_error_code, error_message, duration_ms, request_summary, response_summary, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    `att_${crypto.randomUUID()}`,
    params.postId,
    params.attemptNumber,
    params.mode,
    params.phase,
    params.outcome,
    params.httpStatus ?? null,
    params.metaErrorCode ?? null,
    params.errorMessage ? redactText(params.errorMessage) : null,
    params.durationMs,
    params.requestSummary ? JSON.stringify(params.requestSummary) : null,
    params.responseSummary ? JSON.stringify(params.responseSummary) : null,
    new Date().toISOString(),
  );
}

export function findPublishedDuplicate(
  db: Database.Database,
  post: PostRow,
): PostRow | undefined {
  return db
    .prepare(
      `SELECT * FROM posts
       WHERE profile_id = ? AND content_hash = ? AND id != ?
       AND status IN ('published', 'publishing')
       LIMIT 1`,
    )
    .get(post.profile_id, post.content_hash, post.id) as PostRow | undefined;
}

export async function executePostPublish(
  db: Database.Database,
  postId: string,
  options: {
    requestedMode?: PublishMode;
    confirmLivePublish?: boolean;
    trigger?: 'manual' | 'scheduler' | 'retry';
  } = {},
): Promise<PublishOutcome> {
  const startedAt = Date.now();
  const post = db.prepare('SELECT * FROM posts WHERE id = ?').get(postId) as PostRow | undefined;
  if (!post) {
    throw new Error('Post not found.');
  }

  const profile = db.prepare('SELECT * FROM profiles WHERE id = ?').get(post.profile_id) as
    | ProfileRow
    | undefined;
  if (!profile) {
    throw new Error('Target brand profile not found.');
  }

  if (!legacyDestinationAllowed(db,profile.id)) return { ok:false, mode:'dry_run', status:post.status, message:'Publishing destination is disabled or unavailable.', post };
  if (managedByDestination(db,post.id)) return { ok:false, mode:'dry_run', status:post.status, message:'This reel is managed by the per-account Publishing Board.', post };
  // Demo and sample content is preview-only. It can never reach Meta.
  if (isDemoOrSample(post)) {
    return { ok: false, mode: 'dry_run', status: post.status, message: 'Demo content cannot be published.', post };
  }
  // A post that may have reached Facebook already needs a human check before anything else runs.
  if (post.needs_reconciliation === 1) {
    return { ok: false, mode: 'dry_run', status: post.status, message: 'Check Facebook first: an earlier attempt had an unknown result.', post };
  }

  const globalDryRun = isDryRunEnabled(db);
  const mode: PublishMode =
    options.requestedMode === 'live' && !globalDryRun && options.confirmLivePublish
      ? 'live'
      : 'dry_run';

  // Already published guard (idempotency)
  if (post.status === 'published' && post.meta_post_id) {
    recordAttempt(db, {
      postId: post.id,
      attemptNumber: post.retry_count + 1,
      mode,
      phase: 'idempotency_check',
      outcome: 'skipped',
      errorMessage: 'Post already published to Meta.',
      durationMs: Date.now() - startedAt,
      requestSummary: { idempotency_key: post.idempotency_key },
    });
    return {
      ok: true,
      mode,
      status: post.status,
      duplicateBlocked: true,
      message: `Duplicate prevented: already published as Meta ID ${post.meta_post_id}.`,
      metaPostId: post.meta_post_id,
      metaVideoId: post.meta_video_id,
      metaPermalinkUrl: post.meta_permalink_url,
      post,
    };
  }

  // Separate production from publishing enforcement
  if (post.stage !== 'publishing' || !['approved', 'scheduled', 'failed', 'dry_run_verified'].includes(post.status)) {
    return {
      ok: false,
      mode,
      status: post.status,
      message: 'Post must be approved and moved to the Publishing Queue before running validation or publishing.',
      post,
    };
  }

  // Approval gate: the approval must be for the content as it is now.
  if (!hasValidApproval(db, post.id, post.content_hash, ['queue_approve', 'final_approve'])) {
    return {
      ok: false,
      mode,
      status: post.status,
      message: 'Approval is missing or out of date for this content. Approve it again before publishing.',
      post,
    };
  }

  // Live publish safety gate
  if (options.requestedMode === 'live') {
    if (!globalDryRun && !hasValidApproval(db, post.id, post.content_hash, ['live_consent'])) {
      return {
        ok: false,
        mode: 'dry_run',
        status: post.status,
        message: 'Live publishing needs consent recorded for this content. Schedule it with live confirmation first.',
        post,
      };
    }
    if (globalDryRun) {
      recordAttempt(db, {
        postId: post.id,
        attemptNumber: post.retry_count + 1,
        mode: 'live',
        phase: 'dry_run_safeguard',
        outcome: 'blocked',
        errorMessage: 'Global Dry-Run Mode is enabled. Live publishing is blocked.',
        durationMs: Date.now() - startedAt,
      });
      return {
        ok: false,
        mode: 'dry_run',
        status: post.status,
        message: 'Live publishing is blocked because Dry-Run Mode is ON in Settings.',
        post,
      };
    }
    if (!options.confirmLivePublish) {
      return {
        ok: false,
        mode: 'dry_run',
        status: post.status,
        message: 'Explicit confirmation is required before publishing publicly to Facebook.',
        post,
      };
    }
  }

  // Content hash duplicate guard
  const duplicate = findPublishedDuplicate(db, post);
  if (duplicate) {
    const msg = `Duplicate prevented: identical content matches published post "${duplicate.title}" (${duplicate.meta_post_id || duplicate.id}).`;
    recordAttempt(db, {
      postId: post.id,
      attemptNumber: post.retry_count + 1,
      mode,
      phase: 'duplicate_check',
      outcome: 'blocked',
      errorMessage: msg,
      durationMs: Date.now() - startedAt,
      requestSummary: { content_hash: post.content_hash, matched_post_id: duplicate.id },
    });
    logActivity(db, {
      level: 'warn',
      category: 'duplicate_prevention',
      profileId: profile.id,
      postId: post.id,
      message: msg,
    });
    return {
      ok: false,
      mode,
      status: post.status,
      duplicateBlocked: true,
      message: msg,
      post,
    };
  }

  // Schedule window validation (Meta requires 10 minutes to 75 days in the future)
  let scheduledUnix: number | null = null;
  let scheduleCheck = { name: 'Schedule window', ok: true, detail: 'Publish immediately when triggered' };
  if (post.scheduled_for) {
    const schedMs = Date.parse(post.scheduled_for);
    const diffMin = (schedMs - Date.now()) / 60_000;
    if (Number.isNaN(schedMs)) {
      scheduleCheck = { name: 'Schedule window', ok: false, detail: 'Invalid scheduled date/time format' };
    } else if (options.trigger !== 'scheduler' && diffMin < 10) {
      scheduleCheck = {
        name: 'Schedule window',
        ok: false,
        detail: 'Meta native scheduling requires at least 10 minutes in the future (or clear schedule to publish now).',
      };
    } else if (diffMin > 75 * 24 * 60) {
      scheduleCheck = {
        name: 'Schedule window',
        ok: false,
        detail: 'Meta native scheduling allows up to 75 days in the future.',
      };
    } else if (options.trigger !== 'scheduler') {
      scheduledUnix = Math.floor(schedMs / 1000);
      scheduleCheck = {
        name: 'Schedule window',
        ok: true,
        detail: `Valid Meta scheduled window (${Math.round(diffMin)} min ahead)`,
      };
    }
  }

  // Media file checks (supports persistent Vercel Blob URLs and local dev disk)
  let mediaPath: string | null = null;
  const isBlobMedia = Boolean(post.media_url && isAllowedBlobUrl(post.media_url));
  let mediaCheck = { name: 'Media attachment', ok: true, detail: 'Text-only feed post' };
  if (post.media_type === 'reel') {
    if (!post.media_filename && !isBlobMedia) {
      mediaCheck = {
        name: 'Media attachment',
        ok: false,
        detail: 'Reel requires an uploaded .mp4 video file before live publishing.',
      };
    } else if (isBlobMedia) {
      const isMp4 = (post.media_mime || '').includes('mp4') || (post.media_filename || '').toLowerCase().endsWith('.mp4');
      mediaCheck = isMp4
        ? {
            name: 'Media attachment',
            ok: true,
            detail: `MP4 ready in object storage (${((post.media_size_bytes || 0) / (1024 * 1024)).toFixed(2)} MB)`,
          }
        : { name: 'Media attachment', ok: false, detail: 'Facebook Reels require an MP4 file.' };
    } else if (post.media_filename) {
      try {
        mediaPath = resolveSafeUploadPath(post.media_filename);
        const stat = fs.statSync(mediaPath);
        const isMp4 = (post.media_mime || '').includes('mp4') || post.media_filename.toLowerCase().endsWith('.mp4');
        if (!isMp4) {
          mediaCheck = { name: 'Media attachment', ok: false, detail: 'Facebook Reels require an MP4 file.' };
        } else if (stat.size > 100 * 1024 * 1024) {
          mediaCheck = { name: 'Media attachment', ok: false, detail: 'MP4 exceeds studio 100 MB upload limit.' };
        } else {
          mediaCheck = {
            name: 'Media attachment',
            ok: true,
            detail: `MP4 ready (${(stat.size / (1024 * 1024)).toFixed(2)} MB)`,
          };
        }
      } catch {
        mediaCheck = { name: 'Media attachment', ok: false, detail: 'Uploaded MP4 file is missing on server disk.' };
      }
    }
  } else if (post.media_type === 'image') {
    if (!post.media_filename && !isBlobMedia && post.is_sample) {
      mediaCheck = {
        name: 'Media attachment',
        ok: true,
        detail: 'Bundled sample image preview (upload your own image for live publishing)',
      };
    } else if (!post.media_filename && !isBlobMedia) {
      mediaCheck = { name: 'Media attachment', ok: false, detail: 'Image post requires an uploaded image file.' };
    } else if (isBlobMedia) {
      mediaCheck = {
        name: 'Media attachment',
        ok: true,
        detail: `Image ready in object storage (${Math.round((post.media_size_bytes || 0) / 1024)} KB)`,
      };
    } else if (post.media_filename) {
      try {
        mediaPath = resolveSafeUploadPath(post.media_filename);
        const stat = fs.statSync(mediaPath);
        mediaCheck = {
          name: 'Media attachment',
          ok: true,
          detail: `Image ready (${Math.round(stat.size / 1024)} KB)`,
        };
      } catch {
        mediaCheck = { name: 'Media attachment', ok: false, detail: 'Uploaded image file is missing on server disk.' };
      }
    }
  }

  const combinedCaption = buildCombinedCaption(post);
  const captionCheck = {
    name: 'Caption & hashtags',
    ok: combinedCaption.length > 0 && combinedCaption.length <= 2200,
    detail:
      combinedCaption.length === 0
        ? 'Caption is empty'
        : combinedCaption.length > 2200
          ? `Caption length (${combinedCaption.length}) exceeds 2,200 char guideline`
          : `${combinedCaption.length} chars ready`,
  };

  const pageCheck = {
    name: 'Meta Page connection',
    ok: profile.connection_status === 'verified' && Boolean(profile.page_id && profile.token_encrypted),
    detail:
      profile.connection_status === 'verified' && profile.page_id
        ? `Verified Page: ${profile.page_name || profile.page_id}`
        : `Status is "${profile.connection_status}". Verify OAuth or manual Page token before live publishing.`,
  };

  const approvalCheck = {
    name: 'Production approval gate',
    ok: post.stage === 'publishing',
    detail: `Stage: ${post.stage} · Status: ${post.status}`,
  };

  const checks = [approvalCheck, captionCheck, mediaCheck, scheduleCheck, pageCheck];

  // Dry-run path: NEVER publishes to Facebook, never invents post ID or metrics
  if (mode === 'dry_run') {
    const payloadChecksOk = approvalCheck.ok && captionCheck.ok && scheduleCheck.ok && mediaCheck.ok;
    const nextStatus = payloadChecksOk ? 'dry_run_verified' : 'failed';
    const now = new Date().toISOString();
    const apiVersion = getMetaApiVersion(db);
    const endpoint =
      post.media_type === 'reel'
        ? `POST https://graph.facebook.com/${apiVersion}/${profile.page_id || '{page_id}'}/video_reels`
        : post.media_type === 'image'
          ? `POST https://graph.facebook.com/${apiVersion}/${profile.page_id || '{page_id}'}/photos`
          : `POST https://graph.facebook.com/${apiVersion}/${profile.page_id || '{page_id}'}/feed`;

    db.prepare(`
      UPDATE posts SET
        status = ?,
        publish_mode = 'dry_run',
        last_error = ?,
        last_error_code = ?,
        upload_phase = 'dry_run_checked',
        updated_at = ?
      WHERE id = ?
    `).run(
      nextStatus,
      payloadChecksOk ? null : checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`).join(' | '),
      payloadChecksOk ? null : 'DRY_RUN_VALIDATION',
      now,
      post.id,
    );

    recordAttempt(db, {
      postId: post.id,
      attemptNumber: post.retry_count + 1,
      mode: 'dry_run',
      phase: 'validation',
      outcome: payloadChecksOk ? 'success' : 'failed',
      durationMs: Date.now() - startedAt,
      requestSummary: {
        endpoint,
        media_type: post.media_type,
        idempotency_key: post.idempotency_key,
        content_hash: post.content_hash,
        caption_length: combinedCaption.length,
        scheduled_unix: scheduledUnix,
        page_verified: pageCheck.ok,
      },
      responseSummary: {
        dry_run: true,
        published_externally: false,
        checks_passed: checks.filter((c) => c.ok).length,
        checks_total: checks.length,
      },
    });

    logActivity(db, {
      level: payloadChecksOk ? 'info' : 'warn',
      category: 'dry_run',
      profileId: profile.id,
      postId: post.id,
      message: payloadChecksOk
        ? `Dry-run validation passed for "${post.title}". No public Facebook post was created.`
        : `Dry-run validation found issues for "${post.title}".`,
      details: { checks, endpoint },
    });

    const updated = db.prepare('SELECT * FROM posts WHERE id = ?').get(post.id) as PostRow;
    return {
      ok: payloadChecksOk,
      mode: 'dry_run',
      status: updated.status,
      message: payloadChecksOk
        ? pageCheck.ok
          ? 'Dry-run passed all checks including Page verification. Ready for confirmed live publishing.'
          : 'Dry-run payload checks passed. Connect and verify a Meta Page token before live publishing.'
        : 'Dry-run failed one or more checks. Fix highlighted items and re-run.',
      checks,
      post: updated,
    };
  }

  // Live publishing path — strict preconditions
  if (!pageCheck.ok || !profile.token_encrypted || !profile.page_id) {
    return {
      ok: false,
      mode: 'live',
      status: post.status,
      message: 'Cannot publish live: Facebook Page connection is not verified.',
      checks,
      post,
    };
  }
  if (
    !mediaCheck.ok ||
    (post.media_type === 'image' && !mediaPath && !isBlobMedia) ||
    (post.media_type === 'reel' && !mediaPath && !isBlobMedia)
  ) {
    return {
      ok: false,
      mode: 'live',
      status: post.status,
      message: 'Live publishing requires an uploaded media file in local or object storage (bundled sample images cannot be published live).',
      checks,
      post,
    };
  }
  if (!captionCheck.ok || !scheduleCheck.ok) {
    return {
      ok: false,
      mode: 'live',
      status: post.status,
      message: 'Fix caption or schedule validation errors before publishing live.',
      checks,
      post,
    };
  }

  const version = getMetaApiVersion(db);
  const pageToken = decryptSecret(profile.token_encrypted);
  const attemptNumber = post.retry_count + 1;
  const nowStart = new Date().toISOString();

  // Atomic claim: only one caller can move the post into 'publishing'. A second caller gets nothing sent.
  const claim = db.prepare(`
    UPDATE posts SET status = 'publishing', publish_mode = 'live', upload_phase = 'initializing',
      last_error = NULL, last_error_code = NULL, updated_at = ?
    WHERE id = ? AND stage = 'publishing' AND needs_reconciliation = 0
      AND status IN ('approved', 'scheduled', 'failed', 'dry_run_verified')
      AND meta_post_id IS NULL AND meta_video_id IS NULL
  `).run(nowStart, post.id);
  if (claim.changes !== 1) {
    const current = db.prepare('SELECT * FROM posts WHERE id = ?').get(post.id) as PostRow;
    return {
      ok: false,
      mode: 'live',
      status: current.status,
      duplicateBlocked: true,
      message: 'Another publish for this post is already running or finished. Nothing was sent to Facebook.',
      post: current,
    };
  }

  // Set to true just before the first call to Meta. After that, a failure has an unknown outcome.
  let requestSent = false;
  try {
    let metaPostId: string | null = null;
    let metaVideoId: string | null = null;
    let metaPermalinkUrl: string | null = null;
    let finalPhase = 'published';

    requestSent = true;
    if (post.media_type === 'reel' && (mediaPath || isBlobMedia)) {
      const mediaData = await readMediaBuffer({
        filename: post.media_filename,
        mediaUrl: post.media_url,
      });
      const result = await publishReelThreePhase({
        version,
        pageId: profile.page_id,
        pageToken,
        buffer: mediaData.buffer,
        fileSize: mediaData.sizeBytes,
        description: combinedCaption,
        scheduledUnix,
        onPhase: (phase) => {
          db.prepare('UPDATE posts SET upload_phase = ?, updated_at = ? WHERE id = ?').run(
            phase,
            new Date().toISOString(),
            post.id,
          );
        },
      });
      metaVideoId = result.videoId;
      metaPostId = result.postId || result.videoId;
      metaPermalinkUrl = result.permalinkUrl;
      finalPhase = result.uploadStatus;
    } else if (post.media_type === 'image' && (mediaPath || isBlobMedia)) {
      const mediaData = await readMediaBuffer({
        filename: post.media_filename,
        mediaUrl: post.media_url,
      });
      const result = await publishPhotoPost({
        version,
        pageId: profile.page_id,
        pageToken,
        buffer: mediaData.buffer,
        mimeType: post.media_mime || 'image/jpeg',
        filename: post.media_original_name || 'post-image.jpg',
        caption: combinedCaption,
        scheduledUnix,
      });
      metaPostId = result.postId;
      metaPermalinkUrl = result.permalinkUrl;
    } else {
      const result = await publishFeedTextPost({
        version,
        pageId: profile.page_id,
        pageToken,
        message: combinedCaption,
        scheduledUnix,
      });
      metaPostId = result.postId;
      metaPermalinkUrl = result.permalinkUrl;
    }

    const doneAt = new Date().toISOString();
    const nextStatus = scheduledUnix ? 'scheduled' : 'published';
    db.prepare(`
      UPDATE posts SET
        status = ?,
        meta_video_id = ?,
        meta_post_id = ?,
        meta_permalink_url = ?,
        published_at = ?,
        upload_phase = ?,
        next_retry_at = NULL,
        last_error = NULL,
        last_error_code = NULL,
        updated_at = ?
      WHERE id = ?
    `).run(
      nextStatus,
      metaVideoId,
      metaPostId,
      metaPermalinkUrl,
      scheduledUnix ? null : doneAt,
      finalPhase,
      doneAt,
      post.id,
    );

    recordAttempt(db, {
      postId: post.id,
      attemptNumber,
      mode: 'live',
      phase: finalPhase,
      outcome: 'success',
      httpStatus: 200,
      durationMs: Date.now() - startedAt,
      requestSummary: {
        media_type: post.media_type,
        page_id: profile.page_id,
        api_version: version,
        idempotency_key: post.idempotency_key,
      },
      responseSummary: {
        meta_post_id: metaPostId,
        meta_video_id: metaVideoId,
        permalink_url: metaPermalinkUrl,
      },
    });

    logActivity(db, {
      level: 'info',
      category: 'publish_live',
      profileId: profile.id,
      postId: post.id,
      message: scheduledUnix
        ? `Scheduled "${post.title}" on Facebook via Meta Graph API (ID: ${metaPostId}).`
        : `Published "${post.title}" live to Facebook Page "${profile.page_name || profile.page_id}" (ID: ${metaPostId}).`,
      details: { meta_post_id: metaPostId, meta_video_id: metaVideoId, permalink_url: metaPermalinkUrl },
    });

    const updated = db.prepare('SELECT * FROM posts WHERE id = ?').get(post.id) as PostRow;
    return {
      ok: true,
      mode: 'live',
      status: updated.status,
      message: scheduledUnix
        ? `Post scheduled natively on Facebook (ID: ${metaPostId}).`
        : `Published live to Facebook (ID: ${metaPostId}).`,
      metaPostId,
      metaVideoId,
      metaPermalinkUrl,
      post: updated,
    };
  } catch (err) {
    const isMeta = err instanceof MetaApiError;
    const errorCode = isMeta ? err.code : 'PUBLISH_ERROR';
    const message = redactText(err instanceof Error ? err.message : 'Publishing failed.');
    const remediation = isMeta ? err.remediation : 'Check activity logs and retry safely.';
    const retryable = isMeta ? err.retryable : false;
    // Uncertain: the request left this server, but we do not know if Facebook accepted it.
    const uncertain = requestSent && (!isMeta || err.code === 'TIMEOUT' || err.code === 'NETWORK_ERROR' || err.status >= 500);
    const nextRetryCount = post.retry_count + 1;
    const backoffMinutes = Math.min(60, Math.pow(2, nextRetryCount));
    const nextRetryAt =
      !uncertain && retryable && nextRetryCount < post.max_retries
        ? new Date(Date.now() + backoffMinutes * 60_000).toISOString()
        : null;
    const needsReconciliation = uncertain ? 1 : 0;

    if (isMeta && err.code === '190') {
      db.prepare(`UPDATE profiles SET connection_status = 'expired', last_error = ?, updated_at = ? WHERE id = ?`).run(
        message,
        new Date().toISOString(),
        profile.id,
      );
    }

    db.prepare(`
      UPDATE posts SET
        status = 'failed',
        retry_count = ?,
        next_retry_at = ?,
        last_error = ?,
        last_error_code = ?,
        upload_phase = 'failed',
        needs_reconciliation = ?,
        updated_at = ?
      WHERE id = ?
    `).run(
      nextRetryCount,
      nextRetryAt,
      `${message} ${remediation}`,
      uncertain ? 'UNCERTAIN_OUTCOME' : errorCode,
      needsReconciliation,
      new Date().toISOString(),
      post.id,
    );

    recordAttempt(db, {
      postId: post.id,
      attemptNumber,
      mode: 'live',
      phase: 'api_publish',
      outcome: 'failed',
      httpStatus: isMeta ? err.status : null,
      metaErrorCode: errorCode,
      errorMessage: message,
      durationMs: Date.now() - startedAt,
      requestSummary: { media_type: post.media_type, api_version: version, page_id: profile.page_id },
    });

    logActivity(db, {
      level: 'error',
      category: 'publish_error',
      profileId: profile.id,
      postId: post.id,
      message: `Live publish failed for "${post.title}" (${errorCode}): ${message}`,
      details: { remediation, retryable, next_retry_at: nextRetryAt },
    });

    const updated = db.prepare('SELECT * FROM posts WHERE id = ?').get(post.id) as PostRow;
    return {
      ok: false,
      mode: 'live',
      status: updated.status,
      message,
      errorCode,
      remediation,
      post: updated,
    };
  }
}

// Startup recovery: a post still marked 'publishing' after a restart may or may not have reached Facebook.
// It is moved to 'failed' with a reconciliation flag. It is never retried automatically.
export function recoverInterruptedPublishing(db: Database.Database): number {
  const result = db.prepare(`
    UPDATE posts SET status = 'failed', needs_reconciliation = 1, next_retry_at = NULL,
      last_error = 'Interrupted while publishing. Check the Facebook Page before retrying.',
      last_error_code = 'INTERRUPTED', updated_at = ?
    WHERE status = 'publishing' AND meta_post_id IS NULL AND meta_video_id IS NULL
  `).run(new Date().toISOString());
  return result.changes;
}

// A person has checked Facebook and confirmed the post is NOT there. Only then may it be retried.
export function clearReconciliationFlag(db: Database.Database, postId: string): boolean {
  const result = db.prepare(
    "UPDATE posts SET needs_reconciliation = 0, last_error_code = NULL, updated_at = ? WHERE id = ? AND needs_reconciliation = 1",
  ).run(new Date().toISOString(), postId);
  return result.changes === 1;
}
