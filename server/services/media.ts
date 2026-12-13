import { readBoundedBody } from '../security/publicHttps.js';
import { hmacSha256Hex, randomToken, timingSafeEqualStr } from '../security/crypto.js';
import type { EdgeEnv, MediaAssetRow, PlatformRepository, R2UploadedPartLike } from '../types.js';

export const ALLOWED_MEDIA_MIMES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'video/mp4',
  'video/webm',
  'video/quicktime',
  'application/pdf'
] as const;

const MIME_EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
  'application/pdf': 'pdf'
};

const ALLOWED_MIMES = new Set<string>(ALLOWED_MEDIA_MIMES);

export const MAX_D1_RAW_BYTES = 1_000_000;
export const MAX_D1_BASE64_CHARS = 1_400_000;
export const MAX_SINGLE_UPLOAD_BYTES = 10 * 1024 * 1024;
export const MAX_MULTIPART_FILE_BYTES = 1024 * 1024 * 1024; // 1 GB
export const MIN_MULTIPART_PART_BYTES = 5 * 1024 * 1024; // 5 MB (R2 minimum for non-final parts)
export const RECOMMENDED_MULTIPART_CHUNK_BYTES = 8 * 1024 * 1024; // 8 MB
export const MAX_MULTIPART_PART_BYTES = 16 * 1024 * 1024; // 16 MB per HTTP PUT chunk
export const MAX_MULTIPART_PARTS = 10_000;
const MULTIPART_TOKEN_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours
const VPS_REQUEST_TIMEOUT_MS = 60_000;

let ephemeralDevSecret: string | null = null;

export function resolveVpsMediaConfig(
  env?: EdgeEnv
): { baseUrl: string; secret: string } | null {
  const rawUrl = env?.MEDIA_SERVER_URL?.trim();
  const secret = env?.MEDIA_SERVER_SECRET?.trim();
  if (!rawUrl || !secret || secret.length < 24) return null;
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    const isLoopback = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopback)) {
      return null;
    }
    return { baseUrl: rawUrl.replace(/\/+$/, ''), secret };
  } catch {
    return null;
  }
}

export interface VpsMediaProbe {
  durationSec?: number | null;
  width?: number | null;
  height?: number | null;
  videoCodec?: string | null;
  pixFmt?: string | null;
  audioCodec?: string | null;
  bitrate?: number | null;
}

export interface VpsMediaMetadata {
  id: string;
  blogId?: number | null;
  userId?: number | null;
  filename?: string;
  mimeType?: string;
  ext?: string;
  sizeBytes?: number;
  hasThumbnail?: boolean;
  thumbnailPath?: string | null;
  thumbnailUrl?: string | null;
  transcoded?: boolean;
  processingStatus?: string;
  processingError?: string | null;
  originalCodec?: string | null;
  probe?: VpsMediaProbe | null;
  createdAt?: string;
  processedAt?: string | null;
}

export function extractVpsMediaIdFromUrl(url: string, env?: EdgeEnv): string | null {
  const vps = resolveVpsMediaConfig(env);
  if (!vps || !url) return null;
  const prefix = `${vps.baseUrl}/m/`;
  if (!url.startsWith(prefix)) return null;
  const rest = url.slice(prefix.length);
  const m = rest.match(/^(med_[a-zA-Z0-9_-]+)(?:\.[a-zA-Z0-9]+)?(?:\?.*)?$/);
  return m ? m[1] : null;
}

export function resolvePublicMediaUrl(
  row: Pick<MediaAssetRow, 'id' | 'r2Key'>,
  origin: string,
  env?: EdgeEnv
): string {
  if (row.r2Key.startsWith('vps:')) {
    const vps = resolveVpsMediaConfig(env);
    if (vps) {
      return `${vps.baseUrl}/m/${row.r2Key.slice(4)}`;
    }
  }
  return `${origin.replace(/\/+$/, '')}/api/v2/media/${row.id}`;
}

export async function getVpsMediaMetadata(
  env: EdgeEnv | undefined,
  id: string
): Promise<{ ok: true; data: VpsMediaMetadata } | { ok: false; status: number; error: string }> {
  const vps = resolveVpsMediaConfig(env);
  if (!vps) {
    return { ok: false, status: 501, error: 'Voution VPS media server is not configured.' };
  }
  try {
    const res = await fetchVps(
      `${vps.baseUrl}/internal/objects/${encodeURIComponent(id)}/meta`,
      {
        method: 'GET',
        headers: { 'X-Voutio-Media-Secret': vps.secret }
      },
      15_000
    );
    const json = (await res.json().catch(() => ({}))) as {
      data?: VpsMediaMetadata;
      error?: string;
    };
    if (!res.ok || !json.data) {
      return {
        ok: false,
        status: res.status >= 400 && res.status < 600 ? res.status : 502,
        error: json.error || `Failed to read media metadata (HTTP ${res.status}).`
      };
    }
    const meta = json.data;
    return {
      ok: true,
      data: {
        ...meta,
        thumbnailUrl: meta.hasThumbnail ? `${vps.baseUrl}/m/${encodeURIComponent(id)}/thumb.jpg` : null
      }
    };
  } catch {
    return { ok: false, status: 502, error: 'Unable to reach Voution VPS media server.' };
  }
}

