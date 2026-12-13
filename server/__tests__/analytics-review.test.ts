import { readCampaign } from '../services/adCampaignMetrics.js';
import { mergeSyncedBrandState } from '../services/sync/brandStateMerge.js';
import { endMetricAccount } from '../services/metricAccounts.js';
import { buildBrandCommandCenter } from '../services/commandCenter.js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createBrandHarness, REPOS, type BrandHarness } from './audit7Batch7Harness.js';
import { setToday } from './auditSyncHarness.js';
import { getNetworkSnapshot, recordSyncStatus } from '../services/metricSnapshots.js';
import { buildPostRow } from '../services/postMetrics.js';
import { mergePostRowPair } from '../services/postInventory.js';
import { backtestDrops, cohorts, validateSlot } from '../services/analyticsEvidence.js';
import { evaluateBrandAlerts, recordAlertsInWorkspace } from '../services/proactiveAlerts.js';
import { shiftIsoDate } from '../services/reportingDay.js';

const now = '2026-12-10T12:00:00Z';
const windowDates = { dateFrom: '2026-12-01', dateTo: '2026-12-09' };
const api = '/api/v2/evolution/review';
const open: BrandHarness[] = [];
beforeEach(() => setToday(now));
afterEach(async () => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  for (const h of open.splice(0)) await h.app.close();
});

