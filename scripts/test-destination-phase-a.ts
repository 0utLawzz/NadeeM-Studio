// Phase A tests: additive multi-destination schema, legacy mirror, database rules and pure rules.
// Everything runs in temp folders with synthetic data. No live credentials, no network.
// Run: npm run test:phase-a

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { getDb } from '../server/db.ts';
import { applyDestinationSchema } from '../server/destinationSchema.ts';
import {
  destinationContentHash,
  karachiWeekStartMs,
  lowWaterThreshold,
  needsRefill,
  rollingInventoryCount,
  slotsToFill,
} from '../server/destinationRules.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-phase-a-'));
const NEW_TABLES = ['destinations', 'reel_assets', 'destination_posts', 'cross_brand_grants'];
const NEW_TRIGGERS = ['trg_destination_posts_same_brand', 'trg_destination_posts_no_sample', 'trg_cross_brand_grants_needs_other_brand', 'trg_reel_return_withdraws_approvals'];
const NOW = '2027-01-01T07:00:00.000Z'; // Friday 12:00 in Karachi

let passed = 0;
const check = (name: string, fn: () => void) => {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
};

function insertProfile(db: Database.Database, id: string, name: string, pageId: string | null) {
  db.prepare(`INSERT INTO profiles (id, name, platform, handle, page_id, page_name, page_category, page_link,
      avatar_url, followers_count, fan_count, token_encrypted, token_source, token_expires_at, token_last_4,
      token_scopes_json, page_tasks_json, connection_status, last_verified_at, last_error, is_default, created_at, updated_at)
    VALUES (?, ?, 'facebook_page', 'synthetic', ?, ?, 'Test', NULL, NULL, NULL, NULL, NULL, 'manual', NULL, '0000',
      '[]', '[]', ?, NULL, NULL, 0, ?, ?)`)
    .run(id, name, pageId, pageId ? `${name} Page` : null, pageId ? 'verified' : 'disconnected', NOW, NOW);
}

interface LegacyPost {
  id: string;
  profile_id: string;
  status: string;
  stage: string;
  media_type?: string;
  media_filename?: string | null;
  meta_post_id?: string | null;
  meta_video_id?: string | null;
  needs_reconciliation?: number;
  is_sample?: number;
  scheduled_for?: string | null;
  published_at?: string | null;
  caption?: string;
  hashtags?: string;
}

