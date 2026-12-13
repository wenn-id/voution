import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildBrowserTestApp as buildApp } from './testBrowserApp.js';
import { countPublicationsInRange, recordPublishedDeliveries } from '../services/postInventory.js';
import { MemoryPlatformRepository } from '../storage/memoryRepository.js';
import type { PlannerPost, PostDeliveryResult } from '../types.js';
import { createSyncHarness, setToday, type FixtureHandler } from './auditSyncHarness.js';
import { extractCookie } from './sqliteD1Helper.js';

type Harness = Awaited<ReturnType<typeof createSyncHarness>>;

/**
 * Issue #137: "Published Posts" counted live planner records only. A post published natively on a
 * connected Instagram account (empty planner) reported 0, and moving a published planner item to
 * trash changed the published total of a past period.
 */
describe('audit #137: published posts are counted from receipts and the dated provider inventory', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const ig = (media: unknown[]): FixtureHandler => (url) => {
    if (url.includes('fields=followers_count,username')) return { followers_count: 1000, username: 'ig' };
    if (url.includes('/media?fields=')) return { data: media };
    if (url.includes('/insights?')) return new Response('{}', { status: 400 });
    return undefined;
  };

  async function report(h: Harness) {
    const rep = await h.app.inject({
      method: 'POST',
      url: '/api/v2/reports/generate',
      headers: { cookie: h.cookie },
      payload: { blogId: h.blogId, format: 'PDF', title: 'Publications', dateFrom: '2026-11-04', dateTo: '2026-12-03' }
    });
    expect(rep.statusCode).toBe(200);
    return rep.json().data as {
      id: string;
      summaryMetrics: { postsPublished: number };
      publications: {
        posts: number;
        plannerPosts: number;
        plannerDeliveries: number;
        importedPosts: number;
        channelPublications: number;
        incompleteChannels: Array<{ network: string; coveredFrom: string | null }>;
      };
    };
  }

  const plannerPost = (h: Harness, id: string, networks: PlannerPost['networks'], receipts: PostDeliveryResult[]): PlannerPost => ({
    id,
    blogId: h.blogId,
    scheduledAt: '2026-12-01T09:00',
    text: 'Launch day',
    firstComment: '',
    media: [],
    networks,
    status: 'PUBLISHED',
    notes: '',
    deliveryResults: receipts
  });

  async function addPublishedPlannerPost(h: Harness, post: PlannerPost) {
    const user = (await h.repo.getUserById(h.userId))!;
    const brand = user.workspace.brands.find((b) => b.blogId === h.blogId)!;
    for (const net of post.networks) brand.connections[net].connected = true;
    user.workspace.plannerPosts.push(post);
    recordPublishedDeliveries(user.workspace, {
      blogId: post.blogId,
      plannerPostId: post.id,
      rowIdStem: `tp-${post.id}`,
      text: post.text,
      media: post.media,
      deliveries: post.deliveryResults ?? [],
      fallbackIso: '2026-12-01T02:00:00.000Z'
    });
    await h.repo.saveUser(user);
  }

  it('a native Instagram post with an empty planner is 1 published post, not 0', async () => {
    setToday('2026-12-03T10:00:00.000Z');
    const h = await createSyncHarness('a137-native@beeloft.id', 'instagram');
    await h.sync(ig([{ id: 'native1', caption: 'Posted in the app', timestamp: '2026-12-01T05:00:00+0000', like_count: 3, comments_count: 0 }]));
    expect((await h.workspace()).plannerPosts).toHaveLength(0);

    const rep = await report(h);
    expect(rep.summaryMetrics.postsPublished).toBe(1);
    expect(rep.publications).toMatchObject({ posts: 1, plannerPosts: 0, plannerDeliveries: 0, importedPosts: 1, channelPublications: 1 });
    expect(rep.publications.incompleteChannels).toEqual([]);

    const pdf = await h.app.inject({ method: 'GET', url: `/api/v2/reports/${rep.id}/download`, headers: { cookie: h.cookie } });
    const text = pdf.rawPayload.toString('latin1');
    expect(text).toContain('0 planner posts');
    expect(text).toContain('1 published directly on connected channels');
    await h.app.close();
  });

  it('moving a published planner item to trash keeps the published count at 1', async () => {
    setToday('2026-12-03T10:00:00.000Z');
    const h = await createSyncHarness('a137-trash@beeloft.id', 'instagram');
    await addPublishedPlannerPost(
      h,
      plannerPost(h, 'pl-trash', ['instagram'], [
        { network: 'instagram', status: 'PUBLISHED', attemptedAt: '2026-12-01T02:00:00.000Z', providerPostId: '1790077' }
      ])
    );
    expect((await report(h)).summaryMetrics.postsPublished).toBe(1);

    const del = await h.app.inject({ method: 'DELETE', url: '/api/v2/planner/posts/pl-trash', headers: { cookie: h.cookie } });
    expect(del.statusCode).toBe(200);
    const ws = await h.workspace();
    expect(ws.plannerPosts).toHaveLength(0);
    expect(ws.deletedPosts.map((p) => p.id)).toEqual(['pl-trash']);

    const after = await report(h);
    expect(after.summaryMetrics.postsPublished).toBe(1);
    expect(after.publications).toMatchObject({ plannerPosts: 1, plannerDeliveries: 1, importedPosts: 0 });

    // the provider later lists the same post: still one publication, not two
    await h.sync(ig([{ id: '1790077', caption: 'Launch day', timestamp: '2026-12-01T02:00:03+0000', like_count: 9, comments_count: 1 }]));
    const merged = await report(h);
    expect(merged.summaryMetrics.postsPublished).toBe(1);
    expect(merged.publications).toMatchObject({ plannerPosts: 1, importedPosts: 0, channelPublications: 1 });
    await h.app.close();
  });

  it('one planner post delivered to two channels is 1 post and 2 channel deliveries; a native post adds 1', async () => {
    setToday('2026-12-03T10:00:00.000Z');
    const h = await createSyncHarness('a137-multi@beeloft.id', 'instagram');
    await addPublishedPlannerPost(
      h,
      plannerPost(h, 'pl-multi', ['instagram', 'facebook'], [
        { network: 'instagram', status: 'PUBLISHED', attemptedAt: '2026-12-01T02:00:00.000Z', providerPostId: 'ig-900' },
        { network: 'facebook', status: 'PUBLISHED', attemptedAt: '2026-12-01T02:00:01.000Z', providerPostId: 'fb-900' },
        { network: 'twitter', status: 'FAILED', attemptedAt: '2026-12-01T02:00:02.000Z' }
      ])
    );
    await h.sync(
      ig([
        { id: 'ig-900', caption: 'Launch day', timestamp: '2026-12-01T02:00:03+0000', like_count: 1, comments_count: 0 },
        { id: 'ig-native', caption: 'Story repost', timestamp: '2026-12-02T08:00:00+0000', like_count: 1, comments_count: 0 }
      ])
    );
    const rep = await report(h);
    expect(rep.publications).toMatchObject({
      posts: 2,
      plannerPosts: 1,
      plannerDeliveries: 2,
      importedPosts: 1,
      channelPublications: 3
    });
    expect(rep.summaryMetrics.postsPublished).toBe(2);
    const pdf = await h.app.inject({ method: 'GET', url: `/api/v2/reports/${rep.id}/download`, headers: { cookie: h.cookie } });
    expect(pdf.rawPayload.toString('latin1')).toContain('1 planner post \\(2 channel deliveries, trash included\\) + 1 published directly');
    await h.app.close();
  });

  it('memory storage: a trashed planner post still counts, and a trashed record plus its revision copy count once', async () => {
    setToday('2026-12-03T10:00:00.000Z');
    const repo = new MemoryPlatformRepository();
    const app = await buildApp(repo);
    const reg = await app.inject({
      method: 'POST',
      url: '/api/v2/auth/register',
      payload: { email: 'a137-mem@beeloft.id', name: 'Audit Owner', password: 'Password123!' }
    });
    expect(reg.statusCode).toBe(200);
    const cookie = extractCookie(reg.headers['set-cookie']);
    const blogId = Number(reg.json().primaryBlogId);
    const userId = Number((await app.inject({ method: 'GET', url: '/api/admin/userstatus', headers: { cookie } })).json().userId);
    const receipt: PostDeliveryResult = {
      network: 'instagram',
      status: 'PUBLISHED',
      attemptedAt: '2026-12-01T02:00:00.000Z',
      providerPostId: 'ig-55'
    };
    const base = {
      blogId,
      scheduledAt: '2026-12-01T09:00',
      text: 't',
      firstComment: '',
      media: [],
      networks: ['instagram' as const],
      status: 'PUBLISHED' as const,
      notes: ''
    };
    const user = (await repo.getUserById(userId))!;
    user.workspace.plannerPosts.push({ ...base, id: 'p1', deliveryResults: [receipt] });
    await repo.saveUser(user);
    const generate = async () =>
      (
        await app.inject({
          method: 'POST',
          url: '/api/v2/reports/generate',
          headers: { cookie },
          payload: { blogId, format: 'PDF', title: 'Mem', dateFrom: '2026-12-01', dateTo: '2026-12-01' }
        })
      ).json().data.summaryMetrics.postsPublished as number;
    expect(await generate()).toBe(1);
    expect((await app.inject({ method: 'DELETE', url: '/api/v2/planner/posts/p1', headers: { cookie } })).statusCode).toBe(200);
    expect(await generate()).toBe(1);

    // the same accepted receipt recorded on the trashed post and on its revision copy is one delivery
    const fresh = (await repo.getUserById(userId))!;
    fresh.workspace.plannerPosts.push({ ...base, id: 'p1-rev-abc', deliveryResults: [receipt] });
    expect(countPublicationsInRange(fresh.workspace, blogId, '2026-12-01', '2026-12-01', 'UTC')).toEqual({
      publications: 1,
      plannerPosts: 1,
      plannerDeliveries: 1,
      importedOnly: 0
    });
    fresh.workspace.plannerPosts.push({
      ...base, id: 'p2', deliveryResults: [{ ...receipt, providerPostId: 'ig-56' }]
    });
    expect(countPublicationsInRange(fresh.workspace, blogId, '2026-12-01', '2026-12-01', 'UTC')).toEqual({
      publications: 2, plannerPosts: 2, plannerDeliveries: 2, importedOnly: 0
    });
    expect(countPublicationsInRange(fresh.workspace, blogId, '2026-11-01', '2026-11-30', 'UTC').publications).toBe(0);
    await app.close();
  });
});
