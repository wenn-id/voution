import type { AdCampaign, AdCampaignDailyPoint, BeeloftDatabase, Brand } from '../../types.js';
import { randomToken } from '../../security/crypto.js';
import { shiftIsoDate } from '../reportingDay.js';
import { currentAccountKey } from '../metricAccounts.js';
import { upsertDailyPoint, returnedNumber } from '../socialTransport.js';
import { type CampaignPlatform, sumDelivery } from '../adCampaignMetrics.js';
import { getProviderManageUrl } from './remoteAdCampaigns.js';

export class IncompleteImport extends Error {}

export function requireImport(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new IncompleteImport(reason);
}

export function requiredNumber(raw: unknown) {
  const n = returnedNumber(raw);
  requireImport(n !== undefined, 'Missing or invalid delivery data');
  return n;
}

export function providerId(raw: unknown) {
  requireImport(
    (typeof raw === 'string' && raw.trim()) || (typeof raw === 'number' && Number.isSafeInteger(raw)),
    'Invalid campaign ID'
  );
  return String(raw).trim();
}

export interface ImportContext {
  workspace: BeeloftDatabase;
  brand: Brand;
  accountId: string;
  since: string;
  until: string;
  now: string;
}

export function checkedDate(raw: string | undefined, ctx: ImportContext) {
  const date = raw?.slice(0, 10);
  requireImport(
    date &&
      date >= ctx.since &&
      date <= ctx.until &&
      Number.isFinite(Date.parse(date)) &&
      new Date(date).toISOString().slice(0, 10) === date,
    'Invalid campaign date'
  );
  return date;
}

export interface AccountDay extends Pick<AdCampaignDailyPoint, 'date' | 'spend' | 'clicks' | 'impressions'> {
  conversions?: number;
  conversionValue?: number;
  interactions?: number;
  reach?: number;
}
export type CampaignInfo = Pick<
  AdCampaign,
  | 'name'
  | 'objective'
  | 'status'
  | 'dailyBudget'
  | 'conversionDefinition'
  | 'revenueDefinition'
  | 'attributionWindow'
>;

function retainedHistory(
  old: AdCampaign | undefined,
  ctx: ImportContext,
  info: CampaignInfo,
  currency: string
) {
  const floor = shiftIsoDate(ctx.until, -89);
  const compatible =
    old?.providerAccountId === ctx.accountId &&
    old.currency === currency &&
    old.conversionDefinition === info.conversionDefinition &&
    old.revenueDefinition === info.revenueDefinition &&
    (old.platform === 'googleAds' || old.attributionWindow === info.attributionWindow);
  const coverage = [];
  let since = ctx.since;
  if (compatible) {
    for (const span of old.dailyCoverage ?? []) {
      if (span.until < floor || span.since >= ctx.since) continue;
      const from = span.since < floor ? floor : span.since;
      if (span.until >= shiftIsoDate(ctx.since, -1)) since = from;
      else coverage.push({ since: from, until: span.until });
    }
  }
  coverage.push({ since, until: ctx.until });
  // A missing date inside a successful replacement is a correction to no delivery.
  const prior = compatible
    ? (old.dailyMetrics?.filter((day) => day.date >= floor && day.date < ctx.since) ?? [])
    : [];
  if (compatible && old.platform === 'googleAds') {
    // Preserve the original basis on older rows before replacing campaign metadata.
    for (let i = 0; i < prior.length; i++) {
      if (!prior[i].attributionWindow)
        prior[i] = { ...prior[i], attributionWindow: old.attributionWindow ?? 'unknown' };
    }
    if (info.attributionWindow === 'unknown' && old.attributionWindow)
      info.attributionWindow = old.attributionWindow;
  }
  return { coverage, prior };
}

