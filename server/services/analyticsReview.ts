import type {
  BeeloftDatabase,
  Brand,
  DailyMetricField,
  NetworkKey,
  ReportSectionSnapshot,
  EvolutionPostRow
} from '../types.js';
import {
  type CanonicalBrandMetrics,
  compareAccountDays,
  describeDayConvention,
  hasObservedFollowers,
  measuredTotal
} from './analyticsMetrics.js';
import { deliveryUnit, fieldMeasured, importsMetric } from './metricCoverage.js';
import { inclusiveDayCount } from './reportingInterval.js';
import { localDateOf, shiftIsoDate } from './reportingDay.js';

export const CALCULATION_VERSION = '2026.12.1';
type Scope = NetworkKey | 'brandSummary';
const fields: DailyMetricField[] = ['impressions', 'reach', 'clicks', 'interactions'];

export function importHealth(workspace: BeeloftDatabase, brand: Brand) {
  return Object.values(brand.connections)
    .filter((c) => c.connected && c.network !== 'web')
    .map((c) => {
      const snap = workspace.metricSnapshots?.[String(brand.blogId)]?.[c.network];
      const daily = snap?.instagramDaily;
      const generation =
        c.network === 'googleAds'
          ? brand.googleAdsImport
          : c.network === 'tiktokAds'
            ? brand.tiktokAdsImport
            : c.network === 'metaAds'
              ? brand.metaAdsImport
              : null;
      const pendingViews = daily?.pendingViews ?? [];
      const pendingInteractions = daily?.pendingInteractions ?? [];
      const dates = [...new Set([...pendingViews, ...pendingInteractions])].sort();
      const sync = snap?.lastSync;
      const success =
        generation?.completedAt ??
        snap?.lastCompleteAt ??
        (sync?.status === 'complete' && !dates.length ? sync.at : null);
      return {
        network: c.network,
        account: c.accountId,
        success,
        attempt: sync?.at ?? null,
        status: c.verified === false ? 'failed' : dates.length ? 'pending' : (sync?.status ?? 'unknown'),
        stale:
          !!success &&
          (c.verified === false ||
            sync?.status === 'partial' ||
            Date.now() - Date.parse(success) > 48 * 3600000),
        missing: sync?.unavailable ?? [],
        pendingViews,
        pendingInteractions,
        dates,
        pages:
          c.network === 'metaAds' && brand.metaAdsSyncCursor
            ? 'Campaign continuation pending'
            : snap?.postInventory && !snap.postInventory.complete
              ? 'More post pages pending'
              : null,
        issue: c.verified === false ? 'Reconnect this account.' : (snap?.failureReason ?? null),
        generation: generation?.generationId ?? null
      };
    });
}

