import { DAILY_FIELDS, fieldMeasured } from './metricCoverage.js';
import type {
  BeeloftDatabase,
  CounterReading,
  DailyMetricField,
  DailyMetricPoint,
  MetricCoverageNote,
  MetricTotalSnapshot,
  NetworkKey,
  NetworkMetricSnapshot
} from '../types.js';

/**
 * Provider counters such as YouTube viewCount, TikTok view_count, Twitch VOD view_count or post like
 * counts are lifetime totals. They are never a measurement of one day. This module keeps them in
 * explicitly named snapshots, separate from the daily series, and derives a daily figure only from
 * the observed change between two consecutive daily observations of the same provider object.
 *
 * Rules:
 * - The first observation of an object has no baseline: its interval is unavailable (not zero).
 * - A change is attributed to a day only when the baseline was observed on the previous UTC day.
 *   A longer gap spans several days and cannot be assigned to one of them, so it stays unavailable.
 * - Re-syncing on the same day keeps the earlier-day baseline, so the day's value is replaced by a
 *   complete, larger measurement of the same interval instead of being added again.
 */

const MAX_TRACKED_OBJECTS = 400;
const OBJECT_RETENTION_DAYS = 120;

export function previousUtcDate(date: string): string {
  return new Date(Date.parse(`${date}T00:00:00.000Z`) - 86400000).toISOString().slice(0, 10);
}

export function getNetworkSnapshot(
  workspace: BeeloftDatabase,
  blogId: number,
  network: NetworkKey
): NetworkMetricSnapshot {
  if (!workspace.metricSnapshots) workspace.metricSnapshots = {};
  const blogKey = String(blogId);
  if (!workspace.metricSnapshots[blogKey]) workspace.metricSnapshots[blogKey] = {};
  let snap = workspace.metricSnapshots[blogKey][network];
  if (!snap || typeof snap !== 'object') {
    snap = { schema: 1, objects: {}, totals: {} };
    workspace.metricSnapshots[blogKey][network] = snap;
  }
  if (!snap.objects) snap.objects = {};
  if (!snap.totals) snap.totals = {};
  return snap;
}

/**
 * Flags the daily values a pre-audit sync wrote for this network as invalid, exactly once.
 * The numbers stay in storage for audit purposes but are excluded from every sum until a real
 * dated measurement overwrites them.
 */
export function invalidateLegacyDailyFields(
  workspace: BeeloftDatabase,
  blogId: number,
  network: NetworkKey,
  fields: DailyMetricField[],
  nowIso: string
): void {
  const snap = getNetworkSnapshot(workspace, blogId, network);
  if (snap.legacyInvalidatedAt) return;
  snap.legacyInvalidatedAt = nowIso;
  const rows = workspace.metricsSeries[String(blogId)]?.[network] ?? [];
  for (const row of rows) {
    const merged = new Set<DailyMetricField>([...(row.invalid ?? []), ...fields]);
    row.invalid = Array.from(merged);
  }
}

export function recordMetricTotal(
  snap: NetworkMetricSnapshot,
  key: string,
  total: MetricTotalSnapshot
): void {
  snap.totals[key] = total;
}

export interface CounterDeltaResult {
  /** Observed increase per metric, present only for metrics with at least one covered object. */
  delta: CounterReading;
  objectsObserved: number;
  /** Objects whose baseline is from the previous UTC day. */
  objectsCovered: number;
  /** Objects seen for the first time (no baseline: interval unavailable). */
  objectsFirstSeen: number;
  /** Objects whose baseline is older than one day (change spans several days: unavailable). */
  objectsWithGap: number;
}

