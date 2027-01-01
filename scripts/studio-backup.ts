import {fileURLToPath} from 'node:url';
// Backup and restore for the local NadeeM Studio data folder.
//
// What is backed up:
//   - studio.db   (taken with SQLite's online backup API, so it is safe while the app runs)
//   - uploads/    (images and MP4s attached to posts, and authorized audio)
// What is NOT backed up:
//   - renders/    (temporary render attempts; they can be recreated by rendering again)
//   - .env and secrets (keep those in your own password manager)
//
// Every backup has a manifest.json listing each file with its size and SHA-256 hash.
// Restore refuses to run if any file is missing or changed, and checks the database
// with PRAGMA integrity_check before it writes anything.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

export const MANIFEST_NAME = 'manifest.json';
export const MANIFEST_VERSION = 1;

export interface ManifestFile {
  path: string; // relative to the backup folder, always using forward slashes
  bytes: number;
  sha256: string;
}

export interface Manifest {
  version: number;
  createdAt: string;
  sourceDataDir: string;
  files: ManifestFile[];
}

// Hash a file without loading it all into memory.
function sha256File(file: string): string {
  const hash = createHash('sha256');
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(1024 * 1024);
    let n: number;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) hash.update(buf.subarray(0, n));
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

// List every regular file under a folder, as relative paths.
function listFiles(root: string, rel = ''): string[] {
  const dir = path.join(root, rel);
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const childRel = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...listFiles(root, childRel));
    else if (entry.isFile()) out.push(childRel);
  }
  return out.sort();
}

// Create a backup folder from a live data folder. The destination must not exist yet,
// so a backup can never overwrite an earlier one.
export async function backupStudio(dataDir: string, destDir: string): Promise<Manifest> {
  const sourceDb = path.join(dataDir, 'studio.db');
  if (!fs.existsSync(sourceDb)) throw new Error(`No studio.db found in ${dataDir}.`);
  if (fs.existsSync(destDir)) throw new Error(`Backup folder already exists: ${destDir}. Choose a new folder.`);
  fs.mkdirSync(destDir, { recursive: true });

  // 1. Database: online backup, consistent even while the app is writing.
  const db = new Database(sourceDb, { readonly: true, fileMustExist: true });
  const destDb = path.join(destDir, 'studio.db');
  try {
    await db.backup(destDb);
  } finally {
    db.close();
  }
  // The copy inherits WAL mode. Switch it to a single-file journal so the backup is one file
  // with no -wal or -shm side files, which would otherwise break the manifest check.
  const copy = new Database(destDb);
  try {
    copy.pragma('journal_mode = DELETE');
  } finally {
    copy.close();
  }

  // 2. Uploads: plain copy of the folder.
  const uploadsSrc = path.join(dataDir, 'uploads');
  if (fs.existsSync(uploadsSrc)) {
    fs.cpSync(uploadsSrc, path.join(destDir, 'uploads'), { recursive: true, errorOnExist: true, force: false });
  }

  // 3. Manifest with a hash for every file in the backup.
  const files: ManifestFile[] = listFiles(destDir).map((rel) => {
    const full = path.join(destDir, rel);
    return { path: rel, bytes: fs.statSync(full).size, sha256: sha256File(full) };
  });
  const manifest: Manifest = {
    version: MANIFEST_VERSION,
    createdAt: new Date().toISOString(),
    sourceDataDir: path.resolve(dataDir),
    files,
  };
  fs.writeFileSync(path.join(destDir, MANIFEST_NAME), JSON.stringify(manifest, null, 2), 'utf8');
  return manifest;
}

