import type { AdCampaignDailyPoint } from '../../types.js';
import { fetchWithTimeout } from '../../security/authGuard.js';
import { returnedNumber } from '../socialTransport.js';
import {
  type CampaignInfo,
  type ImportContext,
  checkedDate,
  providerId,
  publishCampaigns,
  requireImport,
  requiredNumber
} from './adCampaignImport.js';

interface Page<T> {
  code?: number;
  data?: {
    list?: T[];
    page_info?: {
      page?: number;
      total_page?: number;
      total_number?: number;
      page_size?: number;
    };
  };
}

async function pages<T>(path: string, token: string, query: Record<string, string>, size: number) {
  const url = new URL('https://business-api.tiktok.com/open_api/v1.3/' + path);
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
  const rows: T[] = [];
  let count: number | undefined;
  let total: number | undefined;
  for (let page = 1; ; page++) {
    if (size) {
      url.searchParams.set('page_size', String(size));
      url.searchParams.set('page', String(page));
    }
    const response = await fetchWithTimeout(url.toString(), {
      headers: { 'Access-Token': token }
    });
    requireImport(response.ok, 'TikTok HTTP ' + response.status + ' on ' + path + ' page ' + page);
    const body = (await response.json()) as Page<T>;
    requireImport(
      body?.code === 0 && Array.isArray(body.data?.list),
      'TikTok rejected the request or returned an incomplete page'
    );
    const { list, page_info: info } = body.data;
    rows.push(...list);
    if (!size) return rows;
    if (!info) {
      requireImport(page === 1 && list.length < size, 'Missing pagination details');
      return rows;
    }
    const reported = Number(info.total_page);
    requireImport(
      Number.isSafeInteger(reported) &&
        reported >= 0 &&
        reported <= 200 &&
        (reported > 0 || list.length === 0) &&
        (info.page == null || Number(info.page) === page),
      'Invalid page count or cursor'
    );
    count ??= Math.max(1, reported);
    requireImport(
      count === Math.max(1, reported) && (count === 1 || list.length > 0),
      'Incomplete page sequence'
    );
    if (info.total_number != null) {
      total ??= Number(info.total_number);
      requireImport(total === Number(info.total_number), 'Result count changed during sync');
    }
    if (page === count) {
      requireImport(total == null || total === rows.length, 'Incomplete result count');
      return rows;
    }
  }
}

type Daily = {
  dimensions: { campaign_id?: string; stat_time_day: string };
  metrics: Record<string, unknown>;
};
type Campaign = {
  campaign_id: string;
  campaign_name?: string;
  objective_type?: string;
  operation_status?: string;
  budget?: number | string;
};

export async function importTikTokCampaigns(ctx: ImportContext, token: string) {
  const advertiser = { advertiser_id: ctx.accountId };
  const report = {
    ...advertiser,
    report_type: 'BASIC',
    start_date: ctx.since,
    end_date: ctx.until
  };
  const [info, activity, campaigns, results] = await Promise.all([
    pages<{ advertiser_id?: string; timezone?:string; currency: string; name?: string }>(
      'advertiser/info/',
      token,
      { advertiser_ids: JSON.stringify([ctx.accountId]) },
      0
    ),
    pages<Daily>(
      'report/integrated/get/',
      token,
      {
        ...report,
        data_level: 'AUCTION_ADVERTISER',
        dimensions: '["stat_time_day"]',
        metrics: '["impressions","reach","clicks","spend","conversion"]'
      },
      100
    ),
    pages<Campaign>('campaign/get/', token, advertiser, 100),
    pages<Daily>(
      'report/integrated/get/',
      token,
      {
        ...report,
        data_level: 'AUCTION_CAMPAIGN',
        dimensions: '["campaign_id","stat_time_day"]',
        metrics: '["spend","impressions","clicks","conversion","total_complete_payment_value"]'
      },
      1000
    )
  ]);
  requireImport(
    info.length === 1 && (!info[0].advertiser_id || String(info[0].advertiser_id) === ctx.accountId),
    'Unexpected TikTok advertiser'
  );
  const metadata = new Map<string, CampaignInfo>();
  for (const c of campaigns) {
    const id = providerId(c.campaign_id);
    requireImport(!metadata.has(id), 'Duplicate campaign metadata');
    metadata.set(id, {
      name: c.campaign_name?.trim() || 'Campaign ' + id,
      objective: c.objective_type?.trim() || 'TRAFFIC',
      status: c.operation_status === 'ENABLE' ? 'ACTIVE' : 'PAUSED',
      dailyBudget: returnedNumber(c.budget) ?? 0,
      conversionDefinition: 'tiktok_ads:conversion',
      revenueDefinition: 'tiktok_ads:total_complete_payment_value',
      attributionWindow: 'TikTok advertiser settings (window not returned)'
    });
  }
  const delivery = (row: Daily) => ({
    date: checkedDate(row.dimensions.stat_time_day, ctx),
    spend: requiredNumber(row.metrics.spend),
    impressions: requiredNumber(row.metrics.impressions),
    clicks: requiredNumber(row.metrics.clicks)
  });
  const accounts = activity.map((row) => ({
    ...delivery(row),
    reach: returnedNumber(row.metrics.reach)
  }));
  const daily = new Map<string, AdCampaignDailyPoint[]>();
  for (const row of results) {
    const id = providerId(row.dimensions.campaign_id);
    const days = daily.get(id) ?? [];
    days.push({
      ...delivery(row),
      conversions: returnedNumber(row.metrics.conversion) ?? null,
      revenue: returnedNumber(row.metrics.total_complete_payment_value) ?? null
    });
    daily.set(id, days);
  }
  const detail = publishCampaigns(
    {...ctx,reportingTimeZone:info[0].timezone},
    'tiktokAds',
    info[0].currency.trim().toUpperCase(),
    accounts,
    metadata,
    daily
  );
  if (info[0].name) ctx.brand.connections.tiktokAds.accountHandle = info[0].name;
  return detail;
}
