import { afterEach, describe, expect, it, vi } from 'vitest';
import { syncBrandChannelMetrics } from '../services/socialSync.js';
import { createSyncHarness, setToday } from './auditSyncHarness.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const TODAY = '2026-12-03T10:00:00.000Z';

describe('audit #122: Google Ads API live importer (daily metrics, MCC discovery, per-campaign windows)', () => {
  it('discovers a client account under an MCC, imports daily metrics + campaigns, and keeps reach/followers unavailable', async () => {
    setToday(TODAY);
    const h = await createSyncHarness('a122-gads-mcc@beeloft.id', 'googleAds');
    // Simulate legacy OAuth sub stored before GOOGLE_ADS_DEVELOPER_TOKEN existed.
    await h.repo.saveOAuthCredential({
      blogId: h.blogId,
      userId: h.userId,
      network: 'googleAds',
      accessToken: 'ya29-real-google-ads-token',
      refreshToken: 'refresh-1',
      expiresAt: null,
      accountId: 'google-sub-legacy',
      accountHandle: 'owner@beeloft.id',
      updatedAt: TODAY
    });

    const seenLoginHeaders: Array<string | null> = [];
    const seenDevTokens: Array<string | null> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(init?.headers);
      seenDevTokens.push(headers.get('developer-token'));
      seenLoginHeaders.push(headers.get('login-customer-id'));
      const bodyText = typeof init?.body === 'string' ? init.body : '';
      const query = bodyText ? (JSON.parse(bodyText) as { query?: string }).query ?? '' : '';

      if (url.includes('/v26/customers:listAccessibleCustomers')) {
        return new Response(JSON.stringify({ resourceNames: ['customers/9998887776'] }), { status: 200 });
      }
      if (url.includes('/v26/customers/9998887776/googleAds:searchStream') && query.includes('FROM customer LIMIT 1')) {
        return new Response(
          JSON.stringify([
            { results: [{ customer: { id: '9998887776', descriptiveName: 'Beeloft MCC', currencyCode: 'IDR', manager: true } }] }
          ]),
          { status: 200 }
        );
      }
      if (url.includes('/v26/customers/9998887776/googleAds:searchStream') && query.includes('FROM customer_client')) {
        return new Response(
          JSON.stringify([
            {
              results: [
                {
                  customerClient: {
                    id: '1234567890',
                    descriptiveName: 'Beeloft Store Ads',
                    currencyCode: 'USD',
                    manager: false,
                    status: 'ENABLED'
                  }
                }
              ]
            }
          ]),
          { status: 200 }
        );
      }
      if (url.includes('/v26/customers/1234567890/googleAds:searchStream') && query.includes('FROM customer WHERE')) {
        return new Response(
          JSON.stringify([
            {
              results: [
                {
                  customer: { id: '1234567890', descriptiveName: 'Beeloft Store Ads', currencyCode: 'USD' },
                  segments: { date: '2026-11-20' },
                  metrics: { impressions: '1200', clicks: '60', interactions: '75', costMicros: '45000000' }
                },
                {
                  customer: { id: '1234567890', descriptiveName: 'Beeloft Store Ads', currencyCode: 'USD' },
                  segments: { date: '2026-12-02' },
                  metrics: { impressions: '800', clicks: '40', interactions: '50', costMicros: '30000000' }
                }
              ]
            }
          ]),
          { status: 200 }
        );
      }
      if (url.includes('/v26/customers/1234567890/googleAds:searchStream') && query.includes('campaign_budget.amount_micros')) {
        return new Response(
          JSON.stringify([
            {
              results: [
                {
                  campaign: { id: '5501', name: 'Search Brand', status: 'ENABLED', advertisingChannelType: 'SEARCH' },
                  campaignBudget: { amountMicros: '50000000' },
                  customer: { currencyCode: 'USD' }
                }
              ]
            }
          ]),
          { status: 200 }
        );
      }
      if (query.includes('FROM conversion_action')) {
        return Response.json([{ results: [{ conversionAction: {
          resourceName: 'customers/1234567890/conversionActions/7', category: 'PURCHASE',
          valueSettings: { alwaysUseDefaultValue: false }, clickThroughLookbackWindowDays: '30', viewThroughLookbackWindowDays: '1'
        } }] }]);
      }
      if (query.includes('segments.conversion_action')) {
        return Response.json([{ results: ['2026-11-20', '2026-12-02'].map((date, i) => ({
          campaign: { id: '5501' }, segments: { date, conversionAction: 'customers/1234567890/conversionActions/7' },
          metrics: { conversions: i ? 2 : 3, conversionsValue: i ? 120 : 180 }
        })) }]);
      }
      if (url.includes('/v26/customers/1234567890/googleAds:searchStream') && query.includes('metrics.conversions_value')) {
        return new Response(
          JSON.stringify([
            {
              results: [
                {
                  campaign: { id: '5501' },
                  segments: { date: '2026-11-20' },
                  metrics: { impressions: '1200', clicks: '60', costMicros: '45000000', conversions: 3, conversionsValue: 180 }
                },
                {
                  campaign: { id: '5501' },
                  segments: { date: '2026-12-02' },
                  metrics: { impressions: '800', clicks: '40', costMicros: '30000000', conversions: 2, conversionsValue: 120 }
                }
              ]
            }
          ]),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ error: { message: `Unhandled URL ${url}` } }), { status: 404 });
    });

    const user = (await h.repo.getUserById(h.userId))!;
    const brand = user.workspace.brands.find((b) => b.blogId === h.blogId)!;
    brand.connections.googleAds.connected = true;

    const result = await syncBrandChannelMetrics({
      repo: h.repo,
      env: { GOOGLE_ADS_DEVELOPER_TOKEN: 'dev-token-explorer-123' },
      workspace: user.workspace,
      brand
    });
    await h.repo.saveUser(user);

    expect(result.syncedNetworks).toContain('googleAds');
    expect(result.details.googleAds).toContain('2,000 ad impressions');
    expect(result.details.googleAds).toContain('1 Google Ads campaigns synced');
    expect(seenDevTokens.every((t) => t === 'dev-token-explorer-123')).toBe(true);
    expect(seenLoginHeaders).toContain('9998887776');

    // Credential and brand connection upgraded from legacy sub to real 10-digit customer ID.
    const savedCred = await h.repo.getOAuthCredential(h.blogId, 'googleAds');
    expect(savedCred?.accountId).toBe('1234567890');
    expect(brand.googleAdsLoginCustomerId).toBe('9998887776');

    // Evolution summary shows real impressions/clicks and keeps reach + followers unavailable.
    const summaryRes = await h.app.inject({
      method: 'GET',
      url: `/api/v2/evolution/summary?blogId=${h.blogId}&network=googleAds&days=30`,
      headers: { cookie: h.cookie }
    });
    expect(summaryRes.statusCode).toBe(200);
    const summary = summaryRes.json().data;
    expect(summary.kpis.find((k: { id: string }) => k.id === 'impressions')?.value).toBe(2000);
    expect(summary.kpis.find((k: { id: string }) => k.id === 'reach')?.value).toBe('—');
    expect(summary.kpis.find((k: { id: string }) => k.id === 'followers')?.value).toBe('—');
    expect(summary.metricAvailability).toMatchObject({
      impressions: 'imported',
      clicks: 'imported',
      interactions: 'imported',
      reach: 'unavailable',
      followers: 'unavailable'
    });

    // Advertising endpoint supports full 30d and filtered 7d window via dailyMetrics.
    const ads30 = (
      await h.app.inject({
        method: 'GET',
        url: `/api/v2/advertising/campaigns?blogId=${h.blogId}&platform=googleAds`,
        headers: { cookie: h.cookie }
      })
    ).json().data;
    expect(ads30.campaigns).toHaveLength(1);
    expect(ads30.campaigns[0]).toMatchObject({
      externalId: '5501',
      currency: 'USD',
      dailyBudget: 50,
      spend: 75,
      impressions: 2000,
      clicks: 100,
      conversions: 5,
      revenue: 300,
      metricsStatus: 'current'
    });

    const ads7 = (
      await h.app.inject({
        method: 'GET',
        url: `/api/v2/advertising/campaigns?blogId=${h.blogId}&platform=googleAds&days=7`,
        headers: { cookie: h.cookie }
      })
    ).json().data;
    expect(ads7.campaigns[0]).toMatchObject({
      spend: 30,
      impressions: 800,
      clicks: 40,
      conversions: 2,
      revenue: 120,
      metricsStatus: 'current'
    });

    // Paid PDF report template (#147) includes the Google Ads campaign natively.
    const repRes = await h.app.inject({
      method: 'POST',
      url: '/api/v2/reports/generate',
      headers: { cookie: h.cookie },
      payload: {
        blogId: h.blogId,
        templateId: 'tpl-ads-roi',
        format: 'PDF',
        title: 'Google Ads ROI',
        dateFrom: '2026-11-04',
        dateTo: '2026-12-03'
      }
    });
    expect(repRes.statusCode).toBe(200);
    const spendSection = repRes.json().data.sections.find((s: { name: string }) => s.name === 'Campaign Spend & ROAS');
    expect(spendSection.status).toBe('included');
    expect(spendSection.spendByCurrency[0]).toMatchObject({
      currency: 'USD',
      spend: 75,
      revenue: 300,
      roas: 4,
      campaigns: 1
    });

    await h.app.close();
  });

  it('without GOOGLE_ADS_DEVELOPER_TOKEN reports a clear partial sync message and writes no zeros', async () => {
    setToday(TODAY);
    const h = await createSyncHarness('a122-gads-notoken@beeloft.id', 'googleAds');
    const user = (await h.repo.getUserById(h.userId))!;
    const brand = user.workspace.brands.find((b) => b.blogId === h.blogId)!;
    brand.connections.googleAds.connected = true;

    const result = await syncBrandChannelMetrics({
      repo: h.repo,
      env: {},
      workspace: user.workspace,
      brand
    });
    expect(result.details.googleAds).toContain('GOOGLE_ADS_DEVELOPER_TOKEN');
    expect(result.partialNetworks).toContain('googleAds');
    expect(user.workspace.metricsSeries[String(h.blogId)]?.googleAds ?? []).toEqual([]);
    await h.app.close();
  });
});
