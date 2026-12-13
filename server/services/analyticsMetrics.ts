import { readPostWindow, POST_INVENTORY_NETWORKS, countPublicationsInRange, describePostInventoryCoverage } from './postInventory.js';
import type { BeeloftDatabase, Brand, DailyMetricField, DailyMetricPoint, DeliveryTotals, DeliveryUnit, EvolutionPostRow, NetworkKey, PlatformRepository, PublicationBreakdown } from '../types.js';
import { DAILY_FIELDS, DELIVERY_UNITS, deliveryUnit, emptyDeliveries, fieldMeasured, analyticsImportReason, importsMetric, unavailableFields, type CoverageField } from './metricCoverage.js';
import { UNATTRIBUTED_ACCOUNT, connectedAccountKey, listMetricAccounts, rowAccountKey } from './metricAccounts.js';
import {
  META_REPORTING_TIME_ZONE,
  brandDayOfTimestamp,
  localDateOf,
  resolveLocalDayBounds,
  shiftIsoDate,
  zoneOffsetSegments,
  type DayConvention
} from './reportingDay.js';
import { MAX_REPORTING_DAYS } from './reportingInterval.js';
import { resolveSafeTimeZone } from './timezone.js';
import { WEB_EVENT_RETENTION_DAYS } from './webEventFacts.js';

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isIsoDateString(val: unknown): val is string {
  return typeof val === 'string' && ISO_DATE_RE.test(val.trim());
}

/**
 * Rolling window ending on the current day of `timeZone` (the brand's reporting timezone). Without
 * a timezone the days are UTC days.
 */
export function computeRollingDateWindow(
  days: number,
  nowMs = Date.now(),
  timeZone?: string | null
): {
  dateFrom: string;
  dateTo: string;
  prevDateFrom: string;
  prevDateTo: string;
} {
  const safeDays = Math.max(1, Math.min(365, Math.floor(days)));
  const dateTo = localDateOf(nowMs, timeZone);
  const dateFrom = shiftIsoDate(dateTo, -(safeDays - 1));
  const prevDateTo = shiftIsoDate(dateTo, -safeDays);
  const prevDateFrom = shiftIsoDate(dateTo, -(safeDays * 2 - 1));
  return { dateFrom, dateTo, prevDateFrom, prevDateTo };
}

/** Which calendar a brand's daily figures follow, exposed next to the numbers. */
export function describeDayConvention(brand: Brand, networks: NetworkKey[]): DayConvention {
  const providerDays: DayConvention['providerDays'] = [];
  for (const net of networks) {
    if (net === 'facebook' || net === 'instagram' || net === 'threads') {
      providerDays.push({
        network: net,
        timeZone: META_REPORTING_TIME_ZONE,
        note: 'Daily insights are the provider\'s own days (midnight to midnight Pacific time), labelled by the day they cover.'
      });
    } else if (net === 'metaAds' || net === 'googleAds' || net === 'tiktokAds') {
      providerDays.push({
        network: net,
        timeZone: 'ad account timezone',
        note: 'Daily ad results follow the reporting timezone of the ad account.'
      });
    }
  }
  return { timeZone: resolveSafeTimeZone(brand.timezone), providerDays };
}

function enumerateDatesInclusive(dateFrom: string, dateTo: string): string[] {
  const startMs = Date.parse(`${dateFrom}T00:00:00.000Z`);
  const endMs = Date.parse(`${dateTo}T00:00:00.000Z`);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) {
    return [];
  }
  const out: string[] = [];
  // Same explicit maximum the interval parser enforces, so a valid interval is never cut short.
  const maxDays = MAX_REPORTING_DAYS;
  for (let ms = startMs, count = 0; ms <= endMs && count < maxDays; ms += 86400000, count += 1) {
    out.push(new Date(ms).toISOString().slice(0, 10));
  }
  return out;
}

export async function buildLiveWebDailySeries(params: {
  repo: PlatformRepository;
  workspace: BeeloftDatabase;
  blogId: number;
  dateFrom: string;
  dateTo: string;
  timeZone?: string | null;
}): Promise<DailyMetricPoint[]> {
  return (await buildLiveWebDaily(params)).series;
}

export interface WebHistoryCoverageSummary {
  /** Days of the window by source (see DailyMetricPoint.webSource). */
  sources: { raw: number; finalized: number; partial: number; legacy_snapshot: number };
  /** Days whose distinct visitors cannot be computed (visitor identities are not retained). */
  reachUnavailableDays: number;
  visitorDates: string[];
  trackedClicks: number | null;
  /** Days of the window that lie before any retained website history: unknown, not zero. */
  unretainedDays: number;
  /** First reporting day with retained website history (raw or materialised); null when unknown. */
  retainedFrom: string | null;
  rawRetentionDays: number;
}

/**
 * Daily website rows, each from one authoritative source, plus whether retained raw events cover
 * every reported day of the window (only raw events carry visitor ids, so only a fully raw window
 * can be deduplicated across days).
 *
 * - Retained raw events and materialised facts cover disjoint parts of time (see webEventFacts.ts),
 *   so a day is their sum. Distinct visitors exist only for a day that is entirely raw.
 * - A stored legacy row is used only for a day that has no event coverage at all, and is labelled.
 *   It is never combined field by field with event data.
 */
