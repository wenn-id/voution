import { afterEach, expect, it, vi } from 'vitest';
import { createBrandHarness, REPOS } from './audit7Batch7Harness.js';
import { mergeSyncedBrandState, syncBrandChannelMetrics, syncSingleChannel } from '../services/socialSync.js';
import { resolveCampaignSpendSection } from '../services/reportSections.js';
import { fetchJsonWithTimeout } from '../security/authGuard.js';
import { runGoogleAdsSearchStream } from '../services/socialTransport.js';
import type { BeeloftDatabase } from '../types.js';

const now = '2026-12-10T12:00:00Z';
const date = '2026-12-09';
const accountId = '1234567890';
const apps: Array<{ close(): Promise<void> }> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  for (const app of apps.splice(0)) await app.close();
});

async function setup(network: 'tiktokAds' | 'googleAds', backend = 0, loginAt = now) {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(loginAt));
  const h = await createBrandHarness('ad-import@example.com', REPOS[backend][1]());
  apps.push(h.app);
  const brandOf = (ws: BeeloftDatabase) => ws.brands.find((b) => b.blogId === h.blogId)!;
  await h.mutate((_, brand) => Object.assign(brand.connections[network], { connected: true, accountId }));
  const commit = async (ws: BeeloftDatabase) =>
    h.mutate((target) => mergeSyncedBrandState(target, ws, h.blogId, [network]));
  const refresh = async (save = true, expired = false) => {
    const workspace = await h.workspace();
    const detail = await syncSingleChannel({
      repo: h.repo,
      workspace,
      brand: brandOf(workspace),
      network,
      env: { GOOGLE_ADS_DEVELOPER_TOKEN: 'fixture-token' },
      cred: {
        network,
        accountId,
        blogId: h.blogId,
        userId: h.userId,
        accessToken: 'fixture',
        refreshToken: null,
        expiresAt: expired ? date : null,
        accountHandle: 'fixture',
        updatedAt: now
      }
    });
    if (save) await commit(workspace);
    return { detail, workspace };
  };
  const read = async (query = 'days=30') => {
    const response = await h.get(
      '/api/v2/advertising/campaigns?blogId=' + h.blogId + '&platform=' + network + '&' + query
    );
    expect(response.statusCode).toBe(200);
    return response.json().data;
  };
  const report = async (dateFrom = '2026-11-11', dateTo = '2026-12-10') => {
    const workspace = await h.workspace();
    return resolveCampaignSpendSection({
      workspace,
      brand: brandOf(workspace),
      dateFrom,
      dateTo
    });
  };
  return { refresh, read, report, commit, brandOf, h };
}

function tiktok() {
  const state = { mode: 'ok', requests: [] as string[] };
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = new URL(String(input));
    const page = Number(url.searchParams.get('page') ?? 1);
    const pages = ['pages', 'missing', 'zero', 'lateError', 'duplicate', 'short'].includes(state.mode)
      ? 2
      : 1;
    const result = (list: unknown[], total_page = 1, total_number = total_page) =>
      Response.json({
        code: 0,
        data: { list, page_info: { page, total_page, total_number } }
      });
    if (url.pathname.includes('advertiser/info')) return result([{ currency: 'USD' }]);
    const delivery = { spend: '50', impressions: '5000', clicks: '50' };
    if (url.searchParams.get('data_level') === 'AUCTION_ADVERTISER') {
      if (state.mode === 'empty') return result([], 0);
      return result([
        {
          dimensions: { stat_time_day: date },
          metrics: {
            reach: state.mode === 'reach' ? 500 : state.mode === 'zeroReach' ? 0 : undefined,
            spend: 50 * pages,
            clicks: 50 * pages,
            impressions: 5000 * pages
          }
        }
      ]);
    }
    const campaign_id = String(state.mode === 'duplicate' ? 1 : page);
    if (url.pathname.includes('campaign/get')) {
      state.requests.push('list' + page);
      if (state.mode === 'noPages') return Response.json({ code: 0, data: { list: [{ campaign_id }] } });
      if (state.mode === 'listError') return Response.json({ code: 40002, data: { list: [] } });
      return result([{ campaign_id, campaign_name: 'Campaign ' + campaign_id }], pages);
    }
    state.requests.push('daily' + page);
    if (state.mode === 'empty') return result([], 0);
    if (state.mode === 'fail') return new Response(null, { status: 503 });
    if (state.mode === 'badJson') return new Response('{');
    if (state.mode === 'lateError' && page === 2) return Response.json({ code: 40001, data: { list: [] } });
    const value =
      state.mode === 'unknown' || (state.mode === 'missing' && page === 2)
        ? undefined
        : state.mode === 'zero' && page === 2
          ? '0'
          : '200';
    return result(
      [
        {
          dimensions: { campaign_id, stat_time_day: date },
          metrics: {
            ...delivery,
            conversion: '4',
            total_complete_payment_value: value
          }
        }
      ],
      pages,
      state.mode === 'short' ? 3 : pages
    );
  });
  return state;
}

