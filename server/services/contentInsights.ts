import { chooseUnit, score, peerEvidence } from './postEvidence.js';
import type {
  BeeloftDatabase,
  Brand,
  EvolutionAccountActivitySection,
  EvolutionAutoHashtagRow,
  EvolutionCommunityDailyPoint,
  EvolutionCommunitySection,
  EvolutionCompareMetric,
  EvolutionCompareSummary,
  EvolutionContentDailyPoint,
  EvolutionContentGroup,
  EvolutionDeepDiveData,
  EvolutionDeepDiveSectionKey,
  EvolutionDemographicsSection,
  EvolutionExploreInsights,
  EvolutionInsightHeatmapCell,
  EvolutionInsightOutlier,
  EvolutionPostRow,
  NetworkKey,
  PlatformRepository
} from '../types.js';
import { validateSlot } from './analyticsEvidence.js';
import { fieldMeasured } from './metricCoverage.js';
import { compareAccountDays, measuredTotal, computeCanonicalBrandMetrics, type CanonicalBrandMetrics } from './analyticsMetrics.js';
import { connectedAccountKey } from './metricAccounts.js';
import { instagramCoverageNotice } from './metricSnapshots.js';
import { postInventoryNotice, readPostWindow, describePostInventoryCoverage, postLocalDate, selectPostsPublishedInWindow } from './postInventory.js';
import { presentPostRows } from './postMetrics.js';
import { fastZoneOffsetMinutes } from './reportingDay.js';
import { resolveSafeTimeZone } from './timezone.js';

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const HOUR_RANGES = ['00:00-04:00', '04:00-08:00', '08:00-12:00', '12:00-16:00', '16:00-20:00', '20:00-24:00'] as const;

function enumerateDates(dateFrom: string, dateTo: string): string[] {
  const out: string[] = [];
  const startMs = Date.parse(`${dateFrom}T00:00:00.000Z`);
  const endMs = Date.parse(`${dateTo}T00:00:00.000Z`);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) return out;
  for (let ms = startMs, n = 0; ms <= endMs && n < 370; ms += 86400000, n += 1) {
    out.push(new Date(ms).toISOString().slice(0, 10));
  }
  return out;
}

function sumNullable(values: Array<number | null | undefined>): number | null {
  let total = 0;
  let seen = 0;
  for (const v of values) {
    if (typeof v === 'number' && Number.isFinite(v)) {
      total += v;
      seen += 1;
    }
  }
  return seen > 0 ? Number(total.toFixed(2)) : null;
}

function avgNullable(values: Array<number | null | undefined>): number | null {
  let total = 0;
  let seen = 0;
  for (const v of values) {
    if (typeof v === 'number' && Number.isFinite(v)) {
      total += v;
      seen += 1;
    }
  }
  return seen > 0 ? Number((total / seen).toFixed(2)) : null;
}

function medianOf(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

export function inferContentKind(row: EvolutionPostRow): 'post' | 'reel' | 'story' | 'collab' {
  if (row.contentKind) return row.contentKind;
  if (row.collaboratorHandle) return 'collab';
  const fmt = (row.format || '').toLowerCase();
  if (fmt.includes('story') || fmt.includes('stories')) return 'story';
  if (fmt.includes('reel')) return 'reel';
  return 'post';
}

function normalizedFormatLabel(row: EvolutionPostRow): string {
  const raw = (row.format || '').trim();
  const low = raw.toLowerCase();
  if (low === 'carousel_album' || low === 'carousel') return 'Carousel';
  if (low === 'image' || low === 'photo') return 'Image';
  if (low === 'video') return 'Video';
  if (low === 'reel' || low === 'reels') return 'Reel';
  if (low === 'story' || low === 'stories') return 'Story';
  if (low === 'album') return 'Album';
  return raw || 'Post';
}

function extractRawHashtags(text: string): string[] {
  const seen = new Map<string, string>();
  const re = /(^|[^\p{L}\p{N}_])#([\p{L}\p{N}_]{1,64})/gu;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const tag = m[2];
    const key = tag.toLowerCase();
    if (!seen.has(key)) seen.set(key, `#${tag}`);
  }
  return Array.from(seen.values());
}

const DAY_HOUR_FORMATTERS = new Map<string, Intl.DateTimeFormat>();
const MAX_DAY_HOUR_CACHE = 512;