export async function buildLiveWebDaily(params: {
  repo: PlatformRepository;
  workspace: BeeloftDatabase;
  blogId: number;
  dateFrom: string;
  dateTo: string;
  /** Reporting timezone of the brand; raw events are bucketed into its calendar days. */
  timeZone?: string | null;
}): Promise<{ series: DailyMetricPoint[]; rawCoversWindow: boolean; coverage: WebHistoryCoverageSummary }> {
  const { repo, workspace, blogId, dateFrom, dateTo } = params;
  const stored = (workspace.metricsSeries[String(blogId)]?.web ?? []).filter(
    (pt) => pt.date >= dateFrom && pt.date <= dateTo
  );

  // Local-midnight bounds are resolved once; the range is scanned once with a per-row day mapping.
  const bounds = resolveLocalDayBounds(dateFrom, dateTo, params.timeZone);
  const segments = zoneOffsetSegments(bounds.sinceIso, bounds.untilExclusiveIso, bounds.timeZone);
  const [liveDays, factDays, history] = await Promise.all([
    repo.aggregateWebDailyMetrics(blogId, bounds.sinceIso, bounds.untilInclusiveIso, segments),
    repo.aggregateWebEventFacts(blogId, bounds.sinceIso, bounds.untilExclusiveIso, segments),
    repo.getWebHistoryCoverage()
  ]);
  const inWindow = (date: string) => date >= dateFrom && date <= dateTo;
  const liveByDate = new Map(liveDays.filter((d) => inWindow(d.date)).map((d) => [d.date, d]));
  const factByDate = new Map(factDays.filter((d) => inWindow(d.date)).map((d) => [d.date, d]));

  const byDate = new Map<string, DailyMetricPoint>();
  for (const date of new Set([...liveByDate.keys(), ...factByDate.keys()])) {
    const live = liveByDate.get(date);
    const fact = factByDate.get(date);
    const row: DailyMetricPoint = {
      date,
      impressions: (live?.impressions ?? 0) + (fact?.impressions ?? 0),
      // Visitor identities of the materialised part are gone: no distinct count for this day.
      reach: fact ? 0 : (live?.reach ?? 0),
      followers: fact ? 0 : (live?.followers ?? 0),
      interactions: (live?.interactions ?? 0) + (fact?.interactions ?? 0),
      clicks: (live?.clicks ?? 0) + (fact?.clicks ?? 0),
      webSource: fact ? (live ? 'partial' : 'finalized') : 'raw'
    };
    if (fact) row.reachUnavailable = true;
    byDate.set(date, row);
  }
  for (const pt of stored) {
    if (byDate.has(pt.date)) continue;
    // An all-zero stored row (e.g. the connect-day seed) claims nothing and needs no label.
    const claimsData = pt.impressions > 0 || pt.reach > 0 || pt.interactions > 0 || pt.clicks > 0;
    byDate.set(pt.date, claimsData ? { ...pt, webSource: 'legacy_snapshot' } : { ...pt });
  }

  const series = Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
  const sources = { raw: 0, finalized: 0, partial: 0, legacy_snapshot: 0 };
  for (const row of series) if (row.webSource) sources[row.webSource] += 1;
  // A day that is not entirely raw and reports (or cannot report) visitors breaks period dedup.
  const visitorDates = series.filter(row => fieldMeasured(row, 'reach')).map(row => row.date);
  const tracked = series.filter(row => row.webSource && row.webSource !== 'legacy_snapshot' && fieldMeasured(row, 'clicks'));
  const rawCoversWindow = series.every(row => !row.webSource || row.webSource === 'raw');

  // History that was removed before facts were kept is unknown rather than zero.
  const retainedFromIso =
    history.retainedFromIso ?? new Date(Date.now() - WEB_EVENT_RETENTION_DAYS * 86400000).toISOString();
  const retainedFrom = localDateOf(retainedFromIso, bounds.timeZone) || null;
  let unretainedDays = 0;
  if (retainedFrom && dateFrom < retainedFrom) {
    for (const date of enumerateDatesInclusive(dateFrom, dateTo)) {
      if (date >= retainedFrom) break;
      if (!byDate.has(date)) unretainedDays += 1;
    }
  }

  return {
    series,
    rawCoversWindow: rawCoversWindow && !unretainedDays && (!history.retainedFromIso || bounds.sinceIso >= history.retainedFromIso),
    coverage: {
      visitorDates,
      trackedClicks: tracked.length ? tracked.reduce((sum, row) => sum + row.clicks, 0) : null,
      sources,
      reachUnavailableDays: series.filter((row) => row.reachUnavailable).length,
      unretainedDays,
      retainedFrom,
      rawRetentionDays: WEB_EVENT_RETENTION_DAYS
    }
  };
}

/** Networks whose rows are paid delivery. Platform totals may already include that delivery. */
export const PAID_NETWORKS: NetworkKey[] = ['metaAds', 'googleAds', 'tiktokAds'];

export function isPaidNetwork(network: NetworkKey): boolean {
  return PAID_NETWORKS.includes(network);
}

/**
 * Planner posts with at least one successful delivery in the window. Counted from delivery
 * receipts on live, trashed and revision records alike (see countPublicationsInRange).
 */
export function countPublishedPostsInRange(
  workspace: BeeloftDatabase,
  blogId: number,
  dateFrom: string,
  dateTo: string,
  timeZone?: string | null
): number {
  return countPublicationsInRange(workspace, blogId, dateFrom, dateTo, timeZone).plannerPosts;
}

/** Successful planner channel deliveries in the window (deduplicated receipts, trash included). */
export function countPublishedDeliveriesInRange(
  workspace: BeeloftDatabase,
  blogId: number,
  dateFrom: string,
  dateTo: string,
  timeZone?: string | null
): number {
  return countPublicationsInRange(workspace, blogId, dateFrom, dateTo, timeZone).plannerDeliveries;
}

type CleanPoint = DailyMetricPoint & { measuredFields: DailyMetricField[] };

function cleanPoint(pt: DailyMetricPoint, missing: CoverageField[]): CleanPoint {
  const measuredFields = DAILY_FIELDS.filter((k) => !missing.includes(k) && fieldMeasured(pt, k));
  const clean = { ...pt, measuredFields };
  delete clean.invalid;
  for (const k of DAILY_FIELDS) if (!measuredFields.includes(k)) clean[k] = 0;
  if (missing.includes('followers')) {
    clean.followers = 0;
    clean.followersObserved = false;
  } else {
    clean.followersObserved = hasObservedFollowers(pt);
  }
  return clean;
}

/** Numeric accumulators stay internal. Use null for an absent field at every output boundary. */
export function measuredTotal(metrics: CanonicalBrandMetrics, field: DailyMetricField): number | null {
  return metrics.series.some((row) => fieldMeasured(row, field)) ? metrics[field] : null;
}

/**
 * Whether a row carries a profile count that was observed on its own date. Rows written before the
 * flag existed count as observed only when positive: their zero is indistinguishable from the
 * "unknown" a pre-audit sync stored as 0.
 */
export function hasObservedFollowers(pt: DailyMetricPoint): boolean {
  if (pt.followersObserved === true) return true;
  if (pt.followersObserved === false) return false;
  return pt.followers > 0;
}

