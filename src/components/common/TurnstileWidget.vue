<template>
  <div v-if="enabled" class="bm-turnstile-wrap">
    <div ref="containerRef" class="bm-turnstile-slot"></div>
    <p v-if="loadError" class="bm-turnstile-err" role="alert">{{ loadError }}</p>
  </div>
</template>

<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { fetchPublicAuthConfig } from '@/services/authConfig';

interface TurnstileRenderOptions {
  sitekey: string;
  action?: string;
  theme?: 'light' | 'dark' | 'auto';
  callback?: (token: string) => void;
  'expired-callback'?: () => void;
  'error-callback'?: () => void;
}

interface TurnstileGlobal {
  render(container: HTMLElement, options: TurnstileRenderOptions): string;
  reset(widgetId?: string): void;
  remove(widgetId?: string): void;
}

declare global {
  interface Window {
    turnstile?: TurnstileGlobal;
  }
}

const SCRIPT_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

let cachedScriptPromise: Promise<TurnstileGlobal> | null = null;

async function resolveSiteKey(): Promise<string | null> {
  const cfg = await fetchPublicAuthConfig();
  return cfg.turnstileSiteKey;
}

function loadTurnstileApi(): Promise<TurnstileGlobal> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (cachedScriptPromise) return cachedScriptPromise;

  cachedScriptPromise = new Promise<TurnstileGlobal>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(`script[src="${SCRIPT_SRC}"]`);
    const finish = () => {
      if (window.turnstile) {
        resolve(window.turnstile);
      } else {
        cachedScriptPromise = null;
        reject(new Error('Cloudflare Turnstile API unavailable.'));
      }
    };
    const fail = () => {
      cachedScriptPromise = null;
      reject(new Error('Unable to load Cloudflare Turnstile script.'));
    };

    if (existing) {
      if (window.turnstile) {
        resolve(window.turnstile);
        return;
      }
      existing.addEventListener('load', finish, { once: true });
      existing.addEventListener('error', fail, { once: true });
      return;
    }

    const script = document.createElement('script');
    script.src = SCRIPT_SRC;
    script.async = true;
    script.defer = true;
    script.addEventListener('load', finish, { once: true });
    script.addEventListener('error', fail, { once: true });
    document.head.appendChild(script);
  });

  return cachedScriptPromise;
}

const props = defineProps<{
  modelValue: string;
  action: 'signup' | 'login' | 'forgot_password' | 'accept_invite';
}>();

const emit = defineEmits<{
  (e: 'update:modelValue', value: string): void;
}>();

const containerRef = ref<HTMLElement | null>(null);
const enabled = ref(false);
const loadError = ref('');
const widgetId = ref<string | null>(null);
let unmounted = false;

function reset(): void {
  emit('update:modelValue', '');
  if (widgetId.value && window.turnstile) {
    try {
      window.turnstile.reset(widgetId.value);
    } catch {
      // ignore reset errors if widget is mid-teardown
    }
  }
}

onMounted(async () => {
  const siteKey = await resolveSiteKey();
  if (unmounted || !siteKey) return;

  enabled.value = true;
  await nextTick();
  if (unmounted || !containerRef.value) return;

  try {
    const api = await loadTurnstileApi();
    if (unmounted || !containerRef.value) return;
    widgetId.value = api.render(containerRef.value, {
      sitekey: siteKey,
      action: props.action,
      theme: 'auto',
      callback: (token: string) => {
        loadError.value = '';
        emit('update:modelValue', token);
      },
      'expired-callback': () => {
        emit('update:modelValue', '');
      },
      'error-callback': () => {
        emit('update:modelValue', '');
        loadError.value = 'Verification challenge failed to load. Please refresh the page.';
      }
    });
  } catch {
    loadError.value = 'Unable to load human verification challenge. Please refresh and try again.';
  }
});

onBeforeUnmount(() => {
  unmounted = true;
  if (widgetId.value && window.turnstile) {
    try {
      window.turnstile.remove(widgetId.value);
    } catch {
      // ignore teardown errors
    }
  }
  widgetId.value = null;
});

defineExpose({ reset, enabled });
</script>

<style scoped>
.bm-turnstile-wrap {
  margin: 4px 0 2px;
}
.bm-turnstile-slot {
  min-height: 65px;
}
.bm-turnstile-err {
  margin: 6px 0 0;
  font-size: 12px;
  color: var(--bm-danger, #dc2626);
}
</style>