export async function triggerVpsMediaProcess(
  env: EdgeEnv | undefined,
  id: string,
  opts?: { forceTranscode?: boolean; wait?: boolean }
): Promise<{ ok: true; status: number; data: VpsMediaMetadata | { ok: boolean; id: string; status: string } } | { ok: false; status: number; error: string }> {
  const vps = resolveVpsMediaConfig(env);
  if (!vps) {
    return { ok: false, status: 501, error: 'Voution VPS media server is not configured.' };
  }
  const wait = Boolean(opts?.wait);
  try {
    const res = await fetchVps(
      `${vps.baseUrl}/internal/objects/${encodeURIComponent(id)}/process`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Voutio-Media-Secret': vps.secret
        },
        body: JSON.stringify({
          forceTranscode: Boolean(opts?.forceTranscode),
          wait
        })
      },
      wait ? 180_000 : 15_000
    );
    const json = (await res.json().catch(() => ({}))) as {
      data?: VpsMediaMetadata;
      ok?: boolean;
      id?: string;
      status?: string;
      error?: string;
    };
    if (!res.ok) {
      return {
        ok: false,
        status: res.status >= 400 && res.status < 600 ? res.status : 502,
        error: json.error || `Media processing request failed (HTTP ${res.status}).`
      };
    }
    if (json.data) {
      return {
        ok: true,
        status: res.status,
        data: {
          ...json.data,
          thumbnailUrl: json.data.hasThumbnail
            ? `${vps.baseUrl}/m/${encodeURIComponent(id)}/thumb.jpg`
            : null
        }
      };
    }
    return {
      ok: true,
      status: res.status,
      data: { ok: true, id: json.id || id, status: json.status || 'queued' }
    };
  } catch {
    return { ok: false, status: 502, error: 'Unable to reach Voution VPS media server for processing.' };
  }
}

export async function uploadVpsVideoToYoutube(
  env: EdgeEnv | undefined,
  params: {
    mediaId: string;
    accessToken: string;
    title: string;
    description: string;
    privacyStatus: 'public' | 'unlisted' | 'private';
    isShort?: boolean;
    categoryId?: string;
    uploadKey?: string;
  }
): Promise<
  | {
      ok: true;
      data: {
        id: string;
        title: string;
        privacyStatus: string;
        isShort: boolean;
        sizeBytes: number;
        chunksUploaded: number;
      };
    }
  | { ok: false; status: number; error: string }
> {
  const vps = resolveVpsMediaConfig(env);
  if (!vps) {
    return { ok: false, status: 501, error: 'Voution VPS media server is not configured.' };
  }
  try {
    const res = await fetchVps(
      `${vps.baseUrl}/internal/youtube/upload`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Voutio-Media-Secret': vps.secret
        },
        body: JSON.stringify({
          mediaId: params.mediaId,
          accessToken: params.accessToken,
          title: params.title,
          description: params.description,
          privacyStatus: params.privacyStatus,
          isShort: Boolean(params.isShort),
          categoryId: params.categoryId || '22',
          uploadKey: params.uploadKey
        })
      },
      300_000
    );
    const json = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      data?: {
        id: string | null;
        title: string;
        privacyStatus: string;
        isShort: boolean;
        sizeBytes: number;
        chunksUploaded: number;
      };
      error?: string;
    };
    if (!res.ok || !json.data || typeof json.data.id !== 'string' || !json.data.id.trim()) {
      return {
        ok: false,
        status: res.status >= 400 && res.status < 600 ? res.status : 502,
        error: json.error || `VPS YouTube streaming upload failed (HTTP ${res.status}).`
      };
    }
    return { ok: true, data: { ...json.data, id: json.data.id } };
  } catch (err) {
    return {
      ok: false,
      status: 502,
      error: err instanceof Error ? `VPS YouTube upload failed: ${err.message}` : 'VPS YouTube upload failed.'
    };
  }
}

async function fetchVps(url: string, init: RequestInit, timeoutMs = VPS_REQUEST_TIMEOUT_MS): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function resolveMultipartSigningSecret(
  env?: EdgeEnv,
  backend: 'r2' | 'vps' = 'r2'
): string | null {
  if (backend === 'vps') {
    const uploadSecret = env?.MEDIA_UPLOAD_TOKEN_SECRET?.trim();
    if (uploadSecret && uploadSecret.length >= 24) return uploadSecret;
    const vps = resolveVpsMediaConfig(env);
    return vps ? vps.secret : null;
  }
  const configured = env?.APP_ENCRYPTION_KEY?.trim();
  if (configured && configured.length >= 16) return configured;
  if (env?.DB && env.ALLOW_EPHEMERAL_MEMORY_FALLBACK !== 'true') {
    return null;
  }
  if (!ephemeralDevSecret) {
    ephemeralDevSecret = randomToken('mpsec', 24);
  }
  return ephemeralDevSecret;
}

function bytesToBase64Url(str: string): string {
  const utf8 = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < utf8.length; i += 1) bin += String.fromCharCode(utf8[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToString(b64u: string): string | null {
  try {
    const padded = b64u.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64u.length + 3) % 4);
    const bin = atob(padded);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(out);
  } catch {
    return null;
  }
}

export type BinaryHttpPayload = {
  __binaryResponse: true;
  contentType: string;
  cacheControl: string;
  totalSize?: number;
  rangeStart?: number;
  rangeEnd?: number;
  isPartial?: boolean;
} & ({ bytes: Uint8Array; stream?: never } | {
  stream: ReadableStream<Uint8Array>;
  contentLength: number;
  bytes?: never;
});

export interface MediaCapabilitiesSummary {
  backend: 'r2' | 'vps' | 'database';
  r2Bound: boolean;
  vpsBound: boolean;
  multipartSupported: boolean;
  directUploadBaseUrl: string | null;
  maxSingleUploadBytes: number;
  maxMultipartFileBytes: number;
  minMultipartPartBytes: number;
  recommendedChunkBytes: number;
  allowedMimeTypes: string[];
}