export function publishCampaigns(
  ctx: ImportContext,
  platform: CampaignPlatform,
  currency: string,
  accounts: AccountDay[],
  metadata: Map<string, CampaignInfo>,
  daily: Map<string, AdCampaignDailyPoint[]>
) {
  const { brand, workspace, since, until, now, accountId } = ctx;
  const google = platform === 'googleAds';
  requireImport(
    /^[A-Z]{3}$/.test(currency) || (!metadata.size && !accounts.length && !daily.size),
    'Missing account currency'
  );
  const account = new Map(accounts.map((day) => [day.date, day]));
  requireImport(account.size === accounts.length, 'Duplicate account day');
  const byDate = new Map<string, AccountDay>();
  for (const [id, days] of daily) {
    requireImport(metadata.has(id), 'Missing campaign metadata');
    const seen = new Set<string>();
    for (const day of days) {
      requireImport(!seen.has(day.date), 'Duplicate campaign day');
      seen.add(day.date);
      const total = byDate.get(day.date) ?? {
        date: day.date,
        impressions: 0,
        clicks: 0,
        spend: 0
      };
      total.impressions += day.impressions;
      total.clicks += day.clicks;
      total.spend += day.spend;
      total.conversions = (total.conversions ?? 0) + (day.conversions ?? 0);
      total.conversionValue = (total.conversionValue ?? 0) + (day.conversionValue ?? 0);
      byDate.set(day.date, total);
    }
  }
  for (const date of new Set([...account.keys(), ...byDate.keys()])) {
    const a = account.get(date);
    const b = byDate.get(date);
    if (google) {
      for (const field of ['conversions', 'conversionValue'] as const) {
        if (a && a[field] === undefined) continue;
        requireImport(
          Math.abs((a?.[field] ?? 0) - (b?.[field] ?? 0)) < 0.00001,
          'Google Ads conversions do not match account totals'
        );
      }
    }
    requireImport(
      (a?.impressions ?? 0) === (b?.impressions ?? 0) &&
        (a?.clicks ?? 0) === (b?.clicks ?? 0) &&
        Math.round((a?.spend ?? 0) * 1e6) === Math.round((b?.spend ?? 0) * 1e6),
      'Campaign delivery does not match account totals. Check excluded campaigns and incomplete results'
    );
  }

  const generationId = randomToken(google ? 'gads' : 'ttads', 6);
  const existing = new Map(
    workspace.adCampaigns
      .filter((c) => c.blogId === brand.blogId && c.platform === platform && c.source !== 'local')
      .map((c) => [c.externalId ?? c.id, c])
  );
  const staged = new Map<string, AdCampaign>();
  for (const [externalId, info] of metadata) {
    const id = `${google ? 'google' : 'tiktok'}-${brand.blogId}-${externalId}`;
    const old = existing.get(externalId) ?? existing.get(id);
    const fresh = (daily.get(externalId) ?? []).sort((a, b) => a.date.localeCompare(b.date));
    const { coverage, prior } = retainedHistory(old, ctx, info, currency);
    const record: AdCampaign = {
      ...old,
      ...info,
      ...sumDelivery(fresh),
      id: old?.id ?? id,
      externalId,
      source: 'imported',
      providerManageUrl: getProviderManageUrl(platform),
      blogId: brand.blogId,
      platform,
      providerAccountId: accountId,
      currency,
      metricsAsOf: now,
      importGeneration: generationId,
      metricsWindow: { since, until, preset: 'last_30d' },
      dailyCoverage: coverage,
      dailyMetrics: [...prior, ...fresh]
    };
    staged.set(record.id, record);
  }

  // No workspace writes until all streams, pages, rows and account totals have passed validation.
  const key = String(brand.blogId);
  const current = currentAccountKey(workspace, brand.blogId, platform);
  const series = (workspace.metricsSeries[key] ??= {});
  series[platform] = (series[platform] ?? []).filter(
    (pt) => pt.date < since || pt.date > until || (pt.accountId ?? current) !== current ||
      (platform === 'tiktokAds' && account.has(pt.date))
  );
  for (const day of accounts) {
    upsertDailyPoint(workspace, brand.blogId, platform, day.date, {
      impressions: day.impressions,
      clicks: day.clicks,
      reach: day.reach,
      interactions: day.interactions ?? day.clicks
    });
  }
  workspace.adCampaigns = [
    ...staged.values(),
    ...workspace.adCampaigns.filter(
      (c) => !staged.has(c.id) || c.blogId !== brand.blogId || c.platform !== platform
    )
  ];
  brand[`${platform}Import`] = {
    generationId,
    completedAt: now,
    since,
    until,
    preset: 'last_30d',
    campaigns: staged.size
  };
  const impressions = accounts.reduce((sum, day) => sum + day.impressions, 0).toLocaleString('en-US');
  return `${impressions} ${google ? '' : 'TikTok '}ad impressions (${accounts.length} days), ${staged.size} ${google ? 'Google Ads ' : ''}campaigns synced`;
}
