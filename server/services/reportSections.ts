import { campaignWarnings, readCampaign, revenueBasis } from './adCampaignMetrics.js';
import { isImportedAdCampaign } from './socialSync.js';
import type { AdCampaign, BeeloftDatabase, Brand, ReportSectionSnapshot, ReportTemplate } from '../types.js';

/**
 * What a report template's sections resolve to. The PDF renders the sections resolved here (frozen
 * on the archived report at generation time), never a fixed layout under a template's name: a
 * section is either backed by facts of the report's own date window, or it is listed as not
 * included together with the reason.
 */
export const SECTION_BRAND_KPIS = 'Brand Summary KPIs';
export const SECTION_DAILY = 'Daily Evolution Curve';
export const SECTION_CAMPAIGN_SPEND = 'Campaign Spend & ROAS';

/** Sections the document can render from stored, same-window facts. */
const SUPPORTED_SECTIONS = new Set([SECTION_BRAND_KPIS, SECTION_DAILY, SECTION_CAMPAIGN_SPEND,'Top Performing Posts','Top Posts','Channel Breakdown','Metric coverage']);

/** Why a section the catalogue names cannot be part of the document. */
const UNSUPPORTED_REASONS: Record<string, string> = {
  'Ad Groups & Keywords': 'ad group figures are stored without a date window or currency',
  'SmartLink Clicks': 'no per-SmartLink click total is stored for a date window',
  'Web Attribution': 'no UTM session attribution total is stored for a date window',

};

export function sectionSupport(name: string): { name: string; supported: boolean; reason: string | null } {
  if (SUPPORTED_SECTIONS.has(name)) return { name, supported: true, reason: null };
  return { name, supported: false, reason: UNSUPPORTED_REASONS[name] ?? 'not rendered in the PDF' };
}

/** A template as the catalogue returns it: every section says whether the PDF can deliver it. */
export function describeTemplate(tpl: ReportTemplate): ReportTemplate & {
  sectionSupport: Array<{ name: string; supported: boolean; reason: string | null }>;
} {
  return { ...tpl, sectionSupport: tpl.sections.map(sectionSupport) };
}

/** True when the document is laid out from paid sections instead of the brand summary. */
export function isPaidLayout(sections: ReportSectionSnapshot[] | undefined): boolean {
  return Boolean(sections?.some((s) => s.name === SECTION_CAMPAIGN_SPEND));
}

