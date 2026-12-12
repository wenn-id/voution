import { expect, it, vi } from 'vitest';
import { REPOS, createBrandHarness } from './audit7Batch7Harness.js';
import { D1PlatformRepository } from '../storage/d1Repository.js';
import { createSqliteD1Adapter } from './sqliteD1Helper.js';

for (const [name, make] of REPOS) {
  it('isolates same-ID schedules and their claims in ' + name, async () => {
    const repo = make();
    const a = await createBrandHarness('tenant1@example.test', repo);
    const b = await createBrandHarness('tenant2@example.test', repo);
    for (const owner of [a, b]) {
      await owner.mutate(ws => ws.plannerPosts.push({
        id: 'same', blogId: owner.blogId, text: 'Test', status: 'SCHEDULED', networks: ['twitter'],
        scheduledAt: new Date().toISOString(), firstComment: '', media: [], notes: ''
      }));
    }
    expect(await repo.claimScheduledPost('same')).toBeNull();
    const tokenA = await repo.claimScheduledPost('same', 120, a.userId);
    const tokenB = await repo.claimScheduledPost('same', 120, b.userId);
    expect(tokenA).toBeTruthy();
    expect(tokenB).toBeTruthy();
    await repo.finalizeScheduledPost('same', tokenA!, 'FAILED');
    expect(await repo.renewPublishClaim('same', tokenB!)).toBe(true);
    await a.app.close();
    await b.app.close();
  });
}

it('skips large collections on ordinary reads and rejects oversized inline saves before writing', async () => {
  const { db } = createSqliteD1Adapter();
  const repo = new D1PlatformRepository(db);
  const h = await createBrandHarness('bounded@example.test', repo);
  const load = vi.spyOn(repo, 'getUserById');
  await h.app.inject({ method: 'GET', url: '/api/v2/notifications', headers: { cookie: h.cookie } });
  expect(load).toHaveBeenCalledWith(h.userId, expect.objectContaining({ chunks: 'none' }));
  const row = (await repo.getUserById(h.userId))!;
  const batch = vi.spyOn(db, 'batch');
  row.workspace.brands[0].name = '界'.repeat(650000);
  await expect(repo.saveUser(row)).rejects.toThrow('inline storage limit');
  expect(batch).not.toHaveBeenCalled();
  await h.app.close();
});