export interface CanonicalBrandMetrics {
  /** Unit of the legacy impressions slot in this selection. */
  deliveryUnit: DeliveryUnit;
  deliveryTotals: DeliveryTotals;
  connected: boolean;
  connectedNetworks: NetworkKey[];
  hasLiveWeb: boolean;
  dateFrom: string;
  dateTo: string;
  series: DailyMetricPoint[];
  impressions: number;
  reach: number;
  interactions: number;
  clicks: number;
  /**
   * Audience stock at the end of the window: each account's last known count on or before `dateTo`
   * (carried forward from before the window when nothing newer was observed). Website visitors are
   * a daily count, not a stock, and are never part of it.
   */
  latestFollowers: number;
  /** Oldest observation date among the counts in `latestFollowers`; null when none is known. */
  followersAsOf: string | null;
  /** Sum of (last known count - opening balance) over accounts whose baseline is known. */
  followersDelta: number;
  /** At least one selected account has a known audience count as of the end of the window. */
  followersObserved: boolean;
  /**
   * At least one selected account has a baseline (its last count before the window, or its first
   * count inside it) and a later count inside the window. Without it `followersDelta` is 0 because
   * no comparable baseline exists, not because nothing changed.
   */
  followersDeltaAvailable: boolean;
  /** Accounts contributing to `latestFollowers`, and how many of them have a known baseline. */
  followersAccounts: number;
  followersDeltaAccounts: number;
  deltaEvidence?: {account:string; dates:string[]}[];
  /**
   * Engagement by explicit metric set. Organic social, paid and website are never mixed: each ratio
   * pairs its own interactions with its own denominator. A set is null when no such network is selected.
   */
  engagement: {
    mode: 'REACH' | 'FOLLOWERS';
    organicSocial: EngagementSet | null;
    paid: EngagementSet | null;
    web: EngagementSet | null;
  };
  /**
   * `daily_sum`: daily reach summed over dates and channels (not unique people for the period).
   * `provider_period_unique`: single-channel period-unique reach imported directly from the provider.
   */
  reachBasis: 'daily_sum' | 'provider_period_unique';
  /**
   * Provider-deduplicated period-unique reach for a single channel when an imported range snapshot
   * matches the requested window (e.g., Instagram/Facebook days_28 or Meta Ads last_30d).
   */
  providerPeriodReach: {
    value: number;
    basis: 'provider_period_unique';
    since: string;
    until: string;
    metric: string;
    network: NetworkKey;
  } | null;
  /**
   * Website visitors of the window. `period_distinct` = one COUNT(DISTINCT visitor) over the whole
   * interval; `daily_sum` = retained raw events do not cover the window, so only daily counts exist.
   * null when the website is not part of the selection.
   */
  webUniqueVisitors: { value: number | null; basis: 'period_distinct' | 'daily_sum' } | null;
  /**
   * Paid delivery (ad networks), kept apart from the platform totals above in the brand summary:
   * a platform's own figures can already include paid distribution, so adding both counts one
   * exposure twice. null when no ad network is selected or a single ad network is being viewed.
   */
  paid: { networks: NetworkKey[]; impressions: number | null; reach: number | null; interactions: number | null; clicks: number | null } | null;
  /** Website visitors on the latest observed day of the window (daily count), when web is selected. */
  webVisitorsLatestDay: { date: string; visitors: number } | null;
  hasSocialChannels: boolean;
  socialReach: number;
  socialInteractions: number;
  socialFollowers: number;
  socialMissingReachForInteractions: boolean;
  /** Planner posts with a successful delivery + posts published directly on connected channels. */
  postsPublished: number;
  /** Successful planner channel deliveries (one planner post can have several). */
  deliveriesPublished: number;
  publications: PublicationBreakdown;
  /**
   * Selected channels whose connection imports no (or only part of a) daily analytics series.
   * The listed metrics of those channels are excluded from every total above.
   */
  unavailable: Array<{ network: NetworkKey; metrics: CoverageField[]; reason: string }>;
  /**
   * Every provider account whose stored observations fall in the window, connected today or not.
   * Past periods are read from what was measured for them, independent of today's credentials.
   */
  accounts: MetricAccountSummary[];
  /** Selected networks that have stored history in the window but no live connection today. */
  historicalNetworks: NetworkKey[];
  /** The calendar the daily rows follow: brand timezone, plus provider-day channels in the selection. */
  dayConvention: DayConvention;
  /** Where the website days of the window come from; null when the website is not selected. */
  webCoverage: WebHistoryCoverageSummary | null;
  /**
   * Impressions actually measured, per channel and day (the rows behind `impressions`). A day is
   * present only when a stored observation with a valid impressions value exists for that channel;
   * an absent day is unknown, not zero. Channels that do not import impressions, and ad networks in
   * the brand summary, are absent. Used to compare periods like for like.
   */
  impressionsByNetworkDay: Record<string, Record<string, number>>;
  /**
   * Impressions actually measured, per provider account (`${network}::${accountKey}`) and day.
   * Ensures like-for-like period comparisons never pair two different accounts on the same channel.
   */
  impressionsByAccountDay: Record<string, Record<string, number>>;
  webDays?: DailyMetricPoint[];
}

/**
 * One engagement ratio whose numerator and denominator come from the same networks, the same dates
 * and the same coverage. `rate` is null when the configured denominator was not measured: it is
 * never replaced by a different denominator under the same label.
 */
export interface EngagementSet {
  /** Percentage, unrounded; may exceed 100 when one person interacts repeatedly. */
  rate: number | null;
  numerator: number;
  denominator: number | null;
  denominatorKind: 'daily reach' | 'followers' | 'pageviews' | 'impressions';
  networks: NetworkKey[];
  /** REACH mode: paired account-days / account-days with either side of the ratio. */
  coveredDays: number | null;
  activeDays: number | null;
  /** Account-days where reach was returned without interactions. */
  missingInteractionDays: number;
  /** Interactions left out because their day or network has no measured denominator. */
  uncoveredInteractions: number;
  /** Networks left out of the ratio because their denominator is unknown. */
  excludedNetworks: NetworkKey[];
  excludedAccounts: Array<{ network: NetworkKey; accountId: string }>;
  reason: string | null;
}

function finishEngagement(set: EngagementSet, missingReason: string): EngagementSet {
  // Every recorded interaction lacks a denominator: the covered subset says nothing about them.
  const nothingCovered = set.numerator === 0 && set.uncoveredInteractions > 0;
  if (set.denominator !== null && set.denominator > 0 && !nothingCovered) {
    set.rate = (set.numerator / set.denominator) * 100;
    set.reason = set.missingInteractionDays > 0
      ? 'Only account-days with measured reach and interactions are included'
      : set.uncoveredInteractions > 0 || set.excludedAccounts.length > 0 ? missingReason : null;
  } else {
    set.rate = null;
    set.denominator = null;
    set.reason = set.missingInteractionDays > 0 ? 'Interactions unavailable for days with reach' : missingReason;
  }
  return set;
}

export interface MetricAccountSummary {
  network: NetworkKey;
  accountId: string;
  handle: string | null;
  /** The account connected to this network right now. */
  current: boolean;
  /** Rows stored before account attribution existed, after their account was already disconnected. */
  ambiguous: boolean;
  firstDate: string;
  lastDate: string;
  series: DailyMetricPoint[];
}

/** Networks (other than the website) holding at least one stored observation in the window. */
export function networksWithHistory(
  workspace: BeeloftDatabase,
  blogId: number,
  dateFrom: string,
  dateTo: string
): NetworkKey[] {
  const map = workspace.metricsSeries[String(blogId)] ?? {};
  return (Object.keys(map) as NetworkKey[]).filter(
    (net) => net !== 'web' && (map[net] ?? []).some((pt) => pt.date >= dateFrom && pt.date <= dateTo)
  );
}

