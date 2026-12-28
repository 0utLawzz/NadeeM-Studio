export async function apiRequest<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const headers = new Headers(options.headers);
  if (!(options.body instanceof FormData) && !headers.has('Content-Type') && options.body) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(path, {
    ...options,
    headers,
    credentials: 'include',
  });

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

export function isTrustedOAuthOrigin(origin: string): boolean {
  return origin === window.location.origin;
}
