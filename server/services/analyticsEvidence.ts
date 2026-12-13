import type { DailyMetricPoint, EvolutionPostRow, PostCheckpoint } from '../types.js';
import { fieldMeasured } from './metricCoverage.js';
import { localDateOf, shiftIsoDate } from './reportingDay.js';
import { resolveSafeTimeZone } from './timezone.js';
import { score, type ScoreUnit } from './postEvidence.js';

const marks = ['24h', '7d'] as const;
const hour = 3600000;
export function dueCheckpoint(row: EvolutionPostRow, observedAt = Date.now()) {
  const age = (observedAt - Date.parse(row.publishedTime ?? '')) / hour;
  return marks.find((key) => {
    const start = key === '24h' ? 24 : 168;
    return age >= start && age < start + 6 && !row.checkpoints?.[key];
  });
}

export function checkpoint(row: EvolutionPostRow): EvolutionPostRow {
  const key = dueCheckpoint(row, Date.parse(row.observedAt ?? ''));
  if (!key || !row.metricsSource || row.metricsSource === 'legacy_unverified') return row;
  const snapshot: PostCheckpoint = {
    observedAt: row.observedAt!,
    reach: score(row, 'reach'),
    views: score(row, 'views'),
    impressions: score(row, 'impressions')
  };
  if (snapshot.reach === null && snapshot.views === null && snapshot.impressions === null) return row;
  return { ...row, checkpoints: { ...row.checkpoints, [key]: snapshot } };
}

const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
function median(values: number[]) {
  const v = [...values].sort((a, b) => a - b);
  return (v[Math.floor(v.length / 2)] + v[Math.floor((v.length - 1) / 2)]) / 2;
}
type Member = { id: string; title: string; observedAt: string; value: number };
export function cohorts(rows: EvolutionPostRow[]) {
  const groups = new Map<
    string,
    {
      account: string;
      network: string;
      format: string;
      age: string;
      unit: string;
      posts: Member[];
      excluded: number;
    }
  >();
  let unidentified = 0;
  for (const row of rows) {
    if (!row.accountId || !row.publishedTime || !row.format) {
      unidentified++;
      continue;
    }
    for (const age of marks)
      for (const unit of ['reach', 'views', 'impressions'] as const) {
        const key = JSON.stringify([row.network, row.accountId, row.format, age, unit]);
        const group = groups.get(key) ?? {
          account: row.accountId,
          network: row.network,
          format: row.format,
          age,
          unit,
          posts: [] as Member[],
          excluded: 0
        };
        const sample = row.checkpoints?.[age];
        if (sample && sample[unit] != null)
          group.posts.push({
            id: row.id,
            title: row.title.slice(0, 90),
            observedAt: sample.observedAt,
            value: sample[unit]
          });
        else group.excluded++;
        groups.set(key, group);
      }
  }
  return {
    unidentified,
    total: rows.length,
    groups: [...groups.values()]
      .filter((g) => g.posts.length)
      .map((g) => {
        const scores = g.posts.map((p) => p.value);
        return {
          ...g,
          count: scores.length,
          median: median(scores),
          min: Math.min(...scores),
          max: Math.max(...scores)
        };
      })
  };
}

// Learn a slot only from earlier observations. Test it against other posts from later weeks.
export function validateSlot(
  rows: EvolutionPostRow[],
  unit: ScoreUnit,
  zone: string,
  day: number,
  block: number
) {
  const missing = { supported: false, sample: 0, baseline: null, lift: null, spread: null };
  if (unit === 'interactions') return missing;
  zone = resolveSafeTimeZone(zone);
  const formatter = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', timeZone: zone, hourCycle: 'h23' });
  const samples = rows.flatMap((row) => {
    const snap = row.checkpoints?.['24h'];
    if (!snap || snap[unit] == null || !row.accountId || !row.publishedTime || !row.format) return [];
    const date = localDateOf(Date.parse(row.publishedTime), zone);
    const dow = new Date(date + 'T00:00:00Z').getUTCDay();
    const hr = Number(formatter.format(new Date(row.publishedTime)));
    return [
      {
        week: shiftIsoDate(date, -dow),
        observed: localDateOf(Date.parse(snap.observedAt), zone),
        group: JSON.stringify([row.network, row.accountId, row.format]),
        value: snap[unit],
        cell: dow * 6 + Math.floor(hr / 4),
        slot: dow === day && Math.floor(hr / 4) === block
      }
    ];
  });
  const lifts: number[] = [],
    baselines: number[] = [];
  const split = [...new Set(samples.map((s) => s.week))].sort();
  if (split.length < 3) return missing;
  const cutoff = split[Math.floor(split.length / 2)];
  for (const group of new Set(samples.map((s) => s.group))) {
    const same = samples.filter((s) => s.group === group);
    const train = same.filter((s) => s.observed < cutoff);
    const test = same.filter((s) => s.week >= cutoff);
    const values = (list: typeof samples, slot: boolean) =>
      list.filter((s) => s.slot === slot).map((s) => s.value);
    const a = values(train, true),
      b = values(train, false),
      c = values(test, true),
      d = values(test, false);
    if (Math.min(a.length, b.length, c.length, d.length) < 3 || median(a) <= median(b) || median(d) <= 0)
      continue;
    // A later spike must not select a slot that lost during training.
    const cells = new Map<number, number[]>();
    for (const item of train) {
      const group = cells.get(item.cell) ?? [];
      group.push(item.value);
      cells.set(item.cell, group);
    }
    // Select using training weeks only. Break ties by weekday and time.
    const winner = [...cells]
      .filter(([, v]) => v.length >= 3)
      .sort(([i, x], [j, y]) => median(y) - median(x) || i - j)[0];
    if (!winner || winner[0] !== day * 6 + block) continue;
    const base = median(d);
    baselines.push(base);
    lifts.push(...c.map((v) => (v / base - 1) * 100));
  }
  if (!lifts.length) return missing;
  const lift = median(lifts);
  return {
    supported: lift > 0 && lifts.filter((x) => x > 0).length / lifts.length >= 2 / 3,
    sample: lifts.length,
    baseline: median(baselines),
    lift,
    spread: [Math.min(...lifts), Math.max(...lifts)]
  };
}

// A drop is a false alert when the next three complete days recover above half the prior baseline.
export function backtestDrops(rows: DailyMetricPoint[]) {
  const map = new Map(rows.filter((p) => fieldMeasured(p, 'reach')).map((p) => [p.date, p.reach]));
  const rule = { alerts: 0, falseAlerts: 0 },
    baseline = { alerts: 0, falseAlerts: 0 };
  let tested = 0;
  for (const date of map.keys()) {
    const values = Array.from({ length: 13 }, (_, i) => map.get(shiftIsoDate(date, i - 9)) ?? NaN);
    if (!values.every(Number.isFinite)) continue;
    const prior = mean(values.slice(0, 7));
    if (prior < 100) continue;
    tested++;
    const recovered = mean(values.slice(10)) > prior / 2;
    for (const [item, actual] of [
      [rule, mean(values.slice(7, 10))],
      [baseline, values[9]]
    ] as const) {
      if (actual <= prior / 2) {
        item.alerts++;
        if (recovered) item.falseAlerts++;
      }
    }
  }
  const rate = (v: typeof rule) => ({ ...v, rate: v.alerts ? (v.falseAlerts / v.alerts) * 100 : null });
  return { tested, rule: rate(rule), baseline: rate(baseline) };
}
