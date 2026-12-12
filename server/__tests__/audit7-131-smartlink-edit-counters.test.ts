import { describe, expect, it, vi } from 'vitest';
import { buildBrowserTestApp as buildApp } from './testBrowserApp.js';
import { MemoryPlatformRepository } from '../storage/memoryRepository.js';
import { extractCookie } from './sqliteD1Helper.js';

async function ctx(email: string) {
  const repo = new MemoryPlatformRepository();
  const app = await buildApp(repo);
  const res = await app.inject({
    method: 'POST',
    url: '/api/v2/auth/register',
    payload: { email, name: 'Audit Owner', password: 'Password123!' }
  });
  expect(res.statusCode).toBe(200);
  const cookie = extractCookie(res.headers['set-cookie']);
  const blogId = Number(res.json().primaryBlogId);
  const created = await app.inject({
    method: 'POST',
    url: '/api/v2/smart-links/links',
    headers: { cookie },
    payload: { blogId, title: 'Shop', slug: `shop-${blogId}-${Math.random().toString(36).slice(2, 8)}` }
  });
  expect(created.statusCode).toBe(200);
  const link = created.json().data;
  const put = (payload: Record<string, unknown>) =>
    app.inject({ method: 'PUT', url: `/api/v2/smart-links/links/${link.id}`, headers: { cookie }, payload });
  const get = async () =>
    (await app.inject({ method: 'GET', url: `/api/v2/smart-links/links/${link.id}`, headers: { cookie } })).json().data;
  const click = (buttonId: string) =>
    app.inject({ method: 'POST', url: `/api/v2/public/smart-links/${link.slug}/click`, payload: { buttonId } });
  return { app, repo, cookie, blogId, link, put, get, click };
}

const button = (id: string, patch: Record<string, unknown> = {}) => ({
  id,
  label: `Button ${id}`,
  url: 'https://example.com/',
  active: true,
  ...patch
});

describe('Analytics audit #18 (#131): a SmartLink edit cannot erase counted clicks', () => {
  it('keeps the 1 click counted after the editor opened when the stale editor saves a title change', async () => {
    const c = await ctx('a131-stale@example.com');
    await c.put({ buttons: [button('btn-a')] });

    // The editor opens here and caches the link at 0 clicks.
    const editorCopy = await c.get();
    expect(editorCopy.buttons[0].clicks).toBe(0);

    // A visitor clicks once; the API reports 1.
    const clicked = await c.click('btn-a');
    expect(clicked.json().clicks).toBe(1);

    // The still-open editor saves the whole cached link with a new title (clicks: 0 in the payload).
    const saved = await c.put({ ...editorCopy, title: 'Shop (renamed)' });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().data.title).toBe('Shop (renamed)');
    expect(saved.json().data.buttons[0].clicks).toBe(1);
    expect((await c.get()).buttons[0].clicks).toBe(1);

    // The SmartLink table agrees with the event that Web analytics counts.
    const events = await c.repo.listWebEventsSince(c.blogId, '2000-01-01T00:00:00.000Z');
    expect(events.filter((e) => e.eventType === 'smartlink_click')).toHaveLength(1);
  });

  it('ignores counters sent by the browser: they can neither be inflated nor reset', async () => {
    const c = await ctx('a131-inflate@example.com');
    await c.put({ buttons: [button('btn-a')] });
    await c.click('btn-a');
    await c.click('btn-a');

    const inflated = await c.put({ buttons: [button('btn-a', { clicks: 5000 })], views: 9999 });
    expect(inflated.json().data.buttons[0].clicks).toBe(2);
    expect(inflated.json().data.views).toBe(0);

    const reset = await c.put({ buttons: [button('btn-a', { clicks: 0, label: 'Renamed' })] });
    expect(reset.json().data.buttons[0]).toMatchObject({ id: 'btn-a', label: 'Renamed', clicks: 2 });
  });

  it('initializes only new button ids to zero, whatever the payload claims', async () => {
    const c = await ctx('a131-new@example.com');
    await c.put({ buttons: [button('btn-a')] });
    await c.click('btn-a');

    const saved = await c.put({ buttons: [button('btn-a'), button('btn-b', { clicks: 77 })] });
    const byId = Object.fromEntries(saved.json().data.buttons.map((b: { id: string; clicks: number }) => [b.id, b.clicks]));
    expect(byId).toEqual({ 'btn-a': 1, 'btn-b': 0 });
  });

  it('keeps the clicks of a retired button in the link total so it still matches the retained events', async () => {
    const c = await ctx('a131-retire@example.com');
    await c.put({ buttons: [button('btn-a'), button('btn-b')] });
    await c.click('btn-a');
    await c.click('btn-a');
    await c.click('btn-b');

    const saved = await c.put({ buttons: [button('btn-b')] });
    const link = saved.json().data;
    expect(link.buttons).toHaveLength(1);
    expect(link.buttons[0].clicks).toBe(1);
    expect(link.retiredClicks).toBe(2);

    const events = await c.repo.listWebEventsSince(c.blogId, '2000-01-01T00:00:00.000Z');
    const clickEvents = events.filter((e) => e.eventType === 'smartlink_click').length;
    expect(link.buttons.reduce((s: number, b: { clicks: number }) => s + b.clicks, 0) + link.retiredClicks).toBe(clickEvents);

    // Re-adding the same id later does not resurrect or double count the retired clicks.
    const readded = await c.put({ buttons: [button('btn-b'), button('btn-a', { clicks: 2 })] });
    const again = readded.json().data;
    expect(again.buttons.find((b: { id: string }) => b.id === 'btn-a').clicks).toBe(0);
    expect(again.retiredClicks).toBe(2);
  });

  it('rejects duplicate button ids instead of splitting one counter', async () => {
    const c = await ctx('a131-dupe@example.com');
    const res = await c.put({ buttons: [button('btn-a'), button('btn-a')] });
    expect(res.statusCode).toBe(400);
  });
});

it('ignores bots and records public metrics without saving the workspace (#205)', async () => {
  const c = await ctx('analytics@example.com');
  await c.put({ buttons: [button('shop')] });
  const save = vi.spyOn(c.repo, 'saveUser');
  const url = '/api/v2/public/smart-links/' + c.link.slug;
  const bot = await c.app.inject({ method: 'GET', url, headers: { 'user-agent': 'Googlebot/2.1' } });
  expect(bot.json().data.views).toBe(0);
  expect((await c.app.inject({ method: 'GET', url })).json().data.views).toBe(1);
  expect((await c.click('shop')).json().clicks).toBe(1);
  expect(save).not.toHaveBeenCalled();
  await c.app.close();
});

it('still rate limits automated bot user agents on public SmartLink endpoints', async () => {
  const c = await ctx('bot-rl@example.com');
  await c.put({ buttons: [button('shop')] });
  const url = '/api/v2/public/smart-links/' + c.link.slug;
  let lastStatus = 200;
  for (let i = 0; i < 61; i += 1) {
    const res = await c.app.inject({ method: 'GET', url, headers: { 'user-agent': 'Googlebot/2.1' } });
    lastStatus = res.statusCode;
    if (res.statusCode === 200) {
      expect(res.json().data.views).toBe(0);
    }
  }
  expect(lastStatus).toBe(429);
  await c.app.close();
});
