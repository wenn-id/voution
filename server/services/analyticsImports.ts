import type { Brand, BeeloftDatabase, NetworkKey, WebEventRow, EvolutionPostRow } from '../types.js';
import { fieldMeasured, deliveryUnit } from './metricCoverage.js';
import { describeDayConvention, type CanonicalBrandMetrics } from './analyticsMetrics.js';
import { isCalendarDate } from './reportingInterval.js';
import { readCampaign } from './adCampaignMetrics.js';

type Order = NonNullable<BeeloftDatabase['conversionOrders']>[string][number];
export function importOrders(workspace: BeeloftDatabase, brand: Brand, input: unknown) {
  if (!Array.isArray(input) || input.length < 1 || input.length > 500) return false;
  const orders = new Map(
    (workspace.conversionOrders?.[String(brand.blogId)] ?? []).map((o) => [o.transactionId, o])
  );
  for (const row of input) {
    if (
      !row ||
      ![row.transactionId, row.sessionId].every(
        (s) => typeof s === 'string' && /^[A-Za-z0-9:_-]{1,64}$/.test(s)
      ) ||
      typeof row.at !== 'string' ||
      !/T.*(Z|[+-]\d\d:\d\d)$/.test(row.at) ||
      !isCalendarDate(row.at.slice(0, 10)) ||
      !Number.isFinite(Date.parse(row.at)) ||
      Date.parse(row.at) > Date.now() ||
      typeof row.currency !== 'string' ||
      !/^[A-Z]{3}$/.test(row.currency) ||
      !Number.isFinite(row.amount) ||
      row.amount < 0 ||
      row.amount > 1e12
    )
      return false;
    const { transactionId, sessionId, amount, currency } = row;
    const order: Order = { transactionId, sessionId, amount, currency, at: new Date(row.at).toISOString() };
    const old = orders.get(transactionId);
    if (
      old &&
      (old.sessionId !== sessionId ||
        old.at !== order.at ||
        old.amount !== amount ||
        old.currency !== currency)
    )
      return false;
    orders.set(transactionId, order);
  }
  if (orders.size > 5000) return false;
  workspace.conversionOrders ??= {};
  workspace.conversionOrders[String(brand.blogId)] = [...orders.values()];
  return true;
}

export function journeys(
  workspace: BeeloftDatabase,
  brand: Brand,
  events: WebEventRow[],
  posts: EvolutionPostRow[],
  pillars: Record<string, { pillarLabel: string }>,
  since: string,
  until: string,
  lookback: number
) {
  const byId = new Map(posts.map((p) => [p.id, p]));
  const days = lookback * 86400000;
  const touches = new Map<string, WebEventRow[]>();
  const visitors = new Map<string, Set<string>>();
  const landing = new Map<string, WebEventRow>();
  let clicks = 0,
    unknownClicks = 0;
  for (const event of [...events].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    if (
      event.blogId !== brand.blogId ||
      event.createdAt >= until ||
      !['pageview', 'session', 'click', 'smartlink_click'].includes(event.eventType)
    )
      continue;
    const key = event.sessionId;
    const set = visitors.get(key) ?? new Set<string>();
    set.add(event.visitorId);
    visitors.set(key, set);
    if (event.utmContent) landing.set(key, event);
    else if (event.eventType === 'pageview' && event.utmSource) landing.delete(key);
    if (event.eventType !== 'click' && event.eventType !== 'smartlink_click') continue;
    const entry = landing.get(key);
    const tag =
      event.utmContent ??
      (entry && Date.parse(event.createdAt) - Date.parse(entry.createdAt) <= 86400000
        ? entry.utmContent
        : null);
    const post = tag ? byId.get(tag) : undefined;
    const valid = post && post.publishedTime && Date.parse(post.publishedTime) <= Date.parse(event.createdAt);
    if (event.createdAt >= since) {
      clicks++;
      if (!valid) unknownClicks++;
    }
    const list = touches.get(key) ?? [];
    list.push({ ...event, utmContent: valid ? tag : null });
    touches.set(key, list);
  }
  type Bucket = {
    post: string;
    pillar: string;
    source: string;
    currency: string;
    orders: number;
    revenue: number;
    sessions: Set<string>;
  };
  const groups = new Map<string, Bucket>();
  for (const o of workspace.conversionOrders?.[String(brand.blogId)] ?? []) {
    if (o.at < since || o.at >= until) continue;
    const click =
      visitors.get(o.sessionId)?.size === 1 && o.sessionId !== 'ses-anon'
        ? touches
            .get(o.sessionId)
            ?.filter((t) => t.createdAt <= o.at && Date.parse(o.at) - Date.parse(t.createdAt) <= days)
            .at(-1)
        : undefined;
    const post = click?.utmContent ?? 'Unknown';
    const pillar = click?.utmContent ? (pillars[post]?.pillarLabel ?? 'Unclassified') : 'Unknown';
    const source = click?.utmSource ?? (click?.eventType === 'smartlink_click' ? 'SmartLink' : 'Unknown');
    const key = JSON.stringify([post, pillar, source, o.currency]);
    const g = groups.get(key) ?? {
      post,
      pillar,
      source,
      currency: o.currency,
      orders: 0,
      revenue: 0,
      sessions: new Set<string>()
    };
    g.sessions.add(o.sessionId);
    g.orders++;
    g.revenue += o.amount;
    groups.set(key, g);
  }
  return {
    clicks,
    unknownClicks,
    lookback,
    rule: 'Last preceding click in the same session. Unknown and ambiguous sessions remain unattributed.',
    groups: [...groups.values()].map((g) => ({
      ...g,
      sessions: g.sessions.size,
      revenue: Number(g.revenue.toFixed(6))
    }))
  };
}