function dayHourFormatterFor(timeZone: string): Intl.DateTimeFormat | null {
  const safeTz = resolveSafeTimeZone(timeZone);
  let fmt = DAY_HOUR_FORMATTERS.get(safeTz);
  if (!fmt) {
    try {
      fmt = new Intl.DateTimeFormat('en-US', {
        timeZone: safeTz,
        weekday: 'short',
        hour: '2-digit',
        hourCycle: 'h23'
      });
      if (DAY_HOUR_FORMATTERS.size >= MAX_DAY_HOUR_CACHE) DAY_HOUR_FORMATTERS.clear();
      DAY_HOUR_FORMATTERS.set(safeTz, fmt);
    } catch {
      return null;
    }
  }
  return fmt;
}

export function resolveLocalDayAndHour(iso: string | undefined, timeZone: string): { dayOfWeek: number; hour: number } | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  const safeTz = resolveSafeTimeZone(timeZone);
  const fastOff = fastZoneOffsetMinutes(ms, safeTz);
  if (fastOff !== null) {
    const shifted = new Date(ms + fastOff * 60000);
    return { dayOfWeek: shifted.getUTCDay(), hour: shifted.getUTCHours() };
  }
  const fmt = dayHourFormatterFor(safeTz);
  if (fmt) {
    const parts = fmt.formatToParts(new Date(ms));
    let wd = '';
    let hr = NaN;
    for (const p of parts) {
      if (p.type === 'weekday') wd = p.value;
      else if (p.type === 'hour') hr = Number(p.value);
    }
    const dayIdx = DAY_NAMES.indexOf(wd as (typeof DAY_NAMES)[number]);
    if (dayIdx >= 0 && Number.isFinite(hr)) return { dayOfWeek: dayIdx, hour: hr % 24 };
  }
  const d = new Date(ms);
  return { dayOfWeek: d.getUTCDay(), hour: d.getUTCHours() };
}

function buildContentGroup(
  kind: 'posts' | 'reels' | 'stories' | 'collabs',
  label: string,
  items: EvolutionPostRow[],
  dates: string[]
): EvolutionContentGroup {
  const days = Math.max(1, dates.length);
  const count = items.length;
  const viewsList = items.map((r) => (r.impressionsUnit === 'views' ? r.impressions : null));
  const imprList = items.map((r) => r.impressionsUnit === 'impressions' ? r.impressions : null);
  const reachList = items.map((r) => r.reach);
  const interList = items.map((r) => r.interactions ?? null);
  const erList = items.map((r) => r.engagementRate);

  const likes = sumNullable(items.map((r) => r.likes));
  const comments = sumNullable(items.map((r) => r.comments));
  const saved = sumNullable(items.map((r) => r.saved));
  const shares = sumNullable(items.map((r) => r.shares));
  const reposts = sumNullable(items.map((r) => r.reposts));
  const clicks = sumNullable(items.map((r) => r.clicks));
  const replies = sumNullable(items.map((r) => r.replies));

  const formatCounts = new Map<string, number>();
  for (const row of items) {
    const f = normalizedFormatLabel(row);
    formatCounts.set(f, (formatCounts.get(f) ?? 0) + 1);
  }
  const typeBreakdown = Array.from(formatCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([fLabel, c]) => ({
      label: fLabel,
      count: c,
      pct: count > 0 ? Number(((c / count) * 100).toFixed(1)) : 0
    }));

  const byDate = new Map<string, EvolutionPostRow[]>();
  for (const row of items) {
    const d = row.publishedAt.slice(0, 10);
    const list = byDate.get(d);
    if (list) list.push(row);
    else byDate.set(d, [row]);
  }

  const dailySeries: EvolutionContentDailyPoint[] = dates.map((date) => {
    const dayItems = byDate.get(date) ?? [];
    if (dayItems.length === 0) {
      return {
        date,
        count: 0,
        views: null,
        impressions: null,
        reach: null,
        avgReach: null,
        interactions: null,
        engagementRate: null,
        likes: null,
        comments: null,
        saved: null,
        shares: null,
        clicks: null
      };
    }
    return {
      date,
      count: dayItems.length,
      views: sumNullable(dayItems.map((r) => (r.impressionsUnit === 'views' ? r.impressions : null))),
      impressions: sumNullable(dayItems.map((r) => r.impressionsUnit === 'impressions' ? r.impressions : null)),
      reach: sumNullable(dayItems.map((r) => r.reach)),
      avgReach: avgNullable(dayItems.map((r) => r.reach)),
      interactions: sumNullable(dayItems.map((r) => r.interactions ?? null)),
      engagementRate: avgNullable(dayItems.map((r) => r.engagementRate)),
      likes: sumNullable(dayItems.map((r) => r.likes)),
      comments: sumNullable(dayItems.map((r) => r.comments)),
      saved: sumNullable(dayItems.map((r) => r.saved)),
      shares: sumNullable(dayItems.map((r) => r.shares)),
      clicks: sumNullable(dayItems.map((r) => r.clicks))
    };
  });

  return {
    kind,
    label,
    summary: {
      count,
      views: sumNullable(viewsList),
      impressions: sumNullable(imprList),
      reach: sumNullable(reachList),
      avgReachPerItem: avgNullable(reachList),
      interactions: sumNullable(interList),
      engagementRate: avgNullable(erList),
      avgWatchTimeSec: avgNullable(items.map((r) => r.avgWatchTimeSec))
    },
    interactions: { likes, comments, saved, shares, reposts, clicks, replies },
    cadence: {
      dailyLikes: likes !== null ? Number((likes / days).toFixed(2)) : null,
      likesPerItem: likes !== null && count > 0 ? Number((likes / count).toFixed(2)) : null,
      dailyComments: comments !== null ? Number((comments / days).toFixed(2)) : null,
      commentsPerItem: comments !== null && count > 0 ? Number((comments / count).toFixed(2)) : null,
      dailyItems: Number((count / days).toFixed(2))
    },
    typeBreakdown,
    dailySeries,
    items
  };
}

