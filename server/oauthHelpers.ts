import crypto from 'node:crypto';
import { decryptSecret, encryptSecret, safeEqualHex, sha256Hex } from './crypto.ts';

const STATE_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING_STATES = 1000;
const SESSION_TTL_MS = 60 * 60 * 1000; // 1 hour for Page discovery popup session
const MAX_SESSIONS = 1000;

export const STATE_COOKIE_NAME = 'oauth_state_nonce';
export const SESSION_COOKIE_NAME = 'oauth_session';

interface PendingStateEntry {
  nonceHash: string;
  profileId: string;
  expiresAt: number;
}

export interface DiscoveredPageCandidate {
  id: string;
  name: string;
  category: string | null;
  link: string | null;
  picture_url: string | null;
  followers_count: number | null;
  fan_count: number | null;
  tasks: string[];
  can_publish: boolean;
  can_analyze: boolean;
  access_token_encrypted: string;
}

interface SessionEntry {
  userTokenEncrypted: string;
  expiresAt: number;
  profileId: string;
  pagesById: Map<string, DiscoveredPageCandidate>;
}

const globalOAuthStore = globalThis as typeof globalThis & {
  __nadeemOAuthPendingStates?: Map<string, PendingStateEntry>;
  __nadeemOAuthSessions?: Map<string, SessionEntry>;
};

const pendingStates = (globalOAuthStore.__nadeemOAuthPendingStates ??= new Map());
const sessions = (globalOAuthStore.__nadeemOAuthSessions ??= new Map());

export function getAppUrl(): string {
  const raw = (process.env['APP_URL'] || 'http://localhost:3000').trim();
  return raw.replace(/\/+$/, '');
}

export function getExpectedOrigin(): string {
  return new URL(getAppUrl()).origin;
}

export function getRedirectUri(callbackPath = '/auth/callback'): string {
  return `${getAppUrl()}${callbackPath}`;
}

export function isAllowedRequestOrigin(originHeader: string | undefined): boolean {
  if (!originHeader) return false;
  try {
    return originHeader === getExpectedOrigin();
  } catch {
    return false;
  }
}

export function isTrustedMutationOrigin(originHeader: string | undefined): boolean {
  // In local dev without APP_URL set, allow localhost origin too; otherwise require exact APP_URL origin.
  const hasAppUrl = Boolean((process.env['APP_URL'] || '').trim());
  if (!originHeader) {
    // Allow non-browser server-side callers only when no cookie auth is relied upon,
    // except explicit cookie-protected endpoints which call isAllowedRequestOrigin directly.
    return !hasAppUrl;
  }
  if (isAllowedRequestOrigin(originHeader)) return true;
  if (!hasAppUrl) {
    return /^http:\/\/(localhost|127\.0\.0\.1):3000$/.test(originHeader);
  }
  return false;
}

export function createOAuthState(profileId: string): { state: string; nonce: string } {
  const now = Date.now();
  for (const [key, entry] of pendingStates.entries()) {
    if (entry.expiresAt <= now) pendingStates.delete(key);
  }
  while (pendingStates.size >= MAX_PENDING_STATES) {
    const oldest = pendingStates.keys().next().value;
    if (!oldest) break;
    pendingStates.delete(oldest);
  }
  const state = crypto.randomBytes(32).toString('hex');
  const nonce = crypto.randomBytes(32).toString('hex');
  pendingStates.set(state, {
    nonceHash: sha256Hex(nonce),
    profileId,
    expiresAt: now + STATE_TTL_MS,
  });
  return { state, nonce };
}

export function consumeOAuthState(
  incomingState: string | undefined,
  cookieNonce: string | undefined,
): { valid: boolean; profileId: string | null } {
  if (!incomingState || !cookieNonce) return { valid: false, profileId: null };
  const entry = pendingStates.get(incomingState);
  if (!entry) return { valid: false, profileId: null };
  pendingStates.delete(incomingState); // single-use
  if (entry.expiresAt <= Date.now()) return { valid: false, profileId: null };
  const matched = safeEqualHex(entry.nonceHash, sha256Hex(cookieNonce));
  return { valid: matched, profileId: matched ? entry.profileId : null };
}

export function createOAuthSession(userAccessToken: string, profileId: string): string {
  const now = Date.now();
  for (const [key, entry] of sessions.entries()) {
    if (entry.expiresAt <= now) sessions.delete(key);
  }
  while (sessions.size >= MAX_SESSIONS) {
    const oldest = sessions.keys().next().value;
    if (!oldest) break;
    sessions.delete(oldest);
  }
  const sessionId = crypto.randomBytes(32).toString('hex');
  sessions.set(sessionId, {
    userTokenEncrypted: encryptSecret(userAccessToken),
    expiresAt: now + SESSION_TTL_MS,
    profileId,
    pagesById: new Map(),
  });
  return sessionId;
}

export function getOAuthSession(sessionId: string | undefined): {
  userAccessToken: string;
  profileId: string;
  expiresAt: number;
  pagesById: Map<string, DiscoveredPageCandidate>;
} | null {
  if (!sessionId) return null;
  const entry = sessions.get(sessionId);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    sessions.delete(sessionId);
    return null;
  }
  return {
    userAccessToken: decryptSecret(entry.userTokenEncrypted),
    profileId: entry.profileId,
    expiresAt: entry.expiresAt,
    pagesById: entry.pagesById,
  };
}

export function storeSessionPages(
  sessionId: string,
  pages: DiscoveredPageCandidate[],
): void {
  const entry = sessions.get(sessionId);
  if (!entry) return;
  entry.pagesById.clear();
  for (const page of pages) {
    entry.pagesById.set(page.id, page);
  }
}

export function deleteOAuthSession(sessionId: string | undefined): void {
  if (sessionId) sessions.delete(sessionId);
}

export function renderOAuthCallbackHtml(success: boolean, errorMessage?: string): string {
  const payload = success
    ? { type: 'OAUTH_AUTH_SUCCESS' }
    : { type: 'OAUTH_AUTH_ERROR', error: errorMessage || 'Meta OAuth authentication failed.' };
  const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
  const statusText = success
    ? 'Meta authorization completed. Returning to NadeeM Studio...'
    : 'Meta authorization could not be completed. You can close this window and retry.';

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Meta OAuth Callback – NadeeM Studio</title>
    <style>
      body { font-family: system-ui, -apple-system, sans-serif; padding: 32px; color: #0f172a; background: #f8fafc; text-align: center; }
      p { font-size: 14px; color: #334155; }
    </style>
  </head>
  <body>
    <script>
      (function () {
        var msg = ${safeJson};
        if (window.opener) {
          window.opener.postMessage(msg, window.location.origin);
          window.close();
        } else {
          window.location.href = '/';
        }
      })();
    </script>
    <p>${statusText}</p>
  </body>
</html>`;
}
