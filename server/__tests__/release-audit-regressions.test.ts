import { ensureFreshOAuthCredential } from '../services/socialTransport.js';
import { mockPublicHttps } from './mockPublicHttps.js';
import { afterEach, expect, it, vi } from 'vitest';
import { buildBrowserTestApp as buildApp } from './testBrowserApp.js';
import { handleEdgeApiRequest } from '../cloudflare/edgeRouter.js';
import { runScheduledJobs } from '../jobs/scheduler.js';
import { hmacSha256Hex } from '../security/crypto.js';
import { computeNextAutoListRunIso } from '../services/autolistSchedule.js';
import { handleStripeWebhook } from '../services/billing.js';
import { buildPostRow } from '../services/postMetrics.js';
import { publishPostToConnectedNetworks } from '../services/socialPublish.js';
import { resolveZonedLocalDateTime } from '../services/timezone.js';
import { planCheckoutAction } from '../../src/utils/planCheckout.js';
import type { NetworkKey, PaymentOrderRow, PlannerPost, PlatformRepository } from '../types.js';
import { createBrandHarness, REPOS } from './audit7Batch7Harness.js';

const appClosers: Array<() => Promise<void>> = [];

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const close of appClosers.splice(0)) await close();
});

async function workspace(repo: PlatformRepository, network: NetworkKey, tag: string) {
  const h = await createBrandHarness(`${tag}@example.test`, repo);
  appClosers.push(() => h.app.close());
  await repo.saveOAuthCredential({
    userId: h.userId, blogId: h.blogId, network, accessToken: 'mock', refreshToken: null,
    expiresAt: null, accountId: 'mock', accountName: 'Mock', updatedAt: new Date().toISOString()
  });
  return h;
}

for (const [label, makeRepo] of REPOS) {
  it.each(['instagram', 'threads', 'linkedin'] as const)('coalesces %s refreshes and protects a reconnect (' + label + ')', async network => {
    const repo = makeRepo();
    const h = await workspace(repo, network, 'refresh-' + network);
    const cred = (await repo.getOAuthCredential(h.blogId, network))!;
    cred.accessToken = network === 'instagram' ? 'igdirect:old' : 'old';
    cred.expiresAt = new Date(Date.now() - 1).toISOString();
    cred.refreshToken = network === 'linkedin' ? 'refresh' : null;
    await repo.saveOAuthCredential(cred);
    const request = () => ensureFreshOAuthCredential({ repo, cred,
      env: { LINKEDIN_CLIENT_ID: 'id', LINKEDIN_CLIENT_SECRET: 'secret' } });
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      Response.json({ access_token: 'new', expires_in: 360000 }));
    const [first, second] = await Promise.all([request(), request()]);
    expect(first.accessToken).toBe(network === 'instagram' ? 'igdirect:new' : 'new');
    expect(second).toEqual(first);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect((fetch.mock.calls[0]?.[1] as RequestInit | undefined)?.redirect).toBe('manual');
    await repo.saveOAuthCredential(cred);
    fetch.mockResolvedValueOnce(new Response(null, { status: 302, headers: { Location: 'https://evil.example/token' } }));
    await expect(request()).rejects.toThrow('refresh failed');
    fetch.mockImplementationOnce(async () => {
      await repo.saveOAuthCredential({ ...cred, accessToken: 'replacement' });
      return Response.json({ access_token: 'late' });
    });
    await expect(request()).rejects.toThrow('refresh failed');
    expect((await repo.getOAuthCredential(h.blogId, network))?.accessToken).toBe('replacement');
  });
}

function scheduledPost(blogId: number, network: NetworkKey, id: string): PlannerPost {
  return {
    id, blogId, networks: [network], text: 'Scheduled news', media: [],
    firstComment: '', notes: '', status: 'SCHEDULED',
    scheduledAt: new Date(Date.now() - 60_000).toISOString()
  };
}

