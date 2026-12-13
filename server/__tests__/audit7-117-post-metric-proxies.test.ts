import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSyncHarness, setToday, type FixtureHandler } from './auditSyncHarness.js';

/** Issue #117: post-level reach, impressions and clicks were filled with unrelated proxies. */
describe('audit #117: post metrics are measured or null, never proxies', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const igBase = (media: unknown[], insights?: (mediaId: string, url: string) => unknown): FixtureHandler => (url) => {
    if (url.includes('fields=followers_count,username')) return { followers_count: 54943, username: 'ig' };
    if (url.includes('/media?fields=')) return { data: media };
    const m = url.match(/\/([^/?]+)\/insights\?metric=reach/);
    if (m && !url.includes('period=day')) return insights ? insights(m[1], url) : new Response('{}', { status: 400 });
    if (url.includes('/insights?')) return new Response('{}', { status: 400 });
    return undefined;
  };

  it('Instagram: 60 likes + 14 comments are not reported as reach 74; real media insights are used', async () => {
    setToday('2026-12-03T10:00:00.000Z');
    const h = await createSyncHarness('a117-ig@beeloft.id', 'instagram');
    const media = [{ id: 'm1', caption: 'Reel', media_type: 'REELS', timestamp: '2026-12-02T05:00:00+0000', like_count: 60, comments_count: 14 }];

    // 1) insights unavailable -> reach/impressions are null, not 74
    await h.sync(igBase(media));
    let row = (await h.summary()).topPosts[0];
    expect(row.reach).toBeNull();
    expect(row.impressions).toBeNull();
    expect(row.clicks).toBeNull();
    expect(row.interactions).toBe(74);
    expect(row.engagementRate).toBeNull(); // default REACH basis, reach not measured

    // 2) GET /{media-id}/insights returns reach 2,000 and views 3,500
    await h.sync(
      igBase(media, () => ({
        data: [
          { name: 'reach', values: [{ value: 2000 }] },
          { name: 'views', values: [{ value: 3500 }] }
        ]
      }))
    );
    expect(h.seenUrls.some((u) => u.includes('/m1/insights?metric=reach,views'))).toBe(true);
    row = (await h.summary()).topPosts[0];
    expect(row.reach).toBe(2000);
    expect(row.impressions).toBe(3500);
    expect(row.impressionsUnit).toBe('views');
    expect(row.clicks).toBeNull();
    expect(row.engagementRate).toBe(3.7); // 74 / 2,000 reach
    expect(row.engagementBasis).toBe('reach');
    expect(row.engagementDenominator).toBe(2000);
    expect(row.metricsSource).toBe('instagram:/{media-id}/insights');
    await h.app.close();
  });

  it('Instagram: a bounded insights budget keeps earlier measured values instead of nulling or inventing them', async () => {
    setToday('2026-12-03T10:00:00.000Z');
    const h = await createSyncHarness('a117-ig2@beeloft.id', 'instagram');
    const media = Array.from({ length: 10 }, (_, i) => ({
      id: `m${i}`,
      timestamp: `2026-11-${String(10 + i).padStart(2, '0')}T05:00:00+0000`,
      like_count: 1,
      comments_count: 0
    }));
    const fixture = igBase(media, (id) => ({ data: [{ name: 'reach', values: [{ value: 100 + Number(id.slice(1)) }] }] }));
    const insightCalls = () => h.seenUrls.filter((u) => /\/m\d\/insights\?metric=reach,views/.test(u)).length;
    await h.sync(fixture);
    expect(insightCalls()).toBe(8);
    expect((await h.posts()).filter((p) => p.reach !== null)).toHaveLength(8);
    await h.sync(fixture);
    expect(insightCalls()).toBe(16);
    const rows = await h.posts();
    expect(rows.filter((p) => p.reach !== null)).toHaveLength(10);
    expect(rows.find((p) => p.id === 'ext-ig-m3')?.reach).toBe(103);
    await h.app.close();
  });

  it('Facebook: 3 shares are not reported as reach or impressions 3', async () => {
    setToday('2026-12-03T10:00:00.000Z');
    const h = await createSyncHarness('a117-fb@beeloft.id', 'facebook');
    await h.sync((url) => {
      if (url.includes('fields=followers_count,fan_count,name')) return { followers_count: 900, fan_count: 900, name: 'Page' };
      if (url.includes('/insights?metric=')) return { data: [] };
      if (url.includes('/posts?fields=')) return { data: [{ id: 'p1', message: 'hi', created_time: '2026-12-01T00:00:00+0000', shares: { count: 3 } }] };
      return undefined;
    });
    const row = (await h.summary()).topPosts[0];
    expect(row.reach).toBeNull();
    expect(row.impressions).toBeNull();
    expect(row.clicks).toBeNull();
    expect(row.engagementRate).toBeNull();
    await h.app.close();
  });

  it('X: 5 retweets are not reported as 5 clicks, and impressions are not reported as reach', async () => {
    setToday('2026-12-03T10:00:00.000Z');
    const h = await createSyncHarness('a117-x@beeloft.id', 'twitter');
    await h.sync((url) => {
      if (url.includes('user.fields=public_metrics')) return { data: { id: 'acct-1', public_metrics: { followers_count: 200 } } };
      if (url.includes('/tweets?')) {
        return { data: [{ id: 't1', text: 'hello', created_at: '2026-12-01T12:00:00Z', public_metrics: { impression_count: 400, like_count: 3, retweet_count: 5, reply_count: 0 } }] };
      }
      return undefined;
    });
    const row = (await h.summary()).topPosts[0];
    expect(row.clicks).toBeNull();
    expect(row.reach).toBeNull();
    expect(row.impressions).toBe(400);
    expect(row.impressionsUnit).toBe('impressions');
    expect(row.interactions).toBe(8);
    await h.app.close();
  });

  it('Bluesky: 1,000 followers are not reported as post reach 1,000 nor as 250 daily impressions', async () => {
    setToday('2026-12-03T10:00:00.000Z');
    const h = await createSyncHarness('a117-bsky@beeloft.id', 'bluesky', { accountId: 'did:plc:brand' });
    await h.sync((url) => {
      if (url.includes('getProfile')) return { did: 'did:plc:brand', handle: 'brand.bsky.social', followersCount: 1000 };
      if (url.includes('getAuthorFeed')) {
        return {
          feed: [{
            post: {
              uri: 'at://did:plc:brand/app.bsky.feed.post/3k1',
              author: { did: 'did:plc:brand' },
              record: { text: 'post', createdAt: '2026-12-03T01:00:00Z' },
              likeCount: 2, repostCount: 4, replyCount: 0
            }
          }]
        };
      }
      return undefined;
    });
    const row = (await h.summary()).topPosts[0];
    expect(row.reach).toBeNull();
    expect(row.impressions).toBeNull();
    expect(row.clicks).toBeNull(); // 4 reposts are not clicks
    expect(row.interactions).toBe(6);
    const series = await h.series();
    expect(series.reduce((s, r) => s + r.impressions, 0)).toBe(0);
    expect(series.reduce((s, r) => s + r.reach, 0)).toBe(0);
    expect(await h.kpi('impressions')).toBe('—');
    expect(await h.kpi('reach')).toBe('—');
    await h.app.close();
  });

  it('YouTube and TikTok: likes/shares are not clicks and views are not reach', async () => {
    setToday('2026-12-03T10:00:00.000Z');
    const yt = await createSyncHarness('a117-yt@beeloft.id', 'youtube');
    await yt.sync((url) => {
      if (url.includes('/youtube/v3/channels')) return { items: [{ id: 'UC1', statistics: { subscriberCount: '500', viewCount: '9000' }, contentDetails: { relatedPlaylists: { uploads: 'UU1' } } }] };
      if (url.includes('/playlistItems')) return { items: [{ contentDetails: { videoId: 'v1' } }] };
      if (url.includes('/youtube/v3/videos')) return { items: [{ id: 'v1', snippet: { title: 'Vid', publishedAt: '2026-12-01T00:00:00Z' }, statistics: { viewCount: '800', likeCount: '40', commentCount: '2' } }] };
      return undefined;
    });
    const ytRow = (await yt.summary()).topPosts[0];
    expect(ytRow.clicks).toBeNull(); // was 40 (likes)
    expect(ytRow.reach).toBeNull(); // was 800 (views)
    expect(ytRow.impressions).toBe(800);
    expect(ytRow.impressionsUnit).toBe('views');
    await yt.app.close();
    vi.restoreAllMocks();

    const tt = await createSyncHarness('a117-tt@beeloft.id', 'tiktok');
    await tt.sync((url) => {
      if (url.includes('/v2/user/info/')) return { data: { user: { follower_count: 55 } } };
      if (url.includes('/v2/video/list/')) return { data: { videos: [{ id: 'a', title: 'A', create_time: 1795000000, view_count: 300, like_count: 10, comment_count: 1, share_count: 7 }] } };
      return undefined;
    });
    const ttRow = (await tt.summary()).topPosts[0];
    expect(ttRow.clicks).toBeNull(); // was 7 (shares)
    expect(ttRow.reach).toBeNull();
    expect(ttRow.impressions).toBe(300);
    await tt.app.close();
  });

  it('Threads: fetches post insights instead of writing literal zeroes', async () => {
    setToday('2026-12-03T10:00:00.000Z');
    const h = await createSyncHarness('a117-th@beeloft.id', 'threads');
    const list = { data: [{ id: 'th1', text: 'thread', media_type: 'TEXT_POST', timestamp: '2026-12-02T00:00:00+0000' }] };
    await h.sync((url) => (url.includes('/me/threads?') ? list : undefined)); // insights rejected
    let row = (await h.summary()).topPosts[0];
    expect(row.impressions).toBeNull();
    expect(row.reach).toBeNull();
    expect(row.clicks).toBeNull();
    expect(row.engagementRate).toBeNull();

    await h.sync((url) => {
      if (url.includes('/me/threads?')) return list;
      if (url.includes('/th1/insights?metric=views,likes,replies,reposts,quotes')) {
        return { data: [
          { name: 'views', values: [{ value: 640 }] },
          { name: 'likes', values: [{ value: 12 }] },
          { name: 'replies', values: [{ value: 3 }] },
          { name: 'reposts', values: [{ value: 2 }] },
          { name: 'quotes', values: [{ value: 1 }] }
        ] };
      }
      return undefined;
    });
    row = (await h.summary()).topPosts[0];
    expect(row.impressions).toBe(640);
    expect(row.impressionsUnit).toBe('views');
    expect(row.interactions).toBe(18);
    expect(row.reach).toBeNull();
    await h.app.close();
  });

  it('engagement uses one denominator for every row and ranks only comparable rates', async () => {
    const { presentPostRows } = await import('../services/postMetrics.js');
    const base = { blogId: 1, title: 't', format: 'Post', impressions: null, clicks: null, engagementRate: null, metricsSource: 'fixture', observedAt: 'x' };
    const rows = [
      { ...base, id: 'views-heavy', network: 'tiktok' as const, publishedAt: '2026-12-01', impressions: 1_000_000, reach: null, interactions: 50_000, followersAtSync: 100_000 },
      { ...base, id: 'reach-a', network: 'instagram' as const, publishedAt: '2026-12-02', reach: 1000, interactions: 50, followersAtSync: 10_000 },
      { ...base, id: 'reach-b', network: 'instagram' as const, publishedAt: '2026-12-03', reach: 1000, interactions: 80, followersAtSync: 10_000 },
      // legacy row written before the audit: likes stored as reach, shares as clicks
      { id: 'legacy', blogId: 1, network: 'instagram' as const, title: 'old', publishedAt: '2026-12-04', format: 'Post', impressions: 74, reach: 74, engagementRate: 0.13, clicks: 5 }
    ];
    const byReach = presentPostRows(rows, 'REACH');
    expect(byReach.map((r) => r.id)).toEqual(['reach-b', 'reach-a', 'legacy', 'views-heavy']);
    expect(byReach[0].engagementRate).toBe(8);
    expect(byReach.find((r) => r.id === 'views-heavy')?.engagementRate).toBeNull(); // no reach: not computed on views
    const legacy = byReach.find((r) => r.id === 'legacy')!;
    expect([legacy.reach, legacy.impressions, legacy.clicks, legacy.engagementRate]).toEqual([null, null, null, null]);

    const byFollowers = presentPostRows(rows, 'FOLLOWERS');
    expect(byFollowers[0].id).toBe('views-heavy'); // 50,000 / 100,000 followers = 50%
    expect(byFollowers[0].engagementBasis).toBe('followers');
    expect(byFollowers.find((r) => r.id === 'reach-b')?.engagementRate).toBe(0.8);
  });

  it('posts published through Beeloft start unmeasured (null), not as literal zero reach/clicks', async () => {
    const { buildUnmeasuredPostRow } = await import('../services/postMetrics.js');
    const row = buildUnmeasuredPostRow({ id: 'tp-1-instagram', blogId: 1, network: 'instagram', title: 't', publishedAt: '2026-12-03', format: 'Post' }, '2026-12-03T00:00:00.000Z');
    expect([row.impressions, row.reach, row.clicks, row.engagementRate]).toEqual([null, null, null, null]);
  });
});