// A single definition is used for the dashboard, downloadable evidence and MCP.
export function metricFacts(
  m: CanonicalBrandMetrics,
  workspace: BeeloftDatabase,
  brand: Brand,
  scope: Scope,
  accountId?: string
) {
  const brandView = scope === 'brandSummary';
  const imports = importHealth(workspace, brand);
  const ig = imports.find((h) => h.network === 'instagram');
  const health = imports.find((h) => h.network === scope && (!accountId || accountId === h.account));
  const calendar = brandView
    ? [
        m.dayConvention.timeZone,
        ...m.dayConvention.providerDays.map((d) => d.network + ' ' + d.timeZone)
      ].join(' / ')
    : (m.dayConvention.providerDays.find((d) => d.network === scope)?.timeZone ?? m.dayConvention.timeZone);
  const accounts = m.accounts.map((a) => a.network + '/' + a.accountId);
  const source = brandView
    ? 'Brand rollup, paid reported separately'
    : scope === 'web'
      ? 'Website and SmartLink events'
      : scope;
  const days = inclusiveDayCount(m.dateFrom, m.dateTo);
  const selected = accountId ?? (brandView ? undefined : brand.connections[scope]?.accountId);
  const identity = accounts.length ? accounts : selected ? [scope + '/' + selected] : [];
  const facts = [...fields, 'followers' as const].map((field) => {
    const follower = field === 'followers';
    const period = field === 'reach' ? m.providerPeriodReach : null;
    const visitors = field === 'reach' && scope === 'web' ? m.webUniqueVisitors : null;
    const observed = m.series
      .filter((p) =>
        follower ? hasObservedFollowers(p) && p.followersAsOf === p.date : fieldMeasured(p, field)
      )
      .map((p) => p.date);
    const value = follower
      ? m.followersObserved
        ? m.latestFollowers
        : null
      : period
        ? period.value
        : visitors
          ? visitors.value
          : measuredTotal(m, field);
    const formula = follower
      ? 'Last observed stock per account at window end'
      : period
        ? 'Provider distinct accounts over the exact interval'
        : visitors?.basis === 'period_distinct'
          ? 'Distinct retained visitor IDs across the interval'
          : field === 'reach'
            ? 'Sum of observed daily counts, repeats possible'
            : 'Sum of measured account-days';
    const unit = field === 'impressions' ? m.deliveryUnit : visitors ? 'visitors' : field;
    const pending =
      (field === 'impressions' && (!brandView || unit === 'views')
        ? (brandView ? ig : health)?.pendingViews
        : field === 'interactions'
          ? (brandView ? ig : health)?.pendingInteractions
          : []
      )?.filter((d) => d >= m.dateFrom && d <= m.dateTo) ?? [];
    const unsupported =
      !brandView && (!importsMetric(scope, field, selected) || (follower && scope === 'web'));
    const last = follower ? m.followersAsOf : period ? period.until : (observed.at(-1) ?? null);
    const status =
      follower && value !== null && last && last < m.dateTo
        ? 'carried'
        : value !== null
          ? value === 0
            ? 'measured zero'
            : 'measured'
          : unsupported
            ? 'unsupported'
            : pending.length
              ? 'pending'
              : health?.status === 'failed' ||
                  (health?.status === 'partial' &&
                    health.missing.some((v) => v.includes(unit) || v === 'campaigns' || v === 'provider'))
                ? 'failed'
                : 'unknown';
    const measured = period || visitors?.basis === 'period_distinct' ? days : observed.length;
    const excluded = [
      days > measured ? `${days - measured} days without observations` : '',
      pending.length ? 'Pending ' + pending.join(', ') : '',
      brandView && field === 'impressions' ? 'Other units kept separate' : '',
      visitors && visitors.basis !== 'period_distinct' ? 'Expired visitor identities excluded' : ''
    ]
      .filter(Boolean)
      .join('. ');
    return {
      field: String(field),
      value,
      formula,
      unit,
      source,
      accounts: identity,
      calendar,
      last,
      measured,
      days,
      status,
      excluded
    };
  });
  for (const unit of ['impressions', 'views', 'pageviews'] as const) {
    const value = m.deliveryTotals[unit];
    const pending =
      unit === 'views' && brandView
        ? (ig?.pendingViews.filter((d) => d >= m.dateFrom && d <= m.dateTo) ?? [])
        : [];
    if (unit === m.deliveryUnit || (value == null && !pending.length)) continue;
    const dates = m.series.filter((p) => p.deliveries?.[unit] != null);
    facts.push({
      ...facts[0],
      field: unit,
      unit,
      value,
      last: dates.at(-1)?.date ?? null,
      measured: dates.length,
      status: value == null ? 'pending' : value === 0 ? 'measured zero' : 'measured',
      excluded:
        days -
        dates.length +
        ' days without ' +
        unit +
        (pending.length ? '. Pending ' + pending.join(', ') : '')
    });
  }
  if (scope !== 'web') {
    const contributors = m.deltaEvidence ?? [];
    const dates = [...new Set(contributors.flatMap((a) => a.dates))].sort();
    const value = m.followersDeltaAvailable ? m.followersDelta : null;
    facts.push({
      ...facts[4],
      field: 'followersDelta',
      accounts: contributors.map((a) => a.account),
      measured: dates.length,
      last: dates.at(-1) ?? null,
      value,
      unit: 'followers',
      formula: 'Closing stock minus opening stock for accounts with both observations',
      status: value === null ? 'unknown' : value === 0 ? 'measured zero' : 'measured',
      excluded: m.followersAccounts - m.followersDeltaAccounts + ' accounts without baseline'
    });
  }
  if (scope === 'web') {
    const visitors = m.webVisitorsLatestDay;
    facts[4] = {
      ...facts[4],
      unit: 'visitors',
      value: visitors?.visitors ?? null,
      last: visitors?.date ?? null,
      formula: 'Visitors on the latest recorded day',
      measured: m.webCoverage?.visitorDates.length ?? 0,
      excluded: 'Expired identities excluded',
      status: !visitors ? 'unknown' : visitors.visitors === 0 ? 'measured zero' : 'measured'
    };
  }
  for (const [name, set] of Object.entries(m.engagement)) {
    if (!set || typeof set === 'string') continue;
    const contributes = (p: CanonicalBrandMetrics['series'][number]) =>
      fieldMeasured(p, 'interactions') &&
      (set.denominatorKind === 'followers' ||
        (set.denominatorKind === 'daily reach'
          ? fieldMeasured(p, 'reach') && p.reach > 0
          : fieldMeasured(p, 'impressions')));
    const included = m.accounts.filter(
      (a) =>
        set.networks.includes(a.network) &&
        !set.excludedAccounts.some((e) => e.network === a.network && e.accountId === a.accountId) &&
        a.series.some(contributes)
    );
    const sources = name === 'web' ? (m.webDays ?? []) : included.flatMap((a) => a.series);
    const paired = [...new Set(sources.filter(contributes).map((p) => p.date))].sort();
    facts.push({
      field: 'engagement.' + name,
      value: set.rate,
      formula: `${set.numerator} interactions / ${set.denominator ?? 'unknown'} ${set.denominatorKind} x 100`,
      unit: '%',
      source: name,
      accounts: name === 'web' ? ['Website'] : included.map((a) => a.network + '/' + a.accountId),
      calendar,
      last: paired.at(-1) ?? null,
      measured: paired.length,
      days,
      status: set.rate === null ? 'unknown' : set.rate === 0 ? 'measured zero' : 'measured',
      excluded: `${set.uncoveredInteractions} unpaired interactions. ${set.reason ?? ''}`
    });
  }
  return facts;
}