export function observeCounters(
  snap: NetworkMetricSnapshot,
  today: string,
  nowIso: string,
  readings: Array<{ id: string; values: CounterReading }>
): CounterDeltaResult {
  const yesterday = previousUtcDate(today);
  const result: CounterDeltaResult = {
    delta: {},
    objectsObserved: readings.length,
    objectsCovered: 0,
    objectsFirstSeen: 0,
    objectsWithGap: 0
  };

  for (const reading of readings) {
    const values: CounterReading = {};
    for (const key of ['views', 'impressions', 'interactions'] as const) {
      const raw = reading.values[key];
      if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) values[key] = Math.round(raw);
    }
    const existing = snap.objects[reading.id];
    if (!existing) {
      snap.objects[reading.id] = { latest: { date: today, at: nowIso, values } };
      result.objectsFirstSeen += 1;
      continue;
    }
    if (existing.latest.date < today) {
      existing.previous = existing.latest;
    }
    existing.latest = { date: today, at: nowIso, values };

    const baseline = existing.previous;
    if (!baseline) {
      result.objectsFirstSeen += 1;
      continue;
    }
    if (baseline.date !== yesterday) {
      result.objectsWithGap += 1;
      continue;
    }
    result.objectsCovered += 1;
    for (const key of ['views', 'impressions', 'interactions'] as const) {
      const cur = values[key];
      const prev = baseline.values[key];
      if (typeof cur !== 'number' || typeof prev !== 'number') continue;
      result.delta[key] = (result.delta[key] ?? 0) + Math.max(0, cur - prev);
    }
  }

  pruneObjects(snap, today);
  return result;
}

function pruneObjects(snap: NetworkMetricSnapshot, today: string): void {
  const cutoff = new Date(Date.parse(`${today}T00:00:00.000Z`) - OBJECT_RETENTION_DAYS * 86400000)
    .toISOString()
    .slice(0, 10);
  const entries = Object.entries(snap.objects).filter(([, obj]) => obj.latest.date >= cutoff);
  entries.sort(([, a], [, b]) => b.latest.at.localeCompare(a.latest.at));
  snap.objects = Object.fromEntries(entries.slice(0, MAX_TRACKED_OBJECTS));
}

export function recordCoverage(
  snap: NetworkMetricSnapshot,
  basis: MetricCoverageNote['basis'],
  objectLimit: number | null,
  observed: Pick<CounterDeltaResult, 'objectsObserved' | 'objectsCovered'>,
  nowIso: string
): void {
  snap.coverage = {
    basis,
    objectLimit,
    objectsObserved: observed.objectsObserved,
    objectsCovered: observed.objectsCovered,
    observedAt: nowIso
  };
}

/** Human-readable coverage label appended to a channel sync detail. */
export function describeCoverage(result: CounterDeltaResult, noun: string, limit: number | null): string {
  const scope = limit ? `${result.objectsObserved} most recent ${noun} (limit ${limit})` : `${result.objectsObserved} ${noun}`;
  if (result.objectsCovered === 0) {
    return `daily change unavailable until a second consecutive daily sync of the ${scope}`;
  }
  return `daily change observed on ${result.objectsCovered} of ${scope}`;
}

/**
 * Pre-audit syncs copied the profile count read at sync time onto every historical row of the
 * reporting window. Those values are not observations of their dates: flag them once so they are
 * neither a growth baseline nor a latest audience. The numbers stay in storage.
 */
export function invalidateBackfilledFollowers(
  workspace: BeeloftDatabase,
  blogId: number,
  network: NetworkKey,
  today: string,
  nowIso: string
): void {
  const snap = getNetworkSnapshot(workspace, blogId, network);
  if (snap.followersBackfillInvalidatedAt) return;
  snap.followersBackfillInvalidatedAt = nowIso;
  for (const row of workspace.metricsSeries[String(blogId)]?.[network] ?? []) {
    if (row.date < today && row.followersObserved === undefined) row.followersObserved = false;
  }
}

/** Records what the latest sync could not refresh, separately from the values it left untouched. */
export function recordSyncStatus(snap: NetworkMetricSnapshot, nowIso: string, unavailable: string[]): void {
  const unique = Array.from(new Set(unavailable));
  if (!snap.lastCompleteAt && snap.lastSync?.status === 'complete' && !snap.instagramDaily?.pendingDays) snap.lastCompleteAt = snap.lastSync.at;
  if (!unique.length && !snap.instagramDaily?.pendingDays) snap.lastCompleteAt = nowIso;
  delete snap.failureReason;
  snap.lastSync = { at: nowIso, status: unique.length > 0 ? 'partial' : 'complete', unavailable: unique };
}

export function partialNote(unavailable: string[]): string {
  const unique = Array.from(new Set(unavailable));
  return unique.length > 0 ? ` [partial sync: ${unique.join(', ')} not returned; earlier values kept]` : '';
}

