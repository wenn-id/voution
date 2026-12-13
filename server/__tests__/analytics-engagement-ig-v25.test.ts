import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../app.js';
import { syncSingleChannel } from '../services/socialSync.js';
import { D1PlatformRepository } from '../storage/d1Repository.js';
import { createSqliteD1Adapter, extractCookie } from './sqliteD1Helper.js';

async function registerOwner(app: Awaited<ReturnType<typeof buildApp>>, email: string) {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v2/auth/register',
    payload: { email, name: 'Analytics Owner', password: 'Password123!' }
  });
  expect(res.statusCode).toBe(200);
  const cookie = extractCookie(res.headers['set-cookie']);
  const status = await app.inject({
    method: 'GET',
    url: '/api/admin/userstatus',
    headers: { cookie }
  });
  return {
    cookie,
    userId: Number(status.json().userId),
    blogId: Number(res.json().primaryBlogId)
  };
}

describe('Analytics Engagement Rate Stability & Meta v25 Instagram Insights', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('excludes internal SPA route_view and session_init telemetry from Brand Summary and Website analytics while keeping real /s/collect beacons', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);
    const owner = await registerOwner(app, 'analytics-clean@beeloft.id');

    // Use two connectors with native reach to test cross-channel denominator isolation.
    const today = new Date().toISOString().slice(0, 10);
    const userRow = (await repo.getUserById(owner.userId))!;
    const brand = userRow.workspace.brands[0];
    brand.connections.facebook.connected = true;
    brand.connections.facebook.verified = true;
    brand.connections.instagram.connected = true;
    brand.connections.instagram.verified = true;
    brand.connections.web.connected = true;
    brand.connections.web.verified = true;
    userRow.workspace.metricsSeries[String(owner.blogId)] = {
      facebook: [{ date: today, impressions: 353, reach: 353, followers: 55, interactions: 0, clicks: 0 }],
      instagram: [{ date: today, impressions: 0, reach: 0, followers: 54943, interactions: 74, clicks: 0 }]
    };
    await repo.saveUser(userRow);

    // Simulate 12 internal SPA dashboard navigations (/s route_view) and 2 reloads (/s/session session_init)
    for (let i = 0; i < 2; i += 1) {
      await app.inject({
        method: 'POST',
        url: '/s/session',
        headers: { cookie: owner.cookie },
        payload: { visitorId: 'dash-user-1', path: '/evolution/brandSummary' }
      });
    }
    for (let i = 0; i < 12; i += 1) {
      await app.inject({
        method: 'POST',
        url: '/s',
        headers: { cookie: owner.cookie },
        payload: {
          visitorId: 'dash-user-1',
          sessionId: 'dash-ses-1',
          path: i % 2 === 0 ? '/evolution/instagram' : '/evolution/brandSummary',
          eventName: 'route_view'
        }
      });
    }

    const summaryBefore = await app.inject({
      method: 'GET',
      url: `/api/v2/evolution/summary?blogId=${owner.blogId}&network=brandSummary&days=30`,
      headers: { cookie: owner.cookie }
    });
    expect(summaryBefore.statusCode).toBe(200);
    const kpisBefore = summaryBefore.json().data.kpis as Array<{ id: string; value: unknown; deltaText: string }>;
    // Internal SPA clicks must NOT inflate impressions or interactions
    expect(kpisBefore.find((k) => k.id === 'impressions')?.value).toBe(353);
    expect(kpisBefore.find((k) => k.id === 'reach')?.value).toBe(353);
    // Audit #126: the brand is in REACH mode and the only day with interactions (Instagram, 74) has no
    // measured reach. The rate is unavailable: it is neither 74/353 (another network's reach) nor a
    // silent switch to followers (the former 0.13%) under the same label.
    expect(kpisBefore.find((k) => k.id === 'engagement')?.value).toBe('—');
    expect(kpisBefore.find((k) => k.id === 'engagement')?.deltaText).toContain(
      '74 interactions, daily reach unavailable'
    );

    // Sending 10 MORE internal route_views must leave Engagement Rate completely unchanged
    for (let i = 0; i < 10; i += 1) {
      await app.inject({
        method: 'POST',
        url: '/s',
        headers: { cookie: owner.cookie },
        payload: { visitorId: 'dash-user-1', sessionId: 'dash-ses-1', path: '/evolution/tiktok', eventName: 'route_view' }
      });
    }
    const summaryAfterSpa = await app.inject({
      method: 'GET',
      url: `/api/v2/evolution/summary?blogId=${owner.blogId}&network=brandSummary&days=30`,
      headers: { cookie: owner.cookie }
    });
    const kpisAfterSpa = summaryAfterSpa.json().data.kpis as Array<{ id: string; value: unknown }>;
    expect(kpisAfterSpa.find((k) => k.id === 'impressions')?.value).toBe(353);
    expect(kpisAfterSpa.find((k) => k.id === 'engagement')?.value).toBe('—');

    // Real external /s/collect tracker beacons STILL count in Website & Blog analytics
    const trackingKey = brand.trackingKey!;
    const collectRes = await app.inject({
      method: 'POST',
      url: '/s/collect',
      payload: { trackingKey, visitorId: 'ext-vis-1', sessionId: 'ext-ses-1', eventType: 'pageview', eventName: 'page_view', path: '/' }
    });
    expect(collectRes.statusCode).toBe(200);

    const webSummary = await app.inject({
      method: 'GET',
      url: `/api/v2/evolution/summary?blogId=${owner.blogId}&network=web&days=30`,
      headers: { cookie: owner.cookie }
    });
    const webKpis = webSummary.json().data.kpis as Array<{ id: string; value: unknown }>;
    expect(webKpis.find((k) => k.id === 'impressions')?.value).toBe(1);
    expect(webKpis.find((k) => k.id === 'reach')?.value).toBe(1);

    await app.close();
  });

  // Audit #116: replaces the former "proportional distribution across reach days" expectation.
  // Views are unequal (900 / 100) while reach is equal (100 / 100): a reach-proportional split of the
  // 1,000 range total would report 500 / 500, values the provider never returned.
  it('syncs Instagram Insights using Meta v25 reach (time_series) and exact per-day views (total_value), never allocating a range total by reach', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-03T10:00:00.000Z'));
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);
    const owner = await registerOwner(app, 'ig-v25-insights@beeloft.id');

    const cred = {
      blogId: owner.blogId,
      userId: owner.userId,
      network: 'instagram' as const,
      accessToken: 'SUAT_V25_TOKEN',
      refreshToken: null,
      expiresAt: null,
      accountId: '1784140011223344',
      accountHandle: '@beeloftbaby',
      updatedAt: new Date().toISOString()
    };
    await repo.saveOAuthCredential(cred);

    const seenUrls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      seenUrls.push(url);
      if (url.includes('fields=followers_count,username')) {
        return new Response(JSON.stringify({ followers_count: 54943, username: 'beeloftbaby' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (url.includes('/insights?metric=reach&period=day&metric_type=time_series')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                name: 'reach',
                period: 'day',
                values: [
                  { value: 100, end_time: '2026-12-02T08:00:00+0000' },
                  { value: 100, end_time: '2026-12-03T08:00:00+0000' }
                ]
              }
            ]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/insights?metric=views') && url.includes('metric_type=total_value')) {
        const since = Number(new URL(url).searchParams.get('since'));
        const until = Number(new URL(url).searchParams.get('until'));
        const dayEnd = (iso: string) => Math.floor(Date.parse(iso) / 1000);
        let views = 1000; // the 28-day range total
        let interactions: number | null = null;
        if (until - since === 86400) {
          // exact provider-day totals
          if (until === dayEnd('2026-12-02T08:00:00Z')) {
            views = 900;
            interactions = 0;
          } else if (until === dayEnd('2026-12-03T08:00:00Z')) {
            views = 100;
            interactions = 74;
          } else {
            return new Response(JSON.stringify({ error: { message: `Unexpected day window: ${url}` } }), { status: 400 });
          }
        }
        const data: Array<Record<string, unknown>> = [{ name: 'views', period: 'day', total_value: { value: views } }];
        if (interactions !== null && url.includes('total_interactions')) {
          data.push({ name: 'total_interactions', period: 'day', total_value: { value: interactions } });
        }
        return new Response(JSON.stringify({ data }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.includes('/media?fields=')) {
        return new Response(
          JSON.stringify({
            data: [
              { id: 'm1', caption: 'Post 1', media_type: 'REELS', timestamp: '2026-12-03T05:00:00+0000', like_count: 60, comments_count: 14 }
            ]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ error: { message: `Unexpected URL: ${url}` } }), { status: 400 });
    });

    const userRow = (await repo.getUserById(owner.userId))!;
    const brand = userRow.workspace.brands[0];
    brand.connections.instagram.connected = true;
    brand.connections.instagram.verified = true;

    const note = await syncSingleChannel({
      repo,
      workspace: userRow.workspace,
      brand,
      network: 'instagram',
      cred
    });
    expect(note).toMatch(/54[,.]943 followers/);
    await repo.saveUser(userRow);

    // Must never send deprecated metric=impressions,reach
    expect(seenUrls.some((u) => u.includes('metric=impressions'))).toBe(false);
    expect(seenUrls.some((u) => u.includes('metric=reach&period=day&metric_type=time_series'))).toBe(true);
    expect(seenUrls.some((u) => u.includes('metric=views&period=day&metric_type=total_value'))).toBe(true);

    const igPoints = userRow.workspace.metricsSeries[String(owner.blogId)]?.instagram ?? [];
    const totalImpressions = igPoints.reduce((s, p) => s + p.impressions, 0);
    const totalReach = igPoints.reduce((s, p) => s + p.reach, 0);
    expect(totalImpressions).toBe(1000);
    expect(totalReach).toBe(200);
    // Exact provider-day values, not the 500 / 500 reach-proportional split.
    // #129: a period ending Dec 2 08:00Z is the provider (Pacific) day of Dec 1.
    expect(igPoints.find((p) => p.date === '2026-12-01')?.impressions).toBe(900);
    expect(igPoints.find((p) => p.date === '2026-12-02')?.impressions).toBe(100);

    // The 28-day total is kept with its exact interval and units, outside the daily series.
    const igSnap = userRow.workspace.metricSnapshots?.[String(owner.blogId)]?.instagram;
    expect(igSnap?.totals.views_28d).toMatchObject({
      value: 1000,
      unit: 'views',
      kind: 'range_total',
      intervalEnd: '2026-12-03T08:00:00.000Z',
      intervalStart: '2026-11-05T08:00:00.000Z'
    });
    expect(igSnap?.totals['day:2026-12-01']).toMatchObject({
      value: 900,
      intervalStart: '2026-12-01T08:00:00.000Z',
      intervalEnd: '2026-12-02T08:00:00.000Z'
    });

    // Evolution summary reports reach-based Engagement Rate on the same dated facts: 74 / 200 = 37%
    const igSummary = await app.inject({
      method: 'GET',
      url: `/api/v2/evolution/summary?blogId=${owner.blogId}&network=instagram&days=30`,
      headers: { cookie: owner.cookie }
    });
    const igKpis = igSummary.json().data.kpis as Array<{ id: string; value: unknown }>;
    expect(igKpis.find((k) => k.id === 'impressions')?.value).toBe(1000);
    expect(igKpis.find((k) => k.id === 'reach')?.value).toBe(200);
    expect(igKpis.find((k) => k.id === 'engagement')?.value).toBe('37.00%');

    await app.close();
  });
});
