import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSyncHarness, setToday, sumField, type FixtureHandler } from './auditSyncHarness.js';

/** Period end of the provider (Pacific) day `date`: 08:00Z on the following date (#129). */
const periodEnd = (date: string) =>
  `${new Date(Date.parse(`${date}T00:00:00Z`) + 86400000).toISOString().slice(0, 10)}T08:00:00`;
const dayEnd = (date: string) => Math.floor(Date.parse(`${periodEnd(date)}Z`) / 1000);

/** Instagram fixture: reach time series + views total_value for either the 28-day range or one exact day. */
function instagram(opts: {
  reach: Record<string, number>;
  rangeTotal: number;
  dayViews: Record<string, number>;
  rejectCombined?: boolean;
}): FixtureHandler {
  return (url) => {
    if (url.includes('fields=followers_count,username')) return { followers_count: 1000, username: 'ig' };
    if (url.includes('metric=reach&period=day&metric_type=time_series')) {
      return {
        data: [{
          name: 'reach',
          period: 'day',
          values: Object.entries(opts.reach).map(([d, value]) => ({ value, end_time: `${periodEnd(d)}+0000` }))
        }]
      };
    }
    if (url.includes('/insights?metric=views') && url.includes('metric_type=total_value')) {
      const q = new URL(url).searchParams;
      const since = Number(q.get('since'));
      const until = Number(q.get('until'));
      if (until - since !== 86400) return { data: [{ name: 'views', total_value: { value: opts.rangeTotal } }] };
      if (opts.rejectCombined && url.includes('total_interactions')) {
        return new Response(JSON.stringify({ error: { message: 'incompatible metrics' } }), { status: 400 });
      }
      const date = Object.keys(opts.dayViews).find((d) => dayEnd(d) === until);
      if (!date) return new Response('{}', { status: 400 });
      return { data: [{ name: 'views', total_value: { value: opts.dayViews[date] } }] };
    }
    if (url.includes('/media?fields=')) return { data: [] };
    return undefined;
  };
}

