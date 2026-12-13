import { afterEach, expect, it, vi } from 'vitest';
import { createBrandHarness, kpiOf, REPOS } from './audit7Batch7Harness.js';
import { upsertDailyPoint } from '../services/socialTransport.js';
import { syncSingleChannel } from '../services/socialSync.js';
import { comparePeriodsLikeForLike, computeCanonicalBrandMetrics } from '../services/analyticsMetrics.js';
import { buildPostRow } from '../services/postMetrics.js';
import type { NetworkKey } from '../types.js';

const now = '2026-12-10T12:00:00.000Z';
const today = '2026-12-10';
const yesterday = '2026-12-09';
const nowMs = Date.parse(now);
const apps: Array<{ close(): Promise<void> }> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  for (const app of apps.splice(0)) await app.close();
});
async function setup(net: NetworkKey = 'instagram', backend = 0) {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(nowMs);
  const h = await createBrandHarness('analytics@example.com', REPOS[backend][1]());
  apps.push(h.app);
  const user = (await h.repo.getUserById(h.userId))!;
  const workspace = user.workspace;
  const brand = workspace.brands.find((b) => b.blogId === h.blogId)!;
  for (const c of Object.values(brand.connections)) c.connected = false;
  const accountId = '123456';
  Object.assign(brand.connections[net], { connected: true, verified: true, accountId });
  const save = () => h.repo.saveUser(user);
  const put = (date: string, values: Parameters<typeof upsertDailyPoint>[4]) =>
    upsertDailyPoint(workspace, h.blogId, net, date, values);
  const ctx = { repo: h.repo, workspace, brand, postInventory: [] };
  const metrics = (dateFrom = today, dateTo = today) =>
    computeCanonicalBrandMetrics({ ...ctx, dateFrom, dateTo, network: net, fillMissingDates: true });
  const sync = () =>
    syncSingleChannel({
      ...ctx,
      network: net,
      cred: {
        network: net,
        accountId,
        blogId: h.blogId,
        userId: h.userId,
        accessToken: 'fixture',
        refreshToken: null,
        expiresAt: null,
        accountHandle: 'fixture',
        updatedAt: now
      }
    });
  const query = (start = today, end = today) => 'network=' + net + '&dateFrom=' + start + '&dateTo=' + end;
  const summary = async (start = today, end = today) => {
    const r = await h.summary(query(start, end));
    expect(r.statusCode).toBe(200);
    return r.json().data;
  };
  const deep = async (start = today, end = today) => {
    const r = await h.get('/api/v2/evolution/deep-dive?blogId=' + h.blogId + '&' + query(start, end));
    expect(r.statusCode).toBe(200);
    return r.json().data;
  };
  return { h, ctx, workspace, brand, accountId, put, save, sync, metrics, summary, deep, query };
}

for (const i of [0, 1])
  it('A1 ' + REPOS[i][0] + ' | reach-only rows remain unknown until explicit zeros arrive', async () => {
    const f = await setup('instagram', i);
    f.put(yesterday, { impressions: 200, reach: 100, interactions: 10 });
    f.put(today, { reach: 900 });
    await f.save();
    const s = await f.summary();
    expect(s.series[0]).toMatchObject({ impressions: null, interactions: null, measured: true });
    expect(s.metricAvailability).toMatchObject({ impressions: 'unavailable', interactions: 'unavailable' });
    expect(kpiOf(s, 'impressions').value).toBe('—');
    const csv = await f.h.csv(f.query());
    expect(csv.res.statusCode).toBe(200);
    expect(csv.rows[0].slice(3, 5)).toEqual(['', '900']);
    const comparison = (await f.deep()).compare.metrics.impressions;
    expect(comparison).toMatchObject({ current: null, previous: 200, deltaPct: null });
    const m = await f.metrics(yesterday, today);
    expect(m.engagement.organicSocial).toMatchObject({
      numerator: 10,
      denominator: 100,
      rate: 10,
      coveredDays: 1,
      activeDays: 2
    });
    expect(
      comparePeriodsLikeForLike(await f.metrics(), await f.metrics(yesterday, yesterday), 1).changePct
    ).toBeNull();
    // Control: genuinely reported zero must remain zero.
    f.put(today, { impressions: 0, interactions: 0 });
    await f.save();
    expect((await f.summary()).series[0]).toMatchObject({ impressions: 0, interactions: 0 });
    expect((await f.h.csv(f.query())).rows[0].slice(3, 5)).toEqual(['0', '900']);
    expect((await f.deep()).compare.metrics.impressions.deltaPct).toBe(-100);
    expect((await f.metrics(yesterday, today)).engagement.organicSocial?.rate).toBe(1);
  });

