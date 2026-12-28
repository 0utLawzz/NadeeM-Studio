import fs from 'node:fs';
import { computeAppSecretProof, redactText } from './crypto.ts';

export const REQUIRED_META_SCOPES = [
  'pages_show_list',
  'pages_read_engagement',
  'pages_manage_posts',
  'read_insights',
] as const;

export const OPTIONAL_META_SCOPES = ['pages_manage_engagement', 'pages_manage_metadata'] as const;

const REQUEST_TIMEOUT_MS = 30_000;
const UPLOAD_TIMEOUT_MS = 180_000;

export interface MetaErrorMapping {
  userMessage: string;
  remediation: string;
  retryable: boolean;
}

export function mapMetaError(
  code: number | string | undefined,
  subcode: number | string | undefined,
  rawMessage: string,
): MetaErrorMapping {
  const numeric = typeof code === 'number' ? code : Number(code);
  const sub = typeof subcode === 'number' ? subcode : Number(subcode);

  if (numeric === 190) {
    if (sub === 463 || sub === 467) {
      return {
        userMessage: 'Your Meta access token has expired or been invalidated.',
        remediation: 'Reconnect Facebook via Meta OAuth or provide a fresh Page access token.',
        retryable: false,
      };
    }
    return {
      userMessage: 'Meta rejected the access token (error 190).',
      remediation: 'Verify the Page token belongs to this app and re-authorize in Profiles.',
      retryable: false,
    };
  }
  if (numeric === 10 || numeric === 200 || numeric === 299) {
    return {
      userMessage: 'Missing required Meta permission or Page task.',
      remediation:
        'Grant pages_show_list, pages_read_engagement, pages_manage_posts, and read_insights, and ensure your user has CREATE_CONTENT / ANALYZE task on the Page.',
      retryable: false,
    };
  }
  if (numeric === 100) {
    return {
      userMessage: 'Meta rejected a request parameter (error 100).',
      remediation:
        'Check media dimensions, scheduled publish window (10 min to 75 days ahead), and selected Page ID.',
      retryable: false,
    };
  }
  if (numeric === 352) {
    return {
      userMessage: 'Uploaded video format is not accepted by Meta Reels API.',
      remediation: 'Export as H.264 MP4 (9:16 aspect ratio, min 540x960, recommended 1080x1920, AAC audio).',
      retryable: false,
    };
  }
  if (numeric === 368) {
    return {
      userMessage: 'Action temporarily blocked by Meta integrity policies (error 368).',
      remediation: 'Pause automated retries and review Page status in Meta Business Suite.',
      retryable: false,
    };
  }
  if (numeric === 4 || numeric === 17 || numeric === 32 || numeric === 613 || numeric === 80001) {
    return {
      userMessage: 'Meta API rate limit reached.',
      remediation: 'Wait for automatic backoff retry or retry later. Reels API allows 30 posts per 24h per Page.',
      retryable: true,
    };
  }

  return {
    userMessage: redactText(rawMessage || 'Meta Graph API request failed.'),
    remediation: 'Inspect the redacted Diagnostics report and verify app permissions & API version.',
    retryable: Number.isFinite(numeric) ? numeric >= 500 || numeric === 1 || numeric === 2 : false,
  };
}

export class MetaApiError extends Error {
  status: number;
  code: string;
  subcode: string | null;
  remediation: string;
  retryable: boolean;

  constructor(params: {
    message: string;
    status: number;
    code?: number | string;
    subcode?: number | string;
    rawMessage?: string;
  }) {
    const mapped = mapMetaError(params.code, params.subcode, params.rawMessage || params.message);
    super(mapped.userMessage);
    this.name = 'MetaApiError';
    this.status = params.status;
    this.code = params.code !== undefined ? String(params.code) : `HTTP_${params.status}`;
    this.subcode = params.subcode !== undefined ? String(params.subcode) : null;
    this.remediation = mapped.remediation;
    this.retryable = mapped.retryable || params.status >= 500;
  }
}

interface GraphErrorBody {
  error?: {
    message?: string;
    type?: string;
    code?: number;
    error_subcode?: number;
    fbtrace_id?: string;
  };
}