export async function computeCanonicalBrandMetrics(params: {
  repo: PlatformRepository;
  workspace: BeeloftDatabase;
  brand: Brand;
  network?: string;
  dateFrom: string;
  dateTo: string;
  fillMissingDates?: boolean;
  /** Compare the same delivery unit even when the previous period has extra channels. */
  comparisonUnit?: DeliveryUnit;
  /** Restrict a single-network read to one provider account. */
  accountId?: string;
  /** Pre-fetched dedicated post_inventory rows for this brand to avoid repeated reads. */
  postInventory?: EvolutionPostRow[];
  /** Skip cross-channel publication counting when the caller does not read `publications`/`postsPublished`. */
  skipPublicationCounts?: boolean;
}): Promise<CanonicalBrandMetrics> {
  const { repo, workspace, brand, dateFrom, dateTo } = params;
  const network = (params.network || 'brandSummary').trim();
  const fillMissingDates = params.fillMissingDates === true;
  const skipPubs = params.skipPublicationCounts === true;
  const postInventory = skipPubs
    ? (params.postInventory ?? [])
    : (params.postInventory ?? (await readPostWindow(repo, brand, dateFrom, dateTo)));

  const hasLiveWeb =
    Boolean(brand.connections.web?.connected) || (await repo.hasBrandWebEvents(brand.blogId));
  // Website history materialised before its raw events were removed is still reportable for a past
  // window, even when no raw event is left and the tracker is not connected today.
  let webSelectable = hasLiveWeb;
  if (!webSelectable && (network === 'brandSummary' || network === 'web')) {
    const factBounds = resolveLocalDayBounds(dateFrom, dateTo, brand.timezone);
    webSelectable =
      (await repo.aggregateWebEventFacts(brand.blogId, factBounds.sinceIso, factBounds.untilExclusiveIso)).length > 0;
  }
  const connectedConns = Object.values(brand.connections).filter(
    (c) => c.connected || (c.network === 'web' && webSelectable)
  );
  const connectedNetworks = connectedConns.map((c) => c.network);
  // Historical eligibility comes from stored observations, not from today's connected flags:
  // disconnecting or replacing an account must not change what a past period reports.
  const historyNetworks = networksWithHistory(workspace, brand.blogId, dateFrom, dateTo).filter(
    (net) => Boolean(brand.connections[net])
  );
  const historicalNetworks = historyNetworks.filter((net) => !connectedNetworks.includes(net));
  const accountFilter = (params.accountId || '').trim() || null;
  // Publications are immutable facts: successful delivery receipts (trash included) merged, by
  // provider post ID, with the dated provider inventory. A post published natively on a connected
  // channel counts; moving a planner item to trash changes nothing.
  const publicationCounts = skipPubs
    ? { publications: 0, plannerPosts: 0, plannerDeliveries: 0, importedOnly: 0 }
    : countPublicationsInRange(
        workspace,
        brand.blogId,
        dateFrom,
        dateTo,
        brand.timezone,
        postInventory
      );
  const postsPublished = publicationCounts.plannerPosts + publicationCounts.importedOnly;
  const deliveriesPublished = publicationCounts.plannerDeliveries;
  const publicationCoverage = skipPubs
    ? []
    : describePostInventoryCoverage(
        workspace,
        brand,
        POST_INVENTORY_NETWORKS,
        dateFrom,
        postInventory
      ).filter((c) => c.status !== 'complete');
  const publications: PublicationBreakdown = {
    posts: postsPublished,
    plannerPosts: publicationCounts.plannerPosts,
    plannerDeliveries: publicationCounts.plannerDeliveries,
    importedPosts: publicationCounts.importedOnly,
    channelPublications: publicationCounts.publications,
    incompleteChannels: publicationCoverage.map((c) => ({ network: c.network, coveredFrom: c.coveredFrom }))
  };

  let selectedNetworks: NetworkKey[];
  if (network === 'brandSummary') {
    if (connectedNetworks.length === 0 && historicalNetworks.length === 0) {
      return {
        deliveryUnit: 'impressions',
        deliveryTotals: emptyDeliveries(),
        connected: false,
        connectedNetworks,
        hasLiveWeb,
        dateFrom,
        dateTo,
        series: [],
        impressions: 0,
        reach: 0,
        interactions: 0,
        clicks: 0,
        latestFollowers: 0,
        followersAsOf: null,
        followersDelta: 0,
        followersObserved: false,
        followersDeltaAvailable: false,
        followersAccounts: 0,
        followersDeltaAccounts: 0,
        engagement: {
          mode: brand.engagementRatioMode === 'FOLLOWERS' ? 'FOLLOWERS' : 'REACH',
          organicSocial: null,
          paid: null,
          web: null
        },
        reachBasis: 'daily_sum',
        providerPeriodReach: null,
        webUniqueVisitors: null,
        paid: null,
        webVisitorsLatestDay: null,
        hasSocialChannels: false,
        socialReach: 0,
        socialInteractions: 0,
        socialFollowers: 0,
        socialMissingReachForInteractions: false,
        postsPublished,
        deliveriesPublished,
        publications,
        unavailable: [],
        accounts: [],
        historicalNetworks: [],
        dayConvention: describeDayConvention(brand, []),
        webCoverage: null,
        impressionsByNetworkDay: {},
        impressionsByAccountDay: {}
      };
    }
    selectedNetworks = [...connectedNetworks, ...historicalNetworks];
  } else {
    const targetConn = brand.connections[network as NetworkKey];
    const targetConnected = Boolean(
      targetConn?.connected || (network === 'web' && webSelectable) || historicalNetworks.includes(network as NetworkKey)
    );
    if (!targetConn || !targetConnected) {
      return {
        deliveryUnit: 'impressions',
        deliveryTotals: emptyDeliveries(),
        connected: false,
        connectedNetworks,
        hasLiveWeb,
        dateFrom,
        dateTo,
        series: [],
        impressions: 0,
        reach: 0,
        interactions: 0,
        clicks: 0,
        latestFollowers: 0,
        followersAsOf: null,
        followersDelta: 0,
        followersObserved: false,
        followersDeltaAvailable: false,
        followersAccounts: 0,
        followersDeltaAccounts: 0,
        engagement: {
          mode: brand.engagementRatioMode === 'FOLLOWERS' ? 'FOLLOWERS' : 'REACH',
          organicSocial: null,
          paid: null,
          web: null
        },
        reachBasis: 'daily_sum',
        providerPeriodReach: null,
        webUniqueVisitors: null,
        paid: null,
        webVisitorsLatestDay: null,
        hasSocialChannels: false,
        socialReach: 0,
        socialInteractions: 0,
        socialFollowers: 0,
        socialMissingReachForInteractions: false,
        postsPublished,
        deliveriesPublished,
        publications,
        unavailable: [],
        accounts: [],
        historicalNetworks: [],
        dayConvention: describeDayConvention(brand, []),
        webCoverage: null,
        impressionsByNetworkDay: {},
        impressionsByAccountDay: {}
      };
    }
    selectedNetworks = [network as NetworkKey];
  }

  const brandSeriesMap = workspace.metricsSeries[String(brand.blogId)] ?? {};
  // Choose a single native series for the headline. Other units retain their own totals and dates.
  const deliveryNetworks = selectedNetworks
    .filter((net) => !(network === 'brandSummary' && isPaidNetwork(net)) &&
      importsMetric(net, 'impressions', brand.connections[net]?.accountId));
  const deliveryTotals = emptyDeliveries();
  const needsWeb = selectedNetworks.includes('web');
  const liveWeb = needsWeb
    ? await buildLiveWebDaily({ repo, workspace, blogId: brand.blogId, dateFrom, dateTo, timeZone: brand.timezone })
    : { series: [], rawCoversWindow: true, coverage: null };
  const liveWebSeries = liveWeb.series;
  const measuredUnits = deliveryNetworks.filter((net) =>
    (net === 'web' ? liveWebSeries : brandSeriesMap[net] ?? []).some((pt) =>
      pt.date >= dateFrom && pt.date <= dateTo && fieldMeasured(pt, 'impressions')
    )
  ).map(deliveryUnit);
  const primaryUnit = params.comparisonUnit ?? DELIVERY_UNITS.find((unit) => measuredUnits.includes(unit)) ??
    deliveryNetworks.map(deliveryUnit)[0] ?? 'impressions';
  // Raw web events carry visitor ids: the period figure is one distinct count over the whole
  // interval, not the sum of each day's distinct count (one visitor on two days is one visitor).
  let webUniqueVisitors: CanonicalBrandMetrics['webUniqueVisitors'] = null;
  if (needsWeb) {
    const webBounds = resolveLocalDayBounds(dateFrom, dateTo, brand.timezone);
    webUniqueVisitors = liveWeb.rawCoversWindow
      ? {
          value: await repo.countUniqueVisitorsInRange(
            brand.blogId,
            webBounds.sinceIso,
            webBounds.untilInclusiveIso
          ),
          basis: 'period_distinct'
        }
      : { value: liveWeb.coverage?.visitorDates.length
          ? liveWebSeries.reduce((sum, pt) => sum + (fieldMeasured(pt, 'reach') ? pt.reach : 0), 0)
          : null, basis: 'daily_sum' };
  }
  // In the brand rollup, ad networks are reported next to the platform totals, never inside them.
  const separatePaid = network === 'brandSummary';
  const paidNetworks = separatePaid ? selectedNetworks.filter(isPaidNetwork) : [];
  const paid: NonNullable<CanonicalBrandMetrics['paid']> = {
    networks: paidNetworks,
    impressions: null,
    reach: null,
    interactions: null,
    clicks: null
  };

  const impressionsByNetworkDay: CanonicalBrandMetrics['impressionsByNetworkDay'] = {};
  const impressionsByAccountDay: CanonicalBrandMetrics['impressionsByAccountDay'] = {};
  type AggregateDay = DailyMetricPoint & { measuredFields: DailyMetricField[]; deliveries: DeliveryTotals };
  const byDate = new Map<string, AggregateDay>();
  const emptyDay = (date: string): AggregateDay => ({
    date, impressions: 0, reach: 0, followers: 0, interactions: 0, clicks: 0,
    measured: false, measuredFields: [], deliveries: emptyDeliveries()
  });
  if (fillMissingDates) {
    for (const d of enumerateDatesInclusive(dateFrom, dateTo)) {
      // A filled day is unmeasured until a stored observation of a selected channel lands on it.
      byDate.set(d, emptyDay(d));
    }
  }

  let latestFollowers = 0;
  let followersAsOf: string | null = null;
  let followersAccounts = 0;
  const deltaEvidence: {account:string; dates:string[]}[] = [];
  let followersDeltaAccounts = 0;
  let webVisitorsLatestDay: { date: string; visitors: number } | null = null;
  // Carried-forward audience stock per account: observations (date ascending) and the last day the
  // account still had an audience for this brand.
  const stocks: Array<{ obs: Array<{ date: string; value: number }>; endedDate: string | null }> = [];
  let followersDelta = 0;
  let followersObserved = false;
  let followersDeltaAvailable = false;
  let hasSocialChannels = false;
  let socialReach = 0;
  let socialInteractions = 0;
  let socialFollowers = 0;
  let socialMissingReachForInteractions = false;
  const unavailable: CanonicalBrandMetrics['unavailable'] = [];
  const accounts: MetricAccountSummary[] = [];
  const engagementMode: 'REACH' | 'FOLLOWERS' = brand.engagementRatioMode === 'FOLLOWERS' ? 'FOLLOWERS' : 'REACH';
  const newSet = (kind: EngagementSet['denominatorKind'], daily: boolean): EngagementSet => ({
    rate: null,
    numerator: 0,
    denominator: null,
    denominatorKind: kind,
    networks: [],
    coveredDays: daily ? 0 : null,
    activeDays: daily ? 0 : null,
    uncoveredInteractions: 0,
    missingInteractionDays: 0,
    excludedNetworks: [],
    excludedAccounts: [],
    reason: null
  });
  const organicSet = newSet(engagementMode === 'FOLLOWERS' ? 'followers' : 'daily reach', engagementMode === 'REACH');
  const paidSet = newSet('impressions', false);
  const webSet = newSet('pageviews', false);

  for (const net of selectedNetworks) {
    const netAccountId = brand.connections[net]?.accountId;
    const missing = unavailableFields(net, netAccountId);
    if (missing.length > 0) {
      unavailable.push({ network: net, metrics: missing, reason: analyticsImportReason(net, netAccountId) ?? '' });
    }
    const rawPts = net === 'web' ? liveWebSeries : (brandSeriesMap[net] ?? []);
    const currentKey = connectedAccountKey(brand, net);
    const accountRecords = listMetricAccounts(workspace, brand.blogId, net);
    const scopedPts = rawPts
      .filter((pt) => pt.date <= dateTo)
      .filter((pt) => !accountFilter || net === 'web' || rowAccountKey(pt, currentKey, net) === accountFilter)
      .sort((a, b) => a.date.localeCompare(b.date));
    const inWindow = scopedPts.filter((pt) => pt.date >= dateFrom);
    // Observations before the window are only read for the opening audience balance of each account.
    const openingByAccount = new Map<string, { date: string; value: number }>();
    if (net !== 'web' && !missing.includes('followers')) {
      for (const pt of scopedPts) {
        if (pt.date >= dateFrom) break;
        if (hasObservedFollowers(pt)) {
          openingByAccount.set(rowAccountKey(pt, currentKey, net), { date: pt.date, value: pt.followers });
        }
      }
    }

    // One series per provider account. Within an account, same-date snapshots are deduplicated by
    // keeping the latest entry. Values flagged invalid (pre-audit lifetime/rolling/estimated totals
    // stamped on a date) are not measurements of that day and never enter a sum.
    const perAccount = new Map<string, Map<string, CleanPoint>>();
    const unit = deliveryUnit(net);
    for (const pt of inWindow) {
      const key = rowAccountKey(pt, currentKey, net);
      if (!perAccount.has(key)) perAccount.set(key, new Map());
      perAccount.get(key)!.set(pt.date, cleanPoint(pt, missing));
    }

    const cleanChannelPts: CleanPoint[] = [];
    let chanLatestFollowers = 0;
    const followersByAccount = new Map<string, number>();
    // An account with a known opening balance but no row inside the window still has an audience.
    for (const accountKey of openingByAccount.keys()) {
      if (!perAccount.has(accountKey)) perAccount.set(accountKey, new Map());
    }
    for (const [accountKey, byAccountDate] of perAccount) {
      const accountPts = Array.from(byAccountDate.values()).sort((a, b) => a.date.localeCompare(b.date));
      cleanChannelPts.push(...accountPts);
      const record = accountRecords.find((a) => a.accountId === accountKey);
      // A connection without a provider account id keeps its rows unkeyed; they are still its own.
      const isCurrent =
        net === 'web' ||
        (Boolean(brand.connections[net]?.connected) && accountKey === (currentKey ?? UNATTRIBUTED_ACCOUNT));
      const opening = openingByAccount.get(accountKey) ?? null;
      if (net !== 'web' && accountPts.length > 0) {
        accounts.push({
          network: net,
          accountId: accountKey,
          handle:
            record?.handle ?? (isCurrent ? (brand.connections[net]?.accountHandle ?? null) : null),
          current: isCurrent,
          ambiguous: accountKey === UNATTRIBUTED_ACCOUNT && !isCurrent,
          firstDate: accountPts[0].date,
          lastDate: accountPts[accountPts.length - 1].date,
          series: accountPts
        });
      }

      if (net === 'web') {
        // Daily unique visitors are a count of one day. They are neither an audience stock nor
        // something to subtract between days (10 visitors then 2 is not a loss of 8 followers).
        const lastDay = accountPts[accountPts.length - 1];
        if (lastDay && fieldMeasured(lastDay, 'reach')) webVisitorsLatestDay = { date: lastDay.date, visitors: lastDay.reach };
        continue;
      }

      // Audience is a stock. Each account is seeded from its last known count before the window and
      // carried forward with its as-of date; only rows whose count was observed on their own date
      // are observations (a row carrying other metrics, or an unknown stored as 0, is not).
      // An account that was disconnected or replaced no longer has an audience after it ended: its
      // count is not added to the account that took its place.
      const inWindowObs = accountPts.filter(hasObservedFollowers).map((pt) => ({ date: pt.date, value: pt.followers }));
      const obs = opening ? [opening, ...inWindowObs] : inWindowObs;
      if (obs.length === 0) continue;
      const endedDate = isCurrent
        ? null
        : record?.endedAt
          ? record.endedAt.slice(0, 10)
          : obs[obs.length - 1].date > (accountPts[accountPts.length - 1]?.date ?? '')
            ? obs[obs.length - 1].date
            : accountPts[accountPts.length - 1].date;
      stocks.push({ obs, endedDate });
      if (endedDate !== null && endedDate < dateTo) continue;
      const last = obs[obs.length - 1];
      followersByAccount.set(accountKey, last.value);
      chanLatestFollowers += last.value;
      latestFollowers += last.value;
      followersObserved = true;
      followersAccounts += 1;
      if (followersAsOf === null || last.date < followersAsOf) followersAsOf = last.date;
      // Net change = last known count minus the opening balance. Without a count before the window
      // the first count inside it is the baseline; with no baseline at all the change is unknown.
      const baseline = opening ?? (inWindowObs.length > 1 ? inWindowObs[0] : null);
      if (baseline && inWindowObs.length > 0) {
        followersDelta += last.value - baseline.value;
        followersDeltaAvailable = true;
        followersDeltaAccounts += 1;
        deltaEvidence.push({account:net+'/'+accountKey,dates:inWindowObs.map(p=>p.date)});
      }
    }
    cleanChannelPts.sort((a, b) => a.date.localeCompare(b.date));
    if (unit === primaryUnit && !missing.includes('impressions') && !(separatePaid && isPaidNetwork(net))) {
      const expectedKey = accountFilter ?? currentKey ?? (net === 'web' ? '' : UNATTRIBUTED_ACCOUNT);
      if (!perAccount.get(expectedKey)?.size && (currentKey || accountFilter || !perAccount.size)) {
        impressionsByAccountDay[`${net}::${expectedKey}`] = {};
      }
      const days: Record<string, number> = {};
      for (const [accountKey, byAccountDate] of perAccount) {
        const acctDays: Record<string, number> = {};
        for (const pt of byAccountDate.values()) {
          if (!fieldMeasured(pt, 'impressions')) continue;
          days[pt.date] = (days[pt.date] ?? 0) + pt.impressions;
          acctDays[pt.date] = (acctDays[pt.date] ?? 0) + pt.impressions;
        }
        if (byAccountDate.size > 0) {
          impressionsByAccountDay[`${net}::${accountKey}`] = acctDays;
        }
      }
      impressionsByNetworkDay[net] = days;
    }

    // Engagement inputs, by metric set. Numerator and denominator are always taken from the same
    // network, dates and coverage.
    if (net === 'web') {
      webSet.networks.push(net);
      for (const pt of cleanChannelPts) {
        if (!fieldMeasured(pt, 'interactions') || !fieldMeasured(pt, 'impressions')) {
          webSet.uncoveredInteractions += pt.interactions;
          continue;
        }
        webSet.numerator += pt.interactions;
        webSet.denominator = (webSet.denominator ?? 0) + pt.impressions;
      }
    } else if (isPaidNetwork(net)) {
      if (importsMetric(net, 'interactions', netAccountId) && importsMetric(net, 'impressions', netAccountId)) {
        paidSet.networks.push(net);
        for (const pt of cleanChannelPts) {
          if (!fieldMeasured(pt, 'interactions') || !fieldMeasured(pt, 'impressions')) {
            paidSet.uncoveredInteractions += pt.interactions;
            continue;
          }
          paidSet.numerator += pt.interactions;
          paidSet.denominator = (paidSet.denominator ?? 0) + pt.impressions;
        }
      }
    } else if (importsMetric(net, 'interactions', netAccountId)) {
      organicSet.networks.push(net);
      if (engagementMode === 'REACH') {
        // Both fields must be observed on the same account-day, including explicit zero interactions.
        for (const pt of cleanChannelPts) {
          if (!fieldMeasured(pt, 'interactions')) {
            if (fieldMeasured(pt, 'reach')) {
              organicSet.missingInteractionDays += 1;
              organicSet.activeDays = (organicSet.activeDays ?? 0) + 1;
            }
            continue;
          }
          if (pt.reach > 0) {
            organicSet.numerator += pt.interactions;
            organicSet.denominator = (organicSet.denominator ?? 0) + pt.reach;
            organicSet.coveredDays = (organicSet.coveredDays ?? 0) + 1;
            organicSet.activeDays = (organicSet.activeDays ?? 0) + 1;
          } else if (pt.interactions > 0) {
            organicSet.uncoveredInteractions += pt.interactions;
            organicSet.activeDays = (organicSet.activeDays ?? 0) + 1;
          }
        }
      } else {
        let included = false;
        for (const [key, rows] of perAccount) {
          const observed = [...rows.values()].filter((pt) => fieldMeasured(pt, 'interactions'));
          if (!observed.length) continue;
          const interactions = observed.reduce((sum, pt) => sum + pt.interactions, 0);
          const followers = followersByAccount.get(key);
          if (followers && (!currentKey || !followersByAccount.has(currentKey) || key === currentKey)) {
            included = true;
            organicSet.numerator += interactions;
            organicSet.denominator = (organicSet.denominator ?? 0) + followers;
          } else {
            organicSet.uncoveredInteractions += interactions;
            organicSet.excludedAccounts.push({ network: net, accountId: key });
          }
        }
        if (!included && organicSet.excludedAccounts.some((a) => a.network === net)) {
          organicSet.excludedNetworks.push(net);
        }
      }
    }

    let chanReach = 0;
    let chanInteractions = 0;
    if (separatePaid && isPaidNetwork(net)) {
      for (const pt of cleanChannelPts) {
        for (const field of pt.measuredFields) {
          paid[field] = (paid[field] ?? 0) + pt[field];
        }
      }
      continue;
    }
    for (const pt of cleanChannelPts) {
      chanReach += pt.reach;
      chanInteractions += pt.interactions;
      const day = byDate.get(pt.date) ?? emptyDay(pt.date);
      if (fieldMeasured(pt, 'impressions')) {
        deliveryTotals[unit] = (deliveryTotals[unit] ?? 0) + pt.impressions;
        day.deliveries[unit] = (day.deliveries[unit] ?? 0) + pt.impressions;
      }
      for (const field of pt.measuredFields) {
        if (field === 'impressions' && unit !== primaryUnit) continue;
        day[field] += pt[field];
        if (!day.measuredFields.includes(field)) day.measuredFields.push(field);
      }
      if (pt.measuredFields.length || pt.followersObserved) day.measured = true;
      if (net === 'web') {
        if (fieldMeasured(pt, 'reach')) day.visitors = pt.reach;
        if (pt.webSource) day.webSource = pt.webSource;
        if (pt.reachUnavailable) day.reachUnavailable = true;
      }
      byDate.set(pt.date, day);
    }

    if (
      net !== 'web' &&
      (importsMetric(net, 'interactions', netAccountId) ||
        importsMetric(net, 'reach', netAccountId) ||
        importsMetric(net, 'followers', netAccountId))
    ) {
      hasSocialChannels = true;
      socialReach += chanReach;
      socialInteractions += chanInteractions;
      socialFollowers += chanLatestFollowers;
      if (chanInteractions > 0 && chanReach === 0) {
        socialMissingReachForInteractions = true;
      }
    }
  }

  const series = Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
  // The chart, the CSV and the PDF all receive this one stock series: for every reported date, the
  // sum of each account's last known count as of that date. A date on which no account has a known
  // count is unknown (followersObserved false, followersAsOf null), not an audience of zero.
  for (const pt of series) {
    let total = 0;
    let asOf: string | null = null;
    for (const stock of stocks) {
      if (stock.endedDate !== null && pt.date > stock.endedDate) continue;
      let known: { date: string; value: number } | null = null;
      for (const o of stock.obs) {
        if (o.date > pt.date) break;
        known = o;
      }
      if (!known) continue;
      total += known.value;
      if (asOf === null || known.date < asOf) asOf = known.date;
    }
    pt.followers = total;
    pt.followersObserved = asOf !== null;
    pt.followersAsOf = asOf;
  }
  const impressions = series.reduce((sum, pt) => sum + pt.impressions, 0);
  const reach = series.reduce((sum, pt) => sum + pt.reach, 0);
  const interactions = series.reduce((sum, pt) => sum + pt.interactions, 0);
  const clicks = series.reduce((sum, pt) => sum + pt.clicks, 0);

  // Period reach cannot be shifted, prorated or transferred between accounts.
  let providerPeriodReach: CanonicalBrandMetrics['providerPeriodReach'] = null;
  if (network !== 'brandSummary' && selectedNetworks.length === 1) {
    const net = selectedNetworks[0];
    const snap = workspace.metricSnapshots?.[String(brand.blogId)]?.[net];
    const account = connectedAccountKey(brand, net);
    const calendar = describeDayConvention(brand, [net]).providerDays[0]?.timeZone;
    if (snap && account && calendar && (!accountFilter || accountFilter === account)
        && accounts.every(a => a.accountId === account)) {
      const bounds = calendar === META_REPORTING_TIME_ZONE
        ? resolveLocalDayBounds(dateFrom, dateTo, calendar)
        : null;
      const cand = [snap.totals?.period_reach_28d, snap.totals?.period_reach_30d].find(t =>
        t?.accountId === account && t.calendar === calendar && t.since === dateFrom && t.until === dateTo
        && (!bounds || (t.intervalStart === bounds.sinceIso && t.intervalEnd === bounds.untilExclusiveIso))
        && t.kind === 'range_total' && Number.isFinite(t.value) && t.value >= 0);
      if (cand) providerPeriodReach = {
        value: cand.value, basis: 'provider_period_unique', since: dateFrom, until: dateTo, metric: cand.metric, network: net
      };
    }
  }

  return {
    connected: true,
    deliveryUnit: primaryUnit,
    deliveryTotals,
    connectedNetworks,
    hasLiveWeb,
    dateFrom,
    dateTo,
    series,
    impressions,
    reach,
    interactions,
    clicks,
    latestFollowers,
    followersAsOf,
    followersDelta,
    followersObserved,
    followersDeltaAvailable,
    followersAccounts,
    followersDeltaAccounts, deltaEvidence,
    engagement: {
      mode: engagementMode,
      organicSocial:
        organicSet.networks.length > 0
          ? finishEngagement(
              organicSet,
              engagementMode === 'REACH'
                ? 'Reach was not returned for every day with interactions; those days are left out'
                : 'No follower count is known for every channel with interactions; those channels are left out'
            )
          : null,
      paid: paidSet.networks.length > 0 ? finishEngagement(paidSet, 'No paid impressions were reported') : null,
      web: webSet.networks.length > 0 ? finishEngagement(webSet, 'No pageviews were recorded') : null
    },
    reachBasis: providerPeriodReach ? 'provider_period_unique' : 'daily_sum',
    providerPeriodReach,
    webUniqueVisitors,
    paid: paidNetworks.length > 0 ? paid : null,
    webVisitorsLatestDay,
    hasSocialChannels,
    socialReach,
    socialInteractions,
    socialFollowers,
    socialMissingReachForInteractions,
    postsPublished,
    deliveriesPublished,
    publications,
    unavailable,
    accounts,
    historicalNetworks: historicalNetworks.filter((net) => selectedNetworks.includes(net)),
    dayConvention: describeDayConvention(brand, selectedNetworks),
    webCoverage: liveWeb.coverage,
    impressionsByNetworkDay,
    webDays: liveWebSeries,
    impressionsByAccountDay
  };
}

