import type { AdCampaignDailyPoint, EdgeEnv } from '../../types.js';
import { returnedNumber, runGoogleAdsSearchStream } from '../socialTransport.js';
import {
  type ImportContext,
  type CampaignInfo,
  checkedDate,
  requireImport,
  requiredNumber,
  providerId,
  publishCampaigns
} from './adCampaignImport.js';

interface Row {
  customer?: { id?: string; timeZone?:string; currencyCode?: string; descriptiveName?: string };
  campaign?: {
    id: string;
    name?: string;
    status: string;
    advertisingChannelType?: string;
  };
  campaignBudget?: { amountMicros?: string };
  segments?: { date: string; conversionAction?: string };
  metrics?: {
    impressions?: string;
    clicks?: string;
    interactions?: string;
    costMicros?: string;
    conversions?: number;
    conversionsValue?: number;
  };
  conversionAction?: {
    resourceName: string;
    category: string;
    clickThroughLookbackWindowDays?: string;
    viewThroughLookbackWindowDays?: string;
    valueSettings?: { alwaysUseDefaultValue?: boolean };
  };
}

type GoogleContext = ImportContext & {
  accessToken: string;
  developerToken: string;
  loginCustomerId?: string;
  currency: string;
  env?: EdgeEnv;
};

function matches(a: number, b: number) {
  return Math.abs(a - b) < 0.00001;
}