for (const [label, makeRepo] of REPOS) {
  it(`renews a publishing claim throughout a slow provider request (${label})`, async () => {
    const repo = makeRepo();
    const h = await workspace(repo, 'twitter', 'slow-publish');
    await h.mutate((state) => { state.plannerPosts.push(scheduledPost(h.blogId, 'twitter', 'slow')); });
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const accept = () => Response.json({ data: { id: 'provider-id' } }, { status: 201 });
    const send = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => accept());
    send.mockImplementationOnce(async () => {
      started.resolve();
      await release.promise;
      return accept();
    });
    const first = runScheduledJobs(repo, undefined, { onlyUserId: h.userId });
    await started.promise;
    try {
      await vi.advanceTimersByTimeAsync(130_000);
      await runScheduledJobs(repo, undefined, { onlyUserId: h.userId });
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      release.resolve();
      await first;
    }
    expect((await h.workspace()).plannerPosts[0].status).toBe('PUBLISHED');
  });

  it(`limits coupon holds by user and expires abandoned reservations (#208, ${label})`, async () => {
    const repo = makeRepo();
    const reserve = (orderId: string, userId = 1) =>
      repo.reserveCouponRedemption({ orderId, userId, code: 'save', maxRedemptions: 3 });
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    try {
      expect((await reserve('first')).reserved).toBe(true);
      expect((await reserve('first')).reserved).toBe(true);
      expect((await reserve('second')).reserved).toBe(false);
      expect((await reserve('other', 2)).reserved).toBe(true);
      clock.mockReturnValue(now + 25 * 3600_000);
      expect(await reserve('replacement')).toEqual({ reserved: true, count: 1 });
      // An expired hold for a deleted coupon must not be revived with a fallback capacity of 1.
      const deletedHold = await repo.reserveCouponRedemption({
        orderId: 'deleted-expired', userId: 3, code: 'REMOVED', maxRedemptions: 0
      });
      expect(deletedHold.reserved).toBe(false);
    } finally {
      clock.mockRestore();
    }
  });

  it(`preserves a settled order and its coupon after a stale failure (${label})`, async () => {
    const repo = makeRepo();
    const makeOrder = (orderId: string): PaymentOrderRow => ({
      orderId, userId: 1, plan: 'STARTER', provider: 'stripe', providerRef: 'mock',
      amountIdr: 49000, amountUsd: 5, status: 'PENDING', couponCode: 'SAVE',
      checkoutUrl: null, createdAt: new Date().toISOString(), paidAt: null
    });
    const reserve = async (order: PaymentOrderRow) => {
      await repo.savePaymentOrder(order);
      await repo.reserveCouponRedemption({ orderId: order.orderId, userId: 1, code: 'SAVE', maxRedemptions: 3 });
    };
    const settled = makeOrder('settled-first');
    const earlyFailure = makeOrder('failed-first');
    await reserve(settled);
    expect(await repo.claimPaymentOrderFulfillment(settled.orderId)).toBe('claimed');
    expect(await repo.failPendingPaymentOrder(settled.orderId, 'EXPIRED')).toBeNull();
    await repo.completePaymentOrderFulfillment(settled.orderId, settled.createdAt);
    expect(await repo.failPendingPaymentOrder(settled.orderId, 'EXPIRED')).toBeNull();
    expect(await repo.getPaymentOrder(settled.orderId)).toMatchObject({ status: 'PAID' });
    expect(await repo.countCouponRedemptions('SAVE')).toBe(1);
    expect((await repo.reserveCouponRedemption({
      orderId: 'duplicate', userId: 1, code: 'SAVE', maxRedemptions: 3
    })).reserved).toBe(false);
    await reserve(earlyFailure);
    expect(await repo.failPendingPaymentOrder(earlyFailure.orderId, 'FAILED')).toBe('SAVE');
    expect(await repo.getPaymentOrder(earlyFailure.orderId)).toMatchObject({ status: 'FAILED' });
    expect(await repo.countCouponRedemptions('SAVE')).toBe(1);
    expect(await repo.claimPaymentOrderFulfillment(earlyFailure.orderId)).toBe('claimed');
    await repo.completePaymentOrderFulfillment(earlyFailure.orderId, earlyFailure.createdAt);
    expect(await repo.getPaymentOrder(earlyFailure.orderId)).toMatchObject({ status: 'PAID' });
    expect(await repo.countCouponRedemptions('SAVE')).toBe(2);
  });

  it(`keeps the newest measurement across overlapping inventory writes (${label})`, async () => {
    const repo = makeRepo();
    const post = {
      id: 'local-123', blogId: 1, network: 'instagram' as const, title: 'Update',
      publishedAt: '2026-11-30', providerPostId: 'mock-123', format: 'IMAGE'
    };
    const observe = (reach: number, hour: string) => buildPostRow(post, {
      reach, impressions: reach, interactions: 2, source: 'mock-insights',
      observedAt: `2026-12-01T${hour}:00:00.000Z`
    });
    await Promise.all([
      repo.upsertPostInventory(1, [observe(120, '12')]),
      repo.upsertPostInventory(1, [observe(80, '11')])
    ]);
    expect(await repo.listPostInventory(1)).toMatchObject([{ reach: 120 }]);
    await repo.upsertPostInventory(1, [observe(100, '13')]);
    expect(await repo.listPostInventory(1)).toMatchObject([{ reach: 100 }]);
  });
}