for (const i of [0, 1])
  it(
    'A10 | retain complete generation on failure and replace overlapping windows once on retry ' +
      REPOS[i][0],
    async () => {
      const f = await setup('tiktokAds', i);
      const mock = tiktok();
      const good = await f.refresh();
      expect(good.detail).toContain('1 campaigns synced');
      const old = f.brandOf(good.workspace).tiktokAdsImport;
      expect((await f.report()).spendByCurrency?.[0]).toMatchObject({
        spend: 50,
        roas: 4
      });
      mock.mode = 'fail';
      const failed = await f.refresh();
      expect(failed.detail).toContain('partial sync');
      expect(f.brandOf(failed.workspace).tiktokAdsImport).toEqual(old);
      expect(failed.workspace.adCampaigns).toEqual(good.workspace.adCampaigns);
      for (const days of [7, 30]) {
        const { campaigns, totals } = await f.read('days=' + days);
        expect(campaigns[0]).toMatchObject({
          metricsStatus: 'stale',
          spend: 50,
          revenue: 200,
          roas: 4
        });
        expect(totals.warnings.join(' ')).toContain('stale');
        expect(totals.spendByCurrency).toEqual([]);
        expect(totals.available).toBe(false);
      }
      expect(await f.report()).toMatchObject({
        status: 'unavailable',
        spendByCurrency: []
      });
      mock.mode = 'empty';
      vi.setSystemTime(new Date('2026-12-11T12:00:00Z'));
      const retry = await f.refresh();
      expect(f.brandOf(retry.workspace).tiktokAdsImport?.generationId).not.toBe(old?.generationId);
      await f.commit(failed.workspace);
      for (const days of [7, 30]) {
        const { campaigns, totals } = await f.read('days=' + days);
        expect(campaigns).toHaveLength(1);
        expect(campaigns[0]).toMatchObject({
          metricsStatus: 'current',
          spend: 0,
          revenue: null,
          dailyMetrics: []
        });
        expect(totals.warnings).toEqual([]);
      }
    }
  );

it('A11 | only observed payment values contribute spend to ROAS', async () => {
  const f = await setup('tiktokAds');
  const mock = tiktok();
  mock.mode = 'unknown';
  await f.refresh();
  expect((await f.report()).spendByCurrency?.[0]).toMatchObject({
    revenue: null,
    roas: null,
    revenueCampaigns: 0
  });
  mock.mode = 'missing';
  await f.refresh();
  const mixed = await f.read('days=7');
  expect(mixed.campaigns[1]).toMatchObject({
    spend: 50,
    revenue: null,
    roas: null
  });
  expect(mixed.totals.spendByCurrency[0]).toMatchObject({
    spend: 100,
    revenue: 200,
    revenueSpend: 50,
    roas: 4,
    revenueCampaigns: 1
  });
  expect((await f.report(date, date)).spendByCurrency?.[0]).toMatchObject({
    spend: 100,
    roas: 4,
    revenueCampaigns: 1
  });
  mock.mode = 'zero';
  await f.refresh();
  expect((await f.read()).campaigns[1]).toMatchObject({ revenue: 0, roas: 0 });
  expect((await f.report()).spendByCurrency?.[0]).toMatchObject({
    spend: 100,
    roas: 2,
    revenueCampaigns: 2
  });
});

it('A12 | both page sequences must finish and reconcile', async () => {
  const f = await setup('tiktokAds');
  const mock = tiktok();
  mock.mode = 'pages';
  await f.refresh();
  expect(mock.requests.sort()).toEqual(['daily1', 'daily2', 'list1', 'list2']);
  expect((await f.report()).spendByCurrency?.[0]).toMatchObject({
    campaigns: 2,
    spend: 100
  });
});

it.each(['noPages', 'lateError', 'listError', 'badJson', 'short', 'duplicate', 'fail'])(
  'A12 | withhold incomplete first generation on %s',
  async (mode) => {
    const f = await setup('tiktokAds');
    tiktok().mode = mode;
    const { workspace, detail } = await f.refresh();
    expect(detail).toContain('partial sync');
    expect(workspace.adCampaigns).toHaveLength(0);
    expect(workspace.metricsSeries[String(f.h.blogId)]?.tiktokAds ?? []).toEqual([]);
    expect((await f.read()).totals).toMatchObject({
      available: false,
      spendByCurrency: []
    });
    expect((await f.report()).reason).toContain('No complete import');
  }
);

