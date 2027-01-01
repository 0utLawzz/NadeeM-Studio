// Local production pipeline: Step 1 (Content Intake) through Step 3 (Final Review),
// plus the local planner for Step 4 (Publishing Board).
//
// Nothing in this file calls Facebook or any other external publishing API.
// "Planned" means a proposed local slot only. It is not a scheduled or published post.
import type { Express, RequestHandler } from 'express';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';
import { z } from 'zod';
import { legacyDestinationAllowed, managedByDestination, ensureDefault } from './destinations.ts';
import { sha256Hex } from './crypto.ts';
import { DATA_DIR, UPLOADS_DIR, computeContentHash, getDb, logActivity, type ProfileRow } from './db.ts';
import { hasValidApproval, invalidatePostApprovals, isDemoOrSample, recordApproval } from './approvals.ts';

// What a reel is made of. Validated on every write, including imports.
const specSchema = z.object({
  profileId: z.string().min(1).max(160),
  title: z.string().trim().min(2).max(120),
  lines: z.array(z.string().trim().min(1).max(140)).min(1).max(8),
  duration: z.number().int().min(6).max(60),
  theme: z.enum(['reflection', 'gold', 'brandex']),
  caption: z.string().max(2200).default(''),
  hashtags: z.string().max(500).default(''),
}).refine((v) => v.duration / (v.lines.length + 1) >= 1.5, { message: 'Allow at least 1.5 seconds for each card.' });
type Spec = z.infer<typeof specSchema>;

// One row of studio_intake, plus fields joined from the linked post.
type Item = {
  id: string;
  profile_id: string;
  spec: string;
  stage: string;
  image: string | null;
  audio: string | null;
  post_id: string | null;
  planned_at: string | null;
  error: string | null;
  revision_note: string | null;
  attempt_count: number;
  started_at: string | null;
  render_finished_at: string | null;
  updated_at: string;
  created_at: string;
};
type JoinedItem = Item & { media_url: string | null; post_status: string | null; post_is_sample: number | null; post_content_hash: string | null };

// Per-profile queue settings. Production and publishing have separate targets.
type Settings = {
  profile_id: string;
  production_target: number;
  publish_target: number;
  low_water_pct: number;
  render_auto: number;
  publish_auto: number;
  render_refilling: number;
  publish_refilling: number;
  times: string;
};

const settingsSchema = z.object({
  production_target: z.number().int().min(1).max(56),
  publish_target: z.number().int().min(1).max(56),
  low_water_pct: z.union([z.literal(10), z.literal(25)]),
  render_auto: z.boolean(),
  publish_auto: z.boolean(),
  times: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d(,([01]\d|2[0-3]):[0-5]\d){0,3}$/),
}).refine((s) => new Set(s.times.split(',')).size === s.times.split(',').length, { message: 'Posting times must be distinct.' });

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024, files: 2 } })
  .fields([{ name: 'image', maxCount: 1 }, { name: 'audio', maxCount: 1 }]);

const now = () => new Date().toISOString();

// Refill line: when open slots drop to this number or fewer, refill restarts.
// Example: target 14 with 25% gives 3 slots; 10% gives 1 slot. Never less than 1.
export function lowWaterSlots(target: number, pct: number): number {
  return Math.max(1, Math.floor((target * pct) / 100));
}

