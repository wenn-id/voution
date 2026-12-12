import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSyncHarness, setToday, sumField, type FixtureHandler } from './auditSyncHarness.js';

/**
 * Issue #115: lifetime/rolling provider counters were written as daily impressions and reach, so the
 * same history was added again on every daily sync. Each case replays the issue's two-day scenario.
 */
describe('audit #115: lifetime and rolling counters are not daily metrics', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const youtube = (lifetimeViews: number): FixtureHandler => (url) => {
    if (url.includes('/youtube/v3/channels')) {
      return { items: [{ id: 'UC1', snippet: { title: 'Ch' }, statistics: { subscriberCount: '500', viewCount: String(lifetimeViews) } }] };
    }
    return undefined;
  };

  it('YouTube: constant 1,000,000 lifetime views over two daily syncs add 0 views, not 2,000,000', async () => {
    setToday('2026-12-01T10:00:00.000Z');
    const h = await createSyncHarness('a115-yt@beeloft.id', 'youtube');
    await h.sync(youtube(1_000_000));
    expect(sumField(await h.series(), 'impressions')).toBe(0);
    expect(sumField(await h.series(), 'reach')).toBe(0);

    setToday('2026-12-02T10:00:00.000Z');
    await h.sync(youtube(1_000_000));
    expect(sumField(await h.series(), 'impressions')).toBe(0);
    expect(sumField(await h.series(), 'reach')).toBe(0);
    expect(await h.kpi('impressions')).toBe(0);
    expect(await h.kpi('reach')).toBe('—');

    // The lifetime value is preserved, explicitly named, outside the daily series.
    const snap = await h.snapshot();
    expect(snap?.totals.lifetime_views).toMatchObject({ value: 1_000_000, kind: 'lifetime', unit: 'views', intervalStart: null });

    // Day 3: the counter grows by 1,234 -> exactly 1,234 views on that day, and still no reach.
    setToday('2026-12-03T10:00:00.000Z');
    await h.sync(youtube(1_001_234));
    const rows = await h.series();
    expect(rows.find((r) => r.date === '2026-12-03')?.impressions).toBe(1234);
    expect(sumField(rows, 'impressions')).toBe(1234);
    expect(sumField(rows, 'reach')).toBe(0);
    await h.app.close();
  });

  it('YouTube: a second sync on the same day replaces the day value instead of adding it again', async () => {
    setToday('2026-12-01T10:00:00.000Z');
    const h = await createSyncHarness('a115-yt2@beeloft.id', 'youtube');
    await h.sync(youtube(1_000_000));
    setToday('2026-12-02T08:00:00.000Z');
    await h.sync(youtube(1_000_100));
    setToday('2026-12-02T20:00:00.000Z');
    await h.sync(youtube(1_000_250));
    expect(sumField(await h.series(), 'impressions')).toBe(250);
    await h.app.close();
  });

  it('YouTube: lifetime video views are not written to the publication date or to today', async () => {
    const withVideo: FixtureHandler = (url) => {
      if (url.includes('/youtube/v3/channels')) {
        return {
          items: [{
            id: 'UC1',
            statistics: { subscriberCount: '500', viewCount: '1000000' },
            contentDetails: { relatedPlaylists: { uploads: 'UU1' } }
          }]
        };
      }
      if (url.includes('/youtube/v3/playlistItems')) return { items: [{ contentDetails: { videoId: 'v1' } }] };
      if (url.includes('/youtube/v3/videos')) {
        return {
          items: [{
            id: 'v1',
            snippet: { title: 'Old hit', publishedAt: '2026-11-20T00:00:00Z' },
            statistics: { viewCount: '900000', likeCount: '40', commentCount: '2' }
          }]
        };
      }
      return undefined;
    };
    setToday('2026-12-01T10:00:00.000Z');
    const h = await createSyncHarness('a115-yt3@beeloft.id', 'youtube');
    await h.sync(withVideo);
    setToday('2026-12-02T10:00:00.000Z');
    await h.sync(withVideo);
    const rows = await h.series();
    expect(rows.find((r) => r.date === '2026-11-20')).toBeUndefined();
    expect(sumField(rows, 'impressions')).toBe(0);
    expect(sumField(rows, 'reach')).toBe(0);
    expect(sumField(rows, 'interactions')).toBe(0);
    await h.app.close();
  });

  it('TikTok: one video at 1,000 lifetime views over two daily syncs yields 0, not 2,000', async () => {
    const tiktok = (views: number): FixtureHandler => (url) => {
      if (url.includes('/v2/user/info/')) return { data: { user: { follower_count: 55, display_name: 'tt' } } };
      if (url.includes('/v2/video/list/')) {
        return { data: { videos: [{ id: 'tv1', title: 'clip', create_time: 1795000000, view_count: views, like_count: 0, comment_count: 0, share_count: 0 }] } };
      }
      return undefined;
    };
    setToday('2026-12-01T10:00:00.000Z');
    const h = await createSyncHarness('a115-tt@beeloft.id', 'tiktok');
    await h.sync(tiktok(1000));
    setToday('2026-12-02T10:00:00.000Z');
    await h.sync(tiktok(1000));
    expect(sumField(await h.series(), 'impressions')).toBe(0);
    expect(sumField(await h.series(), 'reach')).toBe(0);
    expect(await h.kpi('impressions')).toBe(0);
    expect(await h.kpi('reach')).toBe('—');
    expect((await h.snapshot())?.objects['video:tv1']?.latest.values.views).toBe(1000);
    expect((await h.snapshot())?.coverage).toMatchObject({ basis: 'recent_objects', objectLimit: 15, objectsObserved: 1, objectsCovered: 1 });
    await h.app.close();
  });

  it('Twitch: one VOD at 1,000 lifetime views over two daily syncs yields 0, not 2,000', async () => {
    const twitch: FixtureHandler = (url) => {
      if (url.includes('/helix/channels/followers')) return { total: 10 };
      if (url.includes('/helix/videos')) {
        return { data: [{ id: 'vod1', title: 'stream', created_at: '2026-11-25T00:00:00Z', view_count: 1000, type: 'archive' }] };
      }
      return undefined;
    };
    setToday('2026-12-01T10:00:00.000Z');
    const h = await createSyncHarness('a115-tw@beeloft.id', 'twitch', { accessToken: 'client123:tokenabc' });
    await h.sync(twitch);
    setToday('2026-12-02T10:00:00.000Z');
    await h.sync(twitch);
    expect(sumField(await h.series(), 'impressions')).toBe(0);
    expect(sumField(await h.series(), 'reach')).toBe(0);
    expect(await h.kpi('impressions')).toBe(0);
    expect((await h.snapshot())?.totals.recent_vod_lifetime_views).toMatchObject({ value: 1000, kind: 'lifetime' });
    await h.app.close();
  });

  it('Pinterest: monthly_views=3,000 over two daily syncs is a rolling snapshot, not 6,000 daily views', async () => {
    const pinterest: FixtureHandler = (url) => {
      if (url.endsWith('/v5/user_account')) return { username: 'pin', follower_count: 20, monthly_views: 3000 };
      return undefined; // dated analytics unavailable in this scenario
    };
    setToday('2026-12-01T10:00:00.000Z');
    const h = await createSyncHarness('a115-pin@beeloft.id', 'pinterest');
    await h.sync(pinterest);
    setToday('2026-12-02T10:00:00.000Z');
    await h.sync(pinterest);
    expect(sumField(await h.series(), 'impressions')).toBe(0);
    expect(sumField(await h.series(), 'reach')).toBe(0);
    expect(await h.kpi('impressions')).toBe('—');
    expect(await h.kpi('reach')).toBe('—');
    const total = (await h.snapshot())?.totals.monthly_views;
    expect(total).toMatchObject({ value: 3000, kind: 'rolling', unit: 'views' });
    expect(total?.intervalStart).toBeTruthy();
    await h.app.close();
  });

  it('Pinterest: dated account analytics are imported once per UTC day and re-imports do not double', async () => {
    const pinterest: FixtureHandler = (url) => {
      if (url.endsWith('/v5/user_account')) return { username: 'pin', follower_count: 20, monthly_views: 3000 };
      if (url.includes('/v5/user_account/analytics')) {
        return {
          all: {
            daily_metrics: [
              { data_status: 'READY', date: '2026-11-30', metrics: { IMPRESSION: 120, ENGAGEMENT: 7, OUTBOUND_CLICK: 3 } },
              { data_status: 'READY', date: '2026-12-01', metrics: { IMPRESSION: 80, ENGAGEMENT: 5, OUTBOUND_CLICK: 1 } },
              { data_status: 'PROCESSING', date: '2026-12-02', metrics: { IMPRESSION: 9999 } }
            ]
          }
        };
      }
      return undefined;
    };
    setToday('2026-12-02T10:00:00.000Z');
    const h = await createSyncHarness('a115-pin2@beeloft.id', 'pinterest');
    await h.sync(pinterest);
    await h.sync(pinterest);
    const rows = await h.series();
    expect(sumField(rows, 'impressions')).toBe(200);
    expect(sumField(rows, 'interactions')).toBe(12);
    expect(sumField(rows, 'clicks')).toBe(4);
    expect(sumField(rows, 'reach')).toBe(0);
    await h.app.close();
  });

  it('flags pre-audit daily rows invalid and excludes them from totals', async () => {
    setToday('2026-12-02T10:00:00.000Z');
    const h = await createSyncHarness('a115-legacy@beeloft.id', 'youtube');
    const userRow = (await h.repo.getUserById(h.userId))!;
    userRow.workspace.metricsSeries[String(h.blogId)] = {
      youtube: [
        { date: '2026-11-30', impressions: 1_000_000, reach: 1_000_000, followers: 500, interactions: 42, clicks: 0 },
        { date: '2026-12-01', impressions: 1_000_000, reach: 1_000_000, followers: 500, interactions: 42, clicks: 0 }
      ]
    };
    await h.repo.saveUser(userRow);
    await h.sync(youtube(1_000_000));
    expect(await h.kpi('impressions')).toBe('—');
    expect(await h.kpi('reach')).toBe('—');
    const rows = await h.series();
    expect(rows.find((r) => r.date === '2026-11-30')?.invalid).toEqual(expect.arrayContaining(['impressions', 'reach', 'interactions']));
    // The stored legacy numbers are kept for audit, only flagged.
    expect(rows.find((r) => r.date === '2026-11-30')?.impressions).toBe(1_000_000);
    await h.app.close();
  });
});
