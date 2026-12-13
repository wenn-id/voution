import { afterEach, describe, expect, it, vi } from 'vitest';
import { computeNextUpcomingLocalSlot, evaluateGoalPace } from '../services/commandCenter.js';
import { buildPostRow } from '../services/postMetrics.js';
import { upsertDailyPoint, upsertTopPosts } from '../services/socialTransport.js';
import { createSyncHarness, setToday } from './auditSyncHarness.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const TODAY = '2026-12-06T06:00:00.000Z'; // 2026-12-06 13:00 Asia/Jakarta (Sunday)

describe('UMKM Command Center (Paket A): Monthly Goals API, Pace Tracker, Weekly Action Brief, and 1-Click Planner Handoff', () => {
  it('PUT /api/v2/brands/:blogId/goals validates bounds, persists atomically, and rejects unauthenticated requests', async () => {
    setToday(TODAY);
    const h = await createSyncHarness('cc-goals@beeloft.id', 'instagram');

    const unauth = await h.app.inject({
      method: 'PUT',
      url: `/api/v2/brands/${h.blogId}/goals`,
      payload: { postsTarget: 16 }
    });
    expect(unauth.statusCode).toBe(401);

    const bad = await h.app.inject({
      method: 'PUT',
      url: `/api/v2/brands/${h.blogId}/goals`,
      headers: { cookie: h.cookie },
      payload: { postsTarget: -5 }
    });
    expect(bad.statusCode).toBe(400);

    const decimal = await h.app.inject({
      method: 'PUT',
      url: `/api/v2/brands/${h.blogId}/goals`,
      headers: { cookie: h.cookie },
      payload: { reachTarget: 12.5 }
    });
    expect(decimal.statusCode).toBe(400);

    const ok = await h.app.inject({
      method: 'PUT',
      url: `/api/v2/brands/${h.blogId}/goals`,
      headers: { cookie: h.cookie },
      payload: {
        postsTarget: 16,
        reachTarget: 10000,
        followersDeltaTarget: 200,
        clicksTarget: null
      }
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().data).toMatchObject({
      postsTarget: 16,
      reachTarget: 10000,
      followersDeltaTarget: 200,
      clicksTarget: null
    });

    const reloaded = (await h.repo.getUserById(h.userId))!;
    const brand = reloaded.workspace.brands.find((b) => b.blogId === h.blogId)!;
    expect(brand.monthlyGoals?.postsTarget).toBe(16);
    expect(brand.monthlyGoals?.reachTarget).toBe(10000);
    await h.app.close();
  });

  it('Brand Summary returns accurate MTD pace, excludes 24h Stories, and builds grounded Weekly Action Brief with Planner CTAs', async () => {
    setToday(TODAY);
    const h = await createSyncHarness('cc-summary@beeloft.id', 'instagram');
    const owner = (await h.repo.getUserById(h.userId))!;
    const brand = owner.workspace.brands.find((b) => b.blogId === h.blogId)!;
    brand.timezone = 'Asia/Jakarta';
    brand.connections.instagram.connected = true;
    brand.connections.instagram.verified = true;
    brand.connections.instagram.accountId = 'acct-1';
    brand.monthlyGoals = {
      postsTarget: 20, // Expected by day 6 of 31 ~= 4; actual 2 -> behind
      reachTarget: 5000, // Actual 6000 -> achieved
      followersDeltaTarget: 100, // Actual +50 (1000 -> 1050) -> on_track (expected ~19)
      clicksTarget: null
    };

    upsertDailyPoint(owner.workspace, h.blogId, 'instagram', '2026-12-01', {
      impressions: 2500,
      reach: 2000,
      followers: 1000,
      interactions: 120,
      clicks: 0
    });
    upsertDailyPoint(owner.workspace, h.blogId, 'instagram', '2026-12-05', {
      impressions: 5000,
      reach: 4000,
      followers: 1050,
      interactions: 260,
      clicks: 0
    });

    const rows = [
      buildPostRow(
        { id: 'ext-ig-cc-1', blogId: h.blogId, network: 'instagram', title: 'Cara pilih kopi arabika untuk pemula', publishedAt: '2026-12-02', publishedTime: '2026-12-02T05:00:00Z', accountId: 'acct-1', format: 'IMAGE' },
        { source: 'meta_insights', reach: 800, impressions: 1100, impressionsUnit: 'views', interactions: 40, contentKind: 'post', observedAt: TODAY }
      ),
      buildPostRow(
        { id: 'ext-ig-cc-2', blogId: h.blogId, network: 'instagram', title: '3 kesalahan roasting kopi di rumah', publishedAt: '2026-12-05', publishedTime: '2026-12-05T06:00:00Z', accountId: 'acct-1', format: 'REEL' },
        { source: 'meta_insights', reach: 3200, impressions: 4500, impressionsUnit: 'views', interactions: 220, contentKind: 'reel', observedAt: TODAY }
      ),
      buildPostRow(
        { id: 'ext-ig-cc-story', blogId: h.blogId, network: 'instagram', title: 'Story flash promo', publishedAt: '2026-12-05', publishedTime: '2026-12-05T07:00:00Z', accountId: 'acct-1', format: 'STORY' },
        { source: 'meta_insights', reach: 9999, impressions: 12000, impressionsUnit: 'views', interactions: 5, contentKind: 'story', observedAt: TODAY }
      )
    ];
    upsertTopPosts(owner.workspace, rows);
    await h.repo.upsertPostInventory(h.userId, rows);
    await h.repo.saveUser(owner);

    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v2/evolution/summary?blogId=${h.blogId}&network=brandSummary&days=30`,
      headers: { cookie: h.cookie }
    });
    expect(res.statusCode).toBe(200);
    const cc = res.json().data.commandCenter;
    expect(cc).toBeTruthy();
    expect(cc.monthKey).toBe('2026-12');
    expect(cc.dayOfMonth).toBe(6);
    expect(cc.daysInMonth).toBe(31);
    expect(cc.daysRemaining).toBe(25);

    const byKey = Object.fromEntries(cc.pace.map((p: { key: string }) => [p.key, p]));
    // Only 2 non-story posts counted (Story excluded) -> behind target 20.
    expect(byKey.posts.actual).toBe(2);
    expect(byKey.posts.status).toBe('behind');
    // Reach 6000 >= 5000 -> achieved.
    expect(byKey.reach.actual).toBe(6000);
    expect(byKey.reach.status).toBe('achieved');
    // Net followers +50 >= expected ~19 -> on_track.
    expect(byKey.followersDelta.actual).toBe(50);
    expect(byKey.followersDelta.status).toBe('on_track');

    // Two posts of different formats do not establish a winner or a scheduling baseline.
    expect(cc.actionBrief.some((a: { category: string }) => ['winner', 'timing'].includes(a.category))).toBe(false);
    expect(cc.nextBestSlot?.localDateTime).toBeNull();

    // Pace action nudges weekly posts needed.
    const paceAction = cc.actionBrief.find((a: { category: string }) => a.category === 'pace');
    expect(paceAction).toBeTruthy();
    expect(paceAction.cta?.kind).toBe('planner');

    await h.app.close();
  });

  it('pure helpers compute honest unavailable status and upcoming timezone slot deterministically', () => {
    const unavailable = evaluateGoalPace({
      key: 'followersDelta',
      label: 'Net new followers',
      unitSingular: 'follower',
      unitPlural: 'followers',
      target: 100,
      actual: null,
      dayOfMonth: 10,
      daysInMonth: 30,
      daysRemaining: 20,
      unavailableReason: 'Need at least 2 follower snapshots this month'
    });
    expect(unavailable.status).toBe('unavailable');
    expect(unavailable.progressPct).toBeNull();

    // Sunday 2026-12-06 13:00 Asia/Jakarta -> next Saturday (dow=6) 12:00 block (hourBlock=3) is 2026-12-12T12:00
    const nextSat = computeNextUpcomingLocalSlot(6, 3, 'Asia/Jakarta', Date.parse(TODAY));
    expect(nextSat).toBe('2026-12-12T12:00');
  });
});
