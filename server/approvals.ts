import crypto from 'node:crypto';
import type Database from 'better-sqlite3';

// Approval actions, in the order they happen in the workflow.
//   intake_approve  : Step 1 - the content idea is approved for rendering.
//   final_approve   : Step 3 - the rendered reel is approved for publishing (binds to the media).
//   queue_approve   : legacy draft flow - the post is approved into the Publishing Queue.
//   live_consent    : recorded when a post is scheduled for live publishing.
export type ApprovalAction = 'intake_approve' | 'final_approve' | 'queue_approve' | 'live_consent';

export interface ApprovalInput {
  entityType: 'intake' | 'post' | 'reel_asset' | 'destination_post';
  entityId: string;
  action: ApprovalAction;
  actor: string;
  contentHash: string;
  note?: string | null;
}

// Every approval is stored with the content hash it was given for.
// Nothing here trusts a client-supplied name: the caller passes the actor from the verified session.
export function recordApproval(db: Database.Database, input: ApprovalInput): string {
  const id = `appr_${crypto.randomUUID()}`;
  db.prepare(`
    INSERT INTO approvals (id, entity_type, entity_id, action, actor, content_hash, note, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    input.entityType,
    input.entityId,
    input.action,
    input.actor.slice(0, 80) || 'Unknown actor',
    input.contentHash,
    input.note ? input.note.slice(0, 500) : null,
    new Date().toISOString(),
  );
  return id;
}

// True only if an active approval exists for this entity AND it was given for the current content.
export function hasValidApproval(
  db: Database.Database,
  entityId: string,
  contentHash: string,
  actions: ApprovalAction[],
): boolean {
  const placeholders = actions.map(() => '?').join(',');
  const row = db
    .prepare(
      `SELECT 1 AS ok FROM approvals
       WHERE entity_id = ? AND content_hash = ? AND invalidated_at IS NULL
         AND action IN (${placeholders})
       LIMIT 1`,
    )
    .get(entityId, contentHash, ...actions) as { ok: number } | undefined;
  return Boolean(row);
}

// Called whenever approved content changes. Marks older approvals invalid, sends the post
// back to review, and sends the matching intake item back to Final Review.
// Returns the number of approvals that were invalidated.
export function invalidatePostApprovals(db: Database.Database, postId: string, reason: string): number {
  const stamp = new Date().toISOString();
  db.prepare("UPDATE approvals SET invalidated_at=?,invalidated_reason=? WHERE entity_type='reel_asset' AND entity_id IN (SELECT id FROM reel_assets WHERE legacy_post_id=?) AND invalidated_at IS NULL").run(stamp,reason.slice(0,200),postId);
  db.prepare("UPDATE reel_assets SET status='returned',updated_at=? WHERE legacy_post_id=? AND status='approved'").run(stamp,postId);
  db.prepare("UPDATE destination_posts SET planned_at=NULL,approved_at=NULL,approved_by=NULL,queue_position=NULL,updated_at=? WHERE asset_id IN (SELECT id FROM reel_assets WHERE legacy_post_id=?) AND status NOT IN ('published','publishing') AND needs_reconciliation=0").run(stamp,postId);
  const result = db
    .prepare(
      `UPDATE approvals SET invalidated_at = ?, invalidated_reason = ?
       WHERE entity_id = ? AND invalidated_at IS NULL`,
    )
    .run(stamp, reason.slice(0, 200), postId);
  // Intake items that were rendered or planned from this post go back to Final Review,
  // so a person must approve again before the content can move on.
  db.prepare(`
    UPDATE studio_intake SET stage = 'review', planned_at = NULL, updated_at = ?
    WHERE post_id = ? AND stage IN ('approved', 'planned')
  `).run(stamp, postId);
  // The post itself: drop any approval state and return it to production review.
  db.prepare(`
    UPDATE posts SET stage = 'production', status = 'in_review', approved_at = NULL, approved_by = NULL,
      next_retry_at = NULL, updated_at = ?
    WHERE id = ? AND status IN ('approved', 'scheduled', 'dry_run_verified', 'failed')
      AND meta_post_id IS NULL AND meta_video_id IS NULL
  `).run(stamp, postId);
  return result.changes;
}

// Demo and sample content is for preview only. It must never enter publishing.
export function isDemoOrSample(post: { is_sample?: number | null }): boolean {
  return Number(post.is_sample ?? 0) === 1;
}
