import { expect, it, vi } from 'vitest';
import { D1PlatformRepository } from '../storage/d1Repository.js';
import type { R2BucketLike } from '../types.js';
import { createBrandHarness } from './audit7Batch7Harness.js';
import { createSqliteD1Adapter } from './sqliteD1Helper.js';

async function setup() {
  const { db, sqlite } = createSqliteD1Adapter();
  const repo = new D1PlatformRepository(db);
  const h = await createBrandHarness('erase@example.test', repo);
  const other = await createBrandHarness('keep@example.test', repo);
  for (const { userId, blogId } of [h, other]) {
    sqlite.prepare("INSERT INTO web_event_facts VALUES (?, 'today', 1, 1, 1, 'now')").run(blogId);
    sqlite.prepare("INSERT INTO oauth_credentials (user_id, blog_id, network, access_token, updated_at) VALUES (?, ?, 'test', 'token', 'now')")
      .run(userId, blogId);
    await repo.saveMediaAsset({
      id: 'med_' + blogId, userId, blogId, r2Key: 'brands/' + blogId + '/test',
      mimeType: 'image/jpeg', sizeBytes: 1, filename: 'test', dataBase64: null, createdAt: new Date().toISOString()
    });
  }
  const remaining = (table: string) => sqlite.prepare('SELECT blog_id FROM ' + table).all();
  await h.app.close();
  await other.app.close();
  return { h, db, repo, other, sqlite, remaining };
}

it('erases only a soft-deleted owned brand and retries external deletion after restart', async () => {
  const { h, db, repo, other, remaining } = await setup();
  await expect(repo.deleteBrand(h.userId, h.blogId)).rejects.toThrow('deleted brand');
  await h.mutate((ws, brand) => {
    brand.deleted = true;
    ws.metricsSeries[String(brand.blogId)] = {};
    ws.plannerPosts.push({ id: 'scheduled', blogId: brand.blogId, status: 'SCHEDULED',
      text: 'private', networks: ['twitter'], scheduledAt: new Date().toISOString(),
      firstComment: '', media: [], notes: '' });
  });
  await expect(repo.deleteBrand(other.userId, h.blogId)).rejects.toThrow('deleted brand');
  const remove = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined);
  const env = { MEDIA_BUCKET: { delete: remove } as unknown as R2BucketLike };
  expect(await repo.deleteBrand(h.userId, h.blogId, env)).toBe(1);
  for (const table of ['brands_index', 'web_event_facts', 'oauth_credentials', 'media_assets']) {
    expect(remaining(table)).toEqual([{ blog_id: other.blogId }]);
  }
  const ws = (await repo.getUserById(h.userId))!.workspace;
  expect(ws.brands.some(b => b.blogId === h.blogId)).toBe(false);
  expect(ws.metricsSeries[String(h.blogId)]).toBeUndefined();
  expect(ws.plannerPosts).toHaveLength(0);
  expect(remaining('scheduled_posts')).toHaveLength(0);
  expect(await new D1PlatformRepository(db).drainMediaErasure(env)).toBe(0);
  expect(remove.mock.calls).toEqual(Array(2).fill(['brands/' + h.blogId + '/test']));
});

it('rolls back the entire account deletion and queue on failure, then deletes only the owner', async () => {
  const { h, repo, other, sqlite, remaining } = await setup();
  sqlite.exec("CREATE TRIGGER block BEFORE DELETE ON users BEGIN SELECT RAISE(ABORT, 'blocked'); END");
  await expect(repo.deleteUser(h.userId)).rejects.toThrow('blocked');
  expect(remaining('media_assets')).toHaveLength(2);
  expect(await repo.drainMediaErasure()).toBe(0);
  sqlite.exec('DROP TRIGGER block');
  expect(await repo.deleteUser(h.userId)).toBe(1);
  expect(await repo.getUserById(h.userId)).toBeNull();
  expect(await repo.getUserById(other.userId)).toBeTruthy();
  for (const table of ['brands_index', 'web_event_facts', 'oauth_credentials', 'media_assets']) {
    expect(remaining(table)).toEqual([{ blog_id: other.blogId }]);
  }
  expect(sqlite.prepare('SELECT user_id FROM sessions WHERE user_id = ?').all(h.userId)).toEqual([]);
});

it('keeps VPS work until the daemon confirms deletion', async () => {
  const { h, repo, sqlite } = await setup();
  sqlite.prepare("UPDATE media_assets SET r2_key = 'vps:' || id || '.jpg' WHERE user_id = ?").run(h.userId);
  const env = { MEDIA_SERVER_URL: 'https://media.example.test', MEDIA_SERVER_SECRET: 'x'.repeat(32) };
  const request = vi.spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(Response.json({ ok: true }));
  try {
    expect(await repo.deleteUser(h.userId, env)).toBe(1);
    expect(await repo.drainMediaErasure(env)).toBe(0);
    expect(request).toHaveBeenCalledWith(env.MEDIA_SERVER_URL + '/internal/objects/med_' + h.blogId,
      expect.objectContaining({ method: 'DELETE', redirect: 'error' }));
  } finally {
    request.mockRestore();
  }
});