function money(amount: number): string {
  return amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function plural(n: number, one: string, many: string): string {
  return `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
}

// Reports and the Advertising table must use the same validated, date-scoped rows.
export function resolveCampaignSpendSection(params: {
  workspace: BeeloftDatabase;
  brand: Brand;
  dateFrom: string;
  dateTo: string;
}): ReportSectionSnapshot {
  const { workspace, brand, dateFrom, dateTo } = params;
  const campaigns = workspace.adCampaigns.filter((c) => c.blogId === brand.blogId);
  const eligible: AdCampaign[] = [];
  const otherWindows = new Map<string, number>();
  let local = 0;
  let windowUnknown = 0;
  let notCurrent = 0;
  for (const c of campaigns) {
    if (!isImportedAdCampaign(c)) {
      local += 1;
      continue;
    }
    if (!c.importGeneration || !c.metricsWindow || !c.metricsWindow.since || !c.metricsWindow.until) {
      windowUnknown += 1;
      continue;
    }
    const measured = readCampaign(workspace, brand, c, { dateFrom, dateTo, preset: 'custom' });
    if (measured.metricsStatus === 'window_mismatch') {
      const key = `${c.metricsWindow.since} to ${c.metricsWindow.until}`;
      otherWindows.set(key, (otherWindows.get(key) ?? 0) + 1);
      continue;
    }
    if (measured.metricsStatus !== 'current') {
      notCurrent += 1;
      continue;
    }
    eligible.push(measured);
  }

  const excluded: string[] = [];
  for (const [window, count] of otherWindows) {
    excluded.push(`${plural(count, 'campaign covers', 'campaigns cover')} ${window}, not the report window`);
  }
  if (windowUnknown > 0) excluded.push(`${plural(windowUnknown, 'campaign has', 'campaigns have')} no known date window`);
  if (notCurrent > 0) excluded.push(`${plural(notCurrent, 'campaign is', 'campaigns are')} from an unfinished or superseded import`);
  if (local > 0) excluded.push(`${plural(local, 'locally created campaign has', 'locally created campaigns have')} no measured figures`);
  const warnings = campaignWarnings(workspace, brand);
  const excludedNote = [...warnings, ...(excluded.length ? [`Left out: ${excluded.join('; ')}.`] : [])].join(' ') || null;

  if (eligible.length === 0) {
    return {
      name: SECTION_CAMPAIGN_SPEND,
      status: 'unavailable',
      reason:
        campaigns.length === 0 && !warnings.length
          ? 'No ad campaigns are stored for this brand.'
          : `No campaign was measured over ${dateFrom} to ${dateTo}. ${excludedNote ?? ''}`.trim(),
      rows: [],
      window: { since: dateFrom, until: dateTo },
      spendByCurrency: []
    };
  }

  const byCurrency = new Map<
    string,
    {
      currency: string | null;
      spend: number;
      impressions: number;
      clicks: number;
      conversions: number;
      conversionCampaigns: number;
      revenue: number;
      bases: Set<string>;
      revenueSpend: number;
      revenueCampaigns: number;
      campaigns: number;
    }
  >();
  for (const c of eligible) {
    const currency = c.currency?.trim().toUpperCase() || null;
    const bucket = byCurrency.get(currency ?? '') ?? {
      currency,
      spend: 0,
      impressions: 0,
      clicks: 0,
      conversions: 0,
      conversionCampaigns: 0,
      revenue: 0,
      bases: new Set<string>(),
      revenueSpend: 0,
      revenueCampaigns: 0,
      campaigns: 0
    };
    // Meta rows imported before conversions were requested hold placeholder zeros, not measurements.
    const conversionsMeasured = !(c.platform === 'metaAds' && !c.conversionDefinition);
    bucket.spend += c.spend;
    bucket.impressions += c.impressions;
    bucket.clicks += c.clicks;
    bucket.campaigns += 1;
    if (conversionsMeasured && c.conversions !== null) {
      bucket.conversions += c.conversions;
      bucket.conversionCampaigns += 1;
    }
    if (conversionsMeasured && c.revenue !== null) {
      bucket.bases.add(revenueBasis(c));
      bucket.revenue += c.revenue;
      bucket.revenueSpend += c.spend;
      bucket.revenueCampaigns += 1;
    }
    byCurrency.set(currency ?? '', bucket);
  }

  const spendByCurrency = [...byCurrency.values()]
    .sort((a, b) => (a.currency ?? '~').localeCompare(b.currency ?? '~'))
    .map((b) => ({
      currency: b.currency,
      spend: b.spend,
      impressions: b.impressions,
      clicks: b.clicks,
      conversions: b.conversionCampaigns > 0 ? b.conversions : null,
      revenue: b.revenueCampaigns > 0 ? b.revenue : null,
      roas: b.bases.size === 1 && b.currency && b.revenueSpend > 0 ? b.revenue / b.revenueSpend : null,
      campaigns: b.campaigns,
      revenueCampaigns: b.revenueCampaigns
    }));

  const rows: ReportSectionSnapshot['rows'] = [];
  for (const b of spendByCurrency) {
    const unit = b.currency ?? 'unknown currency';
    const scope = spendByCurrency.length > 1 ? ` (${unit})` : '';
    rows.push({ label: `Spend${scope}`, value: `${unit} ${money(b.spend)}` });
    rows.push({ label: `Clicks${scope}`, value: b.clicks.toLocaleString('en-US') });
    rows.push({ label: `Revenue${scope}`, value: b.revenue === null ? 'not reported' : `${unit} ${money(b.revenue)}` });
    rows.push({
      label: `ROAS${scope}`,
      value:
        b.roas === null
          ? b.revenueCampaigns ? 'n/a (check currency, spend and attribution windows)' : 'n/a (no purchase value reported)'
          : `${b.roas.toFixed(2)}x${b.revenueCampaigns < b.campaigns ? ` (${b.revenueCampaigns} of ${b.campaigns} campaigns report revenue)` : ''}`
    });
  }

  return {
    name: SECTION_CAMPAIGN_SPEND,
    status: 'included',
    reason: excludedNote,
    rows,
    window: { since: dateFrom, until: dateTo },
    spendByCurrency
  };
}

/**
 * Resolves every section of a template for one report. `included` sections carry the rows the
 * document prints; the others carry the reason they are missing.
 */
export function resolveReportSections(params: {
  evidence?:ReturnType<typeof import("./analyticsReview.js").reportEvidence>;
  template: Pick<ReportTemplate, 'sections'>;
  workspace: BeeloftDatabase;
  brand: Brand;
  dateFrom: string;
  dateTo: string;
}): ReportSectionSnapshot[] {
  const names=[...params.template.sections];
  if(params.evidence && !names.includes(SECTION_CAMPAIGN_SPEND) && !names.includes('Metric coverage'))names.push('Metric coverage');
  return names.map((name) => {
    const rows=name==='Channel Breakdown'?params.evidence?.channels:
      name==='Top Performing Posts'||name==='Top Posts'?params.evidence?.top:
      name==='Metric coverage'?params.evidence?.coverage:undefined;
    if(rows)return {name,status:rows.length?'included' as const:'unavailable' as const,
      reason:!rows.length?'No measured rows for this period':name.startsWith('Top ')?'Up to ten posts ranked by measured reach':null,rows};
    if (name === SECTION_CAMPAIGN_SPEND) return resolveCampaignSpendSection(params);
    const support = sectionSupport(name);
    return support.supported
      ? { name, status: 'included' as const, reason: null, rows: [] }
      : { name, status: 'unavailable' as const, reason: `Not included: ${support.reason}.`, rows: [] };
  });
}