export async function importGoogleCampaigns(ctx: GoogleContext) {
  const query = async (query: string) => {
    const response = await runGoogleAdsSearchStream<Row>({
      customerId: ctx.accountId,
      accessToken: ctx.accessToken,
      developerToken: ctx.developerToken,
      loginCustomerId: ctx.loginCustomerId,
      env: ctx.env,
      query
    });
    requireImport(response.ok, 'Google Ads report request failed or returned a partial stream');
    return response.rows;
  };
  const dates = `segments.date BETWEEN '${ctx.since}' AND '${ctx.until}'`;
  const campaigns = "FROM campaign WHERE campaign.status IN ('ENABLED', 'PAUSED')";
  // A conversion-action segment cannot be combined with delivery metrics. Joining on
  // campaign/day keeps spend single-counted even with multiple conversion actions.
  const [customers, catalog, performance, values, settings] = await Promise.all([
    query(`SELECT customer.id, customer.descriptive_name, customer.currency_code, customer.time_zone, segments.date,
      metrics.impressions, metrics.clicks, metrics.interactions, metrics.cost_micros, metrics.conversions, metrics.conversions_value
      FROM customer WHERE ${dates} ORDER BY segments.date ASC`),
    query(`SELECT campaign.id, campaign.name, campaign.status, campaign.advertising_channel_type,
      campaign_budget.amount_micros, customer.currency_code ${campaigns} ORDER BY campaign.id ASC`),
    query(`SELECT campaign.id, segments.date, metrics.impressions, metrics.clicks,
      metrics.cost_micros, metrics.conversions, metrics.conversions_value ${campaigns} AND ${dates}`),
    query(`SELECT campaign.id, segments.date, segments.conversion_action, metrics.conversions,
      metrics.conversions_value ${campaigns} AND ${dates}`),
    query(`SELECT conversion_action.resource_name, conversion_action.category,
      conversion_action.value_settings.always_use_default_value,
      conversion_action.click_through_lookback_window_days, conversion_action.view_through_lookback_window_days
      FROM conversion_action`)
  ]);
  let currency = ctx.currency;
  function verifyCurrency(row: Row) {
    const zone=row.customer?.timeZone;
    if(zone){
      requireImport(!ctx.reportingTimeZone||zone===ctx.reportingTimeZone,'Inconsistent account timezone');
      ctx.reportingTimeZone=zone;
    }
    const code = row.customer?.currencyCode?.trim().toUpperCase();
    if (!code) return;
    requireImport(!currency || code === currency, 'Inconsistent Google Ads currency');
    currency = code;
  }
  function delivery(row: Row) {
    return {
      date: checkedDate(row.segments?.date, ctx),
      spend: requiredNumber(row.metrics?.costMicros) / 1e6,
      impressions: requiredNumber(row.metrics?.impressions),
      clicks: requiredNumber(row.metrics?.clicks)
    };
  }
  const accounts = customers.map((row) => {
    requireImport(String(row.customer?.id) === ctx.accountId, 'Unexpected Google Ads customer');
    verifyCurrency(row);
    return {
      ...delivery(row),
      interactions: returnedNumber(row.metrics?.interactions),
      conversions: returnedNumber(row.metrics?.conversions),
      conversionValue: returnedNumber(row.metrics?.conversionsValue)
    };
  });
  const metadata = new Map<string, CampaignInfo>();
  for (const row of catalog) {
    verifyCurrency(row);
    const campaign = row.campaign;
    const id = providerId(campaign?.id);
    requireImport(
      campaign && ['ENABLED', 'PAUSED'].includes(campaign.status) && !metadata.has(id),
      'Invalid campaign metadata'
    );
    metadata.set(id, {
      name: campaign.name?.trim() || 'Campaign ' + id,
      objective: campaign.advertisingChannelType || 'SEARCH',
      status: campaign.status === 'ENABLED' ? 'ACTIVE' : 'PAUSED',
      dailyBudget: (returnedNumber(row.campaignBudget?.amountMicros) ?? 0) / 1e6,
      conversionDefinition: 'google_ads:metrics.conversions',
      revenueDefinition: 'google_ads:PURCHASE:variable_value'
    });
  }
  const actions = new Map<string, NonNullable<Row['conversionAction']>>();
  for (const { conversionAction: action } of settings) {
    requireImport(
      action?.resourceName && action.category && !actions.has(action.resourceName),
      'Invalid conversion action settings'
    );
    actions.set(action.resourceName, action);
  }
  const breakdown = new Map<string, Map<string, Row>>();
  for (const row of values) {
    const key = providerId(row.campaign?.id) + '/' + checkedDate(row.segments?.date, ctx);
    const name = row.segments?.conversionAction;
    const parts = breakdown.get(key) ?? new Map<string, Row>();
    requireImport(
      name && actions.has(name) && !parts.has(name),
      'Unknown or repeated Google Ads conversion action'
    );
    parts.set(name, row);
    breakdown.set(key, parts);
  }

  const daily = new Map<string, AdCampaignDailyPoint[]>();
  const windows = new Map<string, Set<string>>();
  for (const row of performance) {
    const id = providerId(row.campaign?.id);
    const point = delivery(row);
    const key = id + '/' + point.date;
    const parts = breakdown.get(key);
    breakdown.delete(key);
    const conversions = returnedNumber(row.metrics?.conversions) ?? null;
    const conversionValue = returnedNumber(row.metrics?.conversionsValue) ?? null;
    const attribution = windows.get(id) ?? new Set<string>();
    let count = 0,
      total = 0,
      purchases = 0;
    let hasPurchase = false,
      unknownValue = false,
      unknownWindow = false;
    for (const [name, part] of parts ?? []) {
      const setting = actions.get(name)!;
      const value = returnedNumber(part.metrics?.conversionsValue);
      count += requiredNumber(part.metrics?.conversions);
      if (value === undefined) unknownValue = true;
      else total += value;
      if (setting.category !== 'PURCHASE' || setting.valueSettings?.alwaysUseDefaultValue !== false) continue;
      if (!setting.clickThroughLookbackWindowDays || !setting.viewThroughLookbackWindowDays)
        unknownWindow = true;
      hasPurchase = true;
      purchases += value ?? 0;
      attribution.add(
        `click ${setting.clickThroughLookbackWindowDays ?? 'unknown'}d, view ${setting.viewThroughLookbackWindowDays ?? 'unknown'}d`
      );
    }
    requireImport(
      (conversions === null || matches(count, conversions)) &&
        (conversionValue === null || (!unknownValue && matches(total, conversionValue))),
      'Incomplete Google Ads conversion breakdown'
    );
    windows.set(id, attribution);
    const days = daily.get(id) ?? [];
    days.push({
      ...point,
      conversions,
      conversionValue,
      revenue: hasPurchase && !unknownWindow && !unknownValue && conversionValue !== null ? purchases : null
    });
    daily.set(id, days);
  }
  requireImport(!breakdown.size, 'Conversion rows have no corresponding daily delivery');
  for (const [id, info] of metadata) {
    const attribution = windows.get(id);
    info.attributionWindow = attribution?.size ? [...attribution].sort().join(' / ') : 'unknown';
    if (attribution?.size === 1 && !info.attributionWindow.includes('unknown')) {
      for (const day of daily.get(id) ?? []) {
        if (day.conversions === 0 && day.conversionValue === 0 && day.revenue === null) day.revenue = 0;
      }
    } else if (attribution && attribution.size > 1) {
      for (const day of daily.get(id) ?? []) day.revenue = null;
    }
  }
  const detail = publishCampaigns(ctx, 'googleAds', currency, accounts, metadata, daily);
  const name = customers[0]?.customer?.descriptiveName?.trim();
  if (name) ctx.brand.connections.googleAds.accountHandle = name;
  return detail;
}