function sample(id: string, day: string, hours: number, reach: number) {
  const publishedTime = day + 'T12:00:00.000Z';
  return buildPostRow(
    {
      blogId: 1,
      id,
      accountId: 'abc',
      network: 'instagram',
      format: 'IMAGE',
      publishedAt: day,
      publishedTime,
      title: 'Test ' + id
    },
    {
      source: 'fixture',
      reach,
      observedAt: new Date(Date.parse(publishedTime) + hours * 3600000).toISOString()
    }
  );
}
for (const [store, create] of REPOS) {
  const setup = async () => {
    const h = await createBrandHarness('review@example.com', create());
    open.push(h);
    await h.mutate((w, b) => {
      Object.assign(b.connections.instagram, { connected: true, verified: true, accountId: 'abc' });
      const snap = getNetworkSnapshot(w, h.blogId, 'instagram');
      recordSyncStatus(snap, '2026-12-08T09:30:00.000Z', []);
      snap.instagramDaily = { pendingDays: 1, pendingInteractions: ['2026-12-09'], pendingViews: [] };
      recordSyncStatus(snap, '2026-12-10T10:30:00.000Z', ['daily interactions']);
      w.topPosts.push({ ...sample('post-123', '2026-12-01', 25, 120), blogId: h.blogId });
    });
    await h.seedDaily('instagram', [
      { date: '2026-12-05', accountId: 'abc', followers: 100, impressions: 30 },
      { date: '2026-12-06', accountId: 'abc', impressions: 100 },
      { date: '2026-12-07', accountId: 'abc', impressions: 100 },
      { date: '2026-12-08', accountId: 'abc', reach: 40 },
      {
        date: '2026-12-09',
        accountId: 'abc',
        impressions: 150,
        reach: 0,
        measuredFields: ['impressions', 'reach']
      },
      { date: '2026-12-09', accountId: 'old', impressions: 500 }
    ]);
    return h;
  };
  it(store + ' normalizes the timezone for scored posts and rejects superseded refreshes', async () => {
    const h = await setup();
    const workspace = await h.workspace();
    const brand = workspace.brands.find(b => b.blogId === h.blogId)!;
    brand.timezone = ' UTC ';
    const center = await buildBrandCommandCenter({ repo: h.repo, workspace, brand });
    expect(center.nextBestSlot).toBeTruthy();

    const scratch = structuredClone(workspace);
    const conn = brand.connections.instagram;
    endMetricAccount(workspace, brand, 'instagram', now);
    Object.assign(conn, { connected: false, accountId: null, lastSync: null });
    workspace.metricsSeries[String(h.blogId)].instagram = [];
    for (const state of [
      { connected: false, accountId: null },
      { connected: true, accountId: 'other' },
      { connected: true, accountId: 'abc', connectAttemptId: 'new' }
    ]) {
      Object.assign(conn, state);
      const before = structuredClone(workspace);
      mergeSyncedBrandState(workspace, scratch, h.blogId, ['instagram']);
      expect(workspace).toEqual(before);
    }
  });
  it(store + ' compares matching offsets and inspects zero, missing and carried values', async () => {
    const h = await setup();
    const url = api + '?blogId=' + h.blogId + '&network=instagram&accountId=abc&days=2&completed=1';
    const res = await h.get(url);
    expect(res.statusCode).toBe(200);
    const d = res.json().data;
    expect(d.dateTo).toBe('2026-12-09');
    expect((await h.get(url.replace('=abc', '=%20abc%20'))).json().data.facts).toEqual(d.facts);
    expect(d.comparison[0]).toMatchObject({
      paired: 1,
      expected: 2,
      matched: { now: 150, then: 100, pct: 50 },
      observed: { now: 150, then: 200, pct: -25 }
    });
    expect(d.facts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: 'followers', status: 'carried', value: 100, measured: 0 }),
        expect.objectContaining({ field: 'interactions', status: 'pending', value: null }),
        expect.objectContaining({ field: 'reach', measured: 2, value: 40 })
      ])
    );
    expect(d.health[0]).toMatchObject({
      dates: ['2026-12-09'],
      success: '2026-12-08T09:30:00.000Z',
      stale: true
    });
    const day = (await h.get(url + '&dateFrom=2026-12-09&dateTo=2026-12-09')).json().data;
    expect(day.facts[1]).toMatchObject({ value: 0, status: 'measured zero' });
    expect((await h.get(url + '&previousFrom=2026-12-08&previousTo=2026-12-09')).statusCode).toBe(400);
    expect((await h.get(api + '?blogId=999999')).statusCode).not.toBe(200);
    expect((await h.csv('network=instagram&accountId=abc&days=2')).res.body).toContain(
      'Sum of measured account-days'
    );
  });
  it(store + ' tracks only contributing followers and exposes pending brand views', async () => {
    const h = await setup();
    await h.mutate((ws, b) => {
      const snap = getNetworkSnapshot(ws, b.blogId, 'instagram');
      snap.instagramDaily!.pendingViews = ['2026-12-08'];
    });
    const url = api + '?blogId=' + h.blogId + '&dateFrom=2026-12-08&dateTo=2026-12-08';
    const facts = (await h.get(url)).json().data.facts;
    expect(facts).toContainEqual(
      expect.objectContaining({
        unit: 'views',
        status: 'pending',
        excluded: expect.stringContaining('2026-12-08')
      })
    );
    expect(facts).toContainEqual(
      expect.objectContaining({ field: 'followersDelta', last: null, measured: 0, accounts: [] })
    );
  });
  it(store + ' restores only pending fields and cannot duplicate a day on replay', async () => {
    const h = await setup();
    await h.repo.saveOAuthCredential({
      network: 'instagram',
      accountId: 'abc',
      accountHandle: 'ig',
      blogId: h.blogId,
      userId: h.userId,
      accessToken: 'fixture',
      refreshToken: null,
      expiresAt: null,
      updatedAt: now
    });
    const url = '/api/v2/brands/' + h.blogId + '/sync';
    const payload = { network: 'instagram', retryDates: ['2026-12-09'] };
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      Response.json({
        data: [
          { name: 'views', total_value: { value: 777 } },
          { name: 'total_interactions', total_value: { value: 11 } }
        ]
      })
    );
    for (const malformed of [null, { data: [null] }]) {
      fetch.mockResolvedValueOnce(Response.json(malformed));
      const failed = (await h.post(url, payload)).json().data;
      expect(failed.syncedNetworks).toEqual([]);
      expect(failed.skippedNetworks).toContain('instagram');
    }
    fetch.mockClear();
    expect((await h.post(url, payload)).statusCode).toBe(200);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(String(fetch.mock.calls[0][0])).toContain('total_interactions');
    expect((await h.post(url, payload)).statusCode).toBe(400);
    const rows = (await h.workspace()).metricsSeries[String(h.blogId)].instagram!.filter(
      (r) => r.date === '2026-12-09' && r.accountId === 'abc'
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ impressions: 150, interactions: 11 });
  });
  it(
    store + ' freezes a full multi-page interval, provider corrections and rejected dimensions',
    async () => {
      const h = await setup();
      const res = await h.post('/api/v2/reports/generate', {
        blogId: h.blogId,
        dateFrom: '2026-11-01',
        dateTo: '2026-12-09'
      });
      const report = res.json().data;
      expect(report.dailyRows).toHaveLength(39);
      const pdf = (await h.get('/api/v2/reports/' + report.id + '/download')).body;
      for (const label of [
        'Full daily interval',
        '2026-11-01 |',
        'Channel Breakdown',
        'Top Performing Posts',
        'Metric coverage',
        'Test post-123'
      ])
        expect(pdf).toContain(label);
      const row = {
        accountId: 'abc',
        date: '2026-12-08',
        unit: 'reach',
        timezone: 'America/Los_Angeles',
        value: 45
      };
      const params = { ...windowDates, action: 'reconcile', network: 'instagram', blogId: h.blogId };
      const paired = (
        await h.post(api, {
          ...params,
          rows: [
            row,
            { ...row, date: '2026-12-09', timezone: 'UTC', currency: 'EUR', attributionWindow: '7d' }
          ]
        })
      ).json().data;
      expect(paired.differences[0]).toMatchObject({ local: 40, native: 45, delta: 5, corrected: 45 });
      expect(paired.differences[1].corrected).toBeNull();
      expect(paired.differences[1].reason).toMatch(/timezone.*currency.*attribution/);
      expect((await h.post(api, { ...params, rows: [row, row] })).statusCode).toBe(400);
      if (store === 'D1') {
        const partial = (await h.repo.getUserById(h.userId, { chunks: 'none' }))!;
        expect(partial.workspace.reportsHistory).toEqual([]);
        await h.repo.saveUser(partial);
      }
      const stored = (await h.workspace()).reportsHistory;
      expect(stored[1].originalReportId).toBe(stored[0].id);
      expect(stored[1].calculationVersion).toBeTruthy();
      expect((await h.get('/api/v2/reports/' + stored[1].id + '/download')).body).toContain('Corrected 45');
      expect(
        (await h.post(api, { blogId: h.blogId, action: 'removeComparison', id: stored[1].id })).statusCode
      ).toBe(200);
      expect((await h.workspace()).reportsHistory.some((r) => r.templateId === 'reconciliation')).toBe(false);
      expect((await h.get('/api/v2/reports/' + report.id + '/download')).body).toEqual(pdf);
    }
  );
  it(store + ' joins a tagged click to a confirmed order and never double-counts a replay', async () => {
    const h = await setup();
    const postId = 'ext-bsky-at://did:plc:example/app.bsky.feed.post/abc';
    await h.mutate((ws) => {
      ws.topPosts.find((p) => p.id === 'post-123')!.id = postId;
    });
    const common = {
      blogId: h.blogId,
      visitorId: 'v',
      sessionId: 's1',
      path: '/bio/shop',
      utmContent: postId,
      eventName: 'Buy',
      utmSource: 'instagram',
      utmMedium: 'social',
      referrer: null,
      countryName: null,
      countryCode: null
    };
    const created = await h.post('/api/v2/smart-links/links', {
      blogId: h.blogId,
      title: 'Shop',
      slug: 'review-shop'
    });
    const link = created.json().data;
    const put = await h.app.inject({
      method: 'PUT',
      url: '/api/v2/smart-links/links/' + link.id,
      headers: { cookie: h.cookie },
      payload: {
        buttons: [
          { id: 'btn', label: 'Buy', url: 'https://example.com/shop?voution_session=auto', active: true }
        ]
      }
    });
    expect(put.statusCode).toBe(200);
    vi.setSystemTime(new Date('2026-12-02T10:00:00Z'));
    const landing = await h.get('/api/v2/public/smart-links/review-shop');
    const tracking = landing.json().tracking;
    const click = await h.post('/api/v2/public/smart-links/review-shop/click', {
      buttonId: 'btn',
      ...tracking,
      utmSource: 'instagram',
      utmContent: postId
    });
    expect(click.statusCode).toBe(200);
    vi.setSystemTime(new Date(now));
    await h.repo.insertWebEvent({
      ...common,
      id: 'bot',
      eventType: 'machine',
      createdAt: '2026-12-03T10:00:00.000Z'
    });
    expect(
      await h.repo.listWebEventsSince(h.blogId, '2026-12-03', 1, '2026-12-03T10:00:00.000Z')
    ).toHaveLength(0);
    const order = {
      transactionId: 'sale1',
      sessionId: tracking.sessionId,
      at: '2026-12-04T12:00:00Z',
      amount: 49,
      currency: 'USD'
    };
    const save = (rows: unknown[]) => h.post(api, { action: 'orders', blogId: h.blogId, rows });
    expect(
      (await save([order, order, { ...order, transactionId: 'sale2', sessionId: 'other', currency: 'EUR' }]))
        .statusCode
    ).toBe(200);
    expect((await save([order])).statusCode).toBe(200);
    expect((await save([{ ...order, amount: 300 }])).statusCode).toBe(400);
    const url = '/api/v2/evolution/attribution?blogId=' + h.blogId + '&dateFrom=2026-12-01&dateTo=2026-12-09';
    const d = (await h.get(url)).json().data;
    expect(d.clicks).toBe(1);
    expect(d.groups).toMatchObject([
      { post: postId, orders: 1, revenue: 49, currency: 'USD' },
      { post: 'Unknown', currency: 'EUR' }
    ]);
    expect((await h.get(url + '&lookback=1')).json().data.groups[0].post).toBe('Unknown');
  });
  it(store + ' records suppressed, triggered and dismissed alerts separately', async () => {
    const h = await setup();
    await h.mutate((ws, b) => {
      evaluateBrandAlerts({ workspace: ws, brand: b });
      recordAlertsInWorkspace(
        ws,
        b,
        [
          {
            dedupeKey: 'demo',
            network: 'instagram',
            category: 'reach_drop',
            title: 'Drop',
            body: 'Ten measured days'
          }
        ],
        now
      );
    });
    const history = async () => (await h.get(api + '?blogId=' + h.blogId)).json().data.history;
    const log = await history();
    expect(log.some((item: { state: string }) => item.state === 'suppressed')).toBe(true);
    expect((await h.post(api, { blogId: h.blogId, action: 'dismiss', id: log[0].id })).statusCode).toBe(200);
    expect((await history()).slice(0, 2).map((x: { state: string }) => x.state)).toEqual([
      'dismissed',
      'triggered'
    ]);
  });
}

