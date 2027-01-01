// Backup and restore tests. Everything happens in temp folders with synthetic data.
// Run: npx tsx scripts/test-backup.ts

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { backupStudio, restoreStudio, verifyBackup, MANIFEST_NAME } from './studio-backup.ts';

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-backup-test-'));
  const live = path.join(root, 'live');
  const backup = path.join(root, 'backup-1');
  const restored = path.join(root, 'restored');
  let passed = 0;
  const check = async (name: string, fn: () => void | Promise<void>) => {
    await fn();
    passed += 1;
    console.log(`PASS: ${name}`);
  };

  try {
    // Build a small synthetic "live" data folder: a database with two posts and one upload.
    fs.mkdirSync(path.join(live, 'uploads'), { recursive: true });
    fs.mkdirSync(path.join(live, 'renders', 'x'), { recursive: true });
    const db = new Database(path.join(live, 'studio.db'));
    db.pragma('journal_mode = WAL');
    db.exec('CREATE TABLE posts (id TEXT PRIMARY KEY, title TEXT NOT NULL)');
    db.prepare('INSERT INTO posts (id, title) VALUES (?, ?)').run('p1', 'Synthetic one');
    db.prepare('INSERT INTO posts (id, title) VALUES (?, ?)').run('p2', 'Synthetic two');
    fs.writeFileSync(path.join(live, 'uploads', 'clip.mp4'), Buffer.alloc(5000, 7));
    fs.writeFileSync(path.join(live, 'renders', 'x', 'temp.mp4'), 'not needed');

    // The app keeps the database open while backing up, so the backup is taken with the DB still open.
    await check('backup copies the database and uploads but not renders', async () => {
      const manifest = await backupStudio(live, backup);
      const paths = manifest.files.map((f) => f.path).sort();
      assert.deepEqual(paths, ['studio.db', 'uploads/clip.mp4']);
      assert.ok(!fs.existsSync(path.join(backup, 'renders')));
    });
    db.close();

    await check('a backup sees writes that were committed before it was taken', async () => {
      const check2 = new Database(path.join(backup, 'studio.db'), { readonly: true });
      const n = (check2.prepare('SELECT COUNT(*) AS n FROM posts').get() as { n: number }).n;
      check2.close();
      assert.equal(n, 2);
    });

    await check('verify passes on an untouched backup', () => {
      const m = verifyBackup(backup);
      assert.equal(m.files.length, 2);
    });

    await check('backup refuses to overwrite an existing folder', async () => {
      await assert.rejects(backupStudio(live, backup), /already exists/);
    });

    await check('verify catches a modified file', () => {
      const file = path.join(backup, 'uploads', 'clip.mp4');
      const original = fs.readFileSync(file);
      const tampered = Buffer.from(original);
      tampered[0] = tampered[0]! ^ 0xff; // same size, different content
      fs.writeFileSync(file, tampered);
      try {
        assert.throws(() => verifyBackup(backup), /modified/);
      } finally {
        fs.writeFileSync(file, original);
      }
    });

    await check('verify catches a missing file', () => {
      const file = path.join(backup, 'uploads', 'clip.mp4');
      const original = fs.readFileSync(file);
      fs.rmSync(file);
      try {
        assert.throws(() => verifyBackup(backup), /missing/);
      } finally {
        fs.writeFileSync(file, original);
      }
    });

    await check('verify catches an unexpected extra file', () => {
      const extra = path.join(backup, 'sneaky.txt');
      fs.writeFileSync(extra, 'extra');
      try {
        assert.throws(() => verifyBackup(backup), /not in manifest/);
      } finally {
        fs.rmSync(extra);
      }
    });

    await check('restore writes a full copy into an empty folder and the data reads back', () => {
      restoreStudio(backup, restored);
      assert.ok(fs.existsSync(path.join(restored, MANIFEST_NAME)));
      const r = new Database(path.join(restored, 'studio.db'), { readonly: true });
      const titles = (r.prepare('SELECT title FROM posts ORDER BY id').all() as { title: string }[]).map((x) => x.title);
      r.close();
      assert.deepEqual(titles, ['Synthetic one', 'Synthetic two']);
      assert.equal(fs.statSync(path.join(restored, 'uploads', 'clip.mp4')).size, 5000);
    });

    await check('restore refuses a non-empty folder unless forced', () => {
      assert.throws(() => restoreStudio(backup, restored), /not empty/);
    });

    await check('forced restore keeps the old folder aside instead of deleting it', () => {
      fs.writeFileSync(path.join(restored, 'keep-me.txt'), 'old data');
      restoreStudio(backup, restored, { force: true });
      const aside = fs.readdirSync(root).find((n) => n.startsWith('restored.before-restore-'));
      assert.ok(aside, 'old folder is kept');
      assert.ok(fs.existsSync(path.join(root, aside!, 'keep-me.txt')));
    });

    await check('restore refuses a backup whose database fails the integrity check', () => {
      // Corrupt a copy of the backup. The hash check would catch byte edits first, so rewrite the manifest to match.
      const bad = path.join(root, 'bad-backup');
      fs.cpSync(backup, bad, { recursive: true });
      const garbage = Buffer.alloc(4096, 0x41);
      fs.writeFileSync(path.join(bad, 'studio.db'), garbage);
      const manifest = JSON.parse(fs.readFileSync(path.join(bad, MANIFEST_NAME), 'utf8'));
      for (const f of manifest.files) {
        if (f.path === 'studio.db') {
          f.bytes = garbage.length;
          f.sha256 = createHash('sha256').update(garbage).digest('hex');
        }
      }
      fs.writeFileSync(path.join(bad, MANIFEST_NAME), JSON.stringify(manifest));
      assert.throws(() => restoreStudio(bad, path.join(root, 'should-not-exist')));
      assert.ok(!fs.existsSync(path.join(root, 'should-not-exist')), 'nothing is written on failure');
    });

    console.log(`\nAll ${passed} backup checks passed.`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('BACKUP TESTS FAILED');
  console.error(err);
  process.exit(1);
});
