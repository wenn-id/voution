import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildOAuthAuthorizeUrl } from '../services/oauthFlow.js';
import { createSyncHarness, jsonResponse, setToday, type FixtureHandler } from './auditSyncHarness.js';

const DAY = '2026-12-02';

/** Facebook Page fixture. `metrics[name]` = daily value, 'deny' = HTTP 403/400 for that metric. */
function page(opts: {
  profile?: Record<string, unknown>;
  metrics: Record<string, number | 'deny'>;
  denyAll?: boolean;
  rejectCombined?: boolean;
}): FixtureHandler {
  return (url) => {
    if (url.includes('/insights')) {
      if (opts.denyAll) {
        return jsonResponse({ error: { message: '(#200) Requires read_insights permission', code: 200 } }, 403);
      }
      const wanted = new URL(url).searchParams.get('metric')!.split(',');
      if (wanted.length > 1 && opts.rejectCombined) {
        return jsonResponse({ error: { message: '(#100) The value must be a valid insights metric', code: 100 } }, 400);
      }
      if (wanted.some((name) => opts.metrics[name] === 'deny' || !(name in opts.metrics))) {
        return jsonResponse({ error: { message: '(#100) The value must be a valid insights metric', code: 100 } }, 400);
      }
      return {
        data: wanted.map((name) => ({
          name,
          period: 'day',
          // #129: the provider (Pacific) day DAY closes at 08:00Z on the following date.
          values: [{ value: opts.metrics[name], end_time: '2026-12-03T08:00:00+0000' }]
        }))
      };
    }
    if (url.includes('/posts')) return { data: [] };
    if (url.includes('fields=')) return opts.profile ?? { followers_count: 500, fan_count: 500, name: 'Page' };
    return undefined;
  };
}