function buildAutoHashtags(items: EvolutionPostRow[]): EvolutionAutoHashtagRow[] {
  const buckets = new Map<
    string,
    {
      display: string;
      rows: EvolutionPostRow[];
    }
  >();
  for (const row of items) {
    const tags = extractRawHashtags(row.title || '');
    for (const tag of tags) {
      const key = tag.toLowerCase();
      const bucket = buckets.get(key) ?? { display: tag, rows: [] };
      bucket.rows.push(row);
      buckets.set(key, bucket);
    }
  }
  return Array.from(buckets.values())
    .map(({ display, rows }) => ({
      hashtag: display,
      postsCount: rows.length,
      views: sumNullable(rows.map((r) => (r.impressionsUnit === 'views' ? r.impressions : null))),
      impressions: sumNullable(rows.map((r) => r.impressionsUnit === 'impressions' ? r.impressions : null)),
      reach: sumNullable(rows.map((r) => r.reach)),
      likes: sumNullable(rows.map((r) => r.likes)),
      comments: sumNullable(rows.map((r) => r.comments)),
      shares: sumNullable(rows.map((r) => r.shares)),
      avgEngagementRate: avgNullable(rows.map((r) => r.engagementRate))
    }))
    .sort((a, b) => {
      const sa = a.views ?? a.impressions ?? a.reach ?? -1;
      const sb = b.views ?? b.impressions ?? b.reach ?? -1;
      return sb - sa || b.postsCount - a.postsCount || a.hashtag.localeCompare(b.hashtag);
    })
    .slice(0, 100);
}

export function postingSlots(items: EvolutionPostRow[], timeZone: string) {
  const scoreUnit = chooseUnit(items);
  const scoreOf = (row: EvolutionPostRow) => score(row, scoreUnit);
  const scoredItems = items
    .map((row) => ({ row, score: scoreOf(row) }))
    .filter((x): x is { row: EvolutionPostRow; score: number } => x.score !== null && x.score >= 0);

  const medianScore = medianOf(scoredItems.map((x) => x.score));

  // 1. Best Posting Time Heatmap (7 days x 6 four-hour blocks)
  const cellMap = new Map<string, { sum: number; count: number }>();
  for (const { row, score } of scoredItems) {
    const lh = resolveLocalDayAndHour(row.publishedTime, timeZone);
    if (!lh) continue;
    const hourBlock = Math.floor(lh.hour / 4);
    const key = `${lh.dayOfWeek}|${hourBlock}`;
    const cur = cellMap.get(key) ?? { sum: 0, count: 0 };
    cur.sum += score;
    cur.count += 1;
    cellMap.set(key, cur);
  }
  const bestTimeHeatmap: EvolutionInsightHeatmapCell[] = [];
  let bestSlot: EvolutionExploreInsights['bestSlot'] = null;
  let bestCell: { dayOfWeek: number; hourBlock: number; mean: number } | null = null;
  for (let dayOfWeek = 0; dayOfWeek < 7; dayOfWeek += 1) {
    for (let hourBlock = 0; hourBlock < 6; hourBlock += 1) {
      const stat = cellMap.get(`${dayOfWeek}|${hourBlock}`);
      const avgScore = stat && stat.count > 0 ? Math.round(stat.sum / stat.count) : null;
      bestTimeHeatmap.push({
        dayOfWeek,
        hourBlock,
        count: stat?.count ?? 0,
        avgScore,
        scoreUnit
      });
      if (!stat || avgScore === null) continue;
      const mean = stat.sum / stat.count;
      if (!bestCell || !bestSlot || mean > bestCell.mean || (mean === bestCell.mean && stat.count > bestSlot.count)) {
        bestCell = { dayOfWeek, hourBlock, mean };
        bestSlot = {
          dayLabel: DAY_NAMES[dayOfWeek],
          hourRange: HOUR_RANGES[hourBlock],
          avgScore,
          count: stat.count
        };
      }
    }
  }

  return { bestSlot, bestCell, bestTimeHeatmap, scoreUnit, scoreOf, medianScore, scoredItems };
}