export function registerProductionRoutes(app: Express, sameOrigin: RequestHandler): void {
  const db = getDb();

  // Startup recovery: an item that was rendering when the app stopped has no post yet,
  // so it goes back to the queue. Nothing is published by this step.
  db.prepare(
    "UPDATE studio_intake SET stage='queued', error='Resuming after restart', updated_at=? WHERE stage='rendering' AND post_id IS NULL",
  ).run(now());

  const getItem = (id: string) => db.prepare('SELECT * FROM studio_intake WHERE id=?').get(id) as Item | undefined;
  const getProfile = (id: string) => db.prepare('SELECT * FROM profiles WHERE id=?').get(id) as ProfileRow | undefined;
  const getSettings = (id: string): Settings => {
    db.prepare('INSERT OR IGNORE INTO studio_pipeline_settings(profile_id) VALUES(?)').run(id);
    return db.prepare('SELECT * FROM studio_pipeline_settings WHERE profile_id=?').get(id) as Settings;
  };
  // Every item for one brand, with its linked post's status, demo flag and content hash.
  const list = (pid: string) =>
    db.prepare(`
      SELECT i.*, p.media_url, p.status AS post_status, p.is_sample AS post_is_sample, p.content_hash AS post_content_hash
      FROM studio_intake i LEFT JOIN posts p ON p.id = i.post_id
      WHERE i.profile_id = ? ORDER BY i.created_at
    `).all(pid) as JoinedItem[];

  // The actor comes from the verified session (set by the /api auth middleware), never from the request body.
  const actorOf = (res: { locals: Record<string, unknown> }) => String(res.locals['actor'] || 'Studio Admin');

  // Local renderer availability: Python and the render script exist. This is NOT a remote heartbeat.
  const root = path.resolve('..','Shared Tools','Manim Creator Toolkit');
  const python = process.env['STUDIO_PYTHON'] || path.join(root, '.venv', 'Scripts', 'python.exe');
  const bin = path.join(root, 'bin');
  const script = process.env['STUDIO_RENDER_SCRIPT'] || path.resolve('production', 'render_reel.py');
  const rendererReady = () => fs.existsSync(python) && fs.existsSync(script);

  let running: string | null = null; // the item id currently rendering in this process

  // Inventory that is ready for a person: reels in Final Review plus approved reels not yet planned.
  const productionInventory = (pid: string) => list(pid).filter((x) => ['review', 'approved'].includes(x.stage)).length;

  // Start one local render. Returns false if the renderer is busy, missing, or the target is full.
  function render(item: Item): boolean {
    if (running || !rendererReady() || item.stage !== 'queued') return false;
    // The render must match the content that was approved in Step 1. Any change needs a new approval.
    if (!hasValidApproval(db, item.id, sha256Hex(item.spec), ['intake_approve'])) return false;
    const s = getSettings(item.profile_id);
    if (productionInventory(item.profile_id) >= s.production_target) return false;
    const data = specSchema.parse(JSON.parse(item.spec));
    const profile = getProfile(item.profile_id);
    if (!profile) return false;

    // Atomic claim: only one caller can move the item from queued to rendering.
    const claimed = db.prepare(
      "UPDATE studio_intake SET stage='rendering', started_at=?, render_finished_at=NULL, error=NULL, attempt_count=attempt_count+1, updated_at=? WHERE id=? AND stage='queued'",
    ).run(now(), now(), item.id).changes;
    if (!claimed) return false;
    running = item.id;

    // Each attempt gets its own folder, so a failed attempt never overwrites evidence.
    const attempt = crypto.randomUUID();
    const dir = path.join(DATA_DIR, 'renders', item.id, attempt);
    fs.mkdirSync(dir, { recursive: true });
    const input = path.join(dir, 'input.json');
    const output = path.join(dir, 'reel.mp4');
    fs.writeFileSync(input, JSON.stringify({
      ...data,
      brand: profile.name.slice(0, 80),
      image: item.image ? path.join(UPLOADS_DIR, item.image) : null,
      audio: item.audio ? path.join(UPLOADS_DIR, item.audio) : null,
    }), 'utf8');

    const child = spawn(python, [script, input, output], {
      cwd: path.resolve('.'),
      windowsHide: true,
      shell: false,
      env: { ...process.env, PATH: bin + path.delimiter + (process.env['PATH'] || ''), PYTHONUTF8: '1' },
    });
    let logs = '';
    let done = false;
    const collect = (b: Buffer) => { logs = (logs + b.toString()).slice(-16000); };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    // Hard timeout: a render that hangs is stopped after 5 minutes.
    const timeout = setTimeout(() => child.kill(), 300000);

    function fail(message: string) {
      if (done) return;
      done = true;
      clearTimeout(timeout);
      running = null;
      const finished=now();
      db.prepare("UPDATE studio_intake SET stage='failed', error=?, render_finished_at=?, updated_at=? WHERE id=?").run(message, finished, finished, item.id);
    }

    child.on('error', () => fail('Could not start local renderer.'));
    child.on('close', (exit) => {
      if (done) return;
      try { fs.writeFileSync(path.join(dir, 'render.log'), logs); } catch { /* log is best effort */ }
      if (exit !== 0 || !fs.existsSync(output) || fs.statSync(output).size < 1024) {
        fail('Render failed. See render log.');
        return;
      }
      try {
        // Copy the finished file into the media folder under a new, unique name.
        fs.mkdirSync(UPLOADS_DIR, { recursive: true });
        const filename = 'local-reel-' + attempt + '.mp4';
        fs.copyFileSync(output, path.join(UPLOADS_DIR, filename));
        const size = fs.statSync(output).size;
        const stamp = now();
        const postId = 'post_' + crypto.randomBytes(6).toString('hex');
        const mediaUrl = '/api/media/' + filename;
        const hash = computeContentHash({
          profileId: profile.id, mediaType: 'reel', title: data.title, caption: data.caption,
          hashtags: data.hashtags, mediaOriginalName: filename, mediaSizeBytes: size,
        });
        // Create the draft post and link it to the item in one transaction.
        db.transaction(() => {
          db.prepare(`INSERT INTO posts(id,profile_id,title,caption,hashtags,media_type,media_filename,media_original_name,media_mime,media_size_bytes,media_url,stage,status,publish_mode,idempotency_key,content_hash,max_retries,is_sample,created_at,updated_at)
            VALUES(?,?,?,?,?,'reel',?,?,?,?,?,'production','in_review','dry_run',?,?,3,0,?,?)`)
            .run(postId, profile.id, data.title, data.caption, data.hashtags, filename, filename, 'video/mp4', size, mediaUrl, 'idem_' + postId, hash, stamp, stamp);
          db.prepare("UPDATE studio_intake SET stage='review', post_id=?, render_finished_at=?, updated_at=? WHERE id=?").run(postId, stamp, stamp, item.id);
        })();
        logActivity(db, { level: 'info', category: 'production', profileId: profile.id, postId, message: 'Rendered locally; waiting for final review.' });
        done = true;
        clearTimeout(timeout);
        running = null;
      } catch (e) {
        console.error(e);
        fail('Saving draft failed. No publishing performed.');
      }
    });
    return true;
  }

  // Step 4 (local only): propose slots for approved reels, oldest approval first.
  // Only reels with a valid final approval for their current content can be planned.
  function plan(pid: string, force = false): number {
    if (!legacyDestinationAllowed(db,pid)) return 0;
    const s = getSettings(pid);
    const stamp = now();
    const items = list(pid);

    // Slots already taken: future planned slots plus future scheduled or publishing posts.
    const occupied = new Set<string>(
      items.filter((x) => x.stage === 'planned' && (x.planned_at ?? '') > stamp).map((x) => x.planned_at as string),
    );
    const existing = db.prepare(
      "SELECT scheduled_for FROM posts WHERE profile_id=? AND status IN ('scheduled','publishing') AND scheduled_for>?",
    ).all(pid, stamp) as { scheduled_for: string }[];
    existing.forEach((x) => occupied.add(x.scheduled_for));

    // Refill rule: stop at 100%. Restart only when open slots reach the low-water line.
    const count = occupied.size;
    const threshold = lowWaterSlots(s.publish_target, s.low_water_pct);
    const refilling = count >= s.publish_target ? 0 : (force || s.publish_refilling || count <= threshold ? 1 : 0);
    db.prepare('UPDATE studio_pipeline_settings SET publish_refilling=? WHERE profile_id=?').run(refilling, pid);
    if (!force && (!s.publish_auto || !refilling)) return 0;

    let available = Math.max(0, s.publish_target - count);
    let planned = 0;
    // Oldest approved first (FIFO). Demo items and items without a current final approval are skipped.
    const approvals = items.filter((x) =>
      x.stage === 'approved' && x.post_status === 'approved' && x.post_id && !managedByDestination(db,x.post_id) &&
      !isDemoOrSample({ is_sample: x.post_is_sample }) &&
      hasValidApproval(db, x.post_id, x.post_content_hash || '', ['final_approve'])
    );

    // Proposed slots are in Pakistan time (UTC+5). Nothing is sent to any platform here.
    const today = new Date(Date.now() + 5 * 3600000).toISOString().slice(0, 10);
    for (let day = 0; day <= 7 && available > 0 && approvals.length; day++) {
      const date = new Date(Date.parse(today + 'T00:00:00Z') + day * 86400000).toISOString().slice(0, 10);
      for (const t of s.times.split(',').sort()) {
        if (!available || !approvals.length) break;
        const slot = new Date(date + 'T' + t + ':00+05:00').toISOString();
        if (slot <= stamp || slot > new Date(Date.now() + 7 * 86400000).toISOString() || occupied.has(slot)) continue;
        const a = approvals.shift()!;
        db.prepare("UPDATE studio_intake SET stage='planned', planned_at=?, updated_at=? WHERE id=? AND stage='approved'").run(slot, stamp, a.id);
        occupied.add(slot);
        available--;
        planned++;
      }
    }
    // Reached the target in this pass: stop refilling until the line is crossed again.
    if (available === 0) db.prepare('UPDATE studio_pipeline_settings SET publish_refilling=0 WHERE profile_id=?').run(pid);
    return planned;
  }

  // Background timer: plan and render automatically, only when the profile turned those on.
  function tick(): void {
    try {
      const rows = db.prepare('SELECT * FROM studio_pipeline_settings').all() as Settings[];
      for (const s of rows) {
        if (s.publish_auto) plan(s.profile_id);
        if (!s.render_auto) continue;
        const n = productionInventory(s.profile_id);
        const threshold = lowWaterSlots(s.production_target, s.low_water_pct);
        const active = n >= s.production_target ? 0 : (s.render_refilling || n <= threshold ? 1 : 0);
        db.prepare('UPDATE studio_pipeline_settings SET render_refilling=? WHERE profile_id=?').run(active, s.profile_id);
        if (active && !running) {
          const next = list(s.profile_id).find((x) => x.stage === 'queued');
          if (next) render(next);
        }
      }
    } catch (e) {
      console.error('Pipeline timer', e);
    }
  }
  const timer = setInterval(tick, 5000);
  timer.unref();

  // Status for the dashboard. No fake progress: render progress is not measured, so only elapsed time is shown.
  app.get('/api/production/pipeline/:profileId', (req, res) => {
    const pid = req.params['profileId'] || '';
    if (!getProfile(pid)) { res.status(404).json({ error: 'Profile not found.' }); return; }
    const settings = getSettings(pid);
    const stamp = now();
    const items = list(pid).map((i) => ({
      ...i,
      spec: JSON.parse(i.spec) as Spec,
      imageUrl: i.image ? '/api/media/' + i.image : null,
      audioUrl: i.audio ? '/api/media/' + i.audio : null,
      isDemo: isDemoOrSample({ is_sample: i.post_is_sample }),
      elapsedSeconds: i.started_at && i.stage === 'rendering'
        ? Math.max(0,Math.round((Date.parse(stamp) - Date.parse(i.started_at)) / 1000))
        : null,
      renderDurationSeconds: i.started_at && i.render_finished_at
        ? Math.max(0,Math.round((Date.parse(i.render_finished_at)-Date.parse(i.started_at))/1000))
        : null,
    }));
    const production = productionInventory(pid);
    const publishing = items.filter((i) => i.stage === 'planned' && (i.planned_at ?? '') > stamp).length
      + (db.prepare("SELECT COUNT(*) AS c FROM posts WHERE profile_id=? AND status IN ('scheduled','publishing') AND scheduled_for>?")
        .get(pid, stamp) as { c: number }).c;
    res.json({
      items,
      settings,
      renderer: { available: rendererReady(), running: Boolean(running), checkedAt: stamp },
      limits: {
        production: {
          target: settings.production_target,
          count: production,
          percent: Math.min(100, Math.round((production / settings.production_target) * 100)),
          lowWaterSlots: lowWaterSlots(settings.production_target, settings.low_water_pct),
          refilling: Boolean(settings.render_refilling),
        },
        publishing: {
          target: settings.publish_target,
          count: publishing,
          percent: Math.min(100, Math.round((publishing / settings.publish_target) * 100)),
          lowWaterSlots: lowWaterSlots(settings.publish_target, settings.low_water_pct),
          refilling: Boolean(settings.publish_refilling),
        },
      },
      stats: {
        content: items.filter((i) => i.stage === 'intake').length,
        queued: items.filter((i) => ['queued', 'rendering', 'failed'].includes(i.stage)).length,
        review: items.filter((i) => i.stage === 'review').length,
        approved: items.filter((i) => i.stage === 'approved').length,
        planned: items.filter((i) => i.stage === 'planned' && (i.planned_at ?? '') > stamp).length,
      },
    });
  });

  app.put('/api/production/settings/:profileId', sameOrigin, (req, res) => {
    const pid = req.params['profileId'] || '';
    const parsed = settingsSchema.safeParse(req.body);
    if (!getProfile(pid) || !parsed.success) {
      res.status(400).json({ error: parsed.success ? 'Profile not found.' : (parsed.error.issues[0]?.message || 'Invalid settings.') });
      return;
    }
    getSettings(pid);
    const s = parsed.data;
    db.prepare(`UPDATE studio_pipeline_settings SET production_target=?, publish_target=?, low_water_pct=?,
      target=?, low=?, render_auto=?, publish_auto=?, times=?, render_refilling=0, publish_refilling=0 WHERE profile_id=?`)
      .run(s.production_target, s.publish_target, s.low_water_pct, s.publish_target, s.low_water_pct,
        Number(s.render_auto), Number(s.publish_auto), s.times, pid);
    ensureDefault(db,pid);
    db.prepare('UPDATE destinations SET weekly_target=?,low_water_pct=?,slot_times=?,updated_at=? WHERE profile_id=? AND legacy_default=1').run(s.publish_target,s.low_water_pct,s.times,now(),pid);
    res.json({ ok: true });
  });

  // Creates one intake item. Files are checked by their first bytes, not by the file name.
  const insert = (data: Spec, image: string | null = null, audio: string | null = null): string => {
    if (!getProfile(data.profileId)) throw Error('Profile not found.');
    const id = crypto.randomUUID();
    const stamp = now();
    db.prepare("INSERT INTO studio_intake(id,profile_id,spec,stage,image,audio,created_at,updated_at) VALUES(?,?,?,'intake',?,?,?,?)")
      .run(id, data.profileId, JSON.stringify(data), image, audio, stamp, stamp);
    return id;
  };

  app.post('/api/production/intake', sameOrigin, upload, (req, res) => {
    try {
      const parsed = specSchema.safeParse(JSON.parse(req.body.spec || '{}'));
      if (!parsed.success) { res.status(400).json({ error: parsed.error.issues[0]?.message }); return; }
      const files = req.files as Record<string, Express.Multer.File[]> | undefined;
      const im = files?.['image']?.[0];
      const au = files?.['audio']?.[0];
      let image: string | null = null;
      let audio: string | null = null;
      if (im) {
        // PNG signature or JPEG start-of-image bytes.
        const png = im.buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
        const jpg = im.buffer[0] === 255 && im.buffer[1] === 216;
        if (!png && !jpg) { res.status(400).json({ error: 'Use PNG or JPEG for the image.' }); return; }
        image = 'asset-' + crypto.randomUUID() + (png ? '.png' : '.jpg');
      }
      if (au) {
        const ext = path.extname(au.originalname).toLowerCase();
        if (!['.mp3', '.wav', '.m4a', '.aac', '.ogg'].includes(ext)) { res.status(400).json({ error: 'Use MP3, WAV, M4A, AAC or OGG audio.' }); return; }
        audio = 'asset-' + crypto.randomUUID() + ext;
      }
      fs.mkdirSync(UPLOADS_DIR, { recursive: true });
      if (image && im) fs.writeFileSync(path.join(UPLOADS_DIR, image), im.buffer);
      if (audio && au) fs.writeFileSync(path.join(UPLOADS_DIR, audio), au.buffer);
      res.status(201).json({ id: insert(parsed.data, image, audio) });
    } catch (e) {
      res.status(400).json({ error: e instanceof Error ? e.message : 'Invalid content.' });
    }
  });

  // Edit an intake item. Only allowed while it is still in Intake (not yet approved for rendering).
  app.patch('/api/production/item/:id', sameOrigin, (req, res) => {
    const item = getItem(req.params['id'] || '');
    if (!item) { res.status(404).json({ error: 'Item not found.' }); return; }
    if (item.stage !== 'intake') { res.status(409).json({ error: 'Only items in Content Intake can be edited. Return it for revision first.' }); return; }
    const parsed = specSchema.safeParse({ ...req.body, profileId: item.profile_id });
    if (!parsed.success) { res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid content.' }); return; }
    db.prepare('UPDATE studio_intake SET spec=?, updated_at=? WHERE id=? AND stage=\'intake\'')
      .run(JSON.stringify(parsed.data), now(), item.id);
    res.json({ ok: true });
  });

  // CSV rows (parsed in the browser) or any JSON list of rows. Nothing is approved automatically.
  app.post('/api/production/import', sameOrigin, (req, res) => {
    const parsed = z.array(specSchema).min(1).max(100).safeParse(req.body?.items);
    if (!parsed.success) { res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid rows.' }); return; }
    try {
      const ids = db.transaction(() => parsed.data.map((v) => insert(v)))();
      res.status(201).json({ count: ids.length });
    } catch {
      res.status(400).json({ error: 'Import failed; no rows saved.' });
    }
  });

  // Workflow actions. Each action checks the current stage on the server, not just in the UI.
  app.post('/api/production/item/:id/:action', sameOrigin, (req, res) => {
    const item = getItem(req.params['id'] || '');
    if (!item) { res.status(404).json({ error: 'Item not found.' }); return; }
    const action = req.params['action'];
    const stamp = now();
    const actor = actorOf(res);

    // Step 1 -> queue: first explicit content approval. Records who approved and for which content.
    if (action === 'approve' && item.stage === 'intake') {
      db.transaction(() => {
        recordApproval(db, { entityType: 'intake', entityId: item.id, action: 'intake_approve', actor, contentHash: sha256Hex(item.spec) });
        db.prepare("UPDATE studio_intake SET stage='queued', updated_at=? WHERE id=? AND stage='intake'").run(stamp, item.id);
      })();
      res.json({ ok: true });
      return;
    }

    // Step 2: start a local render (only for queued items, only when the renderer is free and the target is not full).
    if (action === 'render' && item.stage === 'queued') {
      if (!render(item)) { res.status(409).json({ error: 'Renderer busy or unavailable, or the production target is full.' }); return; }
      res.json({ ok: true });
      return;
    }

    // Failed render: back to the queue. Requires a person to press Retry.
    if (action === 'retry' && item.stage === 'failed') {
      db.prepare("UPDATE studio_intake SET stage='queued', error=NULL, updated_at=? WHERE id=?").run(stamp, item.id);
      res.json({ ok: true });
      return;
    }

    // Step 3: final approval of the rendered reel. Binds approval to the post's current content hash.
    if (action === 'final' && item.stage === 'review' && item.post_id) {
      const post = db.prepare('SELECT * FROM posts WHERE id=?').get(item.post_id) as
        | { id: string; status: string; stage: string; media_filename: string | null; content_hash: string; is_sample: number }
        | undefined;
      if (!post || post.status !== 'in_review' || post.stage !== 'production' || !post.media_filename) {
        res.status(409).json({ error: 'This reel is not waiting for final review.' });
        return;
      }
      // Demo content can be previewed but can never enter publishing.
      if (isDemoOrSample({ is_sample: post.is_sample })) {
        res.status(409).json({ error: 'Demo content cannot be approved for publishing.' });
        return;
      }
      db.transaction(() => {
        recordApproval(db, { entityType: 'post', entityId: post.id, action: 'final_approve', actor, contentHash: post.content_hash });
        db.prepare("UPDATE posts SET stage='publishing', status='approved', approved_at=?, approved_by=?, updated_at=? WHERE id=?")
          .run(stamp, actor, stamp, post.id);
        db.prepare("UPDATE studio_intake SET stage='approved', updated_at=? WHERE id=?").run(stamp, item.id);
      })();
      res.json({ ok: true });
      return;
    }

    // Return for revision: a written note is required, and any approval for this content is withdrawn.
    if (action === 'return' && item.stage === 'review' && item.post_id) {
      const note = typeof req.body?.note === 'string' ? req.body.note.trim() : '';
      if (note.length < 3) { res.status(400).json({ error: 'Write a short revision note first (at least 3 characters).' }); return; }
      const postId = item.post_id;
      db.transaction(() => {
        invalidatePostApprovals(db, postId, 'returned for revision');
        // The Step 1 approval of the intake item is withdrawn too: the content must be approved again.
        db.prepare('UPDATE approvals SET invalidated_at=?, invalidated_reason=? WHERE entity_id=? AND invalidated_at IS NULL')
          .run(stamp, 'returned for revision', item.id);
        // The old draft is no longer linked to an intake item, so it becomes a plain draft.
        db.prepare("UPDATE posts SET status='draft', last_error=?, updated_at=? WHERE id=? AND stage='production'")
          .run('Returned for revision: ' + note.slice(0, 300), stamp, postId);
        db.prepare("UPDATE studio_intake SET stage='intake', post_id=NULL, revision_note=?, updated_at=? WHERE id=?")
          .run(note.slice(0, 500), stamp, item.id);
      })();
      res.json({ ok: true });
      return;
    }

    res.status(409).json({ error: 'That action is not allowed at this stage.' });
  });

  // Manual refill of the local plan. Planned slots are local proposals only.
  app.post('/api/production/plan/:profileId', sameOrigin, (req, res) => {
    const pid = req.params['profileId'] || '';
    if (!getProfile(pid)) { res.status(404).json({ error: 'Profile not found.' }); return; }
    res.json({ count: plan(pid, true) });
  });
}
