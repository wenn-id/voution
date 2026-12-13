import { afterEach, expect, it, vi } from 'vitest';
import { createBrandHarness, kpiOf, REPOS } from './audit7Batch7Harness.js';
import { upsertDailyPoint } from '../services/socialTransport.js';
import { syncSingleChannel } from '../services/socialSync.js';
import { computeCanonicalBrandMetrics } from '../services/analyticsMetrics.js';
import { evaluateBrandAlerts } from '../services/proactiveAlerts.js';
import { buildBrandCommandCenter, emptyMonthlyGoals } from '../services/commandCenter.js';
import { getNetworkSnapshot } from '../services/metricSnapshots.js';
import { buildPostRow } from '../services/postMetrics.js';
import { buildBrandContentIntelligence } from '../services/contentIntelligence.js';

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
  const ctx = { repo: h.repo, workspace, brand, postInventory: [], nowMs };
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
it('A2 | follower updates alone do not trigger a drop', async () => {
  const f = await setup();
  for (let d = 1; d <= 10; d++)
    f.put('2026-12-' + String(d).padStart(2, '0'), d <= 7 ? { reach: 500 } : { followers: 100 });
  const alerts = evaluateBrandAlerts(f.ctx);
  expect(alerts.some((a) => a.category === 'reach_drop')).toBe(false);
  expect(alerts.some((a) => a.category === 'sync_health')).toBe(true);
});

it('A3 | a stale drop is suppressed across weeks', async () => {
  const f = await setup();
  for (let d = 1; d <= 10; d++) f.put('2026-02-' + String(d).padStart(2, '0'), { reach: d <= 7 ? 500 : 100 });
  for (const offset of [0, 7]) {
    expect(
      evaluateBrandAlerts({ ...f.ctx, nowMs: nowMs + offset * 86400000 }).some(
        (a) => a.category === 'reach_drop'
      )
    ).toBe(false);
  }
});

it('A7 | 30-day ad snapshot excluded from a shifted 28-day query', async () => {
  const f = await setup('metaAds');
  const snap = getNetworkSnapshot(f.workspace, f.h.blogId, 'metaAds');
  snap.totals.period_reach_30d = {
    value: 12345,
    metric: 'reach',
    unit: 'accounts',
    kind: 'range_total',
    intervalStart: '2026-11-10T00:00:00Z',
    intervalEnd: '2026-12-09T23:59:59Z',
    observedAt: now
  };
  f.put(today, { reach: 80 });
  await f.save();
  const s = await f.summary('2026-11-13', today);
  expect(kpiOf(s, 'reach').value).toBe(80);
  expect(s.reachBasis).toBe('daily_sum');
  expect(kpiOf(await f.summary(), 'reach').value).toBe(80);
});

it('A8 | finalized web events without visitor IDs have unknown visitors', async () => {
  const f = await setup('web');
  vi.spyOn(f.ctx.repo, 'aggregateWebEventFacts').mockResolvedValue([
    { date: '2026-05-01', impressions: 350, interactions: 30, clicks: 25 }
  ]);
  const m = await f.metrics('2026-05-01', '2026-05-01');
  expect(m.webCoverage?.reachUnavailableDays).toBe(1);
  expect(m.webUniqueVisitors).toEqual({ basis: 'daily_sum', value: null });
  expect(m.clicks).toBe(25);
});

it('A8b | live website clicks count toward the goal', async () => {
  const f = await setup('web');
  vi.spyOn(f.ctx.repo, 'aggregateWebDailyMetrics').mockResolvedValue([
    { date: yesterday, impressions: 350, reach: 100, followers: 100, interactions: 30, clicks: 25 }
  ]);
  vi.spyOn(f.ctx.repo, 'countUniqueVisitorsInRange').mockResolvedValue(100);
  f.brand.monthlyGoals = { ...emptyMonthlyGoals(), clicksTarget: 100 };
  expect((await f.metrics(yesterday, today)).clicks).toBe(25);
  const cc = await buildBrandCommandCenter(f.ctx);
  expect(cc.pace.find((x) => x.key === 'clicks')).toMatchObject({ actual: 25, progressPct: 25 });
});

it('A14 | both surfaces count zero reach', async () => {
  const f = await setup();
  const posts = [100, 0, 80, 80].map((reach, i) => {
    const day = ['2026-12-07', '2026-11-30', '2026-12-08', '2026-12-01'][i];
    return buildPostRow(
      {
        id: 'post' + i,
        network: 'instagram',
        blogId: f.h.blogId,
        accountId: f.accountId,
        publishedAt: day,
        publishedTime: day + 'T09:00:00Z',
        title: 'Example ' + i,
        format: 'Post'
      },
      { source: 'fixture', observedAt: now, reach }
    );
  });
  f.workspace.topPosts = posts;
  await f.save();
  const cc = await buildBrandCommandCenter(f.ctx);
  expect(cc.nextBestSlot).toMatchObject({
    dayLabel: 'Tue',
    sampleCount: 2,
    avgScore: 80,
    localDateTime: null
  });
  expect((await f.deep('2026-11-11', today)).exploreInsights.bestSlot).toMatchObject({
    dayLabel: 'Tue',
    count: 2,
    avgScore: 80
  });
});