function buildExploreInsights(
  items: EvolutionPostRow[],
  timeZone: string
): EvolutionExploreInsights {
  const { bestSlot, bestCell, bestTimeHeatmap, scoreUnit, scoreOf, medianScore, scoredItems } = postingSlots(items, timeZone);
  const timingEvidence=bestCell?validateSlot(items,scoreUnit,timeZone,bestCell.dayOfWeek,bestCell.hourBlock):undefined;
  const evidence = peerEvidence(items, scoreUnit);

  // 2. Format Winners with lift % vs channel median
  const byFormat = new Map<string, EvolutionPostRow[]>();
  for (const row of items) {
    const f = normalizedFormatLabel(row);
    const list = byFormat.get(f);
    if (list) list.push(row);
    else byFormat.set(f, [row]);
  }
  const formatWinners = Array.from(byFormat.entries())
    .map(([format, rows]) => {
      const avgScore = avgNullable(rows.map(scoreOf));
      const liftPct =
        avgScore !== null && medianScore !== null && medianScore > 0
          ? Number((((avgScore - medianScore) / medianScore) * 100).toFixed(1))
          : null;
      return {
        format,
        count: rows.length,
        avgScore: avgScore !== null ? Math.round(avgScore) : null,
        avgEngagementRate: avgNullable(rows.map((r) => r.engagementRate)),
        liftPct
      };
    })
    .sort((a, b) => (b.avgScore ?? -1) - (a.avgScore ?? -1) || b.count - a.count);

  // 3. Video / Reel Duration Sweet Spot
  const durationBuckets: Array<'<15s' | '15-30s' | '30-60s' | '60s+'> = ['<15s', '15-30s', '30-60s', '60s+'];
  const bucketRows = new Map<string, EvolutionPostRow[]>();
  for (const row of items) {
    if (typeof row.durationSec !== 'number' || !Number.isFinite(row.durationSec) || row.durationSec <= 0) continue;
    const b: '<15s' | '15-30s' | '30-60s' | '60s+' =
      row.durationSec < 15 ? '<15s' : row.durationSec < 30 ? '15-30s' : row.durationSec < 60 ? '30-60s' : '60s+';
    const list = bucketRows.get(b);
    if (list) list.push(row);
    else bucketRows.set(b, [row]);
  }
  const durationSweetSpot = durationBuckets
    .filter((b) => (bucketRows.get(b)?.length ?? 0) > 0)
    .map((bucket) => {
      const rows = bucketRows.get(bucket)!;
      const avgScore = avgNullable(rows.map(scoreOf));
      return {
        bucket,
        count: rows.length,
        avgScore: avgScore !== null ? Math.round(avgScore) : null,
        avgRetentionPct: avgNullable(rows.map((r) => r.retentionPct))
      };
    });

  // 4. Hashtag Lift
  const tagStats = new Map<string, { display: string; scores: number[]; members: EvolutionPostRow[] }>();
  for (const { row, score } of scoredItems) {
    for (const tag of extractRawHashtags(row.title || '')) {
      const key = tag.toLowerCase();
      const cur = tagStats.get(key) ?? { display: tag, scores: [], members: [] };
      cur.members.push(row);
      cur.scores.push(score);
      tagStats.set(key, cur);
    }
  }
  const hashtagLift = Array.from(tagStats.values())
    .map(({ display, scores, members }) => {
      const avgScore = Math.round(scores.reduce((s, v) => s + v, 0) / scores.length);
      const liftPct = evidence.lift(members);
      return { hashtag: display, postsCount: scores.length, avgScore, liftPct };
    })
    .sort((a, b) => b.avgScore - a.avgScore || b.postsCount - a.postsCount)
    .slice(0, 8);

  // 5. Outliers (>=1.5x median winners, <=0.5x median underperformers)
  const topOutliers: EvolutionInsightOutlier[] = [];
  const lowOutliers: EvolutionInsightOutlier[] = [];
  if (scoredItems.length >= 4) {
    const metricLabel = scoreUnit[0].toUpperCase() + scoreUnit.slice(1);
    for (const { row, score } of scoredItems) {
      const baseline = evidence.peers.get(row);
      if (!baseline || baseline.median <= 0) continue;
      const mult = Number((score / baseline.median).toFixed(2));
      if (score >= 1.5 * baseline.median) {
        topOutliers.push({
          id: row.id,
          title: row.title,
          publishedAt: row.publishedAt,
          contentKind: inferContentKind(row),
          format: normalizedFormatLabel(row),
          thumbnailUrl: row.thumbnailUrl ?? null,
          permalink: row.permalink ?? null,
          metricLabel,
          value: Math.round(score),
          medianBaseline: Math.round(baseline.median),
          multiplier: mult,
          reason: `${mult}x peer median ${metricLabel.toLowerCase()} (${Math.round(score).toLocaleString('en-US')} vs ${Math.round(baseline.median).toLocaleString('en-US')})`
        });
      } else if (score <= 0.5 * baseline.median) {
        lowOutliers.push({
          id: row.id,
          title: row.title,
          publishedAt: row.publishedAt,
          contentKind: inferContentKind(row),
          format: normalizedFormatLabel(row),
          thumbnailUrl: row.thumbnailUrl ?? null,
          permalink: row.permalink ?? null,
          metricLabel,
          value: Math.round(score),
          medianBaseline: Math.round(baseline.median),
          multiplier: mult,
          reason: `${mult}x of peer median ${metricLabel.toLowerCase()} (${Math.round(score).toLocaleString('en-US')} vs ${Math.round(baseline.median).toLocaleString('en-US')})`
        });
      }
    }
    topOutliers.sort((a, b) => b.multiplier - a.multiplier);
    lowOutliers.sort((a, b) => a.multiplier - b.multiplier);
  }

  // 6. Actionable factual takeaways
  const takeaways: string[] = [];
  const topFormat = formatWinners.find((f) => f.avgScore !== null);
  if (topFormat && formatWinners.length > 1 && topFormat.liftPct !== null && topFormat.liftPct > 0) {
    takeaways.push(
      `${topFormat.format} leads by +${topFormat.liftPct}% over channel median (avg ${topFormat.avgScore?.toLocaleString('en-US')} ${scoreUnit} across ${topFormat.count} items).`
    );
  }
  if (timingEvidence?.supported && bestSlot && bestSlot.count >= 3 && bestSlot.avgScore > 0) {
    takeaways.push(
      `Strongest publishing window: ${bestSlot.dayLabel} ${bestSlot.hourRange} (avg ${bestSlot.avgScore.toLocaleString('en-US')} ${scoreUnit} across ${bestSlot.count} posts).`
    );
  }
  const bestDuration = [...durationSweetSpot]
    .filter((d) => d.avgScore !== null)
    .sort((a, b) => (b.avgScore ?? 0) - (a.avgScore ?? 0))[0];
  if (bestDuration) {
    takeaways.push(
      `Top video duration bracket: ${bestDuration.bucket} (avg ${bestDuration.avgScore?.toLocaleString('en-US')} ${scoreUnit}${bestDuration.avgRetentionPct !== null ? `, ${bestDuration.avgRetentionPct}% retention` : ''}).`
    );
  }
  if (topOutliers[0]) {
    takeaways.push(
      `Breakout piece "${topOutliers[0].title.slice(0, 48)}" reached ${topOutliers[0].multiplier}x its matched peer median.`
    );
  }

  return {
    sampleSize: scoredItems.length,
    scoreUnit,
    medianScore: medianScore !== null ? Math.round(medianScore) : null,
    bestTimeHeatmap,
    timingEvidence,
    bestSlot,
    formatWinners,
    durationSweetSpot,
    hashtagLift,
    outliers: {
      top: topOutliers.slice(0, 5),
      underperforming: lowOutliers.slice(0, 5)
    },
    takeaways
  };
}