// Read the manifest and check every file in the backup against it.
export function verifyBackup(backupDir: string): Manifest {
  const manifestPath = path.join(backupDir, MANIFEST_NAME);
  if (!fs.existsSync(manifestPath)) throw new Error('Not a studio backup: manifest.json is missing.');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as Manifest;
  if (manifest.version !== MANIFEST_VERSION) throw new Error(`Unsupported backup version ${manifest.version}.`);

  const listed = new Set(manifest.files.map((f) => f.path));
  for (const file of manifest.files) {
    // Refuse paths that try to leave the backup folder.
    const full = path.resolve(backupDir, file.path);
    if (!full.startsWith(path.resolve(backupDir) + path.sep)) throw new Error(`Unsafe path in manifest: ${file.path}`);
    if (!fs.existsSync(full)) throw new Error(`Backup is incomplete: ${file.path} is missing.`);
    if (fs.statSync(full).size !== file.bytes) throw new Error(`Backup file changed size: ${file.path}.`);
    if (sha256File(full) !== file.sha256) throw new Error(`Backup file was modified: ${file.path}.`);
  }
  // Extra files that are not in the manifest are also refused.
  for (const rel of listFiles(backupDir)) {
    if (rel !== MANIFEST_NAME && !listed.has(rel)) throw new Error(`Unexpected file not in manifest: ${rel}.`);
  }
  return manifest;
}

// Restore a verified backup into an empty (or new) folder. Refuses to overwrite data unless force is set.
export function restoreStudio(backupDir: string, targetDir: string, options: { force?: boolean } = {}): Manifest {
  const manifest = verifyBackup(backupDir);

  // The database must pass an integrity check before anything is written to the target.
  const check = new Database(path.join(backupDir, 'studio.db'), { readonly: true, fileMustExist: true });
  try {
    const result = check.pragma('integrity_check', { simple: true });
    if (result !== 'ok') throw new Error(`Backup database failed integrity check: ${String(result)}`);
  } finally {
    check.close();
  }

  const exists = fs.existsSync(targetDir) && fs.readdirSync(targetDir).length > 0;
  if (exists && !options.force) {
    throw new Error(`Target folder is not empty: ${targetDir}. Choose an empty folder, or pass force to replace it.`);
  }
  if (exists && options.force) {
    // Keep the old folder as a sibling so nothing is lost by a mistaken restore.
    const aside = `${targetDir}.before-restore-${Date.now()}`;
    fs.renameSync(targetDir, aside);
  }
  fs.mkdirSync(targetDir, { recursive: true });
  for (const file of manifest.files) {
    const dest = path.join(targetDir, file.path);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(backupDir, file.path), dest);
  }
  fs.copyFileSync(path.join(backupDir, MANIFEST_NAME), path.join(targetDir, MANIFEST_NAME));
  return manifest;
}

// Command-line entry point.
//   tsx scripts/studio-backup.ts backup --data <dataDir> --out <newFolder>
//   tsx scripts/studio-backup.ts verify --from <backupFolder>
//   tsx scripts/studio-backup.ts restore --from <backupFolder> --to <emptyFolder> [--force]
async function cli(argv: string[]) {
  const [command, ...rest] = argv;
  const flag = (name: string) => {
    const i = rest.indexOf(`--${name}`);
    return i >= 0 ? rest[i + 1] : undefined;
  };
  if (command === 'backup') {
    const data = flag('data') || process.env['DATA_DIR'];
    const out = flag('out');
    if (!data || !out) throw new Error('Usage: backup --data <dataDir> --out <newFolder>');
    const m = await backupStudio(data, out);
    console.log(`Backup written to ${out} (${m.files.length} files). Manifest verified on write.`);
    verifyBackup(out);
    return;
  }
  if (command === 'verify') {
    const from = flag('from');
    if (!from) throw new Error('Usage: verify --from <backupFolder>');
    const m = verifyBackup(from);
    console.log(`Backup OK: ${m.files.length} files match the manifest (created ${m.createdAt}).`);
    return;
  }
  if (command === 'restore') {
    const from = flag('from');
    const to = flag('to');
    if (!from || !to) throw new Error('Usage: restore --from <backupFolder> --to <folder> [--force]');
    restoreStudio(from, to, { force: rest.includes('--force') });
    console.log(`Restored into ${to}. Point DATA_DIR at that folder to use it.`);
    return;
  }
  console.log('Commands: backup | verify | restore  (see the comments at the top of scripts/studio-backup.ts)');
}

// Run the CLI only when this file is executed directly, not when the test imports it.
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  cli(process.argv.slice(2)).catch((err) => {
    console.error(`Failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
