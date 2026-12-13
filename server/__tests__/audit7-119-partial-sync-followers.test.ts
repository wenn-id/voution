import { afterEach, describe, expect, it, vi } from 'vitest';
import { recordInitialMetricSnapshot } from '../services/socialTransport.js';
import { createSyncHarness, jsonResponse, setToday, type FixtureHandler } from './auditSyncHarness.js';

/** Period end of the provider (Pacific) day `date`: 08:00Z on the following date (#129). */
const periodEnd = (date: string) =>
  `${new Date(Date.parse(`${date}T00:00:00Z`) + 86400000).toISOString().slice(0, 10)}T08:00:00`;
const dayEnd = (date: string) => Math.floor(Date.parse(`${periodEnd(date)}Z`) / 1000);

function instagram(opts: {
  followers?: number;
  reach: Record<string, number>;
  dayViews?: Record<string, number>;
  viewsStatus?: number;
}): FixtureHandler {
  return (url) => {
    if (url.includes('fields=followers_count,username')) {
      return opts.followers === undefined ? { username: 'ig' } : { followers_count: opts.followers, username: 'ig' };
    }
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
      if (opts.viewsStatus) return jsonResponse({ error: { message: 'Service temporarily unavailable' } }, opts.viewsStatus);
      const until = Number(new URL(url).searchParams.get('until'));
      const date = Object.keys(opts.dayViews ?? {}).find((d) => dayEnd(d) === until);
      if (!date) return { data: [{ name: 'views', total_value: { value: 1000 } }] };
      return { data: [{ name: 'views', total_value: { value: opts.dayViews![date] } }] };
    }
    if (url.includes('/media?fields=')) return { data: [] };
    return undefined;
  };
}

function twitch(followers: number | 'fail'): FixtureHandler {
  return (url) => {
    if (url.includes('/helix/channels/followers')) {
      return followers === 'fail' ? jsonResponse({ message: 'Service Unavailable' }, 503) : { total: followers };
    }
    if (url.includes('/helix/videos')) return { data: [] };
    return undefined;
  };
}

async function followersKpi(h: Awaited<ReturnType<typeof createSyncHarness>>) {
  const kpi = (await h.summary()).kpis.find((k) => k.id === 'followers') as { value: unknown; deltaText: string };
  return kpi;
}

