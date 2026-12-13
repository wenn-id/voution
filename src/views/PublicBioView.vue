<template>
  <div class="bm-bio-page" :style="{ backgroundColor: smartLink?.theme.backgroundColor || '#ffffff' }">
    <main class="bm-bio-container">
      <BmStateView
        v-if="loading"
        kind="loading"
        title="Loading SmartLink"
        description="Fetching public bio profile and link buttons."
      />

      <BmStateView
        v-else-if="errorMsg || !smartLink"
        kind="error"
        title="SmartLink not found"
        :description="errorMsg || 'This bio URL does not map to a published Voution SmartLink.'"
        action-label="Back to Voution"
        @action="router.push('/')"
      />

      <SmartLinkBio v-else :link="smartLink" class="bm-bio-card" @link-click="recordButtonClick" />
    </main>
  </div>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import SmartLinkBio from '@/components/common/SmartLinkBio.vue';
import BmStateView from '@/components/common/designSystem/atoms/BmStateView.vue';
import { apiRequest } from '@/services/api';
import { getOrCreateVisitorId } from '@/services/attribution';
import type { SmartLink, SmartLinkButton } from '@/types/api';

const route = useRoute();
const router = useRouter();

const loading = ref(true);
const errorMsg = ref('');
const smartLink = ref<SmartLink | null>(null);

function navigationReferrer(): string | null {
  const raw = document.referrer || '';
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    // Origin and path only: query strings and fragments of the referring page are never sent.
    return `${parsed.origin}${parsed.pathname}`.slice(0, 240);
  } catch {
    return null;
  }
}

/** Identity and landing attribution of this visit, shared by the view and every click on it. */
const visit = ref<{
  visitorId: string | null;
  sessionId: string | null;
  utmSource: string | null;
  utmMedium: string | null;
  referrer: string | null;
}>({ visitorId: null, sessionId: null, utmSource: null, utmMedium: null, referrer: null });

async function fetchBio(): Promise<void> {
  loading.value = true;
  errorMsg.value = '';
  try {
    const slug = String(route.params.slug || '');
    const landing = new URLSearchParams(window.location.search);
    visit.value = {
      visitorId: visit.value.visitorId || getOrCreateVisitorId(),
      sessionId: visit.value.sessionId,
      utmSource: landing.get('utm_source'),
      utmMedium: landing.get('utm_medium'),
      referrer: navigationReferrer()
    };
    const query = new URLSearchParams();
    if (visit.value.visitorId) query.set('visitorId', visit.value.visitorId);
    if (visit.value.sessionId) query.set('sessionId', visit.value.sessionId);
    if (visit.value.utmSource) query.set('utm_source', visit.value.utmSource);
    if (visit.value.utmMedium) query.set('utm_medium', visit.value.utmMedium);
    if (visit.value.referrer) query.set('ref', visit.value.referrer);
    const qs = query.toString();
    const res = await apiRequest<{ data: SmartLink; tracking?: { visitorId: string; sessionId: string } }>(
      `/api/v2/public/smart-links/${encodeURIComponent(slug)}${qs ? `?${qs}` : ''}`
    );
    // A merchant opts into the handoff by setting voution_session=auto on an HTTPS destination.
    // No identifier is added to ordinary links and the visitor ID never leaves this site.
    if(res.tracking?.sessionId){
      for(const button of res.data.buttons){
        try{
          const url=new URL(button.url);
          if(url.protocol==='https:' && url.searchParams.get('voution_session')==='auto'){
            url.searchParams.set('voution_session',res.tracking.sessionId);
            button.url=url.toString();
          }
        }catch{ /* SmartLinkBio already disables malformed links. */ }
      }
    }
    smartLink.value = res.data;
    if (res.tracking) {
      visit.value.visitorId = res.tracking.visitorId;
      visit.value.sessionId = res.tracking.sessionId;
    }
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : 'Unable to load SmartLink.';
  } finally {
    loading.value = false;
  }
}

function recordButtonClick(btn: SmartLinkButton): void {
  if (!smartLink.value) return;
  const endpoint = `/api/v2/public/smart-links/${encodeURIComponent(smartLink.value.slug)}/click`;
  void apiRequest(endpoint, {
    method: 'POST',
    body: JSON.stringify({
      buttonId: btn.id,
      visitorId: visit.value.visitorId,
      sessionId: visit.value.sessionId,
      utmSource: visit.value.utmSource,
      utmContent:new URLSearchParams(window.location.search).get('utm_content'),
      utmMedium: visit.value.utmMedium,
      referrer: visit.value.referrer
    }),
    keepalive: true
  }).catch(() => undefined);
}

watch(() => route.params.slug, fetchBio, { immediate: true });
</script>

<style scoped>
.bm-bio-page {
  min-height: 100dvh;
  padding: clamp(26px, 7vw, 88px) 16px;
  display: flex;
  justify-content: center;
  align-items: flex-start;
}

.bm-bio-container {
  width: min(550px, 100%);
}

.bm-bio-card {
  padding: clamp(22px, 4vw, 42px);
  border: 1px solid color-mix(in srgb, currentColor 18%, transparent);
  border-radius: 20px;
}
</style>
