// Route-level tests for the production pipeline and publishing gates.
//
// What this does:
// - Starts the real server (server.ts) as a child process on a free local port.
// - Uses an isolated DATA_DIR in a temp folder, so no real database is touched.
// - Uses synthetic content only, DRY_RUN_MODE=true, and the in-process scheduler off.
// - Replaces the Python/Manim renderer with a fake script that writes a small placeholder file.
//
// Run: npm run test:routes (portable synthetic Node renderer; no network)

import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import Database from 'better-sqlite3';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PASSCODE = 'route-test-passcode-1234';
const PROFILE_ID = 'profile_nadeem_says';

type Json = Record<string, unknown>;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

async function waitFor<T>(fn: () => T | undefined | false | null, label: string, timeoutMs = 120000): Promise<T> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const value = fn();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Timed out waiting for: ${label}`);
}

async function main() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-routes-'));
  const fakeRenderer = path.join(dataDir, 'fake-renderer.cjs');
  // Fake "python": receives (script, input.json, output.mp4) and writes a 4 KB placeholder file.
  fs.writeFileSync(fakeRenderer, "require('node:fs').writeFileSync(process.argv[3],Buffer.alloc(4096));\n");

  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    DATA_DIR: dataDir,
    PORT: String(port),
    NODE_ENV: 'development',
    STUDIO_ADMIN_PASSCODE: PASSCODE,
    DRY_RUN_MODE: 'true',
    DISABLE_IN_PROCESS_SCHEDULER: 'true',
    STUDIO_PYTHON: process.execPath,
    STUDIO_RENDER_SCRIPT: fakeRenderer,
    TOKEN_ENCRYPTION_KEY: 'a'.repeat(64),
  };
  delete env['APP_URL'];
  delete env['VERCEL'];

  const tsx = path.join(repoRoot, 'node_modules', 'tsx','dist','cli.mjs');
  const child: ChildProcess = spawn(process.execPath, [tsx,'server.ts'], { cwd: repoRoot, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let serverLog = '';
  child.stdout?.on('data', (b) => { serverLog = (serverLog + b.toString()).slice(-4000); });
  child.stderr?.on('data', (b) => { serverLog = (serverLog + b.toString()).slice(-4000); });

  const cleanup = () => { try { child.kill(); } catch { /* already stopped */ } };
  process.on('exit', cleanup);

  let token = '';
  const api = async (method: string, route: string, body?: unknown, auth = true) => {
    const headers: Record<string, string> = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (auth && token) headers['Authorization'] = `Bearer ${token}`;
    const res = await fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    let json: Json = {};
    try { json = text ? (JSON.parse(text) as Json) : {}; } catch { json = { raw: text }; }
    return { status: res.status, body: json };
  };

  try {
    // Poll the server's auth status endpoint until it answers.
    await (async () => {
      const started = Date.now();
      while (Date.now() - started < 30000) {
        try {
          const r = await fetch(base + '/api/studio-auth/status');
          if (r.status < 500) return;
        } catch { /* not up yet */ }
        if (child.exitCode !== null) throw new Error('Server exited early:\n' + serverLog);
        await new Promise((r) => setTimeout(r, 250));
      }
      throw new Error('Server did not start:\n' + serverLog);
    })();

    const login = await api('POST', '/api/studio-auth/login', { passcode: PASSCODE }, false);
    assert.equal(login.status, 200, 'login should succeed with the configured passcode');
    token = String(login.body['token']);
    assert.ok(token.length > 10, 'login returns a session token');

    const db = new Database(path.join(dataDir, 'studio.db'));
    db.pragma('journal_mode = WAL');

    let passed = 0;
    const check = async (name: string, fn: () => Promise<void> | void) => {
      await fn();
      passed += 1;
      console.log(`PASS: ${name}`);
    };

    const itemStage = (id: string) =>
      (db.prepare('SELECT stage FROM studio_intake WHERE id=?').get(id) as { stage: string } | undefined)?.stage;

    // Synthetic items. Titles and lines are obviously fake.
    const spec = (title: string) => ({
      profileId: PROFILE_ID,
      title,
      lines: ['Synthetic line one', 'Synthetic line two'],
      duration: 12,
      theme: 'reflection',
      caption: 'Synthetic caption for route tests',
      hashtags: '#Test',
    });

    await check('production routes reject requests without a session', async () => {
      const r = await api('GET', `/api/production/pipeline/${PROFILE_ID}`, undefined, false);
      assert.equal(r.status, 401);
    });

    await check('per-profile targets default to 14 inventory / 14 publishing / 25% low-water', async () => {
      const r = await api('GET', `/api/production/pipeline/${PROFILE_ID}`);
      assert.equal(r.status, 200);
      const s = r.body['settings'] as Record<string, number>;
      assert.equal(s['production_target'], 14);
      assert.equal(s['publish_target'], 14);
      assert.equal(s['low_water_pct'], 25);
      const renderer = r.body['renderer'] as Record<string, unknown>;
      assert.equal(renderer['available'], true, 'fake renderer path is detected as available');
    });

    await check('settings reject a low-water value other than 10 or 25', async () => {
      const r = await api('PUT', `/api/production/settings/${PROFILE_ID}`, {
        production_target: 14, publish_target: 14, low_water_pct: 15,
        render_auto: false, publish_auto: false, times: '09:00,20:00',
      });
      assert.equal(r.status, 400);
    });

    await check('import creates synthetic intake items (no render, no post)', async () => {
      const r = await api('POST', '/api/production/import', { items: [spec('Route A'), spec('Route B')].map((s) => ({ ...s })) });
      assert.equal(r.status, 201);
      assert.equal(r.body['count'], 2);
      const rows = db.prepare("SELECT stage FROM studio_intake WHERE spec LIKE '%Route %'").all() as { stage: string }[];
      assert.ok(rows.length >= 2);
      assert.ok(rows.every((x) => x.stage === 'intake'));
    });

    const idA = (db.prepare("SELECT id FROM studio_intake WHERE spec LIKE '%\"Route A\"%'").get() as { id: string }).id;
    const idB = (db.prepare("SELECT id FROM studio_intake WHERE spec LIKE '%\"Route B\"%'").get() as { id: string }).id;

    await check('render is refused before the content is approved in Step 1', async () => {
      const r = await api('POST', `/api/production/item/${idA}/render`);
      assert.notEqual(r.status, 200);
      assert.equal(itemStage(idA), 'intake');
    });

    await check('Step 1 approval records intake_approve and queues the item', async () => {
      const r = await api('POST', `/api/production/item/${idA}/approve`);
      assert.equal(r.status, 200);
      assert.equal(itemStage(idA), 'queued');
      const a = db.prepare("SELECT action, actor FROM approvals WHERE entity_id=? AND action='intake_approve'").get(idA) as
        | { action: string; actor: string } | undefined;
      assert.ok(a, 'approval row exists');
      assert.ok(a.actor.length > 0, 'actor is recorded');
    });

    await check('approved content cannot be edited in place any more', async () => {
      const r = await api('PATCH', `/api/production/item/${idA}`, { spec: { ...spec('Changed after approval') } });
      assert.notEqual(r.status, 200);
      const row = db.prepare('SELECT spec FROM studio_intake WHERE id=?').get(idA) as { spec: string };
      assert.ok(row.spec.includes('"Route A"'), 'spec is unchanged');
    });

    await check('local render produces a reel in final review with a post awaiting approval', async () => {
      const r = await api('POST', `/api/production/item/${idA}/render`);
      assert.equal(r.status, 200);
      await waitFor(() => itemStage(idA) === 'review', 'render to reach review');
      const item = db.prepare('SELECT post_id FROM studio_intake WHERE id=?').get(idA) as { post_id: string };
      const post = db.prepare('SELECT status, stage, media_filename, is_sample FROM posts WHERE id=?').get(item.post_id) as
        | { status: string; stage: string; media_filename: string | null; is_sample: number };
      assert.equal(post.status, 'in_review');
      assert.equal(post.stage, 'production');
      assert.ok(post.media_filename);
      assert.equal(post.is_sample, 0);
    });

    await check('render status has persisted actual completion time and duration', async () => {
      const r=await api('GET',`/api/production/pipeline/${PROFILE_ID}`);
      const item=(r.body.items as Array<{id:string;stage:string;render_finished_at:string|null;renderDurationSeconds:number|null;elapsedSeconds:number|null}>).find(x=>x.id===idA)!;
      assert.equal(item.stage,'review');
      assert.ok(item.render_finished_at&&Number.isFinite(Date.parse(item.render_finished_at)));
      assert.ok(typeof item.renderDurationSeconds==='number'&&item.renderDurationSeconds>=0);
      assert.equal(item.elapsedSeconds,null);
    });

    await check('Step 3 final approval moves the reel to the publishing board', async () => {
      const r = await api('POST', `/api/production/item/${idA}/final`);
      assert.equal(r.status, 200);
      const item = db.prepare('SELECT post_id FROM studio_intake WHERE id=?').get(idA) as { post_id: string };
      const post = db.prepare('SELECT status, stage FROM posts WHERE id=?').get(item.post_id) as { status: string; stage: string };
      assert.equal(post.status, 'approved');
      assert.equal(post.stage, 'publishing');
    });

    await check('dry-run publish of an approved post never contacts Meta and records dry_run_verified', async () => {
      const item = db.prepare('SELECT post_id FROM studio_intake WHERE id=?').get(idA) as { post_id: string };
      const r = await api('POST', `/api/posts/${item.post_id}/publish`, { mode: 'dry_run' });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      const post = db.prepare('SELECT status, meta_post_id FROM posts WHERE id=?').get(item.post_id) as
        | { status: string; meta_post_id: string | null };
      assert.equal(post.status, 'dry_run_verified');
      assert.equal(post.meta_post_id, null);
    });

    await check('return for revision requires a written note', async () => {
      await api('POST', `/api/production/item/${idB}/approve`);
      await api('POST', `/api/production/item/${idB}/render`);
      await waitFor(() => itemStage(idB) === 'review', 'second render to reach review');
      const none = await api('POST', `/api/production/item/${idB}/return`, {});
      assert.equal(none.status, 400);
      const short = await api('POST', `/api/production/item/${idB}/return`, { note: 'no' });
      assert.equal(short.status, 400);
      assert.equal(itemStage(idB), 'review');
    });

    await check('returning with a note sends the item back to intake and withdraws its approvals', async () => {
      const r = await api('POST', `/api/production/item/${idB}/return`, { note: 'Make the second line shorter.' });
      assert.equal(r.status, 200);
      assert.equal(itemStage(idB), 'intake');
      const row = db.prepare('SELECT revision_note FROM studio_intake WHERE id=?').get(idB) as { revision_note: string };
      assert.equal(row.revision_note, 'Make the second line shorter.');
      const active = db.prepare("SELECT COUNT(*) AS n FROM approvals WHERE entity_id=? AND invalidated_at IS NULL").get(idB) as { n: number };
      assert.equal(active.n, 0, 'no approval remains active for the returned item');
    });

    // Demo post: seeded directly so it can never reach publishing through the UI path.
    const demoId = 'post_demo_route';
    db.prepare(`INSERT INTO posts (id, profile_id, title, caption, hashtags, media_type, media_filename, stage, status,
      publish_mode, idempotency_key, content_hash, is_sample, created_at, updated_at)
      VALUES (?, ?, '[Demo] Route sample', '', '', 'reel', 'demo.mp4', 'production', 'in_review', 'dry_run', ?, 'demo-hash', 1, ?, ?)`)
      .run(demoId, PROFILE_ID, 'idem_' + demoId, new Date().toISOString(), new Date().toISOString());

    await check('demo content is refused at every publishing gate', async () => {
      const t = await api('POST', `/api/posts/${demoId}/transition`, { action: 'approve_to_queue' });
      assert.notEqual(t.status, 200);
      assert.match(String(t.body['error']), /Demo content/);
      const p = await api('POST', `/api/posts/${demoId}/publish`, { mode: 'dry_run' });
      assert.notEqual(p.status, 200);
      assert.match(String(p.body['error'] ?? p.body['message'] ?? ''), /Demo content|approved/i);
    });

    // A post that needs a Facebook check after an uncertain outcome.
    const uncertainId = 'post_uncertain_route';
    db.prepare(`INSERT INTO posts (id, profile_id, title, caption, hashtags, media_type, stage, status,
      publish_mode, idempotency_key, content_hash, needs_reconciliation, last_error_code, created_at, updated_at)
      VALUES (?, ?, 'Route uncertain', '', '', 'text', 'publishing', 'failed', 'dry_run', ?, 'u-hash', 1, 'UNCERTAIN_OUTCOME', ?, ?)`)
      .run(uncertainId, PROFILE_ID, 'idem_' + uncertainId, new Date().toISOString(), new Date().toISOString());

    await check('an uncertain publish is never retried automatically or by button until checked', async () => {
      const retry = await api('POST', `/api/posts/${uncertainId}/retry`, {});
      assert.equal(retry.status, 409);
      const publish = await api('POST', `/api/posts/${uncertainId}/publish`, { mode: 'dry_run' });
      assert.notEqual(publish.status, 200);
      assert.match(String(publish.body['error'] ?? publish.body['message'] ?? ''), /Facebook/);
    });

    await check('confirm-not-posted needs an explicit confirmation and then allows a retry', async () => {
      const no = await api('POST', `/api/posts/${uncertainId}/confirm-not-posted`, {});
      assert.equal(no.status, 400);
      const yes = await api('POST', `/api/posts/${uncertainId}/confirm-not-posted`, { confirmed: true });
      assert.equal(yes.status, 200);
      const flag = db.prepare('SELECT needs_reconciliation FROM posts WHERE id=?').get(uncertainId) as { needs_reconciliation: number };
      assert.equal(flag.needs_reconciliation, 0);
    });

    await check('planner fills publishing slots only from approved, non-demo reels and never marks a slot as scheduled on Facebook', async () => {
      await api('POST', `/api/production/plan/${PROFILE_ID}`);
      const scheduled = db.prepare("SELECT COUNT(*) AS n FROM posts WHERE status='scheduled' AND meta_post_id IS NOT NULL").get() as { n: number };
      assert.equal(scheduled.n, 0);
      const demoTouched = db.prepare("SELECT status FROM posts WHERE id=?").get(demoId) as { status: string };
      assert.equal(demoTouched.status, 'in_review');
    });

    await check('delete API preserves approved post, attached media and all approval history', async () => {
      const {post_id}=db.prepare('SELECT post_id FROM studio_intake WHERE id=?').get(idA) as {post_id:string};
      const post=db.prepare('SELECT * FROM posts WHERE id=?').get(post_id) as {media_filename:string};
      const media=path.join(dataDir,'uploads',post.media_filename);
      const before=fs.readFileSync(media);
      const approvals=db.prepare('SELECT COUNT(*) n FROM approvals WHERE entity_id=?').get(post_id);
      assert.equal((await api('DELETE','/api/posts/'+post_id)).status,409);
      assert.deepEqual(db.prepare('SELECT * FROM posts WHERE id=?').get(post_id),post);
      assert.deepEqual(fs.readFileSync(media),before);
      assert.deepEqual(db.prepare('SELECT COUNT(*) n FROM approvals WHERE entity_id=?').get(post_id),approvals);
      assert.throws(()=>db.prepare('DELETE FROM posts WHERE id=?').run(post_id),/delete protection/i);
    });
    await check('nondefault profile cannot be deleted through UI API or direct application SQL', async () => {
      const r=await api('POST','/api/profiles',{name:'Protected QA Profile',handle:'@qa',page_category:'Test'});
      assert.equal(r.status,201);
      const id=(r.body['profile'] as {id:string}).id;
      assert.equal((await api('DELETE','/api/profiles/'+id)).status,409);
      assert.ok(db.prepare('SELECT 1 FROM profiles WHERE id=?').get(id));
      assert.throws(()=>db.prepare('DELETE FROM profiles WHERE id=?').run(id),/delete protection/i);
    });
    await check('environment and database paths cannot be served over HTTP', async()=>{
      for(const route of ['/.env','/.env.local','/.git/config','/data/studio.db','/backups/manifest.json']) assert.equal((await api('GET',route,undefined,false)).status,404,route);
    });
    db.close();
    console.log(`\nAll ${passed} route checks passed.`);
  } finally {
    cleanup();
    await new Promise((r) => setTimeout(r, 300));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('ROUTE TESTS FAILED');
  console.error(err);
  process.exit(1);
});