describe('audit #121: Facebook Page Insights failures are reported, never read as zeros', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('requests read_insights together with pages_read_engagement at Facebook login', async () => {
    const h = await createSyncHarness('a121-scope@beeloft.id', 'facebook');
    const result = await buildOAuthAuthorizeUrl({
      repo: h.repo,
      env: { META_APP_ID: 'fixture-app-id', META_APP_SECRET: 'fixture-app-value' } as never,
      network: 'facebook',
      blogId: h.blogId,
      userId: h.userId,
      origin: 'https://app.example'
    });
    const authorizeUrl = (result as { authorizeUrl?: string }).authorizeUrl ?? '';
    const scopes = (new URL(authorizeUrl).searchParams.get('scope') ?? '').split(',');
    expect(scopes).toContain('read_insights');
    expect(scopes).toContain('pages_read_engagement');
    expect(scopes).toContain('pages_manage_metadata');
    await h.app.close();
  });

  it('500 followers with /insights denied: no 0,0,0 day and no plain "500 fans synced" success', async () => {
    setToday('2026-12-03T10:00:00.000Z');
    const h = await createSyncHarness('a121-denied@beeloft.id', 'facebook');
    const note = await h.sync(page({ metrics: {}, denyAll: true }));
    expect(note).not.toBe('500 fans synced');
    expect(note).toContain('Page Insights were not returned');
    expect(note).toContain('read_insights');
    const rows = await h.series();
    expect(rows.find((r) => r.date === DAY)).toBeUndefined();
    expect(rows.find((r) => r.date === '2026-12-03')).toMatchObject({ followers: 500, followersObserved: true });
    expect((await h.snapshot())?.lastSync).toMatchObject({ status: 'partial' });
    expect((await h.snapshot())?.lastSync?.unavailable).toEqual(
      expect.arrayContaining(['media views', 'unique media viewers', 'post engagements'])
    );
    await h.app.close();
  });

  it('imports 900 views, 600 unique viewers and 50 engagements from isolated requests with an explicit interval', async () => {
    setToday('2026-12-03T10:00:00.000Z');
    const h = await createSyncHarness('a121-ok@beeloft.id', 'facebook');
    const note = await h.sync(
      page({ metrics: { page_media_view: 900, page_total_media_view_unique: 600, page_post_engagements: 50 }, rejectCombined: true })
    );
    expect((await h.series()).find((r) => r.date === DAY)).toMatchObject({ impressions: 900, reach: 600, interactions: 50 });
    const insightCalls = h.seenUrls.filter((u) => u.includes('/insights'));
    expect(insightCalls.length).toBeGreaterThanOrEqual(3);
    // The provider-deduplicated 28-day unique viewers request (#125) is the only one that is not a
    // daily series: Meta defines it by period=days_28 and takes no since/until.
    const dailyCalls = insightCalls.filter((u) => new URL(u).searchParams.get('period') === 'day');
    const periodCalls = insightCalls.filter((u) => new URL(u).searchParams.get('period') === 'days_28');
    const lifetimeCalls = insightCalls.filter((u) => new URL(u).searchParams.get('period') === 'lifetime');
    expect(dailyCalls.length).toBeGreaterThanOrEqual(3);
    expect(periodCalls).toHaveLength(1);
    expect(insightCalls).toHaveLength(dailyCalls.length + periodCalls.length + lifetimeCalls.length);
    for (const call of [...dailyCalls, ...periodCalls, ...lifetimeCalls]) {
      expect(new URL(call).searchParams.get('metric')!.includes(',')).toBe(false);
    }
    for (const call of dailyCalls) {
      const q = new URL(call).searchParams;
      expect(Number(q.get('until')) - Number(q.get('since'))).toBe(28 * 86400);
    }
    expect(note).not.toContain('partial sync');
    expect((await h.snapshot())?.lastSync).toMatchObject({ status: 'complete' });
    await h.app.close();
  });

  it('one rejected metric does not take the other two with it', async () => {
    setToday('2026-12-03T10:00:00.000Z');
    const h = await createSyncHarness('a121-one@beeloft.id', 'facebook');
    const note = await h.sync(
      page({ metrics: { page_media_view: 900, page_post_engagements: 50, page_total_media_view_unique: 'deny', page_impressions_unique: 'deny' } })
    );
    const day = (await h.series()).find((r) => r.date === DAY);
    expect(day).toMatchObject({ impressions: 900, interactions: 50, reach: 0 });
    expect((await h.snapshot())?.lastSync).toMatchObject({ status: 'partial', unavailable: ['unique media viewers'] });
    expect(note).toContain('unique viewers unavailable');
    await h.app.close();
  });

  it('falls back to page_impressions_unique only when the replacement metric is rejected, and says so', async () => {
    setToday('2026-12-03T10:00:00.000Z');
    const h = await createSyncHarness('a121-legacy@beeloft.id', 'facebook');
    const note = await h.sync(
      page({ metrics: { page_media_view: 900, page_post_engagements: 50, page_total_media_view_unique: 'deny', page_impressions_unique: 600 } })
    );
    expect((await h.series()).find((r) => r.date === DAY)).toMatchObject({ reach: 600 });
    expect(note).toContain('page_impressions_unique');
    await h.app.close();
  });

  it('uses followers_count for the follower KPI, not fan_count (page likes)', async () => {
    setToday('2026-12-03T10:00:00.000Z');
    const h = await createSyncHarness('a121-followers@beeloft.id', 'facebook');
    await h.sync(page({ profile: { followers_count: 500, fan_count: 320, name: 'Page' }, metrics: {}, denyAll: true }));
    expect(await h.kpi('followers')).toBe(500);
    expect((await h.snapshot())?.totals.page_likes).toMatchObject({ value: 320, unit: 'page likes' });
    await h.app.close();
  });

  it('without followers_count the follower KPI is unavailable instead of showing page likes', async () => {
    setToday('2026-12-03T10:00:00.000Z');
    const h = await createSyncHarness('a121-nofollowers@beeloft.id', 'facebook');
    const note = await h.sync(page({ profile: { fan_count: 320, name: 'Page' }, metrics: {}, denyAll: true }));
    expect(await h.kpi('followers')).toBe('—');
    expect(note).toContain('followers unavailable');
    await h.app.close();
  });
});
