import fs from 'node:fs';
import path from 'node:path';
import { UPLOADS_DIR } from './db.ts';

export type StorageBackend = 'vercel_blob' | 'local_disk';

export interface StoredMediaObject {
  filename: string;
  url: string;
  backend: StorageBackend;
  sizeBytes: number;
  mimeType: string;
}

export function getActiveStorageBackend(): StorageBackend {
  if ((process.env['BLOB_READ_WRITE_TOKEN'] || '').trim().length > 0) {
    return 'vercel_blob';
  }
  return 'local_disk';
}

export function isAllowedBlobUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return host.endsWith('.blob.vercel-storage.com') || host.endsWith('.public.blob.vercel-storage.com');
  } catch {
    return false;
  }
}

export async function uploadMediaObject(params: {
  localTempPath: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
}): Promise<StoredMediaObject> {
  const blobToken = (process.env['BLOB_READ_WRITE_TOKEN'] || '').trim();
  const safeName = path.basename(params.filename);

  if (blobToken) {
    const buffer = await fs.promises.readFile(params.localTempPath);
    const uploadUrl = `https://blob.vercel-storage.com/nadeem-studio/${encodeURIComponent(safeName)}`;
    const res = await fetch(uploadUrl, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${blobToken}`,
        'Content-Type': params.mimeType,
        'x-add-random-suffix': '0',
        'x-content-type': params.mimeType,
      },
      body: buffer,
    });
    const text = await res.text();
    let json: { url?: string; error?: { message?: string } } = {};
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = {};
    }
    // Remove temp file after upload attempt
    await fs.promises.unlink(params.localTempPath).catch(() => {});

    if (!res.ok || !json.url || !isAllowedBlobUrl(json.url)) {
      throw new Error(json.error?.message || `Vercel Blob upload failed (HTTP ${res.status}).`);
    }

    return {
      filename: safeName,
      url: json.url,
      backend: 'vercel_blob',
      sizeBytes: params.sizeBytes,
      mimeType: params.mimeType,
    };
  }

  // Local disk storage fallback (development / persistent-volume Node hosting only)
  if (process.env['VERCEL'] && process.env['ALLOW_EPHEMERAL_VERCEL_STORAGE'] !== 'true') {
    await fs.promises.unlink(params.localTempPath).catch(() => {});
    throw new Error(
      'Persistent object storage is required on Vercel. Set BLOB_READ_WRITE_TOKEN (Vercel Blob free tier) or deploy on a persistent disk host.',
    );
  }

  return {
    filename: safeName,
    url: `/api/media/${safeName}`,
    backend: 'local_disk',
    sizeBytes: params.sizeBytes,
    mimeType: params.mimeType,
  };
}

export async function deleteMediaObject(params: {
  filename: string | null;
  mediaUrl: string | null;
}): Promise<void> {
  const blobToken = (process.env['BLOB_READ_WRITE_TOKEN'] || '').trim();
  if (blobToken && params.mediaUrl && isAllowedBlobUrl(params.mediaUrl)) {
    await fetch('https://blob.vercel-storage.com/delete', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${blobToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ urls: [params.mediaUrl] }),
    }).catch(() => {});
    return;
  }

  if (params.filename) {
    const safeBase = path.resolve(UPLOADS_DIR);
    const resolved = path.resolve(safeBase, path.basename(params.filename));
    if (resolved.startsWith(safeBase + path.sep) && fs.existsSync(resolved)) {
      await fs.promises.unlink(resolved).catch(() => {});
    }
  }
}

export async function readMediaBuffer(params: {
  filename: string | null;
  mediaUrl: string | null;
}): Promise<{ buffer: Buffer; sizeBytes: number }> {
  if (params.mediaUrl && isAllowedBlobUrl(params.mediaUrl)) {
    const res = await fetch(params.mediaUrl);
    if (!res.ok) {
      throw new Error(`Failed to fetch stored media from object storage (HTTP ${res.status}).`);
    }
    const arrayBuf = await res.arrayBuffer();
    const buffer = Buffer.from(arrayBuf);
    return { buffer, sizeBytes: buffer.byteLength };
  }

  if (!params.filename) {
    throw new Error('No media file attached.');
  }
  const safeBase = path.resolve(UPLOADS_DIR);
  const resolved = path.resolve(safeBase, path.basename(params.filename));
  if (!resolved.startsWith(safeBase + path.sep) || !fs.existsSync(resolved)) {
    throw new Error('Uploaded media file is missing on server disk.');
  }
  const buffer = await fs.promises.readFile(resolved);
  return { buffer, sizeBytes: buffer.byteLength };
}
