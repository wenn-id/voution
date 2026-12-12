import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildBrowserTestApp as buildApp } from './testBrowserApp.js';
import { parsePlannerBulkCsv } from '../services/csvBulkImport.js';
import { matchesMediaMagicBytes, parseHttpByteRange } from '../services/media.js';
import { isValidTelegramBotToken, parseDiscordWebhookUrl } from '../services/oauthFlow.js';
import { computePlannerPostRevision } from '../services/plannerRevision.js';
import {
  NETWORK_PUBLISH_CAPABILITIES,
  publishPostToConnectedNetworks,
  validatePostDestinationCapabilities
} from '../services/socialPublish.js';
import { MemoryPlatformRepository } from '../storage/memoryRepository.js';
import type {
  PlannerPost,
  R2BucketLike,
  R2MultipartUploadLike,
  R2ObjectBodyLike,
  R2UploadedPartLike
} from '../types.js';

function extractCookie(raw: string | string[] | undefined): string {
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return list.map((c) => c.split(';')[0]).join('; ');
}

function createMockR2Bucket(): {
  bucket: R2BucketLike;
  objects: Map<string, { bytes: Uint8Array; contentType?: string }>;
  aborted: string[];
} {
  const objects = new Map<string, { bytes: Uint8Array; contentType?: string }>();
  const uploads = new Map<
    string,
    { key: string; contentType?: string; parts: Map<number, { bytes: Uint8Array; etag: string }> }
  >();
  const aborted: string[] = [];
  let seq = 0;

  const makeHandle = (key: string, uploadId: string): R2MultipartUploadLike => ({
    key,
    uploadId,
    async uploadPart(partNumber, value) {
      const entry = uploads.get(uploadId);
      if (!entry || entry.key !== key) throw new Error('Multipart upload not found');
      const bytes =
        value instanceof Uint8Array
          ? new Uint8Array(value)
          : value instanceof ArrayBuffer
            ? new Uint8Array(value)
            : typeof value === 'string'
              ? new TextEncoder().encode(value)
              : new Uint8Array((value as ArrayBufferView).buffer);
      const etag = `etag-p${partNumber}-${bytes.byteLength}`;
      entry.parts.set(partNumber, { bytes, etag });
      return { partNumber, etag };
    },
    async abort() {
      uploads.delete(uploadId);
      aborted.push(uploadId);
    },
    async complete(uploadedParts: R2UploadedPartLike[]) {
      const entry = uploads.get(uploadId);
      if (!entry || entry.key !== key) throw new Error('Multipart upload not found');
      const chunks: Uint8Array[] = [];
      let total = 0;
      for (const p of uploadedParts) {
        const stored = entry.parts.get(p.partNumber);
        if (!stored || stored.etag !== p.etag) throw new Error(`Part mismatch ${p.partNumber}`);
        chunks.push(stored.bytes);
        total += stored.bytes.byteLength;
      }
      const joined = new Uint8Array(total);
      let offset = 0;
      for (const c of chunks) {
        joined.set(c, offset);
        offset += c.byteLength;
      }
      objects.set(key, { bytes: joined, contentType: entry.contentType });
      uploads.delete(uploadId);
      return { key, size: total };
    }
  });

  const bucket: R2BucketLike = {
    async put(key, value, options) {
      const bytes =
        value instanceof Uint8Array
          ? new Uint8Array(value)
          : value instanceof ArrayBuffer
            ? new Uint8Array(value)
            : new TextEncoder().encode(value);
      objects.set(key, { bytes, contentType: options?.httpMetadata?.contentType });
    },
    async get(key, options): Promise<R2ObjectBodyLike | null> {
      const found = objects.get(key);
      if (!found) return null;
      const slice = options?.range
        ? found.bytes.subarray(
            options.range.offset,
            options.range.offset + options.range.length
          )
        : found.bytes;
      return {
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(slice);
            controller.close();
          }
        }),
        size: found.bytes.byteLength,
        httpMetadata: found.contentType ? { contentType: found.contentType } : undefined,
        range: options?.range,
        async arrayBuffer() {
          throw new Error('R2 responses must stream the body');
        }
      };
    },
    async delete(key) {
      objects.delete(key);
    },
    async createMultipartUpload(key, options) {
      seq += 1;
      const uploadId = `mp_${seq}`;
      uploads.set(uploadId, {
        key,
        contentType: options?.httpMetadata?.contentType,
        parts: new Map()
      });
      return makeHandle(key, uploadId);
    },
    resumeMultipartUpload(key, uploadId) {
      return makeHandle(key, uploadId);
    }
  };

  return { bucket, objects, aborted };
}

