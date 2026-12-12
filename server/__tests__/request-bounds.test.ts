import { expect, it } from 'vitest';
import { requestLimit, validWorkspaceBody } from '../security/requestBounds.js';
import { REPOS } from './audit7Batch7Harness.js';

it('keeps binary upload limits separate from workspace fields', () => {
  expect(requestLimit('/api/v2/planner/posts')).toBe(1024 ** 2);
  expect(requestLimit('/api/v2/media/upload')).toBe(15 * 1024 ** 2);
  for (const payload of [{ networks: ['unknown'] }, { text: 12 }, { media: [null] },
    { networks: Array(33).fill('twitter') }, { notes: 'a'.repeat(8001) }, { networkOverrides: { twitter: [] } }]) {
    expect(validWorkspaceBody('/api/v2/planner/posts', payload)).toBe(false);
  }
  expect(validWorkspaceBody('/api/v2/inbox/threads/:id/status', { status: 'INVALID' })).toBe(false);
});

for (const [name, makeRepo] of REPOS) {
  it('counts simultaneous multipart reservations against each user quota ' + name, async () => {
    const repo = makeRepo();
    const reserve = (id: string, userId = 1) => repo.reserveMediaBytes(id, userId, 1024 ** 3, Date.now() + 60000);
    for (let i = 0; i < 5; i++) expect(await reserve(String(i))).toBe(true);
    expect(await reserve('overflow')).toBe(false);
    expect(await reserve('other', 2)).toBe(true);
  });
}
