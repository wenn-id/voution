import crypto from 'node:crypto';
import { processPendingFlowDeliveries } from '../services/socialPublish.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildBrowserTestApp as buildApp } from './testBrowserApp.js';
import { MemoryPlatformRepository } from '../storage/memoryRepository.js';
import {
  buildFlowPostbackPayload,
  computeFlowOfferRevision,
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

  it('repairs saved legacy guards and Reel targets before an unrelated PATCH and cancels obsolete queued offers', async () => {
    const repo = new MemoryPlatformRepository();
    const app = await buildApp(repo);
    const reg = await app.inject({
      method: 'POST', url: '/api/v2/auth/register',
      payload: { email: 'migration@voution.test', name: 'Legacy', password: 'StrongPassword123!' }
    });
    const headers = { cookie: extractCookie(reg.headers['set-cookie']) };
    const userId = Number(reg.json().user.userId);
    const blogId = Number(reg.json().primaryBlogId);
    const created = await app.inject({
      method: 'POST', url: '/api/v2/flows', headers,
      payload: { blogId, name: 'Guard', network: 'facebook', triggerType: 'spam_guard', spamKeywords: ['SCAM'] }
    });
    expect(created.json().data.keywords).toEqual(['SCAM']);
    const user = (await repo.getUserById(userId))!;
    const guard = user.workspace.flows[0];
    guard.keywords = ['INFO'];
    user.workspace.flows.push({ ...guard, id: 'reel', triggerType: 'comment', postScope: 'specific',
      targetPostIds: ['reel-123'], dmText: 'Updated offer' });
    await repo.saveUser(user);
    const updated = await app.inject({
      method: 'PATCH', url: `/api/v2/flows/${guard.id}`, headers, payload: { name: 'Renamed' }
    });
    expect(updated.json().data).toMatchObject({ keywords: ['SCAM'], spamKeywords: ['SCAM'] });
    const saved = (await repo.getUserById(userId))!;
    expect(saved.workspace.flows.find((f) => f.id === 'reel')?.targetPostIds).toEqual(['123']);
    const now = new Date().toISOString();
    await repo.enqueueFlowDeliveries([{
      deliveryKey: 'delayed', userId, blogId, threadId: 't', flowId: 'reel', network: 'facebook',
      senderId: 'sender', commentId: 'comment', contactHandle: 'name', triggerText: 'INFO',
      dmPayload: 'Old offer', flowRevision: 'obsolete', stepKind: 'opening', status: 'PENDING',
      attempts: 0, lastError: null, nextRetryAt: now, claimedAt: null, createdAt: now, updatedAt: now
    }]);
    const cancel = vi.spyOn(repo, 'cancelFlowDelivery');
    expect(await processPendingFlowDeliveries({ repo })).toMatchObject({ attempted: 0, cancelled: 1 });
    expect(cancel).toHaveBeenCalledWith('delayed', expect.stringContaining('Offer changed'));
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
    const step1UnlockPayload = step1Msg.quick_replies?.[0]?.payload;
    expect(step1UnlockPayload).toBeDefined();
    expect(step1UnlockPayload?.startsWith(`${buildFlowPostbackPayload(flowBId, 'unlock')}:`)).toBe(true);
    expect(step1Msg.quick_replies?.[0]).toEqual({
      content_type: 'text',
      title: 'Send ebook',
      payload: step1UnlockPayload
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
                quick_reply: { payload: step1UnlockPayload }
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
    const step2CheckPayload = step2Msg.quick_replies?.[0]?.payload;
    expect(step2CheckPayload?.startsWith(`${buildFlowPostbackPayload(flowBId, 'check_follow')}:`)).toBe(true);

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
                payload: step2CheckPayload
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

  it('handles opening quick-reply 4xx fallback with actionable SEND continuation, prevents unrelated DONE unlocks, invalidates stale postback revisions, and keeps unknown follow status distinct', async () => {
    const repo = new MemoryPlatformRepository();
    const webhookSecret = 'meta_hardening_secret_987';
    const app = await buildApp(repo, {
      META_APP_SECRET: webhookSecret,
      META_WEBHOOK_VERIFY_TOKEN: 'voution_verify_hardening'
    });

    const reg = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/register',
      payload: { email: 'hardening@voution.test', name: 'Hardening User', password: 'StrongPassword123!' }
    });
    const cookie = extractCookie(reg.headers['set-cookie']);
    const userId = Number(reg.json().user.userId);
    const blogId = Number(reg.json().primaryBlogId);

    const userRow = (await repo.getUserById(userId))!;
    const brand = userRow.workspace.brands.find((b) => b.blogId === blogId)!;
    brand.connections.instagram.connected = true;
    brand.connections.instagram.verified = true;
    brand.connections.instagram.accountId = 'ig_biz_700';
    brand.connections.instagram.accountHandle = '@hardening';
    await repo.saveUser(userRow);
    await repo.saveOAuthCredential({
      blogId,
      userId,
      network: 'instagram',
      accessToken: 'ig_tok_700',
      refreshToken: null,
      expiresAt: null,
      accountId: 'ig_biz_700',
      accountHandle: '@hardening',
      updatedAt: new Date().toISOString()
    });

    // Flow 1: Opening DM + Follow gate (tests quick-reply 4xx fallback -> SEND -> unknown follow verify -> DONE)
    const createOpen = await app.inject({
      method: 'POST',
      url: '/api/v2/flows',
      headers: { cookie },
      payload: {
        blogId,
        name: 'Opening Fallback + Follow Verify',
        network: 'instagram',
        triggerType: 'comment',
        postScope: 'specific',
        targetPostIds: ['ig_post_only'],
        commentTrigger: 'withKeywords',
        keywordMatchMode: 'word',
        keywords: ['PDF'],
        openingDmEnabled: true,
        openingDmText: 'Want the PDF checklist?',
        openingButtonText: 'Yes send it',
        requireFollow: true,
        followPromptText: 'Please follow @hardening first!',
        dmText: 'Here is your checklist.',
        dmButtons: [{ title: 'Open PDF', url: 'https://voution.com/bio/pdf' }],
        delayPreset: 'instant'
      }
    });
    expect(createOpen.statusCode).toBe(200);
    const flowId = String(createOpen.json().data.id);

    const sentPayloads: Array<{ url: string; body: Record<string, unknown> }> = [];
    let rejectQuickReplyOnce = true;
    let followLookupMode: 'refused' | 'following' = 'refused';

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('fields=is_user_follow_business')) {
        if (followLookupMode === 'refused') {
          return new Response(JSON.stringify({ error: { message: 'User consent required' } }), { status: 400 });
        }
        return new Response(JSON.stringify({ is_user_follow_business: true }), { status: 200 });
      }
      const parsedBody = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      sentPayloads.push({ url, body: parsedBody });
      if (url.includes('/messages')) {
        const msg = parsedBody.message as Record<string, unknown> | undefined;
        if (rejectQuickReplyOnce && Array.isArray(msg?.quick_replies)) {
          rejectQuickReplyOnce = false;
          return new Response(JSON.stringify({ error: { message: 'Quick replies unsupported on private reply' } }), {
            status: 400
          });
        }
        return new Response(JSON.stringify({ message_id: `mid_h_${sentPayloads.length}` }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    // A. Unrelated follower who NEVER commented sends "DONE" DM -> must NOT trigger the follow-gated comment flow!
    followLookupMode = 'following';
    const rawStrayDone = JSON.stringify({
      object: 'instagram',
      entry: [
        {
          id: 'ig_biz_700',
          messaging: [
            {
              sender: { id: 'ig_stranger_99' },
              recipient: { id: 'ig_biz_700' },
              timestamp: 1734500000,
              message: { mid: 'mid_stray_done', text: 'DONE' }
            }
          ]
        }
      ]
    });
    const whStray = await app.inject({
      method: 'POST',
      url: '/api/v2/webhooks/instagram',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': signMetaWebhook(webhookSecret, rawStrayDone) },
      payload: rawStrayDone
    });
    expect(whStray.statusCode).toBe(200);
    expect(whStray.json().triggeredFlows).toBe(0);
    expect(sentPayloads.length).toBe(0);

    // B. Comment "PDF" on target post -> quick_replies rejected 400 -> fallback text asks user to "Reply SEND..."
    followLookupMode = 'refused';
    const rawCmt = JSON.stringify({
      object: 'instagram',
      entry: [
        {
          id: 'ig_biz_700',
          changes: [
            {
              field: 'comments',
              value: {
                id: 'cmt_pdf_1',
                text: 'PDF please',
                media: { id: 'ig_post_only' },
                from: { id: 'ig_user_42', username: 'rina' }
              }
            }
          ]
        }
      ]
    });
    const whCmt = await app.inject({
      method: 'POST',
      url: '/api/v2/webhooks/instagram',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': signMetaWebhook(webhookSecret, rawCmt) },
      payload: rawCmt
    });
    expect(whCmt.statusCode).toBe(200);
    expect(whCmt.json().deliveredFlows).toBe(1);
    expect(sentPayloads.length).toBe(2);
    expect(Array.isArray((sentPayloads[0].body.message as { quick_replies?: unknown[] }).quick_replies)).toBe(true);
    const fallbackBodyText = String((sentPayloads[1].body.message as { text?: string }).text || '');
    expect(fallbackBodyText).toContain('Want the PDF checklist?');
    expect(fallbackBodyText).toMatch(/Reply SEND/i);

    // C. User follows fallback instruction and replies "SEND" while Meta still refuses profile lookup (unknown follow status)
    //    -> MUST send neutral follow-verification prompt (NOT "Please follow @hardening first!")
    sentPayloads.length = 0;
    const rawReplySend = JSON.stringify({
      object: 'instagram',
      entry: [
        {
          id: 'ig_biz_700',
          messaging: [
            {
              sender: { id: 'ig_user_42' },
              recipient: { id: 'ig_biz_700' },
              timestamp: 1734500010,
              message: { mid: 'mid_reply_send_1', text: fallbackBodyText.match(/SEND [a-f0-9]{12}/)![0] }
            }
          ]
        }
      ]
    });
    const whSend = await app.inject({
      method: 'POST',
      url: '/api/v2/webhooks/instagram',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': signMetaWebhook(webhookSecret, rawReplySend) },
      payload: rawReplySend
    });
    expect(whSend.statusCode).toBe(200);
    expect(whSend.json().deliveredFlows).toBe(1);
    const verifyMsg = sentPayloads[0].body.message as { text?: string; quick_replies?: Array<{ title: string; payload: string }> };
    expect(verifyMsg.text).not.toContain('Please follow @hardening first!');
    expect(verifyMsg.text).toMatch(/verify your follow status/i);
    expect(verifyMsg.quick_replies?.[0]?.title).toBe('Verify & get link');
    const oldRevPayload = verifyMsg.quick_replies?.[0]?.payload || '';

    // D. Operator edits the flow offer (changes CTA URL), bumping flow revision -> old postback tap is REJECTED!
    const editRes = await app.inject({
      method: 'PATCH',
      url: `/api/v2/flows/${flowId}`,
      headers: { cookie },
      payload: {
        dmText: 'Updated offer!',
        dmButtons: [{ title: 'New offer', url: 'https://voution.com/bio/new-offer' }]
      }
    });
    expect(editRes.statusCode).toBe(200);
    const updatedRev = computeFlowOfferRevision(editRes.json().data);
    expect(oldRevPayload.endsWith(`:${updatedRev}`)).toBe(false);

    sentPayloads.length = 0;
    followLookupMode = 'following';
    const rawStaleTap = JSON.stringify({
      object: 'instagram',
      entry: [
        {
          id: 'ig_biz_700',
          messaging: [
            {
              sender: { id: 'ig_user_42' },
              recipient: { id: 'ig_biz_700' },
              timestamp: 1734500050,
              postback: { mid: 'mid_stale_pb_1', title: 'Verify & get link', payload: oldRevPayload }
            }
          ]
        }
      ]
    });
    const whStaleTap = await app.inject({
      method: 'POST',
      url: '/api/v2/webhooks/instagram',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': signMetaWebhook(webhookSecret, rawStaleTap) },
      payload: rawStaleTap
    });
    expect(whStaleTap.statusCode).toBe(200);
    expect(whStaleTap.json().triggeredFlows).toBe(0);
    expect(sentPayloads.length).toBe(0);
  });

  it('preserves full text for CTA DMs over IG 160-char limit, keeps ordinary Inbox replies literal, keeps empty dmButtons text-only, and makes dedup atomic and non-evicting', async () => {
    const repo = new MemoryPlatformRepository();
    const igOnlySecret = 'ig_standalone_secret_only_123';
    const app = await buildApp(repo, {
      INSTAGRAM_APP_ID: 'ig_app_id_only_123',
      INSTAGRAM_APP_SECRET: igOnlySecret,
      META_WEBHOOK_VERIFY_TOKEN: 'voution_verify_atomic'
    });

    const reg = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/register',
      payload: { email: 'atomic@voution.test', name: 'Atomic Tester', password: 'StrongPassword123!' }
    });
    const cookie = extractCookie(reg.headers['set-cookie']);
    const userId = Number(reg.json().user.userId);
    const blogId = Number(reg.json().primaryBlogId);

    const userRow = (await repo.getUserById(userId))!;
    const brand = userRow.workspace.brands.find((b) => b.blogId === blogId)!;
    brand.connections.instagram.connected = true;
    brand.connections.instagram.verified = true;
    brand.connections.instagram.accountId = 'ig_biz_800';
    brand.connections.instagram.accountHandle = '@atomicbrand';
    userRow.workspace.plannerPosts.push({
      id: 'pp_pub_1',
      blogId,
      text: 'Published Planner Reel not yet synced in topPosts',
      networks: ['instagram'],
      status: 'PUBLISHED',
      scheduledAt: '2026-12-16T10:00:00Z',
      media: [{ type: 'VIDEO', url: 'https://cdn.example.com/v.mp4', thumbnailUrl: 'https://cdn.example.com/v.jpg' }],
      deliveryResults: [
        {
          network: 'instagram',
          status: 'PUBLISHED',
          providerPostId: 'ig_planner_only_901',
          attemptedAt: '2026-12-16T10:01:00Z'
        }
      ]
    });
    userRow.workspace.inboxThreads.push({
      id: 'thr_literal_1',
      blogId,
      network: 'instagram',
      channelType: 'DM',
      authorName: 'Alice',
      authorHandle: '@alice',
      externalSenderId: 'ig_alice_1',
      status: 'OPEN',
      updatedAt: new Date().toISOString(),
      messages: [
        {
          id: 'm_in_1',
          sender: 'customer',
          text: 'Show me a JSON example',
          timestamp: new Date().toISOString()
        }
      ]
    });
    await repo.saveUser(userRow);
    await repo.saveOAuthCredential({
      blogId,
      userId,
      network: 'instagram',
      accessToken: 'ig_tok_800',
      refreshToken: null,
      expiresAt: null,
      accountId: 'ig_biz_800',
      accountHandle: '@atomicbrand',
      updatedAt: new Date().toISOString()
    });

    // 1. /api/v2/flows/posts includes published plannerPosts for owned brands
    const postsRes = await app.inject({
      method: 'GET',
      url: `/api/v2/flows/posts?blogId=${blogId}&network=instagram`,
      headers: { cookie }
    });
    expect(postsRes.statusCode).toBe(200);
    expect((postsRes.json().data as Array<{ postId: string }>).some((p) => p.postId === 'ig_planner_only_901')).toBe(true);

    // 2. /api/v2/flows/webhook-status reports separate IG vs FB signing and unsubscribed account status
    const whStatusBefore = await app.inject({
      method: 'GET',
      url: `/api/v2/flows/webhook-status?blogId=${blogId}`,
      headers: { cookie }
    });
    expect(whStatusBefore.statusCode).toBe(200);
    expect(whStatusBefore.json().data.instagramSigningConfigured).toBe(true);
    expect(whStatusBefore.json().data.facebookSigningConfigured).toBe(false);
    expect(whStatusBefore.json().data.connectedChannels.instagram.accountWebhookSubscribed).toBe(false);

    // 3. Reject mailto: CTA URL on create and simulate; blank keywords on new draft simulation default to ['INFO']
    const badMailtoCreate = await app.inject({
      method: 'POST',
      url: '/api/v2/flows',
      headers: { cookie },
      payload: {
        blogId,
        name: 'Mailto CTA',
        network: 'instagram',
        dmText: 'Email us',
        dmButtons: [{ title: 'Email', url: 'mailto:test@example.com' }]
      }
    });
    expect(badMailtoCreate.statusCode).toBe(400);

    const badMailtoSim = await app.inject({
      method: 'POST',
      url: '/api/v2/flows/simulate',
      headers: { cookie },
      payload: {
        blogId,
        network: 'instagram',
        eventKind: 'comment',
        text: 'INFO',
        flowDraft: {
          network: 'instagram',
          dmText: 'Email us',
          dmButtons: [{ title: 'Email', url: 'mailto:test@example.com' }]
        }
      }
    });
    expect(badMailtoSim.statusCode).toBe(400);

    const blankKwSim = await app.inject({
      method: 'POST',
      url: '/api/v2/flows/simulate',
      headers: { cookie },
      payload: {
        blogId,
        network: 'instagram',
        eventKind: 'comment',
        text: 'INFO',
        flowDraft: {
          network: 'instagram',
          triggerType: 'comment',
          commentTrigger: 'withKeywords',
          keywords: [],
          dmText: 'Plain text only!',
          dmButtons: [],
          followUpText: 'Extra note preserved'
        }
      }
    });
    expect(blankKwSim.statusCode).toBe(200);
    expect(blankKwSim.json().data.matched).toBe(true);
    expect(blankKwSim.json().data.matches[0].matchedKeyword).toBe('INFO');
    // Explicit dmButtons: [] keeps text-only with followUpText and NO default voution.com URL
    expect(blankKwSim.json().data.matches[0].dm.displayText).toBe('Plain text only!\n\nExtra note preserved');

    // 4. POST /api/v2/flows/webhook-subscribe calls Meta /subscribed_apps and marks account subscribed
    const sentMeta: Array<{ url: string; body: Record<string, unknown> }> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      let parsedBody: Record<string, unknown> = {};
      if (init?.body && typeof init.body === 'string') {
        try {
          parsedBody = JSON.parse(init.body) as Record<string, unknown>;
        } catch {
          parsedBody = { raw: init.body };
        }
      }
      sentMeta.push({ url, body: parsedBody });
      if (url.includes('/subscribed_apps')) {
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ message_id: `mid_a_${sentMeta.length}` }), { status: 200 });
    });

    vi.mocked(globalThis.fetch).mockResolvedValueOnce(new Response('unreadable'));
    const uncertain = await app.inject({
      method: 'POST', url: '/api/v2/flows/webhook-subscribe', headers: { cookie },
      payload: { blogId, network: 'instagram' }
    });
    expect(uncertain.json().code).toBe('WEBHOOK_RECONCILIATION_REQUIRED');
    const pending = await app.inject({
      method: 'GET', url: `/api/v2/flows/webhook-status?blogId=${blogId}`, headers: { cookie }
    });
    expect(pending.json().data.webhookReview[0].accountId).toBe('ig_biz_800');
    const subRes = await app.inject({
      method: 'POST',
      url: '/api/v2/flows/webhook-subscribe',
      headers: { cookie },
      payload: { blogId, network: 'instagram' }
    });
    expect(subRes.statusCode).toBe(200);
    expect(sentMeta.some((m) => m.url.includes('/ig_biz_800/subscribed_apps'))).toBe(true);

    const whStatusAfter = await app.inject({
      method: 'GET',
      url: `/api/v2/flows/webhook-status?blogId=${blogId}`,
      headers: { cookie }
    });
    expect(whStatusAfter.json().data.webhookReview).toEqual([]);
    expect(whStatusAfter.json().data.connectedChannels.instagram.accountWebhookSubscribed).toBe(true);

    const reconnected = (await repo.getUserById(userId))!;
    reconnected.workspace.brands.find((b) => b.blogId === blogId)!.connections.instagram.connectAttemptId = 'new-attempt';
    await repo.saveUser(reconnected);
    const statusAfterReconnect = await app.inject({
      method: 'GET', url: `/api/v2/flows/webhook-status?blogId=${blogId}`, headers: { cookie }
    });
    expect(statusAfterReconnect.json().data.connectedChannels.instagram.accountWebhookSubscribed).toBe(false);

    // 5. Ordinary Inbox reply containing __voutionDm marker is sent LITERALLY as plain text (never decoded as buttons!)
    sentMeta.length = 0;
    const spoofText = '{"__voutionDm":1,"text":"spoof","buttons":[{"title":"Click","url":"https://evil.example"}]}';
    const inboxReplyRes = await app.inject({
      method: 'POST',
      url: '/api/v2/inbox/threads/thr_literal_1/messages',
      headers: { cookie },
      payload: { text: spoofText }
    });
    expect(inboxReplyRes.statusCode).toBe(200);
    const inboxMetaCall = sentMeta.find((m) => m.url.includes('/messages'));
    expect((inboxMetaCall?.body.message as { text?: string; attachment?: unknown })?.text).toBe(spoofText);
    expect((inboxMetaCall?.body.message as { attachment?: unknown })?.attachment).toBeUndefined();

    // 6. Long IG CTA DM (> 160 chars) delivers full untruncated text + link instead of truncating into a 160-char card
    const longInstruction =
      'Step 1: Open the checklist link below. Step 2: Duplicate it into your Notion workspace. Step 3: Reply READY if you want the bonus automation templates and video walkthrough for your team!';
    expect(longInstruction.length).toBeGreaterThan(160);
    const createLong = await app.inject({
      method: 'POST',
      url: '/api/v2/flows',
      headers: { cookie },
      payload: {
        blogId,
        name: 'Long IG CTA Flow',
        network: 'instagram',
        triggerType: 'comment',
        postScope: 'any',
        commentTrigger: 'withKeywords',
        keywordMatchMode: 'word',
        keywords: ['LONG'],
        dmText: longInstruction,
        sendPublicReply: true,
        publicReplies: ['Check your inbox'],
        dmButtons: [{ title: 'Open checklist', url: 'https://voution.com/bio/long' }],
        dedupePerUserPerPost: true,
        cooldownMinutes: 0,
        delayPreset: 'instant'
      }
    });
    expect(createLong.statusCode).toBe(200);
    const longFlowId = String(createLong.json().data.id);

    const unsupported = { blogId, network: 'facebook', name: 'Invalid', dmText: 'Hi', requireFollow: true };
    for (const [url, payload] of [
      ['/api/v2/flows', unsupported],
      ['/api/v2/flows/simulate', { blogId, network: 'facebook', text: 'Hi', flowDraft: unsupported }],
      [`/api/v2/flows/${longFlowId}`, unsupported]
    ] as const) {
      const res = await app.inject({ method: url.endsWith(longFlowId) ? 'PATCH' : 'POST', url, headers: { cookie }, payload });
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toContain('Instagram');
    }

    // 7. Transient enqueueFlowDeliveriesAtomic failure must NOT permanently block redelivery!
    const origEnqueue = repo.enqueueFlowDeliveriesAtomic.bind(repo);
    const enqueueSpy = vi.spyOn(repo, 'enqueueFlowDeliveriesAtomic').mockRejectedValueOnce(new Error('D1 transient write error'));

    sentMeta.length = 0;
    const rawLongCmt = JSON.stringify({
      object: 'instagram',
      entry: [
        {
          id: 'ig_biz_800',
          changes: [
            {
              field: 'comments',
              value: {
                id: 'cmt_long_retry_1',
                text: 'LONG guide please',
                media: { id: 'ig_media_long' },
                from: { id: 'ig_contact_1', username: 'dan' }
              }
            }
          ]
        }
      ]
    });
    const whFailOnce = await app.inject({
      method: 'POST',
      url: '/api/v2/webhooks/instagram',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': signMetaWebhook(igOnlySecret, rawLongCmt) },
      payload: rawLongCmt
    });
    expect(whFailOnce.statusCode).toBe(500);
    expect(sentMeta.length).toBe(0);

    // Restore normal enqueue and redeliver the exact same Meta webhook!
    enqueueSpy.mockImplementation(origEnqueue);
    const whRedeliver = await app.inject({
      method: 'POST',
      url: '/api/v2/webhooks/instagram',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': signMetaWebhook(igOnlySecret, rawLongCmt) },
      payload: rawLongCmt
    });
    expect(whRedeliver.statusCode).toBe(200);
    expect(whRedeliver.json().deliveredFlows).toBe(1);
    expect(sentMeta.filter((m) => m.url.includes('/cmt_long_retry_1/replies'))).toHaveLength(1);
    const deliveredMsg = sentMeta.find((m) => m.url.includes('/messages'))!.body.message as { text?: string; attachment?: unknown };
    expect(deliveredMsg.attachment).toBeUndefined();
    expect(deliveredMsg.text).toContain(longInstruction);
    expect(deliveredMsg.text).toContain('[Open checklist] https://voution.com/bio/long');

    // Verify no duplicate inbound customer message was saved on redelivery
    const afterRedeliverUser = (await repo.getUserById(userId))!;
    const matchingInMsgs = afterRedeliverUser.workspace.inboxThreads
      .flatMap((t) => t.messages)
      .filter((m) => m.externalMessageId === 'cmt_long_retry_1');
    expect(matchingInMsgs.length).toBe(1);

    // 8. Durable dedup does NOT evict contact #1 after >500 distinct contacts!
    const nowIso = new Date().toISOString();
    const bulkRows = [];
    for (let i = 2; i <= 510; i++) {
      bulkRows.push({
        deliveryKey: `bulk_key_${i}`,
        userId,
        blogId,
        threadId: `thr_bulk_${i}`,
        flowId: longFlowId,
        network: 'instagram' as const,
        senderId: `ig_contact_${i}`,
        commentId: `cmt_bulk_${i}`,
        contactHandle: `@user_${i}`,
        triggerText: 'LONG',
        dmPayload: 'Plain fallback',
        dedupeKey: `ig_contact_${i}:ig_media_long`,
        cooldownMinutes: 0,
        status: 'PENDING' as const,
        attempts: 0,
        lastError: null,
        nextRetryAt: new Date(Date.now() + 3600_000).toISOString(),
        claimedAt: null,
        createdAt: nowIso,
        updatedAt: nowIso
      });
    }
    await repo.enqueueFlowDeliveriesAtomic(bulkRows);
    const activeForContact1 = await repo.listActiveFlowDedupeKeys(
      [longFlowId],
      'ig_contact_1:ig_media_long',
      new Date().toISOString()
    );
    expect(activeForContact1).toContain(longFlowId);
  });
});