export interface MultipartSessionClaims {
  id: string;
  uploadId: string;
  r2Key: string;
  userId: number;
  blogId: number;
  filename: string;
  mimeType: string;
  totalBytes: number;
  exp: number;
  backend?: 'r2' | 'vps';
}

export function getMediaCapabilities(env?: EdgeEnv): MediaCapabilitiesSummary {
  const bucket = env?.MEDIA_BUCKET;
  const r2Bound = Boolean(bucket);
  const r2Multipart = Boolean(
    bucket &&
      typeof bucket.createMultipartUpload === 'function' &&
      typeof bucket.resumeMultipartUpload === 'function'
  );
  const vps = resolveVpsMediaConfig(env);
  const vpsBound = Boolean(vps);
  const backend: 'r2' | 'vps' | 'database' = r2Bound ? 'r2' : vpsBound ? 'vps' : 'database';
  return {
    backend,
    r2Bound,
    vpsBound,
    multipartSupported: r2Multipart || vpsBound,
    directUploadBaseUrl: !r2Bound && vps ? vps.baseUrl : null,
    maxSingleUploadBytes: r2Bound || vpsBound ? MAX_SINGLE_UPLOAD_BYTES : MAX_D1_RAW_BYTES,
    maxMultipartFileBytes: MAX_MULTIPART_FILE_BYTES,
    minMultipartPartBytes: r2Multipart ? MIN_MULTIPART_PART_BYTES : 1,
    recommendedChunkBytes: RECOMMENDED_MULTIPART_CHUNK_BYTES,
    allowedMimeTypes: [...ALLOWED_MEDIA_MIMES]
  };
}

export function isBinaryHttpPayload(val: unknown): val is BinaryHttpPayload {
  return Boolean(val && typeof val === 'object' && (val as BinaryHttpPayload).__binaryResponse === true);
}

export function inferPlannerMediaType(mimeType: string): 'IMAGE' | 'VIDEO' | 'DOCUMENT' {
  const mime = mimeType.trim().toLowerCase();
  if (mime.startsWith('video/')) return 'VIDEO';
  if (mime === 'application/pdf') return 'DOCUMENT';
  return 'IMAGE';
}

function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.includes(',') ? b64.slice(b64.indexOf(',') + 1) : b64;
  const bin = atob(clean.trim());
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export function matchesMediaMagicBytes(mime: string, bytes: Uint8Array): boolean {
  if (bytes.byteLength < 4) return false;
  switch (mime) {
    case 'image/png':
      return (
        bytes.byteLength >= 8 &&
        bytes[0] === 0x89 &&
        bytes[1] === 0x50 &&
        bytes[2] === 0x4e &&
        bytes[3] === 0x47 &&
        bytes[4] === 0x0d &&
        bytes[5] === 0x0a &&
        bytes[6] === 0x1a &&
        bytes[7] === 0x0a
      );
    case 'image/jpeg':
      return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    case 'image/gif':
      return (
        bytes.byteLength >= 6 &&
        bytes[0] === 0x47 &&
        bytes[1] === 0x49 &&
        bytes[2] === 0x46 &&
        bytes[3] === 0x38 &&
        (bytes[4] === 0x37 || bytes[4] === 0x39) &&
        bytes[5] === 0x61
      );
    case 'image/webp':
      return (
        bytes.byteLength >= 12 &&
        bytes[0] === 0x52 &&
        bytes[1] === 0x49 &&
        bytes[2] === 0x46 &&
        bytes[3] === 0x46 &&
        bytes[8] === 0x57 &&
        bytes[9] === 0x45 &&
        bytes[10] === 0x42 &&
        bytes[11] === 0x50
      );
    case 'video/mp4':
      return (
        bytes.byteLength >= 8 &&
        bytes[4] === 0x66 &&
        bytes[5] === 0x74 &&
        bytes[6] === 0x79 &&
        bytes[7] === 0x70
      );
    case 'video/quicktime': {
      if (bytes.byteLength < 8) return false;
      const box = String.fromCharCode(bytes[4], bytes[5], bytes[6], bytes[7]);
      return box === 'ftyp' || box === 'moov' || box === 'wide' || box === 'free' || box === 'mdat';
    }
    case 'video/webm':
      return (
        bytes[0] === 0x1a &&
        bytes[1] === 0x45 &&
        bytes[2] === 0xdf &&
        bytes[3] === 0xa3
      );
    case 'application/pdf':
      return (
        bytes.byteLength >= 5 &&
        bytes[0] === 0x25 &&
        bytes[1] === 0x50 &&
        bytes[2] === 0x44 &&
        bytes[3] === 0x46 &&
        bytes[4] === 0x2d
      );
    default:
      return false;
  }
}

export function parseHttpByteRange(
  header: string | undefined,
  totalSize: number
): { start: number; end: number; length: number } | 'none' | 'invalid' {
  if (!header || !header.trim()) return 'none';
  const trimmed = header.trim();
  if (!trimmed.toLowerCase().startsWith('bytes=')) return 'invalid';
  const spec = trimmed.slice(6).trim();
  if (!spec || spec.includes(',')) return 'invalid';
  const dash = spec.indexOf('-');
  if (dash < 0 || totalSize <= 0) return 'invalid';
  const startStr = spec.slice(0, dash).trim();
  const endStr = spec.slice(dash + 1).trim();

  if (startStr === '' && endStr === '') return 'invalid';

  let start: number;
  let end: number;
  if (startStr === '') {
    const suffix = Number(endStr);
    if (!Number.isInteger(suffix) || suffix <= 0) return 'invalid';
    start = Math.max(0, totalSize - suffix);
    end = totalSize - 1;
  } else {
    start = Number(startStr);
    if (!Number.isInteger(start) || start < 0 || start >= totalSize) return 'invalid';
    if (endStr === '') {
      end = totalSize - 1;
    } else {
      end = Number(endStr);
      if (!Number.isInteger(end) || end < start) return 'invalid';
      end = Math.min(end, totalSize - 1);
    }
  }
  return { start, end, length: end - start + 1 };
}

