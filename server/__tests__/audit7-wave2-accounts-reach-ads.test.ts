import { afterEach, describe, expect, it, vi } from 'vitest';
import { recordMetricTotal, getNetworkSnapshot } from '../services/metricSnapshots.js';
import type { AdCampaign } from '../types.js';
import { setToday } from './auditSyncHarness.js';
import { REPOS, createBrandHarness, kpiOf } from './audit7Batch7Harness.js';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const TODAY = '2026-12-03T10:00:00.000Z';
const dates = (from: string, count: number) =>
  Array.from({ length: count }, (_, i) => new Date(Date.parse(`${from}T00:00:00.000Z`) + i * 86400000).toISOString().slice(0, 10));

describe('#146 period comparison pairs the same provider account, never two different ones', () => {
  for (const [label, makeRepo] of REPOS) {
    it(`a replaced Instagram account is not compared with the account it replaced (${label})`, async () => {
      setToday(TODAY);
      const h = await createBrandHarness(`w2-146-${label.toLowerCase()}@example.com`, makeRepo());
      // Previous 7 days belong to account A, current 7 days to account B (the connected one).
      await h.seedDaily('instagram', [
        ...dates('2026-11-20', 7).map((date) => ({ date, impressions: 100, accountId: 'acct-A' })),
        ...dates('2026-11-27', 7).map((date) => ({ date, impressions: 100, accountId: 'acct-B' }))
      ]);
      await h.mutate((_ws, brand) => {
        brand.connections.instagram.accountId = 'acct-B';
      });

      const data = (await h.summary('network=brandSummary&days=7')).json().data;
      expect(data.comparison.basis).toBe('unavailable');
      expect(data.comparison.changePct).toBeNull();
      expect(kpiOf(data, 'impressions').deltaText).not.toMatch(/\+0\.0% vs previous/);
    });

    it(`the same account in both periods is still compared in full (${label})`, async () => {
      setToday(TODAY);
      const h = await createBrandHarness(`w2-146-same-${label.toLowerCase()}@example.com`, makeRepo());
      await h.seedDaily('instagram', [
        ...dates('2026-11-20', 7).map((date) => ({ date, impressions: 100, accountId: 'acct-B' })),
        ...dates('2026-11-27', 7).map((date) => ({ date, impressions: 200, accountId: 'acct-B' }))
      ]);
      await h.mutate((_ws, brand) => {
        brand.connections.instagram.accountId = 'acct-B';
      });
      const data = (await h.summary('network=brandSummary&days=7')).json().data;
      expect(data.comparison).toMatchObject({ basis: 'full', changePct: 100, accounts: 1, comparedAccountDays: 7 });
    });
  }
});

describe('#125 provider period-unique reach is shown only for the window it covers', () => {
  const setup = async (label: string, makeRepo: () => import('../types.js').PlatformRepository) => {
    setToday(TODAY);
    const h = await createBrandHarness(`w2-125-${label.toLowerCase()}@example.com`, makeRepo());
    // 28 days x 10 daily reach: the daily sum is 280, the provider's own unique count is 120.
    await h.seedDaily('instagram', dates('2026-11-06', 28).map((date) => ({ date, impressions: 50, reach: 10 })));
    await h.mutate((ws, brand) => {
      brand.connections.instagram.accountId = 'ig-test';
      const snap = getNetworkSnapshot(ws, brand.blogId, 'instagram');
      recordMetricTotal(snap, 'period_reach_28d', {
        metric: 'insights.reach (period=days_28)',
        value: 120,
        unit: 'unique accounts',
        kind: 'range_total',
        accountId: 'ig-test', calendar: 'America/Los_Angeles', since: '2026-11-06', until: '2026-12-03',
        intervalStart: '2026-11-06T08:00:00.000Z',
        intervalEnd: '2026-12-04T08:00:00.000Z',
        observedAt: TODAY
      });
    });
    return h;
  };

  for (const [label, makeRepo] of REPOS) {
    it(`a 28-day view shows the provider's 120 unique accounts, not the 280 daily sum (${label})`, async () => {
      const h = await setup(label, makeRepo);
      const data = (await h.summary('network=instagram&days=28')).json().data;
      const reach = kpiOf(data, 'reach');
      expect(reach.value).toBe(120);
      expect((reach as unknown as { label: string }).label).toBe('Unique Reach (Period)');
      expect(reach.deltaText).toContain('280');
      expect(data.reachBasis).toBe('provider_period_unique');
    });

    it(`a 7-day view never borrows the 28-day figure and stays a labelled daily sum (${label})`, async () => {
      const h = await setup(`${label}-7`, makeRepo);
      const data = (await h.summary('network=instagram&days=7')).json().data;
      const reach = kpiOf(data, 'reach');
      expect(reach.value).toBe(70);
      expect((reach as unknown as { label: string }).label).toBe('Daily Reach (summed)');
      expect(data.reachBasis).toBe('daily_sum');
      expect(data.providerPeriodReach).toBeNull();
    });
  }
});

