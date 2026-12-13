import type { NetworkKey, DailyMetricField, DailyMetricPoint, DeliveryUnit, DeliveryTotals } from '../types.js';

export const DAILY_FIELDS: DailyMetricField[] = ['impressions', 'reach', 'interactions', 'clicks'];

export function fieldMeasured(row: DailyMetricPoint, field: DailyMetricField): boolean {
  if (row.measured === false || row.invalid?.includes(field) || !Number.isFinite(row[field])) return false;
  if (row.measuredFields) return row.measuredFields.includes(field);
  if (field === 'reach' && row.reachUnavailable) return false;
  // Raw website aggregates count known events. A zero on an old provider row may just be padding.
  return row[field] > 0 || (!!row.webSource && row.webSource !== 'legacy_snapshot');
}

export const DELIVERY_UNITS: DeliveryUnit[] = ['impressions', 'views', 'pageviews'];

export function emptyDeliveries(): DeliveryTotals {
  return { impressions: null, views: null, pageviews: null };
}

/** The historical storage slot named impressions holds each connector's native counter. */
export function deliveryUnit(network: NetworkKey): DeliveryUnit {
  if (network === 'web') return 'pageviews';
  return ['youtube', 'tiktok', 'twitch', 'threads', 'instagram', 'facebook'].includes(network)
    ? 'views'
    : 'impressions';
}

export type CoverageField = 'impressions' | 'reach' | 'interactions' | 'clicks' | 'followers';

export const COVERAGE_FIELDS: CoverageField[] = ['impressions', 'reach', 'interactions', 'clicks', 'followers'];

/**
 * Channels whose connection does not import a full daily analytics series. Connecting one of them
 * proves an identity (OAuth), not a measurement, so every metric that is not listed in `imported`
 * is unavailable: it is excluded from aggregates and shown as unavailable, never as a measured zero.
 * Channels that are not listed here import their daily series as before.
 */
export const LIMITED_ANALYTICS_IMPORT: Partial<Record<NetworkKey, { imported: CoverageField[]; reason: string }>> = {
  youtube: {
    imported: ['impressions', 'interactions', 'followers'],
    reason: 'YouTube imports views, interactions and subscribers. Unique reach and clicks are unavailable.'
  },
  tiktok: {
    imported: ['impressions', 'interactions', 'followers'],
    reason: 'TikTok imports video views, interactions and followers. Unique reach and clicks are unavailable.'
  },
  twitch: {
    imported: ['impressions', 'followers'],
    reason: 'Twitch imports video views and followers only.'
  },
  threads: {
    imported: ['impressions', 'followers'],
    reason:
      'Threads account insights only provide dated daily views and a current follower count; reach, daily interactions and clicks are not imported.'
  },
  linkedin: {
    imported: [],
    reason:
      'LinkedIn sign-in only verifies the member profile; post and page statistics need LinkedIn Community Management API access, which is not connected.'
  },
  gmb: {
    imported: ['impressions', 'clicks', 'interactions'],
    reason:
      'Google Business Profile reports dated daily Search and Maps impressions, website/call/direction clicks and conversations; unique reach and followers are not imported.'
  },
  googleAds: {
    imported: ['impressions', 'clicks', 'interactions'],
    reason:
      'Google Ads reports dated daily impressions, clicks, interactions, spend and conversions; unique reach and followers are not imported for Google Ads accounts.'
  },
  tiktokAds: {
    imported: ['impressions', 'reach', 'clicks', 'interactions'],
    reason:
      'TikTok Ads (Marketing API) reports dated daily impressions, reach, clicks, spend and conversions; ad accounts do not have follower counts.'
  }
};

function isLinkedInOrganizationAccount(accountId?: string | null): boolean {
  return typeof accountId === 'string' && accountId.trim().startsWith('urn:li:organization:');
}

export function importsMetric(network: NetworkKey, field: CoverageField, accountId?: string | null): boolean {
  if (network === 'linkedin' && isLinkedInOrganizationAccount(accountId)) return true;
  const limited = LIMITED_ANALYTICS_IMPORT[network];
  return !limited || limited.imported.includes(field);
}

export function unavailableFields(network: NetworkKey, accountId?: string | null): CoverageField[] {
  return COVERAGE_FIELDS.filter((field) => !importsMetric(network, field, accountId));
}

export function hasNoAnalyticsImport(network: NetworkKey, accountId?: string | null): boolean {
  if (network === 'linkedin' && isLinkedInOrganizationAccount(accountId)) return false;
  return LIMITED_ANALYTICS_IMPORT[network]?.imported.length === 0;
}

export function analyticsImportReason(network: NetworkKey, accountId?: string | null): string | null {
  if (network === 'linkedin' && isLinkedInOrganizationAccount(accountId)) return null;
  return LIMITED_ANALYTICS_IMPORT[network]?.reason ?? null;
}
