import type Database from 'better-sqlite3';
import { isDryRunEnabled, logActivity, type PostRow } from './db.ts';
import { executePostPublish } from './publisher.ts';
import { hasValidApproval, isDemoOrSample } from './approvals.ts';

let timer: NodeJS.Timeout | null = null;
let ticking = false;

export function startScheduler(db: Database.Database, intervalMs = 30_000): void {
  if (timer) return;
  timer = setInterval(() => {
    void runSchedulerTick(db);
  }, intervalMs);
  timer.unref?.();
}

export function stopScheduler(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}

export async function runSchedulerTick(db: Database.Database): Promise<void> {
  if (ticking) return;
  ticking = true;
  try {
    const nowIso = new Date().toISOString();
    const dryRun = isDryRunEnabled(db);

    // Due scheduled posts that haven't been sent natively to Meta yet
    const dueScheduled = db
      .prepare(
        `SELECT * FROM posts
         WHERE stage = 'publishing'
           AND status = 'scheduled'
           AND meta_post_id IS NULL
           AND needs_reconciliation = 0
           AND scheduled_for IS NOT NULL
           AND scheduled_for <= ?
         LIMIT 5`,
      )
      .all(nowIso) as PostRow[];

    for (const post of dueScheduled) {
      // Demo content and live posts without recorded consent are never sent, even when due.
      if (isDemoOrSample(post)) continue;
      if (!dryRun && post.publish_mode === 'live' && !hasValidApproval(db, post.id, post.content_hash, ['live_consent'])) continue;
      logActivity(db, {
        level: 'info',
        category: 'scheduler',
        profileId: post.profile_id,
        postId: post.id,
        message: dryRun
          ? `Scheduler triggered dry-run check for due post "${post.title}" (Dry-Run Mode ON).`
          : `Scheduler triggered live publish for due post "${post.title}".`,
      });
      await executePostPublish(db, post.id, {
        requestedMode: dryRun ? 'dry_run' : post.publish_mode,
        confirmLivePublish: !dryRun && post.publish_mode === 'live',
        trigger: 'scheduler',
      });
    }

    // Automatic retry queue for retryable failures whose backoff elapsed
    const dueRetries = db
      .prepare(
        `SELECT * FROM posts
         WHERE stage = 'publishing'
           AND status = 'failed'
           AND publish_mode = 'live'
           AND needs_reconciliation = 0
           AND retry_count < max_retries
           AND next_retry_at IS NOT NULL
           AND next_retry_at <= ?
         LIMIT 3`,
      )
      .all(nowIso) as PostRow[];

    for (const post of dueRetries) {
      if (dryRun) continue;
      logActivity(db, {
        level: 'info',
        category: 'retry',
        profileId: post.profile_id,
        postId: post.id,
        message: `Auto-retry #${post.retry_count + 1} starting for "${post.title}".`,
      });
      await executePostPublish(db, post.id, {
        requestedMode: 'live',
        confirmLivePublish: true,
        trigger: 'retry',
      });
    }
  } catch (err) {
    console.error('Scheduler tick error:', err instanceof Error ? err.message : err);
  } finally {
    ticking = false;
  }
}
