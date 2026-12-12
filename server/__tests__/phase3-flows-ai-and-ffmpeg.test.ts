import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildBrowserTestApp as buildApp } from './testBrowserApp.js';
import {
  extractOpenAiMessageText,
  generateSocialPostDraft,
  resolveOpenAiChatCompletionsUrl,
  resolveOpenAiModel,
  resolveOpenAiReasoningEffort
} from '../services/aiAssistant.js';
import { computeFlowDelaySeconds } from '../services/flowEngine.js';
import {
  defaultAiReplyConfig,
  draftKnowledgeBackedReply,
  extractReadablePdfText
} from '../services/knowledgeReplyAgent.js';
import { publishPostToConnectedNetworks } from '../services/socialPublish.js';
import { MemoryPlatformRepository } from '../storage/memoryRepository.js';
import type { PlannerPost } from '../types.js';
import { computeFilmstripTimestamps } from '../../src/utils/videoThumbnail.js';
// @ts-expect-error Zero-dependency standalone ESM daemon under services/voutio-media/
import { createVoutioMediaServer, needsSocialVideoTranscode } from '../../services/voutio-media/server.mjs';

function extractCookie(raw: string | string[] | undefined): string {
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return list.map((c) => c.split(';')[0]).join('; ');
}

function signMetaWebhook(secret: string, body: string): string {
  return 'sha256=' + crypto.createHmac('sha256', secret).update(body, 'utf8').digest('hex');
}

function makeFakeMp4(sizeBytes: number): Buffer {
  const buf = Buffer.alloc(sizeBytes, 0x42);
  // ISO BMFF ftyp header so magic-byte check passes
  buf[0] = 0x00;
  buf[1] = 0x00;
  buf[2] = 0x00;
  buf[3] = 0x18;
  buf.write('ftypmp42', 4, 'ascii');
  return buf;
}

