import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import { pipeline } from 'node:stream';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

// The systemd unit delegates a separate memory budget to codec processes.
function runCodec(binary, args, options) {
  if (!process.env.MEDIA_CODEC_CGROUP) return execFileAsync(binary, args, options);
  return execFileAsync('/bin/sh', [
    '-ec', 'echo $$ > "$MEDIA_CODEC_CGROUP/cgroup.procs"; exec "$@"', 'codec', binary, ...args
  ], options);
}

export function videoInputArgs(mime) {
  const format = mime === 'video/webm' ? 'matroska'
    : mime === 'video/mp4' || mime === 'video/quicktime' ? 'mov' : null;
  if (!format) throw new Error('Unsupported video container.');
  return ['-protocol_whitelist', 'file', '-f', format];
}

export function validateVideoProbe(streams, duration) {
  const videos = streams.filter((stream) => stream.codec_type === 'video');
  if (!videos.length || streams.length > 32 || !Number.isFinite(duration) || duration > 21600 ||
      videos.some(({ width, height }) => !Number.isInteger(width) || !Number.isInteger(height) ||
        width < 1 || height < 1 || width > 8192 || height > 8192 || width * height > 8192 * 4320)) {
    throw new Error('Video exceeds supported processing limits or has invalid dimensions.');
  }
}

export function streamDownload(source, response) {
  // pipeline tears down the file stream even if the client abandons a range.
  pipeline(source, response, () => {});
}

export const ALLOWED_MIMES = new Map([
  ['image/png', 'png'],
  ['image/jpeg', 'jpg'],
  ['image/webp', 'webp'],
  ['image/gif', 'gif'],
  ['video/mp4', 'mp4'],
  ['video/webm', 'webm'],
  ['video/quicktime', 'mov'],
  ['application/pdf', 'pdf']
]);

const MEDIA_ID_RE = /^med_[A-Za-z0-9_-]{4,64}$/;
const UPLOAD_ID_RE = /^vmp_[A-Za-z0-9_-]{6,80}$/;

const DEFAULT_MAX_FILE_BYTES = 1024 * 1024 * 1024; // 1 GB
const DEFAULT_MAX_PART_BYTES = 16 * 1024 * 1024; // 16 MB per HTTP PUT chunk
const DEFAULT_MAX_SINGLE_BYTES = 16 * 1024 * 1024; // 16 MB single-shot PUT
const DEFAULT_MAX_STORAGE_BYTES = 85 * 1024 * 1024 * 1024; // 85 GB cap on 98 GB volume
const DEFAULT_MIN_FREE_DISK_BYTES = 5 * 1024 * 1024 * 1024; // Keep at least 5 GB free headroom
const DEFAULT_MAX_PARTS = 10_000;
const DEFAULT_TMP_TTL_MS = 3 * 60 * 60 * 1000; // 3 hours for abandoned multipart uploads
const YOUTUBE_CHUNK_BYTES = 8 * 1024 * 1024; // 8 MiB (exact multiple of 256 KiB required by YouTube)
const FFMPEG_TRANSCODE_TIMEOUT_MS = 5 * 60 * 1000; // 5 minutes floor
const FFMPEG_TRANSCODE_MAX_TIMEOUT_MS = 15 * 60 * 1000; // 15 minutes cap
const DEFAULT_MAX_FFMPEG_QUEUE = 32;
const FFPROBE_TIMEOUT_MS = 15_000;
const GOOGLE_UPLOAD_HOSTS = new Set(['www.googleapis.com', 'googleapis.com']);

function decodePathSegment(raw) {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw Object.assign(new Error('Malformed URL percent-encoding.'), { statusCode: 400 });
  }
}

export function matchesMagicBytes(mime, buf) {
  if (!buf || buf.length < 4) return false;
  switch (mime) {
    case 'image/png':
      return (
        buf.length >= 8 &&
        buf[0] === 0x89 &&
        buf[1] === 0x50 &&
        buf[2] === 0x4e &&
        buf[3] === 0x47 &&
        buf[4] === 0x0d &&
        buf[5] === 0x0a &&
        buf[6] === 0x1a &&
        buf[7] === 0x0a
      );
    case 'image/jpeg':
      return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    case 'image/gif':
      return (
        buf.length >= 6 &&
        buf[0] === 0x47 &&
        buf[1] === 0x49 &&
        buf[2] === 0x46 &&
        buf[3] === 0x38 &&
        (buf[4] === 0x37 || buf[4] === 0x39) &&
        buf[5] === 0x61
      );
    case 'image/webp':
      return (
        buf.length >= 12 &&
        buf[0] === 0x52 &&
        buf[1] === 0x49 &&
        buf[2] === 0x46 &&
        buf[3] === 0x46 &&
        buf[8] === 0x57 &&
        buf[9] === 0x45 &&
        buf[10] === 0x42 &&
        buf[11] === 0x50
      );
    case 'video/mp4':
      return (
        buf.length >= 8 &&
        buf[4] === 0x66 &&
        buf[5] === 0x74 &&
        buf[6] === 0x79 &&
        buf[7] === 0x70
      );
    case 'video/quicktime': {
      if (buf.length < 8) return false;
      const box = buf.subarray(4, 8).toString('ascii');
      return box === 'ftyp' || box === 'moov' || box === 'wide' || box === 'free' || box === 'mdat';
    }
    case 'video/webm':
      return buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3;
    case 'application/pdf':
      return (
        buf.length >= 5 &&
        buf[0] === 0x25 &&
        buf[1] === 0x50 &&
        buf[2] === 0x44 &&
        buf[3] === 0x46 &&
        buf[4] === 0x2d
      );
    default:
      return false;
  }
}

export function parseByteRange(header, totalSize) {
  if (!header || !String(header).trim()) return 'none';
  const trimmed = String(header).trim();
  if (!trimmed.toLowerCase().startsWith('bytes=')) return 'invalid';
  const spec = trimmed.slice(6).trim();
  if (!spec || spec.includes(',') || totalSize <= 0) return 'invalid';
  const dash = spec.indexOf('-');
  if (dash < 0) return 'invalid';
  const startStr = spec.slice(0, dash).trim();
  const endStr = spec.slice(dash + 1).trim();
  if (!startStr && !endStr) return 'invalid';

  let start;
  let end;
  if (!startStr) {
    const suffix = Number(endStr);
    if (!Number.isInteger(suffix) || suffix <= 0) return 'invalid';
    start = Math.max(0, totalSize - suffix);
    end = totalSize - 1;
  } else {
    start = Number(startStr);
    if (!Number.isInteger(start) || start < 0 || start >= totalSize) return 'invalid';
    if (!endStr) {
      end = totalSize - 1;
    } else {
      end = Number(endStr);
      if (!Number.isInteger(end) || end < start) return 'invalid';
      end = Math.min(end, totalSize - 1);
    }
  }
  return { start, end, length: end - start + 1 };
}

export function needsSocialVideoTranscode(probe, mimeType, force = false) {
  if (force) return true;
  const mime = String(mimeType || '').toLowerCase();
  if (mime === 'video/quicktime' || mime === 'video/webm') return true;
  if (!probe) return false;
  if (probe.videoCodec && probe.videoCodec !== 'h264') return true;
  if (probe.pixFmt && probe.pixFmt !== 'yuv420p') return true;
  if (probe.audioCodec && probe.audioCodec !== 'aac') return true;
  if (probe.width && probe.width > 1920) return true;
  return false;
}

