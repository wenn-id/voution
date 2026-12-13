import type { AdCampaign, AdCampaignDailyPoint, BeeloftDatabase, Brand } from '../types.js';
import { isImportedAdCampaign } from './sync/remoteAdCampaigns.js';

export type CampaignPlatform = 'googleAds' | 'tiktokAds';

export function sumDelivery(days: AdCampaignDailyPoint[]) {
  function reported(field: 'conversions' | 'revenue' | 'conversionValue') {
    // A partially measured numerator cannot be divided by the whole period's spend.
    if (!days.length || days.some((day) => day[field] == null)) return null;
    return Number(days.reduce((sum, day) => sum + day[field]!, 0).toFixed(6));
  }
  return {
    spend: Number(days.reduce((sum, day) => sum + day.spend, 0).toFixed(6)),
    impressions: days.reduce((sum, day) => sum + day.impressions, 0),
    clicks: days.reduce((sum, day) => sum + day.clicks, 0),
    conversions: reported('conversions'),
    conversionValue: reported('conversionValue'),
    revenue: reported('revenue')
  };
}

export function campaignRefreshFailed(
  workspace: BeeloftDatabase,
  blogId: number,
  platform: CampaignPlatform
) {
  const sync = workspace.metricSnapshots?.[String(blogId)]?.[platform]?.lastSync;
  return sync?.status === 'partial' && sync.unavailable.some((field) => field.startsWith('campaign'));
}

export function campaignWarnings(workspace: BeeloftDatabase, brand: Brand, platform?: string) {
  return (['googleAds', 'tiktokAds'] as const)
    .filter(
      (p) =>
        (!platform || platform === 'ALL' || p === platform) &&
        campaignRefreshFailed(workspace, brand.blogId, p)
    )
    .map((p) => {
      const last = brand[`${p}Import`]?.completedAt;
      const name = p === 'googleAds' ? 'Google Ads' : 'TikTok Ads';
      return `${name} refresh incomplete. ${last ? 'Last complete import ' + last + ' is stale and excluded from totals.' : 'No complete import is available.'}`;
    });
}

export class RevenueBasis {
  private readonly windows = new Set<string>();
  private readonly definitions = new Set<string>();

  add(c: AdCampaign) {
    const definition = c.conversionDefinition ?? c.platform;
    // A measured zero has no action type. It contributes spend without choosing
    // between purchase actions, which must still agree across nonzero campaigns.
    const zero = c.platform === 'metaAds' && c.revenue === 0 &&
      definition === 'purchases (none reported, last 30 days)';
    const metaPurchase = c.platform === 'metaAds' && (zero ||
      /^(omni_purchase|purchase|offsite_conversion\.fb_pixel_purchase) \(provider default attribution window, last 30 days\)$/.test(definition));
    this.windows.add(JSON.stringify([
      c.platform, metaPurchase, c.revenueDefinition, c.attributionWindow,
      c.metricsWindow?.since, c.metricsWindow?.until
    ]));
    if (!zero) this.definitions.add(definition);
  }

  get compatible() {
    return this.windows.size === 1 && this.definitions.size <= 1;
  }
}

function selectRange(c: AdCampaign, since: string, until: string, preset: string): AdCampaign | null {
  const window = c.metricsWindow;
  if (!window?.since || !window.until) return null;
  if (window.since === since && window.until === until) return c;
  const rows = (c.dailyMetrics ?? []).filter((pt) => pt.date >= since && pt.date <= until);
  if (c.dailyCoverage) {
    if (!c.dailyCoverage.some((span) => span.since <= since && span.until >= until)) return null;
  } else {
    // Older series have no proof of skipped days. Require a row on every requested date.
    if (since < window.since || until > window.until) return null;
    const days = 1 + (Date.parse(until) - Date.parse(since)) / 86400000;
    if (rows.length !== days || new Set(rows.map((row) => row.date)).size !== days) return null;
  }
  const totals = sumDelivery(rows);
  let attributionWindow = c.attributionWindow;
  if (c.platform === 'googleAds' && totals.revenue !== null) {
    const windows = new Set(rows.map((day) => day.attributionWindow ?? c.attributionWindow));
    attributionWindow = windows.size === 1 ? [...windows][0] : 'unknown';
    if (!attributionWindow || attributionWindow.includes('unknown')) totals.revenue = null;
  }
  return {
    ...c,
    ...totals,
    attributionWindow,
    metricsWindow: { since, until, preset }
  };
}

type MetricsStatus = 'current' | 'stale' | 'pending' | 'window_unknown' | 'window_mismatch' | 'local';

export function readCampaign(
  workspace: BeeloftDatabase,
  brand: Brand,
  c: AdCampaign,
  interval?: { dateFrom: string; dateTo: string; preset: string } | null
): AdCampaign & { metricsStatus: MetricsStatus } {
  if (!isImportedAdCampaign(c)) return { ...c, metricsStatus: 'local' };
  const published = brand[`${c.platform}Import`]?.generationId;
  const meta = c.platform === 'metaAds';
  const legacy = !meta && !c.dailyCoverage;
  // Pre-validation imports cannot prove that their zeros or revenue were measured.
  const row = (meta && !c.conversionDefinition) || legacy ? { ...c, conversions: null, revenue: null } : c;
  if (!c.importGeneration || !c.metricsWindow?.since || !c.metricsWindow.until)
    return { ...row, metricsStatus: legacy ? 'stale' : 'window_unknown' };
  if (c.importGeneration !== published)
    return {
      ...row,
      metricsStatus:
        meta && c.importGeneration === brand.metaAdsSyncCursor?.generationId ? 'pending' : 'stale'
    };
  const stale =
    legacy || (c.platform !== 'metaAds' && campaignRefreshFailed(workspace, brand.blogId, c.platform));
  if (
    interval &&
    legacy &&
    (c.metricsWindow.since !== interval.dateFrom || c.metricsWindow.until !== interval.dateTo)
  )
    return { ...row, metricsStatus: 'window_mismatch' };
  const measured = interval ? selectRange(row, interval.dateFrom, interval.dateTo, interval.preset) : row;
  if (!measured) return { ...row, metricsStatus: 'window_mismatch' };
  return { ...measured, metricsStatus: stale ? 'stale' : 'current' };
}