it('resumes a Threads chain at the first unsent reply and preserves the root publication time', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-01T23:55:00.000Z'));
  const repo = REPOS[0][1]();
  const h = await workspace(repo, 'threads', 'threads-retry');
  const state = await h.workspace();
  const post = {
    ...scheduledPost(h.blogId, 'threads', 'thread'),
    networkOverrides: { threads: { threadParts: ['Opening', 'Reply'] } }
  };
  const attempted: Array<[string | null, string | null]> = [];
  let replyAttempts = 0;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/threads_publish')) {
      return Response.json({ id: `accepted-${url.searchParams.get('creation_id')}` });
    }
    const text = url.searchParams.get('text');
    attempted.push([text, url.searchParams.get('reply_to_id')]);
    if (text === 'Reply' && ++replyAttempts === 1) return Response.json({}, { status: 503 });
    return Response.json({ id: text === 'Opening' ? 'root' : 'reply' });
  });
  const first = await publishPostToConnectedNetworks({ repo, workspace: state, post });
  expect(first.deliveryResults).toMatchObject([{
    status: 'FAILED',
    threadPartIds: ['accepted-root'],
    threadRootAttemptedAt: '2026-12-01T23:55:00.000Z'
  }]);
  vi.setSystemTime(new Date('2026-12-02T00:05:00.000Z'));
  const second = await publishPostToConnectedNetworks({ repo, workspace: state, post });
  expect(second.deliveryResults).toMatchObject([{
    status: 'PUBLISHED',
    providerPostId: 'accepted-root',
    attemptedAt: '2026-12-01T23:55:00.000Z'
  }]);
  expect(attempted).toEqual([['Opening', null], ['Reply', 'accepted-root'], ['Reply', 'accepted-root']]);
});

it('drains ten due publications in one VPS scheduler tick', async () => {
  const repo = REPOS[1][1]();
  const h = await workspace(repo, 'twitter', 'vps-burst');
  await h.mutate((state) => {
    for (let i = 0; i < 10; i += 1) {
      state.plannerPosts.push(scheduledPost(h.blogId, 'twitter', `batch-${i}`));
    }
  });
  let nextId = 0;
  const send = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
    Response.json({ data: { id: `provider-${++nextId}` } }, { status: 201 })
  );
  const summary = await runScheduledJobs(repo, undefined, { runtime: 'vps', pruneExpired: true });
  expect(summary.publishedCount).toBe(10);
  expect(summary.hasDuePostBacklog).toBe(false);
  expect(send).toHaveBeenCalledTimes(10);
});

it('requires a video ID for the direct YouTube upload path', async () => {
  mockPublicHttps();
  const repo = REPOS[0][1]();
  const h = await workspace(repo, 'youtube', 'direct-youtube-receipt');
  const post: PlannerPost = {
    ...scheduledPost(h.blogId, 'youtube', 'direct-upload'),
    media: [{ type: 'VIDEO', url: 'https://example.test/sample.mp4' }]
  };
  vi.spyOn(globalThis, 'fetch')
    .mockImplementationOnce(async () => new Response(new Uint8Array(16), { headers: { 'Content-Type': 'video/mp4' } }))
    .mockImplementationOnce(async () => new Response(null, { headers: { Location: 'https://www.googleapis.com/mock-session' } }))
    .mockImplementationOnce(async () => Response.json({}));
  const result = await publishPostToConnectedNetworks({ repo, workspace: await h.workspace(), post });
  expect(result.allSucceeded).toBe(false);
  expect(result.deliveryResults).toMatchObject([{ status: 'FAILED', detail: expect.stringContaining('video ID') }]);
});

it('offers renewals for finite paid terms and keeps permanent and trial actions distinct', () => {
  const paid = { plan: 'STARTER' as const, brandLimit: 2, validUntil: '2026-12-31T00:00:00Z' };
  expect(planCheckoutAction('STARTER', paid)).toBe('renew');
  expect(planCheckoutAction('STARTER', { ...paid, trialActive: true })).toBe('subscribe');
  expect(planCheckoutAction('STARTER', { ...paid, role: 'ADMIN' })).toBe('current');
  expect(planCheckoutAction('STARTER', { ...paid, validUntil: '2099-12-31T23:59:59.000Z' })).toBe('current');
  expect(planCheckoutAction('FREE', { ...paid, plan: 'FREE' })).toBe('current');
});

it.each([
  ['2026-03-08T04:30:00Z', '2026-03-08T14:00:00.000Z'],
  ['2026-11-01T03:30:00Z', '2026-11-01T15:00:00.000Z']
])('finds the next local occurrence around the clock change at %s', (start, next) => {
  expect(computeNextAutoListRunIso('Daily at 10:00', 'America/New_York', Date.parse(start))).toBe(next);
});