export async function signMultipartUploadToken(
  claims: MultipartSessionClaims,
  env?: EdgeEnv
): Promise<string | null> {
  const secret = resolveMultipartSigningSecret(env, claims.backend === 'vps' ? 'vps' : 'r2');
  if (!secret) return null;
  const payloadB64 = bytesToBase64Url(JSON.stringify(claims));
  const sig = await hmacSha256Hex(secret, `voutio-r2-mp:${payloadB64}`);
  return `${payloadB64}.${sig}`;
}

export async function verifyMultipartUploadToken(
  token: string | undefined,
  expectedUploadId: string,
  env?: EdgeEnv
): Promise<MultipartSessionClaims | null> {
  if (!token || typeof token !== 'string') return null;
  const dot = token.indexOf('.');
  if (dot <= 0 || dot >= token.length - 1) return null;
  const payloadB64 = token.slice(0, dot);
  const providedSig = token.slice(dot + 1);

  const decoded = base64UrlToString(payloadB64);
  if (!decoded) return null;
  let parsed: MultipartSessionClaims;
  try {
    parsed = JSON.parse(decoded) as MultipartSessionClaims;
  } catch {
    return null;
  }

  const targetBackend: 'r2' | 'vps' = parsed?.backend === 'vps' ? 'vps' : 'r2';
  const secret = resolveMultipartSigningSecret(env, targetBackend);
  if (!secret) return null;
  const expectedSig = await hmacSha256Hex(secret, `voutio-r2-mp:${payloadB64}`);
  if (!timingSafeEqualStr(providedSig, expectedSig)) return null;

  const validKey =
    typeof parsed.r2Key === 'string' &&
    (targetBackend === 'vps'
      ? parsed.r2Key.startsWith('vps:med_')
      : parsed.r2Key.startsWith(`brands/${parsed.blogId}/`));

  if (
    !parsed ||
    typeof parsed.id !== 'string' ||
    parsed.uploadId !== expectedUploadId ||
    !validKey ||
    typeof parsed.exp !== 'number' ||
    Date.now() > parsed.exp
  ) {
    return null;
  }
  return parsed;
}

export async function initMultipartMediaUpload(params: {
  repo: PlatformRepository;
  env?: EdgeEnv;
  userId: number;
  blogId: number;
  filename: string;
  mimeType: string;
  totalBytes: number;
}): Promise<
  | {
      id: string;
      uploadId: string;
      uploadToken: string;
      backend: 'r2' | 'vps';
      directUploadBaseUrl: string | null;
      mimeType: string;
      mediaType: 'IMAGE' | 'VIDEO' | 'DOCUMENT';
      totalBytes: number;
      chunkSizeBytes: number;
      minPartBytes: number;
      expiresAt: string;
    }
  | { status: number; code: string; error: string }
