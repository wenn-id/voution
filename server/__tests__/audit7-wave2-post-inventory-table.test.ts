import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildPostRow, buildUnmeasuredPostRow } from '../services/postMetrics.js';
import { upsertTopPosts } from '../services/socialTransport.js';
import { D1PlatformRepository } from '../storage/d1Repository.js';
import { createSqliteD1Adapter } from './sqliteD1Helper.js';
import { createSyncHarness, setToday } from './auditSyncHarness.js';
import { REPOS, createBrandHarness } from './audit7Batch7Harness.js';
import type { EvolutionPostRow } from '../types.js';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const TODAY = '2026-12-03T10:00:00.000Z';

const makeMeasuredPost = (
  blogId: number,
  providerPostId: string,
  publishedTime: string,
  reach: number,
  interactions: number
): EvolutionPostRow =>
  buildPostRow(
    {
      id: `ext-ig-${providerPostId}`,
      blogId,
      network: 'instagram',
      title: `Post ${providerPostId}`,
      publishedAt: publishedTime.slice(0, 10),
      publishedTime,
      providerPostId,
      accountId: 'ig-acct-1',
      format: 'IMAGE'
    },
    {
      reach,
      impressions: reach * 2,
      impressionsUnit: 'views',
      interactions,
      interactionKinds: ['likes', 'comments'],
      source: 'instagram:/{media-id}/insights',
      observedAt: '2026-12-03T09:00:00.000Z'
    }
  );