it.each(['2026-02-30T10:00', '2026-02-30T10:00Z', '2026-02-30T10:00+07:00'])(
  'rejects the impossible calendar date %s', (input) => {
    expect(resolveZonedLocalDateTime(input, 'Asia/Jakarta')).toMatchObject({ ok: false });
    expect(resolveZonedLocalDateTime('2028-02-29T10:00+07:00', 'Asia/Jakarta')).toMatchObject({ ok: true });
  }
);

it('rejects partial Turnstile settings during VPS startup and on the Worker auth config route', async () => {
  const env = { TURNSTILE_SITE_KEY: '', TURNSTILE_SECRET_KEY: 'server-only' };
  await expect(buildApp(REPOS[0][1](), env)).rejects.toThrow('Configure TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY together');
  const result = await handleEdgeApiRequest(new Request('https://example.test/api/v2/auth/config'), {
    ...env, ALLOW_EPHEMERAL_MEMORY_FALLBACK: 'true'
  });
  expect(result.status).toBe(503);
  expect(await result.text()).not.toContain(env.TURNSTILE_SECRET_KEY);
});

it('exposes the configured commit revision for release verification', async () => {
  const revision = 'abcdef0123456789abcdef0123456789abcdef01';
  const app = await buildApp(REPOS[0][1](), { APP_REVISION: revision });
  appClosers.push(() => app.close());
  const result = await app.inject('/api/v2/system/readiness');
  expect(result.json()).toMatchObject({ ok: true, revision });
});

it('keeps edited-publish receipt checkpoints hidden from planner listing and rejects direct PATCH publishing', async () => {
  const repo = REPOS[0][1]();
  const h = await workspace(repo, 'twitter', 'checkpoint-isolation');
  await repo.saveOAuthCredential({
    userId: h.userId, blogId: h.blogId, network: 'facebook', accessToken: 'mock', refreshToken: null,
    expiresAt: null, accountId: 'page-1', accountName: 'Page 1', updatedAt: new Date().toISOString()
  });
  const created = await h.app.inject({
    method: 'POST',
    url: '/api/v2/planner/posts',
    headers: { cookie: h.cookie },
    payload: {
      blogId: h.blogId,
      scheduledAt: new Date().toISOString(),
      text: 'Original copy',
      networks: ['twitter', 'facebook'],
      status: 'DRAFT'
    }
  });
  expect(created.statusCode).toBe(200);
  const postId = created.json().data.id as string;

  const fbStarted = Promise.withResolvers<void>();
  const fbRelease = Promise.withResolvers<void>();
  let fbCalls = 0;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input);
    if (url.includes('api.twitter.com')) {
      return Response.json({ data: { id: 'tw-1' } }, { status: 201 });
    }
    fbCalls += 1;
    fbStarted.resolve();
    await fbRelease.promise;
    return Response.json({ id: 'fb-1' }, { status: 200 });
  });

  const publishReq = h.app.inject({
    method: 'PATCH',
    url: `/api/v2/planner/posts/${postId}`,
    headers: { cookie: h.cookie },
    payload: { text: 'Edited on publish', status: 'PUBLISHED' }
  });
  await fbStarted.promise;

  try {
    const listed = await h.app.inject({
      method: 'GET',
      url: `/api/v2/planner/posts?blogId=${h.blogId}`,
      headers: { cookie: h.cookie }
    });
    expect(listed.statusCode).toBe(200);
    expect(listed.json().data.map((p: PlannerPost) => p.id)).toEqual([postId]);

    const rawPosts = (await h.workspace()).plannerPosts;
    const checkpoint = rawPosts.find((p) => p.id.startsWith(`${postId}-rev-`));
    expect(checkpoint?.receiptCheckpoint).toBe(true);

    const directPatch = await h.app.inject({
      method: 'PATCH',
      url: `/api/v2/planner/posts/${checkpoint!.id}`,
      headers: { cookie: h.cookie },
      payload: { status: 'PUBLISHED' }
    });
    expect(directPatch.statusCode).toBe(409);
    expect(fbCalls).toBe(1);
  } finally {
    fbRelease.resolve();
    const done = await publishReq;
    expect(done.statusCode).toBe(200);
  }
});