function isAllowedYoutubeSessionUrl(rawUrl, customBaseOrigin) {
  try {
    const u = new URL(rawUrl);
    if (customBaseOrigin && u.origin === customBaseOrigin) return true;
    return u.protocol === 'https:' && GOOGLE_UPLOAD_HOSTS.has(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function verifyUploadToken(token, expectedUploadId, secret) {
  if (typeof token !== 'string' || !token) return null;
  const dot = token.indexOf('.');
  if (dot <= 0 || dot >= token.length - 1) return null;
  const payloadB64 = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expectedSig = crypto
    .createHmac('sha256', secret)
    .update(`voutio-r2-mp:${payloadB64}`)
    .digest('hex');
  if (!safeEqual(sig, expectedSig)) return null;
  try {
    const padded = payloadB64.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((payloadB64.length + 3) % 4);
    const parsed = JSON.parse(Buffer.from(padded, 'base64').toString('utf8'));
    if (
      !parsed ||
      typeof parsed.id !== 'string' ||
      !MEDIA_ID_RE.test(parsed.id) ||
      !Number.isSafeInteger(parsed.totalBytes) || parsed.totalBytes <= 0 || parsed.totalBytes > 1024 ** 3 ||
      parsed.uploadId !== expectedUploadId ||
      !UPLOAD_ID_RE.test(parsed.uploadId) ||
      typeof parsed.mimeType !== 'string' ||
      !ALLOWED_MIMES.has(parsed.mimeType.toLowerCase()) ||
      typeof parsed.exp !== 'number' ||
      Date.now() > parsed.exp
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

async function detectFfmpegBinaries(ffmpegBin = 'ffmpeg', ffprobeBin = 'ffprobe') {
  try {
    await execFileAsync(ffmpegBin, ['-version'], { timeout: 5000 });
    await execFileAsync(ffprobeBin, ['-version'], { timeout: 5000 });
    return true;
  } catch {
    return false;
  }
}

async function hashFileSha256(filePath) {
  const hash = crypto.createHash('sha256');
  let size = 0;
  for await (const chunk of fs.createReadStream(filePath)) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    hash.update(buf);
    size += buf.length;
  }
  return { sha256: hash.digest('hex'), size };
}

async function readFileHead(filePath, length = 16) {
  const fh = await fsp.open(filePath, 'r');
  try {
    const buf = Buffer.alloc(length);
    const { bytesRead } = await fh.read(buf, 0, length, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}

async function readStreamToFile(req, destPath, maxBytes) {
  const hash = crypto.createHash('sha256');
  const headerChunks = [];
  let headerBytes = 0;
  let totalBytes = 0;
  let exceeded = false;

  const ws = fs.createWriteStream(destPath, { flags: 'w', mode: 0o640 });
  ws.on('error', () => {});
  try {
    for await (const chunk of req) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.length;
      if (totalBytes > maxBytes) {
        exceeded = true;
        break;
      }
      hash.update(buf);
      if (headerBytes < 16) {
        const take = buf.subarray(0, 16 - headerBytes);
        headerChunks.push(take);
        headerBytes += take.length;
      }
      if (!ws.write(buf)) {
        await new Promise((resolve, reject) => {
          const onDrain = () => {
            ws.off('error', onErr);
            resolve();
          };
          const onErr = (e) => {
            ws.off('drain', onDrain);
            reject(e);
          };
          ws.once('drain', onDrain);
          ws.once('error', onErr);
        });
      }
    }
    await new Promise((resolve, reject) => {
      ws.end((err) => (err ? reject(err) : resolve()));
    });
  } catch (err) {
    if (!ws.destroyed) {
      await new Promise((resolve) => {
        ws.once('close', resolve);
        ws.destroy();
      });
    }
    await fsp.rm(destPath, { force: true }).catch(() => {});
    throw err;
  }

  if (exceeded) {
    await fsp.rm(destPath, { force: true }).catch(() => {});
    return { exceeded: true, totalBytes };
  }
  return {
    exceeded: false,
    totalBytes,
    sha256: hash.digest('hex'),
    head: Buffer.concat(headerChunks)
  };
}

async function readJsonBody(req, maxBytes = 512 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) throw Object.assign(new Error('JSON body too large'), { statusCode: 413 });
    chunks.push(buf);
  }
  if (total === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw Object.assign(new Error('Invalid JSON body'), { statusCode: 400 });
  }
}

export function createVoutioMediaServer(options) {
  const rootDir = path.resolve(options.mediaRoot || '/mnt/voutio-media');
  const objectsDir = path.join(rootDir, 'objects');
  const tmpDir = path.join(rootDir, 'tmp');
  const secret = String(options.secret || '').trim();
  if (secret.length < 24) {
    throw new Error('MEDIA_SERVER_SECRET must be at least 24 characters.');
  }
  const explicitUploadSecret = String(options.uploadTokenSecret || '').trim();
  const uploadTokenSecret = explicitUploadSecret.length >= 24 ? explicitUploadSecret : secret;
  const maxFfmpegQueue = Math.max(1, Number(options.maxFfmpegQueue) || DEFAULT_MAX_FFMPEG_QUEUE);

  const maxFileBytes = Number(options.maxFileBytes) || DEFAULT_MAX_FILE_BYTES;
  const maxPartBytes = Number(options.maxPartBytes) || DEFAULT_MAX_PART_BYTES;
  const maxSingleBytes = Number(options.maxSingleBytes) || DEFAULT_MAX_SINGLE_BYTES;
  const maxStorageBytes = Number(options.maxStorageBytes) || DEFAULT_MAX_STORAGE_BYTES;
  const minFreeDiskBytes = Number(options.minFreeDiskBytes) || DEFAULT_MIN_FREE_DISK_BYTES;
  const tmpTtlMs = Number(options.tmpTtlMs) || DEFAULT_TMP_TTL_MS;
  const retentionDays = Math.max(0, Number(options.retentionDays) || 0);
  const ffmpegBin = String(options.ffmpegBin || 'ffmpeg');
  const ffprobeBin = String(options.ffprobeBin || 'ffprobe');
  const ffmpegThreads = String(Math.max(1, Math.min(4, Number(options.ffmpegThreads) || 2)));
  const autoProcessVideos = options.autoProcessVideos !== false;
  const youtubeChunkBytes = Math.max(
    256 * 1024,
    Number(options.youtubeChunkBytes) || YOUTUBE_CHUNK_BYTES
  );
  const youtubeUploadBaseUrl = options.youtubeUploadBaseUrl
    ? String(options.youtubeUploadBaseUrl).replace(/\/+$/, '')
    : 'https://www.googleapis.com';
  const customYoutubeOrigin = options.youtubeUploadBaseUrl
    ? new URL(youtubeUploadBaseUrl).origin
    : null;

  const allowedOrigins = new Set(
    String(
      options.allowedOrigins ||
        'https://voution.com,https://www.voution.com,https://beeloftmetric.biz.id,https://www.beeloftmetric.biz.id,http://localhost:5173'
    )
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  );

  fs.mkdirSync(objectsDir, { recursive: true });
  fs.mkdirSync(tmpDir, { recursive: true });

  const startedAt = Date.now();
  let cachedUsedBytes = 0;
  let cachedObjectCount = 0;
  let lastUsageScan = 0;
  const codecRunner = typeof options.runCodec === 'function' ? options.runCodec : runCodec;
  let ffmpegAvailable = options.disableFfmpeg !== true && typeof options.runCodec === 'function';
  const ffmpegReadyPromise =
    options.disableFfmpeg === true
      ? Promise.resolve(false)
      : typeof options.runCodec === 'function'
        ? Promise.resolve(true)
        : detectFfmpegBinaries(ffmpegBin, ffprobeBin).then((ok) => {
            ffmpegAvailable = ok;
            return ok;
          });

  // Serial FIFO queue so at most 1 ffmpeg transcode runs at once (keeps CPU/RAM polite for sibling services)
  let activeFfmpegJobs = 0;
  const ffmpegQueue = [];
  const pendingRecoveryIds = [];
  const pendingVideoJobs = new Map();
  const pendingYoutubeUploads = new Map();

  async function writeMetaAtomic(metaPath, data) {
    const tmpPath = path.join(
      tmpDir,
      `${path.basename(metaPath)}.${crypto.randomBytes(6).toString('hex')}.tmp`
    );
    await fsp.writeFile(tmpPath, JSON.stringify(data), { mode: 0o640 });
    try {
      for (let attempt = 0; attempt < 4; attempt += 1) {
        try {
          await fsp.rename(tmpPath, metaPath);
          return;
        } catch (err) {
          const code = err?.code;
          if ((code === 'EPERM' || code === 'EACCES' || code === 'EBUSY') && attempt < 3) {
            await new Promise((r) => setTimeout(r, 5 * (attempt + 1)));
            continue;
          }
          throw err;
        }
      }
    } catch (err) {
      await fsp.rm(tmpPath, { force: true }).catch(() => {});
      throw err;
    }
  }

  async function readMetaJson(metaPath, fallback = null) {
    try {
      const raw = await fsp.readFile(metaPath, 'utf8');
      if (!raw) return fallback;
      return JSON.parse(raw);
    } catch {
      return fallback;
    }
  }

  function runQueuedFfmpeg(taskFn) {
    if (ffmpegQueue.length >= maxFfmpegQueue) {
      return Promise.reject(
        Object.assign(new Error('Video transcode queue is full. Please retry shortly.'), { statusCode: 503 })
      );
    }
    return new Promise((resolve, reject) => {
      ffmpegQueue.push({ taskFn, resolve, reject });
      drainFfmpegQueue();
    });
  }

  function pumpPendingRecovery() {
    while (pendingRecoveryIds.length > 0 && ffmpegQueue.length < maxFfmpegQueue) {
      const nextId = pendingRecoveryIds.shift();
      if (!nextId || pendingVideoJobs.has(nextId)) continue;
      void processVideoObject(nextId, { isRecovery: true }).catch((error) => {
        if (error?.statusCode === 503) {
          if (!pendingRecoveryIds.includes(nextId)) {
            pendingRecoveryIds.unshift(nextId);
          }
          return;
        }
        console.error('[voutio-media] failed to recover video job:', nextId, error?.message);
      });
    }
  }

  function drainFfmpegQueue() {
    if (activeFfmpegJobs >= 1 || ffmpegQueue.length === 0) {
      if (activeFfmpegJobs === 0 && ffmpegQueue.length === 0) {
        pumpPendingRecovery();
      }
      return;
    }
    const next = ffmpegQueue.shift();
    activeFfmpegJobs += 1;
    Promise.resolve()
      .then(() => next.taskFn())
      .then(
        (val) => {
          activeFfmpegJobs -= 1;
          next.resolve(val);
          pumpPendingRecovery();
          drainFfmpegQueue();
        },
        (err) => {
          activeFfmpegJobs -= 1;
          next.reject(err);
          pumpPendingRecovery();
          drainFfmpegQueue();
        }
      );
  }

  async function probeVideo(binPath, mime) {
    // ffprobe is non-interactive and rejects -nostdin ("Option not found"); only ffmpeg accepts -nostdin.
    const { stdout } = await codecRunner(
      ffprobeBin,
      ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', ...videoInputArgs(mime), binPath],
      { timeout: FFPROBE_TIMEOUT_MS, maxBuffer: 2 * 1024 * 1024 }
    );
    const parsed = JSON.parse(stdout || '{}');
    const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
    const vStream = streams.find((s) => s.codec_type === 'video');
    const aStream = streams.find((s) => s.codec_type === 'audio');
    const dur = Number(parsed.format?.duration || vStream?.duration || 0);
    validateVideoProbe(streams, dur);
    const bitrate = Number(parsed.format?.bit_rate || 0);
    return {
      durationSec: Number.isFinite(dur) && dur > 0 ? Math.round(dur * 100) / 100 : null,
      width: vStream?.width ? Number(vStream.width) : null,
      height: vStream?.height ? Number(vStream.height) : null,
      videoCodec: vStream?.codec_name ? String(vStream.codec_name).toLowerCase() : null,
      pixFmt: vStream?.pix_fmt ? String(vStream.pix_fmt).toLowerCase() : null,
      audioCodec: aStream?.codec_name ? String(aStream.codec_name).toLowerCase() : null,
      bitrate: Number.isFinite(bitrate) && bitrate > 0 ? Math.round(bitrate) : null
    };
  }

  function processVideoObject(id, opts = {}) {
    const forceTranscode = Boolean(opts.forceTranscode);
    const pending = pendingVideoJobs.get(id);
    if (pending) {
      if (!forceTranscode || pending.forced) return pending.promise;
      const entry = { promise: null, forced: true };
      entry.promise = pending.promise
        .catch(() => null)
        .then(() => processVideoObjectOnce(id, { ...opts, forceTranscode: true }))
        .finally(() => {
          if (pendingVideoJobs.get(id) === entry) pendingVideoJobs.delete(id);
        });
      pendingVideoJobs.set(id, entry);
      return entry.promise;
    }
    const entry = { promise: null, forced: forceTranscode };
    entry.promise = processVideoObjectOnce(id, opts).finally(() => {
      if (pendingVideoJobs.get(id) === entry) pendingVideoJobs.delete(id);
    });
    pendingVideoJobs.set(id, entry);
    return entry.promise;
  }

  async function recoverVideoJobs() {
    if (!autoProcessVideos) return;
    const entries = await fsp.readdir(objectsDir);
    for (const entry of entries) {
      if (!entry.endsWith('.json')) continue;
      const id = entry.slice(0, -5);
      if (!MEDIA_ID_RE.test(id)) continue;
      const meta = await readMetaJson(path.join(objectsDir, entry));
      if (meta?.processingStatus === 'queued' || meta?.processingStatus === 'processing') {
        if (!pendingRecoveryIds.includes(id)) {
          pendingRecoveryIds.push(id);
        }
      }
    }
    pumpPendingRecovery();
  }

  async function processVideoObjectOnce(id, opts = {}) {
    const hasFf = await ffmpegReadyPromise;
    const binPath = path.join(objectsDir, `${id}.bin`);
    const metaPath = path.join(objectsDir, `${id}.json`);
    const thumbPath = path.join(objectsDir, `${id}.thumb.jpg`);

    const meta = await readMetaJson(metaPath, null);
    if (!meta) {
      throw Object.assign(new Error('Media object not found.'), { statusCode: 404 });
    }
    if (!String(meta.mimeType || '').startsWith('video/')) {
      return { ...meta, processingStatus: 'skipped_non_video' };
    }
    if (Number(meta.processingAttempts || 0) >= 3) {
      meta.processingStatus = 'error';
      meta.processingError = 'Video processing stopped after three interrupted attempts.';
      await writeMetaAtomic(metaPath, meta);
      return meta;
    }
    if (!hasFf) {
      meta.processingStatus = 'ffmpeg_unavailable';
      await writeMetaAtomic(metaPath, meta);
      return meta;
    }

    if (ffmpegQueue.length >= maxFfmpegQueue) {
      const fullMsg = 'Video transcode queue is full. Please retry shortly.';
      if (!opts.isRecovery) {
        meta.processingStatus = 'error';
        meta.processingError = fullMsg;
        await writeMetaAtomic(metaPath, meta);
      }
      throw Object.assign(new Error(fullMsg), { statusCode: 503 });
    }

    meta.processingStatus = 'queued';
    await writeMetaAtomic(metaPath, meta);

    try {
      return await runQueuedFfmpeg(async () => {
      const current = await readMetaJson(metaPath, null);
      if (!current) return null;
      current.processingAttempts = Number(current.processingAttempts || 0) + 1;
      current.processingStatus = 'processing';
      current.processingError = null;
      await writeMetaAtomic(metaPath, current);

      try {
        // If a prior WebM-to-MP4 transcode replaced binPath right before a crash (before metadata
        // was flushed), reconcile container metadata from the on-disk MP4 magic bytes before probing
        // so recovery never forces -f matroska onto an MP4 while preserving container restrictions.
        if (current.mimeType === 'video/webm') {
          const head = await readFileHead(binPath, 16).catch(() => null);
          if (head && !matchesMagicBytes('video/webm', head) && matchesMagicBytes('video/mp4', head)) {
            const { sha256, size } = await hashFileSha256(binPath);
            current.mimeType = 'video/mp4';
            current.ext = 'mp4';
            current.sizeBytes = size;
            current.sha256 = sha256;
            current.etag = `"${sha256.slice(0, 32)}"`;
            current.transcoded = true;
            await writeMetaAtomic(metaPath, current);
            await scanUsage(true);
          }
        }

        const initialProbe = await probeVideo(binPath, current.mimeType);
        current.probe = initialProbe;
        current.originalCodec = current.originalCodec || initialProbe.videoCodec;

        // 1. Transcode to Reels/TikTok/Shorts compatible H.264 + AAC +faststart MP4 when needed
        const shouldTranscode = needsSocialVideoTranscode(
          initialProbe,
          current.mimeType,
          Boolean(opts.forceTranscode)
        );
        if (shouldTranscode) {
          const outTmp = path.join(tmpDir, `${id}-transcode-${Date.now()}.mp4`);
          const scaledTimeoutMs = Math.min(
            FFMPEG_TRANSCODE_MAX_TIMEOUT_MS,
            Math.max(
              FFMPEG_TRANSCODE_TIMEOUT_MS,
              Math.ceil((Number(initialProbe.durationSec) || 60) * 3000)
            )
          );
          try {
            await codecRunner(
              ffmpegBin,
              [
                '-y',
                '-nostdin',
                ...videoInputArgs(current.mimeType),
                '-i',
                binPath,
                '-threads',
                ffmpegThreads,
                '-c:v',
                'libx264',
                '-preset',
                'veryfast',
                '-crf',
                '23',
                '-pix_fmt',
                'yuv420p',
                '-vf',
                "scale='min(1080,iw)':-2",
                '-c:a',
                'aac',
                '-b:a',
                '128k',
                '-ac',
                '2',
                '-movflags',
                '+faststart',
                '-max_muxing_queue_size',
                '1024',
                outTmp
              ],
              { timeout: scaledTimeoutMs, maxBuffer: 4 * 1024 * 1024 }
            );
            const { sha256, size } = await hashFileSha256(outTmp);
            if (size > 0 && size <= maxFileBytes) {
              // Probe transcoded output BEFORE replacing the original file so corrupt outputs never
              // overwrite binPath (LOW-33).
              const verifiedOutProbe = await probeVideo(outTmp, 'video/mp4');
              await fsp.rename(outTmp, binPath);
              current.mimeType = 'video/mp4';
              current.ext = 'mp4';
              current.sizeBytes = size;
              current.sha256 = sha256;
              current.etag = `"${sha256.slice(0, 32)}"`;
              current.transcoded = true;
              current.probe = verifiedOutProbe;
              // Persist the new MP4 container metadata immediately after rename (while keeping
              // processingStatus = 'processing') so crashes during thumbnailing never leave stale
              // WebM metadata paired with an MP4 file on disk.
              await writeMetaAtomic(metaPath, current);
              await scanUsage(true);
            } else {
              throw new Error('Transcode output is empty or exceeds the file limit.');
            }
          } catch (txErr) {
            await fsp.rm(outTmp, { force: true }).catch(() => {});
            throw txErr;
          }
        } else {
          current.transcoded = Boolean(current.transcoded);
          const diskStat = await fsp.stat(binPath).catch(() => null);
          if (diskStat && diskStat.isFile() && (diskStat.size !== current.sizeBytes || !current.sha256 || !current.etag)) {
            const { sha256, size } = await hashFileSha256(binPath);
            current.sizeBytes = size;
            current.sha256 = sha256;
            current.etag = `"${sha256.slice(0, 32)}"`;
            await scanUsage(true);
          }
        }

        // 2. Extract JPEG poster thumbnail (max width 720px)
        const seekSec =
          current.probe?.durationSec && current.probe.durationSec >= 1.5 ? '1.0' : '0.0';
        const thumbTmp = path.join(tmpDir, `${id}-thumb-${Date.now()}.jpg`);
        try {
          await codecRunner(
            ffmpegBin,
            [
              '-y',
              '-ss',
              seekSec,
              '-nostdin',
              ...videoInputArgs(current.mimeType),
              '-i',
              binPath,
              '-frames:v',
              '1',
              '-vf',
              "scale='min(720,iw)':-2",
              '-q:v',
              '4',
              thumbTmp
            ],
            { timeout: 20_000, maxBuffer: 1024 * 1024 }
          );
          const tst = await fsp.stat(thumbTmp).catch(() => null);
          if (tst && tst.size > 0) {
            await fsp.rename(thumbTmp, thumbPath);
            current.hasThumbnail = true;
            current.thumbnailPath = `/m/${id}/thumb.jpg`;
          } else {
            await fsp.rm(thumbTmp, { force: true }).catch(() => {});
          }
        } catch {
          await fsp.rm(thumbTmp, { force: true }).catch(() => {});
          // Thumbnail failure should not invalidate an already valid video
        }

        current.processingAttempts = 0;
        current.processingStatus = 'ready';
        current.processedAt = new Date().toISOString();
        await writeMetaAtomic(metaPath, current);
        return current;
      } catch (err) {
        current.processingStatus = 'error';
        current.processingError = String(err?.message || 'ffmpeg processing failed').slice(0, 300);
        await writeMetaAtomic(metaPath, current).catch(() => {});
        return current;
      }
      });
    } catch (queueErr) {
      if (queueErr?.statusCode === 503 && !opts.isRecovery) {
        const latest = (await readMetaJson(metaPath, meta)) || meta;
        latest.processingStatus = 'error';
        latest.processingError =
          queueErr.message || 'Video transcode queue is full. Please retry shortly.';
        await writeMetaAtomic(metaPath, latest).catch(() => {});
      }
      throw queueErr;
    }
  }

  function streamUploadToYoutube(params) {
    const key = typeof params.uploadKey === 'string' && params.uploadKey.length <= 256
      ? params.uploadKey.trim() : '';
    if (!key) return uploadToYoutubeSession(params);
    const id = crypto.createHash('sha256').update(key).digest('hex');
    const pending = pendingYoutubeUploads.get(id);
    if (pending) return pending;
    const statePath = path.join(tmpDir, `youtube-${id}.json`);
    const job = uploadToYoutubeSession(params, statePath).finally(() => pendingYoutubeUploads.delete(id));
    pendingYoutubeUploads.set(id, job);
    return job;
  }

  async function uploadToYoutubeSession(params, statePath) {
    const mediaId = String(params.mediaId || '').trim();
    const accessToken = String(params.accessToken || '').trim();
    if (!MEDIA_ID_RE.test(mediaId)) {
      throw Object.assign(new Error('Invalid mediaId.'), { statusCode: 400 });
    }
    if (!accessToken) {
      throw Object.assign(new Error('YouTube OAuth accessToken is required.'), { statusCode: 400 });
    }
    const saved = statePath ? await readMetaJson(statePath) : null;
    if (saved?.mediaId === mediaId && saved.result?.id) return saved.result;

    const binPath = path.join(objectsDir, `${mediaId}.bin`);
    const metaPath = path.join(objectsDir, `${mediaId}.json`);
    const st = await fsp.stat(binPath).catch(() => null);
    if (!st || !st.isFile() || st.size === 0) {
      throw Object.assign(new Error('Video asset not found on media server.'), { statusCode: 404 });
    }
    if (saved && (saved.mediaId !== mediaId || saved.size !== st.size || saved.mtimeMs !== st.mtimeMs)) {
      throw Object.assign(new Error('Media changed during a previous YouTube upload.'), { statusCode: 409 });
    }
    const meta = (await readMetaJson(metaPath, {})) || {};
    const contentType = String(meta.mimeType || '').startsWith('video/')
      ? meta.mimeType
      : 'video/mp4';

    const rawTitle = String(params.title || 'Untitled Video').trim();
    const isShort = Boolean(params.isShort);
    const title =
      isShort && !/#shorts\b/i.test(rawTitle)
        ? `${rawTitle.slice(0, 92)} #Shorts`
        : rawTitle.slice(0, 100);
    const description = String(params.description || '').slice(0, 5000);
    const privacyStatus =
      params.privacyStatus === 'public' ||
      params.privacyStatus === 'unlisted' ||
      params.privacyStatus === 'private'
        ? params.privacyStatus
        : 'private';
    const categoryId = String(params.categoryId || '22').replace(/[^0-9]/g, '') || '22';

    const initYoutubeSession = async () => {
      const initUrl = `${youtubeUploadBaseUrl}/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status`;
      const initRes = await fetch(initUrl, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(30_000),
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json; charset=UTF-8',
          'X-Upload-Content-Type': contentType,
          'X-Upload-Content-Length': String(st.size)
        },
        body: JSON.stringify({
          snippet: { title, description, categoryId },
          status: { privacyStatus, selfDeclaredMadeForKids: false }
        })
      });
      const loc = initRes.headers.get('location');
      if (!initRes.ok || !loc) {
        const errBody = await initRes.text().catch(() => '');
        throw Object.assign(
          new Error(`YouTube resumable init HTTP ${initRes.status}${errBody ? `: ${errBody.slice(0, 180)}` : ''}`),
          { statusCode: 502 }
        );
      }
      if (!isAllowedYoutubeSessionUrl(loc, customYoutubeOrigin)) {
        throw Object.assign(new Error('Rejected unsafe YouTube resumable session redirect URL.'), {
          statusCode: 502
        });
      }
      if (statePath) {
        await writeMetaAtomic(statePath, { mediaId, size: st.size, mtimeMs: st.mtimeMs, sessionUrl: loc });
      }
      return loc;
    };

    let resumedSavedSession = Boolean(saved?.sessionUrl);
    let replacedExpiredSession = false;
    let sessionUrl = saved?.sessionUrl;
    if (sessionUrl && !isAllowedYoutubeSessionUrl(sessionUrl, customYoutubeOrigin)) {
      throw Object.assign(new Error('Rejected unsafe YouTube resumable session redirect URL.'), {
        statusCode: 502
      });
    }
    if (!sessionUrl) {
      sessionUrl = await initYoutubeSession();
    }

    // Stream directly from disk in 8 MiB chunks (zero full-file RAM buffering up to 1 GB!)
    const totalSize = st.size;
    const chunkBuf = Buffer.allocUnsafe(Math.min(youtubeChunkBytes, totalSize));
    const fh = await fsp.open(binPath, 'r');
    let offset = 0;
    let chunksUploaded = 0;
    let videoId;
    let noProgress = 0;
    let checkStatus = resumedSavedSession;
    let furthestOffset = 0;
    try {
      const opened = await fh.stat();
      if (opened.size !== totalSize || opened.mtimeMs !== st.mtimeMs) {
        throw Object.assign(new Error('Media changed before the upload could read it.'), { statusCode: 409 });
      }
      while (noProgress < 4) {
        const probe = checkStatus || offset >= totalSize;
        const bytesRead = probe ? 0 : (await fh.read(
          chunkBuf, 0, Math.min(chunkBuf.length, totalSize - offset), offset
        )).bytesRead;
        if (!probe && bytesRead <= 0) break;
        const putRes = await fetch(sessionUrl, {
          method: 'PUT',
          redirect: 'manual',
          signal: AbortSignal.timeout(30_000),
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': contentType,
            'Content-Length': String(bytesRead),
            'Content-Range': probe ? `bytes */${totalSize}` : `bytes ${offset}-${offset + bytesRead - 1}/${totalSize}`
          },
          body: probe ? undefined : chunkBuf.subarray(0, bytesRead)
        }).catch(() => null);
        if (!probe) chunksUploaded += 1;

        if (!putRes || putRes.status >= 500) {
          await putRes?.body?.cancel().catch(() => {});
          checkStatus = true;
          noProgress += 1;
          continue;
        }
        if (putRes.status === 308) {
          const range = /^bytes=0-(\d+)$/i.exec(putRes.headers.get('range') || '');
          const acknowledged = range ? Number(range[1]) + 1 : 0;
          if (!Number.isSafeInteger(acknowledged) || acknowledged > totalSize) break;
          noProgress = acknowledged > furthestOffset ? 0 : noProgress + 1;
          furthestOffset = Math.max(furthestOffset, acknowledged);
          offset = acknowledged;
          checkStatus = false;
          continue;
        }
        if (putRes.ok) {
          const result = await putRes.json().catch(() => ({}));
          videoId = typeof result?.id === 'string' ? result.id.trim() : '';
          break;
        }
        if (putRes.status === 404 || putRes.status === 410) {
          await putRes.body?.cancel().catch(() => {});
          if (statePath) {
            await fsp.rm(statePath, { force: true }).catch(() => {});
          }
          if (resumedSavedSession && !replacedExpiredSession) {
            replacedExpiredSession = true;
            resumedSavedSession = false;
            sessionUrl = await initYoutubeSession();
            offset = 0;
            furthestOffset = 0;
            noProgress = 0;
            checkStatus = false;
            continue;
          }
          throw Object.assign(
            new Error(`YouTube resumable session expired (HTTP ${putRes.status}).`),
            { statusCode: 502 }
          );
        }
        const errText = await putRes.text().catch(() => '');
        throw Object.assign(
          new Error(
            `YouTube chunk upload failed at byte ${offset} (HTTP ${putRes.status})${errText ? `: ${errText.slice(0, 160)}` : ''}`
          ),
          { statusCode: 502 }
        );
      }
    } finally {
      await fh.close().catch(() => {});
    }
    if (!videoId) {
      throw Object.assign(new Error('YouTube did not confirm the upload with a video ID.'), { statusCode: 502 });
    }

    const result = {
      id: videoId,
      title,
      privacyStatus,
      isShort,
      sizeBytes: totalSize,
      chunksUploaded
    };
    if (statePath) {
      await writeMetaAtomic(statePath, { mediaId, size: st.size, mtimeMs: st.mtimeMs, result });
    }
    return result;
  }

  async function scanUsage(force = false) {
    const now = Date.now();
    if (!force && now - lastUsageScan < 15_000) {
      return { usedBytes: cachedUsedBytes, objectCount: cachedObjectCount };
    }
    let used = 0;
    let count = 0;
    const entries = await fsp.readdir(objectsDir).catch(() => []);
    for (const name of entries) {
      const isBin = name.endsWith('.bin');
      const isObjTmp = name.includes('.tmp-') || name.includes('.assembling-');
      if (!isBin && !isObjTmp) continue;
      const st = await fsp.stat(path.join(objectsDir, name)).catch(() => null);
      if (st && st.isFile()) {
        used += st.size;
        if (isBin) count += 1;
      }
    }
    for (const entry of await fsp.readdir(tmpDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const directory = path.join(tmpDir, entry.name);
      for (const part of await fsp.readdir(directory).catch(() => [])) {
        const stat = await fsp.stat(path.join(directory, part)).catch(() => null);
        if (stat?.isFile()) used += stat.size;
      }
    }
    cachedUsedBytes = used;
    cachedObjectCount = count;
    lastUsageScan = now;
    return { usedBytes: used, objectCount: count };
  }

  async function checkFreeDiskBytes() {
    if (typeof fsp.statfs === 'function') {
      const sf = await fsp.statfs(rootDir).catch(() => null);
      if (sf) return Number(sf.bavail) * Number(sf.bsize);
    }
    return null;
  }

  const writingParts = new Set();
  let reservedBytes = 0;
  async function hasStorageCapacity(incomingBytes) {
    const { usedBytes } = await scanUsage();
    incomingBytes += reservedBytes;
    if (usedBytes + incomingBytes > maxStorageBytes) {
      return {
        ok: false,
        error: `Media storage quota reached (${Math.round(maxStorageBytes / 1024 ** 3)} GB hard limit).`
      };
    }
    const freeDisk = await checkFreeDiskBytes();
    if (freeDisk !== null && freeDisk - incomingBytes < minFreeDiskBytes) {
      return {
        ok: false,
        error: 'Insufficient free disk space on media volume (safety headroom reserved).'
      };
    }
    return { ok: true };
  }

  async function sweepStale() {
    const now = Date.now();
    let removedTmpDirs = 0;
    let removedObjects = 0;

    const tmpEntries = await fsp.readdir(tmpDir).catch(() => []);
    for (const name of tmpEntries) {
      const entryPath = path.join(tmpDir, name);
      const st = await fsp.stat(entryPath).catch(() => null);
      if (!st || now - st.mtimeMs <= tmpTtlMs) continue;
      if (UPLOAD_ID_RE.test(name) && st.isDirectory()) {
        await fsp.rm(entryPath, { recursive: true, force: true }).catch(() => {});
        removedTmpDirs += 1;
      } else if (st.isFile() && name.startsWith('med_') && (name.includes('-transcode-') || name.includes('-thumb-'))) {
        await fsp.rm(entryPath, { force: true }).catch(() => {});
        removedTmpDirs += 1;
      } else if (st.isFile() && (name.includes('.tmp-') || name.includes('.assembling-') || name.endsWith('.tmp'))) {
        await fsp.rm(entryPath, { force: true }).catch(() => {});
        removedTmpDirs += 1;
      } else if (st.isFile() && /^youtube-[a-f0-9]{64}\.json$/.test(name) &&
          !pendingYoutubeUploads.has(name.slice(8, -5))) {
        // Keep both completed idempotency receipts and unconfirmed resumable upload sessions for
        // 30 days so a lost final-PUT response remains recoverable via status probe without
        // creating duplicate YouTube videos.
        const maxAgeMs = 30 * 24 * 60 * 60 * 1000;
        if (now - st.mtimeMs > maxAgeMs) {
          await fsp.rm(entryPath, { force: true }).catch(() => {});
        }
      }
    }

    // Also sweep any stray temp/assembling files left in objectsDir (LOW-28).
    const objTmpEntries = await fsp.readdir(objectsDir).catch(() => []);
    for (const name of objTmpEntries) {
      if (!name.includes('.tmp-') && !name.includes('.assembling-')) continue;
      const entryPath = path.join(objectsDir, name);
      const st = await fsp.stat(entryPath).catch(() => null);
      if (st && st.isFile() && now - st.mtimeMs > tmpTtlMs) {
        await fsp.rm(entryPath, { force: true }).catch(() => {});
        removedTmpDirs += 1;
      }
    }

    if (retentionDays > 0) {
      const cutoff = now - retentionDays * 24 * 60 * 60 * 1000;
      const objEntries = await fsp.readdir(objectsDir).catch(() => []);
      for (const name of objEntries) {
        if (!name.endsWith('.bin')) continue;
        const binPath = path.join(objectsDir, name);
        const st = await fsp.stat(binPath).catch(() => null);
        if (st && st.isFile() && st.mtimeMs < cutoff) {
          const id = name.slice(0, -4);
          await fsp.rm(binPath, { force: true }).catch(() => {});
          await fsp.rm(path.join(objectsDir, `${id}.json`), { force: true }).catch(() => {});
          await fsp.rm(path.join(objectsDir, `${id}.thumb.jpg`), { force: true }).catch(() => {});
          removedObjects += 1;
        }
      }
      if (removedObjects > 0) await scanUsage(true);
    }

    return { removedTmpDirs, removedObjects };
  }

  function applyCommonHeaders(res, origin, isPublicMedia = false) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    if (isPublicMedia) {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
      res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    } else if (origin && allowedOrigins.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }
  }

  function sendJson(res, status, data, origin) {
    const body = JSON.stringify(data);
    applyCommonHeaders(res, origin, false);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(body)
    });
    res.end(body);
  }

  function isInternalAuthed(req) {
    const provided = req.headers['x-voutio-media-secret'];
    return typeof provided === 'string' && safeEqual(provided, secret);
  }

  const completingUploads = new Map();

  async function handleRequest(req, res) {
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
    const method = (req.method || 'GET').toUpperCase();
    try {
      let url;
      try {
        url = new URL(req.url || '/', 'http://127.0.0.1');
      } catch {
        sendJson(res, 400, { error: 'Invalid request URL.' }, origin);
        return;
      }
      const pathname = url.pathname;
      if (method === 'OPTIONS') {
        const isPublicMedia = pathname.startsWith('/m/') || pathname.startsWith('/thumb/');
        applyCommonHeaders(res, origin, isPublicMedia);
        res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, PUT, POST, DELETE, OPTIONS');
        res.setHeader(
          'Access-Control-Allow-Headers',
          'Content-Type, X-Upload-Token, Range, If-None-Match'
        );
        res.setHeader('Access-Control-Expose-Headers', 'Accept-Ranges, Content-Range, ETag');
        res.setHeader('Access-Control-Max-Age', '86400');
        res.writeHead(204);
        res.end();
        return;
      }

      if (method === 'GET' && pathname === '/health') {
        if (!isInternalAuthed(req)) {
          sendJson(res, 200, { ok: true, service: 'voutio-media' }, origin);
          return;
        }
        await ffmpegReadyPromise;
        const { usedBytes, objectCount } = await scanUsage();
        const freeDiskBytes = await checkFreeDiskBytes();
        const tmpList = await fsp.readdir(tmpDir).catch(() => []);
        const activeUploads = tmpList.filter((n) => UPLOAD_ID_RE.test(n)).length;
        sendJson(
          res,
          200,
          {
            ok: true,
            service: 'voutio-media',
            usedBytes,
            maxBytes: maxStorageBytes,
            freeDiskBytes,
            objectCount,
            activeUploads,
            ffmpegAvailable,
            activeFfmpegJobs,
            queuedFfmpegJobs: ffmpegQueue.length,
            youtubeStreamingUploader: true,
            retentionDays,
            uptimeSec: Math.floor((Date.now() - startedAt) / 1000)
          },
          origin
        );
        return;
      }

      // Public read-only video thumbnail: GET/HEAD /m/:id/thumb.jpg or /thumb/:id.jpg
      const thumbMatch =
        pathname.match(/^\/m\/([^/]+)\/thumb\.jpg$/) || pathname.match(/^\/thumb\/([^/]+)\.jpg$/);
      if ((method === 'GET' || method === 'HEAD') && thumbMatch) {
        const id = decodePathSegment(thumbMatch[1]);
        if (!MEDIA_ID_RE.test(id)) {
          sendJson(res, 404, { error: 'Thumbnail not found.' }, origin);
          return;
        }
        const thumbPath = path.join(objectsDir, `${id}.thumb.jpg`);
        const tst = await fsp.stat(thumbPath).catch(() => null);
        if (!tst || !tst.isFile()) {
          sendJson(res, 404, { error: 'Thumbnail not found.' }, origin);
          return;
        }
        applyCommonHeaders(res, origin, true);
        res.setHeader('Content-Type', 'image/jpeg');
        res.setHeader('Content-Length', String(tst.size));
        res.setHeader('Cache-Control', 'public, no-cache');
        res.writeHead(200);
        if (method === 'HEAD') {
          res.end();
          return;
        }
        streamDownload(fs.createReadStream(thumbPath), res);
        return;
      }

      // Public read-only streaming media endpoint: GET/HEAD /m/:id or /m/:id.ext or /m/:id/:filename
      if ((method === 'GET' || method === 'HEAD') && pathname.startsWith('/m/')) {
        const parts = pathname.slice(3).split('/').filter(Boolean);
        const rawId = parts[0] || '';
        const dotIdx = rawId.indexOf('.');
        const id = dotIdx > 0 ? rawId.slice(0, dotIdx) : rawId;
        if (!MEDIA_ID_RE.test(id)) {
          sendJson(res, 404, { error: 'Media asset not found.' }, origin);
          return;
        }
        const binPath = path.join(objectsDir, `${id}.bin`);
        const metaPath = path.join(objectsDir, `${id}.json`);
        const st = await fsp.stat(binPath).catch(() => null);
        if (!st || !st.isFile()) {
          sendJson(res, 404, { error: 'Media asset not found.' }, origin);
          return;
        }
        const meta = (await readMetaJson(metaPath, {})) || {};
        const mimeType = meta.mimeType || 'application/octet-stream';
        const etag = meta.etag || `"${id}-${st.size}"`;

        applyCommonHeaders(res, origin, true);
        res.setHeader('Content-Type', mimeType);
        res.setHeader('Cache-Control', 'public, no-cache');
        res.setHeader('Accept-Ranges', 'bytes');
        res.setHeader('ETag', etag);

        if (req.headers['if-none-match'] === etag && !req.headers.range) {
          res.writeHead(304);
          res.end();
          return;
        }

        const parsedRange = parseByteRange(req.headers.range, st.size);
        if (parsedRange === 'invalid') {
          res.setHeader('Content-Range', `bytes */${st.size}`);
          res.writeHead(416);
          res.end();
          return;
        }

        if (parsedRange !== 'none') {
          res.setHeader('Content-Range', `bytes ${parsedRange.start}-${parsedRange.end}/${st.size}`);
          res.setHeader('Content-Length', String(parsedRange.length));
          res.writeHead(206);
          if (method === 'HEAD') {
            res.end();
            return;
          }
          const rs = fs.createReadStream(binPath, {
            start: parsedRange.start,
            end: parsedRange.end
          });
          streamDownload(rs, res);
          return;
        }

        res.setHeader('Content-Length', String(st.size));
        res.writeHead(200);
        if (method === 'HEAD') {
          res.end();
          return;
        }
        const rs = fs.createReadStream(binPath);
        streamDownload(rs, res);
        return;
      }

      // Direct browser OR Worker-proxied multipart chunk upload: PUT /multipart/:uploadId/part/:partNumber
      const partMatch = pathname.match(/^\/multipart\/([^/]+)\/part\/(\d+)$/);
      if (method === 'PUT' && partMatch) {
        const uploadId = decodePathSegment(partMatch[1]);
        const partNumber = Number(partMatch[2]);
        const token =
          typeof req.headers['x-upload-token'] === 'string' ? req.headers['x-upload-token'] : '';
        const claims = verifyUploadToken(token, uploadId, uploadTokenSecret);
        if (!claims) {
          sendJson(res, 401, { error: 'Invalid or expired multipart upload token.' }, origin);
          return;
        }
        if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > DEFAULT_MAX_PARTS) {
          sendJson(res, 400, { error: `partNumber must be between 1 and ${DEFAULT_MAX_PARTS}.` }, origin);
          return;
        }
        const chunk = 8 * 1024 * 1024;
        const expected = Math.min(chunk, claims.totalBytes - (partNumber - 1) * chunk);
        const key = uploadId + ':' + partNumber;
        if (expected <= 0 || expected > maxPartBytes || writingParts.has(key) ||
            (req.headers['content-length'] && Number(req.headers['content-length']) !== expected)) {
          sendJson(res, 400, { error: 'Unexpected part or length.' }, origin);
          return;
        }
        writingParts.add(key);
        reservedBytes += expected;
        try {
          const cap = await hasStorageCapacity(0);
          if (!cap.ok) {
            sendJson(res, 507, { error: cap.error }, origin);
            return;
          }

          const upDir = path.join(tmpDir, uploadId);
          if (!await fsp.stat(upDir).catch(() => null)) {
            sendJson(res, 400, { error: 'Upload expired or already completed.' }, origin);
            return;
          }
          const partFile = path.join(upDir, `part-${String(partNumber).padStart(5, '0')}.bin`);
          const partTmp = `${partFile}.tmp-${Date.now()}`;
          const written = await readStreamToFile(req, partTmp, expected);
          if (written.exceeded) {
            sendJson(res, 413, { error: 'Chunk exceeds signed length.' }, origin);
            return;
          }
          if (written.totalBytes !== expected) {
            await fsp.rm(partTmp, { force: true }).catch(() => {});
            sendJson(res, 400, { error: 'Chunk length mismatch.' }, origin);
            return;
          }
          if (partNumber === 1 && !matchesMagicBytes(claims.mimeType.toLowerCase(), written.head)) {
            await fsp.rm(partTmp, { force: true }).catch(() => {});
            sendJson(
              res,
              400,
              { error: `Uploaded file binary signature does not match "${claims.mimeType}".` },
              origin
            );
            return;
          }
          await fsp.rename(partTmp, partFile);
          cachedUsedBytes += expected;
          const nowTime = new Date();
          await fsp.utimes(upDir, nowTime, nowTime).catch(() => {});
          const etag = `"${written.sha256.slice(0, 32)}"`;
          sendJson(
            res,
            200,
            { data: { partNumber, etag, sizeBytes: written.totalBytes } },
            origin
          );
          return;
        } finally {
          reservedBytes -= expected;
          writingParts.delete(key);
        }
      }

      // Abort multipart upload (HMAC token OR internal secret)
      const abortMatch = pathname.match(/^\/(?:internal\/)?multipart\/([^/]+)$/);
      if (method === 'DELETE' && abortMatch) {
        const uploadId = decodePathSegment(abortMatch[1]);
        if (!UPLOAD_ID_RE.test(uploadId)) {
          sendJson(res, 400, { error: 'Invalid uploadId.' }, origin);
          return;
        }
        const token =
          typeof req.headers['x-upload-token'] === 'string' ? req.headers['x-upload-token'] : '';
        if (!isInternalAuthed(req) && !verifyUploadToken(token, uploadId, uploadTokenSecret)) {
          sendJson(res, 401, { error: 'Invalid or expired multipart upload token.' }, origin);
          return;
        }
        await fsp.rm(path.join(tmpDir, uploadId), { recursive: true, force: true }).catch(() => {});
        sendJson(res, 200, { ok: true }, origin);
        return;
      }

      // ---- Internal Worker-only endpoints below ----
      if (!pathname.startsWith('/internal/')) {
        sendJson(res, 404, { error: 'Not found.' }, origin);
        return;
      }
      if (!isInternalAuthed(req)) {
        sendJson(res, 401, { error: 'Unauthorized internal request.' }, origin);
        return;
      }

      // Object metadata: GET /internal/objects/:id/meta
      const metaMatch = pathname.match(/^\/internal\/objects\/([^/]+)\/meta$/);
      if (method === 'GET' && metaMatch) {
        const id = decodePathSegment(metaMatch[1]);
        if (!MEDIA_ID_RE.test(id)) {
          sendJson(res, 400, { error: 'Invalid media id.' }, origin);
          return;
        }
        const parsedMeta = await readMetaJson(path.join(objectsDir, `${id}.json`), null);
        if (!parsedMeta) {
          sendJson(res, 404, { error: 'Media metadata not found.' }, origin);
          return;
        }
        sendJson(res, 200, { data: parsedMeta }, origin);
        return;
      }

      // Trigger video probe + thumbnail + H.264/AAC transcode: POST /internal/objects/:id/process
      const procMatch = pathname.match(/^\/internal\/objects\/([^/]+)\/process$/);
      if (method === 'POST' && procMatch) {
        const id = decodePathSegment(procMatch[1]);
        if (!MEDIA_ID_RE.test(id)) {
          sendJson(res, 400, { error: 'Invalid media id.' }, origin);
          return;
        }
        const body = await readJsonBody(req);
        const forceTranscode = Boolean(body.forceTranscode);
        const wait = Boolean(body.wait);
        if (wait) {
          const updated = await processVideoObject(id, { forceTranscode });
          sendJson(res, 200, { data: updated }, origin);
        } else {
          const metaPath = path.join(objectsDir, `${id}.json`);
          const exists = await fsp.stat(metaPath).catch(() => null);
          if (!exists) {
            sendJson(res, 404, { error: 'Media object not found.' }, origin);
            return;
          }
          void processVideoObject(id, { forceTranscode }).catch(() => {});
          sendJson(res, 202, { ok: true, id, status: 'queued' }, origin);
        }
        return;
      }

      // Streaming YouTube Resumable Upload (supports > 64 MB up to 1 GB without RAM buffering)
      if (method === 'POST' && pathname === '/internal/youtube/upload') {
        const body = await readJsonBody(req);
        const uploaded = await streamUploadToYoutube(body);
        sendJson(res, 200, { ok: true, data: uploaded }, origin);
        return;
      }

      // Single-shot object upload: PUT /internal/objects/:id
      const objMatch = pathname.match(/^\/internal\/objects\/([^/]+)$/);
      if (method === 'PUT' && objMatch) {
        const id = decodePathSegment(objMatch[1]);
        if (!MEDIA_ID_RE.test(id)) {
          sendJson(res, 400, { error: 'Invalid media id.' }, origin);
          return;
        }
        const mime = String(req.headers['content-type'] || '')
          .split(';')[0]
          .trim()
          .toLowerCase();
        if (!ALLOWED_MIMES.has(mime)) {
          sendJson(res, 400, { error: `Unsupported mimeType "${mime}".` }, origin);
          return;
        }
        const declaredLen = Number(req.headers['content-length'] || '0');
        if (Number.isFinite(declaredLen) && declaredLen > maxSingleBytes) {
          sendJson(res, 413, { error: 'Payload exceeds single-shot upload limit.' }, origin);
          return;
        }
        const cap = await hasStorageCapacity(declaredLen > 0 ? declaredLen : maxSingleBytes);
        if (!cap.ok) {
          sendJson(res, 507, { error: cap.error }, origin);
          return;
        }
        const binPath = path.join(objectsDir, `${id}.bin`);
        const metaPath = path.join(objectsDir, `${id}.json`);
        const tmpFile = path.join(tmpDir, `${id}.bin.tmp-${Date.now()}`);
        const written = await readStreamToFile(req, tmpFile, maxSingleBytes);
        if (written.exceeded) {
          sendJson(res, 413, { error: 'Payload exceeds single-shot upload limit.' }, origin);
          return;
        }
        if (written.totalBytes === 0) {
          await fsp.rm(tmpFile, { force: true }).catch(() => {});
          sendJson(res, 400, { error: 'Uploaded file is empty.' }, origin);
          return;
        }
        if (!matchesMagicBytes(mime, written.head)) {
          await fsp.rm(tmpFile, { force: true }).catch(() => {});
          sendJson(res, 400, { error: `Binary signature does not match "${mime}".` }, origin);
          return;
        }
        await fsp.rename(tmpFile, binPath);
        const ext = ALLOWED_MIMES.get(mime) || 'bin';
        const safeName = String(req.headers['x-media-filename'] || `${id}.${ext}`)
          .replace(/[^a-zA-Z0-9._-]/g, '_')
          .slice(0, 80);
        const isVideo = mime.startsWith('video/');
        const skipAuto = req.headers['x-media-autoprocess'] === 'false';
        const meta = {
          id,
          blogId: Number(req.headers['x-media-blog-id'] || 0) || null,
          userId: Number(req.headers['x-media-user-id'] || 0) || null,
          filename: safeName,
          mimeType: mime,
          ext,
          sizeBytes: written.totalBytes,
          sha256: written.sha256,
          etag: `"${written.sha256.slice(0, 32)}"`,
          hasThumbnail: false,
          transcoded: false,
          processingStatus: isVideo && autoProcessVideos && !skipAuto ? 'queued' : 'idle',
          createdAt: new Date().toISOString()
        };
        await writeMetaAtomic(metaPath, meta);
        cachedUsedBytes += written.totalBytes;
        cachedObjectCount += 1;
        if (isVideo && autoProcessVideos && !skipAuto) {
          void processVideoObject(id).catch(() => {});
        }
        sendJson(res, 200, { data: meta }, origin);
        return;
      }

      if (method === 'DELETE' && objMatch) {
        const id = decodePathSegment(objMatch[1]);
        if (!MEDIA_ID_RE.test(id)) {
          sendJson(res, 400, { error: 'Invalid media id.' }, origin);
          return;
        }
        await fsp.rm(path.join(objectsDir, `${id}.bin`), { force: true });
        await fsp.rm(path.join(objectsDir, `${id}.json`), { force: true });
        await fsp.rm(path.join(objectsDir, `${id}.thumb.jpg`), { force: true });
        await scanUsage(true);
        sendJson(res, 200, { ok: true }, origin);
        return;
      }

      // Initialize multipart upload directory (capacity pre-check)
      if (method === 'POST' && pathname === '/internal/multipart/init') {
        const body = await readJsonBody(req);
        const mime = String(body.mimeType || '').trim().toLowerCase();
        const totalBytes = Number(body.totalBytes || 0);
        const uploadId = String(body.uploadId || '');
        if (!UPLOAD_ID_RE.test(uploadId)) {
          sendJson(res, 400, { error: 'Invalid uploadId.' }, origin);
          return;
        }
        if (!ALLOWED_MIMES.has(mime)) {
          sendJson(res, 400, { error: `Unsupported mimeType "${mime}".` }, origin);
          return;
        }
        if (!Number.isFinite(totalBytes) || totalBytes <= 0 || totalBytes > maxFileBytes) {
          sendJson(res, 413, { error: 'File size out of allowed bounds (max 1 GB).' }, origin);
          return;
        }
        const cap = await hasStorageCapacity(totalBytes);
        if (!cap.ok) {
          sendJson(res, 507, { error: cap.error }, origin);
          return;
        }
        await fsp.mkdir(path.join(tmpDir, uploadId), { recursive: true });
        sendJson(res, 200, { ok: true, uploadId }, origin);
        return;
      }

      // Assemble multipart parts via streaming (zero full-file RAM buffering!)
      const completeMatch = pathname.match(/^\/internal\/multipart\/([^/]+)\/complete$/);
      if (method === 'POST' && completeMatch) {
        const uploadId = decodePathSegment(completeMatch[1]);
        if (!UPLOAD_ID_RE.test(uploadId)) {
          sendJson(res, 400, { error: 'Invalid uploadId.' }, origin);
          return;
        }
        const body = await readJsonBody(req);
        const id = String(body.id || '');
        const mime = String(body.mimeType || '').trim().toLowerCase();
        const parts = Array.isArray(body.parts) ? body.parts : [];
        if (!MEDIA_ID_RE.test(id) || !ALLOWED_MIMES.has(mime) || parts.length === 0) {
          sendJson(res, 400, { error: 'Invalid complete payload (id, mimeType, parts required).' }, origin);
          return;
        }

        const sorted = [];
        const seen = new Set();
        for (const p of parts) {
          const num = Number(p?.partNumber);
          const etag = typeof p?.etag === 'string' ? p.etag.trim() : '';
          if (!Number.isInteger(num) || num < 1 || num > DEFAULT_MAX_PARTS || !etag || seen.has(num)) {
            sendJson(res, 400, { error: 'Invalid or duplicate parts list.' }, origin);
            return;
          }
          seen.add(num);
          sorted.push({ partNumber: num, etag });
        }
        sorted.sort((a, b) => a.partNumber - b.partNumber);

        // Waiters re-read durable metadata, including any completed transcode.
        while (completingUploads.has(uploadId)) await completingUploads.get(uploadId);
        let release;
        completingUploads.set(uploadId, new Promise(resolve => { release = resolve; }));
        try {
          const metaPath = path.join(objectsDir, `${id}.json`);
          const existing = await readMetaJson(metaPath);
          if (existing) {
            if (existing.uploadId !== uploadId || existing.userId !== Number(body.userId) ||
                existing.blogId !== Number(body.blogId)) {
              sendJson(res, 409, { error: 'Media ID already in use.' }, origin);
              return;
            }
            sendJson(res, 200, { data: existing }, origin);
            return;
          }
          const upDir = path.join(tmpDir, uploadId);
          let expectedTotal = 0;
          for (const p of sorted) {
            const pf = path.join(upDir, `part-${String(p.partNumber).padStart(5, '0')}.bin`);
            const pst = await fsp.stat(pf).catch(() => null);
            if (!pst || !pst.isFile()) {
              sendJson(res, 400, { error: `Missing uploaded part ${p.partNumber}.` }, origin);
              return;
            }
            expectedTotal += pst.size;
          }
          if (expectedTotal !== body.totalBytes || sorted.some((part, i) => part.partNumber !== i + 1)) {
            sendJson(res, 400, { error: 'Incomplete upload or size mismatch.' }, origin);
            return;
          }
          if (expectedTotal <= 0 || expectedTotal > maxFileBytes) {
            sendJson(res, 413, { error: 'Combined multipart size exceeds 1 GB limit.' }, origin);
            return;
          }
          const cap = await hasStorageCapacity(expectedTotal);
          if (!cap.ok) {
            sendJson(res, 507, { error: cap.error }, origin);
            return;
          }

          const binPath = path.join(objectsDir, `${id}.bin`);
          const outTmp = path.join(tmpDir, `${id}.bin.assembling-${Date.now()}`);
          const fullHash = crypto.createHash('sha256');
          const headChunks = [];
          let headLen = 0;
          let writtenTotal = 0;

          const ws = fs.createWriteStream(outTmp, { flags: 'w', mode: 0o640 });
          ws.on('error', () => {});
          try {
            for (const p of sorted) {
              const pf = path.join(upDir, `part-${String(p.partNumber).padStart(5, '0')}.bin`);
              const partHash = crypto.createHash('sha256');
              for await (const chunk of fs.createReadStream(pf)) {
                const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
                partHash.update(buf);
                fullHash.update(buf);
                writtenTotal += buf.length;
                if (headLen < 16) {
                  const take = buf.subarray(0, 16 - headLen);
                  headChunks.push(take);
                  headLen += take.length;
                }
                if (!ws.write(buf)) {
                  await new Promise((resolve, reject) => {
                    const onDrain = () => {
                      ws.off('error', onErr);
                      resolve();
                    };
                    const onErr = (e) => {
                      ws.off('drain', onDrain);
                      reject(e);
                    };
                    ws.once('drain', onDrain);
                    ws.once('error', onErr);
                  });
                }
              }
              const actualEtag = `"${partHash.digest('hex').slice(0, 32)}"`;
              const normProvided = p.etag.startsWith('"') ? p.etag : `"${p.etag}"`;
              if (!safeEqual(actualEtag, normProvided)) {
                throw Object.assign(new Error(`ETag mismatch on part ${p.partNumber}.`), { statusCode: 400 });
              }
            }
            await new Promise((resolve, reject) => {
              ws.end((err) => (err ? reject(err) : resolve()));
            });
          } catch (err) {
            if (!ws.destroyed) {
              await new Promise((resolve) => {
                ws.once('close', resolve);
                ws.destroy();
              });
            }
            await fsp.rm(outTmp, { force: true }).catch(() => {});
            throw err;
          }

          const headBuf = Buffer.concat(headChunks);
          if (writtenTotal !== body.totalBytes || !matchesMagicBytes(mime, headBuf)) {
            await fsp.rm(outTmp, { force: true }).catch(() => {});
            sendJson(res, 400, { error: `Assembled file binary signature does not match "${mime}".` }, origin);
            return;
          }

          await fsp.rename(outTmp, binPath);
          const digest = fullHash.digest('hex');
          const ext = ALLOWED_MIMES.get(mime) || 'bin';
          const safeName = String(body.filename || `${id}.${ext}`)
            .replace(/[^a-zA-Z0-9._-]/g, '_')
            .slice(0, 80);
          const isVideo = mime.startsWith('video/');
          const wantAuto = body.autoProcess !== false && autoProcessVideos && isVideo;
          const meta = {
            id,
            uploadId,
            blogId: Number(body.blogId || 0) || null,
            userId: Number(body.userId || 0) || null,
            filename: safeName,
            mimeType: mime,
            ext,
            sizeBytes: writtenTotal,
            sha256: digest,
            etag: `"${digest.slice(0, 32)}"`,
            hasThumbnail: false,
            transcoded: false,
            processingStatus: wantAuto ? 'queued' : 'idle',
            createdAt: new Date().toISOString()
          };
          await writeMetaAtomic(metaPath, meta);
          await fsp.rm(upDir, { recursive: true, force: true }).catch(() => {});
          cachedUsedBytes += writtenTotal;
          cachedObjectCount += 1;

          if (wantAuto) {
            void processVideoObject(id).catch(() => {});
          }
          sendJson(res, 200, { data: meta }, origin);
          return;
        } finally {
          completingUploads.delete(uploadId);
          release();
        }
      }

      if (method === 'POST' && pathname === '/internal/cleanup') {
        const result = await sweepStale();
        sendJson(res, 200, { data: result }, origin);
        return;
      }

      sendJson(res, 404, { error: 'Unknown internal endpoint.' }, origin);
    } catch (err) {
      const code = Number(err?.statusCode) || 500;
      const msg = code >= 500 ? 'Internal media server error.' : String(err?.message || 'Bad request');
      if (code >= 500) {
        console.error('[voutio-media] error:', err?.message || err);
      }
      if (!res.headersSent) {
        sendJson(res, code, { error: msg }, origin);
      } else {
        res.end();
      }
    }
  }

  const server = http.createServer((req, res) => {
    // The HTTP event emitter does not observe a rejected async listener, including
    // an exception while sending an error response to a disconnected client.
    handleRequest(req, res).catch((error) => {
      console.error('[voutio-media] request failed:', error?.message);
      res.destroy();
    });
  });

  server.requestTimeout = 600_000;
  server.headersTimeout = 30_000;
  void recoverVideoJobs().catch((error) => {
    console.error('[voutio-media] failed to scan unfinished video jobs:', error?.message);
  });

  const sweepTimer = setInterval(() => {
    sweepStale().catch((err) => console.error('[voutio-media] sweep failed:', err?.message || err));
  }, 30 * 60 * 1000);
  if (typeof sweepTimer.unref === 'function') sweepTimer.unref();

  return {
    server,
    sweepStale,
    scanUsage,
    processVideoObject,
    stop() {
      clearInterval(sweepTimer);
      return new Promise((resolve) => server.close(() => resolve()));
    }
  };
}

