// Pure rules for multi-destination publishing. No database, no network, no clock except
// the "now" value passed in. Every rule here is pinned down by scripts/test-destination-rules.ts.

import { createHash } from 'node:crypto';

// Statuses that count as "still to publish" for inventory. Published, failed, cancelled and
// draft/in_review items do not count.
export const OPEN_STATUSES = ['planned', 'approved', 'scheduled', 'publishing', 'dry_run_verified'] as const;

export const ROLLING_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

// Pakistan has no daylight saving time, so a fixed +05:00 offset is exact for Asia/Karachi.
export const KARACHI_OFFSET_MS = 5 * 60 * 60 * 1000;

// Content hash for ONE destination post. The asset's media hash, this destination's caption and
// its hashtags go in. Editing one destination's caption changes only that destination's hash,
// so only that destination's approval stops matching.
export function destinationContentHash(input: {
  assetMediaHash: string | null;
  caption: string;
  hashtags: string;
  youtubeMetadata?: {title:string;privacyStatus:string;categoryId:string;madeForKids:boolean;containsSyntheticMedia:boolean}|null;
}): string {
  // No trimming: even a whitespace-only edit is a content change and must withdraw the approval.
  const metadata=input.youtubeMetadata;
  const fields:unknown[]=[input.assetMediaHash ?? '', input.caption, input.hashtags];
  // Preserve every existing Meta hash; only YouTube metadata extends the approval identity.
  if(metadata)fields.push([metadata.title,metadata.privacyStatus,metadata.categoryId,metadata.madeForKids,metadata.containsSyntheticMedia]);
  const canonical = JSON.stringify(fields);
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

// Low-water line in whole posts. Rounds DOWN, and is never less than 1, so a small target
// still has a refill trigger. Examples: 14 at 25% -> 3, 14 at 10% -> 1, 56 at 25% -> 14.
export function lowWaterThreshold(weeklyTarget: number, lowWaterPct: 10 | 25): number {
  return Math.max(1, Math.floor((weeklyTarget * lowWaterPct) / 100));
}

// Refill starts when the open count is AT or BELOW the low-water line.
export function needsRefill(openCount: number, weeklyTarget: number, lowWaterPct: 10 | 25): boolean {
  return openCount <= lowWaterThreshold(weeklyTarget, lowWaterPct);
}

// How many more posts the planner should add. Refill stops at exactly 100% of the target.
export function slotsToFill(openCount: number, weeklyTarget: number, lowWaterPct: 10 | 25): number {
  if (!needsRefill(openCount, weeklyTarget, lowWaterPct)) return 0;
  return Math.max(0, weeklyTarget - openCount);
}

// Rolling inventory: open posts planned in [now, now + 7 days). The start is included and the
// end is excluded, so a post exactly 7 days away is NOT counted. Past posts are not counted.
export function rollingInventoryCount(
  rows: ReadonlyArray<{ status: string; planned_at: string | null }>,
  nowMs: number,
): number {
  const open = new Set<string>(OPEN_STATUSES);
  let count = 0;
  for (const row of rows) {
    if (!open.has(row.status) || !row.planned_at) continue;
    const t = Date.parse(row.planned_at);
    if (Number.isNaN(t)) continue;
    if (t >= nowMs && t < nowMs + ROLLING_WINDOW_MS) count += 1;
  }
  return count;
}

// Reporting only: the Monday 00:00 (Karachi time) that starts the calendar week containing
// the given instant. Returned as a UTC epoch in milliseconds.
export function karachiWeekStartMs(instantMs: number): number {
  const local = new Date(instantMs + KARACHI_OFFSET_MS);
  // getUTCDay: Sunday = 0 ... Saturday = 6. Monday-based offset: Sunday counts as day 6.
  const daysSinceMonday = (local.getUTCDay() + 6) % 7;
  const localMidnight = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
  return localMidnight - daysSinceMonday * 24 * 60 * 60 * 1000 - KARACHI_OFFSET_MS;
}