function compareMetric(current: number | null, previous: number | null): EvolutionCompareMetric {
  if (current === null || previous === null) return { current, previous, deltaPct: null };
  if (previous === 0) return { current, previous, deltaPct: null };
  return {
    current,
    previous,
    deltaPct: Number((((current - previous) / Math.abs(previous)) * 100).toFixed(1))
  };
}

function compareSeriesLikeForLike(
  current: CanonicalBrandMetrics,
  previous: CanonicalBrandMetrics,
  field: 'impressions' | 'reach' | 'interactions'
): EvolutionCompareMetric {
  function byAccount(metrics: CanonicalBrandMetrics) {
    const rows: Record<string, Record<string, number>> = {};
    for (const account of metrics.accounts) {
      rows[account.network + '::' + account.accountId] = Object.fromEntries(
        account.series.filter((pt) => fieldMeasured(pt, field)).map((pt) => [pt.date, pt[field]])
      );
    }
    if (metrics.connectedNetworks.includes('web') && metrics.webCoverage) {
      rows.web = Object.fromEntries(metrics.series.filter((pt) => fieldMeasured(pt, field)).map((pt) => [pt.date, pt[field]]));
    }
    return rows;
  }
  const paired = compareAccountDays(
    byAccount(current), byAccount(previous), current.dateFrom, previous.dateFrom,
    Math.max(current.series.length, previous.series.length)
  );
  const observedCurrent = measuredTotal(current, field);
  const observedPrevious = measuredTotal(previous, field);
  return {
    current: paired.comparedAccountDays ? paired.currentValue : observedCurrent,
    previous: paired.comparedAccountDays ? paired.previousValue : observedPrevious,
    deltaPct: paired.changePct === null ? null : Number(paired.changePct.toFixed(1)),
    observedCurrent,
    observedPrevious,
    comparedAccountDays: paired.comparedAccountDays,
    expectedAccountDays: paired.expectedAccountDays,
    ...(field === 'impressions' ? { unit: current.deliveryUnit } : {})
  };
}

