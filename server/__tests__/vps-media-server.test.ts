import { PassThrough } from 'node:stream';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildBrowserTestApp as buildApp } from './testBrowserApp.js';
import { MemoryPlatformRepository } from '../storage/memoryRepository.js';
// @ts-expect-error Zero-dependency standalone ESM daemon under services/voutio-media/
import { streamDownload, videoInputArgs, validateVideoProbe, createVoutioMediaServer, installUnhandledRejectionHandler } from '../../services/voutio-media/server.mjs';

function extractCookie(raw: string | string[] | undefined): string {
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return list.map((c) => c.split(';')[0]).join('; ');
}

describe('Oracle VPS Self-Hosted Voution Media Server (End-to-End HTTP + Worker Integration)', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!;
      await fn().catch(() => {});
    }
  });

  async function startTempMediaServer(overrides?: { maxStorageBytes?: number }) {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'voutio-media-test-'));
    const secret = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    const inst = createVoutioMediaServer({
      mediaRoot: tmpRoot,
      secret,
      maxStorageBytes: overrides?.maxStorageBytes ?? 50 * 1024 * 1024,
      minFreeDiskBytes: 1024 // small threshold for CI temp disks
    });
    await new Promise<void>((resolve) => inst.server.listen(0, '127.0.0.1', () => resolve()));
    const addr = inst.server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    cleanups.push(async () => {
      await inst.stop();
      await fs.rm(tmpRoot, { recursive: true, force: true });
    });
    return { baseUrl, secret, tmpRoot, inst };
  }

  it('returns a client error for an invalid request target and continues serving health checks', async () => {
    const { baseUrl } = await startTempMediaServer();
    const status = await new Promise<number | undefined>((resolve, reject) => {
      http.get(baseUrl, { path: '//' }, (response) => {
        response.resume();
        resolve(response.statusCode);
      }).on('error', reject);
    });
    expect(status).toBe(400);
    expect((await fetch(baseUrl + '/health')).status).toBe(200);
  });

  it('installs a process-level unhandledRejection handler that logs and keeps the daemon alive', () => {
    const mockProc = new EventEmitter();
    const errorSpy = vi.fn();
    const uninstall = installUnhandledRejectionHandler(mockProc, { error: errorSpy });
    try {
      expect(mockProc.listenerCount('unhandledRejection')).toBe(1);
      mockProc.emit('unhandledRejection', new Error('unexpected background failure'));
      expect(errorSpy).toHaveBeenCalledWith(
        '[voutio-media] unhandledRejection:',
        'unexpected background failure'
      );
    } finally {
      uninstall();
    }
    expect(mockProc.listenerCount('unhandledRejection')).toBe(0);
  });

  it('destroys an unfinished download source on client disconnect', async () => {
    const source = new PassThrough();
    const client = new PassThrough();
    streamDownload(source, client);
    source.write('partial');
    client.destroy();
    await expect.poll(() => source.destroyed).toBe(true);
  });

  it('restricts codecs to local containers and rejects excessive probe dimensions', () => {
    expect(videoInputArgs('video/webm')).toEqual(['-protocol_whitelist', 'file', '-f', 'matroska']);
    expect(videoInputArgs('video/mp4')).toContain('mov');
    expect(() => videoInputArgs('video/unknown')).toThrow();
    const video = { codec_type: 'video', width: 1920, height: 1080 };
    expect(() => validateVideoProbe([video], 30)).not.toThrow();
    expect(() => validateVideoProbe([{ ...video, width: 9000 }], 30)).toThrow();
    expect(() => validateVideoProbe([video], 21601)).toThrow();
  });

  it('recovers metadata for queued and interrupted video jobs when the daemon restarts', async () => {
    const mediaRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'voutio-video-recovery-'));
    cleanups.push(() => fs.rm(mediaRoot, { recursive: true, force: true }));
    const objects = path.join(mediaRoot, 'objects');
    await fs.mkdir(objects);
    const files = ['med_queued123.json', 'med_active123.json', 'med_stopped123.json'].map((file) => path.join(objects, file));
    await fs.writeFile(files[0], JSON.stringify({ processingStatus: 'queued', mimeType: 'video/mp4' }));
    await fs.writeFile(files[1], JSON.stringify({ processingStatus: 'processing', mimeType: 'video/mp4' }));
    await fs.writeFile(files[2], JSON.stringify({
      processingStatus: 'processing', processingAttempts: 3, mimeType: 'video/mp4'
    }));
    const daemon = createVoutioMediaServer({
      mediaRoot, secret: 'fixture-secret-only-for-local-tests', disableFfmpeg: true
    });
    cleanups.push(() => daemon.stop());
    await expect.poll(async () => Promise.all(files.map(async (file) =>
      JSON.parse(await fs.readFile(file, 'utf8')).processingStatus
    ))).toEqual(['ffmpeg_unavailable', 'ffmpeg_unavailable', 'error']);
  });

  it('recovers a WebM job interrupted after MP4 replacement, persists MP4 metadata before thumbnailing, and keeps container restrictions on invalid files', async () => {
    const mediaRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'voutio-webm-crash-recovery-'));
    cleanups.push(() => fs.rm(mediaRoot, { recursive: true, force: true }));
    const objects = path.join(mediaRoot, 'objects');
    await fs.mkdir(objects);

    const mp4Bytes = Buffer.from([
      0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, // ....ftyp
      0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00
    ]);
    const webmBytes = Buffer.from([
      0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81,
      0x01, 0x42, 0xf7, 0x81, 0x01, 0x42, 0xf2, 0x81
    ]);
    const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);

    // Case 1: Crash happened between fsp.rename(outTmp, binPath) and metadata flush:
    // disk has MP4 bytes while .json still records video/webm + processingStatus='processing'.
    const crashBin = path.join(objects, 'med_webmcrash1.bin');
    const crashMeta = path.join(objects, 'med_webmcrash1.json');
    await fs.writeFile(crashBin, mp4Bytes);
    await fs.writeFile(
      crashMeta,
      JSON.stringify({
        id: 'med_webmcrash1',
        mimeType: 'video/webm',
        ext: 'webm',
        sizeBytes: 999,
        processingStatus: 'processing',
        processingAttempts: 1
      })
    );

    // Case 2: Fresh WebM transcode must persist video/mp4 metadata BEFORE thumbnailing starts.
    const freshBin = path.join(objects, 'med_webmfresh1.bin');
    const freshMeta = path.join(objects, 'med_webmfresh1.json');
    await fs.writeFile(freshBin, webmBytes);
    await fs.writeFile(
      freshMeta,
      JSON.stringify({
        id: 'med_webmfresh1',
        mimeType: 'video/webm',
        ext: 'webm',
        sizeBytes: webmBytes.length,
        processingStatus: 'idle',
        processingAttempts: 0
      })
    );

    // Case 3: Corrupted non-MP4 file with video/webm metadata must NOT bypass -f matroska restriction.
    const badBin = path.join(objects, 'med_webmbad1.bin');
    const badMeta = path.join(objects, 'med_webmbad1.json');
    await fs.writeFile(badBin, Buffer.from('CORRUPT_HEADER_NOT_MP4_OR_WEBM'));
    await fs.writeFile(
      badMeta,
      JSON.stringify({
        id: 'med_webmbad1',
        mimeType: 'video/webm',
        ext: 'webm',
        sizeBytes: 30,
        processingStatus: 'idle',
        processingAttempts: 0
      })
    );

    const calls: Array<{ binary: string; args: string[] }> = [];
    let metaMimeAtThumbStart: string | null = null;
    const daemon = createVoutioMediaServer({
      mediaRoot,
      secret: 'fixture-secret-only-for-local-tests',
      runCodec: async (binary: string, args: string[]) => {
        calls.push({ binary, args });
        const fmtIdx = args.indexOf('-f');
        const fmt = fmtIdx >= 0 ? args[fmtIdx + 1] : '';
        if (binary === 'ffprobe') {
          const target = args[args.length - 1];
          const data = await fs.readFile(target);
          const isMp4 = data.subarray(4, 8).toString('ascii') === 'ftyp';
          const isWebm = data[0] === 0x1a && data[1] === 0x45 && data[2] === 0xdf && data[3] === 0xa3;
          if (fmt === 'matroska' && !isWebm) {
            throw new Error('EBML header parsing failed');
          }
          if (fmt === 'mov' && !isMp4) {
            throw new Error('moov atom not found');
          }
          return {
            stdout: JSON.stringify({
              format: { duration: '4.5', bit_rate: '500000' },
              streams: [
                {
                  codec_type: 'video',
                  codec_name: isMp4 ? 'h264' : 'vp9',
                  pix_fmt: 'yuv420p',
                  width: 1080,
                  height: 1920
                },
                { codec_type: 'audio', codec_name: isMp4 ? 'aac' : 'opus' }
              ]
            }),
            stderr: ''
          };
        }
        // ffmpeg transcode vs thumbnail
        const outPath = args[args.length - 1];
        if (args.includes('-frames:v')) {
          if (args.includes(freshBin)) {
            const diskMeta = JSON.parse(await fs.readFile(freshMeta, 'utf8'));
            metaMimeAtThumbStart = diskMeta.mimeType;
          }
          await fs.writeFile(outPath, jpegBytes);
          return { stdout: '', stderr: '' };
        }
        await fs.writeFile(outPath, mp4Bytes);
        return { stdout: '', stderr: '' };
      }
    });
    cleanups.push(() => daemon.stop());

    // Case 1 recovered automatically on daemon startup with -f mov (never -f matroska) and no re-transcode
    await expect.poll(async () => JSON.parse(await fs.readFile(crashMeta, 'utf8')).processingStatus).toBe('ready');
    const recoveredCrash = JSON.parse(await fs.readFile(crashMeta, 'utf8'));
    expect(recoveredCrash.mimeType).toBe('video/mp4');
    expect(recoveredCrash.ext).toBe('mp4');
    expect(recoveredCrash.transcoded).toBe(true);
    expect(recoveredCrash.sizeBytes).toBe(mp4Bytes.length);
    expect(recoveredCrash.hasThumbnail).toBe(true);
    expect(recoveredCrash.processingAttempts).toBe(0);
    const crashProbes = calls.filter((c) => c.binary === 'ffprobe' && c.args.includes(crashBin));
    expect(crashProbes).toHaveLength(1);
    expect(crashProbes[0].args).toContain('mov');
    expect(crashProbes[0].args).not.toContain('matroska');
    expect(crashProbes[0].args).not.toContain('-nostdin');
    expect(calls.some((c) => c.binary === 'ffmpeg' && c.args.includes(crashBin) && !c.args.includes('-frames:v'))).toBe(false);

    // Case 2 transcodes WebM -> MP4 and persists mimeType='video/mp4' BEFORE thumbnail step begins
    const freshOut = await daemon.processVideoObject('med_webmfresh1');
    expect(freshOut.processingStatus).toBe('ready');
    expect(freshOut.mimeType).toBe('video/mp4');
    expect(metaMimeAtThumbStart).toBe('video/mp4');

    // Case 3 rejects corrupted non-WebM/non-MP4 file using -f matroska (container restriction preserved)
    const badOut = await daemon.processVideoObject('med_webmbad1');
    expect(badOut.processingStatus).toBe('error');
    expect(badOut.mimeType).toBe('video/webm');
    const badProbes = calls.filter((c) => c.binary === 'ffprobe' && c.args.includes(badBin));
    expect(badProbes).toHaveLength(1);
    expect(badProbes[0].args).toContain('matroska');
  });

  it('keeps an incomplete YouTube upload pending and reuses the saved session after restart', async () => {
    const mediaRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'voutio-youtube-session-'));
    cleanups.push(() => fs.rm(mediaRoot, { recursive: true, force: true }));
    const secret = 'fixture-secret-only-for-local-tests';
    const app = http.createServer(async (req, res) => {
      for await (const _ of req) { /* Drain the request body. */ }
      if (req.method === 'POST') {
        starts += 1;
        res.writeHead(200, { Location: `${base}/mock-session` }).end();
      } else {
        ranges.push(String(req.headers['content-range']));
        if (complete) res.writeHead(201).end(JSON.stringify({ id: 'confirmed-video' }));
        else res.writeHead(308).end();
      }
    });
    let starts = 0;
    let complete = false;
    const ranges: string[] = [];
    await new Promise<void>((resolve) => app.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
    cleanups.push(() => new Promise<void>((resolve) => app.close(() => resolve())));
    let daemon = createVoutioMediaServer({ mediaRoot, secret, youtubeUploadBaseUrl: base, disableFfmpeg: true });
    cleanups.push(() => daemon.stop());
    const listen = async () => {
      await new Promise<void>((resolve) => daemon.server.listen(0, '127.0.0.1', resolve));
      return `http://127.0.0.1:${(daemon.server.address() as AddressInfo).port}`;
    };
    let mediaBase = await listen();
    await fs.writeFile(path.join(mediaRoot, 'objects', 'med_ytresume.bin'), Buffer.alloc(1024));
    const upload = () => fetch(`${mediaBase}/internal/youtube/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Voutio-Media-Secret': secret },
      body: JSON.stringify({ mediaId: 'med_ytresume', accessToken: 'local-mock-token', uploadKey: 'test-post/revision' })
    });
    expect((await upload()).status).toBe(502);
    expect(ranges).toEqual(Array(4).fill('bytes 0-1023/1024'));
    await daemon.stop();
    daemon = createVoutioMediaServer({ mediaRoot, secret, youtubeUploadBaseUrl: base, disableFfmpeg: true });
    mediaBase = await listen();
    complete = true;
    expect(await (await upload()).json()).toMatchObject({ ok: true, data: { id: 'confirmed-video' } });
    expect(await (await upload()).json()).toMatchObject({ ok: true, data: { id: 'confirmed-video' } });
    expect(starts).toBe(1);
    expect(ranges.slice(4)).toEqual(['bytes */1024']);
  });

  it('replaces an expired YouTube resumable session on HTTP 404 instead of failing retries permanently', async () => {
    const mediaRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'voutio-youtube-expired-'));
    cleanups.push(() => fs.rm(mediaRoot, { recursive: true, force: true }));
    const secret = 'fixture-secret-only-for-local-tests';
    let starts = 0;
    let expireFirstSession = false;
    const app = http.createServer(async (req, res) => {
      for await (const _ of req) { /* Drain body */ }
      if (req.method === 'POST') {
        starts += 1;
        res.writeHead(200, { Location: `${base}/mock-session-${starts}` }).end();
        return;
      }
      if (req.url === '/mock-session-1') {
        if (expireFirstSession) {
          res.writeHead(404).end('Session expired');
        } else {
          res.writeHead(308).end();
        }
        return;
      }
      res.writeHead(201).end(JSON.stringify({ id: 'recovered-video' }));
    });
    await new Promise<void>((resolve) => app.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
    cleanups.push(() => new Promise<void>((resolve) => app.close(() => resolve())));
    const daemon = createVoutioMediaServer({ mediaRoot, secret, youtubeUploadBaseUrl: base, disableFfmpeg: true });
    cleanups.push(() => daemon.stop());
    await new Promise<void>((resolve) => daemon.server.listen(0, '127.0.0.1', resolve));
    const mediaBase = `http://127.0.0.1:${(daemon.server.address() as AddressInfo).port}`;
    await fs.writeFile(path.join(mediaRoot, 'objects', 'med_ytexpired.bin'), Buffer.alloc(1024));

    const upload = () => fetch(`${mediaBase}/internal/youtube/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Voutio-Media-Secret': secret },
      body: JSON.stringify({ mediaId: 'med_ytexpired', accessToken: 'local-mock-token', uploadKey: 'channel-a/post/rev' })
    });

    expect((await upload()).status).toBe(502);
    expireFirstSession = true;
    expect(await (await upload()).json()).toMatchObject({ ok: true, data: { id: 'recovered-video' } });
    expect(await (await upload()).json()).toMatchObject({ ok: true, data: { id: 'recovered-video' } });
    expect(starts).toBe(2);
  });

  it('completes hybrid direct + Worker-proxied multipart MP4 upload, 206 Range streaming, ETag 304, single-shot PDF, and 302 redirect', async () => {
    const mediaSrv = await startTempMediaServer();
    const repo = new MemoryPlatformRepository();
    const app = await buildApp(repo, {
      MEDIA_SERVER_URL: mediaSrv.baseUrl,
      MEDIA_SERVER_SECRET: mediaSrv.secret,
      APP_ENCRYPTION_KEY: 'different_key_for_d1_encryption_32chars_ok'
    });
    cleanups.push(() => app.close());

    const reg = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/register',
      payload: { name: 'VPS Owner', email: 'vps@voution.app', password: 'StrongPassword99!' }
    });
    const cookie = extractCookie(reg.headers['set-cookie']);
    const status = await app.inject({ method: 'GET', url: '/api/admin/userstatus', headers: { cookie } });
    const blogId = status.json().brands[0].blogId as number;

    const otherReg = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/register',
      payload: { name: 'Other Tenant', email: 'other-vps@voution.app', password: 'StrongPassword99!' }
    });
    const otherCookie = extractCookie(otherReg.headers['set-cookie']);

    // 1. Capabilities advertise backend='vps' + directUploadBaseUrl
    const caps = await app.inject({
      method: 'GET',
      url: '/api/v2/media/capabilities',
      headers: { cookie }
    });
    expect(caps.statusCode).toBe(200);
    expect(caps.json().data).toMatchObject({
      backend: 'vps',
      r2Bound: false,
      vpsBound: true,
      multipartSupported: true,
      directUploadBaseUrl: mediaSrv.baseUrl
    });

    // 2. Unauthorized internal PUT rejected 401
    const unauth = await fetch(`${mediaSrv.baseUrl}/internal/objects/med_bad001`, {
      method: 'PUT',
      headers: { 'Content-Type': 'image/png' },
      body: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    });
    expect(unauth.status).toBe(401);

    // 3. Init multipart via Worker
    const part1 = new Uint8Array(8 * 1024 * 1024);
    part1.set([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
    const part2 = new Uint8Array([0x56, 0x4f, 0x55, 0x54, 0x49, 0x4f, 0x32, 0x36]); // VOUTION26
    const init = await app.inject({
      method: 'POST',
      url: '/api/v2/media/multipart/init',
      headers: { cookie },
      payload: {
        blogId,
        filename: 'reel-4k.mp4',
        mimeType: 'video/mp4',
        totalBytes: part1.byteLength + part2.byteLength
      }
    });
    expect(init.statusCode).toBe(200);
    const { id: mediaId, uploadId, uploadToken, directUploadBaseUrl, backend } = init.json().data;
    expect(backend).toBe('vps');
    expect(directUploadBaseUrl).toBe(mediaSrv.baseUrl);

    // Tampered token rejected 401 on direct VPS endpoint
    const badTok = await fetch(`${mediaSrv.baseUrl}/multipart/${uploadId}/part/1`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream', 'X-Upload-Token': `${uploadToken}x` },
      body: part1
    });
    expect(badTok.status).toBe(401);

    // Spoofed magic bytes rejected 400 on direct Part 1
    const badMagic = await fetch(`${mediaSrv.baseUrl}/multipart/${uploadId}/part/1`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream', 'X-Upload-Token': uploadToken },
      body: new TextEncoder().encode('<html>not-video</html>')
    });
    expect(badMagic.status).toBe(400);

    const overflow = await fetch(mediaSrv.baseUrl + '/multipart/' + uploadId + '/part/3', {
      method: 'PUT', headers: { 'X-Upload-Token': uploadToken }, body: part2
    });
    expect(overflow.status).toBe(400);
    // Upload Part 1 DIRECTLY to VPS (with browser Origin CORS verification)
    const directP1 = await fetch(`${mediaSrv.baseUrl}/multipart/${uploadId}/part/1`, {
      method: 'PUT',
      headers: {
        Origin: 'https://beeloftmetric.biz.id',
        'Content-Type': 'application/octet-stream',
        'X-Upload-Token': uploadToken
      },
      body: part1
    });
    expect(directP1.status).toBe(200);
    expect(directP1.headers.get('access-control-allow-origin')).toBe('https://beeloftmetric.biz.id');
    const p1Data = (await directP1.json()) as { data: { partNumber: number; etag: string } };

    // Upload Part 2 via Worker proxy route
    const proxiedP2 = await app.inject({
      method: 'PUT',
      url: `/api/v2/media/multipart/${uploadId}/part/2`,
      headers: {
        cookie,
        'content-type': 'application/octet-stream',
        'x-upload-token': uploadToken
      },
      payload: Buffer.from(part2)
    });
    expect(proxiedP2.statusCode).toBe(200);
    const p2Etag = proxiedP2.json().data.etag as string;

    // Cross-tenant complete MUST be rejected
    const hijackComplete = await app.inject({
      method: 'POST',
      url: `/api/v2/media/multipart/${uploadId}/complete`,
      headers: { cookie: otherCookie, 'x-upload-token': uploadToken },
      payload: {
        parts: [
          { partNumber: 1, etag: p1Data.data.etag },
          { partNumber: 2, etag: p2Etag }
        ]
      }
    });
    expect([403, 404]).toContain(hijackComplete.statusCode);

    // ETag mismatch rejected 400
    const badEtag = await app.inject({
      method: 'POST',
      url: `/api/v2/media/multipart/${uploadId}/complete`,
      headers: { cookie, 'x-upload-token': uploadToken },
      payload: {
        parts: [
          { partNumber: 1, etag: '"wrong-etag"' },
          { partNumber: 2, etag: p2Etag }
        ]
      }
    });
    expect(badEtag.statusCode).toBe(400);

    // Complete multipart cleanly
    const done = await app.inject({
      method: 'POST',
      url: `/api/v2/media/multipart/${uploadId}/complete`,
      headers: { cookie, 'x-upload-token': uploadToken },
      payload: {
        parts: [
          { partNumber: 2, etag: p2Etag },
          { partNumber: 1, etag: p1Data.data.etag }
        ]
      }
    });
    expect(done.statusCode).toBe(200);
    expect(done.json().data.storage).toBe('vps');
    expect(done.json().data.url).toBe(`${mediaSrv.baseUrl}/m/${mediaId}.mp4`);
    expect(done.json().data.sizeBytes).toBe(8388616);

    // Public Range 206 streaming + ETag 304 + 416 + path traversal 404
    const rng = await fetch(`${mediaSrv.baseUrl}/m/${mediaId}.mp4`, {
      headers: { Range: 'bytes=8388608-8388615' }
    });
    expect(rng.status).toBe(206);
    expect(rng.headers.get('cache-control')).toBe('public, no-cache');
    expect(rng.headers.get('content-range')).toBe('bytes 8388608-8388615/8388616');
    expect(rng.headers.get('accept-ranges')).toBe('bytes');
    expect(await rng.text()).toBe('VOUTIO26');

    const etag = rng.headers.get('etag')!;
    const notMod = await fetch(`${mediaSrv.baseUrl}/m/${mediaId}.mp4`, {
      headers: { 'If-None-Match': etag }
    });
    expect(notMod.status).toBe(304);

    const oob = await fetch(`${mediaSrv.baseUrl}/m/${mediaId}.mp4`, {
      headers: { Range: 'bytes=9000000-9000010' }
    });
    expect(oob.status).toBe(416);

    const trav = await fetch(`${mediaSrv.baseUrl}/m/..%2fetc%2fpasswd`);
    expect(trav.status).toBe(404);

    // Worker /api/v2/media/:id redirects (302) directly to VPS public URL
    const redir = await app.inject({ method: 'GET', url: `/api/v2/media/${mediaId}` });
    expect(redir.statusCode).toBe(302);
    expect(redir.headers.location).toBe(`${mediaSrv.baseUrl}/m/${mediaId}.mp4`);

    // 4. Single-shot PDF upload routes to VPS
    const pdfB64 = Buffer.from('%PDF-1.7 Voution Carousel').toString('base64');
    const upPdf = await app.inject({
      method: 'POST',
      url: '/api/v2/media/upload',
      headers: { cookie },
      payload: { blogId, filename: 'deck.pdf', mimeType: 'application/pdf', dataBase64: pdfB64 }
    });
    expect(upPdf.statusCode).toBe(200);
    expect(upPdf.json().data.storage).toBe('vps');
    expect(upPdf.json().data.mediaType).toBe('DOCUMENT');
    const pdfGet = await fetch(upPdf.json().data.url);
    expect(pdfGet.status).toBe(200);
    expect(pdfGet.headers.get('content-type')).toBe('application/pdf');
    expect(pdfGet.headers.get('content-security-policy')).toContain('sandbox');

    // 5. Public /health returns minimal status; detailed telemetry requires the internal secret (LOW-29)
    const publicHealth = (await (await fetch(`${mediaSrv.baseUrl}/health`)).json()) as Record<string, unknown>;
    expect(publicHealth).toEqual({ ok: true, service: 'voutio-media' });

    const authedHealth = (await (
      await fetch(`${mediaSrv.baseUrl}/health`, {
        headers: { 'X-Voutio-Media-Secret': mediaSrv.secret }
      })
    ).json()) as Record<string, unknown>;
    expect(authedHealth.ok).toBe(true);
    expect(authedHealth.objectCount).toBe(2);
    expect(JSON.stringify(authedHealth)).not.toContain(mediaSrv.secret);
  });

  it('enforces 507 Insufficient Storage hard quota before filling the volume', async () => {
    const mediaSrv = await startTempMediaServer({ maxStorageBytes: 16 });
    const repo = new MemoryPlatformRepository();
    const app = await buildApp(repo, {
      MEDIA_SERVER_URL: mediaSrv.baseUrl,
      MEDIA_SERVER_SECRET: mediaSrv.secret
    });
    cleanups.push(() => app.close());

    const reg = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/register',
      payload: { name: 'Quota User', email: 'quota@voution.app', password: 'StrongPassword99!' }
    });
    const cookie = extractCookie(reg.headers['set-cookie']);
    const status = await app.inject({ method: 'GET', url: '/api/admin/userstatus', headers: { cookie } });
    const blogId = status.json().brands[0].blogId as number;

    const initOver = await app.inject({
      method: 'POST',
      url: '/api/v2/media/multipart/init',
      headers: { cookie },
      payload: { blogId, filename: 'big.mp4', mimeType: 'video/mp4', totalBytes: 1024 }
    });
    expect(initOver.statusCode).toBe(507);
    expect(initOver.json().code).toBe('STORAGE_FULL');
  });
});
