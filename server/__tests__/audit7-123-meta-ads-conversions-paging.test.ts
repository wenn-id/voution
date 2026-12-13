import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSyncHarness, jsonResponse, setToday, sumField, type FixtureHandler } from './auditSyncHarness.js';

type Campaign = Record<string, unknown>;

function metaAds(opts: {
  campaigns: Campaign[];
  days?: Array<{ date_start: string; impressions?: string; reach?: string; clicks?: string; spend?: string }>;
  pageTwo?: Array<{ date_start: string; impressions?: string }> | 'fail';
}): FixtureHandler {
  return (url) => {
    if (url.includes('/insights?level=campaign')) return { data: [] };
    if (url.includes('/campaigns?fields=')) return { data: opts.campaigns };
    if (url.includes('insights-page-2')) {
      if (opts.pageTwo === 'fail') return jsonResponse({ error: { message: 'temporarily unavailable' } }, 500);
      return { data: opts.pageTwo ?? [] };
    }
    if (url.includes('/insights?fields=')) {
      return {
        data: opts.days ?? [],
        ...(opts.pageTwo ? { paging: { next: 'https://graph.facebook.com/v25.0/act_1/insights-page-2?after=abc' } } : {})
      };
    }
    if (url.includes('fields=id,name,currency')) return { id: 'act_1', name: 'Account', currency: 'USD' };
    return undefined;
  };
}

async function campaigns(h: Awaited<ReturnType<typeof createSyncHarness>>) {
  const r = await h.app.inject({
    method: 'GET',
    url: `/api/v2/advertising/campaigns?blogId=${h.blogId}`,
    headers: { cookie: h.cookie }
  });
  expect(r.statusCode).toBe(200);
  return r.json().data.campaigns as Array<Record<string, unknown>>;
}

describe('audit #123: Meta Ads keeps conversion value and follows account-insights pagination', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('USD 100 spend, five purchases worth USD 300: conversions 5, revenue 300 (3.00x), budget 1500 -> 15', async () => {
    setToday('2026-12-03T10:00:00.000Z');
    const h = await createSyncHarness('a123-conv@beeloft.id', 'metaAds', { accountId: 'act_1' });
    await h.sync(
      metaAds({
        campaigns: [{
          id: 'c1', name: 'Sales', status: 'ACTIVE', objective: 'OUTCOME_SALES', daily_budget: '1500',
          insights: { data: [{
            impressions: '1000', clicks: '40', spend: '100', account_currency: 'USD',
            // overlapping purchase types describe the same five purchases and must not be summed
            actions: [
              { action_type: 'link_click', value: '40' },
              { action_type: 'purchase', value: '5' },
              { action_type: 'omni_purchase', value: '5' },
              { action_type: 'offsite_conversion.fb_pixel_purchase', value: '5' }
            ],
            action_values: [
              { action_type: 'purchase', value: '300' },
              { action_type: 'omni_purchase', value: '300' },
              { action_type: 'offsite_conversion.fb_pixel_purchase', value: '300' }
            ]
          }] }
        }]
      })
    );
    expect(h.seenUrls.find((u) => u.includes('/campaigns?fields='))).toContain('actions,action_values');
    const row = (await campaigns(h))[0];
    expect(row).toMatchObject({ spend: 100, conversions: 5, revenue: 300, dailyBudget: 15, currency: 'USD' });
    expect(Number(row.revenue) / Number(row.spend)).toBe(3);
    expect(String(row.conversionDefinition)).toContain('omni_purchase');
    await h.app.close();
  });

  it('distinguishes unavailable from measured zero', async () => {
    setToday('2026-12-03T10:00:00.000Z');
    const h = await createSyncHarness('a123-null@beeloft.id', 'metaAds', { accountId: 'act_1' });
    await h.sync(
      metaAds({
        campaigns: [
          // insights row without any actions field: purchases were not reported
          { id: 'c-none', name: 'No actions', status: 'ACTIVE', insights: { data: [{ impressions: '10', clicks: '1', spend: '2', account_currency: 'USD' }] } },
          // actions reported, none of them a purchase: measured zero
          { id: 'c-zero', name: 'Clicks only', status: 'ACTIVE', insights: { data: [{ impressions: '10', clicks: '1', spend: '2', account_currency: 'USD', actions: [{ action_type: 'link_click', value: '1' }] }] } },
          // no delivery in the window: nothing measured
          { id: 'c-idle', name: 'Idle', status: 'PAUSED' }
        ]
      })
    );
    const rows = await campaigns(h);
    const byName = (name: string) => rows.find((r) => r.name === name)!;
    expect(byName('No actions')).toMatchObject({ conversions: null, revenue: null });
    expect(byName('Clicks only')).toMatchObject({ conversions: 0, revenue: 0 });
    expect(byName('Idle')).toMatchObject({ conversions: null, revenue: null });
    await h.app.close();
  });

  it('rows imported before conversions were requested are shown as unavailable, not 0 / 0.00x', async () => {
    const h = await createSyncHarness('a123-legacy@beeloft.id', 'metaAds', { accountId: 'act_1' });
    const user = (await h.repo.getUserById(h.userId))!;
    user.workspace.adCampaigns.unshift({
      id: `meta-${h.blogId}-old`, externalId: 'old', source: 'imported', blogId: h.blogId, platform: 'metaAds',
      name: 'Old import', objective: 'OUTCOME_SALES', status: 'ACTIVE', dailyBudget: 15, spend: 100,
      impressions: 1000, clicks: 40, conversions: 0, revenue: 0, currency: 'USD', currencyOffset: 100
    });
    await h.repo.saveUser(user);
    expect((await campaigns(h))[0]).toMatchObject({ name: 'Old import', conversions: null, revenue: null });
    await h.app.close();
  });

  it('follows paging.next on the account series: 100 + 100 impressions = 200, not 100', async () => {
    setToday('2026-12-03T10:00:00.000Z');
    const h = await createSyncHarness('a123-page@beeloft.id', 'metaAds', { accountId: 'act_1' });
    const note = await h.sync(
      metaAds({
        campaigns: [],
        days: [{ date_start: '2026-12-01', impressions: '100', reach: '80', clicks: '3', spend: '1' }],
        pageTwo: [{ date_start: '2026-12-02', impressions: '100' }]
      })
    );
    expect(sumField(await h.series(), 'impressions')).toBe(200);
    expect(await h.kpi('impressions')).toBe(200);
    expect(note).toContain('200 ad impressions');
    expect(note).toContain('complete');
    expect((await h.snapshot())?.lastSync).toMatchObject({ status: 'complete' });
    await h.app.close();
  });

  it('a failed second page keeps page one and marks the series incomplete', async () => {
    setToday('2026-12-03T10:00:00.000Z');
    const h = await createSyncHarness('a123-page-fail@beeloft.id', 'metaAds', { accountId: 'act_1' });
    const note = await h.sync(
      metaAds({
        campaigns: [],
        days: [{ date_start: '2026-12-01', impressions: '100' }],
        pageTwo: 'fail'
      })
    );
    expect(sumField(await h.series(), 'impressions')).toBe(100);
    expect(note).toContain('INCOMPLETE');
    expect((await h.snapshot())?.lastSync).toMatchObject({ status: 'partial' });
    await h.app.close();
  });
});
