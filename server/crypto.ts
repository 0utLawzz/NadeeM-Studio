import crypto from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;
const KEY_LENGTH = 32;

const globalCryptoStore = globalThis as typeof globalThis & {
  __nadeemStudioEphemeralKey?: Buffer;
};

export interface EncryptionKeyStatus {
  persistent: boolean;
  source: 'env_hex' | 'env_passphrase' | 'ephemeral_memory';
}

let cachedKeyInfo: { key: Buffer; status: EncryptionKeyStatus } | null = null;

export function getEncryptionKey(): { key: Buffer; status: EncryptionKeyStatus } {
  const raw = (process.env['TOKEN_ENCRYPTION_KEY'] || '').trim();
  if (raw.length > 0) {
    if (/^[0-9a-fA-F]{64}$/.test(raw)) {
      return {
        key: Buffer.from(raw, 'hex'),
        status: { persistent: true, source: 'env_hex' },
      };
    }
    const derived = crypto.createHash('sha256').update(raw, 'utf8').digest();
    return {
      key: derived.subarray(0, KEY_LENGTH),
      status: { persistent: true, source: 'env_passphrase' },
    };
  }

  if (!cachedKeyInfo) {
    const ephemeral = (globalCryptoStore.__nadeemStudioEphemeralKey ??=
      crypto.randomBytes(KEY_LENGTH));
    cachedKeyInfo = {
      key: ephemeral,
      status: { persistent: false, source: 'ephemeral_memory' },
    };
  }
  return cachedKeyInfo;
}

export function encryptSecret(plaintext: string): string {
  const { key } = getEncryptionKey();
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

export function decryptSecret(payload: string): string {
  const parts = payload.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('Stored credential format is invalid.');
  }
  const { key } = getEncryptionKey();
  const iv = Buffer.from(parts[1] || '', 'base64');
  const tag = Buffer.from(parts[2] || '', 'base64');
  const ciphertext = Buffer.from(parts[3] || '', 'base64');
  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted.toString('utf8');
}

export function computeAppSecretProof(accessToken: string, appSecret: string | undefined): string | null {
  const secret = (appSecret || '').trim();
  if (!secret) return null;
  return crypto.createHmac('sha256', secret).update(accessToken, 'utf8').digest('hex');
}

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function safeEqualHex(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

const SENSITIVE_KEY_PATTERN =
  /^(access_token|user_token|page_token|refresh_token|refresh_token_encrypted|upload_id|code_verifier|token|token_encrypted|client_secret|app_secret|appsecret_proof|authorization|cookie|set-cookie|password|passcode|secret|input_token|fb_exchange_token|code)$/i;

export function redactText(text: string): string {
  if (!text) return text;
  let out = text;
  // Redact Meta access tokens (EAA... / EAAG... / EAAB...)
  out = out.replace(/EAA[A-Za-z0-9_-]{16,}/g, 'EAA[REDACTED]');
  out = out.replace(/ya29\.[A-Za-z0-9_-]{10,}/g, 'ya29.[REDACTED]');
  out = out.replace(/1\/\/[A-Za-z0-9_-]{16,}/g, '1//[REDACTED]');
  // Redact query params carrying sensitive values
  out = out.replace(
    /([?&](?:access_token|refresh_token|upload_id|code_verifier|input_token|client_secret|appsecret_proof|code|fb_exchange_token)=)[^&\s"'<>]+/gi,
    '$1[REDACTED]',
  );
  // Redact Bearer / OAuth authorization headers
  out = out.replace(/(Bearer|OAuth)\s+[A-Za-z0-9._\-+/=]{12,}/gi, '$1 [REDACTED]');
  // Redact env secrets if somehow echoed
  const envSecretNames = ['META_APP_SECRET', 'YOUTUBE_CLIENT_SECRET', 'TOKEN_ENCRYPTION_KEY', 'GEMINI_API_KEY'];
  for (const envName of envSecretNames) {
    const val = (process.env[envName] || '').trim();
    if (val.length >= 6) {
      out = out.split(val).join(`[REDACTED:${envName}]`);
    }
  }
  return out;
}

export function redactValue(value: unknown, depth = 0): unknown {
  if (depth > 8) return '[TRUNCATED]';
  if (typeof value === 'string') return redactText(value);
  if (value === null || value === undefined || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item, depth + 1));
  }
  const obj = value as Record<string, unknown>;
  const clean: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(obj)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      clean[key] = '[REDACTED]';
    } else {
      clean[key] = redactValue(val, depth + 1);
    }
  }
  return clean;
}

export function getTokenLast4(token: string): string {
  const trimmed = token.trim();
  if (trimmed.length <= 4) return '****';
  return trimmed.slice(-4);
}
