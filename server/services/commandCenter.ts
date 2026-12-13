import { resolveSafeTimeZone } from './timezone.js';
import type {
  ActionBriefItem,
  BeeloftDatabase,
  Brand,
  BrandCommandCenter,
  BrandMonthlyGoals,
  EvolutionPostRow,
  GoalPaceItem,
  GoalPaceStatus,
  NetworkKey,
  PlatformRepository
} from '../types.js';
import { computeCanonicalBrandMetrics, measuredTotal } from './analyticsMetrics.js';
import { validateSlot } from './analyticsEvidence.js';
import { peerEvidence } from './postEvidence.js';
import { inferContentKind, postingSlots, resolveLocalDayAndHour } from './contentInsights.js';
import { readPostWindow, selectPostsPublishedInWindow } from './postInventory.js';
import { presentPostRows } from './postMetrics.js';
import { localDateOf, shiftIsoDate } from './reportingDay.js';

const COMPOSER_NETWORKS = new Set<NetworkKey>([
  'instagram',
  'tiktok',
  'youtube',
  'linkedin',
  'twitter',
  'facebook'
]);

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
] as const;

const MAX_GOAL_VALUE = 100_000_000;

export function emptyMonthlyGoals(): BrandMonthlyGoals {
  return {
    postsTarget: null,
    reachTarget: null,
    followersDeltaTarget: null,
    clicksTarget: null
  };
}

export function normalizeMonthlyGoals(raw: BrandMonthlyGoals | undefined): BrandMonthlyGoals {
  if (!raw) return emptyMonthlyGoals();
  const clean = (v: unknown): number | null => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return null;
    return Math.min(MAX_GOAL_VALUE, Math.round(n));
  };
  return {
    postsTarget: clean(raw.postsTarget),
    reachTarget: clean(raw.reachTarget),
    followersDeltaTarget: clean(raw.followersDeltaTarget),
    clicksTarget: clean(raw.clicksTarget),
    ...(raw.updatedAt ? { updatedAt: raw.updatedAt } : {})
  };
}

export function validateMonthlyGoalsInput(
  body: Record<string, unknown>
): { ok: true; goals: BrandMonthlyGoals } | { ok: false; error: string } {
  const fields: Array<keyof Pick<BrandMonthlyGoals, 'postsTarget' | 'reachTarget' | 'followersDeltaTarget' | 'clicksTarget'>> = [
    'postsTarget',
    'reachTarget',
    'followersDeltaTarget',
    'clicksTarget'
  ];
  const out: BrandMonthlyGoals = emptyMonthlyGoals();
  for (const field of fields) {
    const raw = body[field];
    if (raw === undefined || raw === null || raw === '') {
      out[field] = null;
      continue;
    }
    const n = Number(raw);
    if (!Number.isFinite(n) || !Number.isInteger(n) || n < 1 || n > MAX_GOAL_VALUE) {
      return {
        ok: false,
        error: `${field} must be empty or a whole number between 1 and ${MAX_GOAL_VALUE.toLocaleString('en-US')}.`
      };
    }
    out[field] = n;
  }
  out.updatedAt = new Date().toISOString();
  return { ok: true, goals: out };
}

export function computeMonthBounds(timeZone: string, nowMs: number): {
  monthKey: string;
  monthLabel: string;
  monthStart: string;
  today: string;
  dayOfMonth: number;
  daysInMonth: number;
  daysRemaining: number;
} {
  const today = localDateOf(nowMs, timeZone);
  const [yStr, mStr, dStr] = today.split('-');
  const year = Number(yStr);
  const month = Number(mStr);
  const dayOfMonth = Number(dStr);
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const daysRemaining = Math.max(0, daysInMonth - dayOfMonth);
  const monthKey = `${yStr}-${mStr}`;
  const monthLabel = `${MONTH_NAMES[Math.max(0, Math.min(11, month - 1))]} ${year}`;
  const monthStart = `${monthKey}-01`;
  return { monthKey, monthLabel, monthStart, today, dayOfMonth, daysInMonth, daysRemaining };
}