> {
  const bucket = params.env?.MEDIA_BUCKET;
  const hasR2 = Boolean(bucket && typeof bucket.createMultipartUpload === 'function');
  const vps = hasR2 ? null : resolveVpsMediaConfig(params.env);

  if (!hasR2 && !vps) {
    return {
      status: 501,
      code: 'R2_NOT_CONFIGURED',
      error:
        'Large multipart media storage is not configured yet. Bind Cloudflare R2 (MEDIA_BUCKET) or configure Voution VPS media server (MEDIA_SERVER_URL + MEDIA_SERVER_SECRET) for uploads up to 1 GB. Assets <= 1 MB continue using single-shot D1 upload.'
    };
  }

  const mime = String(params.mimeType || '').trim().toLowerCase();
  if (!ALLOWED_MIMES.has(mime)) {
    return {
      status: 400,
      code: 'UNSUPPORTED_MIME',
      error: `Unsupported media type "${mime}". Allowed: PNG, JPEG, WEBP, GIF, MP4, WEBM, MOV (video/quicktime), PDF.`
    };
  }

  const totalBytes = Number(params.totalBytes);
  if (!Number.isSafeInteger(totalBytes) || totalBytes <= 0) {
    return { status: 400, code: 'INVALID_SIZE', error: 'totalBytes must be a positive integer.' };
  }
  if (totalBytes > MAX_MULTIPART_FILE_BYTES) {
    return {
      status: 413,
      code: 'FILE_TOO_LARGE',
      error: 'File exceeds the 1 GB multipart upload limit.'
    };
  }

  const id = randomToken('med', 10);
  const safeName = (params.filename || 'upload').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80);
  const ext = MIME_EXTENSIONS[mime] || 'bin';
  const exp = Date.now() + MULTIPART_TOKEN_TTL_MS;
  if (!await params.repo.reserveMediaBytes(id, params.userId, totalBytes, exp)) {
    return { status: 413, code: 'MEDIA_QUOTA', error: 'Account media quota exceeded (5 GiB including active uploads).' };
  }

  const releaseHold = () => params.repo.releaseMediaHold(id).catch(() => {});

  if (vps) {
    const uploadId = randomToken('vmp', 12);
    let initResp: Response;
    try {
      initResp = await fetchVps(
        `${vps.baseUrl}/internal/multipart/init`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Voutio-Media-Secret': vps.secret
          },
          body: JSON.stringify({
            id,
            uploadId,
            blogId: params.blogId,
            userId: params.userId,
            filename: safeName,
            mimeType: mime,
            totalBytes: Math.floor(totalBytes)
          })
        },
        15_000
      );
    } catch {
      await releaseHold();
      return {
        status: 502,
        code: 'MEDIA_SERVER_UNREACHABLE',
        error: `Unable to reach Voution media server (${vps.baseUrl}). Verify DNS and Caddy HTTPS status.`
      };
    }
    if (!initResp.ok) {
      await releaseHold();
      const errJson = (await initResp.json().catch(() => ({}))) as { error?: string };
      return {
        status: initResp.status >= 400 && initResp.status < 600 ? initResp.status : 502,
        code: initResp.status === 507 ? 'STORAGE_FULL' : 'MEDIA_INIT_FAILED',
        error: errJson.error || `Media server rejected multipart init (HTTP ${initResp.status}).`
      };
    }

    const r2Key = `vps:${id}.${ext}`;
    const uploadToken = await signMultipartUploadToken(
      {
        id,
        uploadId,
        r2Key,
        userId: params.userId,
        blogId: params.blogId,
        filename: safeName,
        mimeType: mime,
        totalBytes: Math.floor(totalBytes),
        exp,
        backend: 'vps'
      },
      params.env
    );
    if (!uploadToken) {
      await releaseHold();
      return { status: 503, code: 'MEDIA_SECRET_REQUIRED', error: 'MEDIA_SERVER_SECRET is invalid.' };
    }
    return {
      id,
      uploadId,
      uploadToken,
      backend: 'vps',
      directUploadBaseUrl: vps.baseUrl,
      mimeType: mime,
      mediaType: inferPlannerMediaType(mime),
      totalBytes: Math.floor(totalBytes),
      chunkSizeBytes: RECOMMENDED_MULTIPART_CHUNK_BYTES,
      minPartBytes: 1,
      expiresAt: new Date(exp).toISOString()
    };
  }

  const r2Key = `brands/${params.blogId}/${id}-${safeName}`;
  const mp = await bucket!
    .createMultipartUpload!(r2Key, {
      httpMetadata: { contentType: mime }
    })
    .catch(async (err) => {
      await releaseHold();
      throw err;
    });

  const uploadToken = await signMultipartUploadToken(
    {
      id,
      uploadId: mp.uploadId,
      r2Key,
      userId: params.userId,
      blogId: params.blogId,
      filename: safeName,
      mimeType: mime,
      totalBytes: Math.floor(totalBytes),
      exp,
      backend: 'r2'
    },
    params.env
  );
  if (!uploadToken) {
    await mp.abort().catch(() => {});
    await releaseHold();
    return {
      status: 503,
      code: 'ENCRYPTION_KEY_REQUIRED',
      error: 'APP_ENCRYPTION_KEY must be configured before initiating production multipart uploads.'
    };
  }

  return {
    id,
    uploadId: mp.uploadId,
    uploadToken,
    backend: 'r2',
    directUploadBaseUrl: null,
    mimeType: mime,
    mediaType: inferPlannerMediaType(mime),
    totalBytes: Math.floor(totalBytes),
    chunkSizeBytes: RECOMMENDED_MULTIPART_CHUNK_BYTES,
    minPartBytes: MIN_MULTIPART_PART_BYTES,
    expiresAt: new Date(exp).toISOString()
  };
}

export async function uploadMultipartMediaPart(params: {
  env?: EdgeEnv;
  claims: MultipartSessionClaims;
  uploadToken?: string;
  partNumber: number;
  bytes: Uint8Array;
}): Promise<{ partNumber: number; etag: string; sizeBytes: number } | { status: number; error: string }> {
  if (!Number.isInteger(params.partNumber) || params.partNumber < 1 || params.partNumber > MAX_MULTIPART_PARTS) {
    return { status: 400, error: `partNumber must be an integer between 1 and ${MAX_MULTIPART_PARTS}.` };
  }
  if (!params.bytes || params.bytes.byteLength === 0) {
    return { status: 400, error: 'Uploaded chunk is empty.' };
  }
  if (params.bytes.byteLength > MAX_MULTIPART_PART_BYTES) {
    return { status: 413, error: 'Single multipart chunk exceeds 16 MB limit.' };
  }
  const remaining = params.claims.totalBytes - (params.partNumber - 1) * RECOMMENDED_MULTIPART_CHUNK_BYTES;
  if (params.bytes.byteLength !== Math.min(remaining, RECOMMENDED_MULTIPART_CHUNK_BYTES)) {
    return { status: 400, error: 'Part size does not match signed upload size.' };
  }
  if (params.partNumber === 1 && !matchesMediaMagicBytes(params.claims.mimeType, params.bytes)) {
    return {
      status: 400,
      error: `Uploaded file binary signature does not match declared media type "${params.claims.mimeType}".`
    };
  }

  if (params.claims.backend === 'vps') {
    const vps = resolveVpsMediaConfig(params.env);
    if (!vps) return { status: 501, error: 'Voution VPS media server is not configured.' };
    const token =
      params.uploadToken || (await signMultipartUploadToken(params.claims, params.env)) || '';
    let res: Response;
    try {
      res = await fetchVps(
        `${vps.baseUrl}/multipart/${encodeURIComponent(params.claims.uploadId)}/part/${params.partNumber}`,
        {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/octet-stream',
            'X-Upload-Token': token
          },
          body: params.bytes as BodyInit
        }
      );
    } catch {
      return { status: 502, error: 'Failed to forward multipart chunk to Voution media server.' };
    }
    const json = (await res.json().catch(() => ({}))) as {
      data?: { partNumber: number; etag: string; sizeBytes: number };
      error?: string;
    };
    if (!res.ok || !json.data?.etag) {
      return {
        status: res.status >= 400 && res.status < 600 ? res.status : 502,
        error: json.error || `Media server rejected part ${params.partNumber} (HTTP ${res.status}).`
      };
    }
    return json.data;
  }

  const bucket = params.env?.MEDIA_BUCKET;
  if (!bucket || typeof bucket.resumeMultipartUpload !== 'function') {
    return { status: 501, error: 'Cloudflare R2 (MEDIA_BUCKET) is not configured.' };
  }
  const mp = bucket.resumeMultipartUpload(params.claims.r2Key, params.claims.uploadId);
  const uploaded = await mp.uploadPart(params.partNumber, params.bytes);
  return {
    partNumber: uploaded.partNumber,
    etag: uploaded.etag,
    sizeBytes: params.bytes.byteLength
  };
}

