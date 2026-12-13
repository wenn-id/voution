import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSyncHarness, setToday } from './auditSyncHarness.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const TODAY = '2026-12-03T10:00:00.000Z';

describe('Evolution Deep-Dive (Track A backend: IG/FB/TikTok sync, D1 Story archiving, demographics, auto-hashtags, Explore Insights)', () => {
  it('Instagram sync captures Reels watch time, Stories archived to D1, demographics, follower balance, profile activity, auto-hashtags, and Explore Insights', async () => {
    setToday(TODAY);
    const h = await createSyncHarness('deep-ig@beeloft.id', 'instagram');

    await h.sync((url) => {
      if (url.includes('fields=followers_count,username')) {
        return { followers_count: 54930, follows_count: 6, username: 'beeloftbaby' };
      }
      if (url.includes('/media?fields=')) {
        return {
          data: [
            {
              id: 'm-post-1',
              caption: 'Baju bayi nyaman #beeloftbaby #bajubayi',
              media_type: 'CAROUSEL_ALBUM',
              media_product_type: 'FEED',
              thumbnail_url: 'https://cdn.example.com/post1.jpg',
              permalink: 'https://instagram.com/p/post1',
              timestamp: '2026-12-01T10:00:00+0000',
              like_count: 210,
              comments_count: 24
            },
            {
              id: 'm-reel-1',
              caption: 'Unboxing koleksi baru #beeloftbaby #reelsbaby',
              media_type: 'VIDEO',
              media_product_type: 'REELS',
              thumbnail_url: 'https://cdn.example.com/reel1.jpg',
              permalink: 'https://instagram.com/reel/reel1',
              timestamp: '2026-12-02T11:00:00+0000',
              like_count: 420,
              comments_count: 35
            },
            {
              id: 'm-post-2',
              caption: 'Promo akhir pekan #beeloftbaby',
              media_type: 'IMAGE',
              media_product_type: 'FEED',
              media_url: 'https://cdn.example.com/post2.jpg',
              permalink: 'https://instagram.com/p/post2',
              timestamp: '2026-11-28T03:00:00+0000',
              like_count: 20,
              comments_count: 2
            }
          ]
        };
      }
      if (url.includes('/m-post-1/insights')) {
        return {
          data: [
            { name: 'reach', values: [{ value: 1200 }] },
            { name: 'views', values: [{ value: 2100 }] },
            { name: 'saved', values: [{ value: 95 }] },
            { name: 'shares', values: [{ value: 40 }] }
          ]
        };
      }
      if (url.includes('/m-reel-1/insights')) {
        return {
          data: [
            { name: 'reach', values: [{ value: 9000 }] },
            { name: 'views', values: [{ value: 14500 }] },
            { name: 'saved', values: [{ value: 180 }] },
            { name: 'shares', values: [{ value: 110 }] },
            { name: 'ig_reels_avg_watch_time', values: [{ value: 14500 }] },
            { name: 'ig_reels_video_view_total_time', values: [{ value: 420000 }] }
          ]
        };
      }
      if (url.includes('/m-post-2/insights')) {
        return {
          data: [
            { name: 'reach', values: [{ value: 300 }] },
            { name: 'views', values: [{ value: 450 }] },
            { name: 'saved', values: [{ value: 4 }] },
            { name: 'shares', values: [{ value: 1 }] }
          ]
        };
      }
      if (url.includes('/stories?fields=')) {
        return {
          data: [
            {
              id: 'st-1',
              caption: 'Flash sale story',
              media_type: 'VIDEO',
              thumbnail_url: 'https://cdn.example.com/story1.jpg',
              timestamp: '2026-12-03T04:00:00+0000'
            }
          ]
        };
      }
      if (url.includes('/st-1/insights')) {
        return {
          data: [
            { name: 'reach', values: [{ value: 780 }] },
            { name: 'views', values: [{ value: 920 }] },
            { name: 'replies', values: [{ value: 12 }] },
            { name: 'taps_back', values: [{ value: 18 }] },
            { name: 'taps_forward', values: [{ value: 410 }] },
            { name: 'exits', values: [{ value: 45 }] }
          ]
        };
      }
      if (url.includes('metric=follows_and_unfollows')) {
        return {
          data: [
            {
              name: 'follows_and_unfollows',
              total_value: {
                breakdowns: [
                  {
                    results: [
                      { dimension_values: ['FOLLOWER'], value: 50 },
                      { dimension_values: ['NON_FOLLOWER_UNFOLLOW'], value: 12 }
                    ]
                  }
                ]
              }
            }
          ]
        };
      }
      if (url.includes('metric=profile_views,website_clicks')) {
        return {
          data: [
            { name: 'profile_views', values: [{ value: 320, end_time: '2026-12-03T08:00:00+0000' }] },
            { name: 'website_clicks', values: [{ value: 48, end_time: '2026-12-03T08:00:00+0000' }] }
          ]
        };
      }
      if (url.includes('metric=follower_demographics') && url.includes('breakdown=age,gender')) {
        return {
          data: [
            {
              total_value: {
                breakdowns: [
                  {
                    results: [
                      { dimension_values: ['25-34', 'F'], value: 700 },
                      { dimension_values: ['25-34', 'M'], value: 200 },
                      { dimension_values: ['35-44', 'F'], value: 100 }
                    ]
                  }
                ]
              }
            }
          ]
        };
      }
      if (url.includes('metric=follower_demographics') && url.includes('breakdown=country')) {
        return {
          data: [
            {
              total_value: {
                breakdowns: [
                  {
                    results: [
                      { dimension_values: ['ID'], value: 900 },
                      { dimension_values: ['MY'], value: 100 }
                    ]
                  }
                ]
              }
            }
          ]
        };
      }
      if (url.includes('metric=follower_demographics') && url.includes('breakdown=city')) {
        return {
          data: [
            {
              total_value: {
                breakdowns: [
                  {
                    results: [
                      { dimension_values: ['Jakarta, Indonesia'], value: 600 },
                      { dimension_values: ['Bandung, Indonesia'], value: 400 }
                    ]
                  }
                ]
              }
            }
          ]
        };
      }
      if (url.includes('metric=reach&period=day')) {
        return { data: [{ name: 'reach', values: [{ value: 1000, end_time: '2026-12-03T08:00:00+0000' }] }] };
      }
      return new Response('{}', { status: 400 });
    });

    // Story is archived permanently in post_inventory.
    const stored = await h.repo.listPostInventory(h.blogId, { network: 'instagram' });
    const story = stored.find((r) => r.contentKind === 'story');
    expect(story).toMatchObject({
      format: 'Story',
      reach: 780,
      impressions: 920,
      replies: 12,
      tapsBack: 18,
      tapsForward: 410,
      exits: 45
    });

    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v2/evolution/deep-dive?blogId=${h.blogId}&network=instagram&days=30&compare=previous`,
      headers: { cookie: h.cookie }
    });
    expect(res.statusCode).toBe(200);
    const data = res.json().data;

    expect(data.sections).toEqual(
      expect.arrayContaining(['community', 'demographics', 'account', 'posts', 'reels', 'stories', 'hashtags'])
    );
    expect(data.community).toMatchObject({
      followers: 54930,
      following: 6,
      acquired: 50,
      lost: 12,
      postsCount: 2,
      reelsCount: 1,
      storiesCount: 1,
      totalContent: 4
    });
    expect(data.demographics.available).toBe(true);
    expect(data.demographics.gender[0]).toMatchObject({ label: 'Female', pct: 80 });
    expect(data.demographics.age[0]).toMatchObject({ label: '25-34', pct: 90 });
    expect(data.demographics.countries[0]).toMatchObject({ label: 'ID', pct: 90 });
    expect(data.demographics.cities[0]).toMatchObject({ label: 'Jakarta, Indonesia', pct: 60 });

    expect(data.accountActivity).toMatchObject({
      available: true,
      profileViews: 320,
      websiteClicks: 48
    });

    // Separated Posts vs Reels vs Stories
    expect(data.contentGroups.posts.summary.count).toBe(2);
    expect(data.contentGroups.posts.interactions).toMatchObject({ likes: 230, comments: 26, saved: 99, shares: 41 });
    expect(data.contentGroups.reels.summary.count).toBe(1);
    expect(data.contentGroups.reels.items[0]).toMatchObject({
      thumbnailUrl: 'https://cdn.example.com/reel1.jpg',
      permalink: 'https://instagram.com/reel/reel1',
      avgWatchTimeSec: 14.5,
      totalWatchTimeSec: 420,
      saved: 180,
      shares: 110
    });
    expect(data.contentGroups.stories.summary.count).toBe(1);
    expect(data.contentGroups.stories.interactions.replies).toBe(12);

    // Auto-extracted hashtags
    expect(data.autoHashtags[0]).toMatchObject({
      hashtag: '#beeloftbaby',
      postsCount: 3,
      views: 17050
    });

    // Sparse results support a descriptive ranking but no peer comparison.
    expect(data.exploreInsights.scoreUnit).toBe('reach');
    expect(data.exploreInsights.formatWinners[0].format).toBe('Reel');
    expect(data.exploreInsights.outliers.top).toEqual([]);
    expect(data.exploreInsights.bestSlot).not.toBeNull();
    expect(data.exploreInsights.takeaways.join(' ')).not.toContain('Breakout');
    expect(data.compare).not.toBeNull();
    await h.app.close();
  });

  it('TikTok sync captures thumbnails, duration, following, and computes durationSweetSpot in deep-dive', async () => {
    setToday(TODAY);
    const h = await createSyncHarness('deep-tt@beeloft.id', 'tiktok');

    await h.sync((url) => {
      if (url.includes('/v2/user/info/')) {
        return { data: { user: { follower_count: 8965, following_count: 42, likes_count: 50000, video_count: 20 } } };
      }
      if (url.includes('/v2/video/list/')) {
        return {
          data: {
            has_more: false,
            videos: [
              {
                id: 'tt-1',
                title: 'Live promo cepat #beeloft',
                create_time: Math.floor(Date.parse('2026-12-01T09:00:00Z') / 1000),
                cover_image_url: 'https://cdn.tiktok.example/1.jpg',
                share_url: 'https://www.tiktok.com/@beeloft/video/tt-1',
                duration: 22,
                view_count: 12300,
                like_count: 240,
                comment_count: 15,
                share_count: 30
              },
              {
                id: 'tt-2',
                title: 'Tutorial panjang #beeloft',
                create_time: Math.floor(Date.parse('2026-12-02T14:00:00Z') / 1000),
                cover_image_url: 'https://cdn.tiktok.example/2.jpg',
                share_url: 'https://www.tiktok.com/@beeloft/video/tt-2',
                duration: 75,
                view_count: 1800,
                like_count: 40,
                comment_count: 2,
                share_count: 5
              }
            ]
          }
        };
      }
      return undefined;
    });

    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v2/evolution/deep-dive?blogId=${h.blogId}&network=tiktok&days=30`,
      headers: { cookie: h.cookie }
    });
    expect(res.statusCode).toBe(200);
    const data = res.json().data;
    expect(data.community).toMatchObject({ followers: 8965, following: 42, postsCount: 2 });
    expect(data.demographics.available).toBe(false);
    const tt1 = data.contentGroups.posts.items.find((p: { id: string }) => p.id === 'ext-tt-tt-1');
    expect(tt1).toMatchObject({
      thumbnailUrl: 'https://cdn.tiktok.example/1.jpg',
      durationSec: 22,
      likes: 240,
      comments: 15,
      shares: 30
    });
    expect(data.exploreInsights.durationSweetSpot).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ bucket: '15-30s', count: 1, avgScore: 12300 }),
        expect.objectContaining({ bucket: '60s+', count: 1, avgScore: 1800 })
      ])
    );
    await h.app.close();
  });

  it('rejects unknown network or invalid date range with 400', async () => {
    setToday(TODAY);
    const h = await createSyncHarness('deep-400@beeloft.id', 'instagram');
    const badNet = await h.app.inject({
      method: 'GET',
      url: `/api/v2/evolution/deep-dive?blogId=${h.blogId}&network=brandSummary`,
      headers: { cookie: h.cookie }
    });
    expect(badNet.statusCode).toBe(400);

    const badDate = await h.app.inject({
      method: 'GET',
      url: `/api/v2/evolution/deep-dive?blogId=${h.blogId}&network=instagram&dateFrom=2026-12-10&dateTo=2026-12-01`,
      headers: { cookie: h.cookie }
    });
    expect(badDate.statusCode).toBe(400);
    await h.app.close();
  });

  it('Instagram 90d backfill spreads follower_count daily, scopes follows_and_unfollows to 24h, uses limit=50 on continuation, and caches 84d reach/profile backfill', async () => {
    setToday(TODAY);
    const h = await createSyncHarness('deep-ig-90d@beeloft.id', 'instagram');
    const seenUrls: string[] = [];

    const fixture = (url: string) => {
      seenUrls.push(url);
      if (url.includes('fields=followers_count,username')) {
        return { followers_count: 54911, follows_count: 6, username: 'beeloft' };
      }
      if (url.includes('/media?fields=')) {
        const after = new URL(url).searchParams.get('after');
        if (!after) {
          return {
            data: Array.from({ length: 15 }, (_, i) => ({
              id: `recent-${i + 1}`,
              caption: `Recent ${i + 1}`,
              media_type: 'IMAGE',
              timestamp: new Date(Date.parse('2026-12-03T06:00:00Z') - i * 24 * 3600000).toISOString(),
              like_count: 10,
              comments_count: 1
            })),
            paging: { cursors: { after: 'page2' }, next: 'https://graph.facebook.com/v25.0/x/media?after=page2' }
          };
        }
        return {
          data: [
            {
              id: 'oct-1',
              caption: 'October post',
              media_type: 'IMAGE',
              timestamp: '2026-10-15T06:00:00+0000',
              like_count: 25,
              comments_count: 3
            }
          ],
          paging: {}
        };
      }
      if (url.includes('metric=follower_count&period=day')) {
        return {
          data: [
            {
              name: 'follower_count',
              values: [
                { value: 24, end_time: '2026-12-01T08:00:00+0000' },
                { value: 31, end_time: '2026-12-02T08:00:00+0000' },
                { value: 19, end_time: '2026-12-03T08:00:00+0000' }
              ]
            }
          ]
        };
      }
      if (url.includes('metric=follows_and_unfollows')) {
        const u = new URL(url);
        const span = Number(u.searchParams.get('until')) - Number(u.searchParams.get('since'));
        expect(span).toBeGreaterThan(0);
        expect(span).toBeLessThanOrEqual(86400);
        return {
          data: [
            {
              name: 'follows_and_unfollows',
              total_value: {
                breakdowns: [{ results: [{ dimension_values: ['FOLLOWER'], value: 18 }, { dimension_values: ['UNFOLLOW'], value: 4 }] }]
              }
            }
          ]
        };
      }
      if (url.includes('metric=reach&period=day&metric_type=time_series')) {
        const since = Number(new URL(url).searchParams.get('since'));
        const dayIso = new Date((since + 86400) * 1000).toISOString().slice(0, 10);
        return { data: [{ name: 'reach', values: [{ value: 420, end_time: `${dayIso}T08:00:00+0000` }] }] };
      }
      if (url.includes('metric=profile_views,website_clicks')) {
        const since = Number(new URL(url).searchParams.get('since'));
        const dayIso = new Date((since + 86400) * 1000).toISOString().slice(0, 10);
        return {
          data: [
            { name: 'profile_views', values: [{ value: 110, end_time: `${dayIso}T08:00:00+0000` }] },
            { name: 'website_clicks', values: [{ value: 12, end_time: `${dayIso}T08:00:00+0000` }] }
          ]
        };
      }
      return undefined;
    };

    await h.sync(fixture);

    // Continuation page requested limit=50 while newest page kept limit=15
    const mediaUrls = seenUrls.filter((u) => u.includes('/media?fields='));
    expect(mediaUrls[0]).toContain('limit=15');
    expect(mediaUrls[1]).toContain('limit=50');

    // First sync fetched 3 reach windows (recent 28d + 2 older backfill windows)
    const reachCallsFirst = seenUrls.filter((u) => u.includes('metric=reach&period=day&metric_type=time_series')).length;
    expect(reachCallsFirst).toBe(3);

    // Second sync reuses cached 84d backfill markers -> only 1 recent reach call
    seenUrls.length = 0;
    await h.sync(fixture);
    const reachCallsSecond = seenUrls.filter((u) => u.includes('metric=reach&period=day&metric_type=time_series')).length;
    expect(reachCallsSecond).toBe(1);

    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v2/evolution/deep-dive?blogId=${h.blogId}&network=instagram&days=90`,
      headers: { cookie: h.cookie }
    });
    expect(res.statusCode).toBe(200);
    const data = res.json().data;
    // Daily follower balance has multiple distinct days (not dumped on a single day)
    const acquiredDays = data.community.dailySeries.filter((d: { acquired: number | null }) => d.acquired !== null);
    expect(acquiredDays.length).toBeGreaterThanOrEqual(3);
    // October post from continuation page is present in 90-day view
    expect(data.contentGroups.posts.items.some((p: { id: string }) => p.id === 'ext-ig-oct-1')).toBe(true);
    await h.app.close();
  });

  it('Facebook Page sync avoids deprecated StoryAttachment.type, falls back cleanly on /posts, paginates Reels, and reads v25 follower balance & demographics', async () => {
    setToday(TODAY);
    const h = await createSyncHarness('deep-fb-v25@beeloft.id', 'facebook');
    const seenUrls: string[] = [];

    await h.sync((url) => {
      seenUrls.push(url);
      if (url.includes('fields=followers_count,fan_count,name')) {
        return { followers_count: 413, fan_count: 400, name: 'Beeloft FB' };
      }
      if (url.includes('/posts?')) {
        // Simulate Meta v25 rejecting attachments{media_type} on first try, succeeding on leaner field set
        if (url.includes('attachments')) return new Response('{"error":{"code":100}}', { status: 400 });
        return {
          data: [
            {
              id: 'fb-p1',
              message: 'Mirrored Christmas dress #beeloft',
              created_time: '2026-12-02T09:00:00+0000',
              full_picture: 'https://cdn.fb.example/p1.jpg',
              permalink_url: 'https://facebook.com/p/fb-p1',
              shares: { count: 4 },
              reactions: { summary: { total_count: 35 } },
              comments: { summary: { total_count: 6 } }
            }
          ],
          paging: {}
        };
      }
      if (url.includes('/video_reels?')) {
        if (url.includes('page=2')) {
          return {
            data: [{ id: 'r2', description: 'Older Reel', created_time: '2026-10-20T09:00:00+0000', length: 24 }],
            paging: {}
          };
        }
        return {
          data: [{ id: 'r1', description: 'Recent Reel', created_time: '2026-11-28T09:00:00+0000', length: 18 }],
          paging: { next: 'https://graph.facebook.com/v25.0/page/video_reels?page=2' }
        };
      }
      if (url.includes('/insights?')) {
        const metric = new URL(url).searchParams.get('metric');
        if (metric === 'page_media_view') return { data: [{ name: metric, values: [{ value: 900, end_time: '2026-12-03T08:00:00+0000' }] }] };
        if (metric === 'page_total_media_view_unique') return { data: [{ name: metric, values: [{ value: 610, end_time: '2026-12-03T08:00:00+0000' }] }] };
        if (metric === 'page_post_engagements') return { data: [{ name: metric, values: [{ value: 45, end_time: '2026-12-03T08:00:00+0000' }] }] };
        if (metric === 'page_follows') return { data: [{ name: metric, values: [{ value: 410, end_time: '2026-12-02T08:00:00+0000' }, { value: 413, end_time: '2026-12-03T08:00:00+0000' }] }] };
        if (metric === 'page_daily_follows_unique') return { data: [{ name: metric, values: [{ value: 9, end_time: '2026-12-03T08:00:00+0000' }] }] };
        if (metric === 'page_daily_unfollows_unique') return { data: [{ name: metric, values: [{ value: 2, end_time: '2026-12-03T08:00:00+0000' }] }] };
        if (metric === 'page_follows_country') return { data: [{ name: metric, values: [{ value: { ID: 380, SG: 20 } }] }] };
        if (metric === 'page_follows_city') return { data: [{ name: metric, values: [{ value: { 'Jakarta, Indonesia': 210 } }] }] };
        return new Response('{}', { status: 400 });
      }
      return undefined;
    });

    expect(seenUrls.some((u) => u.includes('attachments{media_type,type}'))).toBe(false);
    expect(seenUrls.some((u) => u.includes('/video_reels?') && u.includes('limit=50'))).toBe(true);

    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v2/evolution/deep-dive?blogId=${h.blogId}&network=facebook&days=90`,
      headers: { cookie: h.cookie }
    });
    expect(res.statusCode).toBe(200);
    const data = res.json().data;
    expect(data.community).toMatchObject({
      followers: 413,
      postsCount: 1,
      reelsCount: 2,
      acquired: 9,
      lost: 2
    });
    expect(data.demographics.available).toBe(true);
    expect(data.demographics.countries[0]).toMatchObject({ label: 'ID', value: 380 });
    expect(data.contentGroups.posts.items[0]).toMatchObject({ id: 'ext-fb-fb-p1', likes: 35, comments: 6, shares: 4 });
    expect(data.contentGroups.reels.items).toHaveLength(2);
    await h.app.close();
  });
});