/**
 * Computes the next upcoming `YYYY-MM-DDTHH:mm` in `timeZone` matching `(dayOfWeek 0..6, hourBlock 0..5)`.
 */
export function computeNextUpcomingLocalSlot(
  dayOfWeek: number,
  hourBlock: number,
  timeZone: string,
  nowMs: number
): string {
  const targetHour = Math.max(0, Math.min(20, hourBlock * 4));
  const nowParts = resolveLocalDayAndHour(new Date(nowMs).toISOString(), timeZone);
  const todayLocal = localDateOf(nowMs, timeZone);
  const currentDow = nowParts?.dayOfWeek ?? new Date(nowMs).getUTCDay();
  const currentHour = nowParts?.hour ?? new Date(nowMs).getUTCHours();

  let daysAhead = (dayOfWeek - currentDow + 7) % 7;
  if (daysAhead === 0 && currentHour >= targetHour) {
    daysAhead = 7;
  }
  const targetDate = shiftIsoDate(todayLocal, daysAhead);
  const hh = String(targetHour).padStart(2, '0');
  return `${targetDate}T${hh}:00`;
}

export function evaluateGoalPace(params: {
  key: GoalPaceItem['key'];
  label: string;
  unitSingular: string;
  unitPlural: string;
  target: number | null;
  actual: number | null;
  dayOfMonth: number;
  daysInMonth: number;
  daysRemaining: number;
  unavailableReason: string;
}): GoalPaceItem {
  const { key, label, unitSingular, unitPlural, target, actual, dayOfMonth, daysInMonth, daysRemaining, unavailableReason } = params;

  if (target === null || target <= 0) {
    return {
      key,
      label,
      target: null,
      actual,
      expectedByToday: null,
      progressPct: null,
      status: 'unset',
      note: actual !== null ? `${actual.toLocaleString('en-US')} so far · Set a monthly target` : 'Set a monthly target to track pace'
    };
  }

  const expectedByToday = Math.max(1, Math.round((target * dayOfMonth) / Math.max(1, daysInMonth)));

  if (actual === null) {
    return {
      key,
      label,
      target,
      actual: null,
      expectedByToday,
      progressPct: null,
      status: 'unavailable',
      note: unavailableReason
    };
  }

  const progressPct = Math.max(0, Number(((actual / target) * 100).toFixed(1)));
  let status: GoalPaceStatus;
  if (actual >= target) status = 'achieved';
  else if (actual >= expectedByToday * 0.85) status = 'on_track';
  else status = 'behind';

  const remaining = Math.max(0, target - actual);
  const unit = remaining === 1 ? unitSingular : unitPlural;
  let note: string;
  if (status === 'achieved') {
    note = `Goal reached (${actual.toLocaleString('en-US')} / ${target.toLocaleString('en-US')})`;
  } else if (status === 'on_track') {
    note = `${remaining.toLocaleString('en-US')} ${unit} left · ${daysRemaining}d remaining`;
  } else {
    note = `Behind pace (expected ${expectedByToday.toLocaleString('en-US')} by day ${dayOfMonth}) · ${remaining.toLocaleString('en-US')} ${unit} left`;
  }

  return {
    key,
    label,
    target,
    actual,
    expectedByToday,
    progressPct,
    status,
    note
  };
}

function preferredComposerNetwork(brand: Brand): NetworkKey {
  const priority: NetworkKey[] = ['instagram', 'tiktok', 'facebook', 'youtube', 'linkedin', 'twitter'];
  for (const net of priority) {
    if (brand.connections[net]?.connected) return net;
  }
  return 'instagram';
}

function compactHook(title: string | undefined): string {
  const clean = (title || '').replace(/\s+/g, ' ').trim();
  if (!clean) return 'your top post';
  return clean.length > 72 ? `${clean.slice(0, 69)}...` : clean;
}

