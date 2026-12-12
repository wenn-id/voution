// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { ApiError, apiRequest } from '@/services/api';
import { useAppStore } from '@/stores/appStore';
import router from '@/router';
import Consent from '@/views/OAuthConsentView.vue';
import Tasks from '@/views/app/TasksView.vue';

vi.mock('@/services/api', async (original) => ({
  ...await original<typeof import('@/services/api')>(), apiRequest: vi.fn()
}));
vi.mock('@/services/attribution', () => ({ trackAttributionEvent: vi.fn() }));

const request = vi.mocked(apiRequest);
let pinia: ReturnType<typeof createPinia>;
beforeEach(() => {
  pinia = createPinia();
  setActivePinia(pinia);
  request.mockReset();
  window.scrollTo = vi.fn();
});

describe('approval and access boundaries', () => {
  it('clears stale user state when bootstrap returns unauthorized', async () => {
    const store = useAppStore();
    store.$patch({ user: { userId: 3 }, brands: [{ blogId: 1 }] });
    request.mockRejectedValue(new ApiError('expired', 401));
    expect(await store.bootstrap()).toBe(false);
    expect(store.isAuthenticated).toBe(false);
    expect(store.brands).toEqual([]);
  });

  it('preserves the private task URL across login', async () => {
    request.mockRejectedValue(new ApiError('expired', 401));
    await router.push('/my-tasks?blogId=22');
    expect(router.currentRoute.value.path).toBe('/login');
    expect(router.currentRoute.value.query.next).toBe('/my-tasks?blogId=22');
  });

  it('does not load consent grants for a signed-out visitor', async () => {
    useAppStore().bootstrapped = true;
    const wrapper = mount(Consent, { global: { plugins: [pinia, router],
      stubs: { BrandHeaderPublic: true, BrandFooterPublic: true } } });
    await flushPromises();
    expect(wrapper.text()).toContain('Sign in to continue');
    expect(request).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it.each([true, false])('only enables approval for current tasks (stale=%s)', async stale => {
    request.mockResolvedValue({ data: [{ id: 'task', status: 'PENDING', stale,
      scheduledAt: '2026-12-15T10:00:00Z', text: 'Review this', network: 'twitter' }] });
    const wrapper = mount(Tasks, { global: { plugins: [pinia, router],
      stubs: { AppShell: { template: '<div><slot /></div>' }, NetworkBadge: true } } });
    await flushPromises();
    const approve = wrapper.findAll('button').find(button => button.text() === 'Approve');
    expect(approve?.element.disabled).toBe(stale);
    wrapper.unmount();
  });
});