/**
 * Provider daily insights used to be stored under the UTC date of the period END, one day after the
 * provider day they measure. Once per network, the listed fields of every stored row move to the
 * previous date (the day the period covers), so re-importing the same provider days under the new
 * label updates them in place instead of counting them twice. Follower observations stay on the day
 * they were read. Nothing is deleted: values only change date.
 */
export function relabelPeriodEndRows(
  workspace: BeeloftDatabase,
  blogId: number,
  network: NetworkKey,
  fields: DailyMetricField[],
  providerTimeZone: string,
  nowIso: string,
  /** Instagram keeps a per-day ledger of fetched totals; its keys follow the rows. */
  options: { renameDayTotals?: boolean } = {}
): void {
  const snap = getNetworkSnapshot(workspace, blogId, network);
  if (snap.providerDay) return;
  const list = workspace.metricsSeries[String(blogId)]?.[network] ?? [];
  const previousDay = (date: string) =>
    new Date(Date.parse(`${date}T00:00:00.000Z`) - 86400000).toISOString().slice(0, 10);
  let rowsMoved = 0;
  const byAccount = new Map<string, DailyMetricPoint[]>();
  for (const row of list) {
    const key = row.accountId ?? '';
    if (!byAccount.has(key)) byAccount.set(key, []);
    byAccount.get(key)!.push(row);
  }
  for (const [accountKey, rows] of byAccount.entries()) {
    rows.sort((a, b) => a.date.localeCompare(b.date));
    const byDate = new Map(rows.map((row) => [row.date, row]));
    // Ascending: a row's own values have already moved out before the next day's values move in.
    for (const row of rows) {
      const moving = fields.filter((field) => row[field] !== 0 || row.measuredFields?.includes(field) || row.invalid?.includes(field));
      if (moving.length === 0) continue;
      const targetDate = previousDay(row.date);
      let target = byDate.get(targetDate);
      if (!target) {
        target = { date: targetDate, impressions: 0, reach: 0, followers: 0, interactions: 0, clicks: 0, followersObserved: false };
        if (accountKey) target.accountId = accountKey;
        byDate.set(targetDate, target);
        list.push(target);
      }
      const known = new Set(DAILY_FIELDS.filter((field) => fieldMeasured(target, field)));
      for (const field of moving) {
        if (fieldMeasured(row, field)) known.add(field);
        else known.delete(field);
        target[field] = row[field];
        row[field] = 0;
        const wasInvalid = row.invalid?.includes(field) ?? false;
        if (row.invalid) {
          row.invalid = row.invalid.filter((f) => f !== field);
          if (row.invalid.length === 0) delete row.invalid;
        }
        const targetInvalid = (target.invalid ?? []).filter((f) => f !== field);
        if (wasInvalid) targetInvalid.push(field);
        if (targetInvalid.length > 0) target.invalid = targetInvalid;
        else delete target.invalid;
      }
      target.measuredFields = [...known];
      if (row.measuredFields) row.measuredFields = row.measuredFields.filter((k) => !moving.includes(k));
      rowsMoved += 1;
    }
  }
  list.sort((a, b) => a.date.localeCompare(b.date));
  if (options.renameDayTotals) {
    const renamed: typeof snap.totals = {};
    for (const [key, total] of Object.entries(snap.totals)) {
      renamed[key.startsWith('day:') ? `day:${previousDay(key.slice(4))}` : key] = total;
    }
    snap.totals = renamed;
  }
  snap.providerDay = { timeZone: providerTimeZone, label: 'period_covered', relabelledAt: nowIso, rowsMoved };
}

export function instagramCoverageNotice(snapshot?: NetworkMetricSnapshot): string {
  const progress = snapshot?.instagramDaily;
  const pending = progress
    ? `${progress.pendingDays} days pending (${progress.pendingViews.length} missing views, ${progress.pendingInteractions.length} missing interactions).`
    : 'Daily coverage has not been checked yet.';
  return `Instagram checks up to 6 completed days per sync for views and interactions in the last 28 days. ${pending} Reach history can extend to 84 days and post history to 90 days.`;
}