describe('#124 Advertising totals follow the selected date window from per-campaign daily rows', () => {
  const campaign = (patch: Partial<AdCampaign>): AdCampaign => ({
    id: 'meta-1-c1',
    blogId: 0,
    platform: 'metaAds',
    name: 'Campaign',
    objective: 'SALES',
    status: 'ACTIVE',
    dailyBudget: 10,
    spend: 300,
    impressions: 3000,
    clicks: 30,
    conversions: 0,
    revenue: 0,
    conversionDefinition: 'purchase',
    externalId: 'c1',
    source: 'imported',
    currency: 'USD',
    importGeneration: 'gen-1',
    metricsWindow: { since: '2026-11-04', until: '2026-12-03', preset: 'last_30d' },
    metricsAsOf: TODAY,
    ...patch
  });

  const seed = async (label: string, makeRepo: () => import('../types.js').PlatformRepository, rows: Partial<AdCampaign>[]) => {
    setToday(TODAY);
    const h = await createBrandHarness(`w2-124-${label.toLowerCase()}@example.com`, makeRepo());
    await h.mutate((ws, brand) => {
      Object.assign(brand, {
        metaAdsImport: { generationId: 'gen-1', completedAt: TODAY, since: '2026-11-04', until: '2026-12-03', preset: 'last_30d', campaigns: rows.length }
      });
      for (const row of rows) ws.adCampaigns.push(campaign({ ...row, blogId: brand.blogId }));
    });
    return h;
  };

  const daily = dates('2026-11-04', 30).map((date) => ({ date, spend: 10, impressions: 100, clicks: 1, conversions: 0, revenue: 0 }));
  const ads = async (h: Awaited<ReturnType<typeof createBrandHarness>>, query: string) => {
    const res = await h.get(`/api/v2/advertising/campaigns?blogId=${h.blogId}${query}`);
    expect(res.statusCode).toBe(200);
    return res.json().data as {
      campaigns: Array<AdCampaign & { metricsStatus: string }>;
      totals: { spendByCurrency: Array<{ spend: number }>; impressions: number | null; excluded: { windowMismatch?: number } };
    };
  };

  for (const [label, makeRepo] of REPOS) {
    it(`last 7 days sums 7 daily rows (70 spend), the import window stays 300 (${label})`, async () => {
      const h = await seed(label, makeRepo, [{ dailyMetrics: daily }]);

      const week = await ads(h, '&days=7');
      expect(week.campaigns[0].spend).toBe(70);
      expect(week.campaigns[0].impressions).toBe(700);
      expect(week.campaigns[0].metricsWindow).toMatchObject({ since: '2026-11-27', until: '2026-12-03' });
      expect(week.totals.spendByCurrency[0].spend).toBe(70);

      const whole = await ads(h, '');
      expect(whole.campaigns[0].spend).toBe(300);
      expect(whole.totals.spendByCurrency[0].spend).toBe(300);
    });

    it(`a campaign with no daily rows is excluded from a different window instead of showing 30-day figures (${label})`, async () => {
      const h = await seed(`${label}-nodaily`, makeRepo, [{}]);
      const week = await ads(h, '&days=7');
      expect(week.campaigns[0].metricsStatus).toBe('window_mismatch');
      expect(week.totals.excluded.windowMismatch).toBe(1);
      expect(week.totals.spendByCurrency).toHaveLength(0);
      expect(week.totals.impressions).toBeNull();
    });

    it(`an invalid or reversed interval is rejected (${label})`, async () => {
      const h = await seed(`${label}-bad`, makeRepo, [{ dailyMetrics: daily }]);
      const res = await h.get(`/api/v2/advertising/campaigns?blogId=${h.blogId}&dateFrom=2026-12-03&dateTo=2026-11-01`);
      expect(res.statusCode).toBe(400);
    });
  }
});