describe('audit #116: Instagram range views are never spread across days by reach', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('reach 100/100 with views 1,000 stores the range total as a snapshot and no invented 500/500 split', async () => {
    setToday('2026-12-04T10:00:00.000Z');
    const h = await createSyncHarness('a116-a@beeloft.id', 'instagram');
    // The provider only returns the range total; per-day totals are not available in this scenario.
    await h.sync(instagram({ reach: { '2026-12-02': 100, '2026-12-03': 100 }, rangeTotal: 1000, dayViews: {} }));
    const rows = await h.series();
    expect(rows.find((r) => r.date === '2026-12-02')?.impressions).toBe(0);
    expect(rows.find((r) => r.date === '2026-12-03')?.impressions).toBe(0);
    expect(sumField(rows, 'reach')).toBe(200);
    expect((await h.snapshot())?.totals.views_28d).toMatchObject({ value: 1000, unit: 'views', kind: 'range_total' });
    await h.app.close();
  });

  it('uses the exact total_value of each provider day (unequal views, equal reach)', async () => {
    setToday('2026-12-04T10:00:00.000Z');
    const h = await createSyncHarness('a116-b@beeloft.id', 'instagram');
    await h.sync(
      instagram({
        reach: { '2026-12-02': 100, '2026-12-03': 100 },
        rangeTotal: 1000,
        dayViews: { '2026-12-02': 900, '2026-12-03': 100 }
      })
    );
    const rows = await h.series();
    expect(rows.find((r) => r.date === '2026-12-02')?.impressions).toBe(900);
    expect(rows.find((r) => r.date === '2026-12-03')?.impressions).toBe(100);
    // each day is requested for its exact 24h provider bucket
    const dayCalls = h.seenUrls.filter((u) => u.includes('metric_type=total_value') && u.includes(`until=${dayEnd('2026-12-02')}`));
    expect(dayCalls).toHaveLength(1);
    expect(dayCalls[0]).toContain(`since=${dayEnd('2026-12-01')}`);
    await h.app.close();
  });

  it('without reach buckets the range total is not dumped on today', async () => {
    setToday('2026-12-04T10:00:00.000Z');
    const h = await createSyncHarness('a116-c@beeloft.id', 'instagram');
    await h.sync(instagram({ reach: {}, rangeTotal: 1000, dayViews: {} }));
    expect(sumField(await h.series(), 'impressions')).toBe(0);
    const dates = ['2026-12-03', '2026-12-02'];
    for (const day of dates) {
      expect(h.seenUrls.some(url => url.includes('metric=views') && url.includes(`until=${dayEnd(day)}`))).toBe(true);
    }
    expect((await h.snapshot())?.instagramDaily).toMatchObject({ pendingViews: dates, pendingInteractions: dates });
    await h.app.close();
  });

  it('ignores both combined and standalone completions from a disconnected account', async () => {
    setToday('2026-12-04T10:00:00.000Z');
    const h = await createSyncHarness('a116-switch@beeloft.id', 'instagram');
    await h.sync(instagram({ reach: {}, rangeTotal: 100, dayViews: { '2026-12-03': 100 } }));
    const user = (await h.repo.getUserById(h.userId))!;
    user.workspace.brands.find(b => b.blogId === h.blogId)!.connections.instagram.accountId = 'new';
    const ledger = user.workspace.metricSnapshots![String(h.blogId)].instagram!.totals;
    const old = { ...ledger['day:2026-12-03'], accountId: 'old' };
    ledger['day:2026-12-03'] = { ...old, metric: 'insights.views,total_interactions (total_value)' };
    ledger['day:2026-12-02'] = { ...old, accountId: undefined };
    ledger['interactions:2026-12-02'] = { ...old, metric: 'insights.total_interactions', unit: 'interactions' };
    await h.repo.saveUser(user);
    h.cred.accountId = 'new';
    await h.sync(instagram({ reach: {}, rangeTotal: 0, dayViews: {} }));
    const dates = ['2026-12-03', '2026-12-02'];
    expect((await h.snapshot())?.instagramDaily).toMatchObject({ pendingViews: dates, pendingInteractions: dates });
    await h.app.close();
  });

  it('pages historical days while refreshing recent views and retrying missing interactions', async () => {
    setToday('2026-12-11T10:00:00.000Z');
    const h = await createSyncHarness('a116-d@beeloft.id', 'instagram');
    const reach: Record<string, number> = {};
    const dayViews: Record<string, number> = {};
    for (let d = 1; d <= 10; d += 1) {
      const date = `2026-12-${String(d).padStart(2, '0')}`;
      reach[date] = 50;
      dayViews[date] = d * 10;
    }
    const fixture = instagram({ reach, rangeTotal: 550, dayViews, rejectCombined: true });
    const perDayCalls = () =>
      h.seenUrls.filter((u) => {
        if (!u.includes('metric_type=total_value') || u.includes('total_interactions')) return false;
        const q = new URL(u).searchParams;
        return Number(q.get('until')) - Number(q.get('since')) === 86400;
      }).length;

    await h.sync(fixture);
    expect(perDayCalls()).toBe(6); // newest six days first
    let rows = await h.series();
    expect(rows.find((r) => r.date === '2026-12-10')?.impressions).toBe(100);
    expect(rows.find((r) => r.date === '2026-12-04')?.impressions).toBe(0); // not fetched yet, not invented
    expect(sumField(rows, 'impressions')).toBe(50 + 60 + 70 + 80 + 90 + 100);
    expect((await h.snapshot())?.coverage).toMatchObject({ objectsObserved: 10, objectsCovered: 0 });

    await h.sync(fixture);
    expect(perDayCalls()).toBe(12); // remaining four days plus two recent refreshes
    const progress = (await h.snapshot())?.instagramDaily;
    expect(progress?.pendingInteractions).toHaveLength(10);
    expect(progress?.pendingViews).toHaveLength(0);
    rows = await h.series();
    expect(sumField(rows, 'impressions')).toBe(550);

    await h.sync(fixture);
    expect(perDayCalls()).toBe(18);
    expect(sumField(await h.series(), 'impressions')).toBe(550);
    await h.app.close();
  });
});