it('A4 | one paired day in seven is a subset', async () => {
  const f = await setup();
  f.put('2026-12-03', { impressions: 50 });
  f.put(today, { impressions: 100 });
  await f.save();
  const response = await f.h.summary('network=brandSummary&days=7');
  const s = response.json().data;
  expect(s.comparison).toMatchObject({
    basis: 'subset',
    expectedAccountDays: 7,
    changePct: 100,
    comparedDays: 1,
    periodDays: 7
  });
  expect(kpiOf(s, 'impressions').deltaText).toContain('1 of 7 days');
});

it('A5 | pair only the days behind the change and surface full totals', async () => {
  const f = await setup();
  f.put('2026-12-07', { impressions: 100 });
  f.put('2026-12-08', { impressions: 900 });
  f.put(yesterday, { impressions: 200 });
  await f.save();
  expect((await f.deep(yesterday, today)).compare.metrics.impressions).toMatchObject({
    current: 200,
    previous: 100,
    observedPrevious: 1000,
    observedCurrent: 200,
    comparedAccountDays: 1,
    expectedAccountDays: 2,
    deltaPct: 100
  });
});

it.each([10, 0])('A6 | former activity cannot inflate growth or follower engagement with %i interactions', async (interactions) => {
  const f = await setup();
  f.brand.engagementRatioMode = 'FOLLOWERS';
  f.put('2026-12-07', { impressions: 50 });
  f.put('2026-12-08', { impressions: 50 });
  f.put(yesterday, { impressions: 50 });
  f.put(today, { impressions: 50, followers: 100, interactions });
  f.workspace.metricsSeries[String(f.h.blogId)].instagram!.push({
    accountId: 'old',
    date: yesterday,
    impressions: 900,
    reach: 100,
    followers: 1000,
    interactions: 90,
    clicks: 0
  });
  await f.save();
  const m = await f.metrics(yesterday, today);
  const p = await f.metrics('2026-12-07', '2026-12-08');
  expect(m.engagement.organicSocial).toMatchObject({
    numerator: interactions,
    denominator: 100,
    rate: interactions,
    reason: expect.stringContaining('left out'),
    uncoveredInteractions: 90
  });
  expect(comparePeriodsLikeForLike(m, p, 2).changePct).toBe(0);
  expect((await f.deep(yesterday, today)).compare.metrics.impressions.deltaPct).toBe(0);
});

it('A9 | YouTube views stay distinct and reach is unavailable', async () => {
  const f = await setup('youtube');
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    if (String(input).includes('/youtube/v3/channels'))
      return Response.json({ items: [{ id: f.accountId, statistics: { subscriberCount: '80' } }] });
    if (String(input).includes('youtubeanalytics.googleapis.com'))
      return Response.json({
        columnHeaders: ['day', 'views', 'likes', 'comments', 'shares'].map((name) => ({ name })),
        rows: [[yesterday, 250, 5, 0, 1]]
      });
    return new Response(null, { status: 404 });
  });
  expect(await f.sync()).toContain('dated YouTube Analytics');
  await f.save();
  const s = await f.summary(yesterday, yesterday);
  expect(kpiOf(s, 'impressions')).toMatchObject({ value: 250, label: 'YouTube Views', unit: 'views' });
  expect(kpiOf(s, 'reach').value).toBe('—');
  expect(s.series[0].reach).toBeNull();
  expect(s.metricAvailability.reach).toBe('unavailable');
  expect(s.deliveryTotals).toEqual({ impressions: null, views: 250, pageviews: null });
  expect((await f.h.csv(f.query(yesterday, yesterday))).res.body).toContain('channel,views,reach');
});

it('A16 | filter KPIs and post rankings by the same historical account', async () => {
  const f = await setup();
  f.put(today, { impressions: 10 });
  f.workspace.metricsSeries[String(f.h.blogId)].instagram!.push({
    accountId: 'old',
    date: today,
    impressions: 900,
    reach: 100,
    followers: 1000,
    interactions: 90,
    clicks: 0
  });
  f.workspace.topPosts = [f.accountId, 'old'].map((accountId) =>
    buildPostRow(
      {
        accountId,
        id: 'post' + accountId,
        network: 'instagram',
        blogId: f.h.blogId,
        title: 'Example',
        publishedAt: today,
        publishedTime: today + 'T10:00:00Z',
        format: 'Post'
      },
      { source: 'fixture', observedAt: now, reach: 100 }
    )
  );
  await f.save();
  const s = (await f.h.summary(f.query() + '&accountId=old')).json().data;
  expect(kpiOf(s, 'impressions').value).toBe(900);
  expect(s.topPosts.map((p: { accountId: string }) => p.accountId)).toEqual(['old']);
  expect(s.topPostsCoverage[0].status).toBe('unknown');
  const deep = await f.h.get(
    '/api/v2/evolution/deep-dive?blogId=' + f.h.blogId + '&' + f.query() + '&accountId=old'
  );
  expect(deep.json().data.compare.metrics.impressions.current).toBe(900);
  expect(deep.json().data.contentGroups.posts.items.map((p: { accountId: string }) => p.accountId)).toEqual([
    'old'
  ]);
  const rows = await f.h.csv(f.query() + '&accountId=old');
  expect(rows.rows.map((r) => r[3])).toEqual(['900']);
});