export function explain(f: ReturnType<typeof metricFacts>[number]) {
  return [
    f.formula,
    f.unit,
    f.source,
    f.accounts.join(' / '),
    f.calendar,
    f.status,
    `${f.measured}/${f.days} days`,
    'Last ' + (f.last ?? 'unknown'),
    f.excluded
  ]
    .filter(Boolean)
    .join(' | ');
}

export function comparisons(current: CanonicalBrandMetrics, previous: CanonicalBrandMetrics, scope: Scope) {
  const days = Math.max(
    inclusiveDayCount(current.dateFrom, current.dateTo),
    inclusiveDayCount(previous.dateFrom, previous.dateTo)
  );
  return fields.map((field) => {
    const map = (m: CanonicalBrandMetrics) => {
      const entries: Record<string, Record<string, number>> = {};
      for (const a of m.accounts) {
        if (scope === 'brandSummary' && ['googleAds', 'tiktokAds', 'metaAds'].includes(a.network)) continue;
        if (field === 'impressions' && deliveryUnit(a.network) !== current.deliveryUnit) continue;
        entries[a.network + '::' + a.accountId] = Object.fromEntries(
          a.series.filter((p) => fieldMeasured(p, field)).map((p) => [p.date, p[field]])
        );
      }
      if (
        (scope === 'web' || (scope === 'brandSummary' && m.webCoverage)) &&
        (field !== 'impressions' || current.deliveryUnit === 'pageviews')
      )
        entries.web = Object.fromEntries(
          (m.webDays ?? []).filter((p) => fieldMeasured(p, field)).map((p) => [p.date, p[field]])
        );
      return entries;
    };
    const a = field === 'impressions' ? current.impressionsByAccountDay : map(current),
      b = field === 'impressions' ? previous.impressionsByAccountDay : map(previous);
    const match = compareAccountDays(a, b, current.dateFrom, previous.dateFrom, days);
    const total = (entries: typeof a) => {
      const values = Object.values(entries).flatMap((v) => Object.values(v));
      return values.length ? values.reduce((x, y) => x + y, 0) : null;
    };
    const now = total(a),
      then = total(b);
    return {
      field,
      unit: field === 'impressions' ? current.deliveryUnit : field === 'reach' ? 'summed daily reach' : field,
      matched: {
        now: match.comparedAccountDays ? match.currentValue : null,
        then: match.comparedAccountDays ? match.previousValue : null,
        pct: match.changePct
      },
      observed: {
        now,
        then,
        pct: now !== null && then !== null && then > 0 ? ((now - then) / then) * 100 : null
      },
      paired: match.comparedAccountDays,
      expected: match.expectedAccountDays,
      onlyNow: match.currentOnlyAccountDays,
      onlyThen: match.previousOnlyAccountDays
    };
  });
}