export interface PeriodComparison {
  metric: DeliveryUnit;
  /**
   * full = each expected account-day was measured in both periods;
   * subset = only part of the period is measured in both, and only that part is compared;
   * unavailable = nothing comparable (no account-day measured in both, or a zero baseline).
   */
  basis: 'full' | 'subset' | 'unavailable';
  /** Percentage change over the compared account-days; null when unavailable. */
  changePct: number | null;
  /** Sums over the compared account-days only (equal to the period totals when basis is full). */
  currentValue: number;
  previousValue: number;
  /** Account-days measured in both periods / account-days measured in at least one of them. */
  comparedChannelDays: number;
  observedChannelDays: number;
  expectedAccountDays: number;
  comparedAccountDays: number;
  observedAccountDays: number;
  /** Distinct day offsets with at least one compared account, out of the period length. */
  comparedDays: number;
  periodDays: number;
  /** Account-days measured only now / only before: what makes the two periods unequal. */
  currentOnlyChannelDays: number;
  previousOnlyChannelDays: number;
  currentOnlyAccountDays: number;
  previousOnlyAccountDays: number;
  channels: number;
  accounts: number;
}

/**
 * Compares two periods of equal length like for like. Day N of the current period is paired with
 * day N of the previous one, per provider account (never pairing two different accounts on the
 * same channel), and a pair counts only when both sides were measured. Works on rows already loaded
 * for the two periods (no additional query).
 */