describe('#138 dedicated post_inventory table survives workspace JSON trimming without cross-brand eviction', () => {
  for (const [label, makeRepo] of REPOS) {
    it(`keeps the account archive start outside the report window (${label})`, async () => {
      setToday(TODAY);
      const repo = makeRepo();
      const h = await createBrandHarness(`archive-${label.toLowerCase()}@example.com`, repo);
      await h.mutate((_ws, brand) => {
        brand.timezone = 'America/Los_Angeles';
        brand.connections.instagram.connected = true;
        brand.connections.instagram.accountId = 'ig-acct-1';
      });
      await repo.upsertPostInventory(h.userId, [
        { ...makeMeasuredPost(h.blogId, 'old', '2026-09-01T12:00:00.000Z', 10, 1), accountId: 'other', contentKind: 'story' },
        { ...makeMeasuredPost(h.blogId, 'mine', '2026-11-02T01:00:00.000Z', 10, 1), contentKind: 'story' }
      ]);
      const res = await h.get(`/api/v2/evolution/deep-dive?blogId=${h.blogId}&network=instagram&days=7&compare=none`);
      expect(res.json().data.contentGroups.stories).toMatchObject({ archivedSince: '2026-11-01', summary: { count: 0 } });
      await h.app.close();
    });

    it(`persists synced rows, survives workspace.topPosts trimming, and preserves counts (${label})`, async () => {
      setToday(TODAY);
      const repo = makeRepo();
      const h = await createBrandHarness(`w2-138-trim-${label.toLowerCase()}@example.com`, repo);

      // Persist 80 posts in November/December into dedicated post_inventory AND mirror into workspace.topPosts.
      // workspace.topPosts trims at 60 rows per channel, while post_inventory keeps all 80 rows.
      const rows = Array.from({ length: 80 }, (_, idx) => {
        const ts = new Date(Date.parse('2026-12-02T12:00:00.000Z') - idx * 6 * 3600000).toISOString();
        // Make the 75th (oldest, evicted from workspace.topPosts!) the highest-reach post.
        const reach = idx === 74 ? 50000 : 200;
        return makeMeasuredPost(h.blogId, `ig-${idx + 1}`, ts, reach, 50);
      });

      await repo.upsertPostInventory(h.userId, rows);
      await h.mutate((ws, brand) => {
        brand.connections.instagram.connected = true;
        brand.connections.instagram.accountId = 'ig-acct-1';
        upsertTopPosts(ws, rows);
        const snap = (ws.metricSnapshots ??= {})[String(h.blogId)] ??= {};
        snap.instagram = {
          ...(snap.instagram ?? { objects: {}, totals: {} }),
          postInventory: {
            coveredFrom: rows[rows.length - 1].publishedTime!,
            newestSeen: rows[0].publishedTime!,
            cursor: null,
            complete: true,
            retainedFrom: ws.topPosts[ws.topPosts.length - 1]?.publishedTime,
            updatedAt: TODAY
          }
        };
      });
      await h.seedDaily('instagram', [{ date: '2026-12-02', impressions: 1000, reach: 500, accountId: 'ig-acct-1' }]);

      // Workspace JSON mirror was trimmed to 60 rows, dropping ig-75.
      const savedUser = (await repo.getUserById(h.userId))!;
      expect(savedUser.workspace.topPosts.filter((r) => r.blogId === h.blogId)).toHaveLength(60);
      expect(savedUser.workspace.topPosts.some((r) => r.providerPostId === 'ig-75')).toBe(false);

      // Dedicated table still holds all 80 rows.
      const tableRows = await repo.listPostInventory(h.blogId, { network: 'instagram' });
      expect(tableRows).toHaveLength(80);
      expect(tableRows.some((r) => r.providerPostId === 'ig-75')).toBe(true);

      const empty = (await h.summary('network=instagram&dateFrom=2026-11-01&dateTo=2026-11-01&compare=none')).json().data;
      expect(empty.topPosts).toEqual([]);
      expect(empty.topPostsCoverage).toEqual([{ network: 'instagram', status: 'complete', coveredFrom: null }]);

      // Evolution summary reads from post_inventory: ig-75 is ranked and coverage is complete.
      const summary = (await h.summary('network=instagram&days=30')).json().data;
      expect(summary.topPosts).toHaveLength(80);
      expect(summary.topPosts.find((p: { providerPostId?: string }) => p.providerPostId === 'ig-75')?.reach).toBe(50000);
      expect(summary.topPostsCoverage).toEqual([{ network: 'instagram', status: 'complete', coveredFrom: null }]);
      expect(summary.topPostsNotice ?? null).toBeNull();

      // Brand summary topPosts and generated report publication counts also include all 80 posts from post_inventory.
      const brandSummary = (await h.summary('network=brandSummary&days=30')).json().data;
      expect(brandSummary.topPosts).toHaveLength(80);
      const reportRes = await h.app.inject({
        method: 'POST',
        url: '/api/v2/reports/generate',
        headers: { cookie: h.cookie },
        payload: { blogId: h.blogId, format: 'PDF', title: 'Post Inventory Table', dateFrom: '2026-11-04', dateTo: '2026-12-03' }
      });
      expect(reportRes.statusCode).toBe(200);
      const report = reportRes.json().data;
      expect(report.summaryMetrics.postsPublished).toBe(80);
      expect(report.publications.posts).toBe(80);
      expect(report.publications.importedPosts).toBe(80);
    });

    it(`merges planner receipts with later provider sync without duplicating or losing measured metrics (${label})`, async () => {
      setToday(TODAY);
      const repo = makeRepo();
      const h = await createBrandHarness(`w2-138-merge-${label.toLowerCase()}@example.com`, repo);

      const receipt = buildUnmeasuredPostRow(
        {
          id: 'tp-pl-99-instagram',
          blogId: h.blogId,
          network: 'instagram',
          title: 'Launch post',
          publishedAt: '2026-12-01',
          format: 'IMAGE'
        },
        '2026-12-01T08:00:00.000Z'
      );
      receipt.publishedTime = '2026-12-01T08:00:00.000Z';
      receipt.plannerPostId = 'pl-99';
      receipt.providerPostId = '17999001';
      receipt.accountId = 'ig-acct-1';

      await repo.upsertPostInventory(h.userId, [receipt]);

      const synced = makeMeasuredPost(h.blogId, '17999001', '2026-12-01T08:00:05.000Z', 4200, 310);
      await repo.upsertPostInventory(h.userId, [synced]);

      // Replaying an unmeasured receipt later must never overwrite the measured metrics.
      await repo.upsertPostInventory(h.userId, [receipt]);

      const rows = await repo.listPostInventory(h.blogId, { network: 'instagram' });
      expect(rows).toHaveLength(1);
      expect(rows[0].providerPostId).toBe('17999001');
      expect(rows[0].plannerPostId).toBe('pl-99');
      expect(rows[0].reach).toBe(4200);
      expect(rows[0].interactions).toBe(310);
    });
  }

  it('sync flow writes observed pages directly into post_inventory', async () => {
    setToday(TODAY);
    const h = await createSyncHarness('w2-138-sync@beeloft.id', 'instagram');
    await h.sync((url) => {
      if (url.includes('fields=followers_count,username')) return { followers_count: 1500, username: 'ig' };
      if (url.includes('/media?fields=')) {
        return {
          data: [
            { id: 'sync-p1', caption: 'First', timestamp: '2026-12-02T05:00:00+0000', like_count: 12, comments_count: 3 },
            { id: 'sync-p2', caption: 'Second', timestamp: '2026-12-01T05:00:00+0000', like_count: 8, comments_count: 1 }
          ]
        };
      }
      if (url.includes('/insights?metric=reach') && !url.includes('period=day') && !url.includes('days_28')) {
        return { data: [{ name: 'reach', values: [{ value: 900 }] }] };
      }
      return new Response('{}', { status: 400 });
    });

    const tableRows = await h.repo.listPostInventory(h.blogId, { network: 'instagram' });
    expect(tableRows.map((r) => r.providerPostId).sort()).toEqual(['sync-p1', 'sync-p2']);
    expect(tableRows.find((r) => r.providerPostId === 'sync-p1')?.reach).toBe(900);
    await h.app.close();
  });

  it('D1 lazily creates post_inventory if an existing database has not yet run migration 0010', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    await repo.ensureReady();
    // Simulate a pre-0010 D1 database where post_inventory does not exist yet.
    await db.prepare('DROP TABLE IF EXISTS post_inventory').run();

    const row = makeMeasuredPost(900001, 'lazy-1', '2026-12-02T10:00:00.000Z', 1234, 56);
    await repo.upsertPostInventory(1, [row]);
    const loaded = await repo.listPostInventory(900001, { network: 'instagram' });
    expect(loaded).toHaveLength(1);
    expect(loaded[0].providerPostId).toBe('lazy-1');
    expect(loaded[0].reach).toBe(1234);
  });
});
