import { afterEach, describe, expect, it, vi } from 'vitest';
import { captionJaccardSimilarity, normalizeCaptionTokens } from '../services/contentIntelligence.js';
import { buildPostRow } from '../services/postMetrics.js';
import { upsertTopPosts } from '../services/socialTransport.js';
import { createSyncHarness, setToday } from './auditSyncHarness.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const TODAY = '2026-12-06T08:00:00.000Z';

describe('Paket B: Cross-Channel Mirror Comparison & Content Pillar Intelligence', () => {
  it('PUT /pillars and /pillars/override validate inputs, persist atomically, and support reset to defaults', async () => {
    setToday(TODAY);
    const h = await createSyncHarness('ci-pillars@beeloft.id', 'instagram');

    const unauth = await h.app.inject({
      method: 'PUT',
      url: `/api/v2/brands/${h.blogId}/pillars`,
      payload: { pillars: [{ label: 'Tips', keywords: ['tips'] }] }
    });
    expect(unauth.statusCode).toBe(401);

    const invalid = await h.app.inject({
      method: 'PUT',
      url: `/api/v2/brands/${h.blogId}/pillars`,
      headers: { cookie: h.cookie },
      payload: { pillars: [{ label: 'Empty KW', keywords: [] }] }
    });
    expect(invalid.statusCode).toBe(400);

    const saved = await h.app.inject({
      method: 'PUT',
      url: `/api/v2/brands/${h.blogId}/pillars`,
      headers: { cookie: h.cookie },
      payload: {
        pillars: [
          { id: 'coffee-tips', label: 'Coffee Brewing', keywords: ['seduh', 'v60', 'kopi'] },
          { id: 'flash-promo', label: 'Flash Deal', keywords: ['diskon', 'promo'] }
        ]
      }
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().data.isDefault).toBe(false);
    expect(saved.json().data.rules.map((r: { id: string }) => r.id)).toEqual(['coffee-tips', 'flash-promo']);

    const badOverride = await h.app.inject({
      method: 'PUT',
      url: `/api/v2/brands/${h.blogId}/pillars/override`,
      headers: { cookie: h.cookie },
      payload: { postId: 'ext-ig-1', pillarId: 'non-existent' }
    });
    expect(badOverride.statusCode).toBe(400);

    const okOverride = await h.app.inject({
      method: 'PUT',
      url: `/api/v2/brands/${h.blogId}/pillars/override`,
      headers: { cookie: h.cookie },
      payload: { postId: 'ext-ig-1', pillarId: 'flash-promo' }
    });
    expect(okOverride.statusCode).toBe(200);

    const reset = await h.app.inject({
      method: 'PUT',
      url: `/api/v2/brands/${h.blogId}/pillars`,
      headers: { cookie: h.cookie },
      payload: { resetToDefault: true }
    });
    expect(reset.statusCode).toBe(200);
    expect(reset.json().data.isDefault).toBe(true);
    await h.app.close();
  });

  it('Brand Summary classifies UMKM pillars (honoring manual overrides), excludes Stories, and pairs mirrored posts across IG/FB/TikTok', async () => {
    setToday(TODAY);
    const h = await createSyncHarness('ci-mirrors@beeloft.id', 'instagram');
    const owner = (await h.repo.getUserById(h.userId))!;
    const brand = owner.workspace.brands.find((b) => b.blogId === h.blogId)!;
    brand.timezone = 'Asia/Jakarta';
    brand.connections.instagram.connected = true;
    brand.connections.instagram.verified = true;
    brand.connections.instagram.accountId = 'ig-1';
    brand.connections.facebook.connected = true;
    brand.connections.facebook.verified = true;
    brand.connections.facebook.accountId = 'fb-1';
    brand.connections.tiktok.connected = true;
    brand.connections.tiktok.verified = true;
    brand.connections.tiktok.accountId = 'tt-1';

    // Manual override reclassifies one promo-worded post into Social Proof.
    brand.postPillarOverrides = { 'ext-ig-override': 'proof' };

    const rows = [
      // Pair 1: exact plannerPostId mirror between IG and FB
      {
        ...buildPostRow(
          { id: 'ext-ig-plan1', blogId: h.blogId, network: 'instagram', title: 'Tips seduh kopi V60 anti pahit di rumah #edukasi', publishedAt: '2026-12-03', publishedTime: '2026-12-03T05:00:00Z', accountId: 'ig-1', format: 'REEL' },
          { source: 'meta_insights', reach: 4500, impressions: 6200, impressionsUnit: 'views', interactions: 310, contentKind: 'reel', observedAt: TODAY }
        ),
        plannerPostId: 'pln-shared-1'
      },
      {
        ...buildPostRow(
          { id: 'ext-fb-plan1', blogId: h.blogId, network: 'facebook', title: 'Tips seduh kopi V60 anti pahit di rumah', publishedAt: '2026-12-03', publishedTime: '2026-12-03T05:05:00Z', accountId: 'fb-1', format: 'REEL' },
          { source: 'meta_insights', reach: 1500, impressions: 2100, impressionsUnit: 'views', interactions: 80, contentKind: 'reel', observedAt: TODAY }
        ),
        plannerPostId: 'pln-shared-1'
      },
      // Pair 2: auto caption similarity mirror within 72h (different hashtags, same core caption)
      buildPostRow(
        { id: 'ext-ig-sim1', blogId: h.blogId, network: 'instagram', title: 'Promo flash sale akhir tahun diskon spesial kopi robusta https://beeloft.id #igpromo', publishedAt: '2026-12-04', publishedTime: '2026-12-04T06:00:00Z', accountId: 'ig-1', format: 'IMAGE' },
        { source: 'meta_insights', reach: 1000, impressions: 1400, impressionsUnit: 'views', interactions: 50, contentKind: 'post', observedAt: TODAY }
      ),
      buildPostRow(
        { id: 'ext-tt-sim1', blogId: h.blogId, network: 'tiktok', title: 'Promo flash sale akhir tahun diskon spesial kopi robusta #fyp #tiktokshop', publishedAt: '2026-12-05', publishedTime: '2026-12-05T06:00:00Z', accountId: 'tt-1', format: 'VIDEO' },
        { source: 'tiktok_api', reach: null, impressions: 7000, impressionsUnit: 'views', interactions: 420, contentKind: 'reel', observedAt: TODAY }
      ),
      // Manual override post
      buildPostRow(
        { id: 'ext-ig-override', blogId: h.blogId, network: 'instagram', title: 'Promo bundling spesial bulan ini', publishedAt: '2026-12-05', publishedTime: '2026-12-05T10:00:00Z', accountId: 'ig-1', format: 'IMAGE' },
        { source: 'meta_insights', reach: 2000, impressions: 2500, impressionsUnit: 'views', interactions: 100, contentKind: 'post', observedAt: TODAY }
      ),
      // Ephemeral 24h Story -> must be excluded from pillars & mirrors
      buildPostRow(
        { id: 'ext-ig-story', blogId: h.blogId, network: 'instagram', title: 'Tips seduh kopi V60 anti pahit di rumah', publishedAt: '2026-12-03', publishedTime: '2026-12-03T05:10:00Z', accountId: 'ig-1', format: 'STORY' },
        { source: 'meta_insights', reach: 9999, impressions: 10000, impressionsUnit: 'views', interactions: 20, contentKind: 'story', observedAt: TODAY }
      ),
      // Post >72h apart with identical caption -> must NOT mirror with Dec 3 posts
      buildPostRow(
        { id: 'ext-fb-late', blogId: h.blogId, network: 'facebook', title: 'Promo flash sale akhir tahun diskon spesial kopi robusta', publishedAt: '2026-11-25', publishedTime: '2026-11-25T06:00:00Z', accountId: 'fb-1', format: 'IMAGE' },
        { source: 'meta_insights', reach: 300, impressions: 400, impressionsUnit: 'views', interactions: 10, contentKind: 'post', observedAt: TODAY }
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
    const ci = res.json().data.contentIntelligence;
    expect(ci).toBeTruthy();

    // Story excluded -> 6 non-story posts classified.
    expect(ci.totalClassifiedPosts).toBe(6);
    expect(ci.postPillars['ext-ig-story']).toBeUndefined();
    expect(ci.postPillars['ext-ig-plan1'].pillarId).toBe('education');
    expect(ci.postPillars['ext-ig-override']).toEqual({ pillarId: 'proof', pillarLabel: 'Social Proof', source: 'manual' });

    // Exactly 2 mirrored pairs (Dec 3 IG+FB planner pair and Dec 4-5 IG+TikTok auto-matched pair).
    expect(ci.mirrors.length).toBe(2);
    const plannerPair = ci.mirrors.find((m: { matchBasis: string }) => m.matchBasis === 'planner');
    expect(plannerPair).toBeTruthy();
    expect(plannerPair.winnerNetwork).toBe('instagram');
    expect(plannerPair.winnerMetric).toBe('reach');
    expect(plannerPair.winnerRatio).toBe(3);

    // Their view snapshots differ by a day of exposure. Show both values without a winner.
    const simPair = ci.mirrors.find((m: { matchBasis: string }) => m.matchBasis === 'caption_similarity');
    expect(simPair).toBeTruthy();
    expect(simPair.similarityPct).toBe(100);
    expect(simPair.winnerNetwork).toBeNull();
    expect(simPair.winnerMetric).toBeNull();
    expect(simPair.winnerRatio).toBeNull();

    // Only the comparable pair counts toward the scoreboard.
    const igBoard = ci.mirrorScoreboard.find((s: { network: string }) => s.network === 'instagram');
    const ttBoard = ci.mirrorScoreboard.find((s: { network: string }) => s.network === 'tiktok');
    expect(igBoard?.wins).toBe(1);
    expect(ttBoard).toBeUndefined();

    await h.app.close();
  });

  it('pure caption similarity ignores URLs/hashtags and refuses to pair captions shorter than 3 meaningful tokens', () => {
    const a = normalizeCaptionTokens('Promo kopi hari ini https://example.com #promo');
    const b = normalizeCaptionTokens('Promo kopi hari ini #fyp');
    expect(captionJaccardSimilarity(a, b)).toBe(1);

    const shortA = normalizeCaptionTokens('Halo semua');
    const shortB = normalizeCaptionTokens('Halo semua');
    expect(captionJaccardSimilarity(shortA, shortB)).toBe(0);
  });
});