async function registerAndGetContext(repo: MemoryPlatformRepository, email: string, env?: Record<string, unknown>) {
  const app = await buildApp(repo, env);
  const reg = await app.inject({
    method: 'POST',
    url: '/api/v2/auth/register',
    payload: { name: 'Creator Tester', email, password: 'StrongPassword99!' }
  });
  const cookie = extractCookie(reg.headers['set-cookie']);
  const status = await app.inject({
    method: 'GET',
    url: '/api/admin/userstatus',
    headers: { cookie }
  });
  const json = status.json();
  return { app, cookie, userId: json.userId as number, blogId: json.brands[0].blogId as number };
}

describe('Phase 2: 11-Platform Publishing Parity, R2 Multipart, CSV Bulk Import & Idea Board', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('validates Discord webhook SSRF allowlist, Telegram bot token regex, magic bytes, and HTTP byte ranges', () => {
    expect(
      parseDiscordWebhookUrl(
        'https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz123456'
      )
    ).toEqual({
      cleanUrl: 'https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz123456',
      webhookId: '123456789012345678'
    });
    expect(
      parseDiscordWebhookUrl(
        'http://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz123456'
      )
    ).toBeNull();
    expect(
      parseDiscordWebhookUrl(
        'https://evil.example/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz123456'
      )
    ).toBeNull();
    expect(parseDiscordWebhookUrl('https://127.0.0.1/api/webhooks/123456789012345678/abc')).toBeNull();

    expect(isValidTelegramBotToken('123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw')).toBe(true);
    expect(isValidTelegramBotToken('not-a-bot-token')).toBe(false);

    // PDF, MOV, MP4 magic bytes
    expect(matchesMediaMagicBytes('application/pdf', new TextEncoder().encode('%PDF-1.7\n'))).toBe(true);
    expect(matchesMediaMagicBytes('application/pdf', new TextEncoder().encode('<html>bad'))).toBe(false);
    expect(
      matchesMediaMagicBytes('video/quicktime', new Uint8Array([0, 0, 0, 20, 0x66, 0x74, 0x79, 0x70]))
    ).toBe(true);
    expect(
      matchesMediaMagicBytes('video/mp4', new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70]))
    ).toBe(true);

    expect(parseHttpByteRange('bytes=0-7', 100)).toEqual({ start: 0, end: 7, length: 8 });
    expect(parseHttpByteRange('bytes=90-', 100)).toEqual({ start: 90, end: 99, length: 10 });
    expect(parseHttpByteRange('bytes=-5', 100)).toEqual({ start: 95, end: 99, length: 5 });
    expect(parseHttpByteRange('bytes=200-250', 100)).toBe('invalid');
    expect(parseHttpByteRange('bytes=0-1, 4-5', 100)).toBe('invalid');
  });

  it('gates R2 multipart cleanly with 501 when MEDIA_BUCKET is absent, and executes full multipart + 206 Range when bound', async () => {
    const repoNoR2 = new MemoryPlatformRepository();
    const ctxNoR2 = await registerAndGetContext(repoNoR2, 'nor2@voution.app');
    const capsOff = await ctxNoR2.app.inject({
      method: 'GET',
      url: '/api/v2/media/capabilities',
      headers: { cookie: ctxNoR2.cookie }
    });
    expect(capsOff.statusCode).toBe(200);
    expect(capsOff.json().data.r2Bound).toBe(false);
    expect(capsOff.json().data.multipartSupported).toBe(false);

    const initOff = await ctxNoR2.app.inject({
      method: 'POST',
      url: '/api/v2/media/multipart/init',
      headers: { cookie: ctxNoR2.cookie },
      payload: {
        blogId: ctxNoR2.blogId,
        filename: 'reel.mp4',
        mimeType: 'video/mp4',
        totalBytes: 50 * 1024 * 1024
      }
    });
    expect(initOff.statusCode).toBe(501);
    expect(initOff.json().code).toBe('R2_NOT_CONFIGURED');
    await ctxNoR2.app.close();

    // Now test with mock R2Bucket supporting multipart + Range
    const mockR2 = createMockR2Bucket();
    const repo = new MemoryPlatformRepository();
    const encKey = 'test_encryption_key_32_characters_minimum_ok';
    const ctx = await registerAndGetContext(repo, 'r2owner@voution.app', {
      MEDIA_BUCKET: mockR2.bucket,
      APP_ENCRYPTION_KEY: encKey
    });

    // Register a second user to verify cross-tenant uploadToken rejection
    const otherReg = await ctx.app.inject({
      method: 'POST',
      url: '/api/v2/auth/register',
      payload: { name: 'Other', email: 'other@voution.app', password: 'StrongPassword99!' }
    });
    const otherCookie = extractCookie(otherReg.headers['set-cookie']);

    const part1 = new Uint8Array(8 * 1024 * 1024);
    part1.set([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
    const part2 = new Uint8Array([0xde, 0xad, 0xbe, 0xef, 0x01, 0x02, 0x03, 0x04]);

    const initRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v2/media/multipart/init',
      headers: { cookie: ctx.cookie },
      payload: {
        blogId: ctx.blogId,
        filename: 'launch.mp4',
        mimeType: 'video/mp4',
        totalBytes: part1.byteLength + part2.byteLength
      }
    });
    expect(initRes.statusCode).toBe(200);
    const { uploadId, uploadToken, id: mediaId } = initRes.json().data;

    // Cross-tenant upload attempt MUST be rejected
    const hijack = await ctx.app.inject({
      method: 'PUT',
      url: `/api/v2/media/multipart/${uploadId}/part/1`,
      headers: {
        cookie: otherCookie,
        'content-type': 'application/octet-stream',
        'x-upload-token': uploadToken
      },
      payload: Buffer.from(part1)
    });
    // Cross-tenant upload attempt MUST be rejected (404 non-enumeration or 403 forbidden)
    expect([403, 404]).toContain(hijack.statusCode);

    // Invalid magic bytes on Part 1 MUST be rejected
    const badMagic = await ctx.app.inject({
      method: 'PUT',
      url: `/api/v2/media/multipart/${uploadId}/part/1`,
      headers: {
        cookie: ctx.cookie,
        'content-type': 'application/octet-stream',
        'x-upload-token': uploadToken
      },
      payload: Buffer.from('not-an-mp4-header')
    });
    expect(badMagic.statusCode).toBe(400);

    // Upload valid parts 1 and 2
    const up1 = await ctx.app.inject({
      method: 'PUT',
      url: `/api/v2/media/multipart/${uploadId}/part/1`,
      headers: {
        cookie: ctx.cookie,
        'content-type': 'application/octet-stream',
        'x-upload-token': uploadToken
      },
      payload: Buffer.from(part1)
    });
    expect(up1.statusCode).toBe(200);

    const up2 = await ctx.app.inject({
      method: 'PUT',
      url: `/api/v2/media/multipart/${uploadId}/part/2`,
      headers: {
        cookie: ctx.cookie,
        'content-type': 'application/octet-stream',
        'x-upload-token': uploadToken
      },
      payload: Buffer.from(part2)
    });
    expect(up2.statusCode).toBe(200);

    const missing = await ctx.app.inject({
      method: 'POST',
      url: `/api/v2/media/multipart/${uploadId}/complete`,
      headers: { cookie: ctx.cookie, 'x-upload-token': uploadToken },
      payload: {
        parts: [
          { partNumber: 2, etag: up2.json().data.etag },
        ]
      }
    });
    expect(missing.statusCode).toBe(400);
    const done = await ctx.app.inject({
      method: 'POST',
      url: `/api/v2/media/multipart/${uploadId}/complete`,
      headers: { cookie: ctx.cookie, 'x-upload-token': uploadToken },
      payload: {
        parts: [
          { partNumber: 2, etag: up2.json().data.etag },
          { partNumber: 1, etag: up1.json().data.etag }
        ]
      }
    });
    expect(done.statusCode).toBe(200);
    expect(done.json().data.storage).toBe('r2');
    expect(done.json().data.mediaType).toBe('VIDEO');

    // HTTP Range 206 Partial Content check
    const rangeRes = await ctx.app.inject({
      method: 'GET',
      url: `/api/v2/media/${mediaId}`,
      headers: { range: 'bytes=4-11' }
    });
    expect(rangeRes.statusCode).toBe(206);
    expect(rangeRes.headers['accept-ranges']).toBe('bytes');
    expect(rangeRes.headers['content-range']).toBe('bytes 4-11/8388616');
    expect(rangeRes.rawPayload.toString('ascii')).toBe('ftypisom');

    // Out-of-bounds range -> 416
    const badRange = await ctx.app.inject({
      method: 'GET',
      url: `/api/v2/media/${mediaId}`,
      headers: { range: 'bytes=9000000-9000010' }
    });
    expect(badRange.statusCode).toBe(416);

    // Abort flow check
    const initAbort = await ctx.app.inject({
      method: 'POST',
      url: '/api/v2/media/multipart/init',
      headers: { cookie: ctx.cookie },
      payload: {
        blogId: ctx.blogId,
        filename: 'cancel.pdf',
        mimeType: 'application/pdf',
        totalBytes: 1024
      }
    });
    const abortId = initAbort.json().data.uploadId;
    const abortTok = initAbort.json().data.uploadToken;
    const abortedRes = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v2/media/multipart/${abortId}`,
      headers: { cookie: ctx.cookie, 'x-upload-token': abortTok }
    });
    expect(abortedRes.statusCode).toBe(200);
    expect(mockR2.aborted).toContain(abortId);

    await ctx.app.close();
  });

  it('exposes all 11 live publishing platforms and executes TikTok, YouTube Shorts, IG Story/Collab, Threads multi-part, LinkedIn PDF, Pinterest, Telegram & Discord', async () => {
    expect(Object.keys(NETWORK_PUBLISH_CAPABILITIES).sort()).toEqual([
      'bluesky',
      'discord',
      'facebook',
      'instagram',
      'linkedin',
      'pinterest',
      'telegram',
      'threads',
      'tiktok',
      'twitter',
      'youtube'
    ]);

    const repo = new MemoryPlatformRepository();
    const ctx = await registerAndGetContext(repo, 'pub11@voution.app');
    const userRow = (await repo.getUserById(ctx.userId))!;

    // Store credentials for all tested Phase 2 networks
    const saveCred = (network: PlannerPost['networks'][number], accessToken: string, accountId: string) =>
      repo.saveOAuthCredential({
        blogId: ctx.blogId,
        userId: ctx.userId,
        network,
        accessToken,
        refreshToken: null,
        expiresAt: new Date(Date.now() + 86400_000).toISOString(),
        accountId,
        accountHandle: `@${network}_acct`,
        updatedAt: new Date().toISOString()
      });

    await saveCred('tiktok', 'tt_tok', 'tt_1');
    await saveCred('youtube', 'yt_tok', 'UC123');
    await saveCred('instagram', 'ig_tok', '178414001');
    await saveCred('threads', 'th_tok', 'th_1');
    await saveCred('linkedin', 'li_tok', 'member123');
    await saveCred('pinterest', 'pin_tok', 'board_default');
    await saveCred('telegram', 'tgbot:123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw', '-100999888');
    await saveCred(
      'discord',
      'dcwh:https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz123456',
      '123456789012345678'
    );

    // Seed internal PDF and MP4 media assets so YouTube and LinkedIn load directly without loopback HTTP
    const pdfBytes = new TextEncoder().encode('%PDF-1.7 fake carousel deck');
    await repo.saveMediaAsset({
      id: 'med_pdf1',
      userId: ctx.userId,
      blogId: ctx.blogId,
      r2Key: `brands/${ctx.blogId}/med_pdf1.pdf`,
      mimeType: 'application/pdf',
      sizeBytes: pdfBytes.byteLength,
      filename: 'deck.pdf',
      dataBase64: Buffer.from(pdfBytes).toString('base64'),
      createdAt: new Date().toISOString()
    });
    const mp4Bytes = new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
    await repo.saveMediaAsset({
      id: 'med_vid1',
      userId: ctx.userId,
      blogId: ctx.blogId,
      r2Key: `brands/${ctx.blogId}/med_vid1.mp4`,
      mimeType: 'video/mp4',
      sizeBytes: mp4Bytes.byteLength,
      filename: 'short.mp4',
      dataBase64: Buffer.from(mp4Bytes).toString('base64'),
      createdAt: new Date().toISOString()
    });

    const calls: Array<{ url: string; method: string; body?: string }> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method || 'GET').toUpperCase();
      const bodyStr = typeof init?.body === 'string' ? init.body : undefined;
      calls.push({ url, method, body: bodyStr });

      if (url.includes('open.tiktokapis.com')) {
        return new Response(JSON.stringify({ data: { publish_id: 'tt_pub_99' }, error: { code: 'ok' } }), {
          status: 200
        });
      }
      if (url.includes('googleapis.com/upload/youtube/v3/videos')) {
        return new Response('', {
          status: 200,
          headers: { location: 'https://www.googleapis.com/upload/youtube/v3/session/abc' }
        });
      }
      if (url.includes('googleapis.com/upload/youtube/v3/session/abc')) {
        return new Response(JSON.stringify({ id: 'yt_short_77' }), { status: 200 });
      }
      if (url.includes('graph.facebook.com') && url.includes('/media_publish')) {
        return new Response(JSON.stringify({ id: 'ig_live_55' }), { status: 200 });
      }
      if (url.includes('graph.facebook.com') && url.includes('/comments')) {
        return new Response(JSON.stringify({ id: 'ig_fc_1' }), { status: 200 });
      }
      if (url.includes('graph.facebook.com') && url.includes('fields=status_code')) {
        return new Response(JSON.stringify({ status_code: 'FINISHED' }), { status: 200 });
      }
      if (url.includes('graph.facebook.com') && url.includes('/media')) {
        return new Response(JSON.stringify({ id: 'ig_cnt_1' }), { status: 200 });
      }
      if (url.includes('graph.threads.net/v1.0/me/threads_publish')) {
        return new Response(JSON.stringify({ id: `th_pub_${calls.length}` }), { status: 200 });
      }
      if (url.includes('graph.threads.net/v1.0/me/threads?')) {
        return new Response(JSON.stringify({ id: `th_cnt_${calls.length}` }), { status: 200 });
      }
      if (url.includes('api.linkedin.com/rest/documents')) {
        return new Response(
          JSON.stringify({
            value: { uploadUrl: 'https://api.linkedin.com/upload/doc/1', document: 'urn:li:document:999' }
          }),
          { status: 200 }
        );
      }
      if (url.includes('api.linkedin.com/upload/doc/1')) {
        return new Response('', { status: 201 });
      }
      if (url.includes('api.linkedin.com/rest/posts')) {
        return new Response(JSON.stringify({ id: 'urn:li:share:888' }), {
          status: 201,
          headers: { 'x-restli-id': 'urn:li:share:888' }
        });
      }
      if (url.includes('api.pinterest.com/v5/pins')) {
        return new Response(JSON.stringify({ id: 'pin_555' }), { status: 201 });
      }
      if (url.includes('api.telegram.org/bot')) {
        return new Response(JSON.stringify({ ok: true, result: { message_id: 42 } }), { status: 200 });
      }
      if (url.includes('discord.com/api/webhooks/')) {
        return new Response(JSON.stringify({ id: 'dc_msg_777' }), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    });

    // 1. Video post across TikTok (DRAFT_INBOX), YouTube (Shorts), Instagram (REELS + collab + firstComment)
    const vidPost: PlannerPost = {
      id: 'pln-vid-1',
      blogId: ctx.blogId,
      scheduledAt: new Date().toISOString(),
      text: 'Shipping Voution Phase 2 today',
      firstComment: 'Full docs at /docs',
      media: [{ id: 'med_vid1', url: 'https://beeloftmetric.biz.id/api/v2/media/med_vid1', type: 'VIDEO' }],
      networks: ['tiktok', 'youtube', 'instagram'],
      status: 'SCHEDULED',
      notes: '',
      networkOverrides: {
        tiktok: { mode: 'DRAFT_INBOX', firstComment: '' },
        youtube: { title: 'Voution Phase 2 Demo', isShort: true, privacyLevel: 'unlisted', firstComment: '' },
        instagram: { igPlacement: 'REELS', collaborators: ['partner_id'] }
      }
    };
    const vidRes = await publishPostToConnectedNetworks({
      repo,
      workspace: userRow.workspace,
      post: vidPost
    });
    expect(vidRes.allSucceeded).toBe(true);
    expect(calls.some((c) => c.url.includes('/inbox/video/init/'))).toBe(true);
    const ytInit = calls.find((c) => c.url.includes('uploadType=resumable'));
    expect(ytInit?.body).toContain('#Shorts');
    expect(calls.some((c) => c.url.includes('/ig_live_55/comments'))).toBe(true);

    // 2. Threads 3-part multi-part thread chained with reply_to_id (reject > 11 parts!)
    const overThreads = validatePostDestinationCapabilities(
      {
        text: 'Root',
        firstComment: '',
        media: [],
        networkOverrides: { threads: { threadParts: Array.from({ length: 12 }, (_, i) => `P${i + 1}`) } }
      },
      'threads'
    );
    expect(overThreads.ok).toBe(false);
    if (!overThreads.ok) expect(overThreads.unsupportedParts).toContain('thread_parts');

    const thPost: PlannerPost = {
      id: 'pln-th-3',
      blogId: ctx.blogId,
      scheduledAt: new Date().toISOString(),
      text: 'Root fallback',
      firstComment: '',
      media: [],
      networks: ['threads'],
      status: 'SCHEDULED',
      notes: '',
      networkOverrides: {
        threads: { threadParts: ['Part 1', 'Part 2', 'Part 3'], threadDelaySeconds: 0 }
      }
    };
    const thRes = await publishPostToConnectedNetworks({ repo, workspace: userRow.workspace, post: thPost });
    expect(thRes.allSucceeded).toBe(true);
    expect(thRes.deliveryResults[0].detail).toContain('3-part thread');
    const thCreates = calls.filter((c) => c.url.includes('graph.threads.net/v1.0/me/threads?'));
    expect(thCreates).toHaveLength(3);
    expect(thCreates[1].url).toContain('reply_to_id=');
    expect(thCreates[2].url).toContain('reply_to_id=');

    // 3. LinkedIn PDF carousel + Telegram sendDocument + Discord webhook
    const pdfPost: PlannerPost = {
      id: 'pln-pdf-1',
      blogId: ctx.blogId,
      scheduledAt: new Date().toISOString(),
      text: 'Download our 2026 playbook',
      firstComment: '',
      media: [{ id: 'med_pdf1', url: 'https://beeloftmetric.biz.id/api/v2/media/med_pdf1', type: 'DOCUMENT', title: 'Playbook 2026' }],
      networks: ['linkedin', 'telegram', 'discord'],
      status: 'SCHEDULED',
      notes: '',
      networkOverrides: {
        linkedin: { title: 'Voution Playbook 2026' },
        discord: { embedTitle: 'New Playbook Released', username: 'Voution Bot' }
      }
    };
    const pdfRes = await publishPostToConnectedNetworks({ repo, workspace: userRow.workspace, post: pdfPost });
    expect(pdfRes.allSucceeded).toBe(true);
    expect(calls.some((c) => c.url.includes('api.linkedin.com/rest/posts') && c.body?.includes('urn:li:document:999'))).toBe(true);
    expect(calls.some((c) => c.url.includes('/sendDocument'))).toBe(true);
    expect(calls.some((c) => c.url.includes('discord.com/api/webhooks/') && c.body?.includes('New Playbook Released'))).toBe(true);

    // 4. Pinterest Pin + IG Story + TikTok photo carousel
    const imgPost: PlannerPost = {
      id: 'pln-img-1',
      blogId: ctx.blogId,
      scheduledAt: new Date().toISOString(),
      text: 'Fresh seasonal lookbook',
      firstComment: '',
      media: [
        { url: 'https://cdn.example.com/1.jpg', type: 'IMAGE' },
        { url: 'https://cdn.example.com/2.jpg', type: 'IMAGE' }
      ],
      networks: ['pinterest', 'instagram', 'tiktok'],
      status: 'SCHEDULED',
      notes: '',
      networkOverrides: {
        pinterest: { boardId: 'board_99', title: 'Lookbook', link: 'https://voution.app' },
        instagram: { igPlacement: 'STORY' },
        tiktok: { mode: 'DIRECT_POST', privacyLevel: 'PUBLIC_TO_EVERYONE' }
      }
    };
    const imgRes = await publishPostToConnectedNetworks({ repo, workspace: userRow.workspace, post: imgPost });
    expect(imgRes.allSucceeded).toBe(true);
    expect(calls.some((c) => c.url.includes('api.pinterest.com/v5/pins') && c.body?.includes('multiple_image_urls'))).toBe(true);
    expect(calls.some((c) => c.url.includes('/content/init/') && c.body?.includes('"PHOTO"'))).toBe(true);
    expect(calls.some((c) => c.url.includes('/media') && c.body?.includes('"STORIES"'))).toBe(true);

    await ctx.app.close();
  });

  it('verifies Telegram bot and Discord webhook connections via /connections/:network/toggle', async () => {
    const repo = new MemoryPlatformRepository();
    const ctx = await registerAndGetContext(repo, 'conn@voution.app');

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/getMe')) {
        return new Response(JSON.stringify({ ok: true, result: { username: 'voution_bot' } }), { status: 200 });
      }
      if (url.includes('/getChat')) {
        return new Response(JSON.stringify({ ok: true, result: { id: -100123456, username: 'voution_news' } }), {
          status: 200
        });
      }
      if (url.includes('discord.com/api/webhooks/')) {
        return new Response(JSON.stringify({ id: '123456789012345678', name: 'Announcements', channel_id: '987654' }), {
          status: 200
        });
      }
      return new Response('{}', { status: 404 });
    });

    const tg = await ctx.app.inject({
      method: 'POST',
      url: '/api/v2/settings/brands/connections/telegram/toggle',
      headers: { cookie: ctx.cookie },
      payload: {
        blogId: ctx.blogId,
        connect: true,
        handle: '@voution_news',
        accessToken: '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw'
      }
    });
    expect(tg.statusCode).toBe(200);
    expect(tg.json().data.connected).toBe(true);

    // Reject spoofed Discord webhook host (SSRF guard)
    const badDc = await ctx.app.inject({
      method: 'POST',
      url: '/api/v2/settings/brands/connections/discord/toggle',
      headers: { cookie: ctx.cookie },
      payload: {
        blogId: ctx.blogId,
        connect: true,
        accessToken: 'https://evil.internal/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz123456'
      }
    });
    expect(badDc.statusCode).toBe(400);

    const goodDc = await ctx.app.inject({
      method: 'POST',
      url: '/api/v2/settings/brands/connections/discord/toggle',
      headers: { cookie: ctx.cookie },
      payload: {
        blogId: ctx.blogId,
        connect: true,
        handle: '#announcements',
        accessToken: 'https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz123456'
      }
    });
    expect(goodDc.statusCode).toBe(200);
    expect(goodDc.json().data.connected).toBe(true);

    await ctx.app.close();
  });

  it('deduplicates POST /api/v2/planner/posts with Idempotency-Key and locks networkOverrides in SHA-256 revision', async () => {
    const revBase = await computePlannerPostRevision({
      text: 'Hello',
      scheduledAt: '2026-12-20T10:00:00.000Z',
      networks: ['instagram'],
      media: []
    });
    const revEmptyOv = await computePlannerPostRevision({
      text: 'Hello',
      scheduledAt: '2026-12-20T10:00:00.000Z',
      networks: ['instagram'],
      media: [],
      networkOverrides: {}
    });
    expect(revBase).toBe(revEmptyOv);

    const revStory = await computePlannerPostRevision({
      text: 'Hello',
      scheduledAt: '2026-12-20T10:00:00.000Z',
      networks: ['instagram'],
      media: [],
      networkOverrides: { instagram: { igPlacement: 'STORY' } }
    });
    expect(revStory).not.toBe(revBase);

    const repo = new MemoryPlatformRepository();
    const ctx = await registerAndGetContext(repo, 'idem@voution.app');
    const payload = {
      blogId: ctx.blogId,
      text: 'Idempotent launch post',
      scheduledAt: '2026-12-20T10:00:00.000Z',
      networks: ['telegram'],
      status: 'SCHEDULED'
    };

    const first = await ctx.app.inject({
      method: 'POST',
      url: '/api/v2/planner/posts',
      headers: { cookie: ctx.cookie, 'idempotency-key': 'req-unique-42' },
      payload
    });
    expect(first.statusCode).toBe(200);
    expect(first.headers['x-idempotent-replay']).toBeUndefined();

    const replay = await ctx.app.inject({
      method: 'POST',
      url: '/api/v2/planner/posts',
      headers: { cookie: ctx.cookie, 'idempotency-key': 'req-unique-42' },
      payload
    });
    expect(replay.statusCode).toBe(200);
    expect(replay.headers['x-idempotent-replay']).toBe('true');
    expect(replay.json().data.id).toBe(first.json().data.id);

    const list = await ctx.app.inject({
      method: 'GET',
      url: `/api/v2/planner/posts?blogId=${ctx.blogId}`,
      headers: { cookie: ctx.cookie }
    });
    expect(list.json().data).toHaveLength(1);

    await ctx.app.close();
  });

  it('parses RFC 4180 CSV bulk import with dryRun preview and executes Idea Board CRUD + promote', async () => {
    const csv = [
      'text,scheduledAt,networks,status,mediaUrls,threadParts',
      '"Line 1\n""Quoted"" line 2",2026-12-22T09:00,"ig,tg,dc",DRAFT,https://cdn.example.com/hero.jpg,',
      '"Thread root",2026-12-23T11:00,"threads",SCHEDULED,,"Part A||Part B||Part C"',
      '"Blocked direct publish",2026-12-24T11:00,"x",PUBLISHED,,',
      '"Blocked SSRF",2026-12-25T11:00,"ig",DRAFT,http://127.0.0.1/secret.png,'
    ].join('\r\n');

    const pure = parsePlannerBulkCsv(csv);
    expect(pure.totalRows).toBe(4);
    expect(pure.validCount).toBe(2);
    expect(pure.errorCount).toBe(2);
    expect(pure.rows[0].post?.networks).toEqual(['instagram', 'telegram', 'discord']);
    expect(pure.rows[1].post?.networkOverrides?.threads?.threadParts).toEqual(['Part A', 'Part B', 'Part C']);

    const repo = new MemoryPlatformRepository();
    const ctx = await registerAndGetContext(repo, 'bulk@voution.app');

    // dryRun creates 0 posts
    const dry = await ctx.app.inject({
      method: 'POST',
      url: '/api/v2/planner/bulk-import',
      headers: { cookie: ctx.cookie },
      payload: { blogId: ctx.blogId, csv, dryRun: true }
    });
    expect(dry.statusCode).toBe(200);
    expect(dry.json().data.validCount).toBe(2);
    expect(dry.json().data.importedCount).toBe(0);

    // Real import inserts the 2 valid rows
    const live = await ctx.app.inject({
      method: 'POST',
      url: '/api/v2/planner/bulk-import',
      headers: { cookie: ctx.cookie },
      payload: { blogId: ctx.blogId, csv, dryRun: false }
    });
    expect(live.statusCode).toBe(200);
    expect(live.json().data.importedCount).toBe(2);

    // Idea Board CRUD + Promote to DRAFT
    const ideaCreate = await ctx.app.inject({
      method: 'POST',
      url: '/api/v2/planner/ideas',
      headers: { cookie: ctx.cookie },
      payload: {
        blogId: ctx.blogId,
        title: 'Behind the scenes video',
        notes: 'Film warehouse packing workflow',
        pillar: 'Story',
        targetNetworks: ['tiktok', 'youtube']
      }
    });
    expect(ideaCreate.statusCode).toBe(200);
    const ideaId = ideaCreate.json().data.id;

    const ideaPatch = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v2/planner/ideas/${ideaId}`,
      headers: { cookie: ctx.cookie },
      payload: { stage: 'READY' }
    });
    expect(ideaPatch.statusCode).toBe(200);
    expect(ideaPatch.json().data.stage).toBe('READY');

    const promoted = await ctx.app.inject({
      method: 'POST',
      url: `/api/v2/planner/ideas/${ideaId}/promote`,
      headers: { cookie: ctx.cookie },
      payload: {}
    });
    expect(promoted.statusCode).toBe(200);
    expect(promoted.json().data.post.status).toBe('DRAFT');
    expect(promoted.json().data.idea.stage).toBe('SCHEDULED');
    expect(promoted.json().data.idea.linkedPostId).toBe(promoted.json().data.post.id);

    const delIdea = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v2/planner/ideas/${ideaId}`,
      headers: { cookie: ctx.cookie }
    });
    expect(delIdea.statusCode).toBe(200);

    await ctx.app.close();
  });
});
