import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setDefaultDnsLookupForTests } from '../security/authGuard.js';
import { buildPostRow } from '../services/postMetrics.js';
import { evaluateBrandAlerts, recordAlertsInWorkspace } from '../services/proactiveAlerts.js';
import { upsertDailyPoint, upsertTopPosts } from '../services/socialTransport.js';
import { createSyncHarness, setToday } from './auditSyncHarness.js';

beforeEach(() => {
  setDefaultDnsLookupForTests(async () => [{ address: '93.184.216.34' }]);
});

afterEach(() => {
  setDefaultDnsLookupForTests(null);
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const TODAY = '2026-12-06T12:00:00.000Z';

describe('Paket C: Proactive Viral, Drop & Health Alerts + SSRF-Safe Webhook Delivery', () => {
  it('GET/PUT /alerts/config enforces auth, validates bounds, blocks SSRF webhook URLs, and persists atomically', async () => {
    setToday(TODAY);
    const h = await createSyncHarness('alerts-cfg@beeloft.id', 'instagram');

    const unauth = await h.app.inject({
      method: 'GET',
      url: `/api/v2/brands/${h.blogId}/alerts/config`
    });
    expect(unauth.statusCode).toBe(401);

    const defaults = await h.app.inject({
      method: 'GET',
      url: `/api/v2/brands/${h.blogId}/alerts/config`,
      headers: { cookie: h.cookie }
    });
    expect(defaults.statusCode).toBe(200);
    expect(defaults.json().data).toMatchObject({
      enabled: true,
      viralBreakout: true,
      viralMultiplier: 2.5,
      reachDrop: true,
      syncHealth: true,
      postingGapDays: 7,
      emailEnabled: false,
      webhookUrl: null
    });

    // Reject HTTP, loopback, and cloud metadata SSRF targets.
    for (const badUrl of [
      'http://hooks.example.com/alert',
      'https://127.0.0.1/hook',
      'https://169.254.169.254/latest/meta-data/'
    ]) {
      const r = await h.app.inject({
        method: 'PUT',
        url: `/api/v2/brands/${h.blogId}/alerts/config`,
        headers: { cookie: h.cookie },
        payload: { webhookUrl: badUrl }
      });
      expect(r.statusCode).toBe(400);
    }

    const badMult = await h.app.inject({
      method: 'PUT',
      url: `/api/v2/brands/${h.blogId}/alerts/config`,
      headers: { cookie: h.cookie },
      payload: { viralMultiplier: 0.5 }
    });
    expect(badMult.statusCode).toBe(400);

    const saved = await h.app.inject({
      method: 'PUT',
      url: `/api/v2/brands/${h.blogId}/alerts/config`,
      headers: { cookie: h.cookie },
      payload: {
        enabled: true,
        viralBreakout: true,
        viralMultiplier: 3,
        reachDrop: true,
        syncHealth: true,
        postingGapDays: 5,
        emailEnabled: true,
        webhookUrl: 'https://hooks.slack.com/services/T000/B000/XXX'
      }
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().data.viralMultiplier).toBe(3);
    expect(saved.json().data.postingGapDays).toBe(5);
    expect(saved.json().data.webhookUrl).toBe('https://hooks.slack.com/services/T000/B000/XXX');
    await h.app.close();
  });

  it('detects viral breakout (excluding Stories), 50%+ reach drop, expiring OAuth token, and deduplicates repeat evaluations', async () => {
    setToday(TODAY);
    const h = await createSyncHarness('alerts-eval@beeloft.id', 'instagram');
    const owner = (await h.repo.getUserById(h.userId))!;
    const brand = owner.workspace.brands.find((b) => b.blogId === h.blogId)!;
    brand.timezone = 'Asia/Jakarta';
    brand.connections.instagram.connected = true;
    brand.connections.instagram.verified = true;
    brand.connections.instagram.accountId = 'ig-1';

    // Prior 7 measured days: 1,000 reach/day; last 3 measured days: 200 reach/day (-80% drop).
    for (let d = 26; d <= 32; d += 1) {
      upsertDailyPoint(owner.workspace, h.blogId, 'instagram', new Date(Date.UTC(2026, 10, d)).toISOString().slice(0, 10), {
        impressions: 1200,
        reach: 1000,
        followers: 5000,
        interactions: 40,
        clicks: 0
      });
    }
    for (let d = 3; d <= 5; d += 1) {
      upsertDailyPoint(owner.workspace, h.blogId, 'instagram', `2026-12-0${d}`, {
        impressions: 250,
        reach: 200,
        followers: 5000,
        interactions: 10,
        clicks: 0
      });
    }

    // 3 baseline posts (~500 reach) + 1 recent breakout Reel (2,500 reach = 5x median) + 1 high-reach Story (ignored).
    const rows = [
      buildPostRow(
        { id: 'ext-ig-b1', blogId: h.blogId, network: 'instagram', title: 'Base 1', publishedAt: '2026-11-20', publishedTime: '2026-11-20T06:00:00Z', accountId: 'ig-1', format: 'REEL' },
        { source: 'meta_insights', reach: 450, impressions: 600, impressionsUnit: 'views', interactions: 20, contentKind: 'reel', observedAt: '2026-11-21T08:00:00Z' }
      ),
      buildPostRow(
        { id: 'ext-ig-b2', blogId: h.blogId, network: 'instagram', title: 'Base 2', publishedAt: '2026-11-24', publishedTime: '2026-11-24T06:00:00Z', accountId: 'ig-1', format: 'REEL' },
        { source: 'meta_insights', reach: 500, impressions: 650, impressionsUnit: 'views', interactions: 25, contentKind: 'reel', observedAt: '2026-11-25T08:00:00Z' }
      ),
      buildPostRow(
        { id: 'ext-ig-b3', blogId: h.blogId, network: 'instagram', title: 'Base 3', publishedAt: '2026-11-28', publishedTime: '2026-11-28T06:00:00Z', accountId: 'ig-1', format: 'REEL' },
        { source: 'meta_insights', reach: 550, impressions: 700, impressionsUnit: 'views', interactions: 28, contentKind: 'reel', observedAt: '2026-11-29T08:00:00Z' }
      ),
      buildPostRow(
        { id: 'ext-ig-viral', blogId: h.blogId, network: 'instagram', title: 'Rahasia packing aman kirim luar kota', publishedAt: '2026-12-05', publishedTime: '2026-12-05T10:00:00Z', accountId: 'ig-1', format: 'REEL' },
        { source: 'meta_insights', reach: 2600, impressions: 3500, impressionsUnit: 'views', interactions: 180, contentKind: 'reel', observedAt: TODAY }
      ),
      buildPostRow(
        { id: 'ext-ig-story', blogId: h.blogId, network: 'instagram', title: 'Story spike', publishedAt: '2026-12-06', publishedTime: '2026-12-06T08:00:00Z', accountId: 'ig-1', format: 'STORY' },
        { source: 'meta_insights', reach: 9999, impressions: 10000, impressionsUnit: 'views', interactions: 5, contentKind: 'story', observedAt: TODAY }
      )
    ];
    upsertTopPosts(owner.workspace, rows);

    const expiringCred = {
      blogId: h.blogId,
      userId: h.userId,
      network: 'instagram' as const,
      accessToken: 'tok',
      refreshToken: null,
      expiresAt: new Date(Date.parse(TODAY) + 24 * 3600 * 1000).toISOString(),
      accountId: 'ig-1',
      accountHandle: '@umkm',
      updatedAt: TODAY
    };

    const alerts1 = evaluateBrandAlerts({
      workspace: owner.workspace,
      brand,
      postInventory: rows,
      oauthCredentials: [expiringCred],
      nowMs: Date.parse(TODAY)
    });
    const categories = alerts1.map((a) => a.category).sort();
    expect(categories).toEqual(['reach_drop', 'sync_health', 'viral']);
    expect(alerts1.some((a) => a.dedupeKey === 'viral:ext-ig-viral')).toBe(true);
    expect(alerts1.some((a) => a.dedupeKey === 'viral:ext-ig-story')).toBe(false);

    // Record into workspace notifications + ledger -> immediate second evaluation emits 0 duplicates.
    const added = recordAlertsInWorkspace(owner.workspace, brand, alerts1, TODAY);
    expect(added).toBe(3);
    expect(owner.workspace.notifications.slice(0, 3).every((n) => !n.read && n.category === 'unread')).toBe(true);

    const alerts2 = evaluateBrandAlerts({
      workspace: owner.workspace,
      brand,
      postInventory: rows,
      oauthCredentials: [expiringCred],
      nowMs: Date.parse(TODAY)
    });
    expect(alerts2).toEqual([]);
    await h.app.close();
  });

  it('POST /alerts/test delivers in-app notification + outbound HTTPS webhook payload and enforces rate limit', async () => {
    setToday(TODAY);
    const h = await createSyncHarness('alerts-test@beeloft.id', 'instagram');

    const webhookCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.startsWith('https://hooks.slack.com/')) {
        webhookCalls.push({ url, body: JSON.parse(String(init?.body || '{}')) });
        return new Response('ok', { status: 200 });
      }
      return new Response('{}', { status: 400 });
    });

    await h.app.inject({
      method: 'PUT',
      url: `/api/v2/brands/${h.blogId}/alerts/config`,
      headers: { cookie: h.cookie },
      payload: {
        enabled: true,
        webhookUrl: 'https://hooks.slack.com/services/T1/B1/TEST'
      }
    });

    const testRes = await h.app.inject({
      method: 'POST',
      url: `/api/v2/brands/${h.blogId}/alerts/test`,
      headers: { cookie: h.cookie },
      payload: {}
    });
    expect(testRes.statusCode).toBe(200);
    expect(testRes.json().data).toMatchObject({ inApp: true, webhookStatus: 200 });
    expect(webhookCalls.length).toBe(1);
    expect(webhookCalls[0].body.source).toBe('Voution');
    expect(typeof webhookCalls[0].body.text).toBe('string');

    // Notifications list contains the new test alert.
    const notifs = await h.app.inject({
      method: 'GET',
      url: '/api/v2/notifications',
      headers: { cookie: h.cookie }
    });
    expect(notifs.statusCode).toBe(200);
    expect(notifs.json().data.some((n: { title: string }) => n.title.startsWith('Test alert for'))).toBe(true);

    // 4 more calls allowed (5/min total), 6th hits 429.
    for (let i = 0; i < 4; i += 1) {
      const r = await h.app.inject({
        method: 'POST',
        url: `/api/v2/brands/${h.blogId}/alerts/test`,
        headers: { cookie: h.cookie },
        payload: {}
      });
      expect(r.statusCode).toBe(200);
    }
    const throttled = await h.app.inject({
      method: 'POST',
      url: `/api/v2/brands/${h.blogId}/alerts/test`,
      headers: { cookie: h.cookie },
      payload: {}
    });
    expect(throttled.statusCode).toBe(429);
    await h.app.close();
  });
});