describe('Phase 3: VPS ffmpeg/YouTube streamer, Flows v2 & Knowledge AI Reply Agent', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!;
      await fn().catch(() => {});
    }
  });

  it('evaluates needsSocialVideoTranscode codec and resolution matrix accurately', () => {
    const compliant = {
      videoCodec: 'h264',
      pixFmt: 'yuv420p',
      audioCodec: 'aac',
      width: 1080,
      height: 1920
    };
    expect(needsSocialVideoTranscode(compliant, 'video/mp4', false)).toBe(false);
    expect(needsSocialVideoTranscode(compliant, 'video/mp4', true)).toBe(true);
    expect(needsSocialVideoTranscode(compliant, 'video/quicktime', false)).toBe(true);
    expect(needsSocialVideoTranscode(compliant, 'video/webm', false)).toBe(true);
    expect(needsSocialVideoTranscode({ ...compliant, videoCodec: 'hevc' }, 'video/mp4')).toBe(true);
    expect(needsSocialVideoTranscode({ ...compliant, pixFmt: 'yuv422p' }, 'video/mp4')).toBe(true);
    expect(needsSocialVideoTranscode({ ...compliant, audioCodec: 'mp3' }, 'video/mp4')).toBe(true);
    expect(needsSocialVideoTranscode({ ...compliant, width: 3840 }, 'video/mp4')).toBe(true);
    expect(needsSocialVideoTranscode(null, 'video/mp4')).toBe(false);
  });

  it('streams YouTube resumable uploads in 256 KiB chunks via VPS with #Shorts tagging, SSRF redirect guard, and socialPublish delegation', async () => {
    const receivedRanges: string[] = [];
    const receivedChunks: Buffer[] = [];
    let lastInitSnippet: { title?: string; description?: string } | null = null;
    let injectUnsafeRedirect = false;

    const fakeYt = http.createServer(async (req, res) => {
      const url = req.url || '/';
      if (req.method === 'POST' && url.startsWith('/upload/youtube/v3/videos')) {
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          snippet?: { title?: string; description?: string };
        };
        lastInitSnippet = parsed.snippet || null;
        const port = (fakeYt.address() as AddressInfo).port;
        res.writeHead(200, {
          Location: injectUnsafeRedirect
            ? 'http://169.254.169.254/latest/meta-data/iam'
            : `http://127.0.0.1:${port}/session/yt_sess_1`
        });
        res.end();
        return;
      }
      if (req.method === 'PUT' && url === '/session/yt_sess_1') {
        const range = String(req.headers['content-range'] || '');
        receivedRanges.push(range);
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
        const body = Buffer.concat(chunks);
        receivedChunks.push(body);
        const m = range.match(/^bytes (\d+)-(\d+)\/(\d+)$/);
        const end = m ? Number(m[2]) : 0;
        const total = m ? Number(m[3]) : 0;
        if (end + 1 < total) {
          res.writeHead(308, { Range: `bytes=0-${end}` });
          res.end();
        } else {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ id: 'yt_stream_vid_999' }));
        }
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => fakeYt.listen(0, '127.0.0.1', () => resolve()));
    cleanups.push(() => new Promise((resolve) => fakeYt.close(() => resolve())));
    const ytBase = `http://127.0.0.1:${(fakeYt.address() as AddressInfo).port}`;

    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'voution-p3-yt-'));
    const secret = 'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789';
    const mediaSrv = createVoutioMediaServer({
      mediaRoot: tmpRoot,
      secret,
      minFreeDiskBytes: 1024,
      autoProcessVideos: false,
      youtubeChunkBytes: 256 * 1024,
      youtubeUploadBaseUrl: ytBase
    });
    await new Promise<void>((resolve) => mediaSrv.server.listen(0, '127.0.0.1', () => resolve()));
    cleanups.push(async () => {
      await mediaSrv.stop();
      await fs.rm(tmpRoot, { recursive: true, force: true });
    });
    const mediaBase = `http://127.0.0.1:${(mediaSrv.server.address() as AddressInfo).port}`;

    // Upload a 600 KiB synthetic MP4 (must split into 256K + 256K + 88K = 3 PUT chunks!)
    const totalSize = 600 * 1024;
    const sampleMp4 = makeFakeMp4(totalSize);
    const putResp = await fetch(`${mediaBase}/internal/objects/med_ytbig001`, {
      method: 'PUT',
      headers: {
        'X-Voutio-Media-Secret': secret,
        'Content-Type': 'video/mp4',
        'X-Media-Filename': 'demo-short.mp4',
        'X-Media-Autoprocess': 'false'
      },
      body: sampleMp4
    });
    expect(putResp.status).toBe(200);

    // 1. SSRF redirect guard rejects non-Google / metadata IP Location
    injectUnsafeRedirect = true;
    const badRes = await fetch(`${mediaBase}/internal/youtube/upload`, {
      method: 'POST',
      headers: {
        'X-Voutio-Media-Secret': secret,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        mediaId: 'med_ytbig001',
        accessToken: 'ya29.fake',
        title: 'Blocked SSRF',
        privacyStatus: 'private'
      })
    });
    expect(badRes.status).toBe(502);
    injectUnsafeRedirect = false;

    // 2. socialPublish.ts automatically delegates VPS URL to /internal/youtube/upload
    const repo = new MemoryPlatformRepository();
    const env = {
      MEDIA_SERVER_URL: mediaBase,
      MEDIA_SERVER_SECRET: secret,
      APP_ENCRYPTION_KEY: 'another_key_for_d1_encryption_32chars_ok'
    };
    const app = await buildApp(repo, env);
    cleanups.push(() => app.close());

    const reg = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/register',
      payload: { name: 'Creator', email: 'yt-p3@voution.app', password: 'StrongPassword99!' }
    });
    const cookie = extractCookie(reg.headers['set-cookie']);
    const status = await app.inject({ method: 'GET', url: '/api/admin/userstatus', headers: { cookie } });
    const blogId = status.json().brands[0].blogId as number;
    const userId = (await repo.getBrandOwner(blogId))!.userId;

    await repo.saveOAuthCredential({
      userId,
      blogId,
      network: 'youtube',
      accountId: 'UC_demo_123',
      accountName: 'Voution Channel',
      accessToken: 'ya29.valid_token',
      refreshToken: '1//refresh',
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      scopes: ['https://www.googleapis.com/auth/youtube.upload'],
      updatedAt: new Date().toISOString()
    });

    await repo.saveMediaAsset({
      id: 'med_ytbig001',
      userId,
      blogId,
      r2Key: 'vps:med_ytbig001.mp4',
      mimeType: 'video/mp4',
      sizeBytes: totalSize,
      filename: 'demo-short.mp4',
      dataBase64: null,
      createdAt: new Date().toISOString()
    });

    // Verify GET /api/v2/media/:id/meta returns VPS metadata
    const metaResp = await app.inject({
      method: 'GET',
      url: '/api/v2/media/med_ytbig001/meta',
      headers: { cookie }
    });
    expect(metaResp.statusCode).toBe(200);
    expect(metaResp.json().data).toMatchObject({
      id: 'med_ytbig001',
      storage: 'vps',
      mimeType: 'video/mp4',
      sizeBytes: totalSize
    });

    const post: PlannerPost = {
      id: 'pst_yt_vps_1',
      blogId,
      text: 'Launching Voution Phase 3!',
      networks: ['youtube'],
      scheduledAt: new Date().toISOString(),
      status: 'SCHEDULED',
      media: [{ id: 'med_ytbig001', url: `${mediaBase}/m/med_ytbig001.mp4`, type: 'VIDEO' }],
      networkOverrides: {
        youtube: { title: 'Phase 3 Demo', isShort: true, privacyLevel: 'unlisted' }
      }
    };

    const owner = (await repo.getUserById(userId))!;
    const pub = await publishPostToConnectedNetworks({
      repo,
      env,
      userId,
      blogId,
      workspace: owner.workspace,
      post
    });

    expect(pub.allSucceeded).toBe(true);
    expect(pub.deliveryResults[0].providerPostId).toBe('yt_stream_vid_999');
    expect(pub.deliveryResults[0].detail).toContain('Stream-uploaded YouTube Short via VPS');
    expect(pub.deliveryResults[0].detail).toContain('3 chunks');
    expect(lastInitSnippet?.title).toBe('Phase 3 Demo #Shorts');
    expect(receivedRanges).toEqual([
      `bytes 0-262143/${totalSize}`,
      `bytes 262144-524287/${totalSize}`,
      `bytes 524288-${totalSize - 1}/${totalSize}`
    ]);
    expect(Buffer.concat(receivedChunks).equals(sampleMp4)).toBe(true);
  });

  it('executes Phase 3 Flows v2: spam auto-hide, IG Story reply/mention, FB Messenger keyword DM, follow gate, natural delay & auto-like', async () => {
    const webhookSecret = 'meta_test_secret_for_phase3_hmac';
    const repo = new MemoryPlatformRepository();
    const env = {
      META_APP_SECRET: webhookSecret,
      APP_ENCRYPTION_KEY: 'encryption_key_phase3_32_chars_ok!'
    };
    const app = await buildApp(repo, env);
    cleanups.push(() => app.close());

    const reg = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/register',
      payload: { name: 'Flow Owner', email: 'flows-p3@voution.app', password: 'StrongPassword99!' }
    });
    const cookie = extractCookie(reg.headers['set-cookie']);
    const st = await app.inject({ method: 'GET', url: '/api/admin/userstatus', headers: { cookie } });
    const blogId = st.json().brands[0].blogId as number;
    const userId = (await repo.getBrandOwner(blogId))!.userId;

    // Seed Instagram, Facebook, and TikTok OAuth credentials
    for (const [network, accountId] of [
      ['instagram', 'ig_biz_100'],
      ['facebook', 'fb_page_200'],
      ['tiktok', 'tt_acc_300']
    ] as const) {
      await repo.saveOAuthCredential({
        userId,
        blogId,
        network,
        accountId,
        accountName: `${network} demo`,
        accessToken: `tok_${network}_live`,
        refreshToken: null,
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        scopes: ['all'],
        updatedAt: new Date().toISOString()
      });
    }

    // Track outbound Meta Graph API calls
    const fetchCalls: Array<{ url: string; body: string }> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const body = typeof init?.body === 'string' ? init.body : '';
      fetchCalls.push({ url, body });
      return new Response(JSON.stringify({ success: true, message_id: `mid_${fetchCalls.length}` }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    });

    // Templates endpoint includes Phase 3 templates
    const tplRes = await app.inject({ method: 'GET', url: '/api/v2/flows/templates', headers: { cookie } });
    expect(tplRes.statusCode).toBe(200);
    const tplIds = (tplRes.json().data as Array<{ id: string }>).map((t) => t.id);
    expect(tplIds).toContain('tpl-ig-comment-dm');
    expect(tplIds).toContain('tpl-spam-auto-hide');

    // Create 1) IG spam_guard (dmText omitted -> allowed!)
    const fSpam = await app.inject({
      method: 'POST',
      url: '/api/v2/flows',
      headers: { cookie },
      payload: {
        blogId,
        name: 'IG Spam Shield',
        network: 'instagram',
        triggerType: 'spam_guard',
        keywords: ['JUDOL', 'SLOT'],
        autoHideSpam: true
      }
    });
    expect(fSpam.statusCode).toBe(200);

    // Create 2) IG Comment-to-DM with mandatory-follow gate
    const fFollow = await app.inject({
      method: 'POST',
      url: '/api/v2/flows',
      headers: { cookie },
      payload: {
        blogId,
        name: 'IG Guide Follow Gate',
        network: 'instagram',
        triggerType: 'comment',
        keywords: ['GUIDE'],
        dmText: 'Here is your unlocked guide:',
        buttonUrl: 'https://voution.app/guide',
        requireFollow: true,
        followPromptText: 'Please follow @voution first, then reply DONE!'
      }
    });
    expect(fFollow.statusCode).toBe(200);

    // Create 3) IG Story reply flow (instant)
    await app.inject({
      method: 'POST',
      url: '/api/v2/flows',
      headers: { cookie },
      payload: {
        blogId,
        name: 'IG Story Promo',
        network: 'instagram',
        triggerType: 'story_reply',
        keywords: ['PROMO'],
        dmText: 'Story promo code VOUTION50!',
        buttonUrl: 'https://voution.app/promo'
      }
    });

    // Create 4) IG Story mention flow (natural human delay 60-180s)
    const fMention = await app.inject({
      method: 'POST',
      url: '/api/v2/flows',
      headers: { cookie },
      payload: {
        blogId,
        name: 'IG Mention Thanks',
        network: 'instagram',
        triggerType: 'story_mention',
        commentTrigger: 'all',
        delayPreset: 'human',
        dmText: 'Thank you for mentioning us in your Story!',
        buttonUrl: 'https://voution.app'
      }
    });
    const mentionFlowId = fMention.json().data.id as string;
    expect(computeFlowDelaySeconds('human', 'seed-1')).toBeGreaterThanOrEqual(60);
    expect(computeFlowDelaySeconds('human', 'seed-1')).toBeLessThanOrEqual(180);

    // Create 5) FB Messenger keyword DM + 6) FB comment auto-like + 7) FB spam guard
    await app.inject({
      method: 'POST',
      url: '/api/v2/flows',
      headers: { cookie },
      payload: {
        blogId,
        name: 'Messenger Catalog',
        network: 'facebook',
        triggerType: 'dm_keyword',
        keywords: ['KATALOG'],
        dmText: 'Cek katalog kami:',
        buttonUrl: 'https://voution.app/catalog'
      }
    });
    await app.inject({
      method: 'POST',
      url: '/api/v2/flows',
      headers: { cookie },
      payload: {
        blogId,
        name: 'FB Comment Auto-Like',
        network: 'facebook',
        triggerType: 'comment',
        keywords: ['INFO'],
        dmText: 'Sent FB info!',
        buttonUrl: 'https://voution.app/info',
        autoLikeComment: true,
        autoHideSpam: true,
        spamKeywords: ['SCAMLINK']
      }
    });

    // Helper to send signed webhook
    const sendHook = async (network: string, payload: unknown) => {
      const raw = JSON.stringify(payload);
      return app.inject({
        method: 'POST',
        url: `/api/v2/webhooks/${network}`,
        headers: {
          'content-type': 'application/json',
          'x-hub-signature-256': signMetaWebhook(webhookSecret, raw)
        },
        payload: raw
      });
    };

    // A) IG spam comment containing both GUIDE and JUDOL -> auto-hides AND suppresses DM!
    const spamRes = await sendHook('instagram', {
      entry: [
        {
          id: 'ig_biz_100',
          changes: [
            {
              field: 'comments',
              value: {
                id: 'ig_cmt_spam_1',
                text: 'GUIDE free JUDOL bonus',
                from: { id: 'spammer_1', username: 'spambot' }
              }
            }
          ]
        }
      ]
    });
    expect(spamRes.statusCode).toBe(200);
    expect(spamRes.json().hiddenSpamCount).toBe(1);
    expect(spamRes.json().triggeredFlows).toBe(0);
    expect(fetchCalls.some((c) => c.url.includes('/ig_cmt_spam_1') && c.body.includes('"hide":true'))).toBe(true);

    // B) IG non-follower comments GUIDE -> sends followPromptText instead of secret link
    fetchCalls.length = 0;
    const nonFol = await sendHook('instagram', {
      blogId,
      eventId: 'evt_nf_1',
      channelType: 'COMMENT',
      commentId: 'ig_cmt_nf_1',
      senderId: 'user_nf',
      contactHandle: '@nonfollower',
      isFollower: false,
      text: 'Mau GUIDE dong'
    });
    expect(nonFol.json().deliveredFlows).toBe(1);
    expect(fetchCalls.some((c) => c.body.includes('Please follow @voution first'))).toBe(true);
    expect(fetchCalls.some((c) => c.body.includes('https://voution.app/guide'))).toBe(false);

    // C) IG verified follower comments GUIDE -> releases full guide link
    fetchCalls.length = 0;
    const fol = await sendHook('instagram', {
      blogId,
      eventId: 'evt_fol_1',
      channelType: 'COMMENT',
      commentId: 'ig_cmt_fol_1',
      senderId: 'user_fol',
      contactHandle: '@real_follower',
      isFollower: true,
      text: 'GUIDE please!'
    });
    expect(fol.json().deliveredFlows).toBe(1);
    expect(fetchCalls.some((c) => c.body.includes('https://voution.app/guide'))).toBe(true);

    // D) IG Story reply triggers story_reply flow immediately
    fetchCalls.length = 0;
    const storyRep = await sendHook('instagram', {
      entry: [
        {
          id: 'ig_biz_100',
          messaging: [
            {
              sender: { id: 'ig_fan_55' },
              message: {
                mid: 'mid_sr_1',
                text: 'PROMO masih ada?',
                reply_to: { story: { id: 'story_77', url: 'https://cdn.example/s.jpg' } }
              }
            }
          ]
        }
      ]
    });
    expect(storyRep.json().deliveredFlows).toBe(1);
    expect(fetchCalls.some((c) => c.body.includes('Story promo code VOUTION50!'))).toBe(true);

    // E) IG Story mention queues delayed delivery (delayPreset='human' -> NOT delivered immediately!)
    fetchCalls.length = 0;
    const beforeMention = Date.now();
    const storyMent = await sendHook('instagram', {
      entry: [
        {
          id: 'ig_biz_100',
          messaging: [
            {
              sender: { id: 'ig_fan_88' },
              message: {
                mid: 'mid_sm_1',
                attachments: [{ type: 'story_mention', payload: { url: 'https://cdn.example/m.jpg' } }]
              }
            }
          ]
        }
      ]
    });
    expect(storyMent.json().delayedFlows).toBe(1);
    expect(storyMent.json().triggeredFlows).toBe(0);
    expect(fetchCalls.length).toBe(0);
    // Due right now should be empty; due +200s should contain the delayed mention delivery
    const dueNow = await repo.listDueFlowDeliveries(new Date(beforeMention + 5_000).toISOString(), {
      onlyUserId: userId
    });
    expect(dueNow.length).toBe(0);
    const dueLater = await repo.listDueFlowDeliveries(new Date(beforeMention + 200_000).toISOString(), {
      onlyUserId: userId
    });
    expect(dueLater.length).toBe(1);
    expect(dueLater[0].flowId).toBe(mentionFlowId);

    // Deleting the flow cancels its pending delayed delivery
    const delFlow = await app.inject({
      method: 'DELETE',
      url: `/api/v2/flows/${mentionFlowId}`,
      headers: { cookie }
    });
    expect(delFlow.statusCode).toBe(200);
    const dueAfterDel = await repo.listDueFlowDeliveries(new Date(beforeMention + 200_000).toISOString(), {
      onlyUserId: userId
    });
    expect(dueAfterDel.length).toBe(0);

    // F) FB Messenger DM gets channelSubtype='messenger', triggers dm_keyword, and shows in ?subtype=messenger
    fetchCalls.length = 0;
    const fbMsg = await sendHook('facebook', {
      entry: [
        {
          id: 'fb_page_200',
          messaging: [
            {
              sender: { id: 'psid_901' },
              message: { mid: 'mid_fb_1', text: 'Boleh kirim KATALOG?' }
            }
          ]
        }
      ]
    });
    expect(fbMsg.json().deliveredFlows).toBe(1);
    expect(fetchCalls.some((c) => c.body.includes('https://voution.app/catalog'))).toBe(true);

    const messengerThreads = await app.inject({
      method: 'GET',
      url: `/api/v2/inbox/threads?blogId=${blogId}&subtype=messenger`,
      headers: { cookie }
    });
    expect(messengerThreads.statusCode).toBe(200);
    expect(messengerThreads.json().data.length).toBe(1);
    expect(messengerThreads.json().data[0].channelSubtype).toBe('messenger');

    // G) FB comment auto-like calls /{commentId}/likes AND FB spam hides with is_hidden: true
    fetchCalls.length = 0;
    const fbLike = await sendHook('facebook', {
      entry: [
        {
          id: 'fb_page_200',
          changes: [
            {
              field: 'feed',
              value: {
                item: 'comment',
                verb: 'add',
                comment_id: 'fb_cmt_like_1',
                message: 'INFO harga kak',
                from: { id: 'fb_u_1', name: 'Budi' }
              }
            }
          ]
        }
      ]
    });
    expect(fbLike.json().likedCommentsCount).toBe(1);
    expect(fetchCalls.some((c) => c.url.includes('/fb_cmt_like_1/likes'))).toBe(true);

    fetchCalls.length = 0;
    const fbSpam = await sendHook('facebook', {
      entry: [
        {
          id: 'fb_page_200',
          changes: [
            {
              field: 'feed',
              value: {
                item: 'comment',
                verb: 'add',
                comment_id: 'fb_cmt_spam_2',
                message: 'click SCAMLINK now',
                from: { id: 'fb_spam_2', name: 'Bot' }
              }
            }
          ]
        }
      ]
    });
    expect(fbSpam.json().hiddenSpamCount).toBe(1);
    expect(fetchCalls.some((c) => c.url.includes('/fb_cmt_spam_2') && c.body.includes('"is_hidden":true'))).toBe(true);

    // H) TikTok comment auto-like returns honest unsupported status via manual endpoint
    const ttHook = await sendHook('tiktok', {
      blogId,
      eventId: 'tt_evt_1',
      channelType: 'COMMENT',
      commentId: 'tt_cmt_1',
      senderId: 'tt_user_1',
      contactHandle: '@tt_fan',
      text: 'Keren videonya!'
    });
    const ttThreadId = ttHook.json().threadId as string;
    const ttLikeRes = await app.inject({
      method: 'POST',
      url: `/api/v2/inbox/threads/${ttThreadId}/like-comment`,
      headers: { cookie },
      payload: {}
    });
    expect(ttLikeRes.statusCode).toBe(200);
    expect(ttLikeRes.json()).toMatchObject({ ok: false, unsupported: true });
    expect(ttLikeRes.json().detail).toContain('TikTok public API v2');
  });

  it('manages Knowledge Base (incl. PDF text extraction), drafts grounded AI replies with citations, and tracks human handoff', async () => {
    // 1. Pure PDF extraction: uncompressed Tj stream succeeds, compressed FlateDecode returns honest note
    const simplePdf = Buffer.from(
      '%PDF-1.4\n1 0 obj <<>> stream\nBT (Shipping takes 2 business days to Jakarta and Rp15000 flat fee) Tj ET\nendstream\n%%EOF',
      'latin1'
    );
    const extracted = extractReadablePdfText(new Uint8Array(simplePdf));
    expect(extracted.text).toContain('Shipping takes 2 business days');
    expect(extracted.note).toBeUndefined();

    const compressedPdf = Buffer.from('%PDF-1.4\n1 0 obj <</Filter /FlateDecode>> stream\n\x78\x9c\x03\x00\x00\x00\x00\x01\nendstream\n%%EOF', 'latin1');
    const compRes = extractReadablePdfText(new Uint8Array(compressedPdf));
    expect(compRes.text).toBe('');
    expect(compRes.note).toContain('compressed streams');

    const webhookSecret = 'meta_kb_secret_phase3';
    const repo = new MemoryPlatformRepository();
    const app = await buildApp(repo, {
      META_APP_SECRET: webhookSecret,
      APP_ENCRYPTION_KEY: 'kb_encryption_key_32_chars_valid!'
    });
    cleanups.push(() => app.close());

    const reg = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/register',
      payload: { name: 'KB Owner', email: 'kb-p3@voution.app', password: 'StrongPassword99!' }
    });
    const cookie = extractCookie(reg.headers['set-cookie']);
    const otherReg = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/register',
      payload: { name: 'Other', email: 'kb-other@voution.app', password: 'StrongPassword99!' }
    });
    const otherCookie = extractCookie(otherReg.headers['set-cookie']);

    const st = await app.inject({ method: 'GET', url: '/api/admin/userstatus', headers: { cookie } });
    const blogId = st.json().brands[0].blogId as number;

    // 2. Upload uncompressed PDF via POST /api/v2/inbox/knowledge
    const createDoc = await app.inject({
      method: 'POST',
      url: '/api/v2/inbox/knowledge',
      headers: { cookie },
      payload: {
        blogId,
        title: 'Shipping Policy PDF',
        category: 'PDF',
        tags: ['shipping', 'ongkir', 'jakarta'],
        filename: 'shipping.pdf',
        dataBase64: simplePdf.toString('base64')
      }
    });
    expect(createDoc.statusCode).toBe(200);
    const docId = createDoc.json().data.id as string;
    expect(createDoc.json().data.content).toContain('Rp15000');

    // Cross-tenant isolation check
    const crossGet = await app.inject({
      method: 'GET',
      url: `/api/v2/inbox/knowledge?blogId=${blogId}`,
      headers: { cookie: otherCookie }
    });
    expect([403, 404]).toContain(crossGet.statusCode);

    // Save custom AI settings
    const cfgRes = await app.inject({
      method: 'PUT',
      url: '/api/v2/inbox/ai-config',
      headers: { cookie },
      payload: {
        blogId,
        config: {
          tone: 'Friendly concise Indonesian',
          language: 'id',
          handoffKeywords: ['refund', 'komplain', 'rusak'],
          signature: '- Tim Voution'
        }
      }
    });
    expect(cfgRes.statusCode).toBe(200);
    expect(cfgRes.json().data.signature).toBe('- Tim Voution');

    // Seed two inbox threads via signed webhook:
    // (a) Shipping question (should cite PDF with high confidence, no handoff)
    const rawShip = JSON.stringify({
      blogId,
      eventId: 'kb_evt_ship',
      channelType: 'DM',
      senderId: 'cust_ship',
      contactHandle: '@rani',
      contactName: 'Rani',
      text: 'Berapa ongkir shipping ke Jakarta?'
    });
    const shipHook = await app.inject({
      method: 'POST',
      url: '/api/v2/webhooks/instagram',
      headers: {
        'content-type': 'application/json',
        'x-hub-signature-256': signMetaWebhook(webhookSecret, rawShip)
      },
      payload: rawShip
    });
    const shipThreadId = shipHook.json().threadId as string;

    const draftShip = await app.inject({
      method: 'POST',
      url: `/api/v2/inbox/threads/${shipThreadId}/draft-ai`,
      headers: { cookie },
      payload: {}
    });
    expect(draftShip.statusCode).toBe(200);
    expect(draftShip.json().data.provider).toBe('knowledge-fallback');
    expect(draftShip.json().data.citations.length).toBe(1);
    expect(draftShip.json().data.citations[0].title).toBe('Shipping Policy PDF');
    expect(draftShip.json().data.suggestHandoff).toBe(false);
    expect(draftShip.json().data.draftText).toContain('Rp15000');
    expect(draftShip.json().data.draftText).toContain('- Tim Voution');

    // (b) Refund complaint (should flag suggestHandoff=true + autoFlagHandoff -> NEEDS_HUMAN)
    const rawRefund = JSON.stringify({
      blogId,
      eventId: 'kb_evt_refund',
      channelType: 'DM',
      senderId: 'cust_ref',
      contactHandle: '@doni',
      contactName: 'Doni',
      text: 'Paket rusak, saya mau refund dan komplain!'
    });
    const refHook = await app.inject({
      method: 'POST',
      url: '/api/v2/webhooks/instagram',
      headers: {
        'content-type': 'application/json',
        'x-hub-signature-256': signMetaWebhook(webhookSecret, rawRefund)
      },
      payload: rawRefund
    });
    const refThreadId = refHook.json().threadId as string;

    const draftRef = await app.inject({
      method: 'POST',
      url: `/api/v2/inbox/threads/${refThreadId}/draft-ai`,
      headers: { cookie },
      payload: { autoFlagHandoff: true }
    });
    expect(draftRef.statusCode).toBe(200);
    expect(draftRef.json().data.suggestHandoff).toBe(true);
    expect(draftRef.json().data.handoffReason).toContain('refund');

    // Filter ?handoff=NEEDS_HUMAN returns only Doni's thread
    const needsHuman = await app.inject({
      method: 'GET',
      url: `/api/v2/inbox/threads?blogId=${blogId}&handoff=NEEDS_HUMAN`,
      headers: { cookie }
    });
    expect(needsHuman.json().data.length).toBe(1);
    expect(needsHuman.json().data[0].id).toBe(refThreadId);

    // Operator reply automatically transitions NEEDS_HUMAN -> HUMAN_ACTIVE
    const opReply = await app.inject({
      method: 'POST',
      url: `/api/v2/inbox/threads/${refThreadId}/messages`,
      headers: { cookie },
      payload: { text: 'Halo Doni, admin kami segera proses penggantian.' }
    });
    expect(opReply.statusCode).toBe(200);
    expect(opReply.json().data.handoffStatus).toBe('HUMAN_ACTIVE');

    // Manual PATCH /handoff returns thread to BOT_READY
    const backBot = await app.inject({
      method: 'PATCH',
      url: `/api/v2/inbox/threads/${refThreadId}/handoff`,
      headers: { cookie },
      payload: { handoffStatus: 'BOT_READY' }
    });
    expect(backBot.statusCode).toBe(200);
    expect(backBot.json().data.handoffStatus).toBe('BOT_READY');

    // Pause + Delete knowledge doc
    const patchDoc = await app.inject({
      method: 'PATCH',
      url: `/api/v2/inbox/knowledge/${docId}`,
      headers: { cookie },
      payload: { enabled: false }
    });
    expect(patchDoc.json().data.enabled).toBe(false);

    const delDoc = await app.inject({
      method: 'DELETE',
      url: `/api/v2/inbox/knowledge/${docId}`,
      headers: { cookie }
    });
    expect(delDoc.statusCode).toBe(200);
  });

  it('verifies Meta webhook X-Hub-Signature-256 via Backoffice oauthAppConfig.meta when META_APP_SECRET env is absent', async () => {
    const repo = new MemoryPlatformRepository();
    const backofficeSecret = 'meta_backoffice_webhook_secret_2026';
    const meta = await repo.getGlobalMeta();
    await repo.saveGlobalMeta({
      ...meta,
      oauthAppConfig: {
        ...(meta.oauthAppConfig ?? {}),
        meta: {
          clientId: '2639236416523266',
          clientSecret: backofficeSecret,
          updatedAt: new Date().toISOString()
        }
      }
    });

    const app = await buildApp(repo, {
      META_WEBHOOK_VERIFY_TOKEN: 'voution_verify_test_token',
      APP_ENCRYPTION_KEY: 'wh_encryption_key_32_chars_valid!'
    });
    cleanups.push(() => app.close());

    const reg = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/register',
      payload: { name: 'Webhook Owner', email: 'wh-bo@voution.app', password: 'StrongPassword99!' }
    });
    expect(reg.statusCode).toBe(200);
    const cookie = extractCookie(reg.headers['set-cookie']);
    const st = await app.inject({ method: 'GET', url: '/api/admin/userstatus', headers: { cookie } });
    const blogId = st.json().brands[0].blogId as number;

    // 1. GET challenge verification succeeds with matching token and rejects wrong token
    const goodChallenge = await app.inject({
      method: 'GET',
      url: '/api/v2/webhooks/instagram?hub.mode=subscribe&hub.verify_token=voution_verify_test_token&hub.challenge=meta_ok_99'
    });
    expect(goodChallenge.statusCode).toBe(200);
    expect(goodChallenge.body).toBe('meta_ok_99');

    const badChallenge = await app.inject({
      method: 'GET',
      url: '/api/v2/webhooks/instagram?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=meta_ok_99'
    });
    expect(badChallenge.statusCode).toBe(403);

    // 2. POST webhook rejects missing/bad signature with 401 (NOT 503) and accepts valid Backoffice HMAC
    const payload = JSON.stringify({
      blogId,
      eventId: 'bo_wh_evt_1',
      channelType: 'DM',
      senderId: 'ig_sender_1',
      contactHandle: '@buyer_bo',
      contactName: 'Buyer Backoffice',
      text: 'Halo kak, stok masih ada?'
    });
    const badSig = await app.inject({
      method: 'POST',
      url: '/api/v2/webhooks/instagram',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': 'sha256=deadbeef' },
      payload
    });
    expect(badSig.statusCode).toBe(401);

    const goodSig = await app.inject({
      method: 'POST',
      url: '/api/v2/webhooks/instagram',
      headers: {
        'content-type': 'application/json',
        'x-hub-signature-256': signMetaWebhook(backofficeSecret, payload)
      },
      payload
    });
    expect(goodSig.statusCode).toBe(200);
    expect(goodSig.json().ok).toBe(true);
    expect(typeof goodSig.json().threadId).toBe('string');
  });

  it('routes OpenAI-compatible AI calls (SumoPod base URL & custom model) for both draft and KB reply agents', async () => {
    expect(resolveOpenAiChatCompletionsUrl()).toBe('https://api.openai.com/v1/chat/completions');
    expect(resolveOpenAiChatCompletionsUrl('https://ai.sumopod.com')).toBe(
      'https://ai.sumopod.com/v1/chat/completions'
    );
    expect(resolveOpenAiChatCompletionsUrl('https://ai.sumopod.com/')).toBe(
      'https://ai.sumopod.com/v1/chat/completions'
    );
    expect(resolveOpenAiChatCompletionsUrl('https://ai.sumopod.com/v1')).toBe(
      'https://ai.sumopod.com/v1/chat/completions'
    );
    expect(resolveOpenAiChatCompletionsUrl('https://ai.sumopod.com/v1/chat/completions')).toBe(
      'https://ai.sumopod.com/v1/chat/completions'
    );
    expect(resolveOpenAiChatCompletionsUrl('http://evil.example.com/v1')).toBe(
      'https://api.openai.com/v1/chat/completions'
    );
    expect(resolveOpenAiModel('')).toBe('gpt-4o-mini');
    expect(resolveOpenAiModel('  gemini-2.5-flash  ')).toBe('gemini-2.5-flash');
    expect(resolveOpenAiReasoningEffort('NONE')).toBe('none');
    expect(resolveOpenAiReasoningEffort('low')).toBe('low');
    expect(resolveOpenAiReasoningEffort('invalid')).toBeUndefined();
    expect(extractOpenAiMessageText({ choices: [{ message: { content: [{ type: 'text', text: 'Part 1 ' }, { type: 'text', text: 'Part 2' }] } }] })).toBe('Part 1 Part 2');

    const captured: Array<{ url: string; auth: string; model: string; maxTokens: number; reasoningEffort?: string }> = [];
    const gateway = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          model?: string;
          max_tokens?: number;
          reasoning_effort?: string;
        };
        captured.push({
          url: req.url || '',
          auth: String(req.headers.authorization || ''),
          model: String(body.model || ''),
          maxTokens: Number(body.max_tokens || 0),
          reasoningEffort: body.reasoning_effort
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: 'Promo spesial akhir pekan di Voution. #voution #promo'
                }
              }
            ]
          })
        );
      });
    });

    await new Promise<void>((resolve) => gateway.listen(0, '127.0.0.1', () => resolve()));
    cleanups.push(() => new Promise<void>((resolve) => gateway.close(() => resolve())));
    const port = (gateway.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;
    const env = {
      OPENAI_API_KEY: 'sk-sumopod-test-key',
      OPENAI_BASE_URL: baseUrl,
      OPENAI_MODEL: 'deepseek-v4.1-flash-1017',
      OPENAI_REASONING_EFFORT: 'none'
    };

    const draft = await generateSocialPostDraft(env, {
      prompt: 'Tulis caption promo akhir pekan',
      network: 'instagram',
      language: 'id',
      tone: 'ramah',
      targetAudience: 'UMKM',
      brandVoice: 'santai dan jelas',
      bannedWords: ''
    });
    expect(draft.provider).toBe('openai');
    expect(draft.generatedCopy).toContain('Promo spesial akhir pekan');

    const reply = await draftKnowledgeBackedReply(env, {
      brandName: 'Voution',
      thread: {
        id: 'thr_sumo_1',
        blogId: 900001,
        network: 'instagram',
        channelType: 'DM',
        externalThreadId: 'ext_1',
        contactName: 'Rina',
        contactHandle: '@rina',
        status: 'open',
        unreadCount: 1,
        assignedTo: null,
        labels: [],
        lastMessageAt: new Date().toISOString(),
        messages: [
          {
            id: 'msg_1',
            sender: 'contact',
            text: 'Apakah ada promo akhir pekan?',
            createdAt: new Date().toISOString()
          }
        ]
      },
      knowledge: [
        {
          id: 'kb_1',
          blogId: 900001,
          title: 'Promo Akhir Pekan',
          category: 'promo',
          content: 'Promo akhir pekan berlaku setiap Sabtu dan Minggu.',
          tags: ['promo'],
          sourceType: 'text',
          enabled: true,
          updatedAt: new Date().toISOString()
        }
      ],
      config: defaultAiReplyConfig()
    });
    expect(reply.provider).toBe('openai');
    expect(reply.draftText).toContain('Promo spesial akhir pekan');

    expect(captured).toHaveLength(2);
    for (const call of captured) {
      expect(call.url).toBe('/v1/chat/completions');
      expect(call.auth).toBe('Bearer sk-sumopod-test-key');
      expect(call.model).toBe('deepseek-v4.1-flash-1017');
      expect(call.maxTokens).toBe(1024);
      expect(call.reasoningEffort).toBe('none');
    }
  });

  it('manages Backoffice AI Provider settings (auth, SSRF guard, load models, live test, hot-switch without restart)', async () => {
    const repo = new MemoryPlatformRepository();
    const app = await buildApp(repo, {
      APP_ENCRYPTION_KEY: 'ai_bo_enc_key_32_chars_valid_2026',
      OPENAI_BASE_URL: 'https://ai.sumopod.com/v1',
      OPENAI_MODEL: 'deepseek-v4.1-flash-1017',
      OPENAI_REASONING_EFFORT: 'none',
      OPENAI_API_KEY: 'sk-env-sumopod-key'
    });
    cleanups.push(() => app.close());

    const adminReg = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/register',
      payload: { name: 'Admin', email: 'ai-admin@voution.app', password: 'StrongPassword99!' }
    });
    expect(adminReg.statusCode).toBe(200);
    const adminCookie = extractCookie(adminReg.headers['set-cookie']);
    const adminRec = await repo.getUserByEmail('ai-admin@voution.app');
    expect(adminRec).not.toBeNull();
    adminRec!.role = 'ADMIN';
    adminRec!.workspace.user.role = 'ADMIN';
    await repo.saveUser(adminRec!);

    const userReg = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/register',
      payload: { name: 'Member', email: 'ai-member@voution.app', password: 'StrongPassword99!' }
    });
    expect(userReg.statusCode).toBe(200);
    const userCookie = extractCookie(userReg.headers['set-cookie']);

    // Non-admin rejected with 403
    const forbidden = await app.inject({
      method: 'GET',
      url: '/api/v2/backoffice/ai-provider',
      headers: { cookie: userCookie }
    });
    expect(forbidden.statusCode).toBe(403);

    // Admin sees server .env summary without leaking raw API key
    const initial = await app.inject({
      method: 'GET',
      url: '/api/v2/backoffice/ai-provider',
      headers: { cookie: adminCookie }
    });
    expect(initial.statusCode).toBe(200);
    expect(initial.body).not.toContain('sk-env-sumopod-key');
    expect(initial.json().data).toMatchObject({
      provider: 'openai_compatible',
      baseUrl: 'https://ai.sumopod.com/v1',
      model: 'deepseek-v4.1-flash-1017',
      reasoningEffort: 'none',
      hasApiKey: true,
      apiKeySource: 'env',
      configSource: 'env'
    });

    // SSRF / non-HTTPS base URL rejected with 400
    const badUrl = await app.inject({
      method: 'PUT',
      url: '/api/v2/backoffice/ai-provider',
      headers: { cookie: adminCookie },
      payload: {
        provider: 'openai_compatible',
        baseUrl: 'https://169.254.169.254/latest',
        model: 'gpt-4o-mini'
      }
    });
    expect(badUrl.statusCode).toBe(400);

    for (const path of ['', '/models', '/test']) {
      const denied = await app.inject({
        method: path ? 'POST' : 'PUT', url: '/api/v2/backoffice/ai-provider' + path,
        headers: { cookie: adminCookie },
        payload: { provider: 'openai_compatible', baseUrl: 'https://other.example/v1', model: 'test' }
      });
      expect(denied.statusCode).toBe(400);
      expect(denied.json().error).toContain('new API key');
    }
    // Admin switches model & clears reasoning effort while keeping server .env API key
    const saved = await app.inject({
      method: 'PUT',
      url: '/api/v2/backoffice/ai-provider',
      headers: { cookie: adminCookie },
      payload: {
        provider: 'openai_compatible',
        baseUrl: 'https://ai.sumopod.com/v1',
        model: 'gpt-4o-mini',
        reasoningEffort: ''
      }
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().data).toMatchObject({
      model: 'gpt-4o-mini',
      reasoningEffort: '',
      apiKeySource: 'env',
      configSource: 'admin'
    });

    // Mock fetch to verify /models, /test, and hot-switched /api/v2/ai/draft
    const seenRequests: Array<{ url: string; auth: string; body: Record<string, unknown> | null }> = [];
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(init?.headers);
      const bodyText = typeof init?.body === 'string' ? init.body : null;
      seenRequests.push({
        url,
        auth: headers.get('authorization') || '',
        body: bodyText ? (JSON.parse(bodyText) as Record<string, unknown>) : null
      });
      if (url.endsWith('/models')) {
        return new Response(
          JSON.stringify({ data: [{ id: 'gpt-4o-mini' }, { id: 'deepseek-v4.1-flash-1017' }] }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: 'OK from Backoffice model! #voution' } }],
          usage: { completion_tokens: 12, completion_tokens_details: { reasoning_tokens: 0 } }
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    cleanups.push(async () => {
      fetchSpy.mockRestore();
    });

    const modelsRes = await app.inject({
      method: 'POST',
      url: '/api/v2/backoffice/ai-provider/models',
      headers: { cookie: adminCookie },
      payload: { provider: 'openai_compatible', baseUrl: 'https://ai.sumopod.com/v1' }
    });
    expect(modelsRes.statusCode).toBe(200);
    expect(modelsRes.json().data.models).toEqual(['deepseek-v4.1-flash-1017', 'gpt-4o-mini']);

    const testRes = await app.inject({
      method: 'POST',
      url: '/api/v2/backoffice/ai-provider/test',
      headers: { cookie: adminCookie },
      payload: {
        provider: 'openai_compatible',
        baseUrl: 'https://ai.sumopod.com/v1',
        model: 'gpt-4o-mini',
        reasoningEffort: ''
      }
    });
    expect(testRes.statusCode).toBe(200);
    expect(testRes.json().data).toMatchObject({
      ok: true,
      model: 'gpt-4o-mini',
      completionTokens: 12,
      reasoningTokens: 0
    });

    // Live AI draft endpoint immediately uses hot-switched Backoffice model (gpt-4o-mini) with omitted reasoning_effort
    const draftRes = await app.inject({
      method: 'POST',
      url: '/api/v2/integrations/ai/natural-language-scheduling',
      headers: { cookie: adminCookie },
      payload: { prompt: 'Promo minggu ini', network: 'instagram', language: 'id' }
    });
    expect(draftRes.statusCode).toBe(200);
    expect(draftRes.json().data.provider).toBe('openai');
    const draftCall = seenRequests[seenRequests.length - 1];
    expect(draftCall.url).toBe('https://ai.sumopod.com/v1/chat/completions');
    expect(draftCall.auth).toBe('Bearer sk-env-sumopod-key');
    expect(draftCall.body?.model).toBe('gpt-4o-mini');
    expect(draftCall.body?.reasoning_effort).toBeUndefined();

    // Clear restores server .env defaults
    const cleared = await app.inject({
      method: 'PUT',
      url: '/api/v2/backoffice/ai-provider',
      headers: { cookie: adminCookie },
      payload: { clear: true }
    });
    expect(cleared.statusCode).toBe(200);
    expect(cleared.json().data).toMatchObject({
      model: 'deepseek-v4.1-flash-1017',
      reasoningEffort: 'none',
      configSource: 'env'
    });
  });

  it('publishes multi-platform formats (IG Reels cover_url/thumb_offset, FB Story & Reels, TikTok cover ms, Story empty caption) and computes video filmstrip timestamps', async () => {
    expect(computeFilmstripTimestamps(10, 6)).toHaveLength(6);
    expect(computeFilmstripTimestamps(10, 6)[0]).toBeGreaterThan(0);
    expect(computeFilmstripTimestamps(10, 6)[5]).toBeLessThan(10);
    expect(computeFilmstripTimestamps(0, 6)).toEqual([0]);

    const repo = new MemoryPlatformRepository();
    const env = { APP_ENCRYPTION_KEY: 'fmt_thumb_enc_key_32_chars_valid!' };
    const app = await buildApp(repo, env);
    cleanups.push(() => app.close());

    const reg = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/register',
      payload: { name: 'Creator', email: 'fmt-test@voution.app', password: 'StrongPassword99!' }
    });
    const cookie = extractCookie(reg.headers['set-cookie']);
    const st = await app.inject({ method: 'GET', url: '/api/admin/userstatus', headers: { cookie } });
    const blogId = st.json().brands[0].blogId as number;
    const userId = (await repo.getBrandOwner(blogId))!.userId;

    // Empty caption allowed when all destinations are Story with attached media, rejected for Feed
    const storyRes = await app.inject({
      method: 'POST',
      url: '/api/v2/planner/posts',
      headers: { cookie },
      payload: {
        blogId,
        scheduledAt: '2026-12-20T10:00',
        text: '',
        networks: ['instagram', 'facebook'],
        media: [{ id: 'med_s1', url: 'https://media.voution.com/m/med_s1.jpg', type: 'IMAGE' }],
        networkOverrides: {
          instagram: { igPlacement: 'STORY', postFormat: 'STORY' },
          facebook: { fbPlacement: 'STORY', postFormat: 'STORY' }
        }
      }
    });
    expect(storyRes.statusCode).toBe(200);

    const feedEmptyRes = await app.inject({
      method: 'POST',
      url: '/api/v2/planner/posts',
      headers: { cookie },
      payload: {
        blogId,
        scheduledAt: '2026-12-20T11:00',
        text: '',
        networks: ['instagram'],
        media: [{ id: 'med_s1', url: 'https://media.voution.com/m/med_s1.jpg', type: 'IMAGE' }],
        networkOverrides: { instagram: { igPlacement: 'FEED' } }
      }
    });
    expect(feedEmptyRes.statusCode).toBe(400);

    // Save mock OAuth credentials for IG, FB, and TikTok
    const nowIso = new Date().toISOString();
    const expIso = new Date(Date.now() + 3600_000).toISOString();
    for (const [network, accountId, token] of [
      ['instagram', '178414001', 'ig_tok_1'],
      ['facebook', '100200300', 'fb_tok_1'],
      ['tiktok', 'tt_open_1', 'tt_tok_1']
    ] as const) {
      await repo.saveOAuthCredential({
        userId,
        blogId,
        network,
        accountId,
        accountName: network,
        accessToken: token,
        refreshToken: '',
        expiresAt: expIso,
        scopes: [],
        updatedAt: nowIso
      });
    }

    const calls: Array<{ url: string; body: Record<string, unknown> | null }> = [];
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const bodyStr = typeof init?.body === 'string' ? init.body : null;
      let parsed: Record<string, unknown> | null = null;
      if (bodyStr) {
        try {
          parsed = JSON.parse(bodyStr) as Record<string, unknown>;
        } catch {
          parsed = null;
        }
      }
      calls.push({ url, body: parsed });

      if (url.includes('/video_reels') && parsed?.upload_phase === 'start') {
        return new Response(
          JSON.stringify({ video_id: 'fb_reel_99', upload_url: 'https://rupload.facebook.com/video-upload/v21.0/fb_reel_99' }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('rupload.facebook.com')) {
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      }
      if (url.includes('/video_reels') && parsed?.upload_phase === 'finish') {
        return new Response(JSON.stringify({ post_id: 'fb_reel_post_99' }), { status: 200 });
      }
      if (url.includes('status_code')) {
        return new Response(JSON.stringify({ status_code: 'FINISHED' }), { status: 200 });
      }
      if (url.includes('open.tiktokapis.com')) {
        return new Response(JSON.stringify({ data: { publish_id: 'tt_pub_99' }, error: { code: 'ok' } }), { status: 200 });
      }
      return new Response(JSON.stringify({ id: 'graph_obj_99' }), { status: 200 });
    });
    cleanups.push(async () => {
      fetchSpy.mockRestore();
    });

    const owner = (await repo.getUserById(userId))!;
    const pub = await publishPostToConnectedNetworks({
      repo,
      env,
      userId,
      blogId,
      workspace: owner.workspace,
      post: {
        id: 'pln_multi_fmt_1',
        blogId,
        scheduledAt: nowIso,
        text: 'Launch Reel across IG, FB Reels, and TikTok!',
        firstComment: '',
        networks: ['instagram', 'facebook', 'tiktok'],
        status: 'SCHEDULED',
        notes: '',
        media: [
          {
            id: 'med_vid_1',
            url: 'https://media.voution.com/m/med_vid_1.mp4',
            type: 'VIDEO',
            thumbnailUrl: 'https://media.voution.com/m/med_cover_1.jpg',
            customThumbnail: true,
            coverOffsetMs: 2400
          }
        ],
        networkOverrides: {
          instagram: { igPlacement: 'REELS', postFormat: 'REELS' },
          facebook: { fbPlacement: 'REELS', postFormat: 'REELS' },
          tiktok: { mode: 'DIRECT_POST', privacyLevel: 'PUBLIC_TO_EVERYONE' }
        }
      }
    });

    expect(pub.allSucceeded).toBe(true);
    const igCall = calls.find((c) => c.url.includes('/178414001/media') && c.body?.media_type === 'REELS');
    expect(igCall?.body?.cover_url).toBe('https://media.voution.com/m/med_cover_1.jpg');

    const fbReelFinish = calls.find((c) => c.url.includes('/100200300/video_reels') && c.body?.upload_phase === 'finish');
    expect(fbReelFinish?.body?.video_id).toBe('fb_reel_99');

    const ttCall = calls.find((c) => c.url.includes('/post/publish/video/init/'));
    expect((ttCall?.body?.post_info as Record<string, unknown>)?.video_cover_timestamp_ms).toBe(2400);
  });
});
