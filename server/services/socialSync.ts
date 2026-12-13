import { requestPublicHttps, readBoundedBody } from '../security/publicHttps.js';
import {
  applyStoredPostInsights,
  continuePostInventory,
  metaPagingCursor,
  normalizeObservedPostRows,
  storedPostsAwaitingInsights
} from './postInventory.js';
import { META_REPORTING_TIME_ZONE, localDateOf, providerDayClosedBy, resolveLocalDayBounds, shiftIsoDate } from './reportingDay.js';
import { beginMetricAccount, connectedAccountKey } from './metricAccounts.js';
import { fetchWithTimeout, sanitizePublicHttpsUrl } from '../security/authGuard.js';
import { randomToken } from '../security/crypto.js';
import {
  discoverGoogleAdsCustomer,
  discoverGoogleBusinessLocation,
  discoverLinkedInOrganization,
  ensureFreshOAuthCredential,
  getMetaCurrencyOffset,
  metaGraphUrl,
  normalizeGoogleAdsCustomerId,
  resolveGoogleAdsDeveloperToken,
  resolveGoogleAdsLoginCustomerId,
  resolveInstagramGraphContext,
  resolveLinkedInApiVersion,
  resolveProviderCredentials,
  resolveTikTokAdsCredentials,
  returnedNumber,
  runGoogleAdsSearchStream,
  upsertDailyPoint,
  upsertTopPosts,
  type ChannelSyncSummary,
  type WebsiteVerificationResult
} from './socialTransport.js';
import { buildPostRow, findStoredPost, pickInsightTargets } from './postMetrics.js';
import {
  describeCoverage,
  getNetworkSnapshot,
  invalidateBackfilledFollowers,
  invalidateLegacyDailyFields,
  observeCounters,
  partialNote,
  recordCoverage,
  recordMetricTotal,
  recordSyncStatus,
  relabelPeriodEndRows
} from './metricSnapshots.js';
import { analyticsImportReason, hasNoAnalyticsImport } from './metricCoverage.js';
import type {
  AudienceDemographicBucket,
  BeeloftDatabase,
  Brand,
  EdgeEnv,
  EvolutionPostRow,
  NetworkKey,
  OAuthCredentialRow,
  PlatformRepository
} from '../types.js';

/** Purchase action types in order of preference; they overlap, so only one is ever used. */
const META_PURCHASE_ACTION_TYPES = ['omni_purchase', 'purchase', 'offsite_conversion.fb_pixel_purchase'];

function trimDayMap<T>(record: Record<string, T>, maxDays = 90): void {
  const keys = Object.keys(record).sort();
  if (keys.length <= maxDays) return;
  for (const stale of keys.slice(0, keys.length - maxDays)) delete record[stale];
}

/** A rolling total needs a dated provider boundary. The fetch time cannot establish one. */
function metaPeriodReach(
  period: { value?: unknown; end_time?: string } | undefined,
  metric: string,
  accountId: string | undefined,
  observedAt: string
) {
  const value = returnedNumber(period?.value);
  if (!accountId || value === undefined || !period?.end_time) return null;
  const until = providerDayClosedBy(period.end_time);
  if (!until) return null;
  const since = shiftIsoDate(until, -27);
  const bounds = resolveLocalDayBounds(since, until, META_REPORTING_TIME_ZONE);
  if (Date.parse(period.end_time) !== Date.parse(bounds.untilExclusiveIso)) return null;
  return {
    metric: `insights.${metric} (period=days_28)`,
    value,
    unit: 'unique accounts',
    kind: 'range_total' as const,
    since,
    until,
    accountId,
    calendar: META_REPORTING_TIME_ZONE,
    intervalStart: bounds.sinceIso,
    intervalEnd: bounds.untilExclusiveIso,
    observedAt
  };
}

function toDemographicBuckets(entries: Array<[string, number]>, limit = 12): AudienceDemographicBucket[] {
  const positive = entries
    .map(([label, value]) => [label.trim(), Number(value)] as [string, number])
    .filter(([label, value]) => Boolean(label) && Number.isFinite(value) && value > 0)
    .sort((a, b) => b[1] - a[1]);
  const total = positive.reduce((s, [, v]) => s + v, 0);
  if (total <= 0) return [];
  const head = positive.slice(0, limit);
  const rest = positive.slice(limit).reduce((s, [, v]) => s + v, 0);
  const out = head.map(([label, value]) => ({
    label,
    value: Math.round(value),
    pct: Number(((value / total) * 100).toFixed(2))
  }));
  if (rest > 0) {
    out.push({
      label: 'Others',
      value: Math.round(rest),
      pct: Number(((rest / total) * 100).toFixed(2))
    });
  }
  return out;
}

function ensureAccountAudience(
  snap: ReturnType<typeof getNetworkSnapshot>,
  accountId: string | undefined
): NonNullable<ReturnType<typeof getNetworkSnapshot>['audience']> {
  if (snap.audience?.accountId && accountId && snap.audience.accountId !== accountId) {
    snap.audience = { accountId };
  } else {
    snap.audience ??= {};
    if (accountId) snap.audience.accountId = accountId;
  }
  return snap.audience;
}