function getGraphBase(version: string): string {
  const safeVersion = /^v\d+\.\d+$/.test(version) ? version : 'v27.0';
  return `https://graph.facebook.com/${safeVersion}`;
}

function validateMetaUploadUrl(uploadUrl: string): URL {
  const parsed = new URL(uploadUrl);
  if (parsed.protocol !== 'https:') {
    throw new Error('Meta upload URL must use HTTPS.');
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host !== 'rupload.facebook.com' &&
    !host.endsWith('.rupload.facebook.com') &&
    !host.endsWith('.facebook.com')
  ) {
    throw new Error(`Untrusted upload host returned by API: ${host}`);
  }
  return parsed;
}

async function fetchJsonWithTimeout<T>(
  url: string,
  options: RequestInit = {},
  timeoutMs = REQUEST_TIMEOUT_MS,
): Promise<{ status: number; data: T }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    const text = await res.text();
    let parsed: unknown = {};
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      throw new MetaApiError({
        message: 'Meta returned a non-JSON response.',
        status: res.status || 500,
        code: `NON_JSON_${res.status}`,
        rawMessage: redactText(text.slice(0, 240)),
      });
    }

    const errBody = parsed as GraphErrorBody;
    if (!res.ok || errBody.error) {
      throw new MetaApiError({
        message: errBody.error?.message || `Meta API HTTP ${res.status}`,
        status: res.status,
        code: errBody.error?.code,
        subcode: errBody.error?.error_subcode,
        rawMessage: errBody.error?.message || `HTTP ${res.status}`,
      });
    }
    return { status: res.status, data: parsed as T };
  } catch (err) {
    if (err instanceof MetaApiError) throw err;
    if (err instanceof Error && err.name === 'AbortError') {
      throw new MetaApiError({
        message: 'Meta Graph API request timed out.',
        status: 504,
        code: 'TIMEOUT',
        rawMessage: 'Request timed out.',
      });
    }
    throw new MetaApiError({
      message: redactText(err instanceof Error ? err.message : 'Network error calling Meta API.'),
      status: 500,
      code: 'NETWORK_ERROR',
    });
  } finally {
    clearTimeout(timer);
  }
}

function appendProof(params: URLSearchParams, accessToken: string): void {
  const proof = computeAppSecretProof(accessToken, process.env['META_APP_SECRET']);
  if (proof) params.set('appsecret_proof', proof);
}

export function buildMetaOAuthUrl(params: {
  version: string;
  clientId: string;
  redirectUri: string;
  state: string;
}): string {
  const safeVersion = /^v\d+\.\d+$/.test(params.version) ? params.version : 'v27.0';
  const query = new URLSearchParams({
    client_id: params.clientId,
    redirect_uri: params.redirectUri,
    state: params.state,
    response_type: 'code',
    scope: REQUIRED_META_SCOPES.join(','),
  });
  return `https://www.facebook.com/${safeVersion}/dialog/oauth?${query.toString()}`;
}

export async function exchangeCodeForUserToken(params: {
  version: string;
  code: string;
  redirectUri: string;
}): Promise<{ accessToken: string; expiresIn: number | null }> {
  const appId = (process.env['META_APP_ID'] || '').trim();
  const appSecret = (process.env['META_APP_SECRET'] || '').trim();
  if (!appId || !appSecret) {
    throw new MetaApiError({
      message: 'META_APP_ID and META_APP_SECRET must be set on the server.',
      status: 500,
      code: 'MISSING_META_ENV',
    });
  }
  const query = new URLSearchParams({
    client_id: appId,
    redirect_uri: params.redirectUri,
    client_secret: appSecret,
    code: params.code,
  });
  const { data } = await fetchJsonWithTimeout<{ access_token: string; expires_in?: number }>(
    `${getGraphBase(params.version)}/oauth/access_token?${query.toString()}`,
  );
  if (!data.access_token) {
    throw new MetaApiError({
      message: 'Meta did not return an access token.',
      status: 400,
      code: 'NO_TOKEN',
    });
  }
  return { accessToken: data.access_token, expiresIn: data.expires_in ?? null };
}