export function comparePeriodsLikeForLike(
  current: Pick<CanonicalBrandMetrics, 'dateFrom' | 'impressionsByNetworkDay'> &
    Partial<Pick<CanonicalBrandMetrics, 'impressionsByAccountDay' | 'deliveryUnit'>>,
  previous: Pick<CanonicalBrandMetrics, 'dateFrom' | 'impressionsByNetworkDay'> &
    Partial<Pick<CanonicalBrandMetrics, 'impressionsByAccountDay' | 'deliveryUnit'>>,
  periodDays: number
): PeriodComparison {
  const useAccountKeys = Boolean(current.impressionsByAccountDay || previous.impressionsByAccountDay);
  const curMap = useAccountKeys ? (current.impressionsByAccountDay ?? {}) : current.impressionsByNetworkDay;
  const prevMap = useAccountKeys ? (previous.impressionsByAccountDay ?? {}) : previous.impressionsByNetworkDay;
  return {
    metric: current.deliveryUnit ?? 'impressions',
    ...compareAccountDays(curMap, prevMap, current.dateFrom, previous.dateFrom, periodDays)
  };
}

export function compareAccountDays(
  curMap: Record<string, Record<string, number>>,
  prevMap: Record<string, Record<string, number>>,
  currentStart: string,
  previousStart: string,
  periodDays: number
) {
  const keys = new Set([...Object.keys(curMap), ...Object.keys(prevMap)]);
  let currentValue = 0;
  let previousValue = 0;
  let compared = 0;
  let observed = 0;
  let currentOnly = 0;
  let previousOnly = 0;
  const accounts = keys.size;
  const observedChannels = new Set<string>();
  const comparedOffsets = new Set<number>();
  for (const key of keys) {
    const cur = curMap[key] ?? {};
    const prev = prevMap[key] ?? {};
    observedChannels.add(key.split('::')[0]);
    for (let offset = 0; offset < periodDays; offset += 1) {
      const c = cur[shiftIsoDate(currentStart, offset)];
      const p = prev[shiftIsoDate(previousStart, offset)];
      if (c === undefined && p === undefined) continue;
      observed += 1;
      if (c !== undefined && p !== undefined) {
        compared += 1;
        comparedOffsets.add(offset);
        currentValue += c;
        previousValue += p;
      } else if (c !== undefined) {
        currentOnly += 1;
      } else {
        previousOnly += 1;
      }
    }
  }
  const comparable = compared > 0 && previousValue > 0;
  const expectedAccountDays = periodDays * accounts;
  const basis: PeriodComparison['basis'] =
    !comparable ? 'unavailable' : compared === expectedAccountDays ? 'full' : 'subset';
  return {
    basis,
    expectedAccountDays,
    changePct: comparable ? ((currentValue - previousValue) / previousValue) * 100 : null,
    currentValue,
    previousValue,
    comparedChannelDays: compared,
    observedChannelDays: observed,
    comparedAccountDays: compared,
    observedAccountDays: observed,
    comparedDays: comparedOffsets.size,
    periodDays,
    currentOnlyChannelDays: currentOnly,
    previousOnlyChannelDays: previousOnly,
    currentOnlyAccountDays: currentOnly,
    previousOnlyAccountDays: previousOnly,
    channels: observedChannels.size,
    accounts
  };
}

