import { afterEach, describe, expect, it, vi } from 'vitest';
import { syncBrandChannelMetrics } from '../services/socialSync.js';
import { createSyncHarness, setToday } from './auditSyncHarness.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const TODAY = '2026-12-03T10:00:00.000Z';

describe('audit #122: live importers for Google Business Profile, TikTok Ads (Marketing API), and LinkedIn Organization', () => {
  it('Google Business Profile discovers a location, imports daily Search/Maps impressions & clicks, and keeps reach/followers unavailable', async () => {
    setToday(TODAY);
    const h = await createSyncHarness('a122-gmb-live@beeloft.id', 'gmb');
    await h.repo.saveOAuthCredential({
      blogId: h.blogId,
      userId: h.userId,
      network: 'gmb',
      accessToken: 'ya29-gmb-token',
      refreshToken: 'ref-gmb',
      expiresAt: null,
      accountId: 'google-sub-legacy',
      accountHandle: 'owner@beeloft.id',
      updatedAt: TODAY
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('mybusinessaccountmanagement.googleapis.com/v1/accounts')) {
        return new Response(JSON.stringify({ accounts: [{ name: 'accounts/101', accountName: 'Beeloft HQ' }] }), {
          status: 200
        });
      }
      if (url.includes('mybusinessbusinessinformation.googleapis.com/v1/accounts/101/locations')) {
        return new Response(
          JSON.stringify({ locations: [{ name: 'locations/555123', title: 'Beeloft Studio Jakarta' }] }),
          { status: 200 }
        );
      }
      if (url.includes('businessprofileperformance.googleapis.com/v1/locations/555123:fetchMultiDailyMetricsTimeSeries')) {
        return new Response(
          JSON.stringify({
            multiDailyMetricTimeSeries: [
              {
                dailyMetricTimeSeries: [
                  {
                    dailyMetric: 'BUSINESS_IMPRESSIONS_MOBILE_SEARCH',
                    timeSeries: {
                      datedValues: [{ date: { year: 2026, month: 12, day: 1 }, value: '400' }]
                    }
                  },
                  {
                    dailyMetric: 'BUSINESS_IMPRESSIONS_MOBILE_MAPS',
                    timeSeries: {
                      datedValues: [{ date: { year: 2026, month: 12, day: 1 }, value: '250' }]
                    }
                  },
                  {
                    dailyMetric: 'WEBSITE_CLICKS',
                    timeSeries: {
                      datedValues: [{ date: { year: 2026, month: 12, day: 1 }, value: '30' }]
                    }
                  },
                  {
                    dailyMetric: 'CALL_CLICKS',
                    timeSeries: {
                      datedValues: [{ date: { year: 2026, month: 12, day: 1 }, value: '10' }]
                    }
                  },
                  {
                    dailyMetric: 'BUSINESS_CONVERSATIONS',
                    timeSeries: {
                      datedValues: [{ date: { year: 2026, month: 12, day: 1 }, value: '5' }]
                    }
                  }
                ]
              }
            ]
          }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 404 });
    });

    const user = (await h.repo.getUserById(h.userId))!;
    const brand = user.workspace.brands.find((b) => b.blogId === h.blogId)!;
    brand.connections.gmb.connected = true;

    const result = await syncBrandChannelMetrics({ repo: h.repo, workspace: user.workspace, brand });
    await h.repo.saveUser(user);

    expect(result.syncedNetworks).toContain('gmb');
    expect(result.details.gmb).toContain('650 Search & Maps impressions');
    expect(result.details.gmb).toContain('40 clicks');
    expect((await h.repo.getOAuthCredential(h.blogId, 'gmb'))?.accountId).toBe('locations/555123');

    const summary = (
      await h.app.inject({
        method: 'GET',
        url: `/api/v2/evolution/summary?blogId=${h.blogId}&network=gmb&days=30`,
        headers: { cookie: h.cookie }
      })
    ).json().data;
    expect(summary.kpis.find((k: { id: string }) => k.id === 'impressions')?.value).toBe(650);
    expect(summary.kpis.find((k: { id: string }) => k.id === 'reach')?.value).toBe('—');
    expect(summary.kpis.find((k: { id: string }) => k.id === 'followers')?.value).toBe('—');
    await h.app.close();
  });

  it('TikTok Ads (Marketing API v1.3) imports daily impressions/reach/clicks + campaigns with dailyMetrics and keeps followers unavailable', async () => {
    setToday(TODAY);
    const h = await createSyncHarness('a122-ttads-live@beeloft.id', 'tiktokAds');
    await h.repo.saveOAuthCredential({
      blogId: h.blogId,
      userId: h.userId,
      network: 'tiktokAds',
      accessToken: 'tt-biz-token',
      refreshToken: null,
      expiresAt: null,
      accountId: '7321000999',
      accountHandle: 'TikTok Ads 7321000999',
      updatedAt: TODAY
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/open_api/v1.3/advertiser/info/')) {
        return new Response(
          JSON.stringify({ code: 0, data: { list: [{ advertiser_id: '7321000999', name: 'Beeloft TikTok Ads', currency: 'USD' }] } }),
          { status: 200 }
        );
      }
      if (url.includes('/open_api/v1.3/report/integrated/get/') && url.includes('AUCTION_ADVERTISER')) {
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              page_info: { page: 1, total_page: 1 },
              list: [
                {
                  dimensions: { stat_time_day: '2026-11-20 00:00:00' },
                  metrics: { impressions: '5000', reach: '3200', clicks: '150', spend: '50.00', conversion: '4' }
                },
                {
                  dimensions: { stat_time_day: '2026-12-02 00:00:00' },
                  metrics: { impressions: '3000', reach: '2000', clicks: '90', spend: '30.00', conversion: '2' }
                }
              ]
            }
          }),
          { status: 200 }
        );
      }
      if (url.includes('/open_api/v1.3/campaign/get/')) {
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              page_info: { page: 1, total_page: 1 },
              list: [
                {
                  campaign_id: '9011',
                  campaign_name: 'Spark Video Conversions',
                  objective_type: 'WEB_CONVERSIONS',
                  operation_status: 'ENABLE',
                  budget: 100
                }
              ]
            }
          }),
          { status: 200 }
        );
      }
      if (url.includes('/open_api/v1.3/report/integrated/get/') && url.includes('AUCTION_CAMPAIGN')) {
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              page_info: { page: 1, total_page: 1 },
              list: [
                {
                  dimensions: { campaign_id: '9011', stat_time_day: '2026-11-20 00:00:00' },
                  metrics: { spend: '50', impressions: '5000', clicks: '150', conversion: '4', total_complete_payment_value: '200' }
                },
                {
                  dimensions: { campaign_id: '9011', stat_time_day: '2026-12-02 00:00:00' },
                  metrics: { spend: '30', impressions: '3000', clicks: '90', conversion: '2', total_complete_payment_value: '120' }
                }
              ]
            }
          }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 404 });
    });

    const user = (await h.repo.getUserById(h.userId))!;
    const brand = user.workspace.brands.find((b) => b.blogId === h.blogId)!;
    brand.connections.tiktokAds.connected = true;

    const result = await syncBrandChannelMetrics({
      repo: h.repo,
      env: { TIKTOK_ADS_APP_ID: 'app-1', TIKTOK_ADS_APP_SECRET: 'sec-1' },
      workspace: user.workspace,
      brand
    });
    await h.repo.saveUser(user);

    expect(result.syncedNetworks).toContain('tiktokAds');
    expect(result.details.tiktokAds).toContain('8,000 TikTok ad impressions');

    const summary = (
      await h.app.inject({
        method: 'GET',
        url: `/api/v2/evolution/summary?blogId=${h.blogId}&network=tiktokAds&days=30`,
        headers: { cookie: h.cookie }
      })
    ).json().data;
    expect(summary.kpis.find((k: { id: string }) => k.id === 'impressions')?.value).toBe(8000);
    expect(summary.kpis.find((k: { id: string }) => k.id === 'reach')?.value).toBe(5200);
    expect(summary.kpis.find((k: { id: string }) => k.id === 'followers')?.value).toBe('—');

    const ads7 = (
      await h.app.inject({
        method: 'GET',
        url: `/api/v2/advertising/campaigns?blogId=${h.blogId}&platform=tiktokAds&days=7`,
        headers: { cookie: h.cookie }
      })
    ).json().data;
    expect(ads7.campaigns[0]).toMatchObject({
      externalId: '9011',
      currency: 'USD',
      spend: 30,
      impressions: 3000,
      clicks: 90,
      conversions: 2,
      revenue: 120,
      metricsStatus: 'current'
    });
    await h.app.close();
  });

  it('LinkedIn Organization (Community Management API) imports daily share stats and followers while member-only stays unavailable', async () => {
    setToday(TODAY);
    const h = await createSyncHarness('a122-li-org@beeloft.id', 'linkedin');
    await h.repo.saveOAuthCredential({
      blogId: h.blogId,
      userId: h.userId,
      network: 'linkedin',
      accessToken: 'li-org-token',
      refreshToken: null,
      expiresAt: null,
      accountId: 'urn:li:organization:884422',
      accountHandle: 'Beeloft Inc',
      updatedAt: TODAY
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/rest/organizationalEntityShareStatistics')) {
        return new Response(
          JSON.stringify({
            elements: [
              {
                timeRange: { start: Date.parse('2026-12-01T00:00:00.000Z') },
                totalShareStatistics: {
                  impressionCount: 2400,
                  uniqueImpressionsCount: 1800,
                  clickCount: 95,
                  likeCount: 40,
                  commentCount: 10,
                  shareCount: 5
                }
              }
            ]
          }),
          { status: 200 }
        );
      }
      if (url.includes('/rest/networkSizes/')) {
        return new Response(JSON.stringify({ firstDegreeSize: 4320 }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    });

    const user = (await h.repo.getUserById(h.userId))!;
    const brand = user.workspace.brands.find((b) => b.blogId === h.blogId)!;
    brand.connections.linkedin.connected = true;
    brand.connections.linkedin.accountId = 'urn:li:organization:884422';
    brand.connections.linkedin.accountHandle = 'Beeloft Inc';

    const result = await syncBrandChannelMetrics({ repo: h.repo, workspace: user.workspace, brand });
    await h.repo.saveUser(user);

    expect(result.syncedNetworks).toContain('linkedin');
    expect(result.details.linkedin).toContain('2,400 impressions');

    const summary = (
      await h.app.inject({
        method: 'GET',
        url: `/api/v2/evolution/summary?blogId=${h.blogId}&network=linkedin&days=30`,
        headers: { cookie: h.cookie }
      })
    ).json().data;
    expect(summary.kpis.find((k: { id: string }) => k.id === 'impressions')?.value).toBe(2400);
    expect(summary.kpis.find((k: { id: string }) => k.id === 'reach')?.value).toBe(1800);
    expect(summary.kpis.find((k: { id: string }) => k.id === 'followers')?.value).toBe(4320);
    expect(summary.metricAvailability).toMatchObject({
      impressions: 'imported',
      reach: 'imported',
      interactions: 'imported',
      clicks: 'imported',
      followers: 'imported'
    });
    await h.app.close();
  });
});