it('A15 | no cross-channel winner for unlike units', async () => {
  const f = await setup();
  const rows = (['twitter', 'youtube'] as const).map((network, i) =>
    buildPostRow(
      {
        id: network,
        network,
        blogId: f.h.blogId,
        title: 'Blue ocean sailing tutorial this weekend',
        publishedAt: yesterday,
        publishedTime: yesterday + 'T10:00:00Z',
        format: 'Post'
      },
      {
        source: 'fixture',
        observedAt: now,
        impressions: i ? 200 : 1000,
        impressionsUnit: i ? 'views' : 'impressions'
      }
    )
  );
  const intel = buildBrandContentIntelligence({ brand: f.brand, rows });
  expect(intel.mirrorScoreboard).toEqual([]);
  expect(intel.mirrors[0].channels.map((c) => [c.impressions, c.views])).toEqual([
    [1000, null],
    [null, 200]
  ]);
  expect(intel.mirrors[0]).toMatchObject({ winnerNetwork: null, winnerMetric: null, winnerRatio: null });
  const compare = () => buildBrandContentIntelligence({ brand: f.brand, rows });
  Object.assign(rows[0], { interactions: 40, interactionKinds: ['likes'] });
  Object.assign(rows[1], { interactions: 10, interactionKinds: ['comments'] });
  expect(compare().mirrorScoreboard).toEqual([]);
  rows[1].interactionKinds = ['likes'];
  expect(compare().mirrors[0]).toMatchObject({ winnerMetric: 'interactions', winnerRatio: 4 });
  rows[1].observedAt = yesterday + 'T11:00:00Z';
  expect(compare().mirrorScoreboard).toEqual([]);
});

it.each([0, 1])('A17 | retain older posts beyond the first 1000 rows (store %i)', async (backend) => {
  const f = await setup('instagram', backend);
  const networks = ['instagram', 'youtube', 'twitter', 'facebook'] as const;
  const rows = networks.flatMap((network) => {
    Object.assign(f.brand.connections[network], { connected: true, accountId: f.accountId });
    const snap = getNetworkSnapshot(f.workspace, f.h.blogId, network);
    snap.postInventory = { complete: true, updatedAt: now, newestSeen: now, coveredFrom: null, cursor: null };
    return Array.from({ length: 251 }, (_, i) => {
      const day = i === 250 ? yesterday : today;
      return buildPostRow(
        {
          network,
          accountId: f.accountId,
          id: network + i,
          providerPostId: String(i),
          blogId: f.h.blogId,
          title: 'Example',
          publishedAt: day,
          publishedTime: day + 'T10:00:00Z',
          format: 'Post'
        },
        { source: 'fixture', observedAt: now, reach: 100 }
      );
    });
  });
  f.workspace.topPosts = rows.filter((p) => p.publishedAt === today).filter((_, i) => i % 5 === 0);
  await f.save();
  await f.h.repo.upsertPostInventory(f.h.userId, rows);
  const old = await f.h.repo.listPostInventory(f.h.blogId, { untilIso: yesterday + 'T23:59:59Z' });
  expect(old).toHaveLength(4);
  const s = (await f.h.summary('network=brandSummary&dateFrom=' + yesterday + '&dateTo=' + yesterday)).json()
    .data;
  expect(s.topPostsCoverage.map((c: { status: string }) => c.status)).toEqual([
    'complete',
    'complete',
    'complete',
    'complete'
  ]);
  expect(s.topPosts).toHaveLength(4);
  const full = (await f.h.summary('network=brandSummary&dateFrom=' + yesterday + '&dateTo=' + today)).json()
    .data;
  expect(full.topPosts).toHaveLength(1004);
  expect(new Set(full.topPosts.map((p: { id: string }) => p.id)).size).toBe(1004);
  const report = await f.h.post('/api/v2/reports/generate', {
    blogId: f.h.blogId,
    format: 'PDF',
    title: 'Inventory',
    dateFrom: yesterday,
    dateTo: yesterday
  });
  expect(report.json().data.summaryMetrics.postsPublished).toBe(4);
});

