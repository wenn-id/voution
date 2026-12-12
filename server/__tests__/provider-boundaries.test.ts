import { afterEach, it, expect, vi } from 'vitest';
import { blueskyExpiry, ensureFreshOAuthCredential } from '../services/socialTransport.js';
import { MemoryPlatformRepository } from '../storage/memoryRepository.js';
import { verifyLiveWebsiteTracker } from '../services/socialSync.js';
import * as transport from '../security/publicHttps.js';
import { buildBrowserTestApp as buildApp } from './testBrowserApp.js';
import { extractCookie } from './sqliteD1Helper.js';

afterEach(() => vi.restoreAllMocks());

it('rejects oversized website verification responses (#201)', async () => {
  vi.spyOn(transport, 'requestPublicHttps').mockResolvedValue(new Response(new Uint8Array(524289)));
  const result = await verifyLiveWebsiteTracker({ rawUrl: 'https://brand.example', trackingKey: 'test' });
  expect(result.reachable).toBe(false);
});

it('refreshes legacy Bluesky sessions and schedules the rotated token by JWT expiry (#225)', async () => {
  const repo = new MemoryPlatformRepository();
  const exp = Math.floor(Date.now() / 1000) + 1800;
  const unpadded = btoa(JSON.stringify({ exp })).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const accessJwt = 'hdr.' + unpadded + '.sig';
  const request = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ accessJwt, refreshJwt: 'rotated' }));
  const cred = {
    blogId: 1, userId: 1, network: 'bluesky' as const, accessToken: 'old', refreshToken: 'refresh',
    expiresAt: null, accountId: 'a', accountHandle: 'a', updatedAt: new Date().toISOString()
  };
  await repo.saveOAuthCredential(cred);
  const fresh = await ensureFreshOAuthCredential({ repo, cred });
  expect(fresh.expiresAt).toBe(new Date(exp * 1000).toISOString());
  expect((await repo.getOAuthCredential(1, 'bluesky'))?.refreshToken).toBe('rotated');
  await ensureFreshOAuthCredential({ repo, cred: fresh });
  expect(request).toHaveBeenCalledTimes(1);
});

it('blueskyExpiry rejects non-positive exp claims and handles unpadded base64url payloads', () => {
  const before = Date.now();
  const zeroJwt = 'hdr.' + btoa(JSON.stringify({ exp: 0 })).replace(/=+$/, '') + '.sig';
  const parsedMs = Date.parse(blueskyExpiry(zeroJwt));
  expect(parsedMs).toBeGreaterThanOrEqual(before + 3500_000);
});

it('backoffice AI provider models and test reject 302 redirects using Workers-safe redirect: manual', async () => {
  const repo = new MemoryPlatformRepository();
  const app = await buildApp(repo);
  const reg = await app.inject({
    method: 'POST',
    url: '/api/v2/auth/register',
    payload: { email: 'admin-ai@example.com', name: 'Admin', password: 'StrongPassword123!' }
  });
  expect(reg.statusCode).toBe(200);
  const cookie = extractCookie(reg.headers['set-cookie']);
  const user = (await repo.getUserByEmail('admin-ai@example.com'))!;
  user.role = 'ADMIN';
  user.workspace.user.role = 'ADMIN';
  user.emailVerified = true;
  await repo.saveUser(user);

  const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
    new Response(null, { status: 302, headers: { Location: 'https://evil.example/steal' } })
  );

  const modelsRes = await app.inject({
    method: 'POST',
    url: '/api/v2/backoffice/ai-provider/models',
    headers: { cookie },
    payload: { provider: 'openai_compatible', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-test-123' }
  });
  expect(modelsRes.statusCode).toBe(502);

  const testRes = await app.inject({
    method: 'POST',
    url: '/api/v2/backoffice/ai-provider/test',
    headers: { cookie },
    payload: { provider: 'openai_compatible', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-test-123' }
  });
  expect(testRes.statusCode).toBe(502);

  expect(fetchSpy).toHaveBeenCalledTimes(2);
  for (const [, init] of fetchSpy.mock.calls) {
    expect((init as RequestInit | undefined)?.redirect).toBe('manual');
  }
  await app.close();
});