export async function buildBrandCommandCenter(params: {
  repo: PlatformRepository;
  workspace: BeeloftDatabase;
  brand: Brand;
  postInventory?: EvolutionPostRow[];
  nowMs?: number;
}): Promise<BrandCommandCenter> {
  const { repo, workspace, brand } = params;
  const nowMs = params.nowMs ?? Date.now();
  const timeZone = resolveSafeTimeZone(brand.timezone);
  const bounds = computeMonthBounds(timeZone, nowMs);
  const goals = normalizeMonthlyGoals(brand.monthlyGoals);
  const lookbackStart = shiftIsoDate(bounds.today, -29);
  const earliest = bounds.monthStart < lookbackStart ? bounds.monthStart : lookbackStart;
  const postInventory = params.postInventory ?? await readPostWindow(repo, brand, earliest, bounds.today);

  // Month-to-date canonical metrics for honest reach / follower delta / clicks actuals.
  const mtd = await computeCanonicalBrandMetrics({
    repo,
    workspace,
    brand,
    network: 'brandSummary',
    dateFrom: bounds.monthStart,
    dateTo: bounds.today,
    fillMissingDates: false,
    postInventory,
    skipPublicationCounts: true
  });

  // Month-to-date published non-story social posts & reels.
  const mtdRows = selectPostsPublishedInWindow(
    workspace,
    brand,
    null,
    bounds.monthStart,
    bounds.today,
    postInventory
  ).filter((row) => inferContentKind(row) !== 'story');

  const mtdReachActual = measuredTotal(mtd, 'reach');
  const mtdFollowersDeltaActual = mtd.followersDeltaAvailable ? mtd.followersDelta : null;

  const hasSmartLinks = workspace.smartLinks.some((s) => s.blogId === brand.blogId);
  const hasClickTracking = Boolean(brand.connections.web?.connected || hasSmartLinks);
  const mtdClicksActual = mtd.webCoverage?.trackedClicks ?? null;

  const pace: GoalPaceItem[] = [
    evaluateGoalPace({
      key: 'posts',
      label: 'Published content',
      unitSingular: 'post',
      unitPlural: 'posts',
      target: goals.postsTarget,
      actual: mtdRows.length,
      dayOfMonth: bounds.dayOfMonth,
      daysInMonth: bounds.daysInMonth,
      daysRemaining: bounds.daysRemaining,
      unavailableReason: 'No published content recorded this month yet'
    }),
    evaluateGoalPace({
      key: 'reach',
      label: 'Monthly reach',
      unitSingular: 'reach',
      unitPlural: 'reach',
      target: goals.reachTarget,
      actual: mtdReachActual,
      dayOfMonth: bounds.dayOfMonth,
      daysInMonth: bounds.daysInMonth,
      daysRemaining: bounds.daysRemaining,
      unavailableReason: 'No daily reach measured this month yet'
    }),
    evaluateGoalPace({
      key: 'followersDelta',
      label: 'Net new followers',
      unitSingular: 'follower',
      unitPlural: 'followers',
      target: goals.followersDeltaTarget,
      actual: mtdFollowersDeltaActual,
      dayOfMonth: bounds.dayOfMonth,
      daysInMonth: bounds.daysInMonth,
      daysRemaining: bounds.daysRemaining,
      unavailableReason: 'Need at least 2 follower snapshots this month'
    })
  ];

  if (hasClickTracking || mtdClicksActual !== null || goals.clicksTarget !== null) {
    pace.push(
      evaluateGoalPace({
        key: 'clicks',
        label: 'Website & link clicks',
        unitSingular: 'click',
        unitPlural: 'clicks',
        target: goals.clicksTarget,
        actual: mtdClicksActual,
        dayOfMonth: bounds.dayOfMonth,
        daysInMonth: bounds.daysInMonth,
        daysRemaining: bounds.daysRemaining,
        unavailableReason: 'No click measurements recorded this month yet'
      })
    );
  }

  // Last 30 days non-story posts across connected channels for Weekly Action Brief & nextBestSlot.
  const recentRows = presentPostRows(
    selectPostsPublishedInWindow(workspace, brand, null, lookbackStart, bounds.today, postInventory).filter(
      (row) => inferContentKind(row) !== 'story'
    ),
    brand.engagementRatioMode
  );

  const { bestSlot, bestCell, scoredItems, scoreUnit } = postingSlots(recentRows, timeZone);
  let validation:ReturnType<typeof validateSlot> | undefined;
  let nextBestSlot: BrandCommandCenter['nextBestSlot'] = null;
  if (bestSlot && bestCell) {
    const { dayOfWeek: day, hourBlock: block } = bestCell;
    const counts = new Map<NetworkKey, number>();
    for (const { row } of scoredItems) {
      const local = resolveLocalDayAndHour(row.publishedTime, timeZone);
      if (!local || local.dayOfWeek !== day || Math.floor(local.hour / 4) !== block || !COMPOSER_NETWORKS.has(row.network)) continue;
      counts.set(row.network, (counts.get(row.network) ?? 0) + 1);
    }
    const [network, n] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0] ?? [preferredComposerNetwork(brand), 0];
    validation=validateSlot(recentRows.filter(r=>r.network===network),scoreUnit,timeZone,day,block);
    nextBestSlot = {
      network, dayLabel: bestSlot.dayLabel, hourRange: bestSlot.hourRange, sampleCount: bestSlot.count,
      avgScore: bestSlot.avgScore, scoreUnit,
      localDateTime: validation.supported && n >= 3 && bestSlot.avgScore > 0 ? computeNextUpcomingLocalSlot(day, block, timeZone, nowMs) : null
    };
  }

  // Deterministic Weekly Action Brief (up to 4 grounded actions, zero hallucinated metrics).
  const actionBrief: ActionBriefItem[] = [];
  const defaultNet = preferredComposerNetwork(brand);

  // 1. Sync / Auth health check
  const connectedConns = Object.values(brand.connections).filter((c) => c.connected);
  const unverifiedConns = connectedConns.filter((c) => c.network !== 'web' && c.verified === false);
  if (unverifiedConns.length > 0) {
    actionBrief.push({
      id: 'sync-auth-required',
      priority: 'high',
      category: 'sync_health',
      title: `Reconnect ${unverifiedConns.map((c) => c.label).join(', ')}`,
      detail: 'OAuth sign-in is incomplete, so automatic sync and daily metrics cannot update for this channel.',
      evidence: `${unverifiedConns.length} channel(s) unverified`,
      cta: { kind: 'connections', label: 'Fix connections' }
    });
  }

  // 2. Top breakout / winning post to remix
  const { peers } = peerEvidence(recentRows, scoreUnit);
  const bestItem = scoredItems.flatMap(item => {
    const base = peers.get(item.row);
    return base && base.median > 0 && item.score >= 1.5 * base.median
      ? [{ ...item, multiplier: item.score / base.median, count: base.count }] : [];
  }).sort((a,b) => b.multiplier - a.multiplier)[0];
  if (bestItem) {
    const multiplier = Number(bestItem.multiplier.toFixed(1));
    const composerNet = COMPOSER_NETWORKS.has(bestItem.row.network) ? bestItem.row.network : defaultNet;
    const formatName = bestItem.row.format || 'post';
    const hook = compactHook(bestItem.row.title);
    actionBrief.push({
      id: `remix-${bestItem.row.id}`,
      priority: 'positive',
      category: 'winner',
      title: `Repeat your ${multiplier}x winning ${formatName.toLowerCase()} angle`,
      detail: `"${hook}" reached ${bestItem.score.toLocaleString('en-US')} ${scoreUnit} on ${brand.connections[bestItem.row.network]?.label ?? bestItem.row.network}. Turn this topic into a fresh sequel.`,
      evidence: `${multiplier}x median of ${bestItem.count} comparable posts. Observed results may not repeat.`,
      cta: {
        kind: 'planner',
        label: 'Remix in Planner',
        network: composerNet,
        suggestedLocalTime: nextBestSlot?.network === composerNet ? nextBestSlot.localDateTime ?? undefined : undefined,
        aiPrompt: `Create a fresh ${formatName} follow-up for ${composerNet} inspired by our top performing post: "${hook}". Keep a strong opening hook and clear call to action.`,
        sourcePostId: bestItem.row.id
      }
    });
  }

  // 3. Monthly content pace push
  const postsPace = pace.find((p) => p.key === 'posts');
  if (postsPace && postsPace.status === 'behind' && postsPace.target !== null && postsPace.actual !== null) {
    const remaining = Math.max(1, postsPace.target - postsPace.actual);
    const weeksLeft = Math.max(1, Math.ceil(bounds.daysRemaining / 7));
    const neededPerWeek = Math.ceil(remaining / weeksLeft);
    actionBrief.push({
      id: 'pace-posts-behind',
      priority: 'high',
      category: 'pace',
      title: `Schedule ${neededPerWeek} post(s)/week to hit your ${postsPace.target}-post goal`,
      detail: `You have published ${postsPace.actual} of ${postsPace.target} posts in ${bounds.monthLabel} with ${bounds.daysRemaining} day(s) left.`,
      evidence: `${postsPace.actual}/${postsPace.target} MTD`,
      cta: {
        kind: 'planner',
        label: 'Schedule next post',
        network: nextBestSlot?.network ?? defaultNet,
        suggestedLocalTime: nextBestSlot?.localDateTime ?? undefined,
        aiPrompt: `Write a high-engagement ${nextBestSlot?.network ?? defaultNet} post for ${brand.name} to keep our ${bounds.monthLabel} publishing cadence on track.`
      }
    });
  }

  // 4. Best posting slot opportunity
  if (validation?.supported && nextBestSlot?.localDateTime && actionBrief.length < 4) {
    actionBrief.push({
      id: `timing-${nextBestSlot.dayLabel}-${nextBestSlot.hourRange}`,
      priority: 'medium',
      category: 'timing',
      title: `Queue your next post for ${nextBestSlot.dayLabel} ${nextBestSlot.hourRange}`,
      detail: `Posts published in this window averaged ${nextBestSlot.avgScore.toLocaleString('en-US')} ${nextBestSlot.scoreUnit} (${timeZone}).`,
      evidence: `Later weeks, n=${validation.sample}. Median lift ${validation.lift?.toFixed(1)}% over other slots. Range ${validation.spread?.map(n=>n.toFixed(1)+'%').join(' to ')}. Observational only.`,
      cta: {
        kind: 'planner',
        label: `Book ${nextBestSlot.dayLabel} slot`,
        network: nextBestSlot.network,
        suggestedLocalTime: nextBestSlot.localDateTime,
        aiPrompt: `Draft an engaging ${nextBestSlot.network} post for ${brand.name} scheduled for our best performing ${nextBestSlot.dayLabel} ${nextBestSlot.hourRange} window.`
      }
    });
  }

  // 5. Consistency check if 0 posts published in the last 7 days
  const last7Start = shiftIsoDate(bounds.today, -6);
  const last7Posts = recentRows.filter((r) => r.publishedAt.slice(0, 10) >= last7Start);
  if (last7Posts.length === 0 && actionBrief.length < 4) {
    actionBrief.push({
      id: 'consistency-7d-gap',
      priority: 'high',
      category: 'consistency',
      title: 'No social posts published in the last 7 days',
      detail: 'Keep your audience warm by queuing at least 1 post or reel for this week.',
      evidence: '0 posts seen in 7 days. A partial sync can hide posts.',
      cta: {
        kind: 'planner',
        label: 'Create post now',
        network: defaultNet,
        suggestedLocalTime: nextBestSlot?.network === defaultNet ? nextBestSlot.localDateTime ?? undefined : undefined,
        aiPrompt: `Create a quick, engaging ${defaultNet} update for ${brand.name} to re-engage followers this week.`
      }
    });
  }

  return {
    monthLabel: bounds.monthLabel,
    monthKey: bounds.monthKey,
    dayOfMonth: bounds.dayOfMonth,
    daysInMonth: bounds.daysInMonth,
    daysRemaining: bounds.daysRemaining,
    goals,
    hasClickTracking,
    pace,
    actionBrief: actionBrief.slice(0, 4),
    nextBestSlot
  };
}