it('scopes VPS YouTube uploadKey to the connected channel ID', async () => {
  const repo = REPOS[0][1]();
  const h = await workspace(repo, 'youtube', 'yt-channel-scope');
  const seenKeys: string[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
    const parsed = JSON.parse(String(init?.body || '{}')) as { uploadKey?: string };
    if (parsed.uploadKey) seenKeys.push(parsed.uploadKey);
    return Response.json({ ok: true, data: { id: `vid-${seenKeys.length}`, title: 'T', privacyStatus: 'private', isShort: false, sizeBytes: 16, chunksUploaded: 1 } });
  });
  const env = { MEDIA_SERVER_URL: 'https://media.example.test', MEDIA_SERVER_SECRET: 'fixture-secret-only-for-local-tests' };
  const basePost: PlannerPost = {
    ...scheduledPost(h.blogId, 'youtube', 'yt-post'),
    media: [{ type: 'VIDEO', url: 'https://media.example.test/m/med_abc123' }]
  };

  for (const channelId of ['UC_CHANNEL_A', 'UC_CHANNEL_B']) {
    await repo.saveOAuthCredential({
      userId: h.userId, blogId: h.blogId, network: 'youtube', accessToken: `tok-${channelId}`,
      refreshToken: null, expiresAt: null, accountId: channelId, accountName: channelId,
      updatedAt: new Date().toISOString()
    });
    await publishPostToConnectedNetworks({
      repo, env, workspace: await h.workspace(), post: { ...basePost, deliveryResults: undefined }
    });
  }
  expect(seenKeys).toHaveLength(2);
  expect(seenKeys[0]).toContain('/UC_CHANNEL_A/');
  expect(seenKeys[1]).toContain('/UC_CHANNEL_B/');
  expect(seenKeys[0]).not.toBe(seenKeys[1]);
  // The pre-upgrade uploader excluded cover metadata from its key.
  await publishPostToConnectedNetworks({
    repo, env, workspace: await h.workspace(),
    post: { ...basePost, media: [{ ...basePost.media[0], coverOffsetMs: 1234 }], deliveryResults: undefined }
  });
  expect(seenKeys[2]).toBe(seenKeys[1]);
});

it('retries coupon count synchronization on repeated failure webhooks without releasing paid coupons', async () => {
  const repo = REPOS[1][1]();
  const secret = 'whsec_test_retry_coupon_sync';
  const now = new Date().toISOString();
  const meta = await repo.getGlobalMeta();
  meta.coupons.push({
    code: 'RETRY1', discountPct: 20, active: true, maxRedemptions: 1, redemptions: 1,
    planTarget: 'ALL', createdAt: now
  });
  await repo.saveGlobalMeta(meta);
  await repo.savePaymentOrder({
    orderId: 'ord_retry_sync', userId: 1, plan: 'STARTER', provider: 'stripe', providerRef: 'cs_1',
    amountIdr: 49000, amountUsd: 5, status: 'PENDING', couponCode: 'RETRY1',
    checkoutUrl: null, createdAt: now, paidAt: null
  });
  await repo.reserveCouponRedemption({ orderId: 'ord_retry_sync', userId: 1, code: 'RETRY1', maxRedemptions: 1 });

  const makePayload = (orderId: string) => JSON.stringify({
    type: 'checkout.session.expired',
    data: { object: { metadata: { order_id: orderId } } }
  });
  const sign = async (rawBody: string) => {
    const ts = String(Math.floor(Date.now() / 1000));
    const v1 = await hmacSha256Hex(secret, `${ts}.${rawBody}`);
    return `t=${ts},v1=${v1}`;
  };

  // First webhook fails the order and deletes the reservation, then simulates a transient sync failure
  const saveMetaSpy = vi.spyOn(repo, 'updateGlobalMeta').mockRejectedValueOnce(new Error('transient db write error'));
  const raw = makePayload('ord_retry_sync');
  await expect(handleStripeWebhook({
    repo, env: { STRIPE_WEBHOOK_SECRET: secret }, rawBody: raw, signatureHeader: await sign(raw)
  })).rejects.toThrow('transient db write error');
  saveMetaSpy.mockRestore();

  expect((await repo.getPaymentOrder('ord_retry_sync'))?.status).toBe('EXPIRED');
  expect((await repo.getGlobalMeta()).coupons.find((c) => c.code === 'RETRY1')?.redemptions).toBe(1);

  // Second delivery retries count synchronization even though the order is already EXPIRED
  const retryRes = await handleStripeWebhook({
    repo, env: { STRIPE_WEBHOOK_SECRET: secret }, rawBody: raw, signatureHeader: await sign(raw)
  });
  expect(retryRes).toEqual({ ok: true });
  expect((await repo.getGlobalMeta()).coupons.find((c) => c.code === 'RETRY1')?.redemptions).toBe(0);
});

