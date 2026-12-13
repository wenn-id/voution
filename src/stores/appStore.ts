import { defineStore } from 'pinia';
import { ref, computed } from 'vue';
import { ApiError, apiRequest, bumpAuthSessionEpoch } from '@/services/api';
import type {
  AppNotification,
  BrandConnection,
  BrandSummary,
  NetworkKey,
  UserStatus
} from '@/types/api';

const ACTIVE_BRAND_KEY = 'bm_active_blog_id';
const THEME_KEY = 'bm_theme';

export const useAppStore = defineStore('app', () => {
  const user = ref<UserStatus | null>(null);
  const brands = ref<BrandSummary[]>([]);
  const activeBlogId = ref<number>(
    Number(window.localStorage.getItem(ACTIVE_BRAND_KEY)) || 0
  );
  const connections = ref<BrandConnection[]>([]);
  const activeTrackingKey = ref<string>('');
  const notifications = ref<AppNotification[]>([]);
  const features = ref<Record<string, boolean>>({});
  const theme = ref<'light' | 'dark'>(
    window.localStorage.getItem(THEME_KEY) === 'dark' ? 'dark' : 'light'
  );
  const loading = ref(false);
  const bootstrapped = ref(false);
  const bootstrapStatus = ref<'idle' | 'authenticated' | 'unauthenticated' | 'error'>('idle');
  const splashComplete = ref<boolean>(
    typeof document === 'undefined' ||
      document.documentElement.getAttribute('data-voution-splash') !== 'active'
  );
  const error = ref<string | null>(null);

  function markSplashComplete(): void {
    splashComplete.value = true;
  }

  const isAuthenticated = computed(() => Boolean(user.value));

  const activeBrand = computed(
    () =>
      brands.value.find((b) => b.blogId === activeBlogId.value) ??
      brands.value[0] ??
      null
  );

  const unreadNotificationsCount = computed(
    () => notifications.value.filter((n) => !n.read).length
  );

  function applyTheme(next: 'light' | 'dark'): void {
    theme.value = next;
    document.documentElement.setAttribute('data-theme', next);
  }

  function applyPageTheme(defaultTheme: 'light' | 'dark'): void {
    const saved = window.localStorage.getItem(THEME_KEY);
    applyTheme(saved === 'light' || saved === 'dark' ? saved : defaultTheme);
  }

  function toggleTheme(): void {
    applyTheme(theme.value === 'light' ? 'dark' : 'light');
    window.localStorage.setItem(THEME_KEY, theme.value);
  }

  async function bootstrap(): Promise<boolean> {
    loading.value = true;
    error.value = null;
    applyTheme(theme.value);
    const bootController = new AbortController();
    try {
      const [status, featRes, notifRes] = await Promise.all([
        apiRequest<UserStatus>('/api/admin/userstatus', { signal: bootController.signal }),
        apiRequest<{ data: Record<string, boolean> }>('/api/v2/features/check-all', {
          signal: bootController.signal
        }),
        apiRequest<{ data: AppNotification[] }>('/api/v2/notifications', {
          signal: bootController.signal
        })
      ]);

      user.value = status;
      brands.value = status.brands;
      features.value = featRes.data;
      notifications.value = notifRes.data;

      if (!brands.value.some((b) => b.blogId === activeBlogId.value) && brands.value[0]) {
        activeBlogId.value = brands.value[0].blogId;
        window.localStorage.setItem(ACTIVE_BRAND_KEY, String(activeBlogId.value));
      }

      await refreshConnections();
      bumpAuthSessionEpoch();
      bootstrapped.value = true;
      bootstrapStatus.value = 'authenticated';
      return true;
    } catch (err) {
      bootController.abort();
      if (err instanceof ApiError && err.status === 401) {
        user.value = null;
        brands.value = [];
        connections.value = [];
        notifications.value = [];
        bootstrapped.value = true;
        bootstrapStatus.value = 'unauthenticated';
        return false;
      }
      error.value = err instanceof Error ? err.message : 'Failed to load workspace data.';
      bootstrapped.value = false;
      bootstrapStatus.value = 'error';
      return false;
    } finally {
      loading.value = false;
    }
  }

  async function ensureBootstrapped(): Promise<boolean> {
    if (bootstrapped.value && bootstrapStatus.value !== 'error') {
      return isAuthenticated.value;
    }
    return bootstrap();
  }

  function clearLocalSession(): void {
    bumpAuthSessionEpoch();
    user.value = null;
    brands.value = [];
    connections.value = [];
    notifications.value = [];
    activeBlogId.value = 0;
    bootstrapped.value = true;
    bootstrapStatus.value = 'unauthenticated';
    window.localStorage.removeItem(ACTIVE_BRAND_KEY);
  }

  async function logout(): Promise<{ ok: boolean; error?: string }> {
    error.value = '';
    try {
      await apiRequest('/api/v2/auth/logout', { method: 'POST' });
      clearLocalSession();
      return { ok: true };
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        clearLocalSession();
        return { ok: true };
      }
      const serverErr =
        err instanceof Error
          ? err.message
          : 'Could not reach the server to invalidate the session. Please try logging out again.';
      error.value = serverErr;
      return { ok: false, error: serverErr };
    }
  }

  async function refreshConnections(): Promise<void> {
    if (!activeBlogId.value) return;
    const res = await apiRequest<{ data: BrandConnection[]; trackingKey?: string }>(
      `/api/v2/settings/brands/connections?blogId=${activeBlogId.value}`
    );
    connections.value = res.data;
    activeTrackingKey.value = res.trackingKey || '';
  }

  async function setActiveBrand(blogId: number): Promise<void> {
    activeBlogId.value = blogId;
    window.localStorage.setItem(ACTIVE_BRAND_KEY, String(blogId));
    await refreshConnections();
  }

  async function createBrand(name: string): Promise<void> {
    const res = await apiRequest<{ data: { blogId: number } }>('/api/v2/brands', {
      method: 'POST',
      body: JSON.stringify({ name })
    });
    await bootstrap();
    await setActiveBrand(res.data.blogId);
  }

  async function toggleNetworkConnection(
    network: NetworkKey,
    handle?: string,
    connect?: boolean,
    accessToken?: string,
    accountId?: string
  ): Promise<{ detail?: string }> {
    const res = await apiRequest<{ data: BrandConnection; detail?: string }>(
      `/api/v2/settings/brands/connections/${network}/toggle`,
      {
        method: 'POST',
        body: JSON.stringify({
          blogId: activeBlogId.value,
          handle,
          connect,
          accessToken,
          accountId
        })
      }
    );
    await bootstrap();
    return { detail: res.detail };
  }

  async function markNotificationRead(id: string): Promise<void> {
    await apiRequest(`/api/v2/notifications/${id}/read`, { method: 'POST' });
    const item = notifications.value.find((n) => n.id === id);
    if (item) item.read = true;
  }

  return {
    user,
    isAuthenticated,
    bootstrapped,
    bootstrapStatus,
    brands,
    activeBlogId,
    activeBrand,
    activeTrackingKey,
    connections,
    notifications,
    unreadNotificationsCount,
    features,
    theme,
    loading,
    splashComplete,
    error,
    applyTheme,
    applyPageTheme,
    toggleTheme,
    markSplashComplete,
    bootstrap,
    ensureBootstrapped,
    clearLocalSession,
    logout,
    refreshConnections,
    setActiveBrand,
    createBrand,
    toggleNetworkConnection,
    markNotificationRead
  };
});