export async function completeMultipartMediaUpload(params: {
  repo: PlatformRepository;
  env?: EdgeEnv;
  claims: MultipartSessionClaims;
  parts: R2UploadedPartLike[];
  origin: string;
}): Promise<
  | {
      id: string;
      url: string;
      mimeType: string;
      mediaType: 'IMAGE' | 'VIDEO' | 'DOCUMENT';
      sizeBytes: number;
      storage: 'r2' | 'vps';
      thumbnailUrl?: string;
      transcoded?: boolean;
      processingStatus?: string;
    }
  | { status: number; error: string }
> {
  if (!Array.isArray(params.parts) || params.parts.length === 0 || params.parts.length > MAX_MULTIPART_PARTS) {
    return { status: 400, error: 'At least one uploaded part is required to complete multipart upload.' };
  }

  const normalized: R2UploadedPartLike[] = [];
  const seen = new Set<number>();
  for (const p of params.parts) {
    const num = Number(p?.partNumber);
    const etag = typeof p?.etag === 'string' ? p.etag.trim() : '';
    if (!Number.isInteger(num) || num < 1 || num > MAX_MULTIPART_PARTS || !etag || seen.has(num)) {
      return { status: 400, error: 'Invalid or duplicate multipart partNumber/etag list.' };
    }
    seen.add(num);
    normalized.push({ partNumber: num, etag });
  }
  normalized.sort((a, b) => a.partNumber - b.partNumber);
  if (normalized.length !== Math.ceil(params.claims.totalBytes / RECOMMENDED_MULTIPART_CHUNK_BYTES) ||
      normalized.some((part, index) => part.partNumber !== index + 1)) {
    return { status: 400, error: 'All consecutive parts starting with part 1 are required.' };
  }

  if (params.claims.backend === 'vps') {
    const vps = resolveVpsMediaConfig(params.env);
    if (!vps) return { status: 501, error: 'Voution VPS media server is not configured.' };
    let res: Response;
    try {
      res = await fetchVps(
        `${vps.baseUrl}/internal/multipart/${encodeURIComponent(params.claims.uploadId)}/complete`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Voutio-Media-Secret': vps.secret
          },
          body: JSON.stringify({
            id: params.claims.id,
            blogId: params.claims.blogId,
            userId: params.claims.userId,
            filename: params.claims.filename,
            mimeType: params.claims.mimeType,
            totalBytes: params.claims.totalBytes,
            parts: normalized
          })
        },
        120_000
      );
    } catch {
      return { status: 502, error: 'Failed to finalize multipart upload on Voution media server.' };
    }
    const json = (await res.json().catch(() => ({}))) as {
      data?: {
        sizeBytes?: number;
        ext?: string;
        hasThumbnail?: boolean;
        transcoded?: boolean;
        processingStatus?: string;
      };
      error?: string;
    };
    if (!res.ok) {
      return {
        status: res.status >= 400 && res.status < 600 ? res.status : 502,
        error: json.error || `Media server failed to assemble upload (HTTP ${res.status}).`
      };
    }
    const finalSize = Number(json.data?.sizeBytes) || params.claims.totalBytes;
    const ext = json.data?.ext || MIME_EXTENSIONS[params.claims.mimeType] || 'bin';
    const r2Key = `vps:${params.claims.id}.${ext}`;

    await params.repo.saveMediaAsset({
      id: params.claims.id,
      userId: params.claims.userId,
      blogId: params.claims.blogId,
      r2Key,
      mimeType: params.claims.mimeType,
      sizeBytes: finalSize,
      filename: params.claims.filename,
      dataBase64: null,
      createdAt: new Date().toISOString()
    });

    return {
      id: params.claims.id,
      url: `${vps.baseUrl}/m/${params.claims.id}.${ext}`,
      mimeType: params.claims.mimeType,
      mediaType: inferPlannerMediaType(params.claims.mimeType),
      sizeBytes: finalSize,
      storage: 'vps',
      thumbnailUrl: json.data?.hasThumbnail
        ? `${vps.baseUrl}/m/${encodeURIComponent(params.claims.id)}/thumb.jpg`
        : undefined,
      transcoded: Boolean(json.data?.transcoded),
      processingStatus: json.data?.processingStatus
    };
  }

  const bucket = params.env?.MEDIA_BUCKET;
  if (!bucket || typeof bucket.resumeMultipartUpload !== 'function') {
    return { status: 501, error: 'Cloudflare R2 (MEDIA_BUCKET) is not configured.' };
  }
  const mp = bucket.resumeMultipartUpload(params.claims.r2Key, params.claims.uploadId);
  await mp.complete(normalized);
  const probe = await bucket.get(params.claims.r2Key, { range: { offset: 0, length: Math.min(32, params.claims.totalBytes) } });
  const head = probe?.body ? await readBoundedBody(new Response(probe.body), 32).catch(() => null) : null;
  if (!head || probe?.size !== params.claims.totalBytes || !matchesMediaMagicBytes(params.claims.mimeType, head)) {
    await bucket.delete(params.claims.r2Key);
    return { status: 400, error: 'Completed media size or signature mismatch.' };
  }

  await params.repo.saveMediaAsset({
    id: params.claims.id,
    userId: params.claims.userId,
    blogId: params.claims.blogId,
    r2Key: params.claims.r2Key,
    mimeType: params.claims.mimeType,
    sizeBytes: params.claims.totalBytes,
    filename: params.claims.filename,
    dataBase64: null,
    createdAt: new Date().toISOString()
  });

  const baseOrigin = params.origin.replace(/\/+$/, '');
  return {
    id: params.claims.id,
    url: `${baseOrigin}/api/v2/media/${params.claims.id}`,
    mimeType: params.claims.mimeType,
    mediaType: inferPlannerMediaType(params.claims.mimeType),
    sizeBytes: params.claims.totalBytes,
    storage: 'r2'
  };
}