it('A18 | Instagram retries partial days', async () => {
  const f = await setup();
  let count = 0;
  let second = false;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const u = new URL(String(input));
    if (u.searchParams.get('fields')?.startsWith('followers_count'))
      return Response.json({ followers_count: 123 });
    if (u.searchParams.get('metric_type') === 'time_series' && u.searchParams.get('metric') === 'reach')
      return Response.json({
        data: [{ name: 'reach', values: [{ value: 100, end_time: today + 'T08:00:00Z' }] }]
      });
    if (u.searchParams.get('metric') === 'views,total_interactions') {
      count++;
      return Response.json({
        data: [
          { name: 'views', total_value: { value: second ? 500 : 200 } },
          ...(second ? [{ name: 'total_interactions', total_value: { value: 30 } }] : [])
        ]
      });
    }
    return Response.json({ data: [] });
  });
  expect(await f.sync()).toContain('2 pending');
  await f.save();
  const notice = (await f.deep(yesterday, yesterday)).coverageNotice;
  expect(notice).toContain('0 missing views, 2 missing interactions');
  expect(notice).toContain('6 completed days');
  expect(notice).toContain('84 days');
  expect(notice).toContain('90 days');
  second = true;
  expect(await f.sync()).toContain('0 pending');
  expect(count).toBe(4);
  const m = await f.metrics(yesterday, yesterday);
  expect([m.impressions, m.interactions]).toEqual([500, 30]);
  second = false;
  await f.sync();
  const corrected = await f.metrics(yesterday, yesterday);
  expect([corrected.impressions, corrected.interactions]).toEqual([200, 30]);
});

it('A19 | Spring clock change uses 23 hours under the Pacific provider calendar', async () => {
  const f = await setup();
  vi.setSystemTime(Date.parse('2026-03-09T15:00:00Z'));
  const intervals: string[][] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const u = new URL(String(input));
    if (u.searchParams.get('fields')?.startsWith('followers_count'))
      return Response.json({ followers_count: 123 });
    if (u.searchParams.get('metric_type') === 'time_series' && u.searchParams.get('metric') === 'reach')
      return Response.json({
        data: [{ name: 'reach', values: [{ value: 100, end_time: '2026-03-09T07:00:00Z' }] }]
      });
    if (u.searchParams.get('metric') === 'views,total_interactions') {
      intervals.push(['since', 'until'].map(key => new Date(Number(u.searchParams.get(key)) * 1000).toISOString()));
      return Response.json({ data: [{ name: 'views', total_value: { value: 200 } }] });
    }
    return Response.json({ data: [] });
  });
  await f.sync();
  expect(intervals).toEqual([
    ['2026-03-08T08:00:00.000Z', '2026-03-09T07:00:00.000Z'],
    ['2026-03-07T08:00:00.000Z', '2026-03-08T08:00:00.000Z']
  ]);
});

it('A2/A3 | measured zeros qualify once per account and completed day', async () => {
  const f = await setup();
  for (let i = 0; i < 10; i++)
    f.put(new Date(Date.UTC(2026, 10, 30 + i)).toISOString().slice(0, 10), { reach: i < 7 ? 500 : 0 });
  f.put(today, { reach: 900 });
  const drop = () => evaluateBrandAlerts(f.ctx).find((a) => a.category === 'reach_drop');
  const first = drop()!;
  expect(first.title).toContain('100%');
  expect(first.dedupeKey).toContain(f.accountId + ':' + yesterday);
  f.brand.alertLedger = { [first.dedupeKey]: now };
  expect(drop()).toBeUndefined();
  f.brand.connections.instagram.accountId = 'second';
  expect(drop()).toBeUndefined();
});

it('A7 | use the exact Pacific 28-day interval returned by Instagram and match its account', async () => {
  const f = await setup();
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = new URL(String(input));
    if (url.searchParams.get('fields')?.startsWith('followers_count'))
      return Response.json({ followers_count: 100 });
    if (url.searchParams.get('period') === 'days_28')
      return Response.json({
        data: [{ name: 'reach', values: [{ value: 1234, end_time: '2026-12-10T08:00:00Z' }] }]
      });
    return Response.json({ data: [] });
  });
  await f.sync();
  expect((await f.metrics('2026-11-12', yesterday)).providerPeriodReach).toMatchObject({
    since: '2026-11-12',
    until: yesterday,
    value: 1234
  });
  expect((await f.metrics('2026-11-13', today)).providerPeriodReach).toBeNull();
  const snapshot = getNetworkSnapshot(f.workspace, f.h.blogId, 'instagram').totals.period_reach_28d;
  snapshot.calendar = 'UTC';
  expect((await f.metrics('2026-11-12', yesterday)).providerPeriodReach).toBeNull();
  snapshot.calendar = 'America/Los_Angeles';
  snapshot.intervalStart = '2026-11-12T00:00:00.000Z';
  expect((await f.metrics('2026-11-12', yesterday)).providerPeriodReach).toBeNull();
  snapshot.intervalStart = '2026-11-12T08:00:00.000Z';
  f.brand.connections.instagram.accountId = 'different';
  expect((await f.metrics('2026-11-12', yesterday)).providerPeriodReach).toBeNull();
});