it('A6 | unfiltered deep dives compare historical measurements across both periods', async () => {
  const f = await setup();
  const old = { accountId: 'old', reach: 10, interactions: 2, followers: 20, clicks: 1 };
  f.put(today, { impressions: 250 });
  f.workspace.metricsSeries[String(f.h.blogId)].instagram!.push(
    { ...old, date: yesterday, impressions: 25 },
    { ...old, date: today, impressions: 50 }
  );
  await f.save();
  expect((await f.deep()).compare.metrics.impressions).toMatchObject({
    observedCurrent: 300,
    previous: 25,
    current: 50,
    deltaPct: 100,
    comparedAccountDays: 1
  });
});

it('A5/A6 | no relative change across accounts or over an explicit zero baseline', async () => {
  const f = await setup();
  f.put(today, { impressions: 250, reach: 100, interactions: 20 });
  f.workspace.metricsSeries[String(f.h.blogId)].instagram!.push({
    date: yesterday,
    accountId: 'other',
    impressions: 25,
    reach: 10,
    interactions: 2,
    followers: 20,
    clicks: 1
  });
  await f.save();
  const compare = (await f.deep()).compare.metrics;
  for (const [key, previous] of Object.entries({ impressions: 25, reach: 10, interactions: 2 })) {
    expect(compare[key]).toMatchObject({ previous, comparedAccountDays: 0, deltaPct: null });
  }
  expect(comparePeriodsLikeForLike(await f.metrics(), await f.metrics(yesterday, yesterday), 1)).toMatchObject({
    basis: 'unavailable',
    changePct: null,
    comparedAccountDays: 0
  });
  f.put(yesterday, { impressions: 0, reach: 50, interactions: 10 });
  await f.save();
  const withZero = (await f.deep()).compare.metrics;
  expect(withZero.impressions).toMatchObject({ previous: 0, current: 250, deltaPct: null });
  expect(withZero.reach.deltaPct).toBe(100);
  expect(withZero.interactions.deltaPct).toBe(100);
});

it('A1/A9 | split impressions, video views, pageviews and paid data on the same date', async () => {
  const f = await setup('youtube');
  f.put(today, { impressions: 250 });
  for (const network of ['twitter', 'web', 'metaAds'] as const) f.brand.connections[network].connected = true;
  upsertDailyPoint(f.workspace, f.h.blogId, 'twitter', today, { impressions: 400 });
  upsertDailyPoint(f.workspace, f.h.blogId, 'metaAds', today, { impressions: 2000, clicks: 0 });
  vi.spyOn(f.ctx.repo, 'aggregateWebDailyMetrics').mockResolvedValue([
    { date: today, impressions: 30, reach: 15, followers: 15, interactions: 0, clicks: 0 }
  ]);
  await f.save();
  const query = 'network=brandSummary&days=1';
  const summary = (await f.h.summary(query)).json().data;
  const totals = { impressions: 400, views: 250, pageviews: 30 };
  expect(summary.deliveryTotals).toEqual(totals);
  expect(summary.series[0].deliveries).toEqual(totals);
  expect(summary.paidTotals).toMatchObject({ impressions: 2000, reach: null, clicks: 0, interactions: null });
  expect(summary.engagement.paid.rate).toBeNull();
  const csv = await f.h.csv(query);
  const columns = csv.res.body.split('\r\n')[0].split(',');
  for (const [key, total] of Object.entries(totals)) {
    expect(csv.rows[0][columns.indexOf(key)]).toBe(String(total));
  }
});

it('A1 | a legacy row with only unknown fields occupies a single CSV row', async () => {
  const f = await setup();
  f.put(today, { impressions: 0 });
  delete f.workspace.metricsSeries[String(f.h.blogId)].instagram![0].measuredFields;
  await f.save();
  const csv = await f.h.csv(f.query());
  expect(csv.rows).toHaveLength(1);
  expect(csv.rows[0].slice(3, 8)).toEqual(['', '', '', '', '']);
});

it('A4/A9 | extra prior impressions do not hide comparable views', async () => {
  const f = await setup('youtube');
  f.put(today, { impressions: 250 });
  f.put(yesterday, { impressions: 200 });
  f.brand.connections.twitter.connected = true;
  upsertDailyPoint(f.workspace, f.h.blogId, 'twitter', yesterday, { impressions: 400 });
  await f.save();
  const summary = (await f.h.summary('network=brandSummary&days=1')).json().data;
  expect(summary.comparison).toMatchObject({
    metric: 'views',
    currentValue: 250,
    previousValue: 200,
    changePct: 25
  });
});
