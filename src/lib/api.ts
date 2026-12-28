// Session token is held strictly in JS memory (never localStorage or sessionStorage).
let inMemoryAuthToken: string | null = null;
let unauthorizedHandler: (() => void) | null = null;

export function setAuthToken(token: string | null): void {
  inMemoryAuthToken = token;
}

export function getAuthToken(): string | null {
  return inMemoryAuthToken;
}

export function setUnauthorizedHandler(fn: (() => void) | null): void {
  unauthorizedHandler = fn;
}

export async function apiRequest<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const headers = new Headers(options.headers);
  if (!(options.body instanceof FormData) && !headers.has('Content-Type') && options.body) {
    headers.set('Content-Type', 'application/json');
  }
  if (inMemoryAuthToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${inMemoryAuthToken}`);
  }

  const res = await fetch(path, {
    ...options,
    headers,
    credentials: 'include',
  });

  if (res.status === 401 && !path.startsWith('/api/studio-auth/')) {
    inMemoryAuthToken = null;
    unauthorizedHandler?.();
  }

  const text = await res.text();
  let payload: unknown = {};
  try {
    payload = text ? JSON.parse(text) : {};
  } catch {
    payload = { error: text || `Request failed (${res.status})` };
  }

  if (!res.ok) {
    const errObj = payload as { error?: string; message?: string; remediation?: string };
    const msg = errObj.error || errObj.message || `HTTP ${res.status}`;
    const full = errObj.remediation ? `${msg} ${errObj.remediation}` : msg;
    throw new Error(full);
  }
  return payload as T;
}

export async function downloadDiagnosticsReport(): Promise<void> {
  const headers = new Headers();
  if (inMemoryAuthToken) {
    headers.set('Authorization', `Bearer ${inMemoryAuthToken}`);
  }
  const res = await fetch('/api/diagnostics/export', {
    headers,
    credentials: 'include',
  });
  if (res.status === 401) {
    inMemoryAuthToken = null;
    unauthorizedHandler?.();
    throw new Error('Session expired. Please sign in again.');
  }
  if (!res.ok) {
    throw new Error(`Failed to export diagnostics (${res.status}).`);
  }
  const blob = await res.blob();
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `nadeem-studio-diagnostics-${stamp}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function isTrustedOAuthOrigin(origin: string): boolean {
  return origin === window.location.origin;
}