export function installUnhandledRejectionHandler(proc = process, logger = console) {
  const onUnhandledRejection = (reason) => {
    const detail = reason instanceof Error ? reason.message : String(reason ?? 'unknown reason');
    logger.error('[voutio-media] unhandledRejection:', detail);
  };
  proc.on('unhandledRejection', onUnhandledRejection);
  return () => {
    proc.off('unhandledRejection', onUnhandledRejection);
  };
}

const isMain =
  typeof process !== 'undefined' &&
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  installUnhandledRejectionHandler();
  const host = process.env.MEDIA_BIND_HOST || '127.0.0.1';
  const port = Number(process.env.MEDIA_BIND_PORT || 8790);
  const instance = createVoutioMediaServer({
    mediaRoot: process.env.MEDIA_ROOT || '/mnt/voutio-media',
    secret: process.env.MEDIA_SERVER_SECRET,
    uploadTokenSecret: process.env.MEDIA_UPLOAD_TOKEN_SECRET,
    maxStorageBytes: process.env.MEDIA_MAX_STORAGE_BYTES
      ? Number(process.env.MEDIA_MAX_STORAGE_BYTES)
      : DEFAULT_MAX_STORAGE_BYTES,
    retentionDays: process.env.MEDIA_RETENTION_DAYS ? Number(process.env.MEDIA_RETENTION_DAYS) : 0,
    allowedOrigins: process.env.MEDIA_ALLOWED_ORIGINS,
    ffmpegThreads: process.env.MEDIA_FFMPEG_THREADS ? Number(process.env.MEDIA_FFMPEG_THREADS) : 2
  });

  instance.server.listen(port, host, () => {
    console.log(`[voutio-media] listening on http://${host}:${port}`);
  });

  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, () => {
      instance.stop().then(() => process.exit(0));
    });
  }
}