it('A13 | reject unsupported and partially covered dates, retain verified zero-delivery days', async () => {
  const f = await setup('tiktokAds');
  tiktok();
  await f.refresh();
  for (const [from, to] of [
    ['2026-01-01', '2026-01-07'],
    ['2026-11-10', '2026-12-09']
  ]) {
    const data = await f.read('dateFrom=' + from + '&dateTo=' + to);
    expect(data.campaigns[0]).toMatchObject({
      metricsStatus: 'window_mismatch',
      spend: null,
      conversions: null,
      revenue: null
    });
    expect(data.totals).toMatchObject({
      available: false,
      impressions: null,
      clicks: null,
      spendByCurrency: []
    });
    expect((await f.report(from, to)).status).toBe('unavailable');
  }
  const covered = await f.read('dateFrom=2026-11-11&dateTo=2026-11-12');
  expect(covered.campaigns[0]).toMatchObject({
    metricsStatus: 'current',
    spend: 0,
    revenue: null
  });
});

function google() {
  const state = { mode: 'ok', queries: [] as string[] };
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_, init) => {
    const query = JSON.parse(String(init?.body)).query as string;
    const date = state.mode === 'newWindow' ? '2027-01-08' : '2026-12-09';
    state.queries.push(query);
    const stream = (results: unknown[]) => Response.json([{ results }]);
    const customer = { id: accountId, currencyCode: 'USD', descriptiveName: state.mode === 'badName' ? 17 : ' Ads ' };
    if (state.mode === 'quiet' && !query.includes('campaign_budget.amount_micros')) return stream([]);
    const campaign = { id: '251', status: 'ENABLED' };
    const metrics = {
      costMicros: '50000000',
      clicks: '12',
      impressions: '500',
      conversions: 3,
      conversionsValue: 300
    };
    const action = (id: string) => 'customers/' + accountId + '/conversionActions/' + id;
    if (query.includes('FROM customer WHERE'))
      return stream([
        {
          customer,
          segments: { date },
          metrics: {
            ...metrics,
            conversions: state.mode === 'conversionMismatch' ? 4 : 3,
            costMicros: state.mode === 'excluded' ? '70000000' : metrics.costMicros
          }
        }
      ]);
    if (query.includes('campaign_budget.amount_micros')) {
      const catalog = Array.from({ length: 251 }, (_, i) => ({
        campaign: { id: String(i + 1), status: 'ENABLED' },
        customer
      }));
      return Response.json([
        { results: catalog.slice(0, 250) },
        { results: state.mode === 'missingMeta' ? [] : catalog.slice(250) }
      ]);
    }
    if (query.includes('FROM conversion_action'))
      return stream(
        ['purchase', 'lead', 'fixed'].map((id) => ({
          conversionAction: {
            resourceName: action(id),
            category: id === 'lead' && state.mode !== 'mixedWindows' ? 'SUBMIT_LEAD_FORM' : 'PURCHASE',
            clickThroughLookbackWindowDays: id === 'lead' || state.mode === 'newWindow' ? '7' : '30',
            viewThroughLookbackWindowDays: '1',
            valueSettings: { alwaysUseDefaultValue: id === 'fixed' }
          }
        }))
      );
    if (query.includes('segments.conversion_action'))
      return stream(
        ['purchase', 'lead', 'fixed'].slice(state.mode === 'missingAction' ? 1 : 0).map((id) => ({
          campaign,
          segments: { date, conversionAction: action(id) },
          metrics: {
            conversions: 1,
            conversionsValue: id === 'purchase' ? 200 : 50
          }
        }))
      );
    const row = { campaign, segments: { date }, metrics };
    if (state.mode === 'fail') return new Response(null, { status: 503 });
    if (state.mode === 'partial')
      return Response.json([{ results: [row] }, { error: { message: 'failed' } }]);
    if (state.mode === 'invalid') return Response.json({});
    if (state.mode === 'empty') return stream([]);
    return stream([row]);
  });
  return state;
}