export async function abortMultipartMediaUpload(params: {
  repo?: PlatformRepository;
  env?: EdgeEnv;
  claims: MultipartSessionClaims;
}): Promise<{ ok: true } | { status: number; error: string }> {
  if (params.claims.backend === 'vps') {
    const vps = resolveVpsMediaConfig(params.env);
    if (!vps) return { status: 501, error: 'Voution VPS media server is not configured.' };
    await fetchVps(
      `${vps.baseUrl}/internal/multipart/${encodeURIComponent(params.claims.uploadId)}`,
      {
        method: 'DELETE',
        headers: { 'X-Voutio-Media-Secret': vps.secret }
      },
      10_000
    ).catch(() => {});
    await params.repo?.releaseMediaHold(params.claims.id).catch(() => {});
    return { ok: true };
  }

  const bucket = params.env?.MEDIA_BUCKET;
  if (!bucket || typeof bucket.resumeMultipartUpload !== 'function') {
    return { status: 501, error: 'Cloudflare R2 (MEDIA_BUCKET) is not configured.' };
  }
  const mp = bucket.resumeMultipartUpload(params.claims.r2Key, params.claims.uploadId);
  await mp.abort();
  await params.repo?.releaseMediaHold(params.claims.id).catch(() => {});
  return { ok: true };
}

export async function uploadMediaObject(params: {
  repo: PlatformRepository;
  env?: EdgeEnv;
  userId: number;
  blogId: number;
  filename: string;
  mimeType: string;
  dataBase64: string;
  origin: string;
}): Promise<
  | {
      id: string;
      url: string;
      mimeType: string;
      mediaType: 'IMAGE' | 'VIDEO' | 'DOCUMENT';
      sizeBytes: number;
      storage: 'r2' | 'vps' | 'database';
      thumbnailUrl?: string;
      transcoded?: boolean;
      processingStatus?: string;
    }
  | { error: string }
> {
  const mime = params.mimeType.trim().toLowerCase();
  if (!ALLOWED_MIMES.has(mime)) {
    return {
      error: `Unsupported media type "${mime}". Allowed: PNG, JPEG, WEBP, GIF, MP4, WEBM, MOV, PDF.`
    };
  }

  let bytes: Uint8Array;
  try {
    bytes = base64ToBytes(params.dataBase64);
  } catch {
    return { error: 'Invalid base64 media payload.' };
  }

  if (bytes.byteLength === 0) {
    return { error: 'Uploaded file is empty.' };
  }
  if (!matchesMediaMagicBytes(mime, bytes)) {
    return {
      error: `Uploaded file binary signature does not match declared media type "${mime}".`
    };
  }
  if (bytes.byteLength > MAX_SINGLE_UPLOAD_BYTES) {
    return {
      error: 'File exceeds 10 MB single-shot upload limit. Use multipart upload for files up to 1 GB.'
    };
  }

  const cleanB64 = params.dataBase64.includes(',')
    ? params.dataBase64.slice(params.dataBase64.indexOf(',') + 1).trim()
    : params.dataBase64.trim();

  const hasR2 = Boolean(params.env?.MEDIA_BUCKET);
  const vps = hasR2 ? null : resolveVpsMediaConfig(params.env);
  const fitsD1 = bytes.byteLength <= MAX_D1_RAW_BYTES && cleanB64.length <= MAX_D1_BASE64_CHARS;

  if (!hasR2 && !vps && !fitsD1) {
    return {
      error:
        'Files larger than 1 MB (1.4 MB base64-encoded) require Cloudflare R2 (MEDIA_BUCKET) or the Voution VPS media server to stay safely within D1 row size limits. Smaller images and PDFs work immediately.'
    };
  }

  const id = randomToken('med', 10);
  const safeName = (params.filename || 'upload').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80);
  const ext = MIME_EXTENSIONS[mime] || 'bin';

  if (vps) {
    try {
      const putRes = await fetchVps(
        `${vps.baseUrl}/internal/objects/${encodeURIComponent(id)}`,
        {
          method: 'PUT',
          headers: {
            'Content-Type': mime,
            'X-Voutio-Media-Secret': vps.secret,
            'X-Media-Filename': safeName,
            'X-Media-Blog-Id': String(params.blogId),
            'X-Media-User-Id': String(params.userId)
          },
          body: bytes as BodyInit
        },
        30_000
      );
      if (putRes.ok) {
        const putJson = (await putRes.json().catch(() => ({}))) as {
          data?: { hasThumbnail?: boolean; transcoded?: boolean; processingStatus?: string };
        };
        const r2Key = `vps:${id}.${ext}`;
        await params.repo.saveMediaAsset({
          id,
          userId: params.userId,
          blogId: params.blogId,
          r2Key,
          mimeType: mime,
          sizeBytes: bytes.byteLength,
          filename: safeName,
          dataBase64: null,
          createdAt: new Date().toISOString()
        });
        return {
          id,
          url: `${vps.baseUrl}/m/${id}.${ext}`,
          mimeType: mime,
          mediaType: inferPlannerMediaType(mime),
          sizeBytes: bytes.byteLength,
          storage: 'vps',
          thumbnailUrl: putJson.data?.hasThumbnail
            ? `${vps.baseUrl}/m/${encodeURIComponent(id)}/thumb.jpg`
            : undefined,
          transcoded: Boolean(putJson.data?.transcoded),
          processingStatus: putJson.data?.processingStatus
        };
      }
      const errJson = (await putRes.json().catch(() => ({}))) as { error?: string };
      return {
        error: errJson.error || `Voution media server rejected upload (HTTP ${putRes.status}).`
      };
    } catch {
      if (!fitsD1) {
        return {
          error: `Unable to reach Voution media server (${vps.baseUrl}) for file > 1 MB. Verify DNS A record and HTTPS.`
        };
      }
      // Graceful fallback to D1 for <= 1 MB assets when media server DNS is not yet active
    }
  }

  const r2Key = `brands/${params.blogId}/${id}-${safeName}`;
  if (params.env?.MEDIA_BUCKET) {
    await params.env.MEDIA_BUCKET.put(r2Key, bytes, {
      httpMetadata: { contentType: mime }
    });
  }

  await params.repo.saveMediaAsset({
    id,
    userId: params.userId,
    blogId: params.blogId,
    r2Key,
    mimeType: mime,
    sizeBytes: bytes.byteLength,
    filename: safeName,
    dataBase64: hasR2 ? null : cleanB64,
    createdAt: new Date().toISOString()
  });

  const baseOrigin = params.origin.replace(/\/+$/, '');
  return {
    id,
    url: `${baseOrigin}/api/v2/media/${id}`,
    mimeType: mime,
    mediaType: inferPlannerMediaType(mime),
    sizeBytes: bytes.byteLength,
    storage: hasR2 ? 'r2' : 'database'
  };
}

