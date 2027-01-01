import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { recordApproval } from '../server/approvals.ts';
import {
  claimInitialAdminPassword,
  createAdminSession,
  hashPassword,
  isCronAuthorized,
  isHardDryRunLocked,
  revokeAdminBearer,
  validateAdminBearer,
  verifyAdminLogin,
  verifyPassword,
} from '../server/auth.ts';
import {
  computeAppSecretProof,
  decryptSecret,
  encryptSecret,
  redactText,
  redactValue,
} from '../server/crypto.ts';
import { computeContentHash, initSchema, seedInitialData } from '../server/db.ts';
import { isAllowedBlobUrl } from '../server/mediaStorage.ts';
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

    // Seeded sample content is demo-only: it can never be published, even when it looks approved.
    const sampleRes = await executePostPublish(tmpDb, 'sample_feature_dryrun', { requestedMode: 'dry_run' });
    assert.equal(sampleRes.ok, false);
    assert.match(sampleRes.message, /Demo content/i);

    // A real draft (not demo) must still be blocked until it is approved.
    const now0 = new Date().toISOString();
    tmpDb.prepare(
      `INSERT INTO posts (id, profile_id, title, caption, hashtags, media_type, stage, status, publish_mode, idempotency_key, content_hash, is_sample, created_at, updated_at)
       VALUES ('real_draft', 'profile_nadeem_says', 'Real Draft', 'Real caption', '#Real', 'text', 'production', 'draft', 'dry_run', 'idem_real_draft', 'hash_real_draft', 0, ?, ?)`,
    ).run(now0, now0);
    const draftRes = await executePostPublish(tmpDb, 'real_draft', { requestedMode: 'dry_run' });
    assert.equal(draftRes.ok, false);
    assert.match(draftRes.message, /approved/i);

    // A real post with a recorded approval for its current content passes dry-run.
    const realHash = computeContentHash({ profileId: 'profile_nadeem_says', mediaType: 'text', title: 'Real Approved', caption: 'Real caption', hashtags: '#Real' });
    tmpDb.prepare(
      `INSERT INTO posts (id, profile_id, title, caption, hashtags, media_type, stage, status, publish_mode, idempotency_key, content_hash, is_sample, created_at, updated_at)
       VALUES ('real_ok', 'profile_nadeem_says', 'Real Approved', 'Real caption', '#Real', 'text', 'publishing', 'approved', 'dry_run', 'idem_real_ok', ?, 0, ?, ?)`,
    ).run(realHash, now0, now0);
    recordApproval(tmpDb, { entityType: 'post', entityId: 'real_ok', action: 'queue_approve', actor: 'Test Owner', contentHash: realHash });
    const dryRes = await executePostPublish(tmpDb, 'real_ok', { requestedMode: 'dry_run' });
    assert.equal(dryRes.ok, true);
    assert.equal(dryRes.mode, 'dry_run');
    assert.equal(dryRes.status, 'dry_run_verified');
    assert.equal(dryRes.post.meta_post_id, null);
    assert.equal(dryRes.post.metrics_views, null);

    // Live publish blocked while DRY_RUN_MODE is true
    const liveBlocked = await executePostPublish(tmpDb, 'real_ok', {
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

    recordApproval(tmpDb, { entityType: 'post', entityId: 'pub_dup', action: 'queue_approve', actor: 'Test Owner', contentHash: hash });
    const dupRes = await executePostPublish(tmpDb, 'pub_dup', { requestedMode: 'dry_run' });
    assert.equal(dupRes.ok, false);
    assert.equal(dupRes.duplicateBlocked, true);

    tmpDb.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  await check('scrypt password hashing verifies matching passwords and rejects mismatches', () => {
    const hashed = hashPassword('correct-horse-battery-staple');
    assert.ok(hashed.startsWith('scrypt:'));
    assert.equal(verifyPassword('correct-horse-battery-staple', hashed), true);
    assert.equal(verifyPassword('wrong-password', hashed), false);
    assert.equal(verifyPassword('correct-horse-battery-staple', 'invalid-format'), false);
  });

  await check('First-run admin claim is atomic and STUDIO_ADMIN_PASSCODE overrides claimed hash', () => {
    const prevPass = process.env['STUDIO_ADMIN_PASSCODE'];
    delete process.env['STUDIO_ADMIN_PASSCODE'];

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nadeem-auth-test-'));
    const tmpDb = new Database(path.join(tmpDir, 'auth.db'));
    tmpDb.pragma('foreign_keys = ON');
    initSchema(tmpDb);

    try {
      const tooShort = claimInitialAdminPassword(tmpDb, 'short');
      assert.equal(tooShort.ok, false);

      const first = claimInitialAdminPassword(tmpDb, 'StrongInitialPass#2026');
      assert.equal(first.ok, true);

      const second = claimInitialAdminPassword(tmpDb, 'AttackerOverride#2026');
      assert.equal(second.ok, false);

      assert.equal(verifyAdminLogin(tmpDb, 'StrongInitialPass#2026'), true);
      assert.equal(verifyAdminLogin(tmpDb, 'AttackerOverride#2026'), false);

      // Env override takes precedence over claimed hash
      process.env['STUDIO_ADMIN_PASSCODE'] = 'EnvOverridePass#2026';
      assert.equal(verifyAdminLogin(tmpDb, 'EnvOverridePass#2026'), true);
      assert.equal(verifyAdminLogin(tmpDb, 'StrongInitialPass#2026'), false);
    } finally {
      if (prevPass === undefined) {
        delete process.env['STUDIO_ADMIN_PASSCODE'];
      } else {
        process.env['STUDIO_ADMIN_PASSCODE'] = prevPass;
      }
      tmpDb.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  await check('Bearer admin sessions authenticate and revoke cleanly', () => {
    const session = createAdminSession('Test Admin');
    assert.ok(session.token.startsWith('ns_'));
    assert.equal(validateAdminBearer(`Bearer ${session.token}`).authenticated, true);
    assert.equal(validateAdminBearer('Bearer wrong_token').authenticated, false);
    assert.equal(validateAdminBearer(undefined).authenticated, false);

    revokeAdminBearer(`Bearer ${session.token}`);
    assert.equal(validateAdminBearer(`Bearer ${session.token}`).authenticated, false);
  });

  await check('Cron endpoint authorization enforces minimum secret length and exact Bearer match', () => {
    const prevCron = process.env['CRON_SECRET'];
    try {
      delete process.env['CRON_SECRET'];
      assert.equal(isCronAuthorized('Bearer anything-at-all-123456'), false);

      process.env['CRON_SECRET'] = 'too-short';
      assert.equal(isCronAuthorized('Bearer too-short'), false);

      const validSecret = 'cron-secret-value-at-least-16-chars';
      process.env['CRON_SECRET'] = validSecret;
      assert.equal(isCronAuthorized(`Bearer ${validSecret}`), true);
      assert.equal(isCronAuthorized('Bearer wrong-secret-value-12345'), false);
      assert.equal(isCronAuthorized(undefined), false);
    } finally {
      if (prevCron === undefined) {
        delete process.env['CRON_SECRET'];
      } else {
        process.env['CRON_SECRET'] = prevCron;
      }
    }
  });

  await check('DRY_RUN_MODE acts as an enforced hard publishing lock', () => {
    const prevDry = process.env['DRY_RUN_MODE'];
    const prevVercel = process.env['VERCEL'];
    try {
      process.env['DRY_RUN_MODE'] = 'true';
      delete process.env['VERCEL'];
      assert.equal(isHardDryRunLocked(), true);

      process.env['DRY_RUN_MODE'] = 'false';
      assert.equal(isHardDryRunLocked(), false);

      delete process.env['DRY_RUN_MODE'];
      process.env['VERCEL'] = '1';
      assert.equal(isHardDryRunLocked(), true);
    } finally {
      if (prevDry === undefined) {
        delete process.env['DRY_RUN_MODE'];
      } else {
        process.env['DRY_RUN_MODE'] = prevDry;
      }
      if (prevVercel === undefined) {
        delete process.env['VERCEL'];
      } else {
        process.env['VERCEL'] = prevVercel;
      }
    }
  });

  await check('Vercel Blob URL allowlist blocks SSRF and non-HTTPS targets', () => {
    assert.equal(
      isAllowedBlobUrl('https://abc123.public.blob.vercel-storage.com/reel.mp4'),
      true,
    );
    assert.equal(
      isAllowedBlobUrl('http://abc123.public.blob.vercel-storage.com/reel.mp4'),
      false,
    );
    assert.equal(isAllowedBlobUrl('https://evil.example.com/reel.mp4'), false);
    assert.equal(isAllowedBlobUrl('http://169.254.169.254/latest/meta-data/'), false);
    assert.equal(isAllowedBlobUrl('not-a-url'), false);
  });

  console.log(`\nAll ${passed} backend verification checks passed.`);
}

runTests().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