export async function exchangeForLongLivedToken(params: {
  version: string;
  shortLivedToken: string;
}): Promise<{ accessToken: string; expiresIn: number | null }> {
  const appId = (process.env['META_APP_ID'] || '').trim();
  const appSecret = (process.env['META_APP_SECRET'] || '').trim();
  if (!appId || !appSecret) {
    return { accessToken: params.shortLivedToken, expiresIn: null };
  }
  const query = new URLSearchParams({
    grant_type: 'fb_exchange_token',
    client_id: appId,
    client_secret: appSecret,
    fb_exchange_token: params.shortLivedToken,
  });
  const { data } = await fetchJsonWithTimeout<{ access_token: string; expires_in?: number }>(
    `${getGraphBase(params.version)}/oauth/access_token?${query.toString()}`,
  );
  return {
    accessToken: data.access_token || params.shortLivedToken,
    expiresIn: data.expires_in ?? null,
  };
}

export interface TokenInspectionResult {
  isValid: boolean;
  type: string | null;
  appId: string | null;
  expiresAt: string | null;
  dataAccessExpiresAt: string | null;
  scopes: string[];
  granularPageIds: string[];
  checkedViaDebugToken: boolean;
}

export async function inspectToken(params: {
  version: string;
  inputToken: string;
}): Promise<TokenInspectionResult | null> {
  const appId = (process.env['META_APP_ID'] || '').trim();
  const appSecret = (process.env['META_APP_SECRET'] || '').trim();
  if (!appId || !appSecret) return null;

  const query = new URLSearchParams({
    input_token: params.inputToken,
    access_token: `${appId}|${appSecret}`,
  });
  const { data } = await fetchJsonWithTimeout<{
    data?: {
      is_valid?: boolean;
      type?: string;
      app_id?: string;
      expires_at?: number;
      data_access_expires_at?: number;
      scopes?: string[];
      granular_scopes?: Array<{ scope: string; target_ids?: string[] }>;
    };
  }>(`${getGraphBase(params.version)}/debug_token?${query.toString()}`);

  const info = data.data;
  if (!info) return null;

  const pageIds = new Set<string>();
  for (const g of info.granular_scopes || []) {
    for (const tid of g.target_ids || []) pageIds.add(tid);
  }

  return {
    isValid: Boolean(info.is_valid),
    type: info.type ?? null,
    appId: info.app_id ?? null,
    expiresAt:
      info.expires_at && info.expires_at > 0
        ? new Date(info.expires_at * 1000).toISOString()
        : null, // 0 means never expires for long-lived Page tokens
    dataAccessExpiresAt:
      info.data_access_expires_at && info.data_access_expires_at > 0
        ? new Date(info.data_access_expires_at * 1000).toISOString()
        : null,
    scopes: info.scopes ?? [],
    granularPageIds: Array.from(pageIds),
    checkedViaDebugToken: true,
  };
}

export interface DiscoveredMetaPage {
  id: string;
  name: string;
  category: string | null;
  link: string | null;
  picture_url: string | null;
  followers_count: number | null;
  fan_count: number | null;
  tasks: string[];
  access_token: string;
}

export async function discoverPages(params: {
  version: string;
  userToken: string;
}): Promise<DiscoveredMetaPage[]> {
  const query = new URLSearchParams({
    fields: 'id,name,category,access_token,tasks,link,fan_count,followers_count,picture{url}',
    limit: '50',
  });
  appendProof(query, params.userToken);

  const { data } = await fetchJsonWithTimeout<{
    data?: Array<{
      id: string;
      name: string;
      category?: string;
      link?: string;
      followers_count?: number;
      fan_count?: number;
      tasks?: string[];
      access_token?: string;
      picture?: { data?: { url?: string } };
    }>;
  }>(`${getGraphBase(params.version)}/me/accounts?${query.toString()}`, {
    headers: { Authorization: `Bearer ${params.userToken}` },
  });

  return (data.data || [])
    .filter((p) => Boolean(p.id && p.access_token))
    .map((p) => ({
      id: p.id,
      name: p.name,
      category: p.category ?? null,
      link: p.link ?? null,
      picture_url: p.picture?.data?.url ?? null,
      followers_count: typeof p.followers_count === 'number' ? p.followers_count : null,
      fan_count: typeof p.fan_count === 'number' ? p.fan_count : null,
      tasks: Array.isArray(p.tasks) ? p.tasks : [],
      access_token: p.access_token!,
    }));
}

