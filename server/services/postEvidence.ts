import type { EvolutionPostRow } from '../types.js';

export type ScoreUnit = 'reach' | 'views' | 'impressions' | 'interactions';

export function score(row: EvolutionPostRow, unit: ScoreUnit) {
  const value =
    unit === 'views' || unit === 'impressions'
      ? row.impressionsUnit === unit
        ? row.impressions
        : null
      : row[unit];
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

export function chooseUnit(rows: EvolutionPostRow[]): ScoreUnit {
  const count = (unit: ScoreUnit) => rows.filter((r) => score(r, unit) !== null).length;
  const delivery = count('views') >= count('impressions') ? 'views' : 'impressions';
  if (count('reach') >= Math.max(1, Math.ceil(count(delivery) / 2))) return 'reach';
  return count(delivery) ? delivery : 'interactions';
}

/** Age at measurement, not time since the dashboard was opened. */
export function exposureBucket(row: EvolutionPostRow): string | null {
  if (!row.observedAt || !row.publishedTime) return null;
  const hours = (Date.parse(row.observedAt) - Date.parse(row.publishedTime)) / 3600000;
  if (!Number.isFinite(hours) || hours < 0) return null;
  return hours < 24 ? 'hour-' + Math.floor(hours) : 'day-' + Math.floor(hours / 24);
}

export function interactionBasis(row: EvolutionPostRow) {
  return [...new Set(row.interactionKinds ?? [])].sort().join('|') || null;
}

function median(values: number[]) {
  values.sort((a, b) => a - b);
  const mid = Math.floor(values.length / 2);
  return values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
}

/** Compare snapshots only where the measurement basis is identifiable. */
export function peerEvidence(rows: EvolutionPostRow[], unit: ScoreUnit) {
  type Sample = { row: EvolutionPostRow; value: number };
  const groups = new Map<string, Sample[]>();
  const membership = new Map<EvolutionPostRow, string>();
  for (const row of rows) {
    const age = exposureBucket(row);
    const value = score(row, unit);
    const basis = unit === 'interactions' ? interactionBasis(row) : unit;
    if (age === null || value === null || !basis || !row.accountId || !row.format) continue;
    const key = JSON.stringify([row.network, row.accountId, row.format.toLowerCase(), age, basis]);
    const group = groups.get(key) ?? [];
    group.push({ row, value });
    groups.set(key, group);
    membership.set(row, key);
  }
  const peers = new Map<EvolutionPostRow, { median: number; count: number }>();
  for (const group of groups.values()) {
    if (group.length < 4) continue;
    group.sort((a, b) => a.value - b.value);
    const count = group.length - 1;
    for (let i = 0; i < group.length; i++) {
      // Index the two middle positions after removing the candidate.
      const at = (j: number) => group[j < i ? j : j + 1].value;
      const baseline = (at(Math.floor((count - 1) / 2)) + at(Math.floor(count / 2))) / 2;
      peers.set(group[i].row, { median: baseline, count });
    }
  }
  function lift(topic: EvolutionPostRow[]) {
    if (topic.length < 3) return null;
    const members = new Set(topic);
    const keys = new Set(topic.map((r) => membership.get(r)));
    const lifts: number[] = [];
    for (const key of keys) {
      if (!key) continue;
      const topicScores: number[] = [],
        others: number[] = [];
      for (const item of groups.get(key)!) (members.has(item.row) ? topicScores : others).push(item.value);
      if (topicScores.length < 3 || others.length < 3) continue;
      const base = median(others);
      if (base > 0) lifts.push(100 * (median(topicScores) / base - 1));
    }
    return lifts.length ? Number(median(lifts).toFixed(1)) : null;
  }
  return { peers, lift };
}
