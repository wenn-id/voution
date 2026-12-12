import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildBrowserTestApp as buildApp } from './testBrowserApp.js';
import { runScheduledJobs } from '../jobs/scheduler.js';
import { syncBrandChannelMetrics } from '../services/socialSync.js';
import { D1PlatformRepository } from '../storage/d1Repository.js';
import { createSqliteD1Adapter, extractCookie } from './sqliteD1Helper.js';

async function registerUser(
  app: Awaited<ReturnType<typeof buildApp>>,
  email: string,
  name: string,
  password = 'Password123!'
) {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v2/auth/register',
    payload: { email, name, password }
  });
  expect(res.statusCode).toBe(200);
  const regBody = res.json();
  const cookie = extractCookie(res.headers['set-cookie']);
  const status = await app.inject({
    method: 'GET',
    url: '/api/admin/userstatus',
    headers: { cookie }
  });
  return {
    cookie,
    userId: Number(status.json().userId),
    blogId: Number(regBody.primaryBlogId)
  };
}

describe('Audit 6 P1 Release-Priority Findings (#98-#103 / Audit6 #1-#6)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('persists the final delivery receipt before attempting the inventory update', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);
    try {
      const owner = await registerUser(app, 'receipt-inventory@example.test', 'Receipt Owner');
      const now = new Date().toISOString();
      await repo.saveOAuthCredential({
        blogId: owner.blogId,
        userId: owner.userId,
        network: 'twitter',
        accessToken: 'mock-token',
        refreshToken: null,
        expiresAt: null,
        accountId: 'mock-account',
        accountName: 'Mock Account',
        updatedAt: now
      });
      const create = await app.inject({
        method: 'POST',
        url: '/api/v2/planner/posts',
        headers: { cookie: owner.cookie },
        payload: {
          blogId: owner.blogId,
          scheduledAt: now,
          text: 'Scheduled update',
          networks: ['twitter'],
          status: 'SCHEDULED'
        }
      });
      expect(create.statusCode).toBe(200);
      const postId = create.json().data.id;
      const send = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        Response.json({ data: { id: 'provider-receipt' } }, { status: 201 })
      );
      const seenReceipts: Array<string | undefined> = [];
      const writeInventory = vi.spyOn(repo, 'upsertPostInventory').mockImplementation(async () => {
        const stored = (await repo.getUserById(owner.userId))!.workspace.plannerPosts
          .find((post) => post.id === postId);
        seenReceipts.push(stored?.deliveryResults?.[0]?.providerPostId);
        throw new Error('Inventory unavailable');
      });
      vi.spyOn(console, 'error').mockImplementation(() => {});
      await runScheduledJobs(repo, undefined, { onlyUserId: owner.userId });
      await runScheduledJobs(repo, undefined, { onlyUserId: owner.userId });
      expect(writeInventory).toHaveBeenCalled();
      expect(seenReceipts).toEqual(seenReceipts.map(() => 'provider-receipt'));
      expect(send).toHaveBeenCalledTimes(1);
      const stored = (await repo.getUserById(owner.userId))!.workspace.plannerPosts
        .find((post) => post.id === postId);
      expect(stored?.status).toBe('PUBLISHED');
    } finally {
      await app.close();
    }
  });

  it('Audit6 #1 (#98): fails closed on Meta Ads budget writes when currency is unknown and lookup returns 503, and does not fabricate import currency from brand settings', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);
    const owner = await registerUser(app, 'p1-curr@beeloft.id', 'P1 Currency Owner');

    await repo.saveOAuthCredential({
      blogId: owner.blogId,
      userId: owner.userId,
      network: 'metaAds',
      accessToken: 'meta_p1_tok',
      refreshToken: null,
      expiresAt: null,
      accountId: 'act_unknown_curr',
      accountName: 'Legacy Ad Account',
      updatedAt: new Date().toISOString()
    });

    // Legacy campaign with NO saved currency
    const row = (await repo.getUserById(owner.userId))!;
    row.workspace.brands[0].currency = 'USD';
    row.workspace.brands[0].connections.metaAds.connected = true;
    row.workspace.brands[0].connections.metaAds.verified = true;
    row.workspace.brands[0].connections.metaAds.accountId = 'act_unknown_curr';
    row.workspace.adCampaigns.push({
      id: `meta-${owner.blogId}-camp_legacy_nocurr`,
      externalId: 'camp_legacy_nocurr',
      source: 'imported',
      blogId: owner.blogId,
      platform: 'metaAds',
      name: 'Legacy Unknown Currency Campaign',
      objective: 'CONVERSIONS',
      status: 'ACTIVE',
      dailyBudget: 50000,
      spend: 0,
      impressions: 0,
      clicks: 0,
      conversions: 0,
      revenue: 0
    });
    await repo.saveUser(row);

    const budgetWrites: Array<Record<string, unknown>> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('act_unknown_curr?fields=')) {
        return new Response('Service Unavailable', { status: 503 });
      }
      if (url.includes('/camp_legacy_nocurr') && init?.method === 'POST') {
        budgetWrites.push(JSON.parse(String(init.body || '{}')) as Record<string, unknown>);
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      }
      if (url.includes('act_unknown_curr/insights')) {
        return new Response(
          JSON.stringify({ data: [{ date_start: '2026-12-01', impressions: '100', clicks: '5', spend: '10' }] }),
          { status: 200 }
        );
      }
      if (url.includes('act_unknown_curr/campaigns')) {
        return new Response(
          JSON.stringify({
            data: [{ id: 'camp_imported_nocurr', name: 'No Currency Camp', status: 'ACTIVE', daily_budget: '100000' }]
          }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 404 });
    });

    // 1. Budget write MUST fail closed (503 AD_ACCOUNT_CURRENCY_UNVERIFIED) and send ZERO POSTs to Meta!
    const writeRes = await app.inject({
      method: 'PATCH',
      url: `/api/v2/advertising/campaigns/meta-${owner.blogId}-camp_legacy_nocurr`,
      headers: { cookie: owner.cookie },
      payload: { dailyBudget: 100000, confirmDailyBudget: 100000 }
    });
    expect(writeRes.statusCode).toBe(503);
    expect(writeRes.json().code).toBe('AD_ACCOUNT_CURRENCY_UNVERIFIED');
    expect(budgetWrites).toHaveLength(0);

    const afterFail = (await repo.getUserById(owner.userId))!.workspace.adCampaigns.find(
      (c) => c.externalId === 'camp_legacy_nocurr'
    )!;
    expect(afterFail.dailyBudget).toBe(50000);

    // 2. Import when Meta omits account currency MUST NOT fabricate currency from brand.currency ('USD')
    const syncRow = (await repo.getUserById(owner.userId))!;
    await syncBrandChannelMetrics({
      repo,
      workspace: syncRow.workspace,
      brand: syncRow.workspace.brands[0]
    });
    const importedNoCurr = syncRow.workspace.adCampaigns.find(
      (c) => c.externalId === 'camp_imported_nocurr'
    )!;
    expect(importedNoCurr.currency).toBeUndefined();
    expect(importedNoCurr.currencyOffset).toBeUndefined();

    await app.close();
  });

  it('Audit6 #2 (#99): reconciles authoritative ACTIVE status when pause ack arrives after resume (ABA status overlap)', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);
    const owner = await registerUser(app, 'p1-aba@beeloft.id', 'P1 ABA Owner');

    await repo.saveOAuthCredential({
      blogId: owner.blogId,
      userId: owner.userId,
      network: 'metaAds',
      accessToken: 'meta_aba_tok',
      refreshToken: null,
      expiresAt: null,
      accountId: 'act_aba_1',
      accountName: 'ABA Ads',
      updatedAt: new Date().toISOString()
    });

    const row = (await repo.getUserById(owner.userId))!;
    row.workspace.adCampaigns.push({
      id: `meta-${owner.blogId}-camp_aba_1`,
      externalId: 'camp_aba_1',
      source: 'imported',
      blogId: owner.blogId,
      platform: 'metaAds',
      name: 'ABA Race Campaign',
      objective: 'CONVERSIONS',
      status: 'ACTIVE',
      dailyBudget: 100000,
      spend: 0,
      impressions: 0,
      clicks: 0,
      conversions: 0,
      revenue: 0,
      currency: 'IDR',
      currencyOffset: 1
    });
    await repo.saveUser(row);

    let providerStatus: 'ACTIVE' | 'PAUSED' = 'ACTIVE';
    let pauseApplied!: () => void;
    let releasePauseAck!: () => void;
    const pauseStarted = new Promise<void>((r) => {
      pauseApplied = r;
    });
    const pauseGate = new Promise<void>((r) => {
      releasePauseAck = r;
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('/camp_aba_1') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body || '{}')) as { status?: 'ACTIVE' | 'PAUSED' };
        if (body.status === 'PAUSED') {
          providerStatus = 'PAUSED';
          pauseApplied();
          await pauseGate;
          return new Response(JSON.stringify({ success: true }), { status: 200 });
        }
        if (body.status === 'ACTIVE') {
          providerStatus = 'ACTIVE';
          return new Response(JSON.stringify({ success: true }), { status: 200 });
        }
      }
      if (url.includes('/camp_aba_1?fields=')) {
        return new Response(
          JSON.stringify({ id: 'camp_aba_1', status: providerStatus, daily_budget: '100000' }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 404 });
    });

    // 1. Pause starts and applies at provider, then ack is held
    const pausePromise = app.inject({
      method: 'PATCH',
      url: `/api/v2/advertising/campaigns/meta-${owner.blogId}-camp_aba_1`,
      headers: { cookie: owner.cookie },
      payload: { status: 'PAUSED' }
    });
    await pauseStarted;

    // 2. Resume applies ACTIVE at provider and returns 200
    const resumeRes = await app.inject({
      method: 'PATCH',
      url: `/api/v2/advertising/campaigns/meta-${owner.blogId}-camp_aba_1`,
      headers: { cookie: owner.cookie },
      payload: { status: 'ACTIVE' }
    });
    expect(resumeRes.statusCode).toBe(200);
    expect(providerStatus).toBe('ACTIVE');

    // 3. Release held pause ack last -> MUST reconcile provider's ACTIVE state instead of reverting DB to PAUSED!
    releasePauseAck();
    const pauseRes = await pausePromise;
    expect(pauseRes.statusCode).toBe(200);

    const finalCmp = (await repo.getUserById(owner.userId))!.workspace.adCampaigns.find(
      (c) => c.externalId === 'camp_aba_1'
    )!;
    expect(finalCmp.status).toBe('ACTIVE');

    await app.close();
  });

  it('Audit6 #3 (#100): does not inherit earlier Twitter receipt onto an edited retry caption and preserves old receipt separately', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);
    const owner = await registerUser(app, 'p1-partial@beeloft.id', 'P1 Partial Owner');

    await repo.saveOAuthCredential({
      blogId: owner.blogId,
      userId: owner.userId,
      network: 'twitter',
      accessToken: 'tw_part_tok',
      refreshToken: null,
      expiresAt: null,
      accountId: 'tw-part-1',
      accountName: '@part',
      updatedAt: new Date().toISOString()
    });
    await repo.saveOAuthCredential({
      blogId: owner.blogId,
      userId: owner.userId,
      network: 'facebook',
      accessToken: 'fb_part_tok',
      refreshToken: null,
      expiresAt: null,
      accountId: 'fb_page_1',
      accountName: 'Part FB',
      updatedAt: new Date().toISOString()
    });

    const futureIso = new Date(Date.now() + 3600_000).toISOString();
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/v2/planner/posts',
      headers: { cookie: owner.cookie },
      payload: {
        blogId: owner.blogId,
        scheduledAt: futureIso,
        text: 'Original caption',
        networks: ['twitter', 'facebook'],
        status: 'DRAFT'
      }
    });
    const postId = String(createRes.json().data.id);

    const tweetedTexts: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('api.twitter.com/2/tweets')) {
        const body = JSON.parse(String(init?.body || '{}')) as { text?: string };
        tweetedTexts.push(body.text || '');
        return new Response(
          JSON.stringify({ data: { id: `tw_msg_${tweetedTexts.length}` } }),
          { status: 201 }
        );
      }
      if (url.includes('graph.facebook.com')) {
        return new Response(JSON.stringify({ error: { message: 'FB rejected' } }), { status: 500 });
      }
      return new Response('{}', { status: 404 });
    });

    // 1. First publish: Twitter accepts "Original caption", Facebook fails
    const firstPub = await app.inject({
      method: 'PATCH',
      url: `/api/v2/planner/posts/${postId}`,
      headers: { cookie: owner.cookie },
      payload: { status: 'PUBLISHED' }
    });
    expect(firstPub.statusCode).toBe(200);
    expect(firstPub.json().data.status).toBe('FAILED');
    expect(tweetedTexts).toEqual(['Original caption']);

    // 2. Editor changes caption to "Second caption", keeps Twitter as sole destination, and retries!
    const retryEdited = await app.inject({
      method: 'PATCH',
      url: `/api/v2/planner/posts/${postId}`,
      headers: { cookie: owner.cookie },
      payload: {
        text: 'Second caption',
        networks: ['twitter'],
        status: 'PUBLISHED'
      }
    });
    expect(retryEdited.statusCode).toBe(200);
    expect(retryEdited.json().data.status).toBe('PUBLISHED');
    // Provider MUST actually receive "Second caption" (NOT skip Twitter using "Original caption"'s receipt!)
    expect(tweetedTexts).toEqual(['Original caption', 'Second caption']);

    const after = (await repo.getUserById(owner.userId))!;
    const currentPost = after.workspace.plannerPosts.find((p) => p.id === postId)!;
    expect(currentPost.text).toBe('Second caption');
    expect(currentPost.deliveryResults?.find((d) => d.network === 'twitter')?.providerPostId).toBe('tw_msg_2');

    // Earlier "Original caption" delivery is preserved separately on its immutable revision record
    const earlierRev = after.workspace.plannerPosts.find(
      (p) => p.id.startsWith(`${postId}-rev-`) && p.text === 'Original caption'
    );
    expect(earlierRev).toBeDefined();
    expect(earlierRev!.deliveryResults?.find((d) => d.network === 'twitter')?.providerPostId).toBe('tw_msg_1');

    await app.close();
  });

  it('Audit6 #4 (#101): preserves rescheduled post in scheduled_posts when older in-flight cron publish finalizes', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);
    const owner = await registerUser(app, 'p1-resched@beeloft.id', 'P1 Resched Owner');

    await repo.saveOAuthCredential({
      blogId: owner.blogId,
      userId: owner.userId,
      network: 'twitter',
      accessToken: 'tw_resched_tok',
      refreshToken: null,
      expiresAt: null,
      accountId: 'tw-rs-1',
      accountName: '@rs',
      updatedAt: new Date().toISOString()
    });

    const pastIso = new Date(Date.now() - 5 * 60_000).toISOString();
    const tomorrowIso = new Date(Date.now() + 24 * 3600_000).toISOString();
    const twoDaysAheadIso = new Date(Date.now() + 48 * 3600_000).toISOString();

    const row = (await repo.getUserById(owner.userId))!;
    row.workspace.brands[0].connections.twitter.connected = true;
    row.workspace.brands[0].connections.twitter.verified = true;
    row.workspace.brands[0].connections.twitter.accountId = 'tw-rs-1';
    row.workspace.plannerPosts.push({
      id: 'post-cron-resched',
      blogId: owner.blogId,
      scheduledAt: pastIso,
      text: 'Older scheduled caption',
      firstComment: '',
      media: [],
      networks: ['twitter'],
      status: 'SCHEDULED',
      notes: ''
    });
    await repo.saveUser(row);

    let fetchStarted!: () => void;
    let releaseFetch!: () => void;
    const fetchReady = new Promise<void>((r) => {
      fetchStarted = r;
    });
    const fetchGate = new Promise<void>((r) => {
      releaseFetch = r;
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input).includes('api.twitter.com/2/tweets')) {
        fetchStarted();
        await fetchGate;
        return new Response(JSON.stringify({ data: { id: 'tw_older_1' } }), { status: 201 });
      }
      return new Response('{}', { status: 404 });
    });

    // 1. Start cron publish of older revision
    const cronPromise = runScheduledJobs(repo, undefined, { onlyUserId: owner.userId });
    await fetchReady;

    // 2. Editor changes caption and reschedules for tomorrow while cron is in flight
    const reschedRes = await app.inject({
      method: 'PATCH',
      url: '/api/v2/planner/posts/post-cron-resched',
      headers: { cookie: owner.cookie },
      payload: {
        text: 'Tomorrow rescheduled caption',
        scheduledAt: tomorrowIso,
        status: 'SCHEDULED'
      }
    });
    expect(reschedRes.statusCode).toBe(200);

    // 3. Finish older cron publish
    releaseFetch();
    await cronPromise;

    // Live workspace post MUST be SCHEDULED for tomorrow AND present in due queue looking 2 days ahead!
    const after = (await repo.getUserById(owner.userId))!;
    const livePost = after.workspace.plannerPosts.find((p) => p.id === 'post-cron-resched')!;
    expect(livePost.status).toBe('SCHEDULED');
    expect(livePost.text).toBe('Tomorrow rescheduled caption');

    const dueInTwoDays = await repo.listDueScheduledPosts(twoDaysAheadIso, {
      onlyUserId: owner.userId
    });
    expect(dueInTwoDays.some((d) => d.postId === 'post-cron-resched')).toBe(true);

    await app.close();
  });

  it('Audit6 #5 (#102): preserves accepted publish receipt when post is trashed mid-flight and prevents duplicate delivery after restore', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);
    const owner = await registerUser(app, 'p1-trashpub@beeloft.id', 'P1 TrashPub Owner');

    await repo.saveOAuthCredential({
      blogId: owner.blogId,
      userId: owner.userId,
      network: 'twitter',
      accessToken: 'tw_trash_tok',
      refreshToken: null,
      expiresAt: null,
      accountId: 'tw-tr-1',
      accountName: '@tr',
      updatedAt: new Date().toISOString()
    });

    const futureIso = new Date(Date.now() + 24 * 3600_000).toISOString();
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/v2/planner/posts',
      headers: { cookie: owner.cookie },
      payload: {
        blogId: owner.blogId,
        scheduledAt: futureIso,
        text: 'Send once even if trashed mid-flight',
        networks: ['twitter'],
        status: 'SCHEDULED'
      }
    });
    const postId = String(createRes.json().data.id);

    let fetchStarted!: () => void;
    let releaseFetch!: () => void;
    const fetchReady = new Promise<void>((r) => {
      fetchStarted = r;
    });
    const fetchGate = new Promise<void>((r) => {
      releaseFetch = r;
    });

    let outboundDeliveries = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input).includes('api.twitter.com/2/tweets')) {
        outboundDeliveries += 1;
        if (outboundDeliveries === 1) {
          fetchStarted();
          await fetchGate;
        }
        return new Response(JSON.stringify({ data: { id: `tw_tr_${outboundDeliveries}` } }), {
          status: 201
        });
      }
      return new Response('{}', { status: 404 });
    });

    // 1. Start manual publish
    const pubPromise = app.inject({
      method: 'PATCH',
      url: `/api/v2/planner/posts/${postId}`,
      headers: { cookie: owner.cookie },
      payload: { status: 'PUBLISHED' }
    });
    await fetchReady;

    // 2. Move post to trash while provider call is pending
    const trashRes = await app.inject({
      method: 'DELETE',
      url: `/api/v2/planner/posts/${postId}`,
      headers: { cookie: owner.cookie }
    });
    expect(trashRes.statusCode).toBe(200);

    // 3. Provider accepts -> publish request returns 200 (NOT 404!) and persists accepted receipt
    releaseFetch();
    const pubRes = await pubPromise;
    expect(pubRes.statusCode).toBe(200);
    expect(outboundDeliveries).toBe(1);

    // 4. Restore post from trash -> MUST restore as PUBLISHED (NOT SCHEDULED!)
    const restoreRes = await app.inject({
      method: 'POST',
      url: `/api/v2/planner/deleted/${postId}/restore`,
      headers: { cookie: owner.cookie }
    });
    expect(restoreRes.statusCode).toBe(200);
    expect(restoreRes.json().data.status).toBe('PUBLISHED');

    // 5. Attempting to publish restored post again MUST NOT send a second outbound tweet!
    const retryPub = await app.inject({
      method: 'PATCH',
      url: `/api/v2/planner/posts/${postId}`,
      headers: { cookie: owner.cookie },
      payload: { status: 'PUBLISHED' }
    });
    expect(retryPub.statusCode).toBe(200);
    expect(outboundDeliveries).toBe(1);

    await app.close();
  });

  it('Audit6 #6 (#103): rejects legacy revision-less approval when an additional destination network was added to the post', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);
    const owner = await registerUser(app, 'p1-legacydest@beeloft.id', 'P1 LegacyDest Owner');

    const futureIso = new Date(Date.now() + 48 * 3600_000).toISOString();
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/v2/planner/posts',
      headers: { cookie: owner.cookie },
      payload: {
        blogId: owner.blogId,
        scheduledAt: futureIso,
        text: 'Same copy and time',
        networks: ['twitter', 'facebook'],
        status: 'DRAFT'
      }
    });
    const postId = String(createRes.json().data.id);
    const savedPost = createRes.json().data;

    // Seed pre-upgrade legacy review task with NO contentRevision and ONLY network: 'twitter'
    const row = (await repo.getUserById(owner.userId))!;
    row.workspace.reviewTasks.unshift({
      id: 'tsk-legacy-twitter-only',
      blogId: owner.blogId,
      postId,
      postText: 'Same copy and time',
      network: 'twitter',
      scheduledAt: savedPost.scheduledAt,
      requesterEmail: 'p1-legacydest@beeloft.id',
      assigneeEmail: 'p1-legacydest@beeloft.id',
      direction: 'received',
      status: 'PENDING',
      reviewerNote: '',
      createdAt: new Date().toISOString()
    });
    await repo.saveUser(row);

    const approveRes = await app.inject({
      method: 'PATCH',
      url: '/api/v2/tasks/tsk-legacy-twitter-only',
      headers: { cookie: owner.cookie },
      payload: { status: 'APPROVED' }
    });
    expect(approveRes.statusCode).toBe(409);
    expect(approveRes.json().code).toBe('STALE_REVIEW_REVISION');

    const postAfter = (await repo.getUserById(owner.userId))!.workspace.plannerPosts.find(
      (p) => p.id === postId
    )!;
    expect(postAfter.status).toBe('DRAFT');

    await app.close();
  });
});
