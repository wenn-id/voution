import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AdCampaign } from '../types.js';
import { createSyncHarness, jsonResponse, setToday, type FixtureHandler } from './auditSyncHarness.js';

type Harness = Awaited<ReturnType<typeof createSyncHarness>>;
type Row = Record<string, unknown>;

interface Totals {
  spendByCurrency: Array<{ currency: string | null; spend: number; revenue: number | null; roas: number | null }>;
  impressions: number;
  blendedRoas: number | null;
  blendedRoasNote: string | null;
  windows: Array<{ since: string | null; until: string | null }>;
  windowUnknownCampaigns: number;
  excluded: { pending: number; stale: number };
}

const campaign = (id: string, spend: string, since: string, until: string, extra: Row = {}): Row => ({
  id,
  name: `Campaign ${id}`,
  status: 'ACTIVE',
  daily_budget: '1000',
  insights: {
    data: [{ impressions: '1000', clicks: '10', spend, account_currency: 'USD', date_start: since, date_stop: until, ...extra }]
  }
});

function metaAds(pages: { first: Row[]; second?: Row[] | 'fail' }): FixtureHandler {
  return (url) => {
    if (url.includes('after=page2')) {
      if (pages.second === 'fail') return jsonResponse({ error: { message: 'temporarily unavailable' } }, 500);
      return { data: pages.second ?? [] };
    }
    if (url.includes('/campaigns?fields=')) {
      return {
        data: pages.first,
        ...(pages.second
          ? { paging: { cursors: { after: 'page2' }, next: 'https://graph.facebook.com/v25.0/act_1/campaigns?after=page2' } }
          : {})
      };
    }
    if (url.includes('/insights?fields=')) return { data: [] };
    if (url.includes('fields=id,name,currency')) return { id: 'act_1', name: 'Account', currency: 'USD' };
    return undefined;
  };
}

async function advertising(h: Harness) {
  const r = await h.app.inject({
    method: 'GET',
    url: `/api/v2/advertising/campaigns?blogId=${h.blogId}`,
    headers: { cookie: h.cookie }
  });
  expect(r.statusCode).toBe(200);
  const data = r.json().data as { campaigns: Array<AdCampaign & { metricsStatus: string }>; totals: Totals };
  const byExternalId = (id: string) => data.campaigns.find((c) => c.externalId === id)!;
  return { ...data, byExternalId };
}