function insertLegacyPost(db: Database.Database, p: LegacyPost) {
  db.prepare(`INSERT INTO posts (id, profile_id, title, caption, hashtags, media_type, media_filename, stage, status,
      publish_mode, scheduled_for, idempotency_key, content_hash, meta_post_id, meta_video_id, needs_reconciliation,
      is_sample, published_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'dry_run', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    p.id, p.profile_id, `Synthetic ${p.id}`, p.caption ?? 'Synthetic caption', p.hashtags ?? '#Test',
    p.media_type ?? 'reel', p.media_filename ?? null, p.stage, p.status, p.scheduled_for ?? null,
    'key_' + p.id, 'hash_' + p.id, p.meta_post_id ?? null, p.meta_video_id ?? null, p.needs_reconciliation ?? 0,
    p.is_sample ?? 0, p.published_at ?? null, NOW, NOW,
  );
}

function snapshot(db: Database.Database, table: string): string {
  return JSON.stringify(db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all());
}

function tableExists(db: Database.Database, name: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
}

try {
  // ---------------------------------------------------------------- legacy copy
  // Build a synthetic "before Phase A" database: current schema, then remove the new tables
  // so it looks like an installation that has never seen this migration.
  const legacyPath = path.join(root, 'legacy.db');
  const legacy = getDb(legacyPath);
  insertProfile(legacy, 'profile_legacy_a', 'Synthetic Brand A', 'page_a_1');
  insertProfile(legacy, 'profile_legacy_b', 'Synthetic Brand B', null);
  legacy.prepare(`INSERT INTO studio_pipeline_settings (profile_id, target, low, publish_target, low_water_pct, production_target, times)
    VALUES ('profile_legacy_a', 10, 10, 10, 10, 14, '08:00')`).run();

  insertLegacyPost(legacy, { id: 'L1_draft', profile_id: 'profile_legacy_a', status: 'draft', stage: 'production', media_type: 'text', media_filename: null });
  insertLegacyPost(legacy, { id: 'L2_review', profile_id: 'profile_legacy_a', status: 'in_review', stage: 'production', media_filename: 'l2.mp4' });
  insertLegacyPost(legacy, { id: 'L3_approved', profile_id: 'profile_legacy_a', status: 'approved', stage: 'publishing', media_filename: 'l3.mp4' });
  insertLegacyPost(legacy, { id: 'L4_scheduled', profile_id: 'profile_legacy_a', status: 'scheduled', stage: 'publishing', media_filename: 'l4.mp4', scheduled_for: '2027-01-05T09:00:00.000Z' });
  insertLegacyPost(legacy, { id: 'L5_published', profile_id: 'profile_legacy_a', status: 'published', stage: 'publishing', media_filename: 'l5.mp4', meta_post_id: 'fb_111', published_at: NOW });
  insertLegacyPost(legacy, { id: 'L6_failed_but_posted', profile_id: 'profile_legacy_a', status: 'failed', stage: 'publishing', media_filename: 'l6.mp4', meta_post_id: 'fb_222' });
  insertLegacyPost(legacy, { id: 'L7_uncertain', profile_id: 'profile_legacy_a', status: 'failed', stage: 'publishing', media_filename: 'l7.mp4', needs_reconciliation: 1 });
  insertLegacyPost(legacy, { id: 'L8_demo', profile_id: 'profile_legacy_a', status: 'in_review', stage: 'production', media_filename: 'demo.mp4', is_sample: 1 });
  insertLegacyPost(legacy, { id: 'L9_interrupted', profile_id: 'profile_legacy_b', status: 'publishing', stage: 'publishing', media_filename: 'l9.mp4' });

  // A legacy approval that exists today. Phase A must leave it exactly as it is.
  legacy.prepare(`INSERT INTO approvals (id, entity_type, entity_id, action, actor, content_hash, created_at)
    VALUES ('appr_legacy_l3', 'post', 'L3_approved', 'queue_approve', 'Synthetic Tester', 'hash_L3_approved', ?)`).run(NOW);

  const postsBefore = snapshot(legacy, 'posts');
  const approvalsBefore = snapshot(legacy, 'approvals');
  const pipelineBefore = snapshot(legacy, 'studio_pipeline_settings');

  // Remove the Phase A objects, then run the migration the way a real upgrade would.
  legacy.exec('DROP TABLE IF EXISTS cross_brand_grants; DROP TABLE IF EXISTS destination_posts; DROP TABLE IF EXISTS reel_assets; DROP TABLE IF EXISTS destinations;');
  assert.ok(!tableExists(legacy, 'destinations'), 'fixture starts without Phase A tables');
  applyDestinationSchema(legacy);

  // ---------------------------------------------------------------- migration results
  check('migration creates all four new tables and three triggers', () => {
    for (const t of NEW_TABLES) assert.ok(tableExists(legacy, t), `table ${t} exists`);
    const triggers = (legacy.prepare("SELECT name FROM sqlite_master WHERE type='trigger'").all() as { name: string }[]).map((r) => r.name);
    for (const t of NEW_TRIGGERS) assert.ok(triggers.includes(t), `trigger ${t} exists`);
  });

  check('legacy posts, approvals and queue settings are byte-for-byte unchanged', () => {
    assert.equal(snapshot(legacy, 'posts'), postsBefore);
    assert.equal(snapshot(legacy, 'approvals'), approvalsBefore);
    assert.equal(snapshot(legacy, 'studio_pipeline_settings'), pipelineBefore);
  });

  check('one default destination per brand, copying the brand queue settings', () => {
    const rows = legacy.prepare('SELECT id, profile_id, platform, publisher, external_id, weekly_target, low_water_pct, slot_times, timezone, legacy_default FROM destinations ORDER BY id').all() as Record<string, unknown>[];
    assert.equal(rows.length, 2);
    const a = rows.find((r) => r['profile_id'] === 'profile_legacy_a')!;
    assert.equal(a['id'], 'dest_legacy_profile_legacy_a');
    assert.equal(a['platform'], 'facebook_page');
    assert.equal(a['publisher'], 'direct_meta');
    assert.equal(a['external_id'], 'page_a_1');
    assert.equal(a['weekly_target'], 10, 'publish_target is copied');
    assert.equal(a['low_water_pct'], 10, 'low_water_pct is copied');
    assert.equal(a['slot_times'], '08:00', 'slot times are copied');
    assert.equal(a['timezone'], 'Asia/Karachi');
    assert.equal(a['legacy_default'], 1);
    const b = rows.find((r) => r['profile_id'] === 'profile_legacy_b')!;
    assert.equal(b['weekly_target'], 14, 'a brand without settings gets 14');
    assert.equal(b['low_water_pct'], 25, 'and 25%');
    assert.equal(b['external_id'], null, 'a brand with no Page gets no external ID');
  });

  check('every legacy post is mirrored once, as an asset and a destination post', () => {
    const assets = legacy.prepare('SELECT COUNT(*) AS n FROM reel_assets WHERE legacy_post_id IS NOT NULL').get() as { n: number };
    const dps = legacy.prepare('SELECT COUNT(*) AS n FROM destination_posts WHERE legacy_post_id IS NOT NULL').get() as { n: number };
    assert.equal(assets.n, 9);
    assert.equal(dps.n, 9);
  });

  check('legacy statuses map safely: nothing is shown as approved or scheduled', () => {
    const map = Object.fromEntries(
      (legacy.prepare('SELECT legacy_post_id AS id, status FROM destination_posts WHERE legacy_post_id IS NOT NULL').all() as { id: string; status: string }[])
        .map((r) => [r.id, r.status]),
    );
    assert.deepEqual(map, {
      L1_draft: 'draft',
      L2_review: 'in_review',
      L3_approved: 'in_review',
      L4_scheduled: 'in_review',
      L5_published: 'published',
      L6_failed_but_posted: 'published',
      L7_uncertain: 'in_review',
      L8_demo: 'in_review',
      L9_interrupted: 'in_review',
    });
  });

  check('a post that already has a Facebook ID is always shown as published, never republished', () => {
    const row = legacy.prepare("SELECT status, meta_post_id FROM destination_posts WHERE legacy_post_id='L6_failed_but_posted'").get() as { status: string; meta_post_id: string };
    assert.equal(row.status, 'published');
    assert.equal(row.meta_post_id, 'fb_222');
  });

  check('the uncertain-outcome flag is carried over, so retry stays blocked', () => {
    const row = legacy.prepare("SELECT needs_reconciliation FROM destination_posts WHERE legacy_post_id='L7_uncertain'").get() as { needs_reconciliation: number };
    assert.equal(row.needs_reconciliation, 1);
  });

  check('no destination approval is manufactured for any legacy item', () => {
    const count = legacy.prepare("SELECT COUNT(*) AS n FROM approvals WHERE entity_type='destination_post'").get() as { n: number };
    assert.equal(count.n, 0);
    const dp = legacy.prepare('SELECT COUNT(*) AS n FROM destination_posts WHERE approved_at IS NOT NULL OR approved_by IS NOT NULL').get() as { n: number };
    assert.equal(dp.n, 0, 'no approved_at or approved_by on legacy mirrors');
    const assets = legacy.prepare("SELECT COUNT(*) AS n FROM reel_assets WHERE final_approved_at IS NOT NULL OR status='approved'").get() as { n: number };
    assert.equal(assets.n, 0, 'no final approval on legacy assets');
  });

  check('the legacy demo post is mirrored as a sample and kept out of every queue', () => {
    const row = legacy.prepare("SELECT is_sample, status FROM reel_assets WHERE legacy_post_id='L8_demo'").get() as { is_sample: number; status: string };
    assert.equal(row.is_sample, 1);
    assert.equal(row.status, 'legacy_unverified');
  });

  check('running the migration again changes nothing (idempotent on every start)', () => {
    const before = [
      legacy.prepare('SELECT COUNT(*) AS n FROM destinations').get(),
      legacy.prepare('SELECT COUNT(*) AS n FROM reel_assets').get(),
      legacy.prepare('SELECT COUNT(*) AS n FROM destination_posts').get(),
    ];
    const dpBefore = snapshot(legacy, 'destination_posts');
    applyDestinationSchema(legacy);
    applyDestinationSchema(legacy);
    const after = [
      legacy.prepare('SELECT COUNT(*) AS n FROM destinations').get(),
      legacy.prepare('SELECT COUNT(*) AS n FROM reel_assets').get(),
      legacy.prepare('SELECT COUNT(*) AS n FROM destination_posts').get(),
    ];
    assert.deepEqual(after, before);
    assert.equal(snapshot(legacy, 'destination_posts'), dpBefore);
  });

  check('a later change to the legacy post does NOT overwrite the mirror', () => {
    legacy.prepare("UPDATE posts SET caption='Changed on the legacy side' WHERE id='L2_review'").run();
    applyDestinationSchema(legacy);
    const row = legacy.prepare("SELECT caption FROM destination_posts WHERE legacy_post_id='L2_review'").get() as { caption: string };
    assert.equal(row.caption, 'Synthetic caption', 'mirror keeps its original caption');
  });

  check('a post created after the migration is mirrored on the next start', () => {
    insertLegacyPost(legacy, { id: 'L10_new', profile_id: 'profile_legacy_a', status: 'draft', stage: 'production', media_type: 'text', media_filename: null });
    applyDestinationSchema(legacy);
    const row = legacy.prepare("SELECT status FROM destination_posts WHERE legacy_post_id='L10_new'").get() as { status: string };
    assert.equal(row.status, 'draft');
  });

  legacy.close();

  // ---------------------------------------------------------------- database rules on a fresh schema
  const fresh = getDb(path.join(root, 'fresh.db'));
  insertProfile(fresh, 'profile_a', 'Brand A', 'page_a');
  insertProfile(fresh, 'profile_b', 'Brand B', 'page_b');
  const now = NOW;
  const addDest = (id: string, profile: string, platform = 'facebook_page', publisher = 'direct_meta', extra: Record<string, unknown> = {}) => {
    const v = { weekly_target: 14, low_water_pct: 25, ...extra };
    fresh.prepare(`INSERT INTO destinations (id, profile_id, platform, publisher, label, external_id, weekly_target, low_water_pct,
        created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, profile, platform, publisher, id, id + '_ext', v.weekly_target, v.low_water_pct, now, now);
  };
  const addAsset = (id: string, brand: string, sample = 0) => {
    fresh.prepare(`INSERT INTO reel_assets (id, brand_profile_id, kind, title, media_filename, media_hash, status, is_sample, created_at, updated_at)
      VALUES (?, ?, 'reel', ?, ?, ?, 'approved', ?, ?, ?)`).run(id, brand, id, id + '.mp4', 'media_' + id, sample, now, now);
  };
  const addDP = (id: string, asset: string, dest: string, key = 'k_' + id) => {
    fresh.prepare(`INSERT INTO destination_posts (id, asset_id, destination_id, caption, hashtags, content_hash, status, idempotency_key, created_at, updated_at)
      VALUES (?, ?, ?, 'cap', '#t', ?, 'in_review', ?, ?, ?)`).run(id, asset, dest, 'h_' + id, key, now, now);
  };
  const throws = (fn: () => void, pattern?: RegExp) => {
    try { fn(); } catch (e) {
      if (pattern) assert.match(String((e as Error).message), pattern);
      return;
    }
    assert.fail('expected a database error');
  };

  addDest('dest_a1', 'profile_a');
  addDest('dest_b1', 'profile_b');
  addAsset('asset_a', 'profile_a');
  addAsset('asset_sample', 'profile_a', 1);

  check('a destination can be created with any platform and adapter (no fixed platform list)', () => {
    addDest('dest_yt', 'profile_a', 'youtube_channel', 'youtube_api');
    addDest('dest_buf', 'profile_a', 'facebook_page', 'buffer');
    const n = fresh.prepare('SELECT COUNT(*) AS n FROM destinations WHERE profile_id=?').get('profile_a') as { n: number };
    assert.equal(n.n, 3, 'dest_a1, dest_yt and dest_buf');
  });

  check('there is no limit on the number of accounts per brand', () => {
    for (let i = 0; i < 30; i += 1) addDest(`dest_many_${i}`, 'profile_b', 'facebook_page', 'direct_meta');
    const n = fresh.prepare('SELECT COUNT(*) AS n FROM destinations WHERE profile_id=?').get('profile_b') as { n: number };
    assert.equal(n.n, 31);
  });

  check('same-brand fan-out is allowed without any grant', () => {
    addDP('dp_a_a1', 'asset_a', 'dest_a1');
    addDP('dp_a_yt', 'asset_a', 'dest_yt');
  });

  check('one asset cannot be queued twice on the same destination', () => {
    throws(() => addDP('dp_dup', 'asset_a', 'dest_a1', 'k_other'), /UNIQUE/);
  });

  check('the same idempotency key cannot be used twice', () => {
    throws(() => addDP('dp_key_dup', 'asset_a', 'dest_buf', 'k_dp_a_a1'), /UNIQUE/);
  });

  check('cross-brand posting is refused without an explicit grant', () => {
    throws(() => addDP('dp_cross_no_grant', 'asset_a', 'dest_b1'), /explicit grant/);
  });

  check('a cross-brand grant must point to a destination of another brand', () => {
    throws(() => fresh.prepare("INSERT INTO cross_brand_grants (asset_id, destination_id, basis, granted_by, granted_at) VALUES ('asset_a','dest_a1','branding_compatible','Tester',?)").run(now), /another brand/);
  });

  check('a brand-specific grant must name the separately approved render', () => {
    throws(() => fresh.prepare("INSERT INTO cross_brand_grants (asset_id, destination_id, basis, granted_by, granted_at) VALUES ('asset_a','dest_b1','brand_specific_render','Tester',?)").run(now), /CHECK/);
    throws(() => fresh.prepare("INSERT INTO cross_brand_grants (asset_id, destination_id, basis, brand_specific_asset_id, granted_by, granted_at) VALUES ('asset_a','dest_b1','branding_compatible','asset_a','Tester',?)").run(now), /CHECK/);
  });

  check('with an explicit grant, the cross-brand post is allowed', () => {
    fresh.prepare("INSERT INTO cross_brand_grants (asset_id, destination_id, basis, granted_by, granted_at) VALUES ('asset_a','dest_b1','branding_compatible','Tester',?)").run(now);
    addDP('dp_cross_granted', 'asset_a', 'dest_b1');
  });

  check('demo content can never be queued for publishing', () => {
    throws(() => addDP('dp_sample', 'asset_sample', 'dest_a1'), /Demo content/);
  });

  check('destination rules reject out-of-range values', () => {
    throws(() => addDest('dest_bad_target', 'profile_a', 'facebook_page', 'direct_meta', { weekly_target: 0 }), /CHECK/);
    throws(() => addDest('dest_bad_low', 'profile_a', 'facebook_page', 'direct_meta', { low_water_pct: 15 }), /CHECK/);
  });

  check('destination post status is limited to the known states', () => {
    throws(() => fresh.prepare("UPDATE destination_posts SET status='posted_somehow' WHERE id='dp_a_a1'").run(), /CHECK/);
  });

  check('returning a reel withdraws every unpublished destination approval, and leaves published posts alone', () => {
    // Three destinations of the same reel: one approved, one published, one in flight.
    addDest('dest_ret_1', 'profile_a');
    addDest('dest_ret_2', 'profile_a');
    addDest('dest_ret_3', 'profile_a');
    addAsset('asset_ret', 'profile_a');
    addDP('dp_ret_1', 'asset_ret', 'dest_ret_1');
    addDP('dp_ret_2', 'asset_ret', 'dest_ret_2');
    addDP('dp_ret_3', 'asset_ret', 'dest_ret_3');
    fresh.prepare("UPDATE destination_posts SET status='approved' WHERE id='dp_ret_1'").run();
    fresh.prepare("UPDATE destination_posts SET status='published' WHERE id='dp_ret_2'").run();
    fresh.prepare("UPDATE destination_posts SET status='publishing' WHERE id='dp_ret_3'").run();
    for (const id of ['dp_ret_1', 'dp_ret_2', 'dp_ret_3']) {
      fresh.prepare("INSERT INTO approvals (id, entity_type, entity_id, action, actor, content_hash, created_at) VALUES (?, 'destination_post', ?, 'queue_approve', 'Tester', 'h', ?)").run('ap_' + id, id, now);
    }
    fresh.prepare("UPDATE reel_assets SET status='returned' WHERE id='asset_ret'").run();
    const inv = (id: string) => (fresh.prepare("SELECT invalidated_at AS v FROM approvals WHERE id=?").get('ap_' + id) as { v: string | null }).v;
    assert.notEqual(inv('dp_ret_1'), null, 'approved destination is withdrawn');
    assert.equal(inv('dp_ret_2'), null, 'published destination keeps its record');
    assert.equal(inv('dp_ret_3'), null, 'in-flight destination is left to the publisher');
    const st = (id: string) => (fresh.prepare('SELECT status FROM destination_posts WHERE id=?').get(id) as { status: string }).status;
    assert.equal(st('dp_ret_1'), 'in_review');
    assert.equal(st('dp_ret_2'), 'published');
    assert.equal(st('dp_ret_3'), 'publishing');
  });

  check('a caption edit on one destination does not touch another destination row', () => {
    fresh.prepare("UPDATE destination_posts SET caption='Edited for YouTube' WHERE id='dp_a_yt'").run();
    const other = fresh.prepare("SELECT caption FROM destination_posts WHERE id='dp_a_a1'").get() as { caption: string };
    assert.equal(other.caption, 'cap');
  });

  fresh.close();

  // ---------------------------------------------------------------- pure rules
  check('content hash changes when this destination changes, and only then', () => {
    const base = { assetMediaHash: 'm1', caption: 'Hello', hashtags: '#a' };
    const h = destinationContentHash(base);
    assert.equal(destinationContentHash({ ...base }), h, 'same content, same hash');
    assert.notEqual(destinationContentHash({ ...base, caption: 'Hello!' }), h, 'caption change');
    assert.notEqual(destinationContentHash({ ...base, caption: 'Hello ' }), h, 'whitespace-only change');
    assert.notEqual(destinationContentHash({ ...base, hashtags: '#b' }), h, 'hashtag change');
    assert.notEqual(destinationContentHash({ ...base, assetMediaHash: 'm2' }), h, 'new render changes it');
  });

  check('low-water threshold rounds down and is never below 1', () => {
    assert.equal(lowWaterThreshold(14, 25), 3);
    assert.equal(lowWaterThreshold(14, 10), 1);
    assert.equal(lowWaterThreshold(10, 25), 2);
    assert.equal(lowWaterThreshold(10, 10), 1);
    assert.equal(lowWaterThreshold(1, 10), 1);
    assert.equal(lowWaterThreshold(1, 25), 1);
    assert.equal(lowWaterThreshold(28, 25), 7);
    assert.equal(lowWaterThreshold(56, 25), 14);
  });

  check('refill starts at or below the line, not above it', () => {
    assert.equal(needsRefill(3, 14, 25), true, 'exactly at 25% of 14 triggers');
    assert.equal(needsRefill(4, 14, 25), false);
    assert.equal(needsRefill(1, 14, 10), true);
    assert.equal(needsRefill(2, 14, 10), false);
  });

  check('refill fills exactly to 100% of the target and stops there', () => {
    assert.equal(slotsToFill(3, 14, 25), 11, '3 open -> fill 11 to reach 14');
    assert.equal(slotsToFill(0, 14, 10), 14);
    assert.equal(slotsToFill(4, 14, 25), 0, 'above the line: nothing to add');
    assert.equal(3 + slotsToFill(3, 14, 25), 14, 'never above target');
  });

  check('rolling 7-day inventory counts open posts in [now, now+7d) only', () => {
    const t = Date.parse(NOW);
    const day = 24 * 60 * 60 * 1000;
    const rows = [
      { status: 'planned', planned_at: new Date(t).toISOString() }, // counted (start is included)
      { status: 'planned', planned_at: new Date(t + 7 * day).toISOString() }, // not counted (end excluded)
      { status: 'planned', planned_at: new Date(t - 1).toISOString() }, // not counted (past)
      { status: 'scheduled', planned_at: new Date(t + 6 * day + 23 * 3600000).toISOString() }, // counted
      { status: 'published', planned_at: new Date(t + day).toISOString() }, // not open
      { status: 'draft', planned_at: new Date(t + day).toISOString() }, // not open
      { status: 'approved', planned_at: null }, // no slot yet
      { status: 'approved', planned_at: 'not a date' }, // unreadable
    ];
    assert.equal(rollingInventoryCount(rows, t), 2);
  });

  check('calendar-week view starts Monday 00:00 in Karachi time', () => {
    // Sunday 3 Jan 2027 18:30 UTC is Sunday 23:30 in Karachi: still the week that began Mon 28 Dec.
    assert.equal(karachiWeekStartMs(Date.parse('2027-01-03T18:30:00Z')), Date.parse('2026-12-27T19:00:00Z'));
    // Monday 4 Jan 2027 00:00 Karachi (= Sunday 19:00 UTC) starts a new week.
    assert.equal(karachiWeekStartMs(Date.parse('2027-01-03T19:00:00Z')), Date.parse('2027-01-03T19:00:00Z'));
    // Friday 1 Jan 2027 12:00 Karachi belongs to the week that began Mon 28 Dec.
    assert.equal(karachiWeekStartMs(Date.parse(NOW)), Date.parse('2026-12-27T19:00:00Z'));
  });

  console.log(`\nAll ${passed} Phase A checks passed.`);
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
