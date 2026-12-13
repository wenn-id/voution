import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSyncHarness, setToday, sumField, type FixtureHandler } from './auditSyncHarness.js';

/** Issue #118: cumulative post engagement was re-stamped on every sync day and rewrote earlier dates. */
describe('audit #118: post engagement is not repeated across sync days', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const igFeedOnly: FixtureHandler = (url) => {
    if (url.includes('fields=followers_count,username')) return { followers_count: 1000, username: 'ig' };
    if (url.includes('/insights?')) return new Response('{}', { status: 400 }); // no dated insights available
    if (url.includes('/media?fields=')) {
      return { data: [{ id: 'm1', caption: 'Post', media_type: 'IMAGE', timestamp: '2026-11-28T05:00:00+0000', like_count: 60, comments_count: 14 }] };
    }
    return undefined;
  };

  it('Instagram: an unchanged post with 74 lifetime interactions over two sync days yields 0, not 148', async () => {
    setToday('2026-12-01T10:00:00.000Z');
    const h = await createSyncHarness('a118-ig@beeloft.id', 'instagram');
    await h.sync(igFeedOnly);
    setToday('2026-12-02T10:00:00.000Z');
    await h.sync(igFeedOnly);
    expect(sumField(await h.series(), 'interactions')).toBe(0);
    // the lifetime value is retained per post, separately from the daily series
    expect((await h.snapshot())?.objects['media:m1']?.latest.values.interactions).toBe(74);
    await h.app.close();
  });

  it('Instagram: dated account insights (total_interactions per provider day) are the daily source', async () => {
    const end = (d: string) => Math.floor(Date.parse(`${d}T08:00:00Z`) / 1000);
    const dated: FixtureHandler = (url) => {
      if (url.includes('fields=followers_count,username')) return { followers_count: 1000, username: 'ig' };
      if (url.includes('metric=reach&period=day&metric_type=time_series')) {
        return { data: [{ name: 'reach', values: [{ value: 40, end_time: '2026-12-01T08:00:00+0000' }, { value: 60, end_time: '2026-12-02T08:00:00+0000' }] }] };
      }
      if (url.includes('metric_type=total_value')) {
        const q = new URL(url).searchParams;
        const until = Number(q.get('until'));
        if (until - Number(q.get('since')) !== 86400) return { data: [{ name: 'views', total_value: { value: 300 } }] };
        const inter = until === end('2026-12-01') ? 5 : until === end('2026-12-02') ? 9 : 3;
        return { data: [{ name: 'views', total_value: { value: 100 } }, { name: 'total_interactions', total_value: { value: inter } }] };
      }
      if (url.includes('/media?fields=')) {
        return { data: [{ id: 'm1', timestamp: '2026-11-28T05:00:00+0000', like_count: 60, comments_count: 14 }] };
      }
      return undefined;
    };
    setToday('2026-12-02T10:00:00.000Z');
    const h = await createSyncHarness('a118-ig2@beeloft.id', 'instagram');
    await h.sync(dated);
    setToday('2026-12-03T10:00:00.000Z');
    await h.sync(dated);
    const rows = await h.series();
    // #129: a period ending Dec 1 08:00Z is the provider (Pacific) day of Nov 30.
    expect(rows.find((r) => r.date === '2026-11-30')?.interactions).toBe(5);
    expect(rows.find((r) => r.date === '2026-12-01')?.interactions).toBe(9);
    // The second sync checks Dec 2 independently of the missing reach bucket.
    expect(rows.find((r) => r.date === '2026-12-02')?.interactions).toBe(3);
    expect(sumField(rows, 'interactions')).toBe(17); // never 74 or 148
    await h.app.close();
  });

  const bluesky = (ownLikes: number): FixtureHandler => (url) => {
    if (url.includes('app.bsky.actor.getProfile')) return { did: 'did:plc:brand', handle: 'brand.bsky.social', followersCount: 1000 };
    if (url.includes('app.bsky.feed.getAuthorFeed')) {
      return {
        feed: [
          {
            // repost of another author's post: 20 likes that belong to the original author
            reason: { $type: 'app.bsky.feed.defs#reasonRepost' },
            post: {
              uri: 'at://did:plc:someoneelse/app.bsky.feed.post/3kabc',
              author: { did: 'did:plc:someoneelse', handle: 'other.bsky.social' },
              record: { text: 'not ours', createdAt: '2026-11-20T00:00:00Z' },
              likeCount: 20, repostCount: 0, replyCount: 0
            }
          },
          {
            post: {
              uri: 'at://did:plc:brand/app.bsky.feed.post/3kabc',
              author: { did: 'did:plc:brand', handle: 'brand.bsky.social' },
              record: { text: 'ours', createdAt: '2026-11-29T00:00:00Z' },
              likeCount: ownLikes, repostCount: 0, replyCount: 0
            }
          }
        ]
      };
    }
    return undefined;
  };

  it('Bluesky: a repost with 20 likes from its original author gives the brand 0 (not 40 + 20) and is not listed', async () => {
    setToday('2026-12-01T10:00:00.000Z');
    const h = await createSyncHarness('a118-bsky@beeloft.id', 'bluesky', { accountId: 'did:plc:brand' });
    await h.sync(bluesky(3));
    setToday('2026-12-02T10:00:00.000Z');
    await h.sync(bluesky(3));
    const rows = await h.series();
    expect(sumField(rows, 'interactions')).toBe(0);
    expect(rows.find((r) => r.date === '2026-11-20')).toBeUndefined();
    expect(rows.find((r) => r.date === '2026-11-29')).toBeUndefined();

    // only the authored post is kept, under its full canonical URI (both posts share the rkey 3kabc)
    const posts = await h.posts();
    expect(posts.map((p) => p.id)).toEqual(['ext-bsky-at://did:plc:brand/app.bsky.feed.post/3kabc']);

    // real growth on the authored post is attributed to the day it was observed
    setToday('2026-12-03T10:00:00.000Z');
    await h.sync(bluesky(8));
    expect((await h.series()).find((r) => r.date === '2026-12-03')?.interactions).toBe(5);
    expect(sumField(await h.series(), 'interactions')).toBe(5);
    expect((await h.snapshot())?.coverage).toMatchObject({ basis: 'recent_objects', objectLimit: 15, objectsObserved: 1 });
    await h.app.close();
  });

  it('X: a Nov 30 post growing from 100 to 110 impressions adds 10 on Dec 2 and leaves Nov 30 untouched', async () => {
    const x = (impressions: number): FixtureHandler => (url) => {
      if (url.includes('/2/users/acct-1?user.fields')) return { data: { id: 'acct-1', public_metrics: { followers_count: 50 } } };
      if (url.includes('/tweets?')) {
        return { data: [{ id: 't1', text: 'hello', created_at: '2026-11-30T12:00:00Z', public_metrics: { impression_count: impressions, like_count: 0, retweet_count: 0, reply_count: 0 } }] };
      }
      return undefined;
    };
    setToday('2026-12-01T10:00:00.000Z');
    const h = await createSyncHarness('a118-x@beeloft.id', 'twitter');
    await h.sync(x(100));
    setToday('2026-12-02T10:00:00.000Z');
    await h.sync(x(110));
    const rows = await h.series();
    expect(rows.find((r) => r.date === '2026-11-30')).toBeUndefined();
    expect(rows.find((r) => r.date === '2026-12-02')?.impressions).toBe(10);
    expect(sumField(rows, 'impressions')).toBe(10);
    expect((await h.snapshot())?.objects['post:t1']?.latest.values.impressions).toBe(110);
    await h.app.close();
  });

  it('TikTok: two videos published together (900 and 100 views) are aggregated, never overwritten per video', async () => {
    const tiktok = (a: number, b: number): FixtureHandler => (url) => {
      if (url.includes('/v2/user/info/')) return { data: { user: { follower_count: 55 } } };
      if (url.includes('/v2/video/list/')) {
        return {
          data: {
            videos: [
              { id: 'a', title: 'A', create_time: 1795000000, view_count: a, like_count: 0, comment_count: 0, share_count: 0 },
              { id: 'b', title: 'B', create_time: 1795000000, view_count: b, like_count: 0, comment_count: 0, share_count: 0 }
            ]
          }
        };
      }
      return undefined;
    };
    setToday('2026-12-01T10:00:00.000Z');
    const h = await createSyncHarness('a118-tt@beeloft.id', 'tiktok');
    await h.sync(tiktok(900, 100));
    const pubDate = new Date(1795000000 * 1000).toISOString().slice(0, 10);
    expect((await h.series()).find((r) => r.date === pubDate && r.impressions > 0)).toBeUndefined();
    const snap = await h.snapshot();
    expect(snap?.objects['video:a']?.latest.values.views).toBe(900);
    expect(snap?.objects['video:b']?.latest.values.views).toBe(100);

    // both videos grow: the day receives the sum of both changes in one upsert (40 + 7), not the last video's
    setToday('2026-12-02T10:00:00.000Z');
    await h.sync(tiktok(940, 107));
    expect((await h.series()).find((r) => r.date === '2026-12-02')?.impressions).toBe(47);
    expect(sumField(await h.series(), 'impressions')).toBe(47);
    await h.app.close();
  });
});