function sanitizeAllowedPagingNextUrl(rawUrl: string | undefined | null, allowedHosts: readonly string[]): string | null {
  const candidate = rawUrl?.trim();
  if (!candidate) return null;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.toLowerCase();
    if (!allowedHosts.includes(host)) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export async function syncSingleChannel(params: {
  repo: PlatformRepository;
  env?: EdgeEnv;
  workspace: BeeloftDatabase;
  brand: Brand;
  network: NetworkKey;
  cred: OAuthCredentialRow;
  skipHistoricalBackfill?: boolean;
  rebackfill?: boolean;
}): Promise<string | null> {
  const { workspace, brand, network } = params;
  const currentAccountId = connectedAccountKey(brand, network);
  const cred = await ensureFreshOAuthCredential({
    repo: params.repo,
    env: params.env,
    cred: params.cred
  });
  // The sync day (follower observations, counter deltas) is a calendar day in the brand's timezone.
  const today = localDateOf(Date.now(), brand.timezone);
  const nowIso = new Date().toISOString();
  // Measurements the provider did not return in this run. They are never written as zero: the daily
  // patch only carries returned fields, so earlier successful values stay in place.
  const unavailable: string[] = [];
  const count = (value: number | undefined, noun: string) =>
    value === undefined ? `${noun} unavailable` : `${value.toLocaleString()} ${noun}`;
  const persistObservedPosts = async (rows: EvolutionPostRow[]): Promise<void> => {
    if (rows.length === 0) return;
    upsertTopPosts(workspace, rows);
    await params.repo.upsertPostInventory(cred.userId, normalizeObservedPostRows(brand, network, rows));
  };

  try {
    if (network === 'instagram' && (cred.accessToken.startsWith('igdirect:') || cred.accountId)) {
      const { rawToken, graphBase, targetNode } = resolveInstagramGraphContext(cred, params.env);

      const profRes = await fetchWithTimeout(
        `${graphBase}/${targetNode}?fields=followers_count,username,follows_count&access_token=${encodeURIComponent(rawToken)}`
      );
      let followers: number | undefined;
      let igFollowing: number | undefined;
      if (profRes.ok) {
        const pj = (await profRes.json()) as { followers_count?: number; username?: string; follows_count?: number };
        followers = returnedNumber(pj.followers_count);
        igFollowing = returnedNumber(pj.follows_count);
        if (pj.username) brand.connections.instagram.accountHandle = `@${pj.username}`;
      } else {
        return null;
      }
      if (followers === undefined) unavailable.push('followers');
      invalidateBackfilledFollowers(workspace, brand.blogId, 'instagram', today, nowIso);

      // Real 28-day daily insights (Meta Graph API v22+ / v25.0: reach time_series + views total_value)
      const untilSec = Math.floor(Date.now() / 1000);
      const pacificToday = localDateOf(Date.now(), META_REPORTING_TIME_ZONE);
      const boundary = (daysAgo: number) => {
        const date = shiftIsoDate(pacificToday, -daysAgo);
        return Date.parse(resolveLocalDayBounds(date, date, META_REPORTING_TIME_ZONE).sinceIso) / 1000;
      };
      const sinceSec = boundary(28);
      const endSec = boundary(0);
      // Reach is a dated time series (one provider bucket per day). Views are only available as a
      // total_value for a requested interval, so the 28-day total is kept as an explicitly named
      // range snapshot and daily views are fetched as a separate total_value for each exact provider
      // day. No daily value is ever derived by spreading a range total across days.
      invalidateLegacyDailyFields(workspace, brand.blogId, 'instagram', ['impressions', 'interactions'], nowIso);
      const igSnap = getNetworkSnapshot(workspace, brand.blogId, 'instagram');
      // A daily insight is the provider's own (Pacific) day and is stored under the day it covers,
      // not under the UTC date of its period end. Rows stored the old way move once.
      relabelPeriodEndRows(
        workspace,
        brand.blogId,
        'instagram',
        Object.entries(igSnap.totals).some(([key, total]) => (key.startsWith('day:') || key.startsWith('interactions:')) && total.metric.includes('total_interactions'))
          ? ['reach', 'impressions', 'interactions']
          : ['reach', 'impressions'],
        META_REPORTING_TIME_ZONE,
        nowIso,
        { renameDayTotals: true }
      );
      const reachBuckets = new Map<string, { reach: number }>();

      const [reachRes, viewsRes, periodReachRes] = await Promise.all([
        fetchWithTimeout(
          `${graphBase}/${targetNode}/insights?metric=reach&period=day&metric_type=time_series&since=${sinceSec}&until=${endSec}&access_token=${encodeURIComponent(rawToken)}`
        ).catch(() => null),
        fetchWithTimeout(
          `${graphBase}/${targetNode}/insights?metric=views&period=day&metric_type=total_value&since=${sinceSec}&until=${endSec}&access_token=${encodeURIComponent(rawToken)}`
        ).catch(() => null),
        fetchWithTimeout(
          `${graphBase}/${targetNode}/insights?metric=reach&period=days_28&metric_type=total_value&access_token=${encodeURIComponent(rawToken)}`
        ).catch(() => null)
      ]);

      if (reachRes?.ok) {
        const rj = (await reachRes.json().catch(() => ({}))) as {
          data?: Array<{
            name: string;
            values?: Array<{ value: number; end_time: string }>;
          }>;
        };
        for (const metric of rj.data ?? []) {
          if (metric.name !== 'reach' || !Array.isArray(metric.values)) continue;
          for (const v of metric.values) {
            const endMs = Date.parse(v.end_time || '');
            if (!Number.isFinite(endMs)) continue;
            const reach = returnedNumber(v.value);
            if (reach === undefined) continue;
            const providerDay = providerDayClosedBy(v.end_time);
            if (!providerDay) continue;
            if (providerDay < pacificToday) reachBuckets.set(providerDay, { reach });
          }
        }
      } else {
        unavailable.push('reach');
      }

      if (viewsRes?.ok) {
        const vj = (await viewsRes.json().catch(() => ({}))) as {
          data?: Array<{ name: string; total_value?: { value?: number } }>;
        };
        const total = (vj.data ?? []).find((m) => m.name === 'views')?.total_value?.value;
        if (typeof total === 'number' && Number.isFinite(total)) {
          recordMetricTotal(igSnap, 'views_28d', {
            metric: 'insights.views (total_value)',
            value: total,
            unit: 'views',
            kind: 'range_total',
            intervalStart: new Date(sinceSec * 1000).toISOString(),
            intervalEnd: new Date(endSec * 1000).toISOString(),
            observedAt: nowIso
          });
        }
      } else {
        unavailable.push('views (28-day total)');
      }

      if (periodReachRes?.ok) {
        const prj = (await periodReachRes.json().catch(() => ({}))) as {
          data?: Array<{
            name: string;
            total_value?: { value?: number; end_time?: string };
            values?: Array<{ value?: number; end_time?: string }>;
          }>;
        };
        const prMetric = (prj.data ?? []).find((m) => m.name === 'reach');
        const period = prMetric?.values?.at(-1) ?? prMetric?.total_value;
        const total = metaPeriodReach(period, 'reach', currentAccountId, nowIso);
        if (total) recordMetricTotal(igSnap, 'period_reach_28d', total);
      }

      // The profile count is an observation of today only; it is never copied onto the reach days.
      for (const [d, bucket] of reachBuckets.entries()) {
        upsertDailyPoint(workspace, brand.blogId, 'instagram', d, { reach: bucket.reach });
      }

      // One-time historical reach backfill for days 29..84 (2 extra 28-day Meta windows, cached 7 days).
      // Deferred during multi-channel sync invocations to stay strictly inside Cloudflare Workers' 50-subrequest limit.
      const reachBackfillAgeMs = igSnap.totals['reach_backfill_84d']
        ? Date.now() - Date.parse(igSnap.totals['reach_backfill_84d'].observedAt)
        : Infinity;
      if (
        !params.skipHistoricalBackfill &&
        reachRes?.ok &&
        (!Number.isFinite(reachBackfillAgeMs) || reachBackfillAgeMs > 7 * 86400 * 1000)
      ) {
        const olderWindows: Array<[number, number]> = [
          [boundary(56), sinceSec],
          [boundary(84), boundary(56)]
        ];
        const olderReachResponses = await Promise.all(
          olderWindows.map(([wSince, wUntil]) =>
            fetchWithTimeout(
              `${graphBase}/${targetNode}/insights?metric=reach&period=day&metric_type=time_series&since=${wSince}&until=${wUntil}&access_token=${encodeURIComponent(rawToken)}`
            ).catch(() => null)
          )
        );
        let backfilledDays = 0;
        for (const olderRes of olderReachResponses) {
          if (!olderRes?.ok) continue;
          const orj = (await olderRes.json().catch(() => ({}))) as {
            data?: Array<{ name: string; values?: Array<{ value: number; end_time: string }> }>;
          };
          for (const metric of orj.data ?? []) {
            if (metric.name !== 'reach' || !Array.isArray(metric.values)) continue;
            for (const v of metric.values) {
              const reach = returnedNumber(v.value);
              const providerDay = v.end_time ? providerDayClosedBy(v.end_time) : null;
              if (!providerDay || providerDay >= pacificToday || reach === undefined || reachBuckets.has(providerDay)) continue;
              upsertDailyPoint(workspace, brand.blogId, 'instagram', providerDay, { reach });
              backfilledDays += 1;
            }
          }
        }
        recordMetricTotal(igSnap, 'reach_backfill_84d', {
          metric: 'insights.reach (historical backfill 84d)',
          value: backfilledDays,
          unit: 'days',
          kind: 'range_total',
          intervalStart: new Date((boundary(84)) * 1000).toISOString(),
          intervalEnd: new Date(sinceSec * 1000).toISOString(),
          observedAt: nowIso
        });
      }

      // Refresh the two most recent completed days for corrections. Rotate partial
      // attempts behind untouched days so one missing field cannot starve the backfill.
      const IG_DAY_TOTAL_BUDGET = 6;
      const ledger = igSnap.totals;
      const dailyAccountId = currentAccountId ?? (cred.accountId?.trim() || undefined);
      const accountTotal = (key: string) =>
        dailyAccountId && ledger[key]?.accountId === dailyAccountId ? ledger[key] : undefined;
      const views = (d: string) => accountTotal(`day:${d}`);
      const interactions = (d: string) => accountTotal(`interactions:${d}`) ??
        (views(d)?.metric.includes('total_interactions') ? views(d) : undefined);
      const recent = [shiftIsoDate(pacificToday, -1), shiftIsoDate(pacificToday, -2)];
      const candidates = [...new Set([...recent, ...reachBuckets.keys(),
        ...(igSnap.instagramDaily?.pendingViews ?? []), ...(igSnap.instagramDaily?.pendingInteractions ?? [])])]
        .filter(d => d >= shiftIsoDate(pacificToday, -28) && d < pacificToday).sort().reverse();
      const missing = (d: string) => !views(d) || !interactions(d);
      const backlog = candidates.filter(d => !recent.includes(d) && missing(d))
        .sort((a,b) => (igSnap.instagramDaily?.attempts?.[a] ?? '').localeCompare(igSnap.instagramDaily?.attempts?.[b] ?? ''));
      const pendingDays = [...recent, ...backlog].slice(0, IG_DAY_TOTAL_BUDGET);
      let dayMetricList = 'views,total_interactions';
      const fetchDayTotal = async (d: string) => {
        const bounds = resolveLocalDayBounds(d, d, META_REPORTING_TIME_ZONE);
        const range = `since=${Date.parse(bounds.sinceIso) / 1000}&until=${Date.parse(bounds.untilExclusiveIso) / 1000}`;
        const call = (metrics: string) =>
          fetchWithTimeout(
            `${graphBase}/${targetNode}/insights?metric=${metrics}&period=day&metric_type=total_value&${range}&access_token=${encodeURIComponent(rawToken)}`
          ).catch(() => null);
        const requested = dayMetricList;
        let res = await call(requested);
        if (res && !res.ok && requested !== 'views') {
          // Some accounts/API versions reject the combination; views alone is always permitted.
          dayMetricList = 'views';
          res = await call('views');
        }
        if (!res?.ok) return null;
        const dj = (await res.json().catch(() => ({}))) as {
          data?: Array<{ name: string; total_value?: { value?: number } }>;
        };
        const pick = (name: string) => {
          const value = (dj.data ?? []).find((m) => m.name === name)?.total_value?.value;
          return returnedNumber(value) ?? null;
        };
        return { d, bounds, views: pick('views'), interactions: pick('total_interactions') };
      };
      // The first day settles which metric list the account accepts; the rest run in parallel.
      const dayResults = pendingDays.length > 0 ? [await fetchDayTotal(pendingDays[0])] : [];
      dayResults.push(...(await Promise.all(pendingDays.slice(1).map(fetchDayTotal))));
      let daysMeasured = 0;
      if (dayResults.some((row) => !row || row.views === null)) unavailable.push('daily views');
      if (dayResults.some(row => !row || row.interactions === null)) unavailable.push('daily interactions');
      for (const row of dayResults) {
        if (!row || (row.views === null && row.interactions === null)) continue;
        upsertDailyPoint(workspace, brand.blogId, 'instagram', row.d, {
          impressions: row.views ?? undefined, interactions: row.interactions ?? undefined
        });
        const interval = {
          kind: 'range_total' as const, intervalStart: row.bounds.sinceIso, intervalEnd: row.bounds.untilExclusiveIso,
          accountId: dailyAccountId, observedAt: nowIso
        };
        if (row.interactions !== null) recordMetricTotal(igSnap, `interactions:${row.d}`, {
          ...interval, metric: 'insights.total_interactions', value: row.interactions, unit: 'interactions'
        });
        if (row.views !== null) recordMetricTotal(igSnap, `day:${row.d}`, {
          ...interval, metric: interactions(row.d) ? 'insights.views,total_interactions (total_value)' : 'insights.views (total_value)',
          value: row.views, unit: 'views'
        });
        daysMeasured += 1;
      }
      for (const prefix of ['day:', 'interactions:']) {
        const keys = Object.keys(ledger).filter(k => k.startsWith(prefix)).sort();
        for (const stale of keys.slice(0, -90)) delete ledger[stale];
      }
      const daysPending = candidates.filter(missing).length;
      const attempts = Object.fromEntries(candidates.filter(missing).map(d =>
        [d, pendingDays.includes(d) ? nowIso : igSnap.instagramDaily?.attempts?.[d] ?? '']));
      igSnap.instagramDaily = { pendingViews: candidates.filter(d => !views(d)),
        pendingInteractions: candidates.filter(d => !interactions(d)), pendingDays: daysPending, attempts };
      recordCoverage(
        igSnap,
        'dated_provider_report',
        null,
        { objectsObserved: candidates.length, objectsCovered: candidates.length - daysPending },
        nowIso
      );

      // Real recent media posts (with media_product_type, thumbnails, permalinks, Reels watch time & Stories)
      const igAudience = ensureAccountAudience(igSnap, currentAccountId);
      if (igFollowing !== undefined) {
        igAudience.followingCount = igFollowing;
        igAudience.followingObservedAt = nowIso;
      }
      let postCount = 0;
      const IG_RECENT_MEDIA_LIMIT = 15;
      const igDaily: { followers?: number; interactions?: number } = {};
      if (followers !== undefined) igDaily.followers = followers;
      let igInteractionNote = 'interactions unavailable';
      const igMediaUrl = `${graphBase}/${targetNode}/media?fields=id,caption,media_type,media_product_type,thumbnail_url,media_url,permalink,timestamp,like_count,comments_count&limit=15&access_token=${encodeURIComponent(rawToken)}`;
      const mediaRes = await fetchWithTimeout(igMediaUrl);
      if (mediaRes.ok) {
        type IgMediaItem = {
          id: string;
          caption?: string;
          media_type?: string;
          media_product_type?: string;
          thumbnail_url?: string;
          media_url?: string;
          permalink?: string;
          timestamp?: string;
          like_count?: number;
          comments_count?: number;
        };
        type IgMediaPage = {
          data?: IgMediaItem[];
          paging?: { next?: string; cursors?: { after?: string } };
        };
        const mj = (await mediaRes.json()) as IgMediaPage;
        const igReadings: Array<{ id: string; values: { interactions: number } }> = [];
        // The newest page feeds the counter readings below. Older pages are read in bounded steps
        // across syncs (cursor + oldest-covered instant in the snapshot) so ranking is not limited
        // to the 15 newest posts.
        const igFirstPage = mj.data ?? [];
        const igFirstPageIds = new Set(igFirstPage.map((m) => m.id));
        const igTablePosts = await params.repo.listPostInventory(brand.blogId, { network: 'instagram', limit: 1500 });
        const igMediaBackfillUrl = igMediaUrl.replace('&limit=15&', '&limit=50&');
        const igOlder = await continuePostInventory({
          workspace,
          blogId: brand.blogId,
          network: 'instagram',
          nowIso,
          firstPage: { items: igFirstPage, next: metaPagingCursor(mj.paging) },
          fetchPage: async (cursor) => {
            const res = await fetchWithTimeout(`${igMediaBackfillUrl}&${cursor}`);
            if (!res.ok) return null;
            const page = (await res.json()) as IgMediaPage;
            return { items: page.data ?? [], next: metaPagingCursor(page.paging) };
          },
          timeOf: (m) => m.timestamp,
          idOf: (m) => m.id,
          extraPosts: igTablePosts,
          forceRestart: Boolean(params.rebackfill),
          ...(params.rebackfill ? { maxBackfillPages: 6 } : {})
        });
        const mediaItems = [...igFirstPage, ...igOlder].map((m) => ({ ...m, rowId: `ext-ig-${m.id}` }));
        const IG_MEDIA_INSIGHT_SOURCE = 'instagram:/{media-id}/insights';
        const IG_MEDIA_INSIGHT_BUDGET = 8;
        const igTableById = new Map(igTablePosts.map((r) => [r.id, r]));
        const igStoredOnly = storedPostsAwaitingInsights(
          workspace,
          brand.blogId,
          'instagram',
          new Set(mediaItems.map((m) => m.id)),
          IG_MEDIA_INSIGHT_SOURCE,
          nowIso,
          'ext-ig-',
          igTablePosts
        );
        const insightTargets = pickInsightTargets(
          [...mediaItems, ...igStoredOnly],
          (rowId) => findStoredPost(workspace, brand.blogId, 'instagram', rowId) ?? igTableById.get(rowId),
          IG_MEDIA_INSIGHT_SOURCE,
          IG_MEDIA_INSIGHT_BUDGET
        );
        type IgMediaInsightValues = {
          reach: number | null;
          views: number | null;
          saved: number | null;
          shares: number | null;
          avgWatchTimeSec: number | null;
          totalWatchTimeSec: number | null;
        };
        const mediaInsights = new Map<string, IgMediaInsightValues>();
        await Promise.all(
          [...mediaItems, ...igStoredOnly]
            .filter((m) => insightTargets.has(m.rowId))
            .map(async (m) => {
              const isReel =
                'media_product_type' in m &&
                String(m.media_product_type || '').toUpperCase() === 'REELS';
              const call = (metrics: string) =>
                fetchWithTimeout(
                  `${graphBase}/${encodeURIComponent(m.id)}/insights?metric=${metrics}&access_token=${encodeURIComponent(rawToken)}`
                ).catch(() => null);
              let res = await call(
                isReel
                  ? 'reach,views,saved,shares,ig_reels_avg_watch_time,ig_reels_video_view_total_time'
                  : 'reach,views,saved,shares'
              );
              if (res && !res.ok) res = await call('reach,views');
              if (res && !res.ok) res = await call('reach');
              if (!res?.ok) return;
              const ij = (await res.json().catch(() => ({}))) as {
                data?: Array<{ name: string; values?: Array<{ value?: number }>; total_value?: { value?: number } }>;
              };
              const pick = (name: string) => {
                const metric = (ij.data ?? []).find((x) => x.name === name);
                const value = metric?.values?.[0]?.value ?? metric?.total_value?.value;
                return typeof value === 'number' && Number.isFinite(value) ? value : null;
              };
              const avgMs = pick('ig_reels_avg_watch_time');
              const totalMs = pick('ig_reels_video_view_total_time');
              mediaInsights.set(m.rowId, {
                reach: pick('reach'),
                views: pick('views'),
                saved: pick('saved'),
                shares: pick('shares'),
                avgWatchTimeSec: avgMs !== null ? Number((avgMs / 1000).toFixed(2)) : null,
                totalWatchTimeSec: totalMs !== null ? Number((totalMs / 1000).toFixed(2)) : null
              });
            })
        );
        const posts: EvolutionPostRow[] = mediaItems.map((m) => {
          const likes = Number(m.like_count || 0);
          const comments = Number(m.comments_count || 0);
          const fresh = mediaInsights.get(m.rowId);
          const prev = findStoredPost(workspace, brand.blogId, 'instagram', m.rowId) ?? igTableById.get(m.rowId);
          const carried = !fresh && prev?.metricsSource === IG_MEDIA_INSIGHT_SOURCE ? prev : null;
          const saved = fresh ? fresh.saved : (carried?.saved ?? null);
          const shares = fresh ? fresh.shares : (carried?.shares ?? null);
          const baseInter = likes + comments;
          const inter = baseInter + (saved ?? 0) + (shares ?? 0);
          if (igFirstPageIds.has(m.id)) igReadings.push({ id: `media:${m.id}`, values: { interactions: baseInter } });
          const prodType = String(m.media_product_type || '').toUpperCase();
          const rawType = String(m.media_type || '').toUpperCase();
          const contentKind: 'post' | 'reel' | 'story' =
            prodType === 'REELS' ? 'reel' : prodType === 'STORY' ? 'story' : 'post';
          const formatLabel =
            contentKind === 'reel'
              ? 'Reel'
              : rawType === 'CAROUSEL_ALBUM'
                ? 'Carousel'
                : rawType === 'VIDEO'
                  ? 'Video'
                  : rawType === 'IMAGE'
                    ? 'Image'
                    : m.media_type || 'Post';
          const interactionKinds = [
            'likes',
            'comments',
            ...(saved !== null ? ['saved'] : []),
            ...(shares !== null ? ['shares'] : [])
          ];
          return buildPostRow(
            {
              id: m.rowId,
              blogId: brand.blogId,
              network: 'instagram',
              title: (m.caption || (contentKind === 'reel' ? 'Instagram reel' : 'Instagram post')).slice(0, 140),
              publishedAt: (m.timestamp || nowIso).slice(0, 10),
              publishedTime: m.timestamp,
              format: formatLabel
            },
            {
              contentKind,
              thumbnailUrl: m.thumbnail_url || m.media_url || prev?.thumbnailUrl || null,
              permalink: m.permalink || prev?.permalink || null,
              reach: fresh ? fresh.reach : (carried?.reach ?? null),
              impressions: fresh ? fresh.views : (carried?.impressions ?? null),
              impressionsUnit: 'views',
              clicks: null,
              interactions: inter,
              likes,
              comments,
              saved,
              shares,
              avgWatchTimeSec: fresh ? fresh.avgWatchTimeSec : (carried?.avgWatchTimeSec ?? null),
              totalWatchTimeSec: fresh ? fresh.totalWatchTimeSec : (carried?.totalWatchTimeSec ?? null),
              interactionKinds,
              followersAtSync: followers ?? null,
              source: fresh || carried ? IG_MEDIA_INSIGHT_SOURCE : 'instagram:/media (public counts only)',
              observedAt: fresh ? nowIso : (carried?.observedAt ?? nowIso)
            }
          );
        });
        postCount = igFirstPage.length;
        await persistObservedPosts(posts);
        const igInsightUpdates: EvolutionPostRow[] = [];
        for (const stored of igStoredOnly) {
          const fresh = mediaInsights.get(stored.rowId);
          if (!fresh) continue;
          const updated = applyStoredPostInsights(
            workspace,
            brand.blogId,
            'instagram',
            stored.id,
            {
              reach: fresh.reach,
              impressions: fresh.views,
              impressionsUnit: fresh.views === null ? null : 'views',
              ...(fresh.saved !== null ? { saved: fresh.saved } : {}),
              ...(fresh.shares !== null ? { shares: fresh.shares } : {}),
              ...(fresh.avgWatchTimeSec !== null ? { avgWatchTimeSec: fresh.avgWatchTimeSec } : {}),
              ...(fresh.totalWatchTimeSec !== null ? { totalWatchTimeSec: fresh.totalWatchTimeSec } : {})
            },
            IG_MEDIA_INSIGHT_SOURCE,
            nowIso,
            igTablePosts
          );
          if (updated) igInsightUpdates.push(updated);
        }
        if (igInsightUpdates.length > 0) {
          await params.repo.upsertPostInventory(cred.userId, igInsightUpdates);
        }
        // Best-effort Instagram Stories capture (persisted permanently into D1 post_inventory before 24h expiry).
        const storiesRes = await fetchWithTimeout(
          `${graphBase}/${targetNode}/stories?fields=id,caption,media_type,thumbnail_url,media_url,permalink,timestamp&limit=50&access_token=${encodeURIComponent(rawToken)}`
        ).catch(() => null);
        if (storiesRes?.ok) {
          const sj = (await storiesRes.json().catch(() => ({}))) as {
            data?: Array<{
              id: string;
              caption?: string;
              media_type?: string;
              thumbnail_url?: string;
              media_url?: string;
              permalink?: string;
              timestamp?: string;
            }>;
          };
          const activeStories = sj.data ?? [];
          if (activeStories.length > 0) {
            const IG_STORY_INSIGHT_SOURCE = 'instagram:/stories/insights';
            const IG_STORY_INSIGHT_BUDGET = 12;
            const storyInsightMap = new Map<
              string,
              {
                reach: number | null;
                views: number | null;
                replies: number | null;
                tapsBack: number | null;
                tapsForward: number | null;
                exits: number | null;
              }
            >();
            // Prioritize active stories that have not had insights measured yet, then refresh oldest observations.
            const prioritizedStories = [...activeStories].sort((a, b) => {
              const prevA = findStoredPost(workspace, brand.blogId, 'instagram', `ext-ig-${a.id}`) ?? igTableById.get(`ext-ig-${a.id}`);
              const prevB = findStoredPost(workspace, brand.blogId, 'instagram', `ext-ig-${b.id}`) ?? igTableById.get(`ext-ig-${b.id}`);
              const measuredA = prevA?.metricsSource === IG_STORY_INSIGHT_SOURCE ? 1 : 0;
              const measuredB = prevB?.metricsSource === IG_STORY_INSIGHT_SOURCE ? 1 : 0;
              if (measuredA !== measuredB) return measuredA - measuredB;
              return String(prevA?.observedAt || '').localeCompare(String(prevB?.observedAt || ''));
            });
            await Promise.all(
              prioritizedStories.slice(0, IG_STORY_INSIGHT_BUDGET).map(async (st) => {
                const callSt = (metrics: string) =>
                  fetchWithTimeout(
                    `${graphBase}/${encodeURIComponent(st.id)}/insights?metric=${metrics}&access_token=${encodeURIComponent(rawToken)}`
                  ).catch(() => null);
                let sRes = await callSt('reach,views,replies,taps_back,taps_forward,exits');
                if (sRes && !sRes.ok) sRes = await callSt('reach,replies,taps_back,taps_forward,exits');
                if (!sRes?.ok) return;
                const sJson = (await sRes.json().catch(() => ({}))) as {
                  data?: Array<{ name: string; values?: Array<{ value?: number }>; total_value?: { value?: number } }>;
                };
                const pickSt = (name: string) => {
                  const metric = (sJson.data ?? []).find((x) => x.name === name);
                  const val = metric?.values?.[0]?.value ?? metric?.total_value?.value;
                  return typeof val === 'number' && Number.isFinite(val) ? val : null;
                };
                storyInsightMap.set(st.id, {
                  reach: pickSt('reach'),
                  views: pickSt('views'),
                  replies: pickSt('replies'),
                  tapsBack: pickSt('taps_back'),
                  tapsForward: pickSt('taps_forward'),
                  exits: pickSt('exits')
                });
              })
            );
            const storyRows: EvolutionPostRow[] = activeStories.map((st) => {
              const rowId = `ext-ig-${st.id}`;
              const si = storyInsightMap.get(st.id);
              const prevSt = findStoredPost(workspace, brand.blogId, 'instagram', rowId) ?? igTableById.get(rowId);
              const carriedSt = !si && prevSt?.metricsSource === IG_STORY_INSIGHT_SOURCE ? prevSt : null;
              const repliesVal = si ? si.replies : (carriedSt?.replies ?? null);
              return buildPostRow(
                {
                  id: rowId,
                  blogId: brand.blogId,
                  network: 'instagram',
                  title: (st.caption || `Instagram Story (${st.media_type || 'Media'})`).slice(0, 140),
                  publishedAt: (st.timestamp || nowIso).slice(0, 10),
                  publishedTime: st.timestamp,
                  format: 'Story'
                },
                {
                  contentKind: 'story',
                  thumbnailUrl: st.thumbnail_url || st.media_url || prevSt?.thumbnailUrl || null,
                  permalink: st.permalink || prevSt?.permalink || null,
                  reach: si ? si.reach : (carriedSt?.reach ?? null),
                  impressions: si ? si.views : (carriedSt?.impressions ?? null),
                  impressionsUnit: 'views',
                  clicks: null,
                  interactions: repliesVal,
                  replies: repliesVal,
                  tapsBack: si ? si.tapsBack : (carriedSt?.tapsBack ?? null),
                  tapsForward: si ? si.tapsForward : (carriedSt?.tapsForward ?? null),
                  exits: si ? si.exits : (carriedSt?.exits ?? null),
                  interactionKinds: repliesVal !== null && repliesVal !== undefined ? ['replies'] : [],
                  followersAtSync: followers ?? null,
                  source: si || carriedSt ? IG_STORY_INSIGHT_SOURCE : 'instagram:/stories',
                  observedAt: si ? nowIso : (carriedSt?.observedAt ?? nowIso)
                }
              );
            });
            await persistObservedPosts(storyRows);
          }
        }
        // Best-effort audience balance, profile activity & follower demographics (never fails core sync).
        // `follower_count` (period=day) returns true daily acquired followers for the past 28-30 days;
        // `follows_and_unfollows` (total_value) is scoped to today's calendar day so a multi-day sum is never
        // misattributed onto today.
        const [dailyFollowerCountRes, followBalRes, profActRes, demoAgeGenderRes, demoCountryRes, demoCityRes] =
          await Promise.all([
            fetchWithTimeout(
              `${graphBase}/${targetNode}/insights?metric=follower_count&period=day&since=${sinceSec}&until=${endSec}&access_token=${encodeURIComponent(rawToken)}`
            ).catch(() => null),
            untilSec <= endSec ? null : fetchWithTimeout(
              `${graphBase}/${targetNode}/insights?metric=follows_and_unfollows&period=day&metric_type=total_value&breakdown=follow_type&since=${endSec}&until=${untilSec}&access_token=${encodeURIComponent(rawToken)}`
            ).catch(() => null),
            fetchWithTimeout(
              `${graphBase}/${targetNode}/insights?metric=profile_views,website_clicks&period=day&since=${sinceSec}&until=${endSec}&access_token=${encodeURIComponent(rawToken)}`
            ).catch(() => null),
            fetchWithTimeout(
              `${graphBase}/${targetNode}/insights?metric=follower_demographics&period=lifetime&metric_type=total_value&timeframe=last_30_days&breakdown=age,gender&access_token=${encodeURIComponent(rawToken)}`
            ).catch(() => null),
            fetchWithTimeout(
              `${graphBase}/${targetNode}/insights?metric=follower_demographics&period=lifetime&metric_type=total_value&timeframe=last_30_days&breakdown=country&access_token=${encodeURIComponent(rawToken)}`
            ).catch(() => null),
            fetchWithTimeout(
              `${graphBase}/${targetNode}/insights?metric=follower_demographics&period=lifetime&metric_type=total_value&timeframe=last_30_days&breakdown=city&access_token=${encodeURIComponent(rawToken)}`
            ).catch(() => null)
          ]);
        const audience = ensureAccountAudience(igSnap, currentAccountId);
        if (dailyFollowerCountRes?.ok) {
          const fcj = (await dailyFollowerCountRes.json().catch(() => ({}))) as {
            data?: Array<{ name?: string; values?: Array<{ value?: number; end_time?: string }> }>;
          };
          audience.dailyFollowerBalance ??= {};
          for (const series of fcj.data ?? []) {
            if (series.name !== 'follower_count') continue;
            for (const v of series.values ?? []) {
              if (!v.end_time) continue;
              const d = providerDayClosedBy(v.end_time, META_REPORTING_TIME_ZONE);
              const val = returnedNumber(v.value);
              if (!d || val === undefined) continue;
              const prevBal = audience.dailyFollowerBalance[d];
              audience.dailyFollowerBalance[d] = { acquired: val, lost: prevBal?.lost ?? null };
            }
          }
          trimDayMap(audience.dailyFollowerBalance, 90);
        }
        if (followBalRes?.ok) {
          const fj = (await followBalRes.json().catch(() => ({}))) as {
            data?: Array<{
              total_value?: {
                breakdowns?: Array<{ results?: Array<{ dimension_values?: string[]; value?: number }> }>;
              };
            }>;
          };
          let acquired: number | null = null;
          let lost: number | null = null;
          for (const bd of fj.data?.[0]?.total_value?.breakdowns ?? []) {
            for (const r of bd.results ?? []) {
              const dim = (r.dimension_values ?? []).join('_').toUpperCase();
              const val = returnedNumber(r.value);
              if (val === undefined) continue;
              if (dim.includes('UNFOLLOW')) lost = (lost ?? 0) + val;
              else if (dim.includes('FOLLOW')) acquired = (acquired ?? 0) + val;
            }
          }
          if (acquired !== null || lost !== null) {
            audience.dailyFollowerBalance ??= {};
            audience.dailyFollowerBalance[pacificToday] = { acquired, lost };
            trimDayMap(audience.dailyFollowerBalance, 90);
          }
        }
        const ingestProfileActivity = async (res: Response | null): Promise<number> => {
          if (!res?.ok) return 0;
          const pj = (await res.json().catch(() => ({}))) as {
            data?: Array<{ name?: string; values?: Array<{ value?: number; end_time?: string }> }>;
          };
          audience.dailyProfileActivity ??= {};
          let written = 0;
          for (const series of pj.data ?? []) {
            for (const v of series.values ?? []) {
              if (!v.end_time) continue;
              const d = providerDayClosedBy(v.end_time, META_REPORTING_TIME_ZONE);
              const val = returnedNumber(v.value);
              if (!d || val === undefined) continue;
              const cur = audience.dailyProfileActivity[d] ?? {
                profileViews: null,
                websiteClicks: null,
                pageVisits: null
              };
              if (series.name === 'profile_views') cur.profileViews = val;
              if (series.name === 'website_clicks') cur.websiteClicks = val;
              audience.dailyProfileActivity[d] = cur;
              written += 1;
            }
          }
          return written;
        };
        if (profActRes?.ok) {
          await ingestProfileActivity(profActRes);
          const profBackfillAgeMs = igSnap.totals['profile_backfill_84d']
            ? Date.now() - Date.parse(igSnap.totals['profile_backfill_84d'].observedAt)
            : Infinity;
          if (
            !params.skipHistoricalBackfill &&
            (!Number.isFinite(profBackfillAgeMs) || profBackfillAgeMs > 7 * 86400 * 1000)
          ) {
            const olderProfResponses = await Promise.all([
              fetchWithTimeout(
                `${graphBase}/${targetNode}/insights?metric=profile_views,website_clicks&period=day&since=${boundary(56)}&until=${sinceSec}&access_token=${encodeURIComponent(rawToken)}`
              ).catch(() => null),
              fetchWithTimeout(
                `${graphBase}/${targetNode}/insights?metric=profile_views,website_clicks&period=day&since=${boundary(84)}&until=${boundary(56)}&access_token=${encodeURIComponent(rawToken)}`
              ).catch(() => null)
            ]);
            let backfilledProf = 0;
            for (const r of olderProfResponses) backfilledProf += await ingestProfileActivity(r);
            recordMetricTotal(igSnap, 'profile_backfill_84d', {
              metric: 'insights.profile_views,website_clicks (historical backfill 84d)',
              value: backfilledProf,
              unit: 'points',
              kind: 'range_total',
              intervalStart: new Date((boundary(84)) * 1000).toISOString(),
              intervalEnd: new Date(sinceSec * 1000).toISOString(),
              observedAt: nowIso
            });
          }
          if (audience.dailyProfileActivity) trimDayMap(audience.dailyProfileActivity, 90);
        }
        const parseIgBreakdown = async (res: Response | null): Promise<Array<{ dims: string[]; value: number }>> => {
          if (!res?.ok) return [];
          const j = (await res.json().catch(() => ({}))) as {
            data?: Array<{
              total_value?: {
                breakdowns?: Array<{ results?: Array<{ dimension_values?: string[]; value?: number }> }>;
              };
            }>;
          };
          const out: Array<{ dims: string[]; value: number }> = [];
          for (const bd of j.data?.[0]?.total_value?.breakdowns ?? []) {
            for (const r of bd.results ?? []) {
              const val = returnedNumber(r.value);
              if (val !== undefined && Array.isArray(r.dimension_values)) {
                out.push({ dims: r.dimension_values, value: val });
              }
            }
          }
          return out;
        };
        const [ageGenderRows, countryRows, cityRows] = await Promise.all([
          parseIgBreakdown(demoAgeGenderRes),
          parseIgBreakdown(demoCountryRes),
          parseIgBreakdown(demoCityRes)
        ]);
        if (ageGenderRows.length > 0 || countryRows.length > 0 || cityRows.length > 0) {
          const genderMap = new Map<string, number>();
          const ageMap = new Map<string, number>();
          for (const row of ageGenderRows) {
            const age = row.dims[0] || 'Unknown';
            const gRaw = (row.dims[1] || 'U').toUpperCase();
            const gLabel = gRaw === 'F' ? 'Female' : gRaw === 'M' ? 'Male' : 'Unknown';
            genderMap.set(gLabel, (genderMap.get(gLabel) ?? 0) + row.value);
            ageMap.set(age, (ageMap.get(age) ?? 0) + row.value);
          }
          const ageOrder = ['13-17', '18-24', '25-34', '35-44', '45-54', '55-64', '65+'];
          const ageTotal = Array.from(ageMap.values()).reduce((s, v) => s + v, 0);
          const ageBuckets: AudienceDemographicBucket[] = Array.from(ageMap.entries())
            .sort((a, b) => {
              const ia = ageOrder.indexOf(a[0]);
              const ib = ageOrder.indexOf(b[0]);
              return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
            })
            .map(([label, value]) => ({
              label,
              value: Math.round(value),
              pct: ageTotal > 0 ? Number(((value / ageTotal) * 100).toFixed(2)) : 0
            }));
          audience.demographics = {
            observedAt: nowIso,
            gender: toDemographicBuckets(Array.from(genderMap.entries()), 5),
            age: ageBuckets,
            countries: toDemographicBuckets(countryRows.map((r) => [r.dims[0] || 'Unknown', r.value]), 10),
            cities: toDemographicBuckets(cityRows.map((r) => [r.dims[0] || 'Unknown', r.value]), 15)
          };
        }
        // like/comment counts are lifetime totals of each post: they are kept as per-post snapshots and
        // never stamped on the sync date. Dated account insights (total_interactions per provider day,
        // written above) are the daily source; only when the account does not return them is the
        // observed day-over-day change of the recent posts used instead.
        const igDelta = observeCounters(igSnap, today, nowIso, igReadings);
        const hasDatedInteractions = Object.entries(igSnap.totals).some(
          ([key, total]) => (key.startsWith('day:') || key.startsWith('interactions:')) && total.metric.includes('total_interactions')
        );
        if (!hasDatedInteractions && typeof igDelta.delta.interactions === 'number') {
          igDaily.interactions = igDelta.delta.interactions;
        }
        igInteractionNote = hasDatedInteractions
          ? 'interactions from dated account insights'
          : `interactions: ${describeCoverage(igDelta, 'posts', IG_RECENT_MEDIA_LIMIT)}`;
      } else {
        unavailable.push('posts');
      }
      upsertDailyPoint(workspace, brand.blogId, 'instagram', today, igDaily);
      recordSyncStatus(igSnap, nowIso, unavailable);
      return `${count(followers, 'followers')}, ${postCount} posts (${daysMeasured} day totals imported, ${daysPending} pending; ${igInteractionNote})${partialNote(unavailable)}`;
    }

    if (network === 'facebook' && cred.accountId) {
      // followers_count is the Page's follower total. fan_count counts Page likes, which is a
      // different audience on Pages where Meta does not alias the two, so it is kept only as a
      // named snapshot and never used for the follower KPI.
      const profRes = await fetchWithTimeout(
        metaGraphUrl(
          `${encodeURIComponent(cred.accountId)}?fields=followers_count,fan_count,name&access_token=${encodeURIComponent(cred.accessToken)}`,
          params.env
        )
      );
      if (!profRes.ok) return null;
      const pj = (await profRes.json()) as { followers_count?: number; fan_count?: number; name?: string };
      const followers = returnedNumber(pj.followers_count);
      if (followers === undefined) unavailable.push('followers');
      invalidateBackfilledFollowers(workspace, brand.blogId, 'facebook', today, nowIso);
      const fbSnap = getNetworkSnapshot(workspace, brand.blogId, 'facebook');
      const pageLikes = returnedNumber(pj.fan_count);
      if (pageLikes !== undefined) {
        recordMetricTotal(fbSnap, 'page_likes', {
          metric: 'page.fan_count',
          value: pageLikes,
          unit: 'page likes',
          kind: 'lifetime',
          intervalStart: null,
          intervalEnd: nowIso,
          observedAt: nowIso
        });
      }

      // Page Insights (needs read_insights + pages_read_engagement on a Page token). Each metric is
      // requested on its own for an explicit interval, so one rejected or deprecated metric cannot
      // take the others down with it, and a denied request is reported instead of read as zeros.
      const FB_INSIGHT_DAYS = 28;
      const FB_INSIGHT_MAX_PAGES = 4;
      // Stored under the provider (Pacific) day each value covers; rows stored under the period-end
      // date move once.
      relabelPeriodEndRows(workspace, brand.blogId, 'facebook', ['impressions', 'reach', 'interactions'], META_REPORTING_TIME_ZONE, nowIso);
      const fbUntilSec = Math.floor(Date.now() / 1000);
      const fbSinceSec = fbUntilSec - FB_INSIGHT_DAYS * 86400;
      const fetchPageMetric = async (
        metric: string,
        windowSinceSec = fbSinceSec,
        windowUntilSec = fbUntilSec
      ): Promise<{ values: Map<string, number>; complete: boolean } | null> => {
        const values = new Map<string, number>();
        let url: string | null = metaGraphUrl(
          `${encodeURIComponent(cred.accountId!)}/insights?metric=${metric}&period=day&since=${windowSinceSec}&until=${windowUntilSec}&access_token=${encodeURIComponent(cred.accessToken)}`,
          params.env
        );
        let pages = 0;
        while (url && pages < FB_INSIGHT_MAX_PAGES) {
          const res: Response | null = await fetchWithTimeout(url).catch(() => null);
          // A failure on a later page keeps the days already read; the metric is then incomplete.
          if (!res?.ok) return pages === 0 ? null : { values, complete: false };
          const body = (await res.json().catch(() => ({}))) as {
            data?: Array<{ name: string; values?: Array<{ value?: unknown; end_time?: string }> }>;
            paging?: { next?: string };
          };
          const series = (body.data ?? []).find((m) => m.name === metric);
          // An empty data array means the metric was not returned at all (not that it measured zero).
          if (!series) return pages === 0 ? null : { values, complete: true };
          let inRange = 0;
          for (const v of series.values ?? []) {
            const endSec = Math.floor(Date.parse(v.end_time || '') / 1000);
            const value = returnedNumber(v.value);
            if (!Number.isFinite(endSec) || value === undefined) continue;
            if (endSec <= windowSinceSec || endSec > windowUntilSec + 86400) continue;
            const providerDay = providerDayClosedBy(v.end_time!);
            if (!providerDay) continue;
            values.set(providerDay, value);
            inRange += 1;
          }
          pages += 1;
          // Insights paging walks time windows: stop once a page no longer intersects the interval.
          url = inRange > 0 && body.paging?.next ? body.paging.next : null;
        }
        return { values, complete: url === null };
      };

      const [viewsMetric, engagementMetric] = await Promise.all([
        fetchPageMetric('page_media_view'),
        fetchPageMetric('page_post_engagements')
      ]);
      // Unique viewers: page_total_media_view_unique replaces the deprecated page_impressions_unique.
      // Which one an account still serves depends on its API version, so the older name is only tried
      // when the current one is rejected; the metric actually used is recorded.
      let uniqueMetricName = 'page_total_media_view_unique';
      let uniqueMetric = await fetchPageMetric(uniqueMetricName);
      if (!uniqueMetric) {
        const legacy = await fetchPageMetric('page_impressions_unique');
        if (legacy) {
          uniqueMetric = legacy;
          uniqueMetricName = 'page_impressions_unique';
        }
      }
      // Provider-deduplicated 28-day unique viewers (period=days_28).
      const fbPeriodReachRes = await fetchWithTimeout(
        metaGraphUrl(
          `${encodeURIComponent(cred.accountId)}/insights?metric=${uniqueMetricName}&period=days_28&access_token=${encodeURIComponent(cred.accessToken)}`,
          params.env
        )
      ).catch(() => null);
      if (fbPeriodReachRes?.ok) {
        const prj = (await fbPeriodReachRes.json().catch(() => ({}))) as {
          data?: Array<{ name: string; values?: Array<{ value?: unknown; end_time?: string }> }>;
        };
        const series = (prj.data ?? []).find((m) => m.name === uniqueMetricName);
        const total = metaPeriodReach(series?.values?.at(-1), uniqueMetricName, currentAccountId, nowIso);
        if (total) recordMetricTotal(fbSnap, 'period_reach_28d', total);
      }

      const fbDaily = new Map<string, { impressions?: number; reach?: number; interactions?: number }>();
      const mergeMetric = (
        result: { values: Map<string, number>; complete: boolean } | null,
        field: 'impressions' | 'reach' | 'interactions',
        label: string
      ) => {
        if (!result) {
          unavailable.push(label);
          return;
        }
        if (!result.complete) unavailable.push(`${label} (interval incomplete)`);
        for (const [d, value] of result.values.entries()) {
          const cur = fbDaily.get(d) ?? {};
          cur[field] = value;
          fbDaily.set(d, cur);
        }
      };
      mergeMetric(viewsMetric, 'impressions', 'media views');
      mergeMetric(uniqueMetric, 'reach', 'unique media viewers');
      mergeMetric(engagementMetric, 'interactions', 'post engagements');
      // One merged write per day; the profile count belongs to today only.
      if (followers !== undefined) fbDaily.set(today, { ...(fbDaily.get(today) ?? {}) });
      for (const [d, vals] of fbDaily.entries()) {
        upsertDailyPoint(workspace, brand.blogId, 'facebook', d, d === today && followers !== undefined ? { ...vals, followers } : vals);
      }
      recordCoverage(
        fbSnap,
        'dated_provider_report',
        null,
        { objectsObserved: FB_INSIGHT_DAYS, objectsCovered: Math.max(viewsMetric?.values.size ?? 0, uniqueMetric?.values.size ?? 0, engagementMetric?.values.size ?? 0) },
        nowIso
      );
      const fbInsightNote =
        `${viewsMetric ? viewsMetric.values.size : 'no'} days of media views (page_media_view), ` +
        `${uniqueMetric ? `${uniqueMetric.values.size} days of unique viewers (${uniqueMetricName})` : 'unique viewers unavailable'}, ` +
        `${engagementMetric ? engagementMetric.values.size : 'no'} days of post engagements`;
      const fbInsightsDenied = !viewsMetric && !uniqueMetric && !engagementMetric;

      // Avoid deprecated StoryAttachment.type (removed in Graph API v3.3+); progressively fall back
      // to leaner field sets if any optional field is rejected on a Page token.
      const fbPostFieldSets = [
        'id,message,created_time,shares,full_picture,permalink_url,attachments{media_type},reactions.summary(total_count).limit(0),comments.summary(total_count).limit(0)',
        'id,message,created_time,shares,full_picture,permalink_url,reactions.summary(total_count).limit(0),comments.summary(total_count).limit(0)',
        'id,message,created_time,full_picture,permalink_url'
      ];
      let activeFbFields = fbPostFieldSets[0];
      const buildFbPostsUrl = (fields: string, limit: number) =>
        metaGraphUrl(
          `${encodeURIComponent(cred.accountId!)}/posts?fields=${fields}&limit=${limit}&access_token=${encodeURIComponent(cred.accessToken)}`,
          params.env
        );
      let postsRes: Response | null = null;
      for (const fields of fbPostFieldSets) {
        activeFbFields = fields;
        const candidate = await fetchWithTimeout(buildFbPostsUrl(fields, 25)).catch(() => null);
        if (candidate?.ok) {
          postsRes = candidate;
          break;
        }
        postsRes = candidate;
      }
      if (postsRes?.ok) {
        type FbPostsPage = {
          data?: Array<{
            id: string;
            message?: string;
            created_time?: string;
            shares?: { count?: number };
            full_picture?: string;
            permalink_url?: string;
            attachments?: { data?: Array<{ media_type?: string }> };
            reactions?: { summary?: { total_count?: number } };
            comments?: { summary?: { total_count?: number } };
          }>;
          paging?: { next?: string; cursors?: { after?: string } };
        };
        const poJson = (await postsRes.json()) as FbPostsPage;
        const fbFirstPage = poJson.data ?? [];
        const fbTablePosts = await params.repo.listPostInventory(brand.blogId, { network: 'facebook', limit: 1500 });
        const fbBackfillBase = buildFbPostsUrl(activeFbFields, 50);
        const fbOlder = await continuePostInventory({
          workspace,
          blogId: brand.blogId,
          network: 'facebook',
          nowIso,
          firstPage: { items: fbFirstPage, next: metaPagingCursor(poJson.paging) },
          fetchPage: async (cursor) => {
            const res = await fetchWithTimeout(`${fbBackfillBase}&${cursor}`);
            if (!res.ok) return null;
            const page = (await res.json()) as FbPostsPage;
            return { items: page.data ?? [], next: metaPagingCursor(page.paging) };
          },
          timeOf: (p) => p.created_time,
          idOf: (p) => p.id,
          extraPosts: fbTablePosts,
          forceRestart: Boolean(params.rebackfill),
          ...(params.rebackfill ? { maxBackfillPages: 6 } : {})
        });
        const rows: EvolutionPostRow[] = [...fbFirstPage, ...fbOlder].map((p) => {
          const likes = returnedNumber(p.reactions?.summary?.total_count) ?? null;
          const comments = returnedNumber(p.comments?.summary?.total_count) ?? null;
          const shares = returnedNumber(p.shares?.count) ?? null;
          const hasReactionsOrComments = likes !== null || comments !== null;
          const inter = hasReactionsOrComments ? (likes ?? 0) + (comments ?? 0) + (shares ?? 0) : null;
          const attType = String(p.attachments?.data?.[0]?.media_type || '').toLowerCase();
          const formatLabel = attType.includes('album')
            ? 'Album'
            : attType.includes('video')
              ? 'Video'
              : attType.includes('photo') || attType.includes('image')
                ? 'Image'
                : 'Post';
          return buildPostRow(
            {
              id: `ext-fb-${p.id}`,
              blogId: brand.blogId,
              network: 'facebook',
              title: (p.message || 'Facebook Page post').slice(0, 140),
              publishedAt: (p.created_time || nowIso).slice(0, 10),
              publishedTime: p.created_time,
              format: formatLabel
            },
            {
              contentKind: 'post',
              thumbnailUrl: p.full_picture || null,
              permalink: p.permalink_url || null,
              interactions: inter,
              likes,
              comments,
              shares,
              interactionKinds: hasReactionsOrComments
                ? [...(likes !== null ? ['reactions'] : []), ...(comments !== null ? ['comments'] : []), ...(shares !== null ? ['shares'] : [])]
                : [],
              followersAtSync: followers ?? null,
              source: hasReactionsOrComments ? 'facebook:/{page-id}/posts' : 'facebook:/{page-id}/posts (no post insights)',
              observedAt: nowIso
            }
          );
        });
        await persistObservedPosts(rows);
      } else {
        unavailable.push('posts');
      }
      // Best-effort Facebook Page Reels & audience balance/demographics when insights are permitted.
      if (!fbInsightsDenied) {
        const fetchFbLifetime = (metric: string) =>
          fetchWithTimeout(
            metaGraphUrl(
              `${encodeURIComponent(cred.accountId!)}/insights?metric=${metric}&period=lifetime&access_token=${encodeURIComponent(cred.accessToken)}`,
              params.env
            )
          ).catch(() => null);
        const [
          fbReelsRes,
          fbFollowsSeries,
          fbAddsNew,
          fbRemNew,
          fbVisitsMetric,
          fbCountryNew,
          fbCityNew
        ] = await Promise.all([
          fetchWithTimeout(
            metaGraphUrl(
              `${encodeURIComponent(cred.accountId)}/video_reels?fields=id,description,created_time,length,permalink_url,thumbnails&limit=50&access_token=${encodeURIComponent(cred.accessToken)}`,
              params.env
            )
          ).catch(() => null),
          fetchPageMetric('page_follows'),
          fetchPageMetric('page_daily_follows_unique'),
          fetchPageMetric('page_daily_unfollows_unique'),
          fetchPageMetric('page_views_total'),
          fetchFbLifetime('page_follows_country'),
          fetchFbLifetime('page_follows_city')
        ]);
        const [fbAddsMetric, fbRemMetric] = await Promise.all([
          fbAddsNew ? Promise.resolve(fbAddsNew) : fetchPageMetric('page_fan_adds_unique'),
          fbRemNew ? Promise.resolve(fbRemNew) : fetchPageMetric('page_fan_removes_unique')
        ]);

        // Historical daily followers from Meta page_follows (fills blue Followers trend line across days).
        if (fbFollowsSeries) {
          for (const [d, fVal] of fbFollowsSeries.values.entries()) {
            upsertDailyPoint(workspace, brand.blogId, 'facebook', d, { followers: fVal });
          }
        }

        // Paginate Facebook Reels up to 90 days (up to 2 extra pages of 50).
        if (fbReelsRes?.ok) {
          type FbReelItem = {
            id: string;
            description?: string;
            created_time?: string;
            length?: number;
            permalink_url?: string;
            thumbnails?: { data?: Array<{ uri?: string }> };
          };
          type FbReelsPage = { data?: FbReelItem[]; paging?: { next?: string } };
          const rj = (await fbReelsRes.json().catch(() => ({}))) as FbReelsPage;
          const allReels: FbReelItem[] = [...(rj.data ?? [])];
          const ninetyDaysCutoff = new Date(Date.now() - 90 * 86400 * 1000).toISOString();
          let nextReelsUrl = rj.paging?.next ?? null;
          let reelPages = 0;
          while (nextReelsUrl && reelPages < 2) {
            const oldestReel = allReels[allReels.length - 1]?.created_time;
            if (oldestReel && oldestReel < ninetyDaysCutoff) break;
            reelPages += 1;
            const nextRes = await fetchWithTimeout(nextReelsUrl).catch(() => null);
            if (!nextRes?.ok) break;
            const nextJson = (await nextRes.json().catch(() => ({}))) as FbReelsPage;
            const batch = nextJson.data ?? [];
            if (batch.length === 0) break;
            allReels.push(...batch);
            nextReelsUrl = nextJson.paging?.next ?? null;
          }
          const reelRows = allReels.map((r) =>
            buildPostRow(
              {
                id: `ext-fb-reel-${r.id}`,
                blogId: brand.blogId,
                network: 'facebook',
                title: (r.description || 'Facebook Reel').slice(0, 140),
                publishedAt: (r.created_time || nowIso).slice(0, 10),
                publishedTime: r.created_time,
                format: 'Reel'
              },
              {
                contentKind: 'reel',
                thumbnailUrl: r.thumbnails?.data?.[0]?.uri || null,
                permalink: r.permalink_url ? (r.permalink_url.startsWith('http') ? r.permalink_url : `https://www.facebook.com${r.permalink_url}`) : null,
                durationSec: typeof r.length === 'number' && Number.isFinite(r.length) ? r.length : null,
                followersAtSync: followers ?? null,
                source: 'facebook:/{page-id}/video_reels',
                observedAt: nowIso
              }
            )
          );
          if (reelRows.length > 0) await persistObservedPosts(reelRows);
        }
        const fbAudience = ensureAccountAudience(fbSnap, currentAccountId);
        const ingestFbBalance = (
          adds: { values: Map<string, number> } | null,
          rems: { values: Map<string, number> } | null
        ) => {
          if (!adds && !rems) return;
          fbAudience.dailyFollowerBalance ??= {};
          const days = new Set([...(adds?.values.keys() ?? []), ...(rems?.values.keys() ?? [])]);
          for (const d of days) {
            fbAudience.dailyFollowerBalance[d] = {
              acquired: adds?.values.get(d) ?? fbAudience.dailyFollowerBalance[d]?.acquired ?? null,
              lost: rems?.values.get(d) ?? fbAudience.dailyFollowerBalance[d]?.lost ?? null
            };
          }
          trimDayMap(fbAudience.dailyFollowerBalance, 90);
        };
        ingestFbBalance(fbAddsMetric, fbRemMetric);
        const ingestFbVisits = (visits: { values: Map<string, number> } | null) => {
          if (!visits) return;
          fbAudience.dailyProfileActivity ??= {};
          for (const [d, v] of visits.values.entries()) {
            const cur = fbAudience.dailyProfileActivity[d] ?? {
              profileViews: null,
              websiteClicks: null,
              pageVisits: null
            };
            cur.pageVisits = v;
            fbAudience.dailyProfileActivity[d] = cur;
          }
          trimDayMap(fbAudience.dailyProfileActivity, 90);
        };
        ingestFbVisits(fbVisitsMetric);

        // One-time historical 84-day backfill (2 older 28-day windows, cached 7 days) for FB Page Insights.
        // Deferred during multi-channel sync invocations to stay strictly inside Cloudflare Workers' 50-subrequest limit.
        const fbBackfillAgeMs = fbSnap.totals['fb_backfill_84d']
          ? Date.now() - Date.parse(fbSnap.totals['fb_backfill_84d'].observedAt)
          : Infinity;
        if (
          !params.skipHistoricalBackfill &&
          (!Number.isFinite(fbBackfillAgeMs) || fbBackfillAgeMs > 7 * 86400 * 1000)
        ) {
          const olderWindows: Array<[number, number]> = [
            [fbSinceSec - 28 * 86400, fbSinceSec],
            [fbSinceSec - 56 * 86400, fbSinceSec - 28 * 86400]
          ];
          const addsName = fbAddsNew ? 'page_daily_follows_unique' : fbAddsMetric ? 'page_fan_adds_unique' : null;
          const remName = fbRemNew ? 'page_daily_unfollows_unique' : fbRemMetric ? 'page_fan_removes_unique' : null;
          let backfilledPoints = 0;
          for (const [wSince, wUntil] of olderWindows) {
            const [ov, ou, oe, ofol, oadd, orem, ovis] = await Promise.all([
              viewsMetric ? fetchPageMetric('page_media_view', wSince, wUntil) : Promise.resolve(null),
              uniqueMetric ? fetchPageMetric(uniqueMetricName, wSince, wUntil) : Promise.resolve(null),
              engagementMetric ? fetchPageMetric('page_post_engagements', wSince, wUntil) : Promise.resolve(null),
              fbFollowsSeries ? fetchPageMetric('page_follows', wSince, wUntil) : Promise.resolve(null),
              addsName ? fetchPageMetric(addsName, wSince, wUntil) : Promise.resolve(null),
              remName ? fetchPageMetric(remName, wSince, wUntil) : Promise.resolve(null),
              fbVisitsMetric ? fetchPageMetric('page_views_total', wSince, wUntil) : Promise.resolve(null)
            ]);
            const olderDaily = new Map<string, { impressions?: number; reach?: number; interactions?: number; followers?: number }>();
            const putOlder = (
              res: { values: Map<string, number> } | null,
              field: 'impressions' | 'reach' | 'interactions' | 'followers'
            ) => {
              if (!res) return;
              for (const [d, v] of res.values.entries()) {
                if (fbDaily.has(d)) continue;
                const cur = olderDaily.get(d) ?? {};
                cur[field] = v;
                olderDaily.set(d, cur);
              }
            };
            putOlder(ov, 'impressions');
            putOlder(ou, 'reach');
            putOlder(oe, 'interactions');
            putOlder(ofol, 'followers');
            for (const [d, vals] of olderDaily.entries()) {
              upsertDailyPoint(workspace, brand.blogId, 'facebook', d, vals);
              backfilledPoints += 1;
            }
            ingestFbBalance(oadd, orem);
            ingestFbVisits(ovis);
          }
          recordMetricTotal(fbSnap, 'fb_backfill_84d', {
            metric: 'facebook.insights (historical backfill 84d)',
            value: backfilledPoints,
            unit: 'days',
            kind: 'range_total',
            intervalStart: new Date((fbSinceSec - 56 * 86400) * 1000).toISOString(),
            intervalEnd: new Date(fbSinceSec * 1000).toISOString(),
            observedAt: nowIso
          });
        }

        const parseFbLifetimeMap = async (res: Response | null): Promise<Array<[string, number]>> => {
          if (!res?.ok) return [];
          const j = (await res.json().catch(() => ({}))) as {
            data?: Array<{ values?: Array<{ value?: Record<string, number> }> }>;
          };
          const vals = j.data?.[0]?.values;
          const latest = vals?.[vals.length - 1]?.value;
          if (!latest || typeof latest !== 'object') return [];
          return Object.entries(latest).map(([k, v]) => [k, Number(v)]);
        };
        let [fbCountries, fbCities] = await Promise.all([
          parseFbLifetimeMap(fbCountryNew),
          parseFbLifetimeMap(fbCityNew)
        ]);
        if (fbCountries.length === 0 || fbCities.length === 0) {
          const [fbCountryLegacy, fbCityLegacy] = await Promise.all([
            fbCountries.length === 0 ? fetchFbLifetime('page_fans_country') : Promise.resolve(null),
            fbCities.length === 0 ? fetchFbLifetime('page_fans_city') : Promise.resolve(null)
          ]);
          if (fbCountries.length === 0) fbCountries = await parseFbLifetimeMap(fbCountryLegacy);
          if (fbCities.length === 0) fbCities = await parseFbLifetimeMap(fbCityLegacy);
        }
        if (fbCountries.length > 0 || fbCities.length > 0) {
          fbAudience.demographics = {
            observedAt: nowIso,
            gender: [],
            age: [],
            countries: toDemographicBuckets(fbCountries, 10),
            cities: toDemographicBuckets(fbCities, 15)
          };
        }
      }
      recordSyncStatus(fbSnap, nowIso, unavailable);
      return fbInsightsDenied
        ? `${count(followers, 'followers')}; Page Insights were not returned (reconnect Facebook to grant read_insights, then sync again)${partialNote(unavailable)}`
        : `${count(followers, 'followers')}; ${fbInsightNote}${partialNote(unavailable)}`;
    }

    if (network === 'metaAds' && cred.accountId) {
      let accountCurrency = '';
      const accMetaRes = await fetchWithTimeout(
        metaGraphUrl(
          `${encodeURIComponent(cred.accountId)}?fields=id,name,currency&access_token=${encodeURIComponent(cred.accessToken)}`,
          params.env
        )
      ).catch(() => null);
      if (accMetaRes?.ok) {
        const accMeta = (await accMetaRes.json().catch(() => ({}))) as { currency?: string };
        if (typeof accMeta.currency === 'string' && accMeta.currency.trim()) {
          accountCurrency = accMeta.currency.trim().toUpperCase();
        }
      }

      const insRes = await fetchWithTimeout(
        metaGraphUrl(
          `${encodeURIComponent(cred.accountId)}/insights?fields=impressions,reach,clicks,spend,account_currency&time_increment=1&date_preset=last_30d&access_token=${encodeURIComponent(cred.accessToken)}`,
          params.env
        )
      );
      if (!insRes.ok) return null;
      type MetaAccountInsightsPage = {
        data?: Array<{
          date_start?: string;
          impressions?: string;
          reach?: string;
          clicks?: string;
          spend?: string;
          account_currency?: string;
        }>;
        paging?: { next?: string };
      };
      // The daily account series is paged (one row per day): every page is followed through
      // paging.next, independently of the campaign loop. Days are written as each page arrives, so a
      // failure on a later page keeps the days already read and the sync is reported as incomplete.
      const MAX_META_INSIGHT_PAGES = 10;
      const metaSnap = getNetworkSnapshot(workspace, brand.blogId, 'metaAds');
      let totalImpr = 0;
      let insightDays = 0;
      let insightPages = 0;
      let insightsComplete = false;
      let insightPage: MetaAccountInsightsPage | null = (await insRes.json().catch(() => null)) as MetaAccountInsightsPage | null;
      while (insightPage) {
        insightPages += 1;
        for (const row of insightPage.data ?? []) {
          if (!accountCurrency && row.account_currency) {
            accountCurrency = row.account_currency.trim().toUpperCase();
          }
          if (!row.date_start) continue;
          // Sparse patch: only fields the provider returned for the day (measured zero included).
          const patch: { impressions?: number; reach?: number; clicks?: number; interactions?: number } = {};
          const impr = returnedNumber(row.impressions);
          const reach = returnedNumber(row.reach);
          const clicks = returnedNumber(row.clicks);
          if (impr !== undefined) patch.impressions = impr;
          if (reach !== undefined) patch.reach = reach;
          if (clicks !== undefined) {
            patch.clicks = clicks;
            patch.interactions = clicks;
          }
          totalImpr += impr ?? 0;
          insightDays += 1;
          upsertDailyPoint(workspace, brand.blogId, 'metaAds', row.date_start.slice(0, 10), patch);
        }
        const rawNextInsightUrl = insightPage.paging?.next;
        if (!rawNextInsightUrl) {
          insightsComplete = true;
          break;
        }
        const nextInsightUrl = sanitizeAllowedPagingNextUrl(rawNextInsightUrl, ['graph.facebook.com']);
        if (!nextInsightUrl) {
          break;
        }
        if (insightPages >= MAX_META_INSIGHT_PAGES) break;
        const nextRes = await fetchWithTimeout(nextInsightUrl).catch(() => null);
        insightPage = nextRes?.ok ? ((await nextRes.json().catch(() => null)) as MetaAccountInsightsPage | null) : null;
      }
      if (!insightsComplete) unavailable.push('account daily insights (later pages)');
      // Deduplicated 30-day account-level unique reach (no time_increment=1).
      const metaPeriodReachRes = await fetchWithTimeout(
        metaGraphUrl(
          `${encodeURIComponent(cred.accountId)}/insights?fields=reach,impressions&date_preset=last_30d&access_token=${encodeURIComponent(cred.accessToken)}`,
          params.env
        )
      ).catch(() => null);
      if (metaPeriodReachRes?.ok) {
        const prj = (await metaPeriodReachRes.json().catch(() => ({}))) as {
          data?: Array<{ reach?: string; date_start?: string; date_stop?: string }>;
        };
        const firstRow = prj.data?.[0];
        const prVal = returnedNumber(firstRow?.reach);
        if (prVal !== undefined && firstRow?.date_start && firstRow?.date_stop) {
          recordMetricTotal(metaSnap, 'period_reach_30d', {
            metric: 'adaccount.insights.reach (date_preset=last_30d)',
            value: prVal,
            unit: 'unique accounts',
            kind: 'range_total',
            since: firstRow.date_start.slice(0, 10), until: firstRow.date_stop.slice(0, 10),
            accountId: currentAccountId, calendar: 'ad account timezone',
            intervalStart: `${firstRow.date_start.slice(0, 10)}T00:00:00.000Z`,
            intervalEnd: `${firstRow.date_stop.slice(0, 10)}T23:59:59.999Z`,
            observedAt: nowIso
          });
        }
      }
      recordCoverage(
        metaSnap,
        'dated_provider_report',
        null,
        { objectsObserved: insightDays, objectsCovered: insightDays },
        nowIso
      );
      const insightNote = insightsComplete
        ? `${insightDays} days, ${insightPages} page(s), complete`
        : `${insightDays} days from ${insightPages} page(s), INCOMPLETE: a later page was not returned`;

      const MAX_META_CAMPAIGN_PAGES = 10;
      // One import generation = one pass over every campaign page with one metrics window. A cursor
      // left by another day belongs to a different rolling window, so that import restarts.
      const storedCursor = brand.metaAdsSyncCursor ?? null;
      const cursorIsResumable = Boolean(
        (storedCursor?.nextUrl || storedCursor?.after) &&
          storedCursor?.generationId &&
          storedCursor.startedAt?.slice(0, 10) === nowIso.slice(0, 10)
      );
      const savedCursor = cursorIsResumable ? storedCursor : null;
      const generationId = savedCursor?.generationId ?? `metaads-${brand.blogId}-${nowIso}`;
      const generationStartedAt = savedCursor?.startedAt ?? nowIso;
      if (!cursorIsResumable) brand.metaAdsStaging = [];
      const staging = (brand.metaAdsStaging ??= []);
      const resumedFromCursor = Boolean(savedCursor?.nextUrl || savedCursor?.after);
      const campaignsSyncedPrior = resumedFromCursor ? Number(savedCursor?.syncedSoFar || 0) : 0;
      const baseCampaignsPath = `${encodeURIComponent(cred.accountId)}/campaigns?fields=id,name,status,objective,daily_budget,insights.date_preset(last_30d){impressions,clicks,spend,account_currency,actions,action_values}&limit=50&access_token=${encodeURIComponent(cred.accessToken)}`;
      let nextCampUrl: string | null = savedCursor?.nextUrl
        ? savedCursor.nextUrl
        : savedCursor?.after
          ? metaGraphUrl(`${baseCampaignsPath}&after=${encodeURIComponent(savedCursor.after)}`, params.env)
          : metaGraphUrl(baseCampaignsPath, params.env);
      let nextAfterToken: string | null = savedCursor?.after || null;
      let campaignsSynced = 0;
      let campaignPages = 0;
      let hasMoreCampaigns = false;
      let campaignsError: string | null = null;
      let unverifiedCurrencyCount = 0;

      while (nextCampUrl && campaignPages < MAX_META_CAMPAIGN_PAGES) {
        const currentPageUrl = nextCampUrl;
        const campRes = await fetchWithTimeout(currentPageUrl).catch((err) => {
          campaignsError = err instanceof Error ? err.message : 'Campaign fetch failed';
          return null;
        });
        if (!campRes) {
          nextCampUrl = currentPageUrl;
          break;
        }
        if (!campRes.ok) {
          const errBody = (await campRes.json().catch(() => ({}))) as { error?: { message?: string } };
          campaignsError = errBody.error?.message || `HTTP ${campRes.status}`;
          nextCampUrl = currentPageUrl;
          break;
        }
        const cj = (await campRes.json()) as {
          data?: Array<{
            id: string;
            name: string;
            status?: string;
            objective?: string;
            daily_budget?: string;
            insights?: {
              data?: Array<{
                impressions?: string;
                clicks?: string;
                spend?: string;
                account_currency?: string;
                date_start?: string;
                date_stop?: string;
                actions?: Array<{ action_type?: string; value?: string }>;
                action_values?: Array<{ action_type?: string; value?: string }>;
              }>;
            };
          }>;
          paging?: {
            next?: string;
            cursors?: { after?: string };
          };
        };

        for (const c of cj.data ?? []) {
          const stats = c.insights?.data?.[0];
          // Require provider-returned currency on Meta imports; never fabricate from brand settings
          // or default to USD when the provider omits currency.
          const providerCurrency = (stats?.account_currency || accountCurrency || '').trim().toUpperCase();
          const hasVerifiedCurrency = Boolean(providerCurrency);
          const currencyOffset = hasVerifiedCurrency ? getMetaCurrencyOffset(providerCurrency) : undefined;
          const spend = Number(stats?.spend || 0);
          const clicks = Number(stats?.clicks || 0);
          const impressions = Number(stats?.impressions || 0);
          const rawBudget = Number(c.daily_budget || 0);
          // Conversions = purchases, under exactly one action type. Meta reports the same purchase
          // under overlapping types (omni_purchase already contains purchase and the pixel purchase),
          // so the first available one is used for both the count and the value, never a sum.
          // No insights row or no `actions` field means purchases were not reported: unavailable.
          // An `actions` list without a purchase type is a measured zero (Meta omits zero actions).
          let conversions: number | null = null;
          let revenue: number | null = null;
          let conversionDefinition: string | undefined;
          if (stats && Array.isArray(stats.actions)) {
            const purchaseType = META_PURCHASE_ACTION_TYPES.find((t) =>
              stats.actions!.some((a) => a.action_type === t)
            );
            if (purchaseType) {
              conversions = returnedNumber(stats.actions.find((a) => a.action_type === purchaseType)?.value) ?? null;
              const valueRow = (stats.action_values ?? []).find((a) => a.action_type === purchaseType);
              // Reported in the account currency's major units, like spend (no minor-unit offset).
              revenue = returnedNumber(valueRow?.value) ?? null;
              conversionDefinition = `${purchaseType} (provider default attribution window, last 30 days)`;
            } else {
              conversions = 0;
              revenue = 0;
              conversionDefinition = 'purchases (none reported, last 30 days)';
            }
          }
          // Scope campaign identity strictly to (blogId, platform, externalId) so two brands sharing
          // one Meta Ad Account never overwrite or steal each other's imported campaign rows.
          const scopedId = `meta-${brand.blogId}-${c.id}`;
          const idx = workspace.adCampaigns.findIndex(
            (a) =>
              a.blogId === brand.blogId &&
              a.platform === 'metaAds' &&
              (a.externalId === c.id || a.id === scopedId || a.id === `meta-${c.id}`)
          );
          const existing = idx >= 0 ? workspace.adCampaigns[idx] : undefined;
          let dailyBudget = existing?.dailyBudget ?? 0;
          if (hasVerifiedCurrency && currencyOffset) {
            dailyBudget =
              currencyOffset === 1
                ? Math.round(rawBudget)
                : Number((rawBudget / currencyOffset).toFixed(2));
          } else {
            unverifiedCurrencyCount += 1;
          }
          const record = {
            id: existing ? existing.id : scopedId,
            externalId: c.id,
            source: 'imported' as const,
            providerManageUrl: 'https://adsmanager.facebook.com/adsmanager/manage/campaigns',
            ...(hasVerifiedCurrency
              ? { currency: providerCurrency, currencyOffset }
              : existing?.currency
                ? { currency: existing.currency, currencyOffset: existing.currencyOffset }
                : {}),
            blogId: brand.blogId,
            platform: 'metaAds' as const,
            name: c.name,
            objective: c.objective || 'AWARENESS',
            status: (c.status === 'ACTIVE' ? 'ACTIVE' : 'PAUSED') as 'ACTIVE' | 'PAUSED',
            dailyBudget,
            spend,
            impressions,
            clicks,
            conversions,
            revenue,
            ...(conversionDefinition ? { conversionDefinition } : {}),
            // The interval these figures cover, as returned by the provider with the insights row.
            metricsWindow: {
              since: stats?.date_start ?? null,
              until: stats?.date_stop ?? null,
              preset: 'last_30d' as const
            },
            metricsAsOf: nowIso,
            importGeneration: generationId
          };
          if (existing && existing.importGeneration !== generationId) {
            // Already published by an earlier import: keep those figures intact until every page
            // of this import has been read, so one view never mixes two windows.
            const staged = { ...existing, ...record };
            const stagedIdx = staging.findIndex((r) => r.id === staged.id);
            if (stagedIdx >= 0) staging[stagedIdx] = staged;
            else staging.push(staged);
          } else if (idx >= 0) {
            workspace.adCampaigns[idx] = { ...existing, ...record };
          } else {
            workspace.adCampaigns.unshift(record);
          }
          campaignsSynced += 1;
        }

        campaignPages += 1;
        const nextUrlCandidate = sanitizeAllowedPagingNextUrl(cj.paging?.next, ['graph.facebook.com']);
        const nextAfterCursor = cj.paging?.cursors?.after?.trim() || null;
        if (nextUrlCandidate) {
          nextCampUrl = nextUrlCandidate;
          nextAfterToken = nextAfterCursor;
        } else if (nextAfterCursor && (cj.data?.length ?? 0) > 0) {
          nextCampUrl = metaGraphUrl(
            `${baseCampaignsPath}&after=${encodeURIComponent(nextAfterCursor)}`,
            params.env
          );
          nextAfterToken = nextAfterCursor;
        } else {
          nextCampUrl = null;
          nextAfterToken = null;
        }
        if (nextCampUrl && campaignPages >= MAX_META_CAMPAIGN_PAGES) {
          hasMoreCampaigns = true;
        }
      }

      const totalSyncedAcrossBatches = campaignsSyncedPrior + campaignsSynced;
      const currencyNote =
        unverifiedCurrencyCount > 0
          ? `, ${unverifiedCurrencyCount} with unverified account currency`
          : '';

      recordSyncStatus(metaSnap, nowIso, [
        ...unavailable,
        ...(campaignsError ? ['campaigns'] : hasMoreCampaigns && nextCampUrl ? ['campaigns (more pages remaining)'] : [])
      ]);
      if (campaignsError) {
        brand.metaAdsSyncCursor = nextCampUrl
          ? {
              nextUrl: nextCampUrl,
              after: nextAfterToken ?? undefined,
              syncedSoFar: totalSyncedAcrossBatches,
              updatedAt: nowIso,
              generationId,
              startedAt: generationStartedAt
            }
          : null;
        return `${totalImpr.toLocaleString()} ad impressions (30d: ${insightNote}), ${campaignsSynced} campaigns synced (partial: campaign sync failed with ${campaignsError}${currencyNote})`;
      }
      if (hasMoreCampaigns && nextCampUrl) {
        brand.metaAdsSyncCursor = {
          nextUrl: nextCampUrl,
          after: nextAfterToken ?? undefined,
          syncedSoFar: totalSyncedAcrossBatches,
          updatedAt: nowIso,
          generationId,
          startedAt: generationStartedAt
        };
        return `${totalImpr.toLocaleString()} ad impressions (30d: ${insightNote}), ${campaignsSynced} campaigns synced (${totalSyncedAcrossBatches} total; partial: more pages remaining${currencyNote})`;
      }
      // Every page was read: publish the generation in one step.
      for (const staged of staging) {
        const at = workspace.adCampaigns.findIndex((a) => a.id === staged.id);
        if (at >= 0) workspace.adCampaigns[at] = staged;
        else workspace.adCampaigns.unshift(staged);
      }
      brand.metaAdsStaging = [];
      const generationRows = workspace.adCampaigns.filter(
        (a) => a.blogId === brand.blogId && a.platform === 'metaAds' && a.importGeneration === generationId
      );

      // Import per-campaign daily insights (level=campaign&time_increment=1) so selectable Advertising
      // date windows (7d, 14d, custom) match Evolution instead of reusing the 30-day total (#124).
      type MetaCampaignDailyPage = {
        data?: Array<{
          campaign_id?: string;
          date_start?: string;
          impressions?: string;
          clicks?: string;
          spend?: string;
          account_currency?: string;
          actions?: Array<{ action_type?: string; value?: string }>;
          action_values?: Array<{ action_type?: string; value?: string }>;
        }>;
        paging?: { next?: string };
      };
      const dailyByCampaign = new Map<string, Map<string, {
        date: string;
        spend: number;
        impressions: number;
        clicks: number;
        conversions: number | null;
        revenue: number | null;
      }>>();
      let campDailyUrl: string | null = metaGraphUrl(
        `${encodeURIComponent(cred.accountId)}/insights?level=campaign&fields=campaign_id,date_start,impressions,clicks,spend,actions,action_values,account_currency&time_increment=1&date_preset=last_30d&limit=500&access_token=${encodeURIComponent(cred.accessToken)}`,
        params.env
      );
      let campDailyPages = 0;
      let campDailySucceeded = false;
      while (campDailyUrl && campDailyPages < 4) {
        const cdRes = await fetchWithTimeout(campDailyUrl).catch(() => null);
        if (!cdRes?.ok) break;
        const cdJson = (await cdRes.json().catch(() => null)) as MetaCampaignDailyPage | null;
        if (!cdJson || !Array.isArray(cdJson.data)) break;
        campDailySucceeded = true;
        for (const row of cdJson.data) {
          const cid = row.campaign_id?.trim();
          const day = row.date_start?.slice(0, 10);
          if (!cid || !day) continue;
          let dConv: number | null = null;
          let dRev: number | null = null;
          if (Array.isArray(row.actions)) {
            const pType = META_PURCHASE_ACTION_TYPES.find((t) => row.actions!.some((a) => a.action_type === t));
            if (pType) {
              dConv = returnedNumber(row.actions.find((a) => a.action_type === pType)?.value) ?? null;
              dRev = returnedNumber((row.action_values ?? []).find((a) => a.action_type === pType)?.value) ?? null;
            } else {
              dConv = 0;
              dRev = 0;
            }
          }
          let byDay = dailyByCampaign.get(cid);
          if (!byDay) {
            byDay = new Map();
            dailyByCampaign.set(cid, byDay);
          }
          byDay.set(day, {
            date: day,
            spend: Number(row.spend || 0),
            impressions: Number(row.impressions || 0),
            clicks: Number(row.clicks || 0),
            conversions: dConv,
            revenue: dRev
          });
        }
        campDailyPages += 1;
        campDailyUrl = sanitizeAllowedPagingNextUrl(cdJson.paging?.next, ['graph.facebook.com']);
      }
      if (campDailySucceeded && dailyByCampaign.size > 0) {
        for (const r of generationRows) {
          if (!r.externalId) continue;
          const freshDays = dailyByCampaign.get(r.externalId);
          const merged = new Map((r.dailyMetrics ?? []).map((pt) => [pt.date, pt]));
          if (freshDays) {
            for (const [d, pt] of freshDays) merged.set(d, pt);
          }
          r.dailyMetrics = Array.from(merged.values())
            .sort((a, b) => a.date.localeCompare(b.date))
            .slice(-90);
        }
      }
      const windowKeys = new Set(
        generationRows
          .filter((r) => r.metricsWindow?.since && r.metricsWindow?.until)
          .map((r) => `${r.metricsWindow!.since}|${r.metricsWindow!.until}`)
      );
      const [onlyWindow] = windowKeys.size === 1 ? [...windowKeys] : [];
      const [genSince, genUntil] = onlyWindow ? onlyWindow.split('|') : [null, null];
      // A campaign without delivery has no insights row and so no dates of its own: it was read
      // by the same request, so it shares the generation's window when that window is unambiguous.
      if (onlyWindow) {
        for (const r of generationRows) {
          if (!r.metricsWindow?.since || !r.metricsWindow?.until) {
            r.metricsWindow = { since: genSince, until: genUntil, preset: 'last_30d' };
          }
        }
      }
      brand.metaAdsImport = {
        generationId,
        completedAt: nowIso,
        since: genSince,
        until: genUntil,
        preset: 'last_30d',
        campaigns: generationRows.length
      };
      brand.metaAdsSyncCursor = null;
      return `${totalImpr.toLocaleString()} ad impressions (30d: ${insightNote}), ${totalSyncedAcrossBatches} campaigns synced${currencyNote}`;
    }

    if (network === 'googleAds') {
      const gadsSnap = getNetworkSnapshot(workspace, brand.blogId, 'googleAds');
      const devToken = resolveGoogleAdsDeveloperToken(params.env);
      if (!devToken) {
        recordSyncStatus(gadsSnap, nowIso, ['impressions', 'clicks', 'interactions', 'campaigns']);
        return 'Google Ads analytics unavailable (configure GOOGLE_ADS_DEVELOPER_TOKEN in Cloudflare secrets, then sync again)';
      }

      let customerId = normalizeGoogleAdsCustomerId(cred.accountId);
      let loginCustomerId =
        normalizeGoogleAdsCustomerId(brand.googleAdsLoginCustomerId) ||
        resolveGoogleAdsLoginCustomerId(params.env);
      let accountCurrency = '';

      if (!customerId) {
        const discovered = await discoverGoogleAdsCustomer({
          accessToken: cred.accessToken,
          developerToken: devToken,
          preferredLoginCustomerId: loginCustomerId,
          env: params.env
        });
        if (!discovered) {
          recordSyncStatus(gadsSnap, nowIso, ['impressions', 'clicks', 'interactions', 'campaigns']);
          return 'Google Ads connected without an active client ad account (link a non-manager customer account or set GOOGLE_ADS_LOGIN_CUSTOMER_ID, then sync again)';
        }
        customerId = discovered.customerId;
        accountCurrency = discovered.currencyCode;
        if (discovered.loginCustomerId) {
          loginCustomerId = discovered.loginCustomerId;
          brand.googleAdsLoginCustomerId = discovered.loginCustomerId;
        }
        const nextHandle = discovered.descriptiveName || `Google Ads ${customerId}`;
        cred.accountId = customerId;
        cred.accountHandle = nextHandle;
        cred.updatedAt = nowIso;
        await params.repo.saveOAuthCredential(cred);
        beginMetricAccount(workspace, brand, 'googleAds', customerId, nextHandle, nowIso);
        brand.connections.googleAds.accountId = customerId;
        brand.connections.googleAds.accountHandle = nextHandle;
      }

      const untilDate = today;
      const sinceDate = shiftIsoDate(today, -29);
      const microsToAmount = (raw: string | number | undefined): number => {
        const n = returnedNumber(raw);
        if (n === undefined) return 0;
        return Number((n / 1_000_000).toFixed(2));
      };

      type GoogleAdsCustomerDailyRow = {
        customer?: {
          id?: string | number;
          descriptiveName?: string;
          descriptive_name?: string;
          currencyCode?: string;
          currency_code?: string;
        };
        segments?: { date?: string };
        metrics?: {
          impressions?: string | number;
          clicks?: string | number;
          interactions?: string | number;
          costMicros?: string | number;
          cost_micros?: string | number;
          conversions?: string | number;
          conversionsValue?: string | number;
          conversions_value?: string | number;
        };
      };

      const dailyQuery =
        `SELECT customer.id, customer.descriptive_name, customer.currency_code, segments.date, ` +
        `metrics.impressions, metrics.clicks, metrics.interactions, metrics.cost_micros ` +
        `FROM customer WHERE segments.date BETWEEN '${sinceDate}' AND '${untilDate}' ORDER BY segments.date ASC`;

      const dailyRes = await runGoogleAdsSearchStream<GoogleAdsCustomerDailyRow>({
        customerId,
        query: dailyQuery,
        accessToken: cred.accessToken,
        developerToken: devToken,
        loginCustomerId: loginCustomerId || undefined,
        env: params.env
      });

      if (!dailyRes.ok) {
        if (dailyRes.status === 401 || dailyRes.status === 403) {
          recordSyncStatus(gadsSnap, nowIso, ['impressions', 'clicks', 'interactions', 'campaigns']);
          return `Google Ads API denied access (${dailyRes.message}; check developer token, MCC login-customer-id, or reconnect Google Ads)`;
        }
        return null;
      }

      let totalImpr = 0;
      let totalClicks = 0;
      let insightDays = 0;
      for (const row of dailyRes.rows) {
        const curCode = (row.customer?.currencyCode || row.customer?.currency_code || '').trim().toUpperCase();
        if (!accountCurrency && curCode) accountCurrency = curCode;
        const name = (row.customer?.descriptiveName || row.customer?.descriptive_name || '').trim();
        if (name && (!brand.connections.googleAds.accountHandle || brand.connections.googleAds.accountHandle.includes('@'))) {
          brand.connections.googleAds.accountHandle = name;
        }
        const date = row.segments?.date?.slice(0, 10);
        if (!date) continue;
        const impr = returnedNumber(row.metrics?.impressions);
        const clicks = returnedNumber(row.metrics?.clicks);
        const inter = returnedNumber(row.metrics?.interactions) ?? clicks;
        const patch: { impressions?: number; clicks?: number; interactions?: number } = {};
        if (impr !== undefined) patch.impressions = impr;
        if (clicks !== undefined) patch.clicks = clicks;
        if (inter !== undefined) patch.interactions = inter;
        totalImpr += impr ?? 0;
        totalClicks += clicks ?? 0;
        insightDays += 1;
        upsertDailyPoint(workspace, brand.blogId, 'googleAds', date, patch);
      }

      type GoogleAdsCampaignMetaRow = {
        campaign?: {
          id?: string | number;
          name?: string;
          status?: string;
          advertisingChannelType?: string;
          advertising_channel_type?: string;
        };
        campaignBudget?: { amountMicros?: string | number; amount_micros?: string | number };
        campaign_budget?: { amountMicros?: string | number; amount_micros?: string | number };
        customer?: { currencyCode?: string; currency_code?: string };
      };
      type GoogleAdsCampaignDailyRow = {
        campaign?: { id?: string | number };
        segments?: { date?: string };
        metrics?: {
          impressions?: string | number;
          clicks?: string | number;
          costMicros?: string | number;
          cost_micros?: string | number;
          conversions?: string | number;
          conversionsValue?: string | number;
          conversions_value?: string | number;
        };
      };

      const [campMetaRes, campDailyRes] = await Promise.all([
        runGoogleAdsSearchStream<GoogleAdsCampaignMetaRow>({
          customerId,
          query:
            `SELECT campaign.id, campaign.name, campaign.status, campaign.advertising_channel_type, ` +
            `campaign_budget.amount_micros, customer.currency_code ` +
            `FROM campaign WHERE campaign.status IN ('ENABLED', 'PAUSED') ORDER BY campaign.id ASC LIMIT 250`,
          accessToken: cred.accessToken,
          developerToken: devToken,
          loginCustomerId: loginCustomerId || undefined,
          env: params.env
        }),
        runGoogleAdsSearchStream<GoogleAdsCampaignDailyRow>({
          customerId,
          query:
            `SELECT campaign.id, segments.date, metrics.impressions, metrics.clicks, ` +
            `metrics.cost_micros, metrics.conversions, metrics.conversions_value ` +
            `FROM campaign WHERE campaign.status IN ('ENABLED', 'PAUSED') ` +
            `AND segments.date BETWEEN '${sinceDate}' AND '${untilDate}' ORDER BY segments.date ASC`,
          accessToken: cred.accessToken,
          developerToken: devToken,
          loginCustomerId: loginCustomerId || undefined,
          env: params.env
        })
      ]);

      if (!campMetaRes.ok) {
        unavailable.push('campaigns');
        recordSyncStatus(gadsSnap, nowIso, unavailable);
        return `${totalImpr.toLocaleString('en-US')} ad impressions (${insightDays} days, ${totalClicks.toLocaleString('en-US')} clicks); campaign sync failed (${campMetaRes.message})${partialNote(unavailable)}`;
      }

      const dailyByCampaign = new Map<
        string,
        Map<string, { date: string; spend: number; impressions: number; clicks: number; conversions: number; revenue: number }>
      >();
      if (campDailyRes.ok) {
        for (const row of campDailyRes.rows) {
          const cid = row.campaign?.id !== undefined ? String(row.campaign.id) : '';
          const date = row.segments?.date?.slice(0, 10) || '';
          if (!cid || !date) continue;
          let byDate = dailyByCampaign.get(cid);
          if (!byDate) {
            byDate = new Map();
            dailyByCampaign.set(cid, byDate);
          }
          const spend = microsToAmount(row.metrics?.costMicros ?? row.metrics?.cost_micros);
          const impressions = returnedNumber(row.metrics?.impressions) ?? 0;
          const clicks = returnedNumber(row.metrics?.clicks) ?? 0;
          const conversions = Number((returnedNumber(row.metrics?.conversions) ?? 0).toFixed(2));
          const revenue = Number(
            (returnedNumber(row.metrics?.conversionsValue ?? row.metrics?.conversions_value) ?? 0).toFixed(2)
          );
          const prev = byDate.get(date);
          if (prev) {
            prev.spend = Number((prev.spend + spend).toFixed(2));
            prev.impressions += impressions;
            prev.clicks += clicks;
            prev.conversions = Number((prev.conversions + conversions).toFixed(2));
            prev.revenue = Number((prev.revenue + revenue).toFixed(2));
          } else {
            byDate.set(date, { date, spend, impressions, clicks, conversions, revenue });
          }
        }
      } else {
        unavailable.push('campaign daily breakdown');
      }

      const generationId = randomToken('gads', 6);
      const seenCampaignIds = new Set<string>();
      let campaignsSynced = 0;

      for (const row of campMetaRes.rows) {
        const c = row.campaign;
        if (!c?.id) continue;
        const extId = String(c.id);
        if (seenCampaignIds.has(extId)) continue;
        seenCampaignIds.add(extId);

        const rowCurrency =
          (row.customer?.currencyCode || row.customer?.currency_code || accountCurrency || '').trim().toUpperCase();
        if (!accountCurrency && rowCurrency) accountCurrency = rowCurrency;

        const budgetMicros =
          row.campaignBudget?.amountMicros ??
          row.campaignBudget?.amount_micros ??
          row.campaign_budget?.amountMicros ??
          row.campaign_budget?.amount_micros;
        const dailyBudget = microsToAmount(budgetMicros);
        const dailyMap = dailyByCampaign.get(extId);
        const freshDaily = dailyMap
          ? Array.from(dailyMap.values()).sort((a, b) => a.date.localeCompare(b.date))
          : [];

        const spend = Number(freshDaily.reduce((s, pt) => s + pt.spend, 0).toFixed(2));
        const impressions = freshDaily.reduce((s, pt) => s + pt.impressions, 0);
        const clicks = freshDaily.reduce((s, pt) => s + pt.clicks, 0);
        const conversions = Number(freshDaily.reduce((s, pt) => s + pt.conversions, 0).toFixed(2));
        const revenue = Number(freshDaily.reduce((s, pt) => s + pt.revenue, 0).toFixed(2));

        const id = `google-${brand.blogId}-${extId}`;
        const idx = workspace.adCampaigns.findIndex(
          (a) =>
            a.blogId === brand.blogId &&
            a.platform === 'googleAds' &&
            (a.id === id || a.externalId === extId)
        );
        const existing = idx >= 0 ? workspace.adCampaigns[idx] : undefined;

        const mergedDaily = new Map<string, NonNullable<typeof existing>['dailyMetrics'] extends Array<infer T> | undefined ? T : never>();
        for (const pt of existing?.dailyMetrics ?? []) mergedDaily.set(pt.date, pt);
        for (const pt of freshDaily) mergedDaily.set(pt.date, pt);
        const dailyMetrics = Array.from(mergedDaily.values())
          .sort((a, b) => a.date.localeCompare(b.date))
          .slice(-90);

        const record = {
          id,
          externalId: extId,
          source: 'imported' as const,
          providerManageUrl: 'https://ads.google.com/',
          ...(rowCurrency ? { currency: rowCurrency } : existing?.currency ? { currency: existing.currency } : {}),
          blogId: brand.blogId,
          platform: 'googleAds' as const,
          name: (c.name || `Campaign ${extId}`).trim(),
          objective: (c.advertisingChannelType || c.advertising_channel_type || 'SEARCH').trim(),
          status: (c.status === 'ENABLED' ? 'ACTIVE' : 'PAUSED') as 'ACTIVE' | 'PAUSED',
          dailyBudget,
          spend,
          impressions,
          clicks,
          conversions,
          revenue,
          conversionDefinition: 'google_ads:metrics.conversions',
          metricsWindow: {
            since: sinceDate,
            until: untilDate,
            preset: 'last_30d' as const
          },
          metricsAsOf: nowIso,
          importGeneration: generationId,
          dailyMetrics
        };

        if (idx >= 0) workspace.adCampaigns[idx] = { ...existing, ...record };
        else workspace.adCampaigns.unshift(record);
        campaignsSynced += 1;
      }

      brand.googleAdsImport = {
        generationId,
        completedAt: nowIso,
        since: sinceDate,
        until: untilDate,
        preset: 'last_30d',
        campaigns: campaignsSynced
      };
      recordSyncStatus(gadsSnap, nowIso, unavailable);
      return `${totalImpr.toLocaleString('en-US')} ad impressions (${insightDays} days, ${totalClicks.toLocaleString('en-US')} clicks), ${campaignsSynced} Google Ads campaigns synced${partialNote(unavailable)}`;
    }

    if (network === 'youtube') {
      const isApiKey = cred.accessToken.startsWith('apikey:');
      const rawKeyPart = isApiKey ? cred.accessToken.slice('apikey:'.length) : '';
      const apiKey = isApiKey
        ? rawKeyPart === 'platform'
          ? (params.env?.YOUTUBE_API_KEY || '').trim()
          : rawKeyPart
        : '';
      if (isApiKey && !apiKey) return null;
      const chUrl = isApiKey
        ? `https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics,contentDetails&id=${encodeURIComponent(cred.accountId || '')}&key=${encodeURIComponent(apiKey)}`
        : 'https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics,contentDetails&mine=true';
      const chHeaders: Record<string, string> = isApiKey ? {} : { Authorization: `Bearer ${cred.accessToken}` };

      const chRes = await fetchWithTimeout(chUrl, { headers: chHeaders });
      if (!chRes.ok) return null;
      const cj = (await chRes.json()) as {
        items?: Array<{
          id: string;
          snippet?: { title?: string; customUrl?: string };
          statistics?: { subscriberCount?: string; viewCount?: string };
          contentDetails?: { relatedPlaylists?: { uploads?: string } };
        }>;
      };
      const ch = cj.items?.[0];
      if (!ch) return null;

      // Hidden or missing subscriber counts are unknown, not zero.
      const subscribers = returnedNumber(ch.statistics?.subscriberCount);
      if (subscribers === undefined) unavailable.push('subscribers');
      const uploadsPlaylistId = ch.contentDetails?.relatedPlaylists?.uploads;
      let syncedVideos = 0;

      // viewCount and per-video statistics are lifetime counters, never views earned on one day.
      // They are kept as snapshots; the daily series only receives the change observed between two
      // consecutive daily syncs, and never a reach figure (a view does not identify a unique viewer).
      invalidateLegacyDailyFields(workspace, brand.blogId, 'youtube', ['impressions', 'reach', 'interactions'], nowIso);
      const ytSnap = getNetworkSnapshot(workspace, brand.blogId, 'youtube');
      const YT_RECENT_VIDEO_LIMIT = 12;
      const videoReadings: Array<{ id: string; values: { interactions: number } }> = [];

      if (uploadsPlaylistId) {
        const plUrl = isApiKey
          ? `https://www.googleapis.com/youtube/v3/playlistItems?part=contentDetails&playlistId=${encodeURIComponent(uploadsPlaylistId)}&maxResults=12&key=${encodeURIComponent(apiKey)}`
          : `https://www.googleapis.com/youtube/v3/playlistItems?part=contentDetails&playlistId=${encodeURIComponent(uploadsPlaylistId)}&maxResults=12`;
        const plRes = await fetchWithTimeout(plUrl, { headers: chHeaders });
        if (plRes.ok) {
          type YtPlaylistPage = {
            items?: Array<{ contentDetails?: { videoId?: string; videoPublishedAt?: string } }>;
            nextPageToken?: string;
          };
          const plj = (await plRes.json()) as YtPlaylistPage;
          const ytFirstPage = plj.items ?? [];
          const ytFirstPageIds = new Set(ytFirstPage.map((i) => i.contentDetails?.videoId));
          const ytOlder = await continuePostInventory({
            workspace,
            blogId: brand.blogId,
            network: 'youtube',
            nowIso,
            firstPage: { items: ytFirstPage, next: plj.nextPageToken || null },
            fetchPage: async (cursor) => {
              const res = await fetchWithTimeout(`${plUrl}&pageToken=${encodeURIComponent(cursor)}`, { headers: chHeaders });
              if (!res.ok) return null;
              const page = (await res.json()) as YtPlaylistPage;
              return { items: page.items ?? [], next: page.nextPageToken || null };
            },
            timeOf: (i) => i.contentDetails?.videoPublishedAt,
            idOf: (i) => i.contentDetails?.videoId
          });
          const ids = [...ytFirstPage, ...ytOlder]
            .map((i) => i.contentDetails?.videoId)
            .filter((v): v is string => Boolean(v));
          if (ids.length > 0) {
            const vUrl = isApiKey
              ? `https://www.googleapis.com/youtube/v3/videos?part=snippet,statistics&id=${encodeURIComponent(ids.join(','))}&key=${encodeURIComponent(apiKey)}`
              : `https://www.googleapis.com/youtube/v3/videos?part=snippet,statistics&id=${encodeURIComponent(ids.join(','))}`;
            const vRes = await fetchWithTimeout(vUrl, { headers: chHeaders });
            if (vRes.ok) {
              const vj = (await vRes.json()) as {
                items?: Array<{
                  id: string;
                  snippet?: { title?: string; publishedAt?: string };
                  statistics?: { viewCount?: string; likeCount?: string; commentCount?: string };
                }>;
              };
              const posts: EvolutionPostRow[] = (vj.items ?? []).map((v) => {
                const views = Number(v.statistics?.viewCount || 0);
                const likes = Number(v.statistics?.likeCount || 0);
                const comments = Number(v.statistics?.commentCount || 0);
                const inter = likes + comments;
                if (ytFirstPageIds.has(v.id)) videoReadings.push({ id: `video:${v.id}`, values: { interactions: inter } });
                const pubDate = (v.snippet?.publishedAt || nowIso).slice(0, 10);
                return buildPostRow({
                  id: `ext-yt-${v.id}`,
                  blogId: brand.blogId,
                  network: 'youtube',
                  title: (v.snippet?.title || 'YouTube video').slice(0, 96),
                  publishedAt: pubDate,
                  publishedTime: v.snippet?.publishedAt,
                  format: 'Video',
                }, {
                  // lifetime video views; YouTube reports neither unique reach nor link clicks here
                  impressions: views,
                  impressionsUnit: 'views',
                  reach: null,
                  clicks: null,
                  interactions: inter,
                  interactionKinds: ['likes', 'comments'],
                  followersAtSync: subscribers ?? null,
                  source: 'youtube:videos.statistics',
                  observedAt: nowIso
                });
              });
              syncedVideos = posts.length;
              await persistObservedPosts(posts);
            }
          }
        }
      }

      const ytDaily: { followers?: number; impressions?: number; interactions?: number } = {};
      if (subscribers !== undefined) ytDaily.followers = subscribers;
      let ytCoverageNote = 'daily views unavailable (channel view counter hidden)';
      const lifetimeViewsRaw = ch.statistics?.viewCount;
      if (typeof lifetimeViewsRaw === 'string' && lifetimeViewsRaw.trim() !== '' && Number.isFinite(Number(lifetimeViewsRaw))) {
        const lifetimeViews = Number(lifetimeViewsRaw);
        recordMetricTotal(ytSnap, 'lifetime_views', {
          metric: 'channel.statistics.viewCount',
          value: lifetimeViews,
          unit: 'views',
          kind: 'lifetime',
          intervalStart: null,
          intervalEnd: nowIso,
          observedAt: nowIso
        });
        const channelDelta = observeCounters(ytSnap, today, nowIso, [
          { id: `channel:${ch.id}`, values: { views: lifetimeViews } }
        ]);
        recordCoverage(ytSnap, 'account_counter', null, channelDelta, nowIso);
        if (typeof channelDelta.delta.views === 'number') {
          ytDaily.impressions = channelDelta.delta.views;
          ytCoverageNote = 'daily views = observed change of the channel view counter since the previous daily sync';
        } else {
          ytCoverageNote = 'daily views unavailable until a second consecutive daily sync';
        }
      }
      if (videoReadings.length > 0) {
        const videoDelta = observeCounters(ytSnap, today, nowIso, videoReadings);
        if (typeof videoDelta.delta.interactions === 'number') {
          ytDaily.interactions = videoDelta.delta.interactions;
        }
        ytCoverageNote += `; interactions: ${describeCoverage(videoDelta, 'videos', YT_RECENT_VIDEO_LIMIT)}`;
      }

      // Dated YouTube Analytics (OAuth owners with the yt-analytics.readonly scope): views, likes,
      // comments and shares for each day. These are the authoritative daily values, so the counter
      // deltas above are dropped for the same days and a day is never written twice. A view does not
      // identify a unique viewer, so no reach is derived from them.
      if (!isApiKey) {
        const ytEnd = localDateOf(Date.now(), META_REPORTING_TIME_ZONE);
        const ytStart = localDateOf(Date.now() - 27 * 86400000, META_REPORTING_TIME_ZONE);
        const anaRes = await fetchWithTimeout(
          `https://youtubeanalytics.googleapis.com/v2/reports?ids=channel==MINE&startDate=${ytStart}&endDate=${ytEnd}&dimensions=day&metrics=views,likes,comments,shares&sort=day`,
          { headers: chHeaders }
        ).catch(() => null);
        if (anaRes?.ok) {
          const aj = (await anaRes.json().catch(() => null)) as {
            columnHeaders?: Array<{ name?: string }>;
            rows?: Array<Array<string | number>>;
          } | null;
          const cols = (aj?.columnHeaders ?? []).map((c) => c.name ?? '');
          const idx = (name: string) => cols.indexOf(name);
          const dayIdx = idx('day');
          const viewsIdx = idx('views');
          if (dayIdx >= 0 && viewsIdx >= 0 && Array.isArray(aj?.rows)) {
            let analyticsDays = 0;
            for (const row of aj!.rows!) {
              const day = String(row[dayIdx] ?? '').slice(0, 10);
              const views = returnedNumber(row[viewsIdx] as number);
              if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || views === undefined) continue;
              const patch: { impressions: number; interactions?: number } = { impressions: views };
              const parts = ['likes', 'comments', 'shares']
                .map((n) => (idx(n) >= 0 ? returnedNumber(row[idx(n)] as number) : undefined))
                .filter((v): v is number => v !== undefined);
              if (parts.length > 0) patch.interactions = parts.reduce((a, b) => a + b, 0);
              upsertDailyPoint(workspace, brand.blogId, 'youtube', day, patch);
              analyticsDays += 1;
            }
            if (analyticsDays > 0) {
              delete ytDaily.impressions;
              delete ytDaily.interactions;
              recordCoverage(
                ytSnap,
                'dated_provider_report',
                null,
                { objectsObserved: 28, objectsCovered: analyticsDays },
                nowIso
              );
              ytCoverageNote = `${analyticsDays} days of dated YouTube Analytics (views, likes, comments, shares); reach is not provided`;
            }
          }
        } else if (anaRes && (anaRes.status === 401 || anaRes.status === 403)) {
          unavailable.push('YouTube Analytics (reconnect YouTube to grant analytics access)');
        }
      }
      upsertDailyPoint(workspace, brand.blogId, 'youtube', today, ytDaily);
      recordSyncStatus(ytSnap, nowIso, unavailable);
      return `${count(subscribers, 'subscribers')}, ${syncedVideos} videos (${ytCoverageNote})${partialNote(unavailable)}`;
    }

    if (network === 'bluesky') {
      const actor = cred.accountId || (cred.accountHandle || '').replace(/^@/, '');
      if (!actor) return null;
      const profRes = await fetchWithTimeout(
        `https://public.api.bsky.app/xrpc/app.bsky.actor.getProfile?actor=${encodeURIComponent(actor)}`
      );
      if (!profRes.ok) return null;
      const pj = (await profRes.json()) as { did?: string; handle?: string; followersCount?: number };
      const followers = returnedNumber(pj.followersCount);
      if (followers === undefined) unavailable.push('followers');
      if (pj.handle) brand.connections.bluesky.accountHandle = `@${pj.handle}`;
      const BSKY_RECENT_POST_LIMIT = 15;
      invalidateLegacyDailyFields(workspace, brand.blogId, 'bluesky', ['impressions', 'reach', 'interactions'], nowIso);
      const bskySnap = getNetworkSnapshot(workspace, brand.blogId, 'bluesky');
      const bskyDaily: { followers?: number; interactions?: number } = {};
      if (followers !== undefined) bskyDaily.followers = followers;
      let bskyCoverageNote = '';

      const bskyFeedUrl = `https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed?actor=${encodeURIComponent(actor)}&limit=15`;
      const feedRes = await fetchWithTimeout(bskyFeedUrl);
      let postCount = 0;
      if (feedRes.ok) {
        const fj = (await feedRes.json()) as {
          cursor?: string;
          feed?: Array<{
            reason?: { $type?: string };
            post: {
              uri: string;
              author?: { did?: string; handle?: string };
              record?: { text?: string; createdAt?: string };
              likeCount?: number;
              repostCount?: number;
              replyCount?: number;
            };
          }>;
        };
        // The author feed also returns reposts of other accounts' posts (marked with `reason`) and
        // their engagement belongs to the original author. Only posts authored by the connected
        // account count, identified by their full canonical at:// URI (an rkey alone is not unique).
        const actorHandle = (pj.handle || '').toLowerCase();
        const bskyFirstPage = fj.feed ?? [];
        const bskyFirstPageUris = new Set(bskyFirstPage.map((item) => item.post?.uri));
        const bskyOlder = await continuePostInventory({
          workspace,
          blogId: brand.blogId,
          network: 'bluesky',
          nowIso,
          firstPage: { items: bskyFirstPage, next: fj.cursor || null },
          fetchPage: async (cursor) => {
            const res = await fetchWithTimeout(`${bskyFeedUrl}&cursor=${encodeURIComponent(cursor)}`);
            if (!res.ok) return null;
            const page = (await res.json()) as typeof fj;
            return { items: page.feed ?? [], next: page.cursor || null };
          },
          timeOf: (item) => item.post?.record?.createdAt,
          idOf: (item) => item.post?.uri
        });
        const ownItems = [...bskyFirstPage, ...bskyOlder].filter((item) => {
          if (item.reason) return false;
          if (!item.post?.uri?.startsWith('at://')) return false;
          const author = item.post.author;
          if (pj.did) return author?.did === pj.did;
          if (actor.startsWith('did:')) return author?.did === actor;
          return Boolean(author?.handle) && author?.handle?.toLowerCase() === (actorHandle || actor.toLowerCase());
        });
        const bskyReadings: Array<{ id: string; values: { interactions: number } }> = [];
        // Rows saved under the old rkey-only identity cannot be matched to a canonical post URI.
        workspace.topPosts = workspace.topPosts.filter(
          (row) => !(row.blogId === brand.blogId && row.network === 'bluesky' && row.id.startsWith('ext-bsky-') && !row.id.startsWith('ext-bsky-at://'))
        );
        const posts: EvolutionPostRow[] = ownItems.map((item) => {
          const likes = Number(item.post.likeCount || 0);
          const reposts = Number(item.post.repostCount || 0);
          const replies = Number(item.post.replyCount || 0);
          const inter = likes + reposts + replies;
          bskyReadings.push({ id: `post:${item.post.uri}`, values: { interactions: inter } });
          const pubDate = (item.post.record?.createdAt || nowIso).slice(0, 10);
          return buildPostRow({
            id: `ext-bsky-${item.post.uri}`,
            blogId: brand.blogId,
            network: 'bluesky',
            title: (item.post.record?.text || 'Bluesky post').slice(0, 96),
            publishedAt: pubDate,
            publishedTime: item.post.record?.createdAt,
            format: 'Post',
          }, {
            // Bluesky exposes no impressions, reach or click measurement for a post
            impressions: null,
            reach: null,
            clicks: null,
            interactions: inter,
            interactionKinds: ['likes', 'reposts', 'replies'],
            followersAtSync: followers ?? null,
            source: 'bluesky:app.bsky.feed.getAuthorFeed',
            observedAt: nowIso
          });
        });
        postCount = posts.length;
        await persistObservedPosts(posts);
        // Bluesky exposes no impressions or reach and no dated account insights: the only daily fact
        // is the observed change of the authored posts' lifetime counters between two daily syncs.
        const bskyDelta = observeCounters(bskySnap, today, nowIso, bskyReadings);
        recordCoverage(bskySnap, 'recent_objects', BSKY_RECENT_POST_LIMIT, bskyDelta, nowIso);
        if (typeof bskyDelta.delta.interactions === 'number') bskyDaily.interactions = bskyDelta.delta.interactions;
        bskyCoverageNote = ` (${describeCoverage(bskyDelta, 'authored posts', BSKY_RECENT_POST_LIMIT)})`;
      } else {
        unavailable.push('posts');
      }
      upsertDailyPoint(workspace, brand.blogId, 'bluesky', today, bskyDaily);
      recordSyncStatus(bskySnap, nowIso, unavailable);
      return `${count(followers, 'followers')}, ${postCount} posts${bskyCoverageNote}${partialNote(unavailable)}`;
    }

    if (network === 'twitter') {
      const targetId = cred.accountId;
      const userUrl = targetId
        ? `https://api.twitter.com/2/users/${encodeURIComponent(targetId)}?user.fields=public_metrics`
        : 'https://api.twitter.com/2/users/me?user.fields=public_metrics';
      const uRes = await fetchWithTimeout(userUrl, {
        headers: { Authorization: `Bearer ${cred.accessToken}` }
      });
      if (!uRes.ok) return null;
      const uj = (await uRes.json()) as {
        data?: { id: string; public_metrics?: { followers_count?: number } };
      };
      const uid = uj.data?.id || targetId;
      const followers = returnedNumber(uj.data?.public_metrics?.followers_count);
      if (followers === undefined) unavailable.push('followers');

      let postCount = 0;
      const X_RECENT_POST_LIMIT = 15;
      invalidateLegacyDailyFields(workspace, brand.blogId, 'twitter', ['impressions', 'reach', 'interactions'], nowIso);
      const xSnap = getNetworkSnapshot(workspace, brand.blogId, 'twitter');
      const xDaily: { followers?: number; impressions?: number; interactions?: number } = {};
      if (followers !== undefined) xDaily.followers = followers;
      let xCoverageNote = '';
      if (uid) {
        const xTweetsUrl = `https://api.twitter.com/2/users/${encodeURIComponent(uid)}/tweets?tweet.fields=public_metrics,created_at&max_results=15`;
        const xHeaders = { headers: { Authorization: `Bearer ${cred.accessToken}` } };
        const tRes = await fetchWithTimeout(xTweetsUrl, xHeaders);
        if (tRes.ok) {
          const tj = (await tRes.json()) as {
            meta?: { next_token?: string };
            data?: Array<{
              id: string;
              text: string;
              created_at?: string;
              public_metrics?: {
                impression_count?: number;
                like_count?: number;
                retweet_count?: number;
                reply_count?: number;
              };
            }>;
          };
          const xReadings: Array<{ id: string; values: { impressions?: number; interactions: number } }> = [];
          const xFirstPage = tj.data ?? [];
          const xFirstPageIds = new Set(xFirstPage.map((tw) => tw.id));
          const xOlder = await continuePostInventory({
            workspace,
            blogId: brand.blogId,
            network: 'twitter',
            nowIso,
            firstPage: { items: xFirstPage, next: tj.meta?.next_token || null },
            fetchPage: async (cursor) => {
              const res = await fetchWithTimeout(`${xTweetsUrl}&pagination_token=${encodeURIComponent(cursor)}`, xHeaders);
              if (!res.ok) return null;
              const page = (await res.json()) as typeof tj;
              return { items: page.data ?? [], next: page.meta?.next_token || null };
            },
            timeOf: (tw) => tw.created_at,
            idOf: (tw) => tw.id
          });
          const posts: EvolutionPostRow[] = [...xFirstPage, ...xOlder].map((tw) => {
            const impr = Number(tw.public_metrics?.impression_count || 0);
            const inter =
              Number(tw.public_metrics?.like_count || 0) +
              Number(tw.public_metrics?.retweet_count || 0) +
              Number(tw.public_metrics?.reply_count || 0);
            const d = (tw.created_at || nowIso).slice(0, 10);
            if (xFirstPageIds.has(tw.id)) xReadings.push({
              id: `post:${tw.id}`,
              values: {
                interactions: inter,
                ...(typeof tw.public_metrics?.impression_count === 'number' ? { impressions: impr } : {})
              }
            });
            return buildPostRow({
              id: `ext-x-${tw.id}`,
              blogId: brand.blogId,
              network: 'twitter',
              title: tw.text.slice(0, 96),
              publishedAt: d,
              publishedTime: tw.created_at,
              format: 'Post',
            }, {
              // impression_count counts displays, not unique accounts; retweets are not link clicks
              impressions: typeof tw.public_metrics?.impression_count === 'number' ? impr : null,
              impressionsUnit: 'impressions',
              reach: null,
              clicks: null,
              interactions: inter,
              interactionKinds: ['likes', 'retweets', 'replies'],
              followersAtSync: followers ?? null,
              source: 'x:tweets.public_metrics',
              observedAt: nowIso
            });
          });
          postCount = xFirstPage.length;
          await persistObservedPosts(posts);
          // public_metrics are cumulative per post: the creation date never receives later activity.
          // The observation day gets one aggregated upsert with the change since yesterday's sync.
          const xDelta = observeCounters(xSnap, today, nowIso, xReadings);
          recordCoverage(xSnap, 'recent_objects', X_RECENT_POST_LIMIT, xDelta, nowIso);
          if (typeof xDelta.delta.impressions === 'number') xDaily.impressions = xDelta.delta.impressions;
          if (typeof xDelta.delta.interactions === 'number') xDaily.interactions = xDelta.delta.interactions;
          xCoverageNote = ` (${describeCoverage(xDelta, 'posts', X_RECENT_POST_LIMIT)})`;
        } else {
          unavailable.push('posts');
        }
      }
      upsertDailyPoint(workspace, brand.blogId, 'twitter', today, xDaily);
      recordSyncStatus(xSnap, nowIso, unavailable);
      return `${count(followers, 'followers')}, ${postCount} posts${xCoverageNote}${partialNote(unavailable)}`;
    }

    if (network === 'tiktok') {
      const uRes = await fetchWithTimeout(
        'https://open.tiktokapis.com/v2/user/info/?fields=follower_count,following_count,likes_count,video_count',
        { headers: { Authorization: `Bearer ${cred.accessToken}` } }
      );
      if (!uRes.ok) return null;
      const uj = (await uRes.json()) as {
        data?: { user?: { follower_count?: number; following_count?: number; likes_count?: number } };
      };
      const followers = returnedNumber(uj.data?.user?.follower_count);
      const following = returnedNumber(uj.data?.user?.following_count);
      if (followers === undefined) unavailable.push('followers');
      let postCount = 0;
      const TIKTOK_RECENT_VIDEO_LIMIT = 15;
      // view_count/like_count are lifetime counters of each video: keep them as per-video snapshots and
      // expose only the change observed between two consecutive daily syncs (never reach).
      invalidateLegacyDailyFields(workspace, brand.blogId, 'tiktok', ['impressions', 'reach', 'interactions'], nowIso);
      const ttSnap = getNetworkSnapshot(workspace, brand.blogId, 'tiktok');
      const ttAudience = ensureAccountAudience(ttSnap, currentAccountId);
      if (following !== undefined) {
        ttAudience.followingCount = following;
        ttAudience.followingObservedAt = nowIso;
      }
      const ttDaily: { followers?: number; impressions?: number; interactions?: number } = {};
      if (followers !== undefined) ttDaily.followers = followers;
      let ttCoverageNote = '';

      const ttListVideos = (cursor?: string) =>
        fetchWithTimeout(
          'https://open.tiktokapis.com/v2/video/list/?fields=id,title,create_time,cover_image_url,share_url,duration,view_count,like_count,comment_count,share_count',
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${cred.accessToken}`,
              'Content-Type': 'application/json'
            },
            // TIKTOK_RECENT_VIDEO_LIMIT per page; `cursor` continues an earlier page
            body: JSON.stringify(cursor ? { max_count: 15, cursor: Number(cursor) } : { max_count: 15 })
          }
        );
      const vRes = await ttListVideos();
      if (vRes.ok) {
        const vj = (await vRes.json()) as {
          data?: {
            cursor?: number;
            has_more?: boolean;
            videos?: Array<{
              id: string;
              title?: string;
              create_time?: number;
              cover_image_url?: string;
              share_url?: string;
              duration?: number;
              view_count?: number;
              like_count?: number;
              comment_count?: number;
              share_count?: number;
            }>;
          };
        };
        const ttReadings: Array<{ id: string; values: { views: number; interactions: number } }> = [];
        const ttNext = (page: typeof vj) =>
          page.data?.has_more && typeof page.data.cursor === 'number' ? String(page.data.cursor) : null;
        const ttFirstPage = vj.data?.videos ?? [];
        const ttFirstPageIds = new Set(ttFirstPage.map((v) => v.id));
        const ttOlder = await continuePostInventory({
          workspace,
          blogId: brand.blogId,
          network: 'tiktok',
          nowIso,
          firstPage: { items: ttFirstPage, next: ttNext(vj) },
          fetchPage: async (cursor) => {
            const res = await ttListVideos(cursor);
            if (!res.ok) return null;
            const page = (await res.json()) as typeof vj;
            return { items: page.data?.videos ?? [], next: ttNext(page) };
          },
          timeOf: (v) => (v.create_time ? new Date(v.create_time * 1000).toISOString() : undefined),
          idOf: (v) => v.id
        });
        const posts: EvolutionPostRow[] = [...ttFirstPage, ...ttOlder].map((v) => {
          const views = Number(v.view_count || 0);
          const likes = Number(v.like_count || 0);
          const comments = Number(v.comment_count || 0);
          const shares = Number(v.share_count || 0);
          const inter = likes + comments + shares;
          if (ttFirstPageIds.has(v.id)) ttReadings.push({ id: `video:${v.id}`, values: { views, interactions: inter } });
          const pubDate = v.create_time ? new Date(v.create_time * 1000).toISOString().slice(0, 10) : today;
          return buildPostRow({
            id: `ext-tt-${v.id}`,
            blogId: brand.blogId,
            network: 'tiktok',
            title: (v.title || 'TikTok video').slice(0, 140),
            publishedAt: pubDate,
            publishedTime: v.create_time ? new Date(v.create_time * 1000).toISOString() : undefined,
            format: 'Video',
          }, {
            contentKind: 'post',
            thumbnailUrl: v.cover_image_url || null,
            permalink: v.share_url || null,
            durationSec: typeof v.duration === 'number' && Number.isFinite(v.duration) ? v.duration : null,
            // lifetime video views; shares are interactions, not link clicks
            impressions: views,
            impressionsUnit: 'views',
            reach: null,
            clicks: null,
            interactions: inter,
            likes,
            comments,
            shares,
            interactionKinds: ['likes', 'comments', 'shares'],
            followersAtSync: followers ?? null,
            source: 'tiktok:video.list',
            observedAt: nowIso
          });
        });
        postCount = ttFirstPage.length;
        await persistObservedPosts(posts);
        const ttDelta = observeCounters(ttSnap, today, nowIso, ttReadings);
        recordCoverage(ttSnap, 'recent_objects', TIKTOK_RECENT_VIDEO_LIMIT, ttDelta, nowIso);
        if (typeof ttDelta.delta.views === 'number') ttDaily.impressions = ttDelta.delta.views;
        if (typeof ttDelta.delta.interactions === 'number') ttDaily.interactions = ttDelta.delta.interactions;
        ttCoverageNote = ` (${describeCoverage(ttDelta, 'videos', TIKTOK_RECENT_VIDEO_LIMIT)})`;
      } else {
        unavailable.push('videos');
      }
      // One aggregated upsert for the observation day; publication dates are never rewritten.
      upsertDailyPoint(workspace, brand.blogId, 'tiktok', today, ttDaily);
      recordSyncStatus(ttSnap, nowIso, unavailable);
      return `${count(followers, 'followers')}, ${postCount} videos${ttCoverageNote}${partialNote(unavailable)}`;
    }

    if (network === 'threads') {
      const thListUrl = `https://graph.threads.net/v1.0/me/threads?fields=id,text,media_type,timestamp&limit=12&access_token=${encodeURIComponent(cred.accessToken)}`;
      const r = await fetchWithTimeout(thListUrl);
      if (!r.ok) return null;
      const tj = (await r.json()) as {
        paging?: { next?: string; cursors?: { after?: string } };
        data?: Array<{ id: string; text?: string; media_type?: string; timestamp?: string }>;
      };
      // Post metrics only exist in GET /{threads-media-id}/insights (threads_manage_insights, already
      // requested at connect). A bounded number of posts is measured per sync; the rest keep their last
      // measured values or stay unavailable. Literal zeroes are never written for unmeasured posts.
      const TH_INSIGHT_SOURCE = 'threads:/{threads-media-id}/insights';
      const TH_INSIGHT_BUDGET = 8;
      const thFirstPage = tj.data ?? [];
      const thOlder = await continuePostInventory({
        workspace,
        blogId: brand.blogId,
        network: 'threads',
        nowIso,
        firstPage: { items: thFirstPage, next: metaPagingCursor(tj.paging) },
        fetchPage: async (cursor) => {
          const res = await fetchWithTimeout(`${thListUrl}&${cursor}`);
          if (!res.ok) return null;
          const page = (await res.json()) as typeof tj;
          return { items: page.data ?? [], next: metaPagingCursor(page.paging) };
        },
        timeOf: (p) => p.timestamp,
        idOf: (p) => p.id
      });
      const thItems = [...thFirstPage, ...thOlder].map((p) => ({ ...p, rowId: `ext-th-${p.id}` }));
      const thTablePosts = await params.repo.listPostInventory(brand.blogId, { network: 'threads', limit: 500 });
      const thStoredOnly = storedPostsAwaitingInsights(
        workspace,
        brand.blogId,
        'threads',
        new Set(thItems.map((p) => p.id)),
        TH_INSIGHT_SOURCE,
        nowIso,
        'ext-th-',
        thTablePosts
      );
      const thTargets = pickInsightTargets(
        [...thItems, ...thStoredOnly],
        (rowId) => findStoredPost(workspace, brand.blogId, 'threads', rowId),
        TH_INSIGHT_SOURCE,
        TH_INSIGHT_BUDGET
      );
      const thInsights = new Map<string, { views: number | null; interactions: number | null }>();
      await Promise.all(
        [...thItems, ...thStoredOnly]
          .filter((p) => thTargets.has(p.rowId))
          .map(async (p) => {
            const res = await fetchWithTimeout(
              `https://graph.threads.net/v1.0/${encodeURIComponent(p.id)}/insights?metric=views,likes,replies,reposts,quotes&access_token=${encodeURIComponent(cred.accessToken)}`
            ).catch(() => null);
            if (!res?.ok) return;
            const ij = (await res.json().catch(() => ({}))) as {
              data?: Array<{ name: string; values?: Array<{ value?: number }>; total_value?: { value?: number } }>;
            };
            const pick = (name: string) => {
              const metric = (ij.data ?? []).find((x) => x.name === name);
              const value = metric?.values?.[0]?.value ?? metric?.total_value?.value;
              return typeof value === 'number' && Number.isFinite(value) ? value : null;
            };
            const parts = ['likes', 'replies', 'reposts', 'quotes'].map(pick);
            thInsights.set(p.rowId, {
              views: pick('views'),
              interactions: parts.every((v) => v !== null) ? parts.reduce<number>((sum, v) => sum + (v ?? 0), 0) : null
            });
          })
      );
      const posts: EvolutionPostRow[] = thItems.map((p) => {
        const fresh = thInsights.get(p.rowId);
        const prev = findStoredPost(workspace, brand.blogId, 'threads', p.rowId);
        const carried = !fresh && prev?.metricsSource === TH_INSIGHT_SOURCE ? prev : null;
        return buildPostRow(
          {
            id: p.rowId,
            blogId: brand.blogId,
            network: 'threads',
            title: (p.text || 'Threads post').slice(0, 96),
            publishedAt: (p.timestamp || nowIso).slice(0, 10),
            publishedTime: p.timestamp,
            format: p.media_type || 'Post'
          },
          {
            impressions: fresh ? fresh.views : (carried?.impressions ?? null),
            impressionsUnit: 'views',
            reach: null,
            clicks: null,
            interactions: fresh ? fresh.interactions : (carried?.interactions ?? null),
            interactionKinds: ['likes', 'replies', 'reposts', 'quotes'],
            source: fresh || carried ? TH_INSIGHT_SOURCE : 'threads:/me/threads (no insights yet)',
            observedAt: fresh ? nowIso : (carried?.observedAt ?? nowIso)
          }
        );
      });
      await persistObservedPosts(posts);
      const thInsightUpdates: EvolutionPostRow[] = [];
      for (const stored of thStoredOnly) {
        const fresh = thInsights.get(stored.rowId);
        if (!fresh) continue;
        const updated = applyStoredPostInsights(
          workspace,
          brand.blogId,
          'threads',
          stored.id,
          { impressions: fresh.views, impressionsUnit: fresh.views === null ? null : 'views', interactions: fresh.interactions },
          TH_INSIGHT_SOURCE,
          nowIso,
          thTablePosts
        );
        if (updated) thInsightUpdates.push(updated);
      }
      if (thInsightUpdates.length > 0) {
        await params.repo.upsertPostInventory(cred.userId, thInsightUpdates);
      }

      // Account insights (threads_manage_insights): `views` is a dated daily series; follower_count
      // is a current total. Each is requested on its own. Reach, daily interactions and clicks are
      // not provided per day and stay unavailable (see metricCoverage).
      const thSnap = getNetworkSnapshot(workspace, brand.blogId, 'threads');
      relabelPeriodEndRows(workspace, brand.blogId, 'threads', ['impressions'], META_REPORTING_TIME_ZONE, nowIso);
      const thUntilSec = Math.floor(Date.now() / 1000);
      const thSinceSec = thUntilSec - 28 * 86400;
      const [thViewsRes, thFollowersRes] = await Promise.all([
        fetchWithTimeout(
          `https://graph.threads.net/v1.0/me/threads_insights?metric=views&since=${thSinceSec}&until=${thUntilSec}&access_token=${encodeURIComponent(cred.accessToken)}`
        ).catch(() => null),
        fetchWithTimeout(
          `https://graph.threads.net/v1.0/me/threads_insights?metric=followers_count&access_token=${encodeURIComponent(cred.accessToken)}`
        ).catch(() => null)
      ]);
      let thViewDays = 0;
      if (thViewsRes?.ok) {
        const vj = (await thViewsRes.json().catch(() => ({}))) as {
          data?: Array<{ name: string; values?: Array<{ value?: unknown; end_time?: string }> }>;
        };
        const viewSeries = (vj.data ?? []).find((m) => m.name === 'views');
        if (!viewSeries) unavailable.push('daily views');
        for (const v of viewSeries?.values ?? []) {
          const value = returnedNumber(v.value);
          if (value === undefined || !v.end_time || !Number.isFinite(Date.parse(v.end_time))) continue;
          const providerDay = providerDayClosedBy(v.end_time);
          if (!providerDay) continue;
          upsertDailyPoint(workspace, brand.blogId, 'threads', providerDay, { impressions: value });
          thViewDays += 1;
        }
      } else {
        unavailable.push('daily views');
      }
      let thFollowers: number | undefined;
      if (thFollowersRes?.ok) {
        const fj = (await thFollowersRes.json().catch(() => ({}))) as {
          data?: Array<{ name: string; total_value?: { value?: unknown } }>;
        };
        thFollowers = returnedNumber((fj.data ?? []).find((m) => m.name === 'followers_count')?.total_value?.value);
      }
      if (thFollowers === undefined) unavailable.push('followers');
      else upsertDailyPoint(workspace, brand.blogId, 'threads', today, { followers: thFollowers });
      recordCoverage(thSnap, 'dated_provider_report', null, { objectsObserved: thViewDays, objectsCovered: thViewDays }, nowIso);
      recordSyncStatus(thSnap, nowIso, unavailable);
      return `${posts.length} Threads posts; ${thViewDays} days of account views imported, ${count(thFollowers, 'followers')} (reach, daily interactions and clicks are not provided)${partialNote(unavailable)}`;
    }

    if (network === 'pinterest') {
      const r = await fetchWithTimeout('https://api.pinterest.com/v5/user_account', {
        headers: { Authorization: `Bearer ${cred.accessToken}` }
      });
      if (!r.ok) return null;
      const j = (await r.json()) as { follower_count?: number; monthly_views?: number };
      const followers = returnedNumber(j.follower_count);
      if (followers === undefined) unavailable.push('followers');
      // monthly_views is a rolling 30-day profile statistic, not views earned today: keep it as a
      // named snapshot and never add it to the daily series or present it as reach.
      invalidateLegacyDailyFields(workspace, brand.blogId, 'pinterest', ['impressions', 'reach'], nowIso);
      const pinSnap = getNetworkSnapshot(workspace, brand.blogId, 'pinterest');
      if (typeof j.monthly_views === 'number' && Number.isFinite(j.monthly_views)) {
        recordMetricTotal(pinSnap, 'monthly_views', {
          metric: 'user_account.monthly_views',
          value: j.monthly_views,
          unit: 'views',
          kind: 'rolling',
          intervalStart: new Date(Date.now() - 30 * 86400000).toISOString(),
          intervalEnd: nowIso,
          observedAt: nowIso
        });
      }
      if (followers !== undefined) upsertDailyPoint(workspace, brand.blogId, 'pinterest', today, { followers });

      // Dated account analytics (same user_accounts:read scope): one fact per UTC day, final days only.
      let datedDays = 0;
      const startDate = new Date(Date.now() - 29 * 86400000).toISOString().slice(0, 10);
      const anRes = await fetchWithTimeout(
        `https://api.pinterest.com/v5/user_account/analytics?start_date=${startDate}&end_date=${today}&metric_types=IMPRESSION,ENGAGEMENT,OUTBOUND_CLICK`,
        { headers: { Authorization: `Bearer ${cred.accessToken}` } }
      ).catch(() => null);
      if (anRes?.ok) {
        const aj = (await anRes.json().catch(() => ({}))) as {
          all?: {
            daily_metrics?: Array<{
              data_status?: string;
              date?: string;
              metrics?: Record<string, number>;
            }>;
          };
        };
        for (const row of aj.all?.daily_metrics ?? []) {
          if (row.data_status !== 'READY' || !row.date || !/^\d{4}-\d{2}-\d{2}$/.test(row.date)) continue;
          const patch: { impressions?: number; interactions?: number; clicks?: number } = {};
          if (typeof row.metrics?.IMPRESSION === 'number') patch.impressions = row.metrics.IMPRESSION;
          if (typeof row.metrics?.ENGAGEMENT === 'number') patch.interactions = row.metrics.ENGAGEMENT;
          if (typeof row.metrics?.OUTBOUND_CLICK === 'number') patch.clicks = row.metrics.OUTBOUND_CLICK;
          if (Object.keys(patch).length === 0) continue;
          upsertDailyPoint(workspace, brand.blogId, 'pinterest', row.date, patch);
          datedDays += 1;
        }
        recordCoverage(
          pinSnap,
          'dated_provider_report',
          null,
          { objectsObserved: datedDays, objectsCovered: datedDays },
          nowIso
        );
      } else {
        unavailable.push('dated account analytics');
      }
      recordSyncStatus(pinSnap, nowIso, unavailable);
      return datedDays > 0
        ? `${count(followers, 'followers')}, ${datedDays} dated analytics days imported${partialNote(unavailable)}`
        : `${count(followers, 'followers')} (dated account analytics unavailable; monthly views kept as a rolling snapshot only)${partialNote(unavailable)}`;
    }

    if (network === 'twitch' && cred.accountId) {
      let clientId = '';
      let accessToken = cred.accessToken;
      if (cred.accessToken.includes(':')) {
        const parts = cred.accessToken.split(':', 2);
        clientId = parts[0].trim();
        accessToken = parts[1].trim();
      } else {
        const globalMeta = await params.repo.getGlobalMeta();
        clientId = resolveProviderCredentials('twitch', params.env, globalMeta).clientId;
      }
      if (!clientId) return null;
      const headers = { 'Client-Id': clientId, Authorization: `Bearer ${accessToken}` };
      const fRes = await fetchWithTimeout(
        `https://api.twitch.tv/helix/channels/followers?broadcaster_id=${encodeURIComponent(cred.accountId)}`,
        { headers }
      );
      // A failed followers request leaves the count unknown; it is never recorded as zero followers.
      let followers: number | undefined;
      if (fRes.ok) {
        const fj = (await fRes.json().catch(() => ({}))) as { total?: number };
        followers = returnedNumber(fj.total);
      }
      if (followers === undefined) unavailable.push('followers');
      const twVideosUrl = `https://api.twitch.tv/helix/videos?user_id=${encodeURIComponent(cred.accountId)}&first=10`;
      const vRes = await fetchWithTimeout(twVideosUrl, { headers });
      let viewsSum = 0;
      const TWITCH_RECENT_VOD_LIMIT = 10;
      // VOD view_count is a lifetime counter per video: snapshot it and expose only observed changes.
      invalidateLegacyDailyFields(workspace, brand.blogId, 'twitch', ['impressions', 'reach'], nowIso);
      const twSnap = getNetworkSnapshot(workspace, brand.blogId, 'twitch');
      const twDaily: { followers?: number; impressions?: number } = {};
      if (followers !== undefined) twDaily.followers = followers;
      let twCoverageNote = '';
      if (vRes.ok) {
        const vj = (await vRes.json()) as {
          data?: Array<{ id: string; title: string; created_at: string; view_count: number }>;
          pagination?: { cursor?: string };
        };
        const twFirstPage = vj.data ?? [];
        const twFirstPageIds = new Set(twFirstPage.map((v) => v.id));
        const twOlder = await continuePostInventory({
          workspace,
          blogId: brand.blogId,
          network: 'twitch',
          nowIso,
          firstPage: { items: twFirstPage, next: vj.pagination?.cursor || null },
          fetchPage: async (cursor) => {
            const res = await fetchWithTimeout(`${twVideosUrl}&after=${encodeURIComponent(cursor)}`, { headers });
            if (!res.ok) return null;
            const page = (await res.json()) as typeof vj;
            return { items: page.data ?? [], next: page.pagination?.cursor || null };
          },
          timeOf: (v) => v.created_at,
          idOf: (v) => v.id
        });
        const posts: EvolutionPostRow[] = [...twFirstPage, ...twOlder].map((v) => {
          // the lifetime-views total stays the sum of the newest page (recent VODs), as before
          if (twFirstPageIds.has(v.id)) viewsSum += Number(v.view_count || 0);
          return buildPostRow(
            {
              id: `ext-tw-${v.id}`,
              blogId: brand.blogId,
              network: 'twitch',
              title: v.title.slice(0, 96),
              publishedAt: (v.created_at || nowIso).slice(0, 10),
              publishedTime: v.created_at,
              format: 'VOD'
            },
            {
              // lifetime VOD views; Twitch reports no unique reach, clicks or reactions for a VOD
              impressions: Number(v.view_count || 0),
              impressionsUnit: 'views',
              followersAtSync: followers ?? null,
              source: 'twitch:helix/videos',
              observedAt: nowIso
            }
          );
        });
        await persistObservedPosts(posts);
        recordMetricTotal(twSnap, 'recent_vod_lifetime_views', {
          metric: 'videos.view_count (sum of recent VODs)',
          value: viewsSum,
          unit: 'views',
          kind: 'lifetime',
          intervalStart: null,
          intervalEnd: nowIso,
          observedAt: nowIso
        });
        const twDelta = observeCounters(
          twSnap,
          today,
          nowIso,
          (vj.data ?? []).map((v) => ({ id: `video:${v.id}`, values: { views: Number(v.view_count || 0) } }))
        );
        recordCoverage(twSnap, 'recent_objects', TWITCH_RECENT_VOD_LIMIT, twDelta, nowIso);
        if (typeof twDelta.delta.views === 'number') twDaily.impressions = twDelta.delta.views;
        twCoverageNote = ` (${describeCoverage(twDelta, 'VODs', TWITCH_RECENT_VOD_LIMIT)})`;
      } else {
        unavailable.push('VOD views');
      }
      upsertDailyPoint(workspace, brand.blogId, 'twitch', today, twDaily);
      recordSyncStatus(twSnap, nowIso, unavailable);
      return `${count(followers, 'followers')}, ${viewsSum.toLocaleString()} lifetime VOD views${twCoverageNote}${partialNote(unavailable)}`;
    }

    if (network === 'gmb') {
      const gmbSnap = getNetworkSnapshot(workspace, brand.blogId, 'gmb');
      let locationName = cred.accountId?.startsWith('locations/') ? cred.accountId : '';
      if (!locationName) {
        const discovered = await discoverGoogleBusinessLocation(cred.accessToken);
        if (!discovered) {
          recordSyncStatus(gmbSnap, nowIso, ['impressions', 'clicks', 'interactions']);
          return 'Google Business Profile connected without an accessible location (verify GBP API access approval or business location ownership, then sync again)';
        }
        locationName = discovered.locationName;
        cred.accountId = locationName;
        cred.accountHandle = discovered.title;
        cred.updatedAt = nowIso;
        await params.repo.saveOAuthCredential(cred);
        beginMetricAccount(workspace, brand, 'gmb', locationName, discovered.title, nowIso);
        brand.connections.gmb.accountId = locationName;
        brand.connections.gmb.accountHandle = discovered.title;
      }

      const untilDate = today;
      const sinceDate = shiftIsoDate(today, -29);
      const [sy, sm, sd] = sinceDate.split('-').map(Number);
      const [ey, em, ed] = untilDate.split('-').map(Number);
      const perfUrl = new URL(
        `https://businessprofileperformance.googleapis.com/v1/${locationName}:fetchMultiDailyMetricsTimeSeries`
      );
      const metricNames = [
        'BUSINESS_IMPRESSIONS_DESKTOP_MAPS',
        'BUSINESS_IMPRESSIONS_DESKTOP_SEARCH',
        'BUSINESS_IMPRESSIONS_MOBILE_MAPS',
        'BUSINESS_IMPRESSIONS_MOBILE_SEARCH',
        'WEBSITE_CLICKS',
        'CALL_CLICKS',
        'BUSINESS_DIRECTION_REQUESTS',
        'BUSINESS_CONVERSATIONS'
      ];
      for (const m of metricNames) perfUrl.searchParams.append('dailyMetrics', m);
      perfUrl.searchParams.set('daily_range.start_date.year', String(sy));
      perfUrl.searchParams.set('daily_range.start_date.month', String(sm));
      perfUrl.searchParams.set('daily_range.start_date.day', String(sd));
      perfUrl.searchParams.set('daily_range.end_date.year', String(ey));
      perfUrl.searchParams.set('daily_range.end_date.month', String(em));
      perfUrl.searchParams.set('daily_range.end_date.day', String(ed));

      const perfRes = await fetchWithTimeout(perfUrl.toString(), {
        headers: { Authorization: `Bearer ${cred.accessToken}` }
      });
      if (!perfRes.ok) {
        if (perfRes.status === 401 || perfRes.status === 403 || perfRes.status === 429) {
          recordSyncStatus(gmbSnap, nowIso, ['impressions', 'clicks', 'interactions']);
          return `Google Business Profile Performance API unavailable (HTTP ${perfRes.status}; verify GBP API approval/quota or reconnect Google Business Profile)`;
        }
        return null;
      }

      const perfJson = (await perfRes.json().catch(() => ({}))) as {
        multiDailyMetricTimeSeries?: Array<{
          dailyMetricTimeSeries?: Array<{
            dailyMetric?: string;
            timeSeries?: {
              datedValues?: Array<{
                date?: { year?: number; month?: number; day?: number };
                value?: string | number;
              }>;
            };
          }>;
        }>;
      };

      const byDay = new Map<string, { impressions: number; clicks: number; interactions: number; hasImpr: boolean; hasClicks: boolean; hasInter: boolean }>();
      const IMPR_METRICS = new Set([
        'BUSINESS_IMPRESSIONS_DESKTOP_MAPS',
        'BUSINESS_IMPRESSIONS_DESKTOP_SEARCH',
        'BUSINESS_IMPRESSIONS_MOBILE_MAPS',
        'BUSINESS_IMPRESSIONS_MOBILE_SEARCH'
      ]);
      const CLICK_METRICS = new Set(['WEBSITE_CLICKS', 'CALL_CLICKS', 'BUSINESS_DIRECTION_REQUESTS']);
      const INTER_ONLY_METRICS = new Set(['BUSINESS_CONVERSATIONS']);

      for (const group of perfJson.multiDailyMetricTimeSeries ?? []) {
        for (const series of group.dailyMetricTimeSeries ?? []) {
          const metric = series.dailyMetric || '';
          for (const entry of series.timeSeries?.datedValues ?? []) {
            const y = entry.date?.year;
            const m = entry.date?.month;
            const d = entry.date?.day;
            if (!y || !m || !d) continue;
            const val = returnedNumber(entry.value);
            if (val === undefined) continue;
            const isoDay = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
            const cur = byDay.get(isoDay) ?? {
              impressions: 0,
              clicks: 0,
              interactions: 0,
              hasImpr: false,
              hasClicks: false,
              hasInter: false
            };
            if (IMPR_METRICS.has(metric)) {
              cur.impressions += val;
              cur.hasImpr = true;
            } else if (CLICK_METRICS.has(metric)) {
              cur.clicks += val;
              cur.interactions += val;
              cur.hasClicks = true;
              cur.hasInter = true;
            } else if (INTER_ONLY_METRICS.has(metric)) {
              cur.interactions += val;
              cur.hasInter = true;
            }
            byDay.set(isoDay, cur);
          }
        }
      }

      let totalImpr = 0;
      let totalClicks = 0;
      for (const [date, stats] of Array.from(byDay.entries()).sort((a, b) => a[0].localeCompare(b[0]))) {
        const patch: { impressions?: number; clicks?: number; interactions?: number } = {};
        if (stats.hasImpr) {
          patch.impressions = stats.impressions;
          totalImpr += stats.impressions;
        }
        if (stats.hasClicks) {
          patch.clicks = stats.clicks;
          totalClicks += stats.clicks;
        }
        if (stats.hasInter) patch.interactions = stats.interactions;
        if (Object.keys(patch).length > 0) {
          upsertDailyPoint(workspace, brand.blogId, 'gmb', date, patch);
        }
      }
      recordSyncStatus(gmbSnap, nowIso, unavailable);
      return `${totalImpr.toLocaleString('en-US')} Search & Maps impressions (${byDay.size} days, ${totalClicks.toLocaleString('en-US')} clicks)${partialNote(unavailable)}`;
    }

    if (network === 'tiktokAds') {
      const ttAdsSnap = getNetworkSnapshot(workspace, brand.blogId, 'tiktokAds');
      const ttAdsCfg = resolveTikTokAdsCredentials(params.env);
      const advertiserId = cred.accountId && /^\d+$/.test(cred.accountId.trim()) ? cred.accountId.trim() : '';
      if (!advertiserId) {
        recordSyncStatus(ttAdsSnap, nowIso, ['impressions', 'reach', 'clicks', 'interactions', 'campaigns']);
        return ttAdsCfg.configured
          ? 'TikTok Ads account is not linked to a TikTok Business Advertiser ID (reconnect TikTok Ads via Marketing API, then sync again)'
          : 'TikTok Ads analytics unavailable (configure TIKTOK_ADS_APP_ID + TIKTOK_ADS_APP_SECRET in Cloudflare secrets and reconnect TikTok Ads)';
      }

      const headers = { 'Access-Token': cred.accessToken };
      const untilDate = today;
      const sinceDate = shiftIsoDate(today, -29);
      let accountCurrency = '';

      const advRes = await fetchWithTimeout(
        `https://business-api.tiktok.com/open_api/v1.3/advertiser/info/?advertiser_ids=${encodeURIComponent(JSON.stringify([advertiserId]))}`,
        { headers }
      ).catch(() => null);
      if (advRes?.ok) {
        const advJson = (await advRes.json().catch(() => ({}))) as {
          data?: { list?: Array<{ currency?: string; name?: string }> };
        };
        const adv = advJson.data?.list?.[0];
        if (adv?.currency) accountCurrency = adv.currency.trim().toUpperCase();
        if (adv?.name) brand.connections.tiktokAds.accountHandle = adv.name;
      }

      const dailyUrl = new URL('https://business-api.tiktok.com/open_api/v1.3/report/integrated/get/');
      dailyUrl.searchParams.set('advertiser_id', advertiserId);
      dailyUrl.searchParams.set('report_type', 'BASIC');
      dailyUrl.searchParams.set('data_level', 'AUCTION_ADVERTISER');
      dailyUrl.searchParams.set('dimensions', JSON.stringify(['stat_time_day']));
      dailyUrl.searchParams.set('metrics', JSON.stringify(['impressions', 'reach', 'clicks', 'spend', 'conversion']));
      dailyUrl.searchParams.set('start_date', sinceDate);
      dailyUrl.searchParams.set('end_date', untilDate);
      dailyUrl.searchParams.set('page_size', '100');

      const dailyRes = await fetchWithTimeout(dailyUrl.toString(), { headers });
      if (!dailyRes.ok) return null;
      const dailyJson = (await dailyRes.json().catch(() => ({}))) as {
        code?: number;
        message?: string;
        data?: {
          list?: Array<{
            dimensions?: { stat_time_day?: string };
            metrics?: { impressions?: string; reach?: string; clicks?: string; spend?: string; conversion?: string };
          }>;
        };
      };
      if (dailyJson.code && dailyJson.code !== 0) {
        recordSyncStatus(ttAdsSnap, nowIso, ['impressions', 'reach', 'clicks', 'interactions', 'campaigns']);
        return `TikTok Marketing API rejected request (${dailyJson.message || `code ${dailyJson.code}`})`;
      }

      let totalImpr = 0;
      let insightDays = 0;
      for (const row of dailyJson.data?.list ?? []) {
        const date = row.dimensions?.stat_time_day?.slice(0, 10);
        if (!date) continue;
        const impr = returnedNumber(row.metrics?.impressions);
        const reach = returnedNumber(row.metrics?.reach);
        const clicks = returnedNumber(row.metrics?.clicks);
        const patch: { impressions?: number; reach?: number; clicks?: number; interactions?: number } = {};
        if (impr !== undefined) patch.impressions = impr;
        if (reach !== undefined) patch.reach = reach;
        if (clicks !== undefined) {
          patch.clicks = clicks;
          patch.interactions = clicks;
        }
        totalImpr += impr ?? 0;
        insightDays += 1;
        upsertDailyPoint(workspace, brand.blogId, 'tiktokAds', date, patch);
      }

      const campListUrl = new URL('https://business-api.tiktok.com/open_api/v1.3/campaign/get/');
      campListUrl.searchParams.set('advertiser_id', advertiserId);
      campListUrl.searchParams.set('page_size', '100');

      const campDailyUrl = new URL('https://business-api.tiktok.com/open_api/v1.3/report/integrated/get/');
      campDailyUrl.searchParams.set('advertiser_id', advertiserId);
      campDailyUrl.searchParams.set('report_type', 'BASIC');
      campDailyUrl.searchParams.set('data_level', 'AUCTION_CAMPAIGN');
      campDailyUrl.searchParams.set('dimensions', JSON.stringify(['campaign_id', 'stat_time_day']));
      campDailyUrl.searchParams.set(
        'metrics',
        JSON.stringify(['spend', 'impressions', 'clicks', 'conversion', 'total_complete_payment_value'])
      );
      campDailyUrl.searchParams.set('start_date', sinceDate);
      campDailyUrl.searchParams.set('end_date', untilDate);
      campDailyUrl.searchParams.set('page_size', '1000');

      const [campRes, campDailyRes] = await Promise.all([
        fetchWithTimeout(campListUrl.toString(), { headers }).catch(() => null),
        fetchWithTimeout(campDailyUrl.toString(), { headers }).catch(() => null)
      ]);

      let campaignsSynced = 0;
      if (campRes?.ok) {
        const campJson = (await campRes.json().catch(() => ({}))) as {
          code?: number;
          data?: {
            list?: Array<{
              campaign_id?: string;
              campaign_name?: string;
              objective_type?: string;
              operation_status?: string;
              budget?: number | string;
            }>;
          };
        };
        const dailyByCamp = new Map<
          string,
          Map<string, { date: string; spend: number; impressions: number; clicks: number; conversions: number; revenue: number }>
        >();
        if (campDailyRes?.ok) {
          const cdJson = (await campDailyRes.json().catch(() => ({}))) as {
            data?: {
              list?: Array<{
                dimensions?: { campaign_id?: string; stat_time_day?: string };
                metrics?: {
                  spend?: string;
                  impressions?: string;
                  clicks?: string;
                  conversion?: string;
                  total_complete_payment_value?: string;
                };
              }>;
            };
          };
          for (const row of cdJson.data?.list ?? []) {
            const cid = row.dimensions?.campaign_id ? String(row.dimensions.campaign_id) : '';
            const date = row.dimensions?.stat_time_day?.slice(0, 10) || '';
            if (!cid || !date) continue;
            const map = dailyByCamp.get(cid) ?? new Map();
            dailyByCamp.set(cid, map);
            map.set(date, {
              date,
              spend: Number((returnedNumber(row.metrics?.spend) ?? 0).toFixed(2)),
              impressions: returnedNumber(row.metrics?.impressions) ?? 0,
              clicks: returnedNumber(row.metrics?.clicks) ?? 0,
              conversions: Number((returnedNumber(row.metrics?.conversion) ?? 0).toFixed(2)),
              revenue: Number((returnedNumber(row.metrics?.total_complete_payment_value) ?? 0).toFixed(2))
            });
          }
        } else {
          unavailable.push('campaign daily breakdown');
        }

        const generationId = randomToken('ttads', 6);
        for (const c of campJson.data?.list ?? []) {
          if (!c.campaign_id) continue;
          const extId = String(c.campaign_id);
          const freshDaily = Array.from(dailyByCamp.get(extId)?.values() ?? []).sort((a, b) =>
            a.date.localeCompare(b.date)
          );
          const spend = Number(freshDaily.reduce((s, p) => s + p.spend, 0).toFixed(2));
          const impressions = freshDaily.reduce((s, p) => s + p.impressions, 0);
          const clicks = freshDaily.reduce((s, p) => s + p.clicks, 0);
          const conversions = Number(freshDaily.reduce((s, p) => s + p.conversions, 0).toFixed(2));
          const revenue = Number(freshDaily.reduce((s, p) => s + p.revenue, 0).toFixed(2));
          const id = `tiktok-${brand.blogId}-${extId}`;
          const idx = workspace.adCampaigns.findIndex(
            (a) => a.blogId === brand.blogId && a.platform === 'tiktokAds' && (a.id === id || a.externalId === extId)
          );
          const existing = idx >= 0 ? workspace.adCampaigns[idx] : undefined;
          const mergedDaily = new Map<string, { date: string; spend: number; impressions: number; clicks: number; conversions: number | null; revenue: number | null }>();
          for (const pt of existing?.dailyMetrics ?? []) mergedDaily.set(pt.date, pt);
          for (const pt of freshDaily) mergedDaily.set(pt.date, pt);
          const record = {
            id,
            externalId: extId,
            source: 'imported' as const,
            providerManageUrl: 'https://ads.tiktok.com/',
            ...(accountCurrency ? { currency: accountCurrency } : existing?.currency ? { currency: existing.currency } : {}),
            blogId: brand.blogId,
            platform: 'tiktokAds' as const,
            name: (c.campaign_name || `Campaign ${extId}`).trim(),
            objective: (c.objective_type || 'TRAFFIC').trim(),
            status: (c.operation_status === 'ENABLE' ? 'ACTIVE' : 'PAUSED') as 'ACTIVE' | 'PAUSED',
            dailyBudget: Number((returnedNumber(c.budget) ?? 0).toFixed(2)),
            spend,
            impressions,
            clicks,
            conversions,
            revenue,
            conversionDefinition: 'tiktok_ads:conversion',
            metricsWindow: { since: sinceDate, until: untilDate, preset: 'last_30d' as const },
            metricsAsOf: nowIso,
            importGeneration: generationId,
            dailyMetrics: Array.from(mergedDaily.values()).sort((a, b) => a.date.localeCompare(b.date)).slice(-90)
          };
          if (idx >= 0) workspace.adCampaigns[idx] = { ...existing, ...record };
          else workspace.adCampaigns.unshift(record);
          campaignsSynced += 1;
        }
        brand.tiktokAdsImport = {
          generationId,
          completedAt: nowIso,
          since: sinceDate,
          until: untilDate,
          preset: 'last_30d',
          campaigns: campaignsSynced
        };
      } else {
        unavailable.push('campaigns');
      }
      recordSyncStatus(ttAdsSnap, nowIso, unavailable);
      return `${totalImpr.toLocaleString('en-US')} TikTok ad impressions (${insightDays} days), ${campaignsSynced} campaigns synced${partialNote(unavailable)}`;
    }

    if (network === 'linkedin') {
      const liSnap = getNetworkSnapshot(workspace, brand.blogId, 'linkedin');
      let orgUrn = cred.accountId?.startsWith('urn:li:organization:') ? cred.accountId : '';
      if (!orgUrn && params.env?.LINKEDIN_COMMUNITY_CLIENT_ID?.trim()) {
        const discovered = await discoverLinkedInOrganization(cred.accessToken, params.env);
        if (discovered) {
          orgUrn = discovered.orgUrn;
          cred.accountId = orgUrn;
          cred.accountHandle = discovered.name;
          cred.updatedAt = nowIso;
          await params.repo.saveOAuthCredential(cred);
          beginMetricAccount(workspace, brand, 'linkedin', orgUrn, discovered.name, nowIso);
          brand.connections.linkedin.accountId = orgUrn;
          brand.connections.linkedin.accountHandle = discovered.name;
        }
      }

      if (orgUrn) {
        const headers = {
          Authorization: `Bearer ${cred.accessToken}`,
          'Linkedin-Version': resolveLinkedInApiVersion(params.env),
          'X-Restli-Protocol-Version': '2.0.0'
        };
        const endMs = Date.parse(`${today}T23:59:59.999Z`);
        const startMs = Date.parse(`${shiftIsoDate(today, -29)}T00:00:00.000Z`);
        const statsUrl =
          `https://api.linkedin.com/rest/organizationalEntityShareStatistics?q=organizationalEntity` +
          `&organizationalEntity=${encodeURIComponent(orgUrn)}` +
          `&timeIntervals.timeGranularityType=DAY` +
          `&timeIntervals.timeRange.start=${startMs}&timeIntervals.timeRange.end=${endMs}`;
        const followersUrl = `https://api.linkedin.com/rest/networkSizes/${encodeURIComponent(orgUrn)}?edgeType=COMPANY_FOLLOWED_BY_MEMBER`;

        const [statsRes, folRes] = await Promise.all([
          fetchWithTimeout(statsUrl, { headers }).catch(() => null),
          fetchWithTimeout(followersUrl, { headers }).catch(() => null)
        ]);

        let followers: number | undefined;
        if (folRes?.ok) {
          const fj = (await folRes.json().catch(() => ({}))) as { firstDegreeSize?: number };
          followers = returnedNumber(fj.firstDegreeSize);
        }
        if (followers === undefined) unavailable.push('followers');

        let totalImpr = 0;
        let syncedDays = 0;
        if (statsRes?.ok) {
          const sj = (await statsRes.json().catch(() => ({}))) as {
            elements?: Array<{
              timeRange?: { start?: number };
              totalShareStatistics?: {
                impressionCount?: number;
                uniqueImpressionsCount?: number;
                clickCount?: number;
                likeCount?: number;
                commentCount?: number;
                shareCount?: number;
              };
            }>;
          };
          for (const el of sj.elements ?? []) {
            const startTs = el.timeRange?.start;
            if (typeof startTs !== 'number' || !Number.isFinite(startTs)) continue;
            const day = new Date(startTs).toISOString().slice(0, 10);
            const st = el.totalShareStatistics;
            if (!st) continue;
            const impr = returnedNumber(st.impressionCount);
            const reach = returnedNumber(st.uniqueImpressionsCount);
            const clicks = returnedNumber(st.clickCount);
            const likes = returnedNumber(st.likeCount) ?? 0;
            const comments = returnedNumber(st.commentCount) ?? 0;
            const shares = returnedNumber(st.shareCount) ?? 0;
            const patch: { impressions?: number; reach?: number; clicks?: number; interactions?: number } = {};
            if (impr !== undefined) {
              patch.impressions = impr;
              totalImpr += impr;
            }
            if (reach !== undefined) patch.reach = reach;
            if (clicks !== undefined) patch.clicks = clicks;
            if (
              st.likeCount !== undefined ||
              st.commentCount !== undefined ||
              st.shareCount !== undefined ||
              st.clickCount !== undefined
            ) {
              patch.interactions = likes + comments + shares + (clicks ?? 0);
            }
            if (Object.keys(patch).length > 0) {
              upsertDailyPoint(workspace, brand.blogId, 'linkedin', day, patch);
              syncedDays += 1;
            }
          }
        } else {
          unavailable.push('daily share statistics');
        }
        if (followers !== undefined) {
          upsertDailyPoint(workspace, brand.blogId, 'linkedin', today, { followers });
        }
        recordSyncStatus(liSnap, nowIso, unavailable);
        return `${count(followers, 'followers')}, ${totalImpr.toLocaleString('en-US')} impressions (${syncedDays} days)${partialNote(unavailable)}`;
      }

      const r = await fetchWithTimeout('https://api.linkedin.com/v2/userinfo', {
        headers: { Authorization: `Bearer ${cred.accessToken}` }
      });
      if (!r.ok) return null;
      // /v2/userinfo proves the member identity only; it carries no analytics.
      const liUnavailable = ['impressions', 'reach', 'interactions', 'clicks', 'followers'];
      recordSyncStatus(liSnap, nowIso, liUnavailable);
      return `LinkedIn profile verified; analytics unavailable (${analyticsImportReason('linkedin')})`;
    }
  } catch {
    return null;
  }

  return null;
}

export { mergeSyncedBrandState } from './sync/brandStateMerge.js';
export {
  getProviderManageUrl,
  isImportedAdCampaign,
  reconcileRemoteAdCampaignState,
  updateRemoteAdCampaign
} from './sync/remoteAdCampaigns.js';

export async function syncBrandChannelMetrics(params: {
  repo: PlatformRepository;
  env?: EdgeEnv;
  workspace: BeeloftDatabase;
  brand: Brand;
  onlyNetwork?: NetworkKey;
  rebackfill?: boolean;
}): Promise<ChannelSyncSummary> {
  const syncedNetworks: string[] = [];
  const skippedNetworks: string[] = [];
  const partialNetworks: string[] = [];
  const details: Record<string, string> = {};
  const nowIso = new Date().toISOString();

  const targetConnections = Object.values(params.brand.connections).filter((conn) => {
    if (!conn.connected) return false;
    if (params.onlyNetwork && conn.network !== params.onlyNetwork) return false;
    return true;
  });
  const remoteChannelCount = targetConnections.filter(
    (conn) => conn.network !== 'web' && (!hasNoAnalyticsImport(conn.network) || conn.network === 'linkedin')
  ).length;
  const skipHistoricalBackfill = !params.onlyNetwork && remoteChannelCount > 1;

  for (const conn of targetConnections) {
    if (conn.network === 'web') {
      // One filtered count over the brand and range; a capped row sample filtered afterwards
      // under-reports busy sites and can report zero behind newer internal events (#143).
      const hits = await params.repo.countBrandWebEvents(
        params.brand.blogId,
        new Date(Date.now() - 30 * 86400000).toISOString()
      );
      syncedNetworks.push('web');
      details.web = `${hits} website events recorded in the last 30 days`;
      conn.lastSync = nowIso;
      continue;
    }

    if (hasNoAnalyticsImport(conn.network) && conn.network !== 'linkedin') {
      // No sync branch exists for these channels: say so instead of implying a provider failure.
      skippedNetworks.push(conn.network);
      details[conn.network] = `Analytics unavailable: ${analyticsImportReason(conn.network)}`;
      continue;
    }

    const stored = await params.repo.getOAuthCredential(params.brand.blogId, conn.network);
    if (!stored?.accessToken) {
      conn.verified = false;
      conn.authMode = 'unverified';
      skippedNetworks.push(conn.network);
      details[conn.network] = 'Missing real OAuth2/API credential. Reconnect with real account.';
      continue;
    }

    const resultDetail = await syncSingleChannel({
      repo: params.repo,
      env: params.env,
      workspace: params.workspace,
      brand: params.brand,
      network: conn.network,
      cred: stored,
      skipHistoricalBackfill,
      rebackfill: params.rebackfill
    });

    if (resultDetail) {
      conn.verified = true;
      conn.lastSync = nowIso;
      syncedNetworks.push(conn.network);
      details[conn.network] = resultDetail;
      const status = params.workspace.metricSnapshots?.[String(params.brand.blogId)]?.[conn.network]?.lastSync;
      if (status && status.at >= nowIso && status.status === 'partial') partialNetworks.push(conn.network);
    } else {
      skippedNetworks.push(conn.network);
      details[conn.network] = 'Upstream API did not return stats (check token scope or expiry).';
    }
  }

  return { syncedNetworks, skippedNetworks, partialNetworks, details };
}

export async function verifyLiveWebsiteTracker(params: {
  rawUrl: string;
  trackingKey: string;
}): Promise<WebsiteVerificationResult> {
  const normalizedInput = /^https?:\/\//i.test(params.rawUrl.trim())
    ? params.rawUrl.trim()
    : `https://${params.rawUrl.trim()}`;
  const safeUrl = sanitizePublicHttpsUrl(normalizedInput);
  if (!safeUrl) {
    return {
      url: normalizedInput,
      domain: '',
      reachable: false,
      statusCode: 0,
      pageTitle: null,
      trackerDetected: false,
      keyMatched: false,
      trackingKey: params.trackingKey,
      error: 'Enter a valid public https:// website domain (localhost and private IPs are blocked).'
    };
  }

  let currentUrl = safeUrl;
  const maxRedirectHops = 2;

  try {
    const signal = AbortSignal.timeout(8000);
    let finalRes: Response | null = null;
    for (let hop = 0; hop <= maxRedirectHops; hop += 1) {
      const res = await requestPublicHttps(currentUrl, { signal });
      if (res.status >= 300 && res.status < 400) {
        await res.body?.cancel();
        const location = res.headers.get('location')?.trim();
        if (!location) {
          return {
            url: currentUrl,
            domain: new URL(currentUrl).hostname,
            reachable: false,
            statusCode: res.status,
            pageTitle: null,
            trackerDetected: false,
            keyMatched: false,
            trackingKey: params.trackingKey,
            error: 'Website returned a redirect without a Location header.'
          };
        }

        let resolvedTarget = '';
        try {
          resolvedTarget = new URL(location, currentUrl).toString();
        } catch {
          return {
            url: currentUrl,
            domain: new URL(currentUrl).hostname,
            reachable: false,
            statusCode: res.status,
            pageTitle: null,
            trackerDetected: false,
            keyMatched: false,
            trackingKey: params.trackingKey,
            error: 'Website redirect target URL is invalid.'
          };
        }

        const safeRedirectUrl = sanitizePublicHttpsUrl(resolvedTarget);
        if (!safeRedirectUrl) {
          return {
            url: currentUrl,
            domain: new URL(currentUrl).hostname,
            reachable: false,
            statusCode: res.status,
            pageTitle: null,
            trackerDetected: false,
            keyMatched: false,
            trackingKey: params.trackingKey,
            error: 'Website redirect target is blocked by SSRF policy (only public https:// hosts are allowed).'
          };
        }

        if (hop === maxRedirectHops) {
          return {
            url: currentUrl,
            domain: new URL(currentUrl).hostname,
            reachable: false,
            statusCode: res.status,
            pageTitle: null,
            trackerDetected: false,
            keyMatched: false,
            trackingKey: params.trackingKey,
            error: 'Website exceeded maximum allowed redirects.'
          };
        }

        currentUrl = safeRedirectUrl;
        continue;
      }

      finalRes = res;
      break;
    }

    if (!finalRes) {
      return {
        url: currentUrl,
        domain: new URL(currentUrl).hostname,
        reachable: false,
        statusCode: 0,
        pageTitle: null,
        trackerDetected: false,
        keyMatched: false,
        trackingKey: params.trackingKey,
        error: 'Unable to complete website verification request.'
      };
    }

    const html = new TextDecoder().decode(await readBoundedBody(finalRes, 512 * 1024));
    const titleMatch = html.match(/<title[^>]*>([^<]{1,180})<\/title>/i);
    const pageTitle = titleMatch ? titleMatch[1].trim() : null;
    const scripts = html.replace(/<!--[\s\S]*?-->/g, '').match(/<script\b[^>]{1,4096}>/gi) ?? [];
    const trackers = scripts.filter(tag => /\ssrc\s*=\s*["'](?:https:\/\/[^/"']+)?\/tracker\.js(?:\?[^"']*)?["']/i.test(tag));
    const trackerDetected = trackers.length > 0;
    const keyMatched = Boolean(params.trackingKey && trackers.some(tag =>
      /\sdata-key\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1] === params.trackingKey));

    return {
      url: currentUrl,
      domain: new URL(currentUrl).hostname,
      reachable: finalRes.ok,
      statusCode: finalRes.status,
      pageTitle,
      trackerDetected,
      keyMatched,
      trackingKey: params.trackingKey
    };
  } catch (err) {
    return {
      url: currentUrl,
      domain: new URL(currentUrl).hostname,
      reachable: false,
      statusCode: 0,
      pageTitle: null,
      trackerDetected: false,
      keyMatched: false,
      trackingKey: params.trackingKey,
      error: err instanceof Error ? err.message : 'Unable to fetch website HTML.'
    };
  }
}