describe('audit #119: partial responses never erase history or invent audience changes', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('Instagram same-day retry with views 503 keeps the two stored 500-view days and reports a partial sync', async () => {
    setToday('2026-12-04T10:00:00.000Z');
    const h = await createSyncHarness('a119-ig-retry@beeloft.id', 'instagram');
    const reach = { '2026-12-02': 100, '2026-12-03': 100 };
    await h.sync(instagram({ followers: 1000, reach, dayViews: { '2026-12-02': 500, '2026-12-03': 500 } }));
    // retry on the same day: reach succeeds, every views call fails. The day ledger is dropped to
    // force the adapter to ask again, as a cold retry would.
    const user = (await h.repo.getUserById(h.userId))!;
    const snap = user.workspace.metricSnapshots![String(h.blogId)].instagram;
    delete snap.totals['day:2026-12-02'];
    delete snap.totals['day:2026-12-03'];
    await h.repo.saveUser(user);
    const note = await h.sync(instagram({ followers: 1000, reach, viewsStatus: 503 }));
    const rows = await h.series();
    expect(rows.find((r) => r.date === '2026-12-02')?.impressions).toBe(500);
    expect(rows.find((r) => r.date === '2026-12-03')?.impressions).toBe(500);
    expect(note).toContain('partial sync');
    expect((await h.snapshot())?.lastSync).toMatchObject({ status: 'partial' });
    expect((await h.snapshot())?.lastSync?.unavailable).toContain('daily views');
    await h.app.close();
  });

  it('Twitch: 54,943 followers then a failed followers request is not a -54,943 loss', async () => {
    setToday('2026-12-01T10:00:00.000Z');
    const h = await createSyncHarness('a119-tw-fail@beeloft.id', 'twitch', { accessToken: 'client123:tokenabc' });
    await h.sync(twitch(54943));
    setToday('2026-12-02T10:00:00.000Z');
    const note = await h.sync(twitch('fail'));
    const rows = await h.series();
    expect(rows.find((r) => r.date === '2026-12-01')).toMatchObject({ followers: 54943, followersObserved: true });
    expect(rows.find((r) => r.date === '2026-12-02')?.followersObserved).not.toBe(true);
    const kpi = await followersKpi(h);
    expect(kpi.value).toBe(54943);
    expect(kpi.deltaText).not.toContain('-54943');
    expect(note).toContain('followers unavailable');
    expect((await h.snapshot())?.lastSync).toMatchObject({ status: 'partial', unavailable: ['followers'] });
    await h.app.close();
  });

  it('a synthetic zero followed by the first measured 54,943 is not +54,943 growth', async () => {
    setToday('2026-12-01T10:00:00.000Z');
    const h = await createSyncHarness('a119-tw-zero@beeloft.id', 'twitch', { accessToken: 'client123:tokenabc' });
    // row a pre-audit connect flow wrote for an unknown count
    const user = (await h.repo.getUserById(h.userId))!;
    user.workspace.metricsSeries[String(h.blogId)] = {
      twitch: [{ date: '2026-12-01', impressions: 0, reach: 0, followers: 0, interactions: 0, clicks: 0 }]
    };
    await h.repo.saveUser(user);
    setToday('2026-12-02T10:00:00.000Z');
    await h.sync(twitch(54943));
    const kpi = await followersKpi(h);
    expect(kpi.value).toBe(54943);
    expect(kpi.deltaText).not.toContain('+54943');
    expect(kpi.deltaText).toContain('Net change unavailable');
    await h.app.close();
  });

  it('an unknown count at connect time is stored as unobserved, and a single genuine row has no delta', async () => {
    setToday('2026-12-01T10:00:00.000Z');
    const h = await createSyncHarness('a119-tw-init@beeloft.id', 'twitch', { accessToken: 'client123:tokenabc' });
    const user = (await h.repo.getUserById(h.userId))!;
    const brand = user.workspace.brands.find((b) => b.blogId === h.blogId)!;
    recordInitialMetricSnapshot(user.workspace, brand, 'twitch', null);
    await h.repo.saveUser(user);
    expect((await h.series())[0]).toMatchObject({ date: '2026-12-01', followersObserved: false });
    await h.sync(twitch(54943));
    const kpi = await followersKpi(h);
    expect(kpi.value).toBe(54943);
    expect(kpi.deltaText).toContain('Net change unavailable');
    await h.app.close();
  });

  it('a measured zero is a real observation: 0 then 10 followers is +10', async () => {
    setToday('2026-12-01T10:00:00.000Z');
    const h = await createSyncHarness('a119-tw-real0@beeloft.id', 'twitch', { accessToken: 'client123:tokenabc' });
    await h.sync(twitch(0));
    expect((await h.series())[0]).toMatchObject({ followers: 0, followersObserved: true });
    setToday('2026-12-02T10:00:00.000Z');
    await h.sync(twitch(10));
    expect((await followersKpi(h)).deltaText).toContain('+10 net');
    await h.app.close();
  });

  it('Instagram: the profile count is stored on the observation date only, so 1,000 -> 1,100 is +100', async () => {
    setToday('2026-12-02T10:00:00.000Z');
    const h = await createSyncHarness('a119-ig-hist@beeloft.id', 'instagram');
    await h.sync(instagram({ followers: 1000, reach: { '2026-11-30': 40, '2026-12-01': 50 } }));
    setToday('2026-12-03T10:00:00.000Z');
    await h.sync(instagram({ followers: 1100, reach: { '2026-11-30': 40, '2026-12-01': 50, '2026-12-02': 60 } }));
    const rows = await h.series();
    for (const d of ['2026-11-30', '2026-12-01']) {
      expect(rows.find((r) => r.date === d)?.followersObserved).not.toBe(true);
      expect(rows.find((r) => r.date === d)?.followers).toBe(0);
    }
    expect(rows.find((r) => r.date === '2026-12-02')).toMatchObject({ followers: 1000, followersObserved: true, reach: 60 });
    expect(rows.find((r) => r.date === '2026-12-03')).toMatchObject({ followers: 1100, followersObserved: true });
    const kpi = await followersKpi(h);
    expect(kpi.value).toBe(1100);
    expect(kpi.deltaText).toContain('+100 net');
    await h.app.close();
  });

  it('Instagram: counts a pre-audit sync copied onto historical days stop being a baseline', async () => {
    setToday('2026-12-03T10:00:00.000Z');
    const h = await createSyncHarness('a119-ig-legacy@beeloft.id', 'instagram');
    const user = (await h.repo.getUserById(h.userId))!;
    user.workspace.metricsSeries[String(h.blogId)] = {
      instagram: ['2026-11-30', '2026-12-01', '2026-12-02'].map((date) => ({
        date, impressions: 0, reach: 10, followers: 900, interactions: 0, clicks: 0
      }))
    };
    await h.repo.saveUser(user);
    await h.sync(instagram({ followers: 1100, reach: { '2026-12-02': 10 } }));
    const rows = await h.series();
    expect(rows.find((r) => r.date === '2026-11-30')).toMatchObject({ followers: 900, followersObserved: false });
    const kpi = await followersKpi(h);
    expect(kpi.value).toBe(1100);
    expect(kpi.deltaText).not.toContain('+200');
    expect(kpi.deltaText).toContain('Net change unavailable');
    await h.app.close();
  });

  it('Instagram: a profile response without followers_count leaves the earlier count in place', async () => {
    setToday('2026-12-02T10:00:00.000Z');
    const h = await createSyncHarness('a119-ig-nofield@beeloft.id', 'instagram');
    await h.sync(instagram({ followers: 1000, reach: {} }));
    setToday('2026-12-03T10:00:00.000Z');
    const note = await h.sync(instagram({ reach: {} }));
    expect((await followersKpi(h)).value).toBe(1000);
    expect(note).toContain('followers unavailable');
    await h.app.close();
  });

  it('Facebook: a same-day response that omits two metrics does not zero the stored 900 views and 50 engagements', async () => {
    const page = (metrics: Record<string, number>): FixtureHandler => (url) => {
      if (url.includes('fields=')&& !url.includes('/insights') && !url.includes('/posts')) return { fan_count: 500, followers_count: 500, name: 'Page' };
      if (url.includes('/insights')) {
        const wanted = new URL(url).searchParams.get('metric')!.split(',');
        return {
          data: wanted
            .filter((name) => name in metrics)
            .map((name) => ({ name, period: 'day', values: [{ value: metrics[name], end_time: '2026-12-03T08:00:00+0000' }] }))
        };
      }
      if (url.includes('/posts')) return { data: [] };
      return undefined;
    };
    setToday('2026-12-03T10:00:00.000Z');
    const h = await createSyncHarness('a119-fb@beeloft.id', 'facebook');
    await h.sync(page({ page_media_view: 900, page_post_engagements: 50 }));
    await h.sync(page({ page_impressions_unique: 600 }));
    const day = (await h.series()).find((r) => r.date === '2026-12-02');
    expect(day).toMatchObject({ impressions: 900, reach: 600, interactions: 50 });
    expect(day?.followersObserved).not.toBe(true);
    expect((await h.series()).find((r) => r.date === '2026-12-03')).toMatchObject({ followers: 500, followersObserved: true });
    await h.app.close();
  });
});