it('continues processing remaining due posts when a publish claim is lost mid-dispatch', async () => {
  const repo = REPOS[1][1]();
  const h = await workspace(repo, 'twitter', 'claim-lost-continue');
  await repo.saveOAuthCredential({
    userId: h.userId, blogId: h.blogId, network: 'bluesky', accessToken: 'mock', refreshToken: null,
    expiresAt: null, accountId: 'did:plc:mock', accountName: 'Mock Bsky', updatedAt: new Date().toISOString()
  });
  await h.mutate((state) => {
    state.plannerPosts.push({
      ...scheduledPost(h.blogId, 'twitter', 'post-claim-lost'),
      networks: ['twitter', 'bluesky']
    });
    state.plannerPosts.push(scheduledPost(h.blogId, 'twitter', 'post-still-runs'));
  });

  const renewOrig = repo.renewPublishClaim.bind(repo);
  let lostCalls = 0;
  vi.spyOn(repo, 'renewPublishClaim').mockImplementation(async (postId, claimToken) => {
    if (postId === 'post-claim-lost') {
      lostCalls += 1;
      if (lostCalls >= 2) return false;
    }
    return renewOrig(postId, claimToken);
  });

  const calledUrls: string[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    calledUrls.push(String(input));
    return Response.json({ data: { id: `tw-${calledUrls.length}` } }, { status: 201 });
  });
  vi.spyOn(console, 'warn').mockImplementation(() => {});

  const summary = await runScheduledJobs(repo, undefined, { onlyUserId: h.userId });
  expect(summary.publishedCount).toBe(1);
  expect(calledUrls.some((u) => u.includes('bsky.social'))).toBe(false);
  const posts = (await h.workspace()).plannerPosts;
  expect(posts.find((p) => p.id === 'post-still-runs')?.status).toBe('PUBLISHED');
});

it('publishes multi-slide Instagram Stories sequentially and resumes from the failed slide without duplicates', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-10T09:30:00.000Z'));
  const repo = REPOS[0][1]();
  const h = await workspace(repo, 'instagram', 'ig-multi-story');
  const state = await h.workspace();
  const post: PlannerPost = {
    ...scheduledPost(h.blogId, 'instagram', 'ig-story-3'),
    media: [
      { id: 'm1', type: 'IMAGE', url: 'https://media.example.test/m/slide1.jpg' },
      { id: 'm2', type: 'VIDEO', url: 'https://media.example.test/m/slide2.mp4' },
      { id: 'm3', type: 'IMAGE', url: 'https://media.example.test/m/slide3.jpg' }
    ],
    networkOverrides: { instagram: { igPlacement: 'STORY', postFormat: 'STORY' } }
  };

  const createdMedia: Array<{ mediaType: unknown; url: unknown }> = [];
  const publishedCreationIds: string[] = [];
  let slide3Attempts = 0;

  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    if (url.includes('/media_publish')) {
      const body = JSON.parse(String(init?.body || '{}')) as { creation_id?: string };
      publishedCreationIds.push(body.creation_id || '');
      return Response.json({ id: `pub-${body.creation_id}` });
    }
    if (url.includes('fields=status_code')) {
      return Response.json({ status_code: 'FINISHED' });
    }
    if (url.includes('/media')) {
      const body = JSON.parse(String(init?.body || '{}')) as { media_type?: string; image_url?: string; video_url?: string };
      const assetUrl = body.image_url || body.video_url;
      createdMedia.push({ mediaType: body.media_type, url: assetUrl });
      if (assetUrl === 'https://media.example.test/m/slide3.jpg' && ++slide3Attempts === 1) {
        return Response.json({ error: 'transient' }, { status: 503 });
      }
      const idx = assetUrl?.includes('slide1') ? '1' : assetUrl?.includes('slide2') ? '2' : '3';
      return Response.json({ id: `ct-${idx}` });
    }
    return Response.json({}, { status: 404 });
  });

  const first = await publishPostToConnectedNetworks({ repo, workspace: state, post });
  expect(first.allSucceeded).toBe(false);
  expect(first.deliveryResults).toMatchObject([{
    network: 'instagram',
    status: 'FAILED',
    storySlideIds: ['pub-ct-1', 'pub-ct-2'],
    storyRootAttemptedAt: '2026-12-10T09:30:00.000Z'
  }]);

  vi.setSystemTime(new Date('2026-12-10T09:35:00.000Z'));
  const second = await publishPostToConnectedNetworks({ repo, workspace: state, post });
  expect(second.allSucceeded).toBe(true);
  expect(second.deliveryResults).toMatchObject([{
    network: 'instagram',
    status: 'PUBLISHED',
    detail: 'Posted live (3-slide Story)',
    providerPostId: 'pub-ct-1',
    storySlideIds: ['pub-ct-1', 'pub-ct-2', 'pub-ct-3'],
    attemptedAt: '2026-12-10T09:30:00.000Z'
  }]);
  expect(publishedCreationIds).toEqual(['ct-1', 'ct-2', 'ct-3']);
  expect(createdMedia).toEqual([
    { mediaType: 'STORIES', url: 'https://media.example.test/m/slide1.jpg' },
    { mediaType: 'STORIES', url: 'https://media.example.test/m/slide2.mp4' },
    { mediaType: 'STORIES', url: 'https://media.example.test/m/slide3.jpg' },
    { mediaType: 'STORIES', url: 'https://media.example.test/m/slide3.jpg' }
  ]);
});