export function completedThrough(brand: Brand, scope: Scope, now = Date.now()) {
  const networks =
    scope === 'brandSummary'
      ? Object.values(brand.connections)
          .filter((c) => c.connected)
          .map((c) => c.network)
      : [scope];
  const convention = describeDayConvention(brand, networks);
  // Unknown ad timezones cannot safely include a day still open anywhere (UTC-12).
  const zones = [
    convention.timeZone,
    ...convention.providerDays.map((d) => (d.timeZone === 'ad account timezone' ? 'Etc/GMT+12' : d.timeZone))
  ];
  return shiftIsoDate(zones.map((z) => localDateOf(now, z)).sort()[0], -1);
}

export function reportEvidence(
  m: CanonicalBrandMetrics,
  workspace: BeeloftDatabase,
  brand: Brand,
  posts: EvolutionPostRow[],
  notice: string | null
) {
  const facts = metricFacts(m, workspace, brand, 'brandSummary');
  const coverage: ReportSectionSnapshot['rows'] = facts.map((f) => ({ label: f.field, value: explain(f) }));
  for (const d of m.dayConvention.providerDays) coverage.push({ label: d.network, value: d.timeZone });
  for (const [k, v] of Object.entries(m.deliveryTotals))
    if (v !== null) coverage.push({ label: k, value: String(v) });
  if (notice) coverage.push({ label: 'Post coverage', value: notice });
  const channels = m.accounts.map((a) => ({
    label: a.network + ' / ' + a.accountId,
    value: fields
      .map((field) => {
        const rows = a.series.filter((p) => fieldMeasured(p, field));
        return `${field === 'impressions' ? deliveryUnit(a.network) : field} ${rows.length ? rows.reduce((v, r) => v + r[field], 0) : 'unknown'} (${rows.length} days)`;
      })
      .join(' | ')
  }));
  if (m.webCoverage)
    channels.push({
      label: 'Website',
      value: `${m.deliveryTotals.pageviews ?? 'unknown'} pageviews | ${m.webUniqueVisitors?.value ?? 'unknown'} visitors (${m.webUniqueVisitors?.basis ?? 'unknown'})`
    });
  const top = posts
    .filter((p) => p.reach !== null)
    .sort((a, b) => b.reach! - a.reach!)
    .slice(0, 10)
    .map((p) => ({
      label: p.network + ' / ' + p.publishedAt.slice(0, 10),
      value: `${p.reach} reach | ${p.title || p.id}`
    }));
  return { coverage, channels, top };
}
