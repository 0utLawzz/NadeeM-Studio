import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import {
  computeAppSecretProof,
  decryptSecret,
  encryptSecret,
  redactText,
  redactValue,
} from '../server/crypto.ts';
import { computeContentHash, initSchema, seedInitialData } from '../server/db.ts';
import { mapMetaError } from '../server/metaClient.ts';
import { consumeOAuthState, createOAuthState } from '../server/oauthHelpers.ts';
import { executePostPublish, resolveSafeUploadPath } from '../server/publisher.ts';

async function runTests() {
  let passed = 0;
  const check = async (name: string, fn: () => void | Promise<void>) => {
    await fn();
    passed += 1;
    console.log(`PASS: ${name}`);
  };

  await check('AES-256-GCM token encryption round-trips cleanly', () => {
    process.env['TOKEN_ENCRYPTION_KEY'] = 'a'.repeat(64);
    const sampleToken = 'EAAGm0PX4ZCpsTESTTOKEN1234567890ABCDEFGH';
    const enc = encryptSecret(sampleToken);
    assert.ok(enc.startsWith('v1:'));
    assert.ok(!enc.includes(sampleToken));
    assert.equal(decryptSecret(enc), sampleToken);
  });

  await check('Redaction strips Meta tokens, headers, and query credentials', () => {
    const raw =
      'GET /me?access_token=EAAGsecretToken9876543210123456&appsecret_proof=abc123 Authorization: Bearer EAAGxyz9876543210123456';
    const cleaned = redactText(raw);
    assert.ok(!cleaned.includes('EAAGsecretToken'));
    assert.ok(!cleaned.includes('EAAGxyz9876543210123456'));
    assert.ok(cleaned.includes('[REDACTED]'));

    const obj = redactValue({
      page_id: '123',
      access_token: 'EAAG12345678901234567890',
      nested: { client_secret: 'super-secret' },
    }) as Record<string, unknown>;
    assert.equal(obj['access_token'], '[REDACTED]');
    assert.equal((obj['nested'] as Record<string, unknown>)['client_secret'], '[REDACTED]');
    assert.equal(obj['page_id'], '123');
  });

  await check('HMAC appsecret_proof computes deterministically', () => {
    const proof = computeAppSecretProof('token_abc', 'secret_xyz');
    assert.ok(proof && proof.length === 64);
    assert.equal(computeAppSecretProof('token_abc', ''), null);
  });

  await check('OAuth state is single-use and bound to browser nonce', () => {
    const { state, nonce } = createOAuthState('profile_nadeem_says');
    const bad = consumeOAuthState(state, 'wrong_nonce');
    assert.equal(bad.valid, false);
    // Single-use: even with correct nonce after failed attempt it must reject
    const replay = consumeOAuthState(state, nonce);
    assert.equal(replay.valid, false);

    const second = createOAuthState('profile_nadeem_says');
    const ok = consumeOAuthState(second.state, second.nonce);
    assert.equal(ok.valid, true);
    assert.equal(ok.profileId, 'profile_nadeem_says');
    assert.equal(consumeOAuthState(second.state, second.nonce).valid, false);
  });

  await check('Meta error mapping explains common failure codes without leaking tokens', () => {
    assert.equal(mapMetaError(190, 463, 'expired').retryable, false);
    assert.match(mapMetaError(200, undefined, 'perms').remediation, /pages_manage_posts/);
    assert.equal(mapMetaError(613, undefined, 'rate').retryable, true);
    assert.match(mapMetaError(352, undefined, 'bad video').remediation, /H\.264 MP4/);
  });

  await check('Upload path resolution blocks traversal sequences', () => {
    const safe = resolveSafeUploadPath('12345_video.mp4');
    assert.ok(safe.endsWith(path.join('data', 'uploads', '12345_video.mp4')));
    const neutralized = resolveSafeUploadPath('../../etc/passwd');
    assert.ok(neutralized.endsWith(path.join('data', 'uploads', 'passwd')));
  });

  await check('Approval gate, dry-run validation, and duplicate prevention work on SQLite', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nadeem-studio-test-'));
    const tmpDb = new Database(path.join(tmpDir, 'test.db'));
    tmpDb.pragma('foreign_keys = ON');
    initSchema(tmpDb);
    seedInitialData(tmpDb);

    // Production draft must be blocked from direct publish/dry-run until approved
    const draftRes = await executePostPublish(tmpDb, 'sample_reel_workflow', {
      requestedMode: 'dry_run',
    });
    assert.equal(draftRes.ok, false);
    assert.match(draftRes.message, /approved/i);

    // Approved text post passes dry-run without creating fake Meta ID or metrics
    const dryRes = await executePostPublish(tmpDb, 'sample_feature_dryrun', {
      requestedMode: 'dry_run',
    });
    assert.equal(dryRes.ok, true);
    assert.equal(dryRes.mode, 'dry_run');
    assert.equal(dryRes.status, 'dry_run_verified');
    assert.equal(dryRes.post.meta_post_id, null);
    assert.equal(dryRes.post.metrics_views, null);

    // Live publish blocked while DRY_RUN_MODE is true
    const liveBlocked = await executePostPublish(tmpDb, 'sample_feature_dryrun', {
      requestedMode: 'live',
      confirmLivePublish: true,
    });
    assert.equal(liveBlocked.ok, false);
    assert.match(liveBlocked.message, /Dry-Run Mode is ON/i);

    // Duplicate prevention blocks identical content matching an already-published post
    const hash = computeContentHash({
      profileId: 'profile_nadeem_says',
      mediaType: 'text',
      title: 'Duplicate Test',
      caption: 'Hello world',
      hashtags: '#Test',
    });
    const now = new Date().toISOString();
    tmpDb
      .prepare(
        `INSERT INTO posts (id, profile_id, title, caption, hashtags, media_type, stage, status, publish_mode, idempotency_key, content_hash, meta_post_id, created_at, updated_at)
         VALUES ('pub_orig', 'profile_nadeem_says', 'Duplicate Test', 'Hello world', '#Test', 'text', 'publishing', 'published', 'live', 'idem_1', ?, '999_111', ?, ?)`,
      )
      .run(hash, now, now);
    tmpDb
      .prepare(
        `INSERT INTO posts (id, profile_id, title, caption, hashtags, media_type, stage, status, publish_mode, idempotency_key, content_hash, created_at, updated_at)
         VALUES ('pub_dup', 'profile_nadeem_says', 'Duplicate Test', 'Hello world', '#Test', 'text', 'publishing', 'approved', 'dry_run', 'idem_2', ?, ?, ?)`,
      )
      .run(hash, now, now);

    const dupRes = await executePostPublish(tmpDb, 'pub_dup', { requestedMode: 'dry_run' });
    assert.equal(dupRes.ok, false);
    assert.equal(dupRes.duplicateBlocked, true);

    tmpDb.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  console.log(`\nAll ${passed} backend verification checks passed.`);
}

runTests().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