it('A8 | mixed retention exposes only measurable visitor dates and never deduplicates an incomplete range', async () => {
  const f = await setup('web');
  vi.spyOn(f.h.repo, 'aggregateWebEventFacts').mockResolvedValue([
    { date: yesterday, impressions: 350, clicks: 25, interactions: 20 }
  ]);
  vi.spyOn(f.h.repo, 'aggregateWebDailyMetrics').mockResolvedValue([
    { date: today, impressions: 50, reach: 15, followers: 15, clicks: 10, interactions: 10 }
  ]);
  const distinct = vi.spyOn(f.h.repo, 'countUniqueVisitorsInRange');
  await f.save();
  const summary = await f.summary(yesterday, today);
  expect(summary.webCoverage.visitorDates).toEqual([today]);
  expect(summary.webUniqueVisitors).toEqual({ basis: 'daily_sum', value: 15 });
  expect(summary.series[0]).toMatchObject({ reach: null, visitors: null, impressions: 350 });
  expect(distinct).not.toHaveBeenCalled();
  const stale = await f.summary(yesterday, yesterday);
  expect(stale.webUniqueVisitors.value).toBeNull();
  expect(kpiOf(stale, 'reach').value).toBe('\u2014');
  expect(kpiOf(stale, 'followers').value).toBe('\u2014');
  expect((await f.h.csv(f.query(yesterday, yesterday))).rows[0][4]).toBe('');
});

it('A8b | social clicks never count toward web goals and a measured reach of zero stays zero', async () => {
  const f = await setup();
  f.brand.connections.web.connected = true;
  f.brand.monthlyGoals = { ...emptyMonthlyGoals(), reachTarget: 500, clicksTarget: 100 };
  f.put(yesterday, { clicks: 75, followers: 100 });
  const pace = async () =>
    Object.fromEntries((await buildBrandCommandCenter(f.ctx)).pace.map((p) => [p.key, p.actual]));
  expect(await pace()).toMatchObject({ reach: null, clicks: null });
  f.put(yesterday, { reach: 0 });
  expect(await pace()).toMatchObject({ reach: 0, clicks: null });
  vi.spyOn(f.h.repo, 'aggregateWebDailyMetrics').mockResolvedValue([
    { date: today, impressions: 50, reach: 10, followers: 10, clicks: 25, interactions: 20 }
  ]);
  expect(await pace()).toMatchObject({ clicks: 25 });
});

it('A19 | fall clock change uses a 25-hour Pacific day', async () => {
  const f = await setup();
  vi.setSystemTime(Date.parse('2026-11-02T15:00:00Z'));
  const durations: number[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const q = new URL(String(input)).searchParams;
    if (q.get('fields')?.startsWith('followers_count')) return Response.json({ followers_count: 50 });
    if (q.get('metric') === 'reach' && q.get('period') === 'day')
      return Response.json({
        data: [{ name: 'reach', values: [{ value: 80, end_time: '2026-11-02T08:00:00Z' }] }]
      });
    if (q.get('metric') === 'views,total_interactions')
      durations.push((Number(q.get('until')) - Number(q.get('since'))) / 3600);
    return Response.json({ data: [] });
  });
  await f.sync();
  expect(durations).toEqual([25, 24]);
});

it('Breakouts and topics | remove the candidate, retain zeros and compare medians in matching cohorts', async () => {
  const { peerEvidence } = await import('../services/postEvidence.js');
  const f = await setup();
  const rows = [0, 100, 200, 300, 300, 90000].map((reach, i) =>
    buildPostRow(
      {
        id: String(i),
        network: 'instagram',
        blogId: f.h.blogId,
        accountId: f.accountId,
        format: 'IMAGE',
        title: 'Post ' + i,
        publishedAt: yesterday,
        publishedTime: yesterday + 'T09:00:00Z'
      },
      { reach, source: 'fixture', observedAt: now }
    )
  );
  const extra = [
    { ...rows[5], format: 'REEL' },
    { ...rows[5], accountId: 'other' },
    { ...rows[5], observedAt: yesterday + 'T10:00:00Z' }
  ];
  const { peers, lift } = peerEvidence([...rows, ...extra], 'reach');
  expect(peers.get(rows[5])).toEqual({ median: 200, count: 5 });
  expect(lift(rows.slice(3))).toBe(200);
  expect(lift(rows.slice(4))).toBeNull();
  expect(peerEvidence(rows.slice(0, 3), 'reach').peers.size).toBe(0);
  f.workspace.topPosts = rows;
  const cc = await buildBrandCommandCenter(f.ctx);
  expect(cc.actionBrief.find((a) => a.category === 'winner')?.cta?.sourcePostId).toBe('5');
  expect(cc.nextBestSlot?.localDateTime).toBeNull(); // no later-week validation
});