it('keeps both measured checkpoints across newer reads and excludes late observations', () => {
  const first = sample('a', '2026-12-01', 25, 0);
  const week = sample('a', '2026-12-01', 169, 140);
  const newer = sample('a', '2026-12-01', 200, 300);
  const row = mergePostRowPair(mergePostRowPair(first, week), newer);
  expect(row.checkpoints?.['24h']?.reach).toBe(0);
  expect(row.checkpoints?.['7d']?.reach).toBe(140);
  const report = cohorts([row, sample('b', '2026-12-01', 27, 80), sample('c', '2026-12-01', 31, 90)]);
  expect(report.groups[0]).toMatchObject({ age: '24h', median: 40, min: 0, max: 80, excluded: 1, count: 2 });
});
it('requires lift on later weeks, rejects reversals, and backtests drops without missing days', () => {
  const data = (later: number) =>
    Array.from({ length: 8 }, (_, i) => [
      sample('a' + i, shiftIsoDate('2026-10-05', 7 * i), 25, i < 4 ? 200 : later),
      sample('b' + i, shiftIsoDate('2026-10-06', 7 * i), 25, 100)
    ]).flat();
  expect(validateSlot(data(150), 'reach', ' UTC ', 1, 3)).toEqual(
    validateSlot(data(150), 'reach', 'UTC', 1, 3)
  );
  expect(validateSlot(data(150), 'reach', 'UTC', 1, 3)).toMatchObject({
    supported: true,
    lift: 50,
    sample: 4
  });
  expect(validateSlot(data(50), 'reach', 'UTC', 1, 3).supported).toBe(false);
  const daily = Array.from({ length: 13 }, (_, i) => ({
    date: shiftIsoDate('2026-10-01', i),
    reach: i === 9 ? 20 : 500,
    followers: 0,
    clicks: 0,
    interactions: 0,
    impressions: 0
  }));
  expect(backtestDrops(daily)).toMatchObject({
    tested: 1,
    baseline: { falseAlerts: 1 },
    rule: { alerts: 0 }
  });
  expect(backtestDrops(daily.slice(1)).tested).toBe(0);
});