export type NativeRow = {
  accountId: string;
  date: string;
  unit: string;
  timezone: string;
  currency?: string | null;
  attributionWindow?: string | null;
  value: number;
};
export function validExport(input: unknown): input is NativeRow[] {
  if (!Array.isArray(input) || !input.length || input.length > 366) return false;
  const seen = new Set<string>();
  for (const r of input) {
    if (
      !r ||
      typeof r.date !== 'string' ||
      !isCalendarDate(r.date) ||
      ![r.accountId, r.unit, r.timezone].every(
        (s) => typeof s === 'string' && s.length > 0 && s.length <= 120
      ) ||
      ![r.currency, r.attributionWindow].every(
        (s) => s == null || (typeof s === 'string' && s.length <= 100)
      ) ||
      !Number.isFinite(r.value) ||
      r.value < 0 ||
      r.value > 1e15
    )
      return false;
    const k = JSON.stringify([r.date, r.accountId, r.unit, r.currency, r.attributionWindow]);
    if (seen.has(k)) return false;
    seen.add(k);
  }
  return true;
}

// Only replace a value on a new, immutable comparison sheet with compatible dimensions.
// The provider input never mutates published analytics or the original archive.
export function reconcile(
  workspace: BeeloftDatabase,
  brand: Brand,
  net: NetworkKey,
  metrics: CanonicalBrandMetrics,
  rows: NativeRow[]
) {
  const calendar = describeDayConvention(brand, [net]).providerDays[0]?.timeZone ?? brand.timezone;
  return rows.map((r) => {
    const reasons: string[] = [];
    const account = metrics.accounts.find((a) => a.accountId === r.accountId && a.network === net);
    const point = account?.series.find((p) => p.date === r.date);
    const money = ['spend', 'revenue'].includes(r.unit);
    const field =
      r.unit === deliveryUnit(net)
        ? 'impressions'
        : r.unit === 'reach' || r.unit === 'clicks' || r.unit === 'interactions'
          ? r.unit
          : null;
    const published =
      net === 'googleAds' || net === 'tiktokAds' || net === 'metaAds' ? brand[`${net}Import`] : null;
    const generation = workspace.adCampaigns.filter(
      (c) =>
        published &&
        c.blogId === brand.blogId &&
        c.platform === net &&
        c.providerAccountId === r.accountId &&
        c.source === 'imported' &&
        c.importGeneration === published.generationId
    );
    const campaigns = generation
      .map((c) => readCampaign(workspace, brand, c, { dateFrom: r.date, dateTo: r.date, preset: 'custom' }))
      .filter((c) => c.metricsStatus === 'current');
    const zones = new Set(generation.map((c) => c.reportingTimeZone));
    const actualZone =
      calendar === 'ad account timezone'
        ? zones.size === 1
          ? generation[0]?.reportingTimeZone
          : undefined
        : calendar;
    if (money && (!published || campaigns.length !== published.campaigns))
      reasons.push('incomplete campaign coverage');
    if (!account && !campaigns.length) reasons.push('account missing');
    if (!actualZone || actualZone !== r.timezone)
      reasons.push(actualZone ? 'timezone mismatch' : 'provider timezone unavailable');
    if (r.date < metrics.dateFrom || r.date > metrics.dateTo) reasons.push('outside window');
    if (!field && !money) reasons.push('unit mismatch');
    let local = point && field && fieldMeasured(point, field) ? point[field] : null;
    if (money) {
      const compatible = campaigns.filter((c) => c.currency === r.currency && !!r.currency);
      if (!compatible.length || compatible.length !== campaigns.length)
        reasons.push('currency or campaign coverage mismatch');
      if (r.unit === 'revenue' && (!r.attributionWindow || /unknown|not returned/i.test(r.attributionWindow)))
        reasons.push('attribution window unavailable');
      if (
        (r.unit === 'revenue' || r.attributionWindow) &&
        compatible.some((c) => (c.attributionWindow ?? null) !== (r.attributionWindow ?? null))
      )
        reasons.push('attribution window mismatch');
      if (
        compatible.length &&
        !reasons.length &&
        compatible.every((c) => r.unit === 'spend' || c.revenue !== null)
      )
        local = compatible.reduce((sum, c) => sum + (r.unit === 'spend' ? c.spend : c.revenue!), 0);
    } else {
      if (r.currency) reasons.push('currency mismatch');
      if (r.attributionWindow) reasons.push('attribution window mismatch');
    }
    if (local === null) reasons.push('no matching measurement');
    const delta = reasons.length ? null : Number((r.value - local!).toFixed(6));
    return {
      account: r.accountId,
      date: r.date,
      unit: r.unit,
      timezone: r.timezone,
      currency: r.currency ?? null,
      attributionWindow: r.attributionWindow ?? null,
      local,
      native: r.value,
      delta,
      corrected: delta === null ? null : r.value,
      reason: reasons.join(', ') || (delta === 0 ? 'matched' : 'value differs, cause unverified')
    };
  });
}