export interface PageVerificationResult {
  pageId: string;
  pageName: string;
  category: string | null;
  link: string | null;
  pictureUrl: string | null;
  followersCount: number | null;
  fanCount: number | null;
  tasks: string[];
  scopes: string[];
  missingScopes: string[];
  expiresAt: string | null;
  tokenType: string | null;
  checkedViaDebugToken: boolean;
  verifiedAt: string;
}

export async function verifyPageToken(params: {
  version: string;
  pageToken: string;
  expectedPageId?: string | null;
}): Promise<PageVerificationResult> {
  const meQuery = new URLSearchParams({
    fields: 'id,name,category,link,fan_count,followers_count,picture{url}',
  });
  appendProof(meQuery, params.pageToken);

  const { data: page } = await fetchJsonWithTimeout<{
    id: string;
    name: string;
    category?: string;
    link?: string;
    followers_count?: number;
    fan_count?: number;
    picture?: { data?: { url?: string } };
  }>(`${getGraphBase(params.version)}/me?${meQuery.toString()}`, {
    headers: { Authorization: `Bearer ${params.pageToken}` },
  });

  if (!page.id) {
    throw new MetaApiError({
      message: 'Token did not resolve to a valid Facebook Page.',
      status: 400,
      code: 'INVALID_PAGE_TOKEN',
    });
  }
  if (params.expectedPageId && page.id !== params.expectedPageId) {
    throw new MetaApiError({
      message: `Token belongs to Page "${page.name}" (${page.id}), not expected Page ID ${params.expectedPageId}.`,
      status: 400,
      code: 'PAGE_ID_MISMATCH',
    });
  }

  let inspection: TokenInspectionResult | null = null;
  try {
    inspection = await inspectToken({ version: params.version, inputToken: params.pageToken });
  } catch {
    inspection = null;
  }

  let scopes = inspection?.scopes ?? [];
  if (scopes.length === 0) {
    try {
      const permQuery = new URLSearchParams();
      appendProof(permQuery, params.pageToken);
      const permUrl = permQuery.toString()
        ? `${getGraphBase(params.version)}/me/permissions?${permQuery.toString()}`
        : `${getGraphBase(params.version)}/me/permissions`;
      const { data: permData } = await fetchJsonWithTimeout<{
        data?: Array<{ permission: string; status: string }>;
      }>(permUrl, { headers: { Authorization: `Bearer ${params.pageToken}` } });
      scopes = (permData.data || [])
        .filter((p) => p.status === 'granted')
        .map((p) => p.permission);
    } catch {
      // Page tokens sometimes disallow /me/permissions directly; keep empty if debug_token also unavailable.
    }
  }

  if (inspection && !inspection.isValid) {
    throw new MetaApiError({
      message: 'Meta debug_token reports this token is no longer valid.',
      status: 401,
      code: 190,
    });
  }

  const missingScopes =
    scopes.length > 0
      ? REQUIRED_META_SCOPES.filter((req) => !scopes.includes(req))
      : [];

  return {
    pageId: page.id,
    pageName: page.name,
    category: page.category ?? null,
    link: page.link ?? null,
    pictureUrl: page.picture?.data?.url ?? null,
    followersCount: typeof page.followers_count === 'number' ? page.followers_count : null,
    fanCount: typeof page.fan_count === 'number' ? page.fan_count : null,
    tasks: [],
    scopes,
    missingScopes,
    expiresAt: inspection?.expiresAt ?? null,
    tokenType: inspection?.type ?? 'PAGE',
    checkedViaDebugToken: Boolean(inspection?.checkedViaDebugToken),
    verifiedAt: new Date().toISOString(),
  };
}

