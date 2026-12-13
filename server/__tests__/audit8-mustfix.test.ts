import * as proactiveAlerts from '../services/proactiveAlerts.js';
import * as socialSync from '../services/socialSync.js';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runScheduledJobs } from '../jobs/scheduler.js';
import { buildPostRow } from '../services/postMetrics.js';
import { upsertDailyPoint, upsertTopPosts } from '../services/socialTransport.js';
import { createSyncHarness, setToday } from './auditSyncHarness.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const TODAY = '2026-12-05T10:00:00.000Z';

async function markConnected(
  h: Awaited<ReturnType<typeof createSyncHarness>>,
  network: 'instagram' | 'facebook',
  accountId = 'acct-1'
) {
  const owner = (await h.repo.getUserById(h.userId))!;
  const brand = owner.workspace.brands.find((b) => b.blogId === h.blogId)!;
  brand.connections[network].connected = true;
  brand.connections[network].verified = true;
  brand.connections[network].accountId = accountId;
  await h.repo.saveUser(owner);
  return owner;
}

describe('Audit #8 Must-Fix (#1-#6): cron auto-sync, subrequest cap, atomic /sync + rate limit, like-for-like compare, account isolation, tab preservation', () => {
  it.each([false, true])('rotates multiple stale channels within the tick deadline (slow=%s, #232)', async (slow) => {
    setToday(TODAY);
    const h = await createSyncHarness('cron-batch@beeloft.id', 'instagram');
    const cred = (await h.repo.getOAuthCredential(h.blogId, 'instagram'))!;
    const old = new Date(Date.parse(TODAY) - 8 * 3600_000).toISOString();
    await h.repo.saveOAuthCredential({ ...cred, network: 'facebook', updatedAt: old });
    await h.repo.touchOAuthCredentialSync(h.blogId, 'instagram', old);
    await markConnected(h, 'instagram');
    await markConnected(h, 'facebook');
    const evaluate = vi.spyOn(proactiveAlerts, 'evaluateBrandAlerts');
    const sync = vi.spyOn(socialSync, 'syncBrandChannelMetrics').mockImplementation(async ({ onlyNetwork }) => {
      if (slow) vi.setSystemTime(Date.parse(TODAY) + 45_000);
      return { syncedNetworks: [onlyNetwork!], skippedNetworks: [], partialNetworks: [], details: {} };
    });
    const tick = await runScheduledJobs(h.repo, undefined, { onlyUserId: h.userId, autoSyncStaleChannels: true });
    expect(tick.syncedChannelsCount).toBe(slow ? 1 : 2);
    expect(evaluate).toHaveBeenCalledWith(expect.objectContaining({ nowMs: Date.now() }));
    expect(new Set(sync.mock.calls.map(([args]) => args.onlyNetwork)).size).toBe(slow ? 1 : 2);
    await h.app.close();
  });

  it('#1: cron auto-syncs 1 stale connected channel (>6h old), archives 24h Stories to D1, and skips once fresh', async () => {
    setToday(TODAY);
    const h = await createSyncHarness('audit8-cron@beeloft.id', 'instagram');
    await markConnected(h, 'instagram', 'acct-1');

    // Backdate OAuth credential updatedAt to 8 hours ago so cron treats it as stale.
    const eightHoursAgo = new Date(Date.parse(TODAY) - 8 * 3600 * 1000).toISOString();
    await h.repo.touchOAuthCredentialSync(h.blogId, 'instagram', eightHoursAgo);

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('fields=followers_count,username')) {
        return new Response(JSON.stringify({ followers_count: 55100, follows_count: 6, username: 'beeloft' }), { status: 200 });
      }
      if (url.includes('/stories?')) {
        return new Response(
          JSON.stringify({
            data: [{ id: 'cron-story-1', caption: 'Auto-archived Story', media_type: 'IMAGE', timestamp: '2026-12-05T06:00:00+0000' }]
          }),
          { status: 200 }
        );
      }
      if (url.includes('/media?fields=')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      return new Response('{}', { status: 400 });
    });

    const tick1 = await runScheduledJobs(h.repo, undefined, { onlyUserId: h.userId, autoSyncStaleChannels: true });
    expect(tick1.syncedChannelsCount).toBe(1);

    const inv = await h.repo.listPostInventory(h.blogId, { network: 'instagram' });
    expect(inv.some((r) => r.id === 'ext-ig-cron-story-1' && r.contentKind === 'story')).toBe(true);

    // Immediate second tick skips because updated_at was rotated to now.
    const tick2 = await runScheduledJobs(h.repo, undefined, { onlyUserId: h.userId, autoSyncStaleChannels: true });
    expect(tick2.syncedChannelsCount).toBe(0);
    await h.app.close();
  });

  it('#2 & #3: POST /sync?network=instagram scopes to 1 channel, preserves concurrent Planner edits atomically, and enforces rate limit (429)', async () => {
    setToday(TODAY);
    const h = await createSyncHarness('audit8-sync-race@beeloft.id', 'instagram');

    // Mark Instagram and Facebook connected on the same brand to verify ?network=instagram only syncs Instagram.
    const owner = (await h.repo.getUserById(h.userId))!;
    const brand = owner.workspace.brands.find((b) => b.blogId === h.blogId)!;
    brand.connections.instagram.connected = true;
    brand.connections.instagram.verified = true;
    brand.connections.instagram.accountId = 'acct-1';
    brand.connections.facebook.connected = true;
    brand.connections.facebook.verified = true;
    brand.connections.facebook.accountId = 'fb-page-1';
    await h.repo.saveUser(owner);
    await h.repo.saveOAuthCredential({
      blogId: h.blogId,
      userId: h.userId,
      network: 'facebook',
      accessToken: 'fb-tok',
      refreshToken: null,
      expiresAt: null,
      accountId: 'fb-page-1',
      accountHandle: 'Beeloft FB',
      updatedAt: TODAY
    });

    let releaseSyncFetch!: () => void;
    let syncFetchStarted!: () => void;
    const syncGate = new Promise<void>((resolve) => { releaseSyncFetch = resolve; });
    const syncReady = new Promise<void>((resolve) => { syncFetchStarted = resolve; });
    const seenUrls: string[] = [];
    let gatedOnce = false;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      seenUrls.push(url);
      if (url.includes('fields=followers_count,username')) {
        if (!gatedOnce) {
          gatedOnce = true;
          syncFetchStarted();
          await syncGate;
        }
        return new Response(JSON.stringify({ followers_count: 55250, follows_count: 6, username: 'beeloft' }), { status: 200 });
      }
      if (url.includes('/media?fields=')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      return new Response('{}', { status: 400 });
    });

    const syncPromise = h.app.inject({
      method: 'POST',
      url: `/api/v2/brands/${h.blogId}/sync?network=instagram`,
      headers: { cookie: h.cookie }
    });
    await syncReady;

    // Concurrent Planner draft creation while /sync is waiting on Meta API.
    const concurrentDraft = await h.app.inject({
      method: 'POST',
      url: '/api/v2/planner/posts',
      headers: { cookie: h.cookie },
      payload: {
        blogId: h.blogId,
        text: 'Concurrent draft during sync',
        status: 'DRAFT',
        scheduledAt: '2026-12-06T09:00:00',
        networks: ['instagram']
      }
    });
    expect(concurrentDraft.statusCode).toBe(200);

    releaseSyncFetch();
    const syncRes = await syncPromise;
    expect(syncRes.statusCode).toBe(200);
    expect(syncRes.json().data.syncedNetworks).toEqual(['instagram']);
    // Facebook endpoints were NOT called when ?network=instagram was passed.
    expect(seenUrls.some((u) => u.includes('fb-page-1'))).toBe(false);

    // Both the concurrent Planner draft AND the synced followers count survived.
    const after = (await h.repo.getUserById(h.userId))!;
    expect(after.workspace.plannerPosts.some((p) => p.text === 'Concurrent draft during sync')).toBe(true);
    expect(
      after.workspace.metricsSeries[String(h.blogId)]?.instagram?.some((d) => d.followers === 55250)
    ).toBe(true);

    // Rapid calls hit rate limit (6 allowed per minute, 7th returns 429).
    for (let i = 0; i < 5; i += 1) {
      const r = await h.app.inject({
        method: 'POST',
        url: `/api/v2/brands/${h.blogId}/sync?network=instagram`,
        headers: { cookie: h.cookie }
      });
      expect(r.statusCode).toBe(200);
    }
    const throttled = await h.app.inject({
      method: 'POST',
      url: `/api/v2/brands/${h.blogId}/sync?network=instagram`,
      headers: { cookie: h.cookie }
    });
    expect(throttled.statusCode).toBe(429);
    await h.app.close();
  });

  it('#4: deep-dive Compare Period is like-for-like and suppresses inflated contentCount delta when previous post inventory is incomplete', async () => {
    setToday(TODAY);
    const h = await createSyncHarness('audit8-lfl@beeloft.id', 'instagram');
    const owner = await markConnected(h, 'instagram', 'acct-1');
    const brand = owner.workspace.brands.find((b) => b.blogId === h.blogId)!;
    const acct = brand.connections.instagram.accountId!;

    // Current 7 days (Nov 29 - Dec 5): all 7 days measured at 100 impressions each (total 700).
    // Previous 7 days (Nov 22 - Nov 28): only 1 day measured at 100 impressions (Nov 28, matching offset of Dec 5).
    for (let d = 29; d <= 30; d += 1) {
      upsertDailyPoint(owner.workspace, h.blogId, 'instagram', `2026-11-${d}`, { impressions: 100, reach: 50, clicks: 0, followers: 1000, interactions: 10 });
    }
    for (let d = 1; d <= 5; d += 1) {
      upsertDailyPoint(owner.workspace, h.blogId, 'instagram', `2026-12-0${d}`, { impressions: 100, reach: 50, clicks: 0, followers: 1000, interactions: 10 });
    }
    upsertDailyPoint(owner.workspace, h.blogId, 'instagram', '2026-11-28', { impressions: 100, reach: 50, clicks: 0, followers: 1000, interactions: 10 });

    // Partial post inventory coverage starting Nov 27 (does NOT cover Nov 22..26 of the previous window).
    const rows = [
      buildPostRow({ id: 'ext-ig-c1', blogId: h.blogId, network: 'instagram', title: 'Now 1', publishedAt: '2026-12-03', publishedTime: '2026-12-03T10:00:00Z', accountId: acct, format: 'IMAGE' }, { reach: 100, impressions: 200, impressionsUnit: 'views', observedAt: TODAY }),
      buildPostRow({ id: 'ext-ig-c2', blogId: h.blogId, network: 'instagram', title: 'Now 2', publishedAt: '2026-12-04', publishedTime: '2026-12-04T10:00:00Z', accountId: acct, format: 'IMAGE' }, { reach: 100, impressions: 200, impressionsUnit: 'views', observedAt: TODAY }),
      buildPostRow({ id: 'ext-ig-p1', blogId: h.blogId, network: 'instagram', title: 'Prev 1', publishedAt: '2026-11-28', publishedTime: '2026-11-28T10:00:00Z', accountId: acct, format: 'IMAGE' }, { reach: 100, impressions: 200, impressionsUnit: 'views', observedAt: TODAY })
    ];
    upsertTopPosts(owner.workspace, rows);
    await h.repo.upsertPostInventory(h.userId, rows);
    owner.workspace.metricSnapshots = {
      [String(h.blogId)]: {
        instagram: {
          objects: {},
          totals: {},
          postInventory: { coveredFrom: '2026-11-27T00:00:00.000Z', newestSeen: '2026-12-04T10:00:00.000Z', cursor: 'after=3', complete: false, updatedAt: TODAY }
        }
      }
    };
    await h.repo.saveUser(owner);

    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v2/evolution/deep-dive?blogId=${h.blogId}&network=instagram&days=7&compare=previous`,
      headers: { cookie: h.cookie }
    });
    expect(res.statusCode).toBe(200);
    const compare = res.json().data.compare.metrics;
    // Like-for-like: 100 vs 100 on the 1 comparable day -> 0% (NOT +600%).
    expect(compare.impressions.deltaPct).toBe(0);
    expect(compare.reach.deltaPct).toBe(0);
    // Partial coverage in previous window -> contentCount delta suppressed to null.
    expect(compare.contentCount.deltaPct).toBeNull();
    await h.app.close();
  });

  it('#6: switching Instagram account hides old account posts and stale audience demographics', async () => {
    setToday(TODAY);
    const h = await createSyncHarness('audit8-acct@beeloft.id', 'instagram');
    const owner = await markConnected(h, 'instagram', 'ig-account-NEW');

    const oldRow = buildPostRow(
      { id: 'ext-ig-old1', blogId: h.blogId, network: 'instagram', title: 'Old Account Post', publishedAt: '2026-12-03', publishedTime: '2026-12-03T10:00:00Z', accountId: 'ig-account-OLD', format: 'IMAGE' },
      { reach: 5000, impressions: 9000, impressionsUnit: 'views', observedAt: TODAY }
    );
    const newRow = buildPostRow(
      { id: 'ext-ig-new1', blogId: h.blogId, network: 'instagram', title: 'New Account Post', publishedAt: '2026-12-04', publishedTime: '2026-12-04T10:00:00Z', accountId: 'ig-account-NEW', format: 'IMAGE' },
      { reach: 200, impressions: 400, impressionsUnit: 'views', observedAt: TODAY }
    );
    upsertTopPosts(owner.workspace, [oldRow, newRow]);
    await h.repo.upsertPostInventory(h.userId, [oldRow, newRow]);
    owner.workspace.metricSnapshots = {
      [String(h.blogId)]: {
        instagram: {
          objects: {},
          totals: {},
          audience: {
            accountId: 'ig-account-OLD',
            followingCount: 999,
            demographics: {
              observedAt: TODAY,
              gender: [{ label: 'Female', value: 100, pct: 100 }],
              age: [],
              countries: [{ label: 'US', value: 100, pct: 100 }],
              cities: []
            }
          }
        }
      }
    };
    await h.repo.saveUser(owner);

    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v2/evolution/deep-dive?blogId=${h.blogId}&network=instagram&days=30`,
      headers: { cookie: h.cookie }
    });
    expect(res.statusCode).toBe(200);
    const data = res.json().data;
    expect(data.contentGroups.posts.items.map((p: { id: string }) => p.id)).toEqual(['ext-ig-new1']);
    expect(data.demographics.available).toBe(false);
    expect(data.community.following).toBeNull();
    await h.app.close();
  });

  it('#5: EvolutionView keeps deepDive mounted when changing days/compare so active tab does not reset', () => {
    const src = fs.readFileSync(path.resolve(process.cwd(), 'src/views/app/EvolutionView.vue'), 'utf8');
    const loadFn = src.slice(src.indexOf('async function loadSummary'), src.indexOf('async function connectWebNow'));
    expect(loadFn).not.toContain('\n  deepDive.value = null;');
    expect(loadFn).toContain('if (!supportsDeepDive.value) deepDive.value = null;');
  });
});
