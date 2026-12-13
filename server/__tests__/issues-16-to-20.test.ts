import { DatabaseSync } from 'node:sqlite';
import { describe, it, expect } from 'vitest';
import { buildBrowserTestApp as buildApp } from './testBrowserApp.js';
import { D1PlatformRepository } from '../storage/d1Repository.js';
import type { D1DatabaseLike, D1PreparedStatementLike } from '../types.js';
import workerEntry from '../../worker/index.js';

function extractCookieHeader(setCookieHeader: string | string[] | undefined): string {
  if (!setCookieHeader) return '';
  const list = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  return list.map((item) => item.split(';')[0]).join('; ');
}

function createSqliteD1Adapter(): { db: D1DatabaseLike; raw: DatabaseSync } {
  const raw = new DatabaseSync(':memory:');

  class SqlitePrepared implements D1PreparedStatementLike {
    private params: unknown[] = [];

    constructor(private readonly sql: string) {}

    bind(...values: unknown[]): D1PreparedStatementLike {
      const next = new SqlitePrepared(this.sql);
      next.params = values.map((v) => (v === undefined ? null : v));
      return next;
    }

    private executeSync(): { results: Record<string, unknown>[]; success: boolean } {
      const stmt = raw.prepare(this.sql);
      const trimmed = this.sql.trim().toUpperCase();
      const returnsRows =
        trimmed.startsWith('SELECT') ||
        trimmed.startsWith('PRAGMA') ||
        /\bRETURNING\b/i.test(this.sql);

      if (returnsRows) {
        const rows = stmt.all(...(this.params as never[])) as Record<string, unknown>[];
        return { results: rows, success: true };
      }
      stmt.run(...(this.params as never[]));
      return { results: [], success: true };
    }

    async first<T = Record<string, unknown>>(): Promise<T | null> {
      const { results } = this.executeSync();
      return (results[0] as T | undefined) ?? null;
    }

    async all<T = Record<string, unknown>>(): Promise<{ results: T[] }> {
      const { results } = this.executeSync();
      return { results: results as T[] };
    }

    async run(): Promise<{ success: boolean }> {
      const { success } = this.executeSync();
      return { success };
    }

    _runInTransaction(): { results: Record<string, unknown>[]; success: boolean } {
      return this.executeSync();
    }
  }

  const db: D1DatabaseLike = {
    prepare(query: string): D1PreparedStatementLike {
      return new SqlitePrepared(query);
    },
    async batch(statements: D1PreparedStatementLike[]): Promise<unknown[]> {
      raw.exec('BEGIN');
      try {
        const out: unknown[] = [];
        for (const stmt of statements) {
          out.push((stmt as SqlitePrepared)._runInTransaction());
        }
        raw.exec('COMMIT');
        return out;
      } catch (err) {
        raw.exec('ROLLBACK');
        throw err;
      }
    },
    async exec(query: string): Promise<unknown> {
      raw.exec(query);
      return { ok: true };
    }
  };

  return { db, raw };
}

async function registerUser(
  app: Awaited<ReturnType<typeof buildApp>>,
  email: string,
  name = 'Test Owner'
) {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v2/auth/register',
    payload: { name, email, password: 'Password123!' }
  });
  expect(res.statusCode).toBe(200);
  const body = res.json();
  const cookie = extractCookieHeader(res.headers['set-cookie']);
  return {
    cookie,
    userId: Number(body.user.userId),
    primaryBlogId: Number(body.primaryBlogId)
  };
}