function sectionsForNetwork(
  network: NetworkKey,
  groups: EvolutionDeepDiveData['contentGroups'],
  hasAccountActivity: boolean,
  hasHashtags: boolean
): EvolutionDeepDiveSectionKey[] {
  const out: EvolutionDeepDiveSectionKey[] = ['community'];
  if (network === 'instagram' || network === 'facebook') out.push('demographics');
  if (network === 'instagram' || network === 'facebook' || hasAccountActivity) out.push('account');
  if (groups.posts) out.push('posts');
  if (groups.reels) out.push('reels');
  if (groups.stories) out.push('stories');
  if (groups.collabs && groups.collabs.summary.count > 0) out.push('collabs');
  if (hasHashtags || network === 'instagram' || network === 'tiktok' || network === 'twitter') out.push('hashtags');
  out.push('competitors');
  return out;
}

export async function buildEvolutionDeepDive(params: {
  repo: PlatformRepository;
  workspace: BeeloftDatabase;
  brand: Brand;
  network: NetworkKey;
  dateFrom: string;
  dateTo: string;
  compareRange: { dateFrom: string; dateTo: string } | null;
  accountId?: string;
  postInventory?: EvolutionPostRow[];
}): Promise<EvolutionDeepDiveData> {
  const { repo, workspace, brand, network, dateFrom, dateTo, compareRange } = params;
  const timeZone = resolveSafeTimeZone(brand.timezone);
  const dates = enumerateDates(dateFrom, dateTo);
  const days = Math.max(1, dates.length);
  const conn = brand.connections[network];
  const postInventory =
    params.postInventory ?? (await readPostWindow(repo, brand, dateFrom, dateTo, network, compareRange));

  const activeAccountId = params.accountId ?? connectedAccountKey(brand, network);
  const current = await computeCanonicalBrandMetrics({
    repo,
    workspace,
    brand,
    network,
    dateFrom,
    dateTo,
    fillMissingDates: true,
    accountId: activeAccountId,
    postInventory,
    skipPublicationCounts: true
  });

  const allWindowRows = presentPostRows(
    selectPostsPublishedInWindow(workspace, brand, network, dateFrom, dateTo, postInventory, activeAccountId),
    brand.engagementRatioMode
  );

  const postRows: EvolutionPostRow[] = [];
  const reelRows: EvolutionPostRow[] = [];
  const storyRows: EvolutionPostRow[] = [];
  const collabRows: EvolutionPostRow[] = [];
  for (const row of allWindowRows) {
    const kind = inferContentKind(row);
    if (kind === 'reel') reelRows.push(row);
    else if (kind === 'story') storyRows.push(row);
    else if (kind === 'collab') collabRows.push(row);
    else postRows.push(row);
  }

  const supportsReels = network === 'instagram' || network === 'facebook';
  const supportsStories = network === 'instagram' || network === 'facebook';

  let archivedStoriesSince: string | null = null;
  if (supportsStories || storyRows.length > 0) {
    archivedStoriesSince = await repo.earliestStoryDay(brand.blogId, network, timeZone, activeAccountId);
    const storyCandidates = [
      ...(postInventory ?? []),
      ...workspace.topPosts.filter((r) => r.blogId === brand.blogId && r.network === network)
    ];
    for (const r of storyCandidates) {
      if (r.blogId !== brand.blogId || r.network !== network) continue;
      if (activeAccountId && r.accountId && r.accountId !== activeAccountId) continue;
      if (inferContentKind(r) !== 'story') continue;
      const day = postLocalDate(r, brand.timezone);
      if (day && (archivedStoriesSince === null || day < archivedStoriesSince)) {
        archivedStoriesSince = day;
      }
    }
  }

  const storiesGroup =
    supportsStories || storyRows.length > 0
      ? {
          ...buildContentGroup('stories', 'Stories', storyRows, dates),
          archivedSince: archivedStoriesSince
        }
      : null;

  const contentGroups: EvolutionDeepDiveData['contentGroups'] = {
    posts: buildContentGroup('posts', network === 'tiktok' ? 'Videos' : 'Posts', postRows, dates),
    reels: supportsReels || reelRows.length > 0 ? buildContentGroup('reels', 'Reels', reelRows, dates) : null,
    stories: storiesGroup,
    collabs: collabRows.length > 0 ? buildContentGroup('collabs', 'Collabs', collabRows, dates) : null
  };

  const snap = workspace.metricSnapshots?.[String(brand.blogId)]?.[network];
  const rawAudience = snap?.audience;
  const audience =
    rawAudience && (!rawAudience.accountId || !activeAccountId || rawAudience.accountId === activeAccountId)
      ? rawAudience
      : undefined;

  // Community section (daily followers + acquired/lost + stacked content bar counts)
  const countsByDate = new Map<string, { posts: number; reels: number; stories: number }>();
  for (const row of allWindowRows) {
    const d = row.publishedAt.slice(0, 10);
    const c = countsByDate.get(d) ?? { posts: 0, reels: 0, stories: 0 };
    const k = inferContentKind(row);
    if (k === 'reel') c.reels += 1;
    else if (k === 'story') c.stories += 1;
    else c.posts += 1;
    countsByDate.set(d, c);
  }
  const seriesByDate = new Map(current.series.map((pt) => [pt.date, pt]));
  const communityDaily: EvolutionCommunityDailyPoint[] = dates.map((date) => {
    const pt = seriesByDate.get(date);
    const bal = audience?.dailyFollowerBalance?.[date];
    const counts = countsByDate.get(date) ?? { posts: 0, reels: 0, stories: 0 };
    const hasStock = Boolean(pt && pt.followersAsOf !== null && pt.followersAsOf !== undefined && current.followersObserved);
    return {
      date,
      followers: hasStock ? pt!.followers : null,
      followersObserved: Boolean(pt?.followersObserved),
      acquired: bal?.acquired ?? null,
      lost: bal?.lost ?? null,
      postsCount: counts.posts,
      reelsCount: counts.reels,
      storiesCount: counts.stories,
      totalContent: counts.posts + counts.reels + counts.stories
    };
  });

  const totalContent = allWindowRows.length;
  const followersDelta = current.followersDeltaAvailable ? current.followersDelta : null;
  const acquired = sumNullable(communityDaily.map((d) => d.acquired));
  const lost = sumNullable(communityDaily.map((d) => d.lost));
  const community: EvolutionCommunitySection = {
    followers: current.followersObserved ? current.latestFollowers : null,
    following: typeof audience?.followingCount === 'number' ? audience.followingCount : null,
    followersDelta,
    acquired,
    lost,
    totalContent,
    postsCount: postRows.length + collabRows.length,
    reelsCount: reelRows.length,
    storiesCount: storyRows.length,
    cadence: {
      dailyFollowers: followersDelta !== null ? Number((followersDelta / days).toFixed(2)) : null,
      followersPerPost:
        followersDelta !== null && totalContent > 0 ? Number((followersDelta / totalContent).toFixed(2)) : null,
      dailyPosts: Number((totalContent / days).toFixed(2)),
      postsPerWeek: Number(((totalContent / days) * 7).toFixed(2))
    },
    dailySeries: communityDaily
  };

  // Demographics section
  const rawDemo = audience?.demographics;
  const hasDemo = Boolean(
    rawDemo &&
      (rawDemo.gender.length > 0 ||
        rawDemo.age.length > 0 ||
        rawDemo.countries.length > 0 ||
        rawDemo.cities.length > 0)
  );
  const demographics: EvolutionDemographicsSection = hasDemo && rawDemo
    ? {
        available: true,
        observedAt: rawDemo.observedAt,
        reason: null,
        gender: rawDemo.gender,
        age: rawDemo.age,
        countries: rawDemo.countries,
        cities: rawDemo.cities
      }
    : {
        available: false,
        observedAt: null,
        reason:
          network === 'instagram' || network === 'facebook'
            ? 'Demographics require at least 100 followers and a live sync with Meta insights permission.'
            : `${conn?.label ?? network} does not expose follower demographics via its public API.`,
        gender: [],
        age: [],
        countries: [],
        cities: []
      };

  // Account / Profile Activity section
  const actDaily = dates.map((date) => {
    const a = audience?.dailyProfileActivity?.[date];
    return {
      date,
      profileViews: a?.profileViews ?? null,
      websiteClicks: a?.websiteClicks ?? null,
      pageVisits: a?.pageVisits ?? null
    };
  });
  const profileViews = sumNullable(actDaily.map((d) => d.profileViews));
  const websiteClicks = sumNullable(actDaily.map((d) => d.websiteClicks));
  const pageVisits = sumNullable(actDaily.map((d) => d.pageVisits));
  const hasAct = profileViews !== null || websiteClicks !== null || pageVisits !== null;
  const accountActivity: EvolutionAccountActivitySection = {
    available: hasAct,
    reason: hasAct ? null : `No daily profile activity returned by ${conn?.label ?? network} for this period yet.`,
    profileViews,
    websiteClicks,
    pageVisits,
    dailySeries: actDaily
  };

  const autoHashtags = buildAutoHashtags(allWindowRows);
  // Exclude ephemeral 24-hour Stories from lifetime Explore Insights so short-lived reach does not skew medians/outliers.
  const lifetimeInsightRows = allWindowRows.filter((row) => inferContentKind(row) !== 'story');
  const exploreInsights = buildExploreInsights(lifetimeInsightRows, timeZone);

  let compare: EvolutionCompareSummary | null = null;
  if (compareRange) {
    const prev = await computeCanonicalBrandMetrics({
      repo,
      workspace,
      brand,
      network,
      dateFrom: compareRange.dateFrom,
      dateTo: compareRange.dateTo,
      fillMissingDates: true,
      accountId: activeAccountId,
      postInventory,
      skipPublicationCounts: true
    });
    const prevRows = selectPostsPublishedInWindow(
      workspace,
      brand,
      network,
      compareRange.dateFrom,
      compareRange.dateTo,
      postInventory,
      activeAccountId
    );
    const prevPostCoverage = describePostInventoryCoverage(workspace, brand, [network], compareRange.dateFrom, postInventory, activeAccountId)[0];
    const contentCompare =
      prevPostCoverage && prevPostCoverage.status !== 'complete'
        ? { current: allWindowRows.length, previous: prevRows.length, deltaPct: null }
        : compareMetric(allWindowRows.length, prevRows.length);

    compare = {
      dateFrom: compareRange.dateFrom,
      dateTo: compareRange.dateTo,
      metrics: {
        impressions: compareSeriesLikeForLike(current, prev, 'impressions'),
        reach: compareSeriesLikeForLike(current, prev, 'reach'),
        interactions: compareSeriesLikeForLike(current, prev, 'interactions'),
        followers: compareMetric(
          current.followersObserved ? current.latestFollowers : null,
          prev.followersObserved ? prev.latestFollowers : null
        ),
        contentCount: contentCompare
      }
    };
  }

  return {
    connected: current.connected,
    coverageNotice: [
      current.providerPeriodReach
        ? `Unique reach for this period is ${current.providerPeriodReach.value.toLocaleString('en-US')} accounts.`
        : measuredTotal(current, 'reach') !== null
          ? `Daily reach totals ${current.reach.toLocaleString('en-US')} across ${current.series.filter(day => fieldMeasured(day, 'reach')).length} of ${days} days. Accounts can repeat across days.`
          : null,
      network === 'instagram' && (!activeAccountId || activeAccountId === conn?.accountId)
        ? instagramCoverageNotice(snap)
        : null,
      postInventoryNotice(brand, describePostInventoryCoverage(workspace, brand, [network], dateFrom, postInventory, activeAccountId))
    ].filter(Boolean).join(' ') || null,
    network,
    networkLabel: conn?.label ?? network,
    accountHandle: activeAccountId && activeAccountId !== conn?.accountId
      ? current.accounts.find((a) => a.accountId === activeAccountId)?.handle ?? null
      : conn?.accountHandle ?? null,
    brandName: brand.name,
    interval: { dateFrom, dateTo, days },
    sections: sectionsForNetwork(network, contentGroups, hasAct, autoHashtags.length > 0),
    community,
    demographics,
    accountActivity,
    contentGroups,
    autoHashtags,
    compare,
    exploreInsights
  };
}