it('keeps the published Meta generation across a failed daily page, then recovers once', async () => {
  const h = await createBrandHarness('meta-review@example.com', REPOS[1][1]());
  open.push(h);
  const accountId = 'act_9';
  await h.mutate((_w, b) =>
    Object.assign(b.connections.metaAds, { accountId, connected: true, verified: true })
  );
  await h.repo.saveOAuthCredential({
    network: 'metaAds',
    accountId,
    accountHandle: 'shop',
    blogId: h.blogId,
    userId: h.userId,
    accessToken: 'fixture',
    refreshToken: null,
    expiresAt: null,
    updatedAt: now
  });
  const url = '/api/v2/brands/' + h.blogId + '/sync';
  const dailyPages: number[] = [];
  let paginate = false;
  let spend = 35,
    fail = false;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const uri = new URL(String(input)),
      q = uri.searchParams;
    const stats = {
      date_start: '2026-12-09',
      date_stop: '2026-12-09',
      spend: String(spend),
      impressions: '100',
      clicks: '2',
      actions: [],
      account_currency: 'USD'
    };
    if (uri.pathname.endsWith('/campaigns'))
      return Response.json({
        data: [{ id: 'camp', name: 'Store', status: 'ACTIVE', insights: { data: [stats] } }]
      });
    if (q.get('level') === 'campaign' && paginate) {
      const page = Number(q.get('page') || 1);
      dailyPages.push(page);
      uri.searchParams.set('page', String(page + 1));
      return Response.json({
        data: [{ ...stats, campaign_id: 'camp', date_start: '2026-12-0' + page }],
        paging: page < 5 ? { next: uri.href } : undefined
      });
    }
    if (q.get('level') === 'campaign')
      return fail
        ? new Response(null, { status: 503 })
        : Response.json({ data: [{ ...stats, campaign_id: 'camp' }] });
    if (uri.pathname.endsWith('/insights')) return Response.json({ data: [stats] });
    return Response.json({ currency: 'USD', timezone_name: 'America/New_York' });
  });
  async function refresh() {
    vi.setSystemTime(Date.now() + 60_000);
    const res = await h.post(url, { network: 'metaAds' });
    expect(res.statusCode).toBe(200);
    const ws = await h.workspace();
    return {
      generation: ws.brands.find((b) => b.blogId === h.blogId)!.metaAdsImport?.generationId,
      ads: ws.adCampaigns.filter((a) => a.platform === 'metaAds'),
      state: ws.metricSnapshots?.[String(h.blogId)]?.metaAds?.lastSync?.status
    };
  }
  const first = await refresh();
  expect(first.generation).toBeTruthy();
  expect(first.ads[0].spend).toBe(35);
  spend = 45;
  fail = true;
  const failed = await refresh();
  expect(failed.state).toBe('partial');
  expect(failed.generation).toBe(first.generation);
  expect(failed.ads[0].spend).toBe(35);
  fail = false;
  const recovered = await refresh();
  expect(recovered.generation).not.toBe(first.generation);
  expect(recovered.ads).toHaveLength(1);
  expect(recovered.ads[0].spend).toBe(45);
  const native = {
    accountId,
    date: '2026-12-09',
    unit: 'spend',
    currency: 'USD',
    timezone: 'America/New_York',
    value: 50
  };
  const report = await h.post(api, {
    blogId: h.blogId,
    action: 'reconcile',
    network: 'metaAds',
    ...windowDates,
    rows: [native, { ...native, currency: 'EUR' }, { ...native, attributionWindow: '7d' }]
  });
  expect(report.json().data.differences).toMatchObject([
    { local: 45, delta: 5 },
    { delta: null },
    { delta: null }
  ]);
  paginate = true;
  spend = 90;
  expect((await refresh()).generation).toBe(recovered.generation);
  expect(dailyPages).toEqual([1, 2, 3, 4]);
  const completed = await refresh();
  expect(dailyPages).toEqual([1, 2, 3, 4, 5]);
  expect(completed.generation).not.toBe(recovered.generation);
  expect(completed.ads[0].dailyMetrics).toHaveLength(5);

  const ws = await h.workspace();
  const brand = ws.brands.find(b => b.blogId === h.blogId)!;
  const campaign = completed.ads[0];
  const unverified = {
    ...campaign,
    conversionDefinition: undefined,
    metricsWindow: { since: '2026-12-01', until: '2026-12-05', preset: 'custom' },
    dailyMetrics: campaign.dailyMetrics!.map(day => ({ ...day, revenue: 42, conversions: 1 }))
  };
  const interval = { dateFrom: '2026-12-02', dateTo: '2026-12-02', preset: 'custom' };
  expect(readCampaign(ws, brand, unverified, interval)).toMatchObject({
    metricsStatus: 'current', conversions: null, revenue: null
  });
});