it('Google Ads | process 251 campaigns and isolate variable purchase value from leads and estimates', async () => {
  const f = await setup('googleAds');
  const mock = google();
  const { detail } = await f.refresh();
  expect(detail).toContain('251 Google Ads campaigns synced');
  expect(mock.queries.join(' ')).not.toMatch(/LIMIT 250/i);
  const result = await f.read('days=7');
  expect(result.campaigns).toHaveLength(251);
  expect(result.campaigns[250]).toMatchObject({
    spend: 50,
    conversions: 3,
    conversionValue: 300,
    revenue: 200,
    roas: 4,
    currency: 'USD',
    attributionWindow: 'click 30d, view 1d',
    conversionDefinition: 'google_ads:metrics.conversions'
  });
  expect(result.totals.blendedRoas).toBe(4);
  expect((await f.report()).spendByCurrency?.[0]).toMatchObject({
    spend: 50,
    revenue: 200,
    roas: 4,
    revenueCampaigns: 1
  });
});

it('Google Ads | incomplete queries and excluded account spend cannot overwrite the last published import', async () => {
  const f = await setup('googleAds');
  const mock = google();
  const first = await f.refresh();
  expect(first.detail).toContain('251 Google Ads campaigns synced');
  for (const mode of [
    'fail',
    'partial',
    'invalid',
    'empty',
    'missingMeta',
    'excluded',
    'conversionMismatch',
    'missingAction'
  ]) {
    mock.mode = mode;
    const { detail, workspace } = await f.refresh();
    expect(detail, mode).toContain('partial sync');
    expect(f.brandOf(workspace).googleAdsImport).toEqual(f.brandOf(first.workspace).googleAdsImport);
    expect(workspace.adCampaigns[250]).toEqual(first.workspace.adCampaigns[250]);
    const stale = await f.read();
    expect(stale.campaigns[250]).toMatchObject({
      metricsStatus: 'stale',
      spend: 50
    });
    expect(stale.totals.spendByCurrency).toEqual([]);
    expect((await f.report()).status).toBe('unavailable');
  }
  mock.mode = 'ok';
  await f.refresh();
  expect((await f.read()).totals.blendedRoas).toBe(4);
});

it('Google Ads | incompatible attribution windows withhold ROAS while keeping general conversion value', async () => {
  const f = await setup('googleAds');
  google().mode = 'mixedWindows';
  await f.refresh();
  const c = (await f.read()).campaigns[250];
  expect(c).toMatchObject({
    metricsStatus: 'current',
    conversionValue: 300,
    revenue: null,
    roas: null
  });
  expect(c.attributionWindow).toContain('click 7d');
  expect(c.attributionWindow).toContain('click 30d');
});

it('A13 | preserve covered history but reject a range spanning an import gap', async () => {
  const later = '2027-01-20T12:00:00Z';
  const f = await setup('tiktokAds', 0, later);
  const mock = tiktok();
  vi.setSystemTime(new Date(now));
  await f.refresh();
  vi.setSystemTime(new Date(later));
  mock.mode = 'empty';
  await f.refresh();
  const old = await f.read('dateFrom=2026-12-09&dateTo=2026-12-10');
  expect(old.campaigns[0]).toMatchObject({
    metricsStatus: 'current',
    spend: 50,
    roas: 4
  });
  const gap = await f.read('dateFrom=2026-12-09&dateTo=2027-01-20');
  expect(gap.campaigns[0]).toMatchObject({
    metricsStatus: 'window_mismatch',
    spend: null
  });
  expect((await f.report('2026-12-09', '2027-01-20')).status).toBe('unavailable');
});

it('TikTok preserves omitted reach but replaces it on an explicit zero', async () => {
  const f = await setup('tiktokAds');
  const mock = tiktok();
  for (const [mode, reach] of Object.entries({ reach: 500, ok: 500, zeroReach: 0 })) {
    mock.mode = mode;
    const { workspace } = await f.refresh();
    expect(workspace.metricsSeries[String(f.h.blogId)].tiktokAds).toMatchObject([{ date, reach }]);
  }
});

it('a changed account, reconnect or disconnect supersedes scratch updates', async () => {
  const f = await setup('tiktokAds');
  tiktok();
  const { workspace } = await f.refresh(false);
  for (const change of [{ accountId: 'other' }, { connectAttemptId: 'new' }, { connected: false }]) {
    const live = await f.h.workspace();
    Object.assign(f.brandOf(live).connections.tiktokAds, change);
    const before = structuredClone(live);
    mergeSyncedBrandState(live, workspace, f.h.blogId, ['tiktokAds']);
    expect(live).toEqual(before);
  }
});