describe('Issues #16-#20 Hardening & Analytics Accuracy', () => {
  it('#16: enforces rate limits on outbound email triggers, auth token routes, /s/collect, and /p', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);

    try {
      const owner = await registerUser(app, 'rl-owner@example.com');
      const ownerRow = (await repo.getUserById(owner.userId))!;
      ownerRow.emailVerified = true;
      ownerRow.workspace.user.emailVerified = true;
      await repo.saveUser(ownerRow);

      // 1. Outbound test-mail: 5 allowed, 6th -> 429 (own verified address per SEC-15)
      for (let i = 0; i < 5; i += 1) {
        const res = await app.inject({
          method: 'POST',
          url: '/api/v2/agency-CK/org/test-mail',
          headers: { cookie: owner.cookie },
          payload: {}
        });
        expect(res.statusCode).toBe(200);
      }
      const sixthTestMail = await app.inject({
        method: 'POST',
        url: '/api/v2/agency-CK/org/test-mail',
        headers: { cookie: owner.cookie },
        payload: {}
      });
      expect(sixthTestMail.statusCode).toBe(429);
      expect(Number(sixthTestMail.headers['retry-after'])).toBeGreaterThan(0);

      // 2. Team invitations: 5 allowed, 6th -> 429
      for (let i = 0; i < 5; i += 1) {
        const res = await app.inject({
          method: 'POST',
          url: '/api/v2/user-management/invite',
          headers: { cookie: owner.cookie },
          payload: { name: `Collab ${i}`, email: `collab-${i}@example.com`, role: 'EDITOR' }
        });
        expect(res.statusCode).toBe(200);
      }
      const sixthInvite = await app.inject({
        method: 'POST',
        url: '/api/v2/user-management/invite',
        headers: { cookie: owner.cookie },
        payload: { name: 'Collab 6', email: 'collab-6@example.com', role: 'EDITOR' }
      });
      expect(sixthInvite.statusCode).toBe(429);
      expect(Number(sixthInvite.headers['retry-after'])).toBeGreaterThan(0);

      // 3. External approval task email notifications: 5 allowed, 6th -> 429 (self-assigned unaffected)
      const ownerForReviewers = (await repo.getUserById(owner.userId))!;
      for (let i = 0; i <= 6; i += 1) {
        ownerForReviewers.workspace.teamMembers.push({
          id: `mem-rl-rev-${i}`,
          name: `Reviewer ${i}`,
          email: `reviewer-${i}@example.com`,
          role: 'CLIENT_REVIEWER',
          kind: 'client',
          assignedBrands: [owner.primaryBlogId],
          status: 'ACTIVE'
        });
      }
      await repo.saveUser(ownerForReviewers);

      for (let i = 0; i < 5; i += 1) {
        const res = await app.inject({
          method: 'POST',
          url: '/api/v2/tasks',
          headers: { cookie: owner.cookie },
          payload: {
            blogId: owner.primaryBlogId,
            postText: `Review copy ${i}`,
            assigneeEmail: `reviewer-${i}@example.com`
          }
        });
        expect(res.statusCode).toBe(200);
      }
      const sixthTaskMail = await app.inject({
        method: 'POST',
        url: '/api/v2/tasks',
        headers: { cookie: owner.cookie },
        payload: {
          blogId: owner.primaryBlogId,
          postText: 'Review copy 6',
          assigneeEmail: 'reviewer-6@example.com'
        }
      });
      expect(sixthTaskMail.statusCode).toBe(429);

      const selfAssignedTask = await app.inject({
        method: 'POST',
        url: '/api/v2/tasks',
        headers: { cookie: owner.cookie },
        payload: {
          blogId: owner.primaryBlogId,
          postText: 'Self review task',
          assigneeEmail: 'rl-owner@example.com'
        }
      });
      expect(selfAssignedTask.statusCode).toBe(200);

      // 4. Auth token redemption routes: 10 attempts allowed, 11th -> 429
      for (const route of [
        { url: '/api/v2/auth/verify-email', payload: { token: 'bad-token' } },
        { url: '/api/v2/auth/reset-password', payload: { token: 'bad-token', newPassword: 'Password123!' } },
        { url: '/api/v2/auth/accept-invite', payload: { token: 'bad-token', password: 'Password123!' } }
      ]) {
        for (let i = 0; i < 10; i += 1) {
          const res = await app.inject({
            method: 'POST',
            url: route.url,
            headers: { 'x-forwarded-for': '203.0.113.41' },
            payload: route.payload
          });
          expect(res.statusCode).toBe(400);
        }
        const blocked = await app.inject({
          method: 'POST',
          url: route.url,
          headers: { 'x-forwarded-for': '203.0.113.41' },
          payload: route.payload
        });
        expect(blocked.statusCode).toBe(429);
        expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
      }

      // 5. Public /s/collect per-IP burst (120/min -> 121st gets 429)
      const ownerRowForCollect = await repo.getUserById(owner.userId);
      const trackingKey = ownerRowForCollect!.workspace.brands[0].trackingKey!;
      for (let i = 0; i < 120; i += 1) {
        const res = await app.inject({
          method: 'POST',
          url: '/s/collect',
          headers: { 'x-forwarded-for': '198.51.100.12' },
          payload: { trackingKey, visitorId: `v-${i}`, path: '/landing' }
        });
        expect(res.statusCode).toBe(200);
      }
      const blockedCollect = await app.inject({
        method: 'POST',
        url: '/s/collect',
        headers: { 'x-forwarded-for': '198.51.100.12' },
        payload: { trackingKey, visitorId: 'v-121', path: '/landing' }
      });
      expect(blockedCollect.statusCode).toBe(429);
      expect(Number(blockedCollect.headers['retry-after'])).toBeGreaterThan(0);

      // 6. Public /p per-IP burst (120/min -> 121st gets 429)
      for (let i = 0; i < 120; i += 1) {
        const res = await app.inject({
          method: 'POST',
          url: '/p',
          headers: { 'x-forwarded-for': '198.51.100.13' },
          payload: { visitorId: `v-${i}`, eventName: 'click_cta', path: '/pricing' }
        });
        expect(res.statusCode).toBe(200);
      }
      const blockedTelemetry = await app.inject({
        method: 'POST',
        url: '/p',
        headers: { 'x-forwarded-for': '198.51.100.13' },
        payload: { visitorId: 'v-121', eventName: 'click_cta', path: '/pricing' }
      });
      expect(blockedTelemetry.statusCode).toBe(429);
      expect(Number(blockedTelemetry.headers['retry-after'])).toBeGreaterThan(0);
    } finally {
      await app.close();
    }
  });

  it('#17: returns JSON HTTP 400 with security headers for malformed percent-encoded URLs on Edge Worker', async () => {
    const { db } = createSqliteD1Adapter();

    const malformedBrandReq = new Request('https://beeloftmetric.biz.id/api/v2/brands/%E0%A4%A', {
      method: 'GET'
    });
    const res1 = await workerEntry.fetch(malformedBrandReq, { DB: db });
    expect(res1.status).toBe(400);
    expect(res1.headers.get('content-type')).toContain('application/json');
    expect(res1.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res1.headers.get('x-frame-options')).toBe('SAMEORIGIN');
    expect(res1.headers.get('strict-transport-security')).toContain('max-age=');
    const body1 = (await res1.json()) as { error?: string };
    expect(body1.error).toContain('Malformed');

    const malformedSmartLinkReq = new Request(
      'https://beeloftmetric.biz.id/api/v2/public/smart-links/%ZZ',
      { method: 'GET' }
    );
    const res2 = await workerEntry.fetch(malformedSmartLinkReq, { DB: db });
    expect(res2.status).toBe(400);
    expect(res2.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('#18: returns 404 on explicit unknown or deleted blogId without mutating the primary brand', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);

    try {
      const owner = await registerUser(app, 'strict-blog@example.com');
      const primaryBefore = (await repo.getUserById(owner.userId))!.workspace.brands[0];
      const originalName = primaryBefore.name;

      // Create and soft-delete a second brand
      const createBrandRes = await app.inject({
        method: 'POST',
        url: '/api/v2/brands',
        headers: { cookie: owner.cookie },
        payload: { name: 'Temporary Brand' }
      });
      expect(createBrandRes.statusCode).toBe(200);
      const deletedBlogId = Number(createBrandRes.json().data.blogId);

      const delRes = await app.inject({
        method: 'DELETE',
        url: `/api/admin/delete-profile?blogId=${deletedBlogId}`,
        headers: { cookie: owner.cookie }
      });
      expect(delRes.statusCode).toBe(200);

      for (const badId of [999999, deletedBlogId]) {
        const patchBrand = await app.inject({
          method: 'PATCH',
          url: `/api/v2/brands/${badId}`,
          headers: { cookie: owner.cookie },
          payload: { name: 'Hijacked Primary Name' }
        });
        expect(patchBrand.statusCode).toBe(404);

        const getPosts = await app.inject({
          method: 'GET',
          url: `/api/v2/planner/posts?blogId=${badId}`,
          headers: { cookie: owner.cookie }
        });
        expect(getPosts.statusCode).toBe(404);

        const postFlow = await app.inject({
          method: 'POST',
          url: '/api/v2/flows',
          headers: { cookie: owner.cookie },
          payload: { blogId: badId, name: 'Ghost Flow', dmText: 'Hello' }
        });
        expect(postFlow.statusCode).toBe(404);

        const postHashtag = await app.inject({
          method: 'POST',
          url: '/api/v2/hashtags/historical',
          headers: { cookie: owner.cookie },
          payload: { blogId: badId, hashtag: '#ghost' }
        });
        expect(postHashtag.statusCode).toBe(404);

        const postReport = await app.inject({
          method: 'POST',
          url: '/api/v2/reports/generate',
          headers: { cookie: owner.cookie },
          payload: { blogId: badId, format: 'PDF', title: 'Ghost Report' }
        });
        expect(postReport.statusCode).toBe(404);

        const exportCsv = await app.inject({
          method: 'GET',
          url: `/api/v2/evolution/export.csv?blogId=${badId}`,
          headers: { cookie: owner.cookie }
        });
        expect(exportCsv.statusCode).toBe(404);

        const postCampaign = await app.inject({
          method: 'POST',
          url: '/api/v2/advertising/campaigns',
          headers: { cookie: owner.cookie },
          payload: { blogId: badId, name: 'Ghost Camp', platform: 'metaAds' }
        });
        expect(postCampaign.statusCode).toBe(404);

        const postCompetitor = await app.inject({
          method: 'POST',
          url: '/api/v2/evolution/competitors',
          headers: { cookie: owner.cookie },
          payload: { blogId: badId, handle: '@ghostcomp' }
        });
        expect(postCompetitor.statusCode).toBe(404);

        const postTask = await app.inject({
          method: 'POST',
          url: '/api/v2/tasks',
          headers: { cookie: owner.cookie },
          payload: { blogId: badId, postText: 'Ghost approval' }
        });
        expect(postTask.statusCode).toBe(404);

        const lastSyncs = await app.inject({
          method: 'GET',
          url: `/api/profile/lastsyncs?blogId=${badId}`,
          headers: { cookie: owner.cookie }
        });
        expect(lastSyncs.statusCode).toBe(404);
      }

      // Primary brand remains completely untouched
      const refreshed = (await repo.getUserById(owner.userId))!;
      const primaryAfter = refreshed.workspace.brands.find((b) => b.blogId === owner.primaryBlogId)!;
      expect(primaryAfter.name).toBe(originalName);
      expect(refreshed.workspace.flows).toHaveLength(0);
      expect(refreshed.workspace.hashtags).toHaveLength(0);
      expect(refreshed.workspace.reportsHistory).toHaveLength(0);
      expect(refreshed.workspace.adCampaigns).toHaveLength(0);
      expect(refreshed.workspace.competitors).toHaveLength(0);
      expect(refreshed.workspace.reviewTasks).toHaveLength(0);

      // Omitting blogId still resolves cleanly to the primary active brand
      const defaultFlows = await app.inject({
        method: 'GET',
        url: '/api/v2/flows',
        headers: { cookie: owner.cookie }
      });
      expect(defaultFlows.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('#19: rejects PPTX export and produces identical metrics across Analytics, CSV, Report JSON, and PDF', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);

    try {
      const owner = await registerUser(app, 'metrics-owner@example.com');
      const blogId = owner.primaryBlogId;
      const dateFrom = '2026-11-10';
      const dateTo = '2026-11-12';

      // Seed realistic workspace state:
      // - Connected Instagram with follower drop (1000 -> 920, delta -80)
      // - Disconnected Facebook with stored history: it stays in the dates it was measured for
      //   (audit #128: history is independent of today's connection), but is not a current audience
      // - Published posts inside and outside [dateFrom, dateTo]
      const userRow = (await repo.getUserById(owner.userId))!;
      const brand = userRow.workspace.brands.find((b) => b.blogId === blogId)!;
      brand.connections.instagram.connected = true;
      brand.connections.instagram.accountHandle = '@beeloft_ig';
      brand.connections.facebook.connected = false;
      brand.connections.web.connected = true;

      userRow.workspace.metricsSeries[String(blogId)] = {
        instagram: [
          { date: '2026-11-05', impressions: 9000, reach: 8000, followers: 1200, interactions: 50, clicks: 10 },
          { date: '2026-11-10', impressions: 400, reach: 250, followers: 1000, interactions: 40, clicks: 15 },
          { date: '2026-11-12', impressions: 300, reach: 200, followers: 920, interactions: 30, clicks: 12 }
        ],
        facebook: [
          { date: '2026-11-10', impressions: 99999, reach: 88888, followers: 50000, interactions: 7777, clicks: 6666 }
        ]
      };

      userRow.workspace.plannerPosts.push(
        {
          id: 'pln-in-1',
          blogId,
          scheduledAt: '2026-11-10T09:00:00.000Z',
          text: 'Published inside window #1',
          firstComment: '',
          media: [],
          networks: ['instagram'],
          status: 'PUBLISHED',
          notes: ''
        },
        {
          id: 'pln-in-2',
          blogId,
          scheduledAt: '2026-11-12T15:30:00.000Z',
          text: 'Published inside window #2',
          firstComment: '',
          media: [],
          networks: ['instagram'],
          status: 'PUBLISHED',
          notes: ''
        },
        {
          id: 'pln-old',
          blogId,
          scheduledAt: '2026-11-01T10:00:00.000Z',
          text: 'Published outside window',
          firstComment: '',
          media: [],
          networks: ['instagram'],
          status: 'PUBLISHED',
          notes: ''
        },
        {
          id: 'pln-sched',
          blogId,
          scheduledAt: '2026-11-11T10:00:00.000Z',
          text: 'Still scheduled inside window',
          firstComment: '',
          media: [],
          networks: ['instagram'],
          status: 'SCHEDULED',
          notes: ''
        }
      );
      await repo.saveUser(userRow);

      // Insert live web_events inside [dateFrom, dateTo]:
      // Day 2026-11-10: 5 pageviews from 3 unique visitors (impressions=5, reach=3, followers=3)
      // Day 2026-11-12: 7 pageviews from 2 unique visitors (impressions=7, reach=2, followers=2 -> web delta = -1)
      const day1Visitors = ['w-v1', 'w-v2', 'w-v3', 'w-v1', 'w-v2'];
      for (let i = 0; i < day1Visitors.length; i += 1) {
        await repo.insertWebEvent({
          id: `wev-d1-${i}`,
          blogId,
          visitorId: day1Visitors[i],
          sessionId: `ses-d1-${i}`,
          eventType: 'pageview',
          path: '/pricing',
          eventName: 'page_view',
          utmSource: null,
          utmMedium: null,
          referrer: null,
          countryCode: 'ID',
          countryName: 'Indonesia',
          createdAt: '2026-11-10T12:00:00.000Z'
        });
      }
      const day2Visitors = ['w-v4', 'w-v5', 'w-v4', 'w-v5', 'w-v4', 'w-v5', 'w-v4'];
      for (let i = 0; i < day2Visitors.length; i += 1) {
        await repo.insertWebEvent({
          id: `wev-d2-${i}`,
          blogId,
          visitorId: day2Visitors[i],
          sessionId: `ses-d2-${i}`,
          eventType: 'pageview',
          path: '/features',
          eventName: 'page_view',
          utmSource: null,
          utmMedium: null,
          referrer: null,
          countryCode: 'ID',
          countryName: 'Indonesia',
          createdAt: '2026-11-12T12:00:00.000Z'
        });
      }

      // 1. Reject unsupported PPTX format
      const pptxRes = await app.inject({
        method: 'POST',
        url: '/api/v2/reports/generate',
        headers: { cookie: owner.cookie },
        payload: { blogId, format: 'PPTX', title: 'Unsupported Deck', dateFrom, dateTo }
      });
      expect(pptxRes.statusCode).toBe(400);

      // Expected canonical totals across Instagram + live Web + stored Facebook history:
      // views = 700 + 99999 = 100699, plus 12 separate website pageviews
      // reach = 450 + 5 + 88888 = 89343
      // latestFollowers = 920 (Instagram stock; website visitors are a daily count, audit #127)
      // followersDelta = 920 - 1200 (opening balance observed on 2026-11-05, before the window) = -280
      // postsPublished = 2
      const summaryRes = await app.inject({
        method: 'GET',
        url: `/api/v2/evolution/summary?blogId=${blogId}&network=brandSummary&dateFrom=${dateFrom}&dateTo=${dateTo}`,
        headers: { cookie: owner.cookie }
      });
      expect(summaryRes.statusCode).toBe(200);
      const summaryData = summaryRes.json().data;
      const kpiById = Object.fromEntries(
        summaryData.kpis.map((k: { id: string; value: number | string; deltaText: string }) => [k.id, k])
      );
      expect(kpiById.impressions.value).toBe(100699);
      expect(kpiById.pageviews.value).toBe(12);
      expect(summaryData.deliveryTotals).toEqual({ impressions: null, views: 100699, pageviews: 12 });
      expect(kpiById.reach.value).toBe(89343);
      expect(kpiById.followers.value).toBe(920);
      expect(kpiById.followers.deltaText).toContain('-280 net');

      // 2. CSV export matches canonical impressions and reach identically
      const csvRes = await app.inject({
        method: 'GET',
        url: `/api/v2/evolution/export.csv?blogId=${blogId}&network=brandSummary&dateFrom=${dateFrom}&dateTo=${dateTo}`,
        headers: { cookie: owner.cookie }
      });
      expect(csvRes.statusCode).toBe(200);
      // Since #145 the export lists every day of the interval (the same date domain as the chart);
      // a day nobody measured has empty metric cells. Two of the days here are measured.
      const allCsvLines = csvRes.body.trim().split('\n').slice(1);
      const csvLines = allCsvLines.filter((line) => line.split(',')[3] !== '');
      expect(csvLines).toHaveLength(2);
      expect(allCsvLines.length).toBeGreaterThanOrEqual(csvLines.length);
      let csvImpr = 0;
      let csvReach = 0;
      for (const line of csvLines) {
        const cols = line.split(',');
        csvImpr += Number(cols[3]);
        csvReach += Number(cols[4]);
      }
      expect(csvImpr).toBe(100699);
      expect(csvRes.body.split('\r\n')[0]).toContain('channel,views,reach');
      const column=csvRes.body.split('\r\n')[0].split(',').indexOf('pageviews');
      expect(csvLines.map((line) => Number(line.split(',')[column]))).toEqual([5, 7]);
      expect(csvReach).toBe(89343);

      // 3. Report generation matches canonical metrics and date-filtered postsPublished
      const reportRes = await app.inject({
        method: 'POST',
        url: '/api/v2/reports/generate',
        headers: { cookie: owner.cookie },
        payload: { blogId, format: 'PDF', title: 'Canonical Audit Report', dateFrom, dateTo }
      });
      expect(reportRes.statusCode).toBe(200);
      const report = reportRes.json().data;
      expect(report.format).toBe('PDF');
      expect(report.summaryMetrics).toEqual({
        impressions: 100699,
        deliveryUnit: 'views',
        deliveryTotals: { impressions: null, views: 100699, pageviews: 12 },
        reach: 89343,
        followersDelta: -280,
        postsPublished: 2
      });

      // 4. Report PDF download renders the matching metrics and live web daily rows
      const downloadRes = await app.inject({
        method: 'GET',
        url: `/api/v2/reports/${report.id}/download`,
        headers: { cookie: owner.cookie }
      });
      expect(downloadRes.statusCode).toBe(200);
      expect(downloadRes.headers['content-type']).toContain('application/pdf');
      const pdfText = downloadRes.rawPayload.toString('latin1');
      expect(pdfText.startsWith('%PDF-1.4')).toBe(true);
      expect(pdfText).toContain('(100,699)');
      expect(pdfText).toContain('(pageviews: 12)');
      expect(pdfText).toContain('(89,343)');
      expect(pdfText).toContain('(-280)');
      expect(pdfText).toContain('(100399)'); // 400 + 99999 views
      expect(pdfText).toContain('(300)'); // Excludes 7 pageviews
    } finally {
      await app.close();
    }
  });

  it('#20: aggregates >1,000 web_events directly in SQL without row-limit truncation', async () => {
    const { db, raw } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);

    try {
      const owner = await registerUser(app, 'realtime-scale@example.com');
      const blogId = owner.primaryBlogId;
      const nowIso = new Date().toISOString();

      // Bulk-insert 1,200 recent pageviews directly into SQLite web_events
      // - 400 distinct visitors (each 3 events)
      // - 600 events on /home, 300 on /pricing, 300 spread across /p-0..9
      // - Referrers: https://google.com/search and https://google.com/images collapse into google.com
      const insertStmt = raw.prepare(
        `INSERT INTO web_events (
          id, blog_id, visitor_id, session_id, event_type, path, event_name,
          utm_source, utm_medium, referrer, country_code, country_name, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      raw.exec('BEGIN');
      for (let i = 0; i < 1200; i += 1) {
        const visitorNum = i % 400;
        const pagePath = i < 600 ? '/home' : i < 900 ? '/pricing' : `/p-${i % 10}`;
        const utmSource = visitorNum < 100 ? 'newsletter' : null;
        const referrer =
          visitorNum >= 100 && visitorNum < 300
            ? i % 2 === 0
              ? 'https://google.com/search'
              : 'https://google.com/images'
            : null;
        const countryCode = visitorNum < 250 ? 'ID' : visitorNum < 350 ? 'SG' : 'US';
        const countryName = countryCode === 'ID' ? 'Indonesia' : countryCode === 'SG' ? 'Singapore' : 'United States';

        insertStmt.run(
          `bulk-wev-${i}`,
          blogId,
          `vis-${visitorNum}`,
          `ses-${visitorNum}`,
          'pageview',
          pagePath,
          'page_view',
          utmSource,
          null,
          referrer,
          countryCode,
          countryName,
          nowIso
        );
      }
      raw.exec('COMMIT');

      const rtRes = await app.inject({
        method: 'GET',
        url: `/api/v2/evolution/realtime?blogId=${blogId}`,
        headers: { cookie: owner.cookie }
      });
      expect(rtRes.statusCode).toBe(200);
      const data = rtRes.json().data;

      expect(data.connected).toBe(true);
      expect(data.pageViewsLast30m).toBe(1200);
      expect(data.activeVisitors).toBe(400);
      expect(data.topActivePages.length).toBeLessThanOrEqual(8);
      expect(data.topActivePages[0]).toEqual({ path: '/home', visitors: 400 });

      const googleRef = data.topReferrers.find((r: { source: string }) => r.source === 'google.com');
      const newsletterRef = data.topReferrers.find((r: { source: string }) => r.source === 'newsletter');
      const directRef = data.topReferrers.find((r: { source: string }) => r.source === 'Direct / None');
      expect(googleRef).toEqual({ source: 'google.com', visitors: 200 });
      expect(newsletterRef).toEqual({ source: 'newsletter', visitors: 100 });
      expect(directRef).toEqual({ source: 'Direct / None', visitors: 100 });

      expect(data.countries[0]).toEqual({ country: 'Indonesia', code: 'ID', visitors: 250 });
      expect(data.countries[1]).toEqual({ country: 'Singapore', code: 'SG', visitors: 100 });
      expect(data.countries[2]).toEqual({ country: 'United States', code: 'US', visitors: 50 });
    } finally {
      await app.close();
    }
  });
});