export async function publishFeedTextPost(params: {
  version: string;
  pageId: string;
  pageToken: string;
  message: string;
  scheduledUnix?: number | null;
}): Promise<{ postId: string; permalinkUrl: string | null; status: number }> {
  const body = new URLSearchParams({ message: params.message });
  if (params.scheduledUnix) {
    body.set('published', 'false');
    body.set('scheduled_publish_time', String(params.scheduledUnix));
  }
  appendProof(body, params.pageToken);

  const { data, status } = await fetchJsonWithTimeout<{ id: string }>(
    `${getGraphBase(params.version)}/${encodeURIComponent(params.pageId)}/feed`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.pageToken}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body,
    },
  );

  let permalinkUrl: string | null = null;
  if (data.id && !params.scheduledUnix) {
    try {
      const linkQuery = new URLSearchParams({ fields: 'permalink_url' });
      appendProof(linkQuery, params.pageToken);
      const { data: postData } = await fetchJsonWithTimeout<{ permalink_url?: string }>(
        `${getGraphBase(params.version)}/${encodeURIComponent(data.id)}?${linkQuery.toString()}`,
        { headers: { Authorization: `Bearer ${params.pageToken}` } },
      );
      permalinkUrl = postData.permalink_url ?? null;
    } catch {
      permalinkUrl = null;
    }
  }
  return { postId: data.id, permalinkUrl, status };
}

