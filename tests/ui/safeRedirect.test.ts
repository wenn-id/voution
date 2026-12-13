// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { ApiError, apiRequest, bumpAuthSessionEpoch, setUnauthorizedHandler } from '@/services/api';
import { useAppStore } from '@/stores/appStore';
import { mapOAuthErrorMessage, sanitizeNextPath } from '@/utils/safeRedirect';

beforeEach(() => {
  setActivePinia(createPinia());
  setUnauthorizedHandler(null);
});

afterEach(() => {
  setUnauthorizedHandler(null);
  vi.restoreAllMocks();
});

describe('Frontend audit hardening (LOW-34, LOW-35, LOW-36)', () => {
  it('LOW-35: sanitizes next redirect paths and maps unknown oauthError text to a fixed string', () => {
    expect(sanitizeNextPath('/planner/calendar?blogId=1')).toBe('/planner/calendar?blogId=1');
    const longConsentPath = `/oauth/consent?client_id=c1&state=${'s'.repeat(512)}&scope=mcp:brands:read`;
    expect(sanitizeNextPath(longConsentPath)).toBe(longConsentPath);
    expect(sanitizeNextPath('//evil.example/phish')).toBe('');
    expect(sanitizeNextPath('/\\evil.example')).toBe('');
    expect(sanitizeNextPath('https://evil.example')).toBe('');
    expect(sanitizeNextPath('/ok\r\nInjected: 1')).toBe('');

    expect(mapOAuthErrorMessage('access_denied')).toBe('Social sign-in was cancelled or denied.');
    expect(mapOAuthErrorMessage('Call +1-555-SCAM to unlock your account')).toBe(
      'Social sign-in could not be completed. Please try again or sign in with email and password.'
    );
  });

  it('LOW-36: apiRequest rejects non-JSON 200 payloads, invokes 401 handler, and enforces timeout', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('<html>Gateway Error</html>', { status: 200, headers: { 'Content-Type': 'text/html' } })
    );
    await expect(apiRequest('/api/test')).rejects.toThrow(/unexpected non-JSON/i);

    const onUnauth = vi.fn();
    setUnauthorizedHandler(onUnauth);
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'Session expired' }), { status: 401 })
    );
    await expect(apiRequest('/api/v2/brands')).rejects.toBeInstanceOf(ApiError);
    expect(onUnauth).toHaveBeenCalledWith('/api/v2/brands', expect.any(ApiError));

    // A late 401 from a request started before a newer login session epoch must NOT trigger unauthorizedHandler
    onUnauth.mockClear();
    vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async () => {
      bumpAuthSessionEpoch();
      return new Response(JSON.stringify({ error: 'Stale 401' }), { status: 401 });
    });
    await expect(apiRequest('/api/v2/notifications')).rejects.toBeInstanceOf(ApiError);
    expect(onUnauth).not.toHaveBeenCalled();

    vi.spyOn(globalThis, 'fetch').mockImplementationOnce(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        })
    );
    await expect(apiRequest('/api/slow', { timeoutMs: 25 })).rejects.toMatchObject({ status: 408 });

    // Timeout remains active through response body reading
    vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async (_input, init) => {
      const fakeResponse = {
        ok: true,
        status: 200,
        text: () =>
          new Promise<string>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () =>
              reject(new DOMException('Aborted', 'AbortError'))
            );
          })
      } as unknown as Response;
      return fakeResponse;
    });
    await expect(apiRequest('/api/slow-body', { timeoutMs: 25 })).rejects.toMatchObject({ status: 408 });
  });

  it('LOW-34: transient bootstrap failure stays retryable and failed logout preserves local session until server confirms or returns 401', async () => {
    const store = useAppStore();
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('Network offline'));
    expect(await store.ensureBootstrapped()).toBe(false);
    expect(store.bootstrapStatus).toBe('error');
    expect(store.bootstrapped).toBe(false);

    // Bootstrap an authenticated session first
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    fetchSpy
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            userId: 42,
            email: 'owner@voution.test',
            name: 'Owner',
            plan: 'STARTER',
            status: 'ACTIVE',
            role: 'USER',
            emailVerified: true,
            validUntil: '2099-01-01T00:00:00.000Z',
            brandLimit: 2,
            features: {},
            authorities: ['ROLE_USER'],
            brands: [{ blogId: 10, name: 'Main Brand' }]
          }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: {} }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [], trackingKey: 'tk_1' }), { status: 200 }));
    expect(await store.bootstrap()).toBe(true);
    expect(store.isAuthenticated).toBe(true);

    // 503 logout failure surfaces error and preserves local authenticated state for retry
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'Service unavailable' }), { status: 503 })
    );
    const failedLogout = await store.logout();
    expect(failedLogout.ok).toBe(false);
    expect(failedLogout.error).toContain('Service unavailable');
    expect(store.isAuthenticated).toBe(true);

    // 401 logout means session is already invalid on server, so local state clears cleanly
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 })
    );
    const expiredLogout = await store.logout();
    expect(expiredLogout.ok).toBe(true);
    expect(store.isAuthenticated).toBe(false);
  });
});
