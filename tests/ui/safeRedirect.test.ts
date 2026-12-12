// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { ApiError, apiRequest, setUnauthorizedHandler } from '@/services/api';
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

    vi.spyOn(globalThis, 'fetch').mockImplementationOnce(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        })
    );
    await expect(apiRequest('/api/slow', { timeoutMs: 25 })).rejects.toMatchObject({ status: 408 });
  });

  it('LOW-34: transient bootstrap failure stays retryable and logout surfaces server error', async () => {
    const store = useAppStore();
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('Network offline'));
    expect(await store.ensureBootstrapped()).toBe(false);
    expect(store.bootstrapStatus).toBe('error');
    expect(store.bootstrapped).toBe(false);

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'Service unavailable' }), { status: 503 })
    );
    const logoutRes = await store.logout();
    expect(logoutRes.ok).toBe(false);
    expect(logoutRes.error).toContain('Service unavailable');
    expect(store.isAuthenticated).toBe(false);
  });
});