it('missing credentials invalidate verification without replacing the last successful sync', async () => {
  const f = await setup('googleAds');
  google();
  await f.refresh();
  const live = await f.h.workspace();
  const conn = f.brandOf(live).connections.googleAds;
  Object.assign(conn, { verified: true, authMode: 'oauth', lastSync: date });
  const scratch = structuredClone(live);
  const campaigns = live.adCampaigns;
  await syncBrandChannelMetrics({
    workspace: scratch, brand: f.brandOf(scratch), repo: f.h.repo, onlyNetwork: 'googleAds'
  });
  mergeSyncedBrandState(live, scratch, f.h.blogId, ['googleAds']);
  expect(conn).toMatchObject({ verified: false, authMode: 'unverified', lastSync: date });
  expect(live.adCampaigns).toBe(campaigns);
});

it('credential expiry excludes the previous generation until a successful retry', async () => {
  const f = await setup('googleAds');
  google();
  const first = await f.refresh();
  const failed = await f.refresh(true, true);
  expect(failed.detail).toContain('partial sync');
  expect(failed.workspace.adCampaigns).toEqual(first.workspace.adCampaigns);
  expect((await f.read()).totals.spendByCurrency).toEqual([]);
  await f.refresh();
  expect((await f.read()).totals.blendedRoas).toBe(4);
});

it('Google preserves verified history across quiet windows and ignores malformed optional names', async () => {
  const later = '2027-01-20T12:00:00Z';
  const f = await setup('googleAds', 0, later);
  vi.setSystemTime(new Date(now));
  const mock = google();
  mock.mode = 'badName';
  expect((await f.refresh()).detail).toContain('251 Google Ads campaigns synced');
  mock.mode = 'ok';
  await f.refresh();
  expect(f.brandOf(await f.h.workspace()).connections.googleAds.accountHandle).toBe('Ads');
  vi.setSystemTime(new Date(later));
  mock.mode = 'quiet';
  await f.refresh();
  const old = await f.read('dateFrom=' + date + '&dateTo=' + date);
  expect(old.campaigns[250]).toMatchObject({
    metricsStatus: 'current', spend: 50, clicks: 12, roas: 4, attributionWindow: 'click 30d, view 1d'
  });
});

it('Google keeps delivery but withholds ROAS across different attribution windows', async () => {
  const later = '2027-01-09T12:00:00Z';
  const f = await setup('googleAds', 0, later);
  vi.setSystemTime(new Date(now));
  const mock = google();
  await f.refresh();
  vi.setSystemTime(new Date(later));
  mock.mode = 'newWindow';
  await f.refresh();
  const range = await f.read('dateFrom=' + date + '&dateTo=2027-01-08');
  expect(range.campaigns[250]).toMatchObject({ spend: 100, clicks: 24, revenue: null, roas: null });
  const prior = await f.read('dateFrom=' + date + '&dateTo=' + date);
  expect(prior.campaigns[250]).toMatchObject({ spend: 50, roas: 4, attributionWindow: 'click 30d, view 1d' });
});

it('Google discovery can upgrade an unchanged connection but cannot supersede a reconnect', async () => {
  const f = await setup('googleAds');
  google();
  const { workspace } = await f.refresh(false);
  const live = await f.h.workspace();
  const conn = f.brandOf(live).connections.googleAds;
  conn.accountId = 'legacy';
  const original = structuredClone(f.brandOf(live).connections);
  conn.connectAttemptId = 'new';
  mergeSyncedBrandState(live, workspace, f.h.blogId, ['googleAds'], [], original);
  expect(conn.accountId).toBe('legacy');
  delete conn.connectAttemptId;
  mergeSyncedBrandState(live, workspace, f.h.blogId, ['googleAds'], [], original);
  expect(conn.accountId).toBe(accountId);
  expect(live.adCampaigns).toHaveLength(251);
});

it('Google accepts only valid metadata or result arrays for empty streams', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch');
  for (const [chunk, ok] of [
    [{ fieldMask: null, requestId: null }, false],
    [{ fieldMask: 'campaign.id', requestId: ' ' }, false],
    [{ fieldMask: 'campaign.id', requestId: 'abc' }, true],
    [{ results: [] }, true]
  ] as const) {
    fetch.mockResolvedValueOnce(Response.json([chunk]));
    expect(await runGoogleAdsSearchStream({
      customerId: accountId, accessToken: 'token', developerToken: 'fixture', query: 'fixture'
    })).toMatchObject({ ok });
  }
});

it('the fetch deadline aborts a stalled JSON body after headers arrive', async () => {
  vi.useFakeTimers();
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_, init) =>
    new Response(new ReadableStream({
      start(controller) {
        init!.signal!.addEventListener('abort', () => controller.error(new Error('body aborted')));
      }
    }))
  );
  const result = expect(fetchJsonWithTimeout('https://example.test', {}, 100)).rejects.toThrow('body aborted');
  await vi.advanceTimersByTimeAsync(101);
  await result;
});
