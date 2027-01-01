import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import { getSetting, setSetting } from './db.ts';

const SCRYPT_KEYLEN = 64;
const SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const MAX_ADMIN_SESSIONS = 500;
const AUTH_HASH_KEY = 'studio_admin_password_hash';

interface AdminSessionEntry {
  createdAt: number;
  expiresAt: number;
  label: string;
}

const globalAuthStore = globalThis as typeof globalThis & {
  __nadeemStudioAdminSessions?: Map<string, AdminSessionEntry>;
};

const adminSessions = (globalAuthStore.__nadeemStudioAdminSessions ??= new Map());

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, SCRYPT_KEYLEN).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  try {
    const derived = crypto.scryptSync(password, salt, SCRYPT_KEYLEN);
    const expected = Buffer.from(expectedHex, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export function getEnvPasscode(): string {
  return (process.env['STUDIO_ADMIN_PASSCODE'] || '').trim();
}

export function getClaimedPasswordHash(db: Database.Database): string | null {
  const val = getSetting(db, AUTH_HASH_KEY, '').trim();
  return val.length > 0 ? val : null;
}

export function getAuthSetupState(db: Database.Database): {
  mode: 'env_passcode' | 'claimed_hash' | 'needs_setup';
  configured: boolean;
} {
  if (getEnvPasscode().length > 0) {
    return { mode: 'env_passcode', configured: true };
  }
  if (getClaimedPasswordHash(db)) {
    return { mode: 'claimed_hash', configured: true };
  }
  return { mode: 'needs_setup', configured: false };
}

export function claimInitialAdminPassword(
  db: Database.Database,
  password: string,
): { ok: boolean; error?: string } {
  const state = getAuthSetupState(db);
  if (state.configured) {
    return { ok: false, error: 'Studio admin password is already configured.' };
  }
  if (password.length < 10) {
    return { ok: false, error: 'Choose a passcode with at least 10 characters.' };
  }
  // Atomic check-and-insert so concurrent requests cannot overwrite the first claimed password.
  const tx = db.transaction(() => {
    const existing = getClaimedPasswordHash(db);
    if (existing || getEnvPasscode().length > 0) {
      return false;
    }
    setSetting(db, AUTH_HASH_KEY, hashPassword(password));
    return true;
  });
  const claimed = tx();
  if (!claimed) {
    return { ok: false, error: 'Studio admin password is already configured.' };
  }
  return { ok: true };
}

export function verifyAdminLogin(db: Database.Database, candidate: string): boolean {
  const envPass = getEnvPasscode();
  if (envPass.length > 0) {
    // A configured process.env passcode always overrides any claimed fallback hash.
    const a = crypto.createHash('sha256').update(candidate, 'utf8').digest();
    const b = crypto.createHash('sha256').update(envPass, 'utf8').digest();
    return crypto.timingSafeEqual(a, b);
  }
  const claimedHash = getClaimedPasswordHash(db);
  if (!claimedHash) return false;
  return verifyPassword(candidate, claimedHash);
}

export function createAdminSession(label = 'Studio Admin'): { token: string; expiresAt: string } {
  const now = Date.now();
  for (const [k, entry] of adminSessions.entries()) {
    if (entry.expiresAt <= now) adminSessions.delete(k);
  }
  while (adminSessions.size >= MAX_ADMIN_SESSIONS) {
    const oldest = adminSessions.keys().next().value;
    if (!oldest) break;
    adminSessions.delete(oldest);
  }
  const token = `ns_${crypto.randomBytes(32).toString('hex')}`;
  const expiresAt = now + SESSION_TTL_MS;
  adminSessions.set(token, { createdAt: now, expiresAt, label });
  return { token, expiresAt: new Date(expiresAt).toISOString() };
}

// Returns the verified session. `actor` is the label stored at sign-in and is used for audit records.
export function validateAdminBearer(authHeader: string | undefined): {
  authenticated: boolean;
  expiresAt: string | null;
  actor: string | null;
} {
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return { authenticated: false, expiresAt: null, actor: null };
  }
  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) return { authenticated: false, expiresAt: null, actor: null };
  const entry = adminSessions.get(token);
  if (!entry) return { authenticated: false, expiresAt: null, actor: null };
  if (entry.expiresAt <= Date.now()) {
    adminSessions.delete(token);
    return { authenticated: false, expiresAt: null, actor: null };
  }
  return { authenticated: true, expiresAt: new Date(entry.expiresAt).toISOString(), actor: entry.label };
}

export function revokeAdminBearer(authHeader: string | undefined): void {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return;
  const token = authHeader.slice('Bearer '.length).trim();
  if (token) adminSessions.delete(token);
}

export function isCronAuthorized(authHeader: string | undefined): boolean {
  const cronSecret = (process.env['CRON_SECRET'] || '').trim();
  if (cronSecret.length < 16) return false;
  if (!authHeader || !authHeader.startsWith('Bearer ')) return false;
  const candidate = authHeader.slice('Bearer '.length).trim();
  const a = crypto.createHash('sha256').update(candidate, 'utf8').digest();
  const b = crypto.createHash('sha256').update(cronSecret, 'utf8').digest();
  return crypto.timingSafeEqual(a, b);
}

export function isHardDryRunLocked(): boolean {
  const raw = (process.env['DRY_RUN_MODE'] ?? '').trim().toLowerCase();
  // Enforced hard publishing lock when DRY_RUN_MODE is explicitly true (or omitted on Vercel).
  if (raw === 'true' || raw === '1' || raw === 'yes') return true;
  if (raw === '' && process.env['VERCEL']) return true;
  return false;
}