export async function readMediaObject(params: {
  repo: PlatformRepository;
  env?: EdgeEnv;
  id: string;
  rangeHeader?: string;
}): Promise<
  | BinaryHttpPayload
  | { rangeInvalid: true; totalSize: number }
  | { redirectUrl: string }
  | null
> {
  const row = await params.repo.getMediaAsset(params.id);
  if (!row) return null;

  if (row.r2Key.startsWith('vps:')) {
    const vps = resolveVpsMediaConfig(params.env);
    if (!vps) return null;
    return { redirectUrl: `${vps.baseUrl}/m/${row.r2Key.slice(4)}` };
  }

  if (params.env?.MEDIA_BUCKET) {
    const knownTotal = row.sizeBytes;
    const parsedRange =
      params.rangeHeader && knownTotal > 0
        ? parseHttpByteRange(params.rangeHeader, knownTotal)
        : 'none';
    if (parsedRange === 'invalid') {
      return { rangeInvalid: true, totalSize: knownTotal };
    }

    const obj =
      parsedRange !== 'none'
        ? await params.env.MEDIA_BUCKET.get(row.r2Key, {
            range: { offset: parsedRange.start, length: parsedRange.length }
          })
        : await params.env.MEDIA_BUCKET.get(row.r2Key);
    if (obj?.body) {
      const actualTotal = obj.size;
      if (parsedRange !== 'none') {
        const start = obj.range ? obj.range.offset : parsedRange.start;
        const maxAvailable = Math.max(0, actualTotal - start);
        const length = obj.range
          ? Math.min(obj.range.length, maxAvailable)
          : Math.min(parsedRange.length, maxAvailable);
        const end = length > 0 ? start + length - 1 : start;
        return {
          __binaryResponse: true,
          stream: obj.body,
          contentLength: length,
          contentType: obj.httpMetadata?.contentType || row.mimeType,
          cacheControl: 'public, max-age=31536000, immutable',
          totalSize: actualTotal,
          rangeStart: start,
          rangeEnd: end,
          isPartial: true
        };
      }
      return {
        __binaryResponse: true,
        stream: obj.body,
        contentLength: actualTotal,
        contentType: obj.httpMetadata?.contentType || row.mimeType,
        cacheControl: 'public, max-age=31536000, immutable',
        totalSize: actualTotal
      };
    }
  }

  if (row.dataBase64) {
    const full = base64ToBytes(row.dataBase64);
    const totalSize = full.byteLength;
    const parsedRange = parseHttpByteRange(params.rangeHeader, totalSize);
    if (parsedRange === 'invalid') {
      return { rangeInvalid: true, totalSize };
    }
    if (parsedRange !== 'none') {
      return {
        __binaryResponse: true,
        bytes: full.subarray(parsedRange.start, parsedRange.end + 1),
        contentType: row.mimeType,
        cacheControl: 'public, max-age=31536000, immutable',
        totalSize,
        rangeStart: parsedRange.start,
        rangeEnd: parsedRange.end,
        isPartial: true
      };
    }
    return {
      __binaryResponse: true,
      bytes: full,
      contentType: row.mimeType,
      cacheControl: 'public, max-age=31536000, immutable',
      totalSize
    };
  }

  return null;
}