async function storeCampaigns(h: Harness, rows: Array<Partial<AdCampaign> & { id: string }>) {
  const user = (await h.repo.getUserById(h.userId))!;
  for (const r of rows) {
    user.workspace.adCampaigns.push({
      blogId: h.blogId,
      platform: 'metaAds',
      name: r.id,
      objective: 'SALES',
      status: 'ACTIVE',
      dailyBudget: 10,
      spend: 0,
      impressions: 0,
      clicks: 0,
      conversions: 1,
      revenue: 0,
      conversionDefinition: 'purchase',
      source: 'imported',
      externalId: r.id,
      ...r
    });
  }
  await h.repo.saveUser(user);
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('#124 advertising totals come from one completed import with explicit date bounds', () => {
  it('includes zero-purchase spend without blending distinct purchase actions', async () => {
    setToday('2026-12-03T10:00:00.000Z');
    const h = await createSyncHarness('a124-zero@beeloft.id', 'metaAds', { accountId: 'act_1' });
    const row = (id: string, action?: string) => campaign(id, '50', '2026-11-03', '2026-12-02', {
      actions: action ? [{ action_type: action, value: '1' }] : [],
      action_values: action ? [{ action_type: action, value: '200' }] : []
    });
    const first = [row('zero'), row('one', 'purchase')];
    await h.sync(metaAds({ first }));
    expect((await advertising(h)).totals.blendedRoas).toBe(2);
    await h.sync(metaAds({ first: [...first, row('two', 'omni_purchase')] }));
    expect((await advertising(h)).totals.blendedRoas).toBeNull();
  });

  it('a completed import stores and returns the date bounds of its 30-day figures', async () => {
    setToday('2026-12-03T10:00:00.000Z');
    const h = await createSyncHarness('a124-window@beeloft.id', 'metaAds', { accountId: 'act_1' });
    await h.sync(metaAds({ first: [campaign('c1', '100', '2026-11-03', '2026-12-02'), { id: 'c2', name: 'Idle', status: 'PAUSED' }] }));

    const { byExternalId, totals } = await advertising(h);
    expect(byExternalId('c1').metricsWindow).toEqual({ since: '2026-11-03', until: '2026-12-02', preset: 'last_30d' });
    expect(byExternalId('c1').metricsAsOf).toBe('2026-12-03T10:00:00.000Z');
    expect(byExternalId('c1').metricsStatus).toBe('current');
    // No delivery, so no insights row of its own: it shares the window of the same import.
    expect(byExternalId('c2').metricsWindow).toEqual({ since: '2026-11-03', until: '2026-12-02', preset: 'last_30d' });
    expect(totals.windows).toEqual([
      expect.objectContaining({ since: '2026-11-03', until: '2026-12-02', asOf: '2026-12-03T10:00:00.000Z' })
    ]);
    expect(totals.windowUnknownCampaigns).toBe(0);
  });

  it('partial refresh: one campaign does not show 100 from the old window next to 100 from the new one', async () => {
    setToday('2026-12-02T10:00:00.000Z');
    const h = await createSyncHarness('a124-partial@beeloft.id', 'metaAds', { accountId: 'act_1' });
    await h.sync(
      metaAds({
        first: [campaign('c1', '100', '2026-11-02', '2026-12-01')],
        second: [campaign('c2', '100', '2026-11-02', '2026-12-01')]
      })
    );
    expect((await advertising(h)).totals.spendByCurrency).toEqual([expect.objectContaining({ currency: 'USD', spend: 200 })]);

    // Next day: page one returns the new window, page two fails.
    setToday('2026-12-03T10:00:00.000Z');
    await h.sync(metaAds({ first: [campaign('c1', '40', '2026-11-03', '2026-12-02')], second: 'fail' }));
    const partial = await advertising(h);
    expect(partial.byExternalId('c1').spend).toBe(100);
    expect(partial.byExternalId('c1').metricsWindow?.until).toBe('2026-12-01');
    expect(partial.byExternalId('c2').spend).toBe(100);
    expect(partial.totals.windows).toHaveLength(1);
    expect(partial.totals.spendByCurrency[0].spend).toBe(200);

    // The same import completes: both campaigns switch to the new window together.
    await h.sync(
      metaAds({
        first: [campaign('c1', '40', '2026-11-03', '2026-12-02')],
        second: [campaign('c2', '70', '2026-11-03', '2026-12-02')]
      })
    );
    const done = await advertising(h);
    expect(done.byExternalId('c1').spend).toBe(40);
    expect(done.byExternalId('c2').spend).toBe(70);
    expect(done.totals.windows).toEqual([expect.objectContaining({ since: '2026-11-03', until: '2026-12-02' })]);
    expect(done.totals.spendByCurrency[0].spend).toBe(110);
  });

  it('a campaign the completed import no longer returns is flagged stale and leaves the totals', async () => {
    setToday('2026-12-02T10:00:00.000Z');
    const h = await createSyncHarness('a124-stale@beeloft.id', 'metaAds', { accountId: 'act_1' });
    await h.sync(metaAds({ first: [campaign('c1', '100', '2026-11-02', '2026-12-01'), campaign('gone', '100', '2026-11-02', '2026-12-01')] }));
    setToday('2026-12-03T10:00:00.000Z');
    await h.sync(metaAds({ first: [campaign('c1', '40', '2026-11-03', '2026-12-02')] }));

    const { byExternalId, totals } = await advertising(h);
    expect(byExternalId('gone').metricsStatus).toBe('stale');
    expect(totals.excluded.stale).toBe(1);
    expect(totals.spendByCurrency).toEqual([expect.objectContaining({ currency: 'USD', spend: 40 })]);
    expect(totals.impressions).toBe(1000);
  });

  it('USD 100/200 and JPY 10,000/10,000: ROAS 2.00x and 1.00x per currency, no blended 1.01x', async () => {
    setToday('2026-12-03T10:00:00.000Z');
    const h = await createSyncHarness('a124-fx@beeloft.id', 'metaAds', { accountId: 'act_1' });
    await storeCampaigns(h, [
      { id: 'usd', currency: 'USD', spend: 100, revenue: 200 },
      { id: 'jpy', currency: 'JPY', spend: 10000, revenue: 10000 }
    ]);
    const { totals } = await advertising(h);
    expect(totals.blendedRoas).toBeNull();
    expect(totals.blendedRoasNote).toContain('different currencies');
    expect(totals.spendByCurrency).toEqual([
      expect.objectContaining({ currency: 'USD', spend: 100, revenue: 200, roas: 2 }),
      expect.objectContaining({ currency: 'JPY', spend: 10000, revenue: 10000, roas: 1 })
    ]);
  });

  it('an import without a provider currency under an IDR brand is reported as unknown currency, not IDR', async () => {
    setToday('2026-12-03T10:00:00.000Z');
    const h = await createSyncHarness('a124-nocur@beeloft.id', 'metaAds', { accountId: 'act_1' });
    const user = (await h.repo.getUserById(h.userId))!;
    user.workspace.brands.find((b) => b.blogId === h.blogId)!.currency = 'IDR';
    await h.repo.saveUser(user);
    await storeCampaigns(h, [{ id: 'nocur', spend: 100, revenue: 150 }]);

    const { byExternalId, totals } = await advertising(h);
    expect(byExternalId('nocur').currency).toBeUndefined();
    expect(totals.spendByCurrency).toEqual([expect.objectContaining({ currency: null, spend: 100 })]);
    expect(totals.blendedRoas).toBeNull();
    expect(totals.blendedRoasNote).toContain('did not return a currency');
    // Imported before date windows were stored: labelled, not presented as a known window.
    expect(byExternalId('nocur').metricsStatus).toBe('window_unknown');
    expect(totals.windowUnknownCampaigns).toBe(1);
  });
});