export async function publishPhotoPost(params: {
  version: string;
  pageId: string;
  pageToken: string;
  filePath?: string;
  buffer?: Buffer;
  mimeType: string;
  filename: string;
  caption: string;
  scheduledUnix?: number | null;
}): Promise<{ postId: string; photoId: string | null; permalinkUrl: string | null; status: number }> {
  const buffer = params.buffer ?? (params.filePath ? await fs.promises.readFile(params.filePath) : null);
  if (!buffer) {
    throw new MetaApiError({
      message: 'Photo buffer or file path is required.',
      status: 400,
      code: 'MISSING_MEDIA',
    });
  }
  const form = new FormData();
  form.append('caption', params.caption);
  form.append('source', new Blob([new Uint8Array(buffer)], { type: params.mimeType }), params.filename);
  if (params.scheduledUnix) {
    form.append('published', 'false');
    form.append('scheduled_publish_time', String(params.scheduledUnix));
  }
  const proof = computeAppSecretProof(params.pageToken, process.env['META_APP_SECRET']);
  if (proof) form.append('appsecret_proof', proof);

  const { data, status } = await fetchJsonWithTimeout<{ id?: string; post_id?: string }>(
    `${getGraphBase(params.version)}/${encodeURIComponent(params.pageId)}/photos`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${params.pageToken}` },
      body: form,
    },
    UPLOAD_TIMEOUT_MS,
  );

  const postId = data.post_id || data.id || '';
  let permalinkUrl: string | null = null;
  if (postId && !params.scheduledUnix) {
    try {
      const linkQuery = new URLSearchParams({ fields: 'permalink_url' });
      appendProof(linkQuery, params.pageToken);
      const { data: info } = await fetchJsonWithTimeout<{ permalink_url?: string }>(
        `${getGraphBase(params.version)}/${encodeURIComponent(postId)}?${linkQuery.toString()}`,
        { headers: { Authorization: `Bearer ${params.pageToken}` } },
      );
      permalinkUrl = info.permalink_url ?? null;
    } catch {
      permalinkUrl = null;
    }
  }
  return { postId, photoId: data.id ?? null, permalinkUrl, status };
}

export async function publishReelThreePhase(params: {
  version: string;
  pageId: string;
  pageToken: string;
  filePath?: string;
  buffer?: Buffer;
  fileSize: number;
  description: string;
  scheduledUnix?: number | null;
  onPhase?: (phase: string) => void;
}): Promise<{
  videoId: string;
  postId: string | null;
  permalinkUrl: string | null;
  uploadStatus: string;
}> {
  const base = getGraphBase(params.version);
  const encodedPageId = encodeURIComponent(params.pageId);

  // Phase 1: start upload session
  params.onPhase?.('start');
  const startBody = new URLSearchParams({ upload_phase: 'start' });
  appendProof(startBody, params.pageToken);
  const { data: startData } = await fetchJsonWithTimeout<{
    video_id?: string;
    upload_url?: string;
  }>(`${base}/${encodedPageId}/video_reels`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.pageToken}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: startBody,
  });

  if (!startData.video_id || !startData.upload_url) {
    throw new MetaApiError({
      message: 'Meta Reels start phase did not return video_id or upload_url.',
      status: 500,
      code: 'REEL_START_INCOMPLETE',
    });
  }

  // Phase 2: binary transfer to verified rupload.facebook.com URL
  params.onPhase?.('uploading_bytes');
  const safeUploadUrl = validateMetaUploadUrl(startData.upload_url);
  const videoBuffer = params.buffer ?? (params.filePath ? await fs.promises.readFile(params.filePath) : null);
  if (!videoBuffer) {
    throw new MetaApiError({
      message: 'Reel MP4 buffer or file path is required.',
      status: 400,
      code: 'MISSING_MEDIA',
    });
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPLOAD_TIMEOUT_MS);
  try {
    const uploadRes = await fetch(safeUploadUrl.toString(), {
      method: 'POST',
      headers: {
        Authorization: `OAuth ${params.pageToken}`,
        offset: '0',
        file_size: String(params.fileSize),
        'Content-Type': 'application/octet-stream',
      },
      body: new Uint8Array(videoBuffer),
      signal: controller.signal,
    });
    const uploadText = await uploadRes.text();
    let parsed: { success?: boolean; error?: { message?: string; code?: number } } = {};
    try {
      parsed = uploadText ? JSON.parse(uploadText) : {};
    } catch {
      parsed = {};
    }
    if (!uploadRes.ok || parsed.error || parsed.success === false) {
      throw new MetaApiError({
        message: parsed.error?.message || `Reel binary upload failed (HTTP ${uploadRes.status}).`,
        status: uploadRes.status,
        code: parsed.error?.code ?? `RUPLOAD_${uploadRes.status}`,
      });
    }
  } finally {
    clearTimeout(timer);
  }

  // Phase 3: finish & publish / schedule
  params.onPhase?.('finish');
  const finishPayload: Record<string, string | number> = {
    upload_phase: 'finish',
    video_id: startData.video_id,
    video_state: params.scheduledUnix ? 'SCHEDULED' : 'PUBLISHED',
    description: params.description,
  };
  if (params.scheduledUnix) {
    finishPayload['scheduled_publish_time'] = params.scheduledUnix;
  }
  const proof = computeAppSecretProof(params.pageToken, process.env['META_APP_SECRET']);
  if (proof) finishPayload['appsecret_proof'] = proof;

  const { data: finishData } = await fetchJsonWithTimeout<{
    success?: boolean;
    post_id?: string;
    message?: string;
  }>(`${base}/${encodedPageId}/video_reels`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.pageToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(finishPayload),
  });

  if (finishData.success === false) {
    throw new MetaApiError({
      message: finishData.message || 'Meta Reels finish phase returned success=false.',
      status: 400,
      code: 'REEL_FINISH_FAILED',
    });
  }

  params.onPhase?.('processing');
  const statusInfo = await checkReelStatus({
    version: params.version,
    videoId: startData.video_id,
    pageToken: params.pageToken,
  }).catch(() => ({ videoPhase: 'processing', permalinkUrl: null as string | null }));

  return {
    videoId: startData.video_id,
    postId: finishData.post_id ?? null,
    permalinkUrl: statusInfo.permalinkUrl,
    uploadStatus: statusInfo.videoPhase,
  };
}

export async function checkReelStatus(params: {
  version: string;
  videoId: string;
  pageToken: string;
}): Promise<{
  videoPhase: string;
  processingPhase: string | null;
  publishingPhase: string | null;
  permalinkUrl: string | null;
  published: boolean;
}> {
  const query = new URLSearchParams({ fields: 'status,permalink_url,published' });
  appendProof(query, params.pageToken);
  const { data } = await fetchJsonWithTimeout<{
    status?: {
      video_status?: string;
      processing_phase?: { status?: string };
      publishing_phase?: { status?: string; publish_status?: string };
    };
    permalink_url?: string;
    published?: boolean;
  }>(`${getGraphBase(params.version)}/${encodeURIComponent(params.videoId)}?${query.toString()}`, {
    headers: { Authorization: `Bearer ${params.pageToken}` },
  });

  const permalink = data.permalink_url
    ? data.permalink_url.startsWith('http')
      ? data.permalink_url
      : `https://www.facebook.com${data.permalink_url}`
    : null;

  return {
    videoPhase: data.status?.video_status ?? 'unknown',
    processingPhase: data.status?.processing_phase?.status ?? null,
    publishingPhase:
      data.status?.publishing_phase?.publish_status ??
      data.status?.publishing_phase?.status ??
      null,
    permalinkUrl: permalink,
    published: Boolean(data.published),
  };
}

export interface SyncedMetrics {
  views: number | null;
  reach: number | null;
  engagement: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  avgWatchMs: number | null;
  permalinkUrl: string | null;
  notes: string[];
}

export async function fetchPostMetricsFromMeta(params: {
  version: string;
  pageToken: string;
  mediaType: 'reel' | 'image' | 'text';
  metaPostId: string | null;
  metaVideoId: string | null;
}): Promise<SyncedMetrics> {
  const base = getGraphBase(params.version);
  const notes: string[] = [];
  let views: number | null = null;
  let reach: number | null = null;
  let likes: number | null = null;
  let comments: number | null = null;
  let shares: number | null = null;
  let avgWatchMs: number | null = null;
  let permalinkUrl: string | null = null;

  if (params.mediaType === 'reel' && params.metaVideoId) {
    const query = new URLSearchParams({
      metric: 'plays,total_plays,post_reach,average_watch_time_ms',
    });
    appendProof(query, params.pageToken);
    try {
      const { data } = await fetchJsonWithTimeout<{
        data?: Array<{ name: string; values?: Array<{ value?: number }> }>;
      }>(`${base}/${encodeURIComponent(params.metaVideoId)}/video_insights?${query.toString()}`, {
        headers: { Authorization: `Bearer ${params.pageToken}` },
      });
      for (const item of data.data || []) {
        const val = item.values?.[0]?.value;
        if (typeof val !== 'number') continue;
        if (item.name === 'plays' || item.name === 'total_plays') {
          if (views === null || item.name === 'total_plays') views = val;
        } else if (item.name === 'post_reach') {
          reach = val;
        } else if (item.name === 'average_watch_time_ms') {
          avgWatchMs = val;
        }
      }
    } catch (err) {
      notes.push(
        err instanceof MetaApiError
          ? `Reel insights unavailable (${err.code}): ${err.message}`
          : 'Reel insights unavailable.',
      );
    }

    try {
      const videoQuery = new URLSearchParams({
        fields: 'permalink_url,likes.summary(true),comments.summary(true)',
      });
      appendProof(videoQuery, params.pageToken);
      const { data } = await fetchJsonWithTimeout<{
        permalink_url?: string;
        likes?: { summary?: { total_count?: number } };
        comments?: { summary?: { total_count?: number } };
      }>(`${base}/${encodeURIComponent(params.metaVideoId)}?${videoQuery.toString()}`, {
        headers: { Authorization: `Bearer ${params.pageToken}` },
      });
      if (data.permalink_url) {
        permalinkUrl = data.permalink_url.startsWith('http')
          ? data.permalink_url
          : `https://www.facebook.com${data.permalink_url}`;
      }
      if (typeof data.likes?.summary?.total_count === 'number') likes = data.likes.summary.total_count;
      if (typeof data.comments?.summary?.total_count === 'number') comments = data.comments.summary.total_count;
    } catch {
      notes.push('Could not read Reel likes/comments summary.');
    }
  } else if (params.metaPostId) {
    try {
      const postQuery = new URLSearchParams({
        fields: 'permalink_url,shares,likes.summary(true),comments.summary(true)',
      });
      appendProof(postQuery, params.pageToken);
      const { data } = await fetchJsonWithTimeout<{
        permalink_url?: string;
        shares?: { count?: number };
        likes?: { summary?: { total_count?: number } };
        comments?: { summary?: { total_count?: number } };
      }>(`${base}/${encodeURIComponent(params.metaPostId)}?${postQuery.toString()}`, {
        headers: { Authorization: `Bearer ${params.pageToken}` },
      });
      permalinkUrl = data.permalink_url ?? null;
      if (typeof data.shares?.count === 'number') shares = data.shares.count;
      if (typeof data.likes?.summary?.total_count === 'number') likes = data.likes.summary.total_count;
      if (typeof data.comments?.summary?.total_count === 'number') comments = data.comments.summary.total_count;
    } catch (err) {
      notes.push(
        err instanceof MetaApiError
          ? `Post engagement unavailable (${err.code}): ${err.message}`
          : 'Post engagement unavailable.',
      );
    }

    try {
      const insightQuery = new URLSearchParams({
        metric: 'post_media_view,post_impressions_unique',
      });
      appendProof(insightQuery, params.pageToken);
      const { data } = await fetchJsonWithTimeout<{
        data?: Array<{ name: string; values?: Array<{ value?: number }> }>;
      }>(`${base}/${encodeURIComponent(params.metaPostId)}/insights?${insightQuery.toString()}`, {
        headers: { Authorization: `Bearer ${params.pageToken}` },
      });
      for (const item of data.data || []) {
        const val = item.values?.[0]?.value;
        if (typeof val !== 'number') continue;
        if (item.name === 'post_media_view') views = val;
        if (item.name === 'post_impressions_unique') reach = val;
      }
    } catch (err) {
      notes.push(
        err instanceof MetaApiError
          ? `Post insights unavailable (${err.code}): ${err.message}`
          : 'Post insights unavailable.',
      );
    }
  }

  const hasEngagementParts = likes !== null || comments !== null || shares !== null;
  const engagement = hasEngagementParts ? (likes ?? 0) + (comments ?? 0) + (shares ?? 0) : null;

  return {
    views,
    reach,
    engagement,
    likes,
    comments,
    shares,
    avgWatchMs,
    permalinkUrl,
    notes,
  };
}

export interface AppCredentialCheckResult {
  ok: boolean;
  apiVersion: string;
  appName: string | null;
  appLink: string | null;
  tokenType: string | null;
  checkedAt: string;
}

export async function verifyMetaAppCredentials(params: {
  version: string;
}): Promise<AppCredentialCheckResult> {
  const appId = (process.env['META_APP_ID'] || '').trim();
  const appSecret = (process.env['META_APP_SECRET'] || '').trim();
  if (!appId || !appSecret) {
    throw new MetaApiError({
      message: 'META_APP_ID and META_APP_SECRET must both be configured in Settings > Secrets.',
      status: 400,
      code: 'MISSING_META_ENV',
    });
  }

  const base = getGraphBase(params.version);
  const tokenQuery = new URLSearchParams({
    client_id: appId,
    client_secret: appSecret,
    grant_type: 'client_credentials',
  });
  const { data: tokenData } = await fetchJsonWithTimeout<{
    access_token?: string;
    token_type?: string;
  }>(`${base}/oauth/access_token?${tokenQuery.toString()}`);

  if (!tokenData.access_token) {
    throw new MetaApiError({
      message: 'Meta did not return an app access token for the provided credentials.',
      status: 400,
      code: 'APP_TOKEN_REJECTED',
    });
  }

  let appName: string | null = null;
  let appLink: string | null = null;
  try {
    const infoQuery = new URLSearchParams({
      fields: 'name,link',
      access_token: tokenData.access_token,
    });
    const { data: info } = await fetchJsonWithTimeout<{ name?: string; link?: string }>(
      `${base}/${encodeURIComponent(appId)}?${infoQuery.toString()}`,
    );
    appName = info.name ?? null;
    appLink = info.link ?? null;
  } catch {
    // Credential exchange succeeded even if app metadata lookup is restricted.
  }

  return {
    ok: true,
    apiVersion: params.version,
    appName,
    appLink,
    tokenType: tokenData.token_type ?? 'bearer',
    checkedAt: new Date().toISOString(),
  };
}

