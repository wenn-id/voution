import crypto from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildBrowserTestApp as buildApp } from './testBrowserApp.js';
import { MemoryPlatformRepository } from '../storage/memoryRepository.js';
import {
  buildFlowPostbackPayload,
  decodeFlowDmPayload,
  encodeFlowDmPayload,
  matchesAnyKeyword
} from '../services/flowEngine.js';

function extractCookie(raw: string | string[] | undefined): string {
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return list.map((c) => c.split(';')[0]).join('; ');
}

function signMetaWebhook(secret: string, body: string): string {
  return 'sha256=' + crypto.createHmac('sha256', secret).update(body, 'utf8').digest('hex');
}

describe('ManyChat-style Comment-to-DM Pro Automations', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('matches keywords accurately across word, exact, and contains modes and encodes/decodes rich DM payloads', () => {
    // Whole-word mode avoids false positives like "semaunya" for keyword "MAU"
    expect(matchesAnyKeyword('mau dong kak!', ['MAU'], 'word')).toBe('MAU');
    expect(matchesAnyKeyword('#MAU linknya', ['MAU'], 'word')).toBe('MAU');
    expect(matchesAnyKeyword('semaunya aja deh', ['MAU'], 'word')).toBeNull();
    expect(matchesAnyKeyword('maut banget', ['MAU'], 'word')).toBeNull();

    // Exact mode matches normalized exact comment only
    expect(matchesAnyKeyword('  LINK! ', ['LINK'], 'exact')).toBe('LINK');
    expect(matchesAnyKeyword('mau link dong', ['LINK'], 'exact')).toBeNull();

    // Contains mode matches substrings
    expect(matchesAnyKeyword('semaunya', ['MAU'], 'contains')).toBe('MAU');

    // Structured payload round-trip + human-readable displayText
    const encoded = encodeFlowDmPayload({
      text: 'Here is your free guide!',
      buttons: [{ title: 'Open guide', url: 'https://voution.com/bio/demo' }]
    });
    const decoded = decodeFlowDmPayload(encoded);
    expect(decoded.structured).toBe(true);
    expect(decoded.text).toBe('Here is your free guide!');
    expect(decoded.buttons).toEqual([{ title: 'Open guide', url: 'https://voution.com/bio/demo' }]);
    expect(decoded.displayText).toContain('[Open guide] https://voution.com/bio/demo');

    // Plain-text payload passes through untouched
    const plain = encodeFlowDmPayload({ text: 'Just text' });
    expect(plain).toBe('Just text');
    expect(decodeFlowDmPayload(plain).structured).toBe(false);
  });

  it('enforces specific post/Reel targeting, exclude keywords, per-user dedup, CTA button templates with fallback, 2-step opening DM + live Graph follow gate, simulator, posts picker, and webhook status', async () => {
    const repo = new MemoryPlatformRepository();
    const webhookSecret = 'meta_manychat_test_secret_12345';
    const env = {
      META_APP_SECRET: webhookSecret,
      META_WEBHOOK_VERIFY_TOKEN: 'voution_verify_mc_123'
    };
    const app = await buildApp(repo, env);

    // 1. Register user + seed IG & FB credentials + synced Reel/Post
    const reg = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/register',
      payload: { email: 'manychat@voution.test', name: 'Creator Pro', password: 'StrongPassword123!' }
    });
    expect(reg.statusCode).toBe(200);
    const cookie = extractCookie(reg.headers['set-cookie']);
    const userId = Number(reg.json().user.userId);
    const blogId = Number(reg.json().primaryBlogId);

    const userRow = (await repo.getUserById(userId))!;
    const brand = userRow.workspace.brands.find((b) => b.blogId === blogId)!;
    brand.connections.instagram.connected = true;
    brand.connections.instagram.verified = true;
    brand.connections.instagram.accountId = 'ig_biz_500';
    brand.connections.instagram.accountHandle = '@creatorpro';
    brand.connections.facebook.connected = true;
    brand.connections.facebook.verified = true;
    brand.connections.facebook.accountId = 'fb_page_500';
    brand.connections.facebook.accountHandle = 'Creator Pro Page';
    userRow.workspace.topPosts.push(
      {
        id: 'tp_1',
        blogId,
        network: 'instagram',
        providerPostId: 'ig_reel_101',
        title: 'Free Notion Template Reel',
        publishedAt: '2026-12-15',
        format: 'REEL',
        contentKind: 'reel',
        thumbnailUrl: 'https://cdn.example.com/reel101.jpg',
        impressions: 12000,
        reach: 9800,
        engagementRate: 6.2,
        clicks: 420
      },
      {
        id: 'tp_2',
        blogId,
        network: 'instagram',
        providerPostId: 'ig_reel_202',
        title: 'Behind the Scenes Reel',
        publishedAt: '2026-12-16',
        format: 'REEL',
        contentKind: 'reel',
        thumbnailUrl: null,
        impressions: 5400,
        reach: 4100,
        engagementRate: 4.1,
        clicks: 90
      }
    );
    await repo.saveUser(userRow);
    await repo.saveOAuthCredential({
      blogId,
      userId,
      network: 'instagram',
      accessToken: 'ig_write_tok_500',
      refreshToken: null,
      expiresAt: null,
      accountId: 'ig_biz_500',
      accountHandle: '@creatorpro',
      updatedAt: new Date().toISOString()
    });
    await repo.saveOAuthCredential({
      blogId,
      userId,
      network: 'facebook',
      accessToken: 'fb_write_tok_500',
      refreshToken: null,
      expiresAt: null,
      accountId: 'fb_page_500',
      accountHandle: 'Creator Pro Page',
      updatedAt: new Date().toISOString()
    });

    // 2. Verify /api/v2/flows/posts returns real synced Reels for the picker
    const postsRes = await app.inject({
      method: 'GET',
      url: `/api/v2/flows/posts?blogId=${blogId}&network=instagram`,
      headers: { cookie }
    });
    expect(postsRes.statusCode).toBe(200);
    const pickerIds = (postsRes.json().data as Array<{ postId: string }>).map((p) => p.postId);
    expect(pickerIds).toContain('ig_reel_101');
    expect(pickerIds).toContain('ig_reel_202');

    // 3. Verify /api/v2/flows/webhook-status reports readiness and callback URLs
    const whStatusRes = await app.inject({
      method: 'GET',
      url: `/api/v2/flows/webhook-status?blogId=${blogId}`,
      headers: { cookie }
    });
    expect(whStatusRes.statusCode).toBe(200);
    expect(whStatusRes.json().data).toMatchObject({
      flowsEnabled: true,
      verifyTokenConfigured: true,
      appSecretConfigured: true
    });
    expect(whStatusRes.json().data.instagramCallbackUrl).toContain('/api/v2/webhooks/instagram');
    expect(whStatusRes.json().data.connectedChannels.instagram.connected).toBe(true);

    // 4. Reject invalid button URL and empty specific-post selection on POST /api/v2/flows
    const badBtnRes = await app.inject({
      method: 'POST',
      url: '/api/v2/flows',
      headers: { cookie },
      payload: {
        blogId,
        name: 'Bad URL Flow',
        network: 'instagram',
        dmText: 'Here is your link',
        dmButtons: [{ title: 'Bad', url: 'javascript:alert(1)' }]
      }
    });
    expect(badBtnRes.statusCode).toBe(400);

    const missingPostRes = await app.inject({
      method: 'POST',
      url: '/api/v2/flows',
      headers: { cookie },
      payload: {
        blogId,
        name: 'Missing Post Flow',
        network: 'instagram',
        triggerType: 'comment',
        postScope: 'specific',
        targetPostIds: [],
        dmText: 'Hello'
      }
    });
    expect(missingPostRes.statusCode).toBe(400);

    // 5. Create Flow A: Specific Reel (ig_reel_101) + word mode + exclude + CTA button + once/user dedup
    const createA = await app.inject({
      method: 'POST',
      url: '/api/v2/flows',
      headers: { cookie },
      payload: {
        blogId,
        name: 'Reel 101 Guide Card',
        network: 'instagram',
        triggerType: 'comment',
        postScope: 'specific',
        targetPostIds: ['ig_reel_101'],
        commentTrigger: 'withKeywords',
        keywordMatchMode: 'word',
        keywords: ['MAU', 'LINK'],
        excludeKeywords: ['SCAM', 'MAHAL'],
        dmText: 'Here is your Notion template! Tap the button below.',
        dmButtons: [{ title: 'Get template', url: 'https://voution.com/bio/creatorpro' }],
        sendPublicReply: true,
        publicReplies: ['Sent to your DM!'],
        dedupePerUserPerPost: true,
        cooldownMinutes: 0,
        delayPreset: 'instant'
      }
    });
    expect(createA.statusCode).toBe(200);
    const flowAId = String(createA.json().data.id);

    // 6. Test PATCH /api/v2/flows/:id edits fields cleanly
    const patchA = await app.inject({
      method: 'PATCH',
      url: `/api/v2/flows/${flowAId}`,
      headers: { cookie },
      payload: {
        targetPostIds: ['ig_reel_101', 'ig_reel_202'],
        excludeKeywords: ['SCAM', 'MAHAL', 'FAKE']
      }
    });
    expect(patchA.statusCode).toBe(200);
    expect(patchA.json().data.targetPostIds).toEqual(['ig_reel_101', 'ig_reel_202']);
    expect(patchA.json().data.excludeKeywords).toContain('FAKE');

    // Revert to single target post for strict post-scope test
    await app.inject({
      method: 'PATCH',
      url: `/api/v2/flows/${flowAId}`,
      headers: { cookie },
      payload: { targetPostIds: ['ig_reel_101'] }
    });

    // 7. Test dry-run simulator (POST /api/v2/flows/simulate)
    const simWrongPost = await app.inject({
      method: 'POST',
      url: '/api/v2/flows/simulate',
      headers: { cookie },
      payload: {
        blogId,
        network: 'instagram',
        eventKind: 'comment',
        text: 'MAU dong kak!',
        postId: 'ig_reel_999'
      }
    });
    expect(simWrongPost.statusCode).toBe(200);
    expect(simWrongPost.json().data.matched).toBe(false);
    expect(simWrongPost.json().data.skipped[0].reason).toContain('ig_reel_999');

    const simExcluded = await app.inject({
      method: 'POST',
      url: '/api/v2/flows/simulate',
      headers: { cookie },
      payload: {
        blogId,
        network: 'instagram',
        eventKind: 'comment',
        text: 'MAU tapi mahal banget',
        postId: 'ig_reel_101'
      }
    });
    expect(simExcluded.statusCode).toBe(200);
    expect(simExcluded.json().data.matched).toBe(false);
    expect(simExcluded.json().data.skipped[0].reason).toMatch(/excluded/i);

    const simHit = await app.inject({
      method: 'POST',
      url: '/api/v2/flows/simulate',
      headers: { cookie },
      payload: {
        blogId,
        network: 'instagram',
        eventKind: 'comment',
        text: 'MAU dong!',
        postId: 'ig_reel_101'
      }
    });
    expect(simHit.statusCode).toBe(200);
    expect(simHit.json().data.matched).toBe(true);
    expect(simHit.json().data.matches[0].dm.buttons[0].title).toBe('Get template');

    // 8. Mock Meta Graph API: first capture generic template call + test graceful 400 fallback + follow gate
    const sentMetaPayloads: Array<{ url: string; body: Record<string, unknown> }> = [];
    let forceFirstTemplate400 = true;
    let mockIsFollowing = false;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('fields=is_user_follow_business')) {
        return new Response(JSON.stringify({ is_user_follow_business: mockIsFollowing }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      const parsedBody = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      sentMetaPayloads.push({ url, body: parsedBody });
      if (url.includes('/messages')) {
        const msg = parsedBody.message as Record<string, unknown> | undefined;
        if (forceFirstTemplate400 && msg?.attachment) {
          forceFirstTemplate400 = false;
          return new Response(JSON.stringify({ error: { message: 'Template not supported for this private reply' } }), {
            status: 400,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        return new Response(JSON.stringify({ message_id: `mid_${sentMetaPayloads.length}` }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (url.includes('/replies')) {
        return new Response(JSON.stringify({ id: `rep_${sentMetaPayloads.length}` }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    // 8a. Comment on UNSELECTED Reel (ig_reel_999) -> must NOT fire Flow A
    const rawWrongReel = JSON.stringify({
      object: 'instagram',
      entry: [
        {
          id: 'ig_biz_500',
          changes: [
            {
              field: 'comments',
              value: {
                id: 'cmt_wrong_reel_1',
                text: 'MAU dong!',
                media: { id: 'ig_reel_999' },
                from: { id: 'ig_user_77', username: 'budi' }
              }
            }
          ]
        }
      ]
    });
    const whWrongReel = await app.inject({
      method: 'POST',
      url: '/api/v2/webhooks/instagram',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': signMetaWebhook(webhookSecret, rawWrongReel) },
      payload: rawWrongReel
    });
    expect(whWrongReel.statusCode).toBe(200);
    expect(whWrongReel.json().triggeredFlows).toBe(0);

    // 8b. Comment on TARGET Reel (ig_reel_101) -> sends public reply + attempts Generic Template, falls back cleanly to text!
    const rawHitReel = JSON.stringify({
      object: 'instagram',
      entry: [
        {
          id: 'ig_biz_500',
          changes: [
            {
              field: 'comments',
              value: {
                id: 'cmt_hit_reel_1',
                text: 'MAU dong kak!',
                media: { id: 'ig_reel_101' },
                from: { id: 'ig_user_77', username: 'budi' }
              }
            }
          ]
        }
      ]
    });
    const whHitReel = await app.inject({
      method: 'POST',
      url: '/api/v2/webhooks/instagram',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': signMetaWebhook(webhookSecret, rawHitReel) },
      payload: rawHitReel
    });
    expect(whHitReel.statusCode).toBe(200);
    expect(whHitReel.json().deliveredFlows).toBe(1);
    const dmCalls = sentMetaPayloads.filter((c) => c.url.includes('/messages'));
    // 1st attempt was Generic Template (got 400), 2nd attempt was plain-text fallback (200)
    expect(dmCalls.length).toBe(2);
    expect((dmCalls[0].body.message as { attachment?: { payload?: { template_type?: string } } }).attachment?.payload?.template_type).toBe('generic');
    expect((dmCalls[1].body.message as { text?: string }).text).toContain('[Get template] https://voution.com/bio/creatorpro');

    // Verify Inbox stored human-readable text (NOT raw JSON)
    const afterHitUser = (await repo.getUserById(userId))!;
    const inboxMsgs = afterHitUser.workspace.inboxThreads.flatMap((t) => t.messages).filter((m) => m.sender === 'operator');
    expect(inboxMsgs.some((m) => m.text.includes('[Get template] https://voution.com/bio/creatorpro'))).toBe(true);
    expect(inboxMsgs.every((m) => !m.text.includes('__voutionDm'))).toBe(true);

    // 8c. SAME user comments "MAU" a SECOND time (different commentId) on SAME Reel -> deduplicated!
    const rawDupUser = JSON.stringify({
      object: 'instagram',
      entry: [
        {
          id: 'ig_biz_500',
          changes: [
            {
              field: 'comments',
              value: {
                id: 'cmt_hit_reel_2',
                text: 'MAU lagi!',
                media: { id: 'ig_reel_101' },
                from: { id: 'ig_user_77', username: 'budi' }
              }
            }
          ]
        }
      ]
    });
    const whDupUser = await app.inject({
      method: 'POST',
      url: '/api/v2/webhooks/instagram',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': signMetaWebhook(webhookSecret, rawDupUser) },
      payload: rawDupUser
    });
    expect(whDupUser.statusCode).toBe(200);
    expect(whDupUser.json().triggeredFlows).toBe(0);

    // 9. Pause Flow A and test Flow B: 2-Step Opening DM + Live IG Graph Follow-Gate + Postback unlock!
    await app.inject({
      method: 'PATCH',
      url: `/api/v2/flows/${flowAId}/status`,
      headers: { cookie },
      payload: { status: 'PAUSED' }
    });

    const createB = await app.inject({
      method: 'POST',
      url: '/api/v2/flows',
      headers: { cookie },
      payload: {
        blogId,
        name: '2-Step Opening + Follow Gate',
        network: 'instagram',
        triggerType: 'comment',
        postScope: 'any',
        commentTrigger: 'withKeywords',
        keywordMatchMode: 'word',
        keywords: ['EBOOK'],
        openingDmEnabled: true,
        openingDmText: 'Tap below to get the Ebook!',
        openingButtonText: 'Send ebook',
        requireFollow: true,
        followPromptText: 'Follow us first, then tap below!',
        dmText: 'Thanks for following! Download your ebook:',
        dmButtons: [{ title: 'Download PDF', url: 'https://voution.com/bio/ebook' }],
        delayPreset: 'instant'
      }
    });
    expect(createB.statusCode).toBe(200);
    const flowBId = String(createB.json().data.id);

    // 9a. Initial comment "EBOOK" -> sends Opening DM with quick_replies button (voution_flow:<id>:unlock)
    sentMetaPayloads.length = 0;
    const rawStep1 = JSON.stringify({
      object: 'instagram',
      entry: [
        {
          id: 'ig_biz_500',
          changes: [
            {
              field: 'comments',
              value: {
                id: 'cmt_ebook_1',
                text: 'EBOOK dong!',
                media: { id: 'ig_reel_202' },
                from: { id: 'ig_user_88', username: 'sari' }
              }
            }
          ]
        }
      ]
    });
    const whStep1 = await app.inject({
      method: 'POST',
      url: '/api/v2/webhooks/instagram',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': signMetaWebhook(webhookSecret, rawStep1) },
      payload: rawStep1
    });
    expect(whStep1.statusCode).toBe(200);
    expect(whStep1.json().deliveredFlows).toBe(1);
    const step1Msg = sentMetaPayloads[0].body.message as {
      text?: string;
      quick_replies?: Array<{ title: string; payload: string }>;
    };
    expect(step1Msg.text).toBe('Tap below to get the Ebook!');
    expect(step1Msg.quick_replies?.[0]).toEqual({
      content_type: 'text',
      title: 'Send ebook',
      payload: buildFlowPostbackPayload(flowBId, 'unlock')
    });

    // 9b. User taps Opening DM quick reply while NOT following (mockIsFollowing = false) -> Follow Gate prompt!
    sentMetaPayloads.length = 0;
    mockIsFollowing = false;
    const rawStep2 = JSON.stringify({
      object: 'instagram',
      entry: [
        {
          id: 'ig_biz_500',
          messaging: [
            {
              sender: { id: 'ig_user_88' },
              recipient: { id: 'ig_biz_500' },
              timestamp: 1734400001,
              message: {
                mid: 'mid_qr_tap_1',
                text: 'Send ebook',
                quick_reply: { payload: buildFlowPostbackPayload(flowBId, 'unlock') }
              }
            }
          ]
        }
      ]
    });
    const whStep2 = await app.inject({
      method: 'POST',
      url: '/api/v2/webhooks/instagram',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': signMetaWebhook(webhookSecret, rawStep2) },
      payload: rawStep2
    });
    expect(whStep2.statusCode).toBe(200);
    expect(whStep2.json().deliveredFlows).toBe(1);
    const step2Msg = sentMetaPayloads[0].body.message as {
      text?: string;
      quick_replies?: Array<{ title: string; payload: string }>;
    };
    expect(step2Msg.text).toBe('Follow us first, then tap below!');
    expect(step2Msg.quick_replies?.[0]?.payload).toBe(buildFlowPostbackPayload(flowBId, 'check_follow'));

    // 9c. User follows account (mockIsFollowing = true) and taps "I'm following!" postback -> Main CTA Button Card!
    sentMetaPayloads.length = 0;
    mockIsFollowing = true;
    const rawStep3 = JSON.stringify({
      object: 'instagram',
      entry: [
        {
          id: 'ig_biz_500',
          messaging: [
            {
              sender: { id: 'ig_user_88' },
              recipient: { id: 'ig_biz_500' },
              timestamp: 1734400099,
              postback: {
                mid: 'mid_pb_follow_1',
                title: "I'm following!",
                payload: buildFlowPostbackPayload(flowBId, 'check_follow')
              }
            }
          ]
        }
      ]
    });
    const whStep3 = await app.inject({
      method: 'POST',
      url: '/api/v2/webhooks/instagram',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': signMetaWebhook(webhookSecret, rawStep3) },
      payload: rawStep3
    });
    expect(whStep3.statusCode).toBe(200);
    expect(whStep3.json().deliveredFlows).toBe(1);
    const step3Msg = sentMetaPayloads[0].body.message as {
      attachment?: { payload?: { template_type?: string; elements?: Array<{ buttons?: Array<{ title: string; url: string }> }> } };
    };
    expect(step3Msg.attachment?.payload?.template_type).toBe('generic');
    expect(step3Msg.attachment?.payload?.elements?.[0]?.buttons?.[0]).toEqual({
      type: 'web_url',
      title: 'Download PDF',
      url: 'https://voution.com/bio/ebook'
    });

    // 10. GET /api/v2/flows omits internal sentTracker from API response
    const listRes = await app.inject({
      method: 'GET',
      url: `/api/v2/flows?blogId=${blogId}`,
      headers: { cookie }
    });
    expect(listRes.statusCode).toBe(200);
    const flowsOut = listRes.json().data as Array<Record<string, unknown>>;
    expect(flowsOut.every((f) => f.sentTracker === undefined)).toBe(true);
  });
});