/** A daily row as the API returns it: metric values are null on a day nothing was measured. */
export type PresentedDailyPoint = Omit<DailyMetricPoint, 'impressions' | 'reach' | 'interactions' | 'clicks' | 'measured' | 'visitors'> & {
  visitors?: number | null;
  impressions: number | null;
  reach: number | null;
  interactions: number | null;
  clicks: number | null;
  measured: boolean;
};

/**
 * Every day of the interval, with `measured` stated per day. A day without any stored observation
 * carries null metrics (unknown), never a zero that would read as "nothing happened".
 */
export function presentDailySeries(series: DailyMetricPoint[]): PresentedDailyPoint[] {
  return series.map((pt) => ({
    ...pt,
    measured: pt.measured !== false,
    visitors: pt.reachUnavailable ? null : pt.visitors,
    impressions: fieldMeasured(pt, 'impressions') ? pt.impressions : null,
    reach: fieldMeasured(pt, 'reach') ? pt.reach : null,
    interactions: fieldMeasured(pt, 'interactions') ? pt.interactions : null,
    clicks: fieldMeasured(pt, 'clicks') ? pt.clicks : null
  }));
}

/** How many days of the interval have at least one stored observation. */
export function summarizeDayCoverage(series: DailyMetricPoint[]): { days: number; measuredDays: number; unmeasuredDays: number } {
  const unmeasuredDays = series.filter((pt) => pt.measured === false).length;
  return { days: series.length, measuredDays: series.length - unmeasuredDays, unmeasuredDays };
}