it('publishes multi-slide Facebook Stories sequentially (mixed images/videos) and resumes on retry', async () => {
  const repo = REPOS[0][1]();
  const h = await workspace(repo, 'facebook', 'fb-multi-story');
  const state = await h.workspace();
  const post: PlannerPost = {
    ...scheduledPost(h.blogId, 'facebook', 'fb-story-3'),
    media: [
      { id: 'f1', type: 'IMAGE', url: 'https://media.example.test/m/fb1.jpg' },
      { id: 'f2', type: 'VIDEO', url: 'https://media.example.test/m/fb2.mp4' },
      { id: 'f3', type: 'IMAGE', url: 'https://media.example.test/m/fb3.jpg' }
    ],
    networkOverrides: { facebook: { fbPlacement: 'STORY', postFormat: 'STORY' } }
  };

  const publishedSlides: string[] = [];
  let slide3Attempts = 0;

  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    if (url.endsWith('/photos')) {
      const body = JSON.parse(String(init?.body || '{}')) as { url?: string };
      if (body.url?.includes('fb3.jpg') && ++slide3Attempts === 1) {
        return Response.json({}, { status: 503 });
      }
      return Response.json({ id: body.url?.includes('fb1') ? 'ph-1' : 'ph-3' });
    }
    if (url.endsWith('/photo_stories')) {
      const body = JSON.parse(String(init?.body || '{}')) as { photo_id?: string };
      const id = `story-${body.photo_id}`;
      publishedSlides.push(id);
      return Response.json({ post_id: id });
    }
    if (url.endsWith('/video_stories')) {
      const body = JSON.parse(String(init?.body || '{}')) as { upload_phase?: string; video_id?: string };
      if (body.upload_phase === 'start') {
        return Response.json({ video_id: 'vid-2', upload_url: 'https://rupload.facebook.com/mock-upload' });
      }
      const id = `story-${body.video_id}`;
      publishedSlides.push(id);
      return Response.json({ post_id: id, success: true });
    }
    if (url.includes('rupload.facebook.com')) {
      return Response.json({ success: true });
    }
    return Response.json({}, { status: 404 });
  });

  const first = await publishPostToConnectedNetworks({ repo, workspace: state, post });
  expect(first.allSucceeded).toBe(false);
  expect(first.deliveryResults).toMatchObject([{
    network: 'facebook',
    status: 'FAILED',
    storySlideIds: ['story-ph-1', 'story-vid-2']
  }]);

  const second = await publishPostToConnectedNetworks({ repo, workspace: state, post });
  expect(second.allSucceeded).toBe(true);
  expect(second.deliveryResults).toMatchObject([{
    network: 'facebook',
    status: 'PUBLISHED',
    detail: 'Posted live (3-slide Facebook Story)',
    providerPostId: 'story-ph-1',
    storySlideIds: ['story-ph-1', 'story-vid-2', 'story-ph-3']
  }]);
  expect(publishedSlides).toEqual(['story-ph-1', 'story-vid-2', 'story-ph-3']);
});

it('holds ambiguous writes across retry and honors bounded 429 backoff (#223, #231)', async () => {
  const repo = REPOS[0][1]();
  const h = await workspace(repo, 'twitter', 'delayed');
  const state = await h.workspace();
  const post = scheduledPost(h.blogId, 'twitter', 'delayed');
  const dispatch = () => publishPostToConnectedNetworks({ repo, workspace: state, post });
  const send = vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new DOMException('timeout', 'AbortError'));
  expect((await dispatch()).deliveryResults[0].status).toBe('UNCONFIRMED');
  expect((await dispatch()).allSucceeded).toBe(false);
  expect(send).toHaveBeenCalledTimes(1);
  vi.useFakeTimers({ toFake: ['Date'] });
  post.text = 'New revision';
  send.mockImplementation(async () => new Response('private', { status: 429, headers: { 'Retry-After': '180' } }));
  for (let attempt = 1; attempt < 3; attempt++) {
    const receipt = (await dispatch()).deliveryResults[0];
    expect(receipt.status).toBe('RETRY');
    expect(Date.parse(receipt.retryAt!) - Date.now()).toBe(180000);
    await dispatch();
    expect(send).toHaveBeenCalledTimes(1 + attempt);
    vi.setSystemTime(Date.now() + 180001);
  }
  expect((await dispatch()).deliveryResults[0]).toMatchObject({ status: 'FAILED', attempts: 3 });
  expect(post.notes).not.toContain('private');
});

