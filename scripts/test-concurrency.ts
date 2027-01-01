// Concurrent double-publish test.
//
// Goal: when the same approved post is triggered several times at once (button clicks, a
// scheduler tick and a retry, for example), only ONE request may reach Facebook.
//
// How this test stays safe:
// - It runs in its own process with a temp DATA_DIR and synthetic content.
// - global fetch is replaced with a stub. The stub records every call and REFUSES any host
//   other than graph.facebook.com. Nothing leaves this machine, and no real token is used.
// - The token stored for the test profile is a made-up string.
// - DRY_RUN_MODE is set to "false" ONLY in this test process, because the live code path
//   (the one with the real race) is blocked by the dry-run lock otherwise. The Meta call is
//   stubbed, so the "live" path here does not publish anything.
//
// Run: npx tsx scripts/test-concurrency.ts

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-concurrency-'));
process.env['DATA_DIR'] = root;
process.env['DRY_RUN_MODE'] = 'false';
process.env['TOKEN_ENCRYPTION_KEY'] = 'b'.repeat(64);
process.env['META_APP_ID'] = '1234567890';
process.env['META_APP_SECRET'] = 'synthetic-app-secret-for-tests-only';
process.env['DISABLE_IN_PROCESS_SCHEDULER'] = 'true';
delete process.env['APP_URL'];
delete process.env['VERCEL'];

// Imported after the environment is set, because the server modules read it on import.
const { getDb } = await import('../server/db.ts');
const { recordApproval } = await import('../server/approvals.ts');
const { executePostPublish } = await import('../server/publisher.ts');
const { encryptSecret } = await import('../server/crypto.ts');
const { setSetting } = await import('../server/db.ts');

// ---- Stub the network -------------------------------------------------------------------
const realFetch = globalThis.fetch;
const feedCalls: string[] = [];
const blockedHosts: string[] = [];
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  const host = new URL(url).host;
  if (host !== 'graph.facebook.com') {
    blockedHosts.push(url);
    throw new Error(`Test blocked a network call to ${host}`);
  }
  if (/\/feed(\?|$)/.test(url)) {
    feedCalls.push(url);
    // Slow enough that the other requests arrive while this one is "in flight".
    await new Promise((r) => setTimeout(r, 300));
  }
  return new Response(
    JSON.stringify({ id: `synthetic_${feedCalls.length}`, success: true, post_id: `synthetic_${feedCalls.length}` }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}) as typeof fetch;

let passed = 0;
const check = async (name: string, fn: () => void | Promise<void>) => {
  await fn();
  passed += 1;
  console.log(`PASS: ${name}`);
};

let db: ReturnType<typeof getDb> | undefined;
try {
  const database = getDb(path.join(root, 'studio.db'));
  db = database;
  const PROFILE = 'profile_synthetic_concurrency';
  const POST = 'post_concurrency_text';
  const now = new Date().toISOString();

  // The database also has a dry-run setting (default on). Turn it off for this test process only.
  setSetting(database, 'dry_run_mode', 'false');

  // Create a synthetic profile that looks like a verified Page, with a fake encrypted token.
  database.prepare(
    `INSERT INTO profiles (id, name, platform, handle, page_id, page_name, page_category, page_link,
     avatar_url, followers_count, fan_count, token_encrypted, token_source, token_expires_at, token_last_4,
     token_scopes_json, page_tasks_json, connection_status, last_verified_at, last_error, is_default, created_at, updated_at)
     VALUES (?, 'Synthetic Profile', 'facebook_page', 'synthetic', 'synthetic_page_1', 'Synthetic Page', 'Test', NULL,
     NULL, NULL, NULL, ?, 'manual', NULL, '0000', '[]', '[]', 'verified', ?, NULL, 1, ?, ?)`,
  ).run(PROFILE, encryptSecret('synthetic-token-not-real'), now, now, now);

  // An approved, synthetic text post in the publishing queue.
  const contentHash = 'synthetic-content-hash-1';
  database.prepare(`INSERT INTO posts (id, profile_id, title, caption, hashtags, media_type, stage, status,
      publish_mode, idempotency_key, content_hash, created_at, updated_at)
      VALUES (?, ?, 'Synthetic concurrency post', 'Synthetic caption', '#Test', 'text', 'publishing', 'approved',
      'live', ?, ?, ?, ?)`).run(POST, PROFILE, 'idem_' + POST, contentHash, now, now);

  // Approvals for the current content: queue approval and live consent.
  recordApproval(database, { entityType: 'post', entityId: POST, action: 'queue_approve', actor: 'Synthetic Tester', contentHash });
  recordApproval(database, { entityType: 'post', entityId: POST, action: 'live_consent', actor: 'Synthetic Tester', contentHash });

  const live = { requestedMode: 'live' as const, confirmLivePublish: true, trigger: 'manual' as const };

  await check('five simultaneous live publishes send exactly one request to Facebook', async () => {
    const results = await Promise.all([1, 2, 3, 4, 5].map(() => executePostPublish(database, POST, live)));
    const winners = results.filter((r) => r.ok);
    assert.equal(winners.length, 1, `exactly one request should succeed, got ${winners.length}`);
    assert.equal(feedCalls.length, 1, `exactly one Facebook call expected, got ${feedCalls.length}`);
    assert.deepEqual(blockedHosts, []);
    for (const r of results.filter((x) => !x.ok)) {
      assert.ok(r.message && r.message.length > 0, 'refused requests explain why');
    }
  });

  await check('the post ends up published once, with one Meta ID', async () => {
    const row = database.prepare('SELECT status, meta_post_id FROM posts WHERE id=?').get(POST) as
      | { status: string; meta_post_id: string | null };
    assert.equal(row.status, 'published');
    assert.ok(row.meta_post_id);
  });

  await check('a later trigger after success is blocked as a duplicate and sends nothing', async () => {
    const r = await executePostPublish(database, POST, live);
    assert.equal(r.ok, true);
    assert.equal(r.duplicateBlocked, true);
    assert.equal(feedCalls.length, 1, 'still exactly one Facebook call');
  });

  console.log(`\nAll ${passed} concurrency checks passed.`);
} finally {
  globalThis.fetch = realFetch;
  try { db?.close(); } catch { /* connection may not be open */ }
  fs.rmSync(root, { recursive: true, force: true });
}