it.each(['instagram', 'tiktok'] as const)('resumes %s video without reinitializing it (#228)', async network => {
  const repo = REPOS[0][1]();
  const h = await workspace(repo, network, 'processing-' + network);
  const state = await h.workspace();
  const post = scheduledPost(h.blogId, network, 'video');
  post.media = [{ id: 'clip', type: 'VIDEO', url: 'https://media.example/clip.mp4' }];
  post.networkOverrides = { instagram: { igPlacement: 'REELS' }, tiktok: { mode: 'DIRECT_POST' } };
  vi.useFakeTimers({ toFake: ['Date'] });
  let ready = false;
  let starts = 0;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
    const url = String(input);
    if (url.includes('status_code')) return Response.json({ status_code: ready ? 'FINISHED' : 'IN_PROGRESS' });
    if (url.includes('media_publish')) return Response.json({ id: 'confirmed' });
    if (url.includes('status/fetch')) return Response.json({ data: ready
      ? { status: 'PUBLISH_COMPLETE', publicaly_available_post_id: ['confirmed'] }
      : { status: 'PROCESSING_UPLOAD' } });
    starts++;
    return Response.json({ id: 'container', data: { publish_id: 'job' } });
  });
  const first = await publishPostToConnectedNetworks({ repo, workspace: state, post });
  expect(first.deliveryResults[0].status).toBe('PROCESSING');
  expect(first.allSucceeded).toBe(false);
  ready = true;
  vi.setSystemTime(Date.now() + 61000);
  const second = await publishPostToConnectedNetworks({ repo, workspace: state, post });
  expect(second.deliveryResults[0]).toMatchObject({ status: 'PUBLISHED', providerPostId: 'confirmed' });
  expect(starts).toBe(1);
});

it('confirms TikTok DRAFT_INBOX on SEND_TO_USER_INBOX and accepts Instagram PUBLISHED container status', async () => {
  const repo = REPOS[0][1]();
  const hTt = await workspace(repo, 'tiktok', 'tiktok-draft');
  const ttState = await hTt.workspace();
  const ttPost = scheduledPost(hTt.blogId, 'tiktok', 'draft-video');
  ttPost.media = [{ id: 'clip', type: 'VIDEO', url: 'https://media.example/clip.mp4' }];
  ttPost.networkOverrides = { tiktok: { mode: 'DRAFT_INBOX' } };
  vi.useFakeTimers({ toFake: ['Date'] });
  let ttReady = false;
  let ttStarts = 0;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
    const url = String(input);
    if (url.includes('status/fetch')) {
      return Response.json({ data: { status: ttReady ? 'SEND_TO_USER_INBOX' : 'PROCESSING_UPLOAD' } });
    }
    if (url.includes('status_code')) {
      return Response.json({ status_code: 'PUBLISHED' });
    }
    if (url.includes('media_publish')) {
      return Response.json({ id: 'ig-pub-1' });
    }
    ttStarts += 1;
    return Response.json({ id: 'ig-container-1', data: { publish_id: 'tt-inbox-job-1' } });
  });

  const ttFirst = await publishPostToConnectedNetworks({ repo, workspace: ttState, post: ttPost });
  expect(ttFirst.deliveryResults[0].status).toBe('PROCESSING');
  ttReady = true;
  vi.setSystemTime(Date.now() + 61000);
  const ttSecond = await publishPostToConnectedNetworks({ repo, workspace: ttState, post: ttPost });
  expect(ttSecond.deliveryResults[0]).toMatchObject({
    status: 'PUBLISHED',
    providerPostId: 'tt-inbox-job-1'
  });
  expect(ttStarts).toBe(1);

  const hIg = await workspace(repo, 'instagram', 'ig-published-container');
  const igState = await hIg.workspace();
  const igPost = scheduledPost(hIg.blogId, 'instagram', 'reel-video');
  igPost.media = [{ id: 'clip2', type: 'VIDEO', url: 'https://media.example/clip2.mp4' }];
  igPost.networkOverrides = { instagram: { igPlacement: 'REELS' } };
  const igRes = await publishPostToConnectedNetworks({ repo, workspace: igState, post: igPost });
  expect(igRes.deliveryResults[0]).toMatchObject({ status: 'PUBLISHED', providerPostId: 'ig-pub-1' });
});
