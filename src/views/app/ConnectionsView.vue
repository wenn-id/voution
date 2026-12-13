<template>
  <AppShell class="bm-shell--editorial">
    <div class="bm-workspace-page bm-conn-page">
      <header class="bm-workspace-head">
        <div>
          <p v-if="store.activeBrand" class="bm-workspace-context">{{ store.activeBrand.name }}</p>
          <h1>Brand Settings & Connections</h1>
          <p class="bm-page-sub">
            Manage channels, timezone, tags, White Label, AI voice, and third-party apps.
          </p>
        </div>
        <router-link :to="`/evolution/brandSummary?blogId=${store.activeBlogId}`" class="bm-back-link">
          View Brand Summary
        </router-link>
      </header>

      <BmTabs v-model="activeTab" :tabs="tabs" label="Brand settings tabs" />

      <p v-if="savedBanner" class="bm-saved-banner" role="status">{{ savedBanner }}</p>
      <p v-if="errBanner" class="bm-error-banner" role="alert">{{ errBanner }}</p>

      <!-- Tab 1: Connections -->
      <template v-if="activeTab === 'connections'">
        <section class="bm-card bm-tracker-card">
          <div class="bm-conn-card__top">
            <div>
              <h2>Real Website &amp; Blog Tracker (tracker.js)</h2>
              <p class="bm-page-sub">
                Connect your real website domain, paste this 1-line script inside <code>&lt;head&gt;</code>,
                then run live verification to confirm real visitor traffic streaming to Cloudflare D1.
              </p>
            </div>
            <BmBadge tone="accent">First-Party Live</BmBadge>
          </div>

          <form class="bm-web-verify-row" @submit.prevent="verifyLiveWebsite">
            <div class="bm-web-verify-input">
              <label for="web-verify-url" class="bm-label">Your real website URL</label>
              <input
                id="web-verify-url"
                v-model="websiteUrlInput"
                type="text"
                class="bm-input"
                placeholder="https://your-real-website.com"
                required
              />
            </div>
            <BmButton type="submit" variant="primary" size="sm" :loading="verifyingSite">
              Verify live website
            </BmButton>
          </form>

          <div v-if="siteVerifyResult" class="bm-verify-box" :class="siteVerifyResult.reachable ? 'bm-verify-box--ok' : 'bm-verify-box--warn'" role="status">
            <strong>
              {{ siteVerifyResult.reachable ? `Website reachable (HTTP ${siteVerifyResult.statusCode})` : 'Website unreachable' }}
              <template v-if="siteVerifyResult.pageTitle"> · {{ siteVerifyResult.pageTitle }}</template>
            </strong>
            <p v-if="siteVerifyResult.error">{{ siteVerifyResult.error }}</p>
            <p v-else>
              Domain: <code>{{ siteVerifyResult.domain }}</code> ·
              tracker.js: <strong>{{ siteVerifyResult.trackerDetected ? 'Detected' : 'Not detected yet' }}</strong> ·
              Tracking key match: <strong>{{ siteVerifyResult.keyMatched ? 'Verified' : 'Paste snippet below' }}</strong>
            </p>
          </div>

          <div class="bm-snippet-box">
            <code>{{ trackerSnippet }}</code>
          </div>
          <div class="bm-conn-card__actions">
            <BmButton variant="secondary" size="sm" @click="copyTrackerSnippet">
              Copy snippet
            </BmButton>
            <BmButton variant="secondary" size="sm" :loading="testingBeacon" @click="sendTestBeacon">
              Send live test beacon
            </BmButton>
            <BmButton variant="primary" size="sm" :loading="syncingChannels" @click="syncConnectedNow">
              Sync live channels now
            </BmButton>
          </div>
        </section>

        <section v-for="group in groupedConnections" :key="group.id" class="bm-conn-group">
          <h2>{{ group.title }}</h2>
          <div class="bm-conn-grid">
            <article v-for="conn in group.items" :key="conn.network" class="bm-card bm-conn-card">
              <div class="bm-conn-card__top">
                <div class="bm-conn-card__title">
                  <NetworkBadge :network="conn.network" />
                  <strong>{{ conn.label }}</strong>
                </div>
                <BmBadge
                  :tone="
                    !conn.connected
                      ? 'neutral'
                      : conn.verified === false
                        ? 'warning'
                        : 'success'
                  "
                >
                  {{
                    !conn.connected
                      ? 'Not connected'
                      : conn.verified === false
                        ? 'Sign in required'
                        : 'Connected'
                  }}
                </BmBadge>
              </div>

              <p v-if="conn.connected" class="bm-conn-handle">
                Account: <strong>{{ conn.accountHandle }}</strong>
                <br />
                <small v-if="conn.verified === false">
                  Sign in with your real {{ conn.label }} account to sync live stats and posts.
                </small>
                <small v-else>
                  Last synced: {{ conn.lastSync?.slice(0, 16).replace('T', ' ') }}
                </small>
              </p>
              <p v-else class="bm-conn-handle">
                <template v-if="conn.network === 'web'">
                  Link your real website domain to track live visitors and traffic sources.
                </template>
                <template v-else-if="conn.network === 'bluesky'">
                  Sign in with your Bluesky handle to sync followers, posts, and schedule updates.
                </template>
                <template v-else-if="providerFor(conn.network)?.configured">
                  1-click official {{ conn.label }} login to sync metrics, posts, and publishing.
                </template>
                <template v-else>
                  {{
                    store.user?.role === 'ADMIN'
                      ? `Enable ${conn.label} OAuth2 once in Backoffice to unlock 1-click user sign-in.`
                      : `1-click ${conn.label} sign-in is being activated by the workspace admin.`
                  }}
                </template>
              </p>

              <div class="bm-conn-card__actions">
                <template v-if="!conn.connected || conn.verified === false">
                  <BmButton
                    variant="primary"
                    size="sm"
                    @click="openChannelOAuth(conn.network, conn.label)"
                  >
                    {{
                      conn.network === 'web'
                        ? 'Connect website'
                        : conn.network === 'bluesky'
                          ? 'Sign in with Bluesky'
                          : `Connect ${conn.label}`
                    }}
                  </BmButton>

                  <BmButton
                    v-if="conn.connected"
                    variant="secondary"
                    size="sm"
                    @click="disconnect(conn.network)"
                  >
                    Disconnect
                  </BmButton>
                </template>

                <template v-else>
                  <BmButton
                    variant="secondary"
                    size="sm"
                    @click="disconnect(conn.network)"
                  >
                    Disconnect
                  </BmButton>
                </template>
              </div>
            </article>
          </div>
        </section>
      </template>

      <!-- Tab 2: Configuration -->
      <section v-else-if="activeTab === 'configuration' && details" class="bm-card bm-form-card">
        <h2>Brand Configuration</h2>
        <form class="bm-form-stack" @submit.prevent="saveDetails('Brand configuration saved.')">
          <div>
            <label for="br-name" class="bm-label">Brand display name</label>
            <input id="br-name" v-model="details.name" type="text" class="bm-input" required />
          </div>
          <div class="bm-two-col">
            <div>
              <label for="br-tz" class="bm-label">Timezone</label>
              <select id="br-tz" v-model="details.timezone" class="bm-select">
                <option v-for="tz in timezones" :key="tz" :value="tz">{{ tz }}</option>
              </select>
            </div>
            <div>
              <label for="br-cur" class="bm-label">Reporting currency</label>
              <select id="br-cur" v-model="details.currency" class="bm-select">
                <option value="USD">USD</option>
                <option value="EUR">EUR</option>
                <option value="IDR">IDR</option>
              </select>
            </div>
          </div>
          <div>
            <label for="br-eng" class="bm-label">Engagement ratio denominator</label>
            <select id="br-eng" v-model="details.engagementRatioMode" class="bm-select">
              <option value="REACH">Interactions per Reach</option>
              <option value="FOLLOWERS">Interactions per Followers</option>
            </select>
          </div>
          <div>
            <BmButton type="submit" variant="primary" :loading="saving">Save configuration</BmButton>
          </div>
        </form>
      </section>

      <!-- Tab 3: Brand Tags -->
      <section v-else-if="activeTab === 'tags' && details" class="bm-card bm-form-card">
        <h2>Brand Tags</h2>
        <p class="bm-page-sub">Tags group posts across Analytics, Planner, and Campaigns Dashboard.</p>
        <form class="bm-tag-form" @submit.prevent="addTag">
          <div>
            <label for="new-tag" class="sr-only">New brand tag</label>
            <input id="new-tag" v-model="newTag" type="text" class="bm-input" placeholder="Campaign-2026" required />
          </div>
          <BmButton type="submit" variant="primary">Add tag</BmButton>
        </form>
        <div class="bm-tag-list">
          <span v-if="details.tags.length === 0" class="bm-page-sub">No tags added yet.</span>
          <div v-for="(tag, idx) in details.tags" :key="tag" class="bm-tag-item">
            <BmBadge tone="accent">#{{ tag }}</BmBadge>
            <button type="button" class="bm-tag-del" :aria-label="`Remove ${tag}`" @click="removeTag(idx)">
              Remove
            </button>
          </div>
        </div>
      </section>

      <!-- Tab 4: White Label -->
      <section v-else-if="activeTab === 'whitelabel' && details" class="bm-card bm-form-card">
        <h2>White Label Branding</h2>
        <form class="bm-form-stack" @submit.prevent="saveDetails('White Label settings saved.')">
          <label for="wl-en" class="bm-check-inline">
            <input id="wl-en" v-model="details.whiteLabel.enabled" type="checkbox" />
            <span>Enable custom brand identity on PDF and Studio reports</span>
          </label>
          <div>
            <label for="wl-logo" class="bm-label">Custom header title</label>
            <input id="wl-logo" v-model="details.whiteLabel.logoText" type="text" class="bm-input" />
          </div>
          <div>
            <label for="wl-col" class="bm-label">Accent hex color</label>
            <input id="wl-col" v-model="details.whiteLabel.primaryColor" type="color" class="bm-color-input" />
          </div>
          <div>
            <label for="wl-foot" class="bm-label">Report footer note</label>
            <input id="wl-foot" v-model="details.whiteLabel.footerNote" type="text" class="bm-input" />
          </div>
          <div>
            <BmButton type="submit" variant="primary" :loading="saving">Save White Label</BmButton>
          </div>
        </form>
      </section>

      <!-- Tab 5: AI Configuration -->
      <section v-else-if="activeTab === 'ai-configuration' && details" class="bm-card bm-form-card">
        <h2>Brand AI Voice Configuration</h2>
        <p class="bm-page-sub">
          The Natural Language Post Assistant in Planner reads these rules when drafting captions.
        </p>
        <form class="bm-form-stack" @submit.prevent="saveDetails('AI voice configuration saved.')">
          <div>
            <label for="ai-tone" class="bm-label">Tone of voice</label>
            <input id="ai-tone" v-model="details.aiConfig.tone" type="text" class="bm-input" />
          </div>
          <div>
            <label for="ai-aud" class="bm-label">Target audience</label>
            <input id="ai-aud" v-model="details.aiConfig.targetAudience" type="text" class="bm-input" />
          </div>
          <div>
            <label for="ai-voice" class="bm-label">Editorial guidelines</label>
            <textarea id="ai-voice" v-model="details.aiConfig.brandVoice" class="bm-textarea"></textarea>
          </div>
          <div>
            <label for="ai-ban" class="bm-label">Words to avoid (comma-separated)</label>
            <input id="ai-ban" v-model="details.aiConfig.bannedWords" type="text" class="bm-input" />
          </div>
          <div>
            <BmButton type="submit" variant="primary" :loading="saving">Save AI profile</BmButton>
          </div>
        </form>
      </section>

      <!-- Tab 6: Third-Party Integrations -->
      <section v-else-if="activeTab === 'integrations' && details" class="bm-conn-grid">
        <article v-for="appItem in integrationCatalog" :key="appItem.key" class="bm-card bm-conn-card">
          <div class="bm-conn-card__top">
            <strong>{{ appItem.name }}</strong>
            <BmBadge :tone="details.integrations[appItem.key] ? 'success' : 'neutral'">
              {{ details.integrations[appItem.key] ? 'Enabled' : 'Disabled' }}
            </BmBadge>
          </div>
          <p class="bm-conn-handle">{{ appItem.desc }}</p>
          <BmButton
            :variant="details.integrations[appItem.key] ? 'secondary' : 'primary'"
            size="sm"
            @click="toggleIntegration(appItem.key)"
          >
            {{ details.integrations[appItem.key] ? 'Disable integration' : 'Enable integration' }}
          </BmButton>
        </article>
      </section>

      <SocialOAuthModal
        ref="oauthModal"
        @connected="onModalConnected"
        @error="onModalError"
      />
    </div>
  </AppShell>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import AppShell from '@/components/layout/AppShell.vue';
import BmBadge from '@/components/common/designSystem/atoms/BmBadge.vue';
import BmButton from '@/components/common/designSystem/atoms/BmButton.vue';
import BmTabs from '@/components/common/designSystem/atoms/BmTabs.vue';
import NetworkBadge from '@/components/common/designSystem/atoms/NetworkBadge.vue';
import SocialOAuthModal from '@/components/common/SocialOAuthModal.vue';
import { useAppStore } from '@/stores/appStore';
import { apiRequest } from '@/services/api';
import type { BrandDetails, NetworkKey } from '@/types/api';

const route = useRoute();
const router = useRouter();
const store = useAppStore();

const tabs = [
  { id: 'connections', label: 'Connections' },
  { id: 'configuration', label: 'Configuration' },
  { id: 'tags', label: 'Tags' },
  { id: 'whitelabel', label: 'White Label' },
  { id: 'ai-configuration', label: 'AI Configuration' },
  { id: 'integrations', label: 'Integrations' }
];

function tabFromPath(path: string): string {
  const seg = path.split('/')[2] || 'connections';
  return tabs.some((t) => t.id === seg) ? seg : 'connections';
}

const activeTab = ref(tabFromPath(route.path));
const oauthModal = ref<InstanceType<typeof SocialOAuthModal> | null>(null);
const websiteUrlInput = ref('');
const verifyingSite = ref(false);
const saving = ref(false);
const testingBeacon = ref(false);
const syncingChannels = ref(false);
const savedBanner = ref('');
const errBanner = ref('');

interface WebsiteVerifyInfo {
  url: string;
  domain: string;
  reachable: boolean;
  statusCode: number;
  pageTitle: string | null;
  trackerDetected: boolean;
  keyMatched: boolean;
  trackingKey: string;
  error?: string;
}

const siteVerifyResult = ref<WebsiteVerifyInfo | null>(null);

interface OAuthProviderInfo {
  network: NetworkKey;
  providerGroup: string;
  oauthSupported: boolean;
  configured: boolean;
  source: 'env' | 'admin' | 'none';
  envHint: string;
  callbackUrl: string;
  directAuthLabel: string;
  directAuthPlaceholder: string;
  directAuthHelp: string;
  allowPublicHandle?: boolean;
}

const oauthProviders = ref<OAuthProviderInfo[]>([]);
const details = ref<BrandDetails | null>(null);
const timezones = ref<string[]>(['Asia/Jakarta', 'UTC']);
const newTag = ref('');

function providerFor(net: NetworkKey): OAuthProviderInfo | null {
  return oauthProviders.value.find((p) => p.network === net) ?? null;
}

const trackerSnippet = computed(() => {
  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://voution.com';
  const key = details.value?.trackingKey || store.activeTrackingKey || 'bm_trk_pending';
  return `<script defer src="${origin}/tracker.js" data-key="${key}"><` + '/script>';
});

const integrationCatalog: Array<{
  key: keyof BrandDetails['integrations'];
  name: string;
  desc: string;
}> = [
  { key: 'canva', name: 'Canva', desc: 'Import social graphics directly into Planner media slots.' },
  { key: 'googleDrive', name: 'Google Drive', desc: 'Attach approved client assets from shared folders.' },
  { key: 'slack', name: 'Slack', desc: 'Deliver scheduled post reminders and task notifications.' },
  { key: 'zapier', name: 'Zapier', desc: 'Trigger webhooks when posts publish or inbox replies arrive.' },
  { key: 'adobeExpress', name: 'Adobe Express', desc: 'Edit creative layouts before publishing.' },
  { key: 'lookerStudio', name: 'Looker Studio', desc: 'Query channel summary metrics inside Looker reports.' }
];

const categoryTitles: Record<string, string> = {
  websites: 'Websites & Blogs',
  social: 'Social Networks',
  business: 'Business & Local',
  advertising: 'Advertising Platforms'
};

const groupedConnections = computed(() => {
  return ['websites', 'social', 'business', 'advertising']
    .map((cat) => ({
      id: cat,
      title: categoryTitles[cat],
      items: store.connections.filter((c) => c.category === cat)
    }))
    .filter((g) => g.items.length > 0);
});

async function loadDetails(): Promise<void> {
  if (!store.activeBlogId) return;
  const [detRes, tzRes, oaRes] = await Promise.all([
    apiRequest<{ data: BrandDetails }>(`/api/v2/settings/brands/${store.activeBlogId}/details`),
    apiRequest<{ data: string[] }>('/api/v2/settings/catalogs/timezones'),
    apiRequest<{ data: OAuthProviderInfo[] }>('/api/v2/oauth/providers').catch(() => ({ data: [] }))
  ]);
  details.value = detRes.data;
  timezones.value = tzRes.data;
  oauthProviders.value = oaRes.data;
  if (!websiteUrlInput.value && detRes.data.websiteDomain) {
    websiteUrlInput.value = `https://${detRes.data.websiteDomain}`;
  }
  if (route.query.oauth === 'connected' && route.query.network) {
    const netLabel = store.connections.find((c) => c.network === route.query.network)?.label || String(route.query.network);
    savedBanner.value = `${netLabel} account connected and live stats synced.`;
    router.replace({ path: route.path, query: { blogId: String(store.activeBlogId) } }).catch(() => undefined);
  } else if (route.query.oauth === 'error') {
    const netLabel = store.connections.find((c) => c.network === route.query.network)?.label || String(route.query.network || 'Social');
    const reason = typeof route.query.reason === 'string' ? route.query.reason : 'Authorization was cancelled.';
    errBanner.value = `${netLabel} sign-in could not be completed: ${reason}`;
    router.replace({ path: route.path, query: { blogId: String(store.activeBlogId) } }).catch(() => undefined);
  }
  if (typeof route.query.connect === 'string') {
    const net = route.query.connect as NetworkKey;
    const match = store.connections.find((c) => c.network === net);
    if (match) {
      openChannelOAuth(net, match.label);
    }
  }
}

async function saveDetails(msg: string): Promise<void> {
  if (!details.value) return;
  saving.value = true;
  savedBanner.value = '';
  errBanner.value = '';
  try {
    const res = await apiRequest<{ data: BrandDetails }>(
      `/api/v2/settings/brands/${store.activeBlogId}/details`,
      {
        method: 'PUT',
        body: JSON.stringify(details.value)
      }
    );
    details.value = res.data;
    await store.bootstrap();
    savedBanner.value = msg;
  } catch (err) {
    errBanner.value = err instanceof Error ? err.message : 'Unable to save brand settings.';
  } finally {
    saving.value = false;
  }
}

async function addTag(): Promise<void> {
  if (!details.value || !newTag.value.trim()) return;
  const clean = newTag.value.trim().replace(/^#/, '');
  if (!details.value.tags.includes(clean)) {
    details.value.tags.push(clean);
    await saveDetails('Brand tag added.');
  }
  newTag.value = '';
}

async function removeTag(idx: number): Promise<void> {
  if (!details.value) return;
  details.value.tags.splice(idx, 1);
  await saveDetails('Brand tag removed.');
}

async function toggleIntegration(key: keyof BrandDetails['integrations']): Promise<void> {
  if (!details.value) return;
  details.value.integrations[key] = !details.value.integrations[key];
  await saveDetails('Integration preference updated.');
}

function openChannelOAuth(net: NetworkKey, label: string): void {
  errBanner.value = '';
  oauthModal.value?.openChannel(net, label);
}

async function onModalConnected(payload: { network: NetworkKey; detail?: string }): Promise<void> {
  const label = store.connections.find((c) => c.network === payload.network)?.label || payload.network;
  savedBanner.value = payload.detail
    ? `${label} connected (${payload.detail}).`
    : `${label} connected and synced.`;
  await loadDetails();
}

function onModalError(msg: string): void {
  errBanner.value = msg;
}

async function verifyLiveWebsite(): Promise<void> {
  if (!store.activeBlogId || !websiteUrlInput.value.trim()) return;
  verifyingSite.value = true;
  errBanner.value = '';
  savedBanner.value = '';
  siteVerifyResult.value = null;
  try {
    const res = await apiRequest<{ data: WebsiteVerifyInfo }>(
      `/api/v2/brands/${store.activeBlogId}/web/verify`,
      {
        method: 'POST',
        body: JSON.stringify({ url: websiteUrlInput.value.trim() })
      }
    );
    siteVerifyResult.value = res.data;
    await store.bootstrap();
    await loadDetails();
    if (res.data.reachable) {
      savedBanner.value = res.data.keyMatched
        ? `Website ${res.data.domain} verified and tracker.js is active.`
        : `Website ${res.data.domain} is reachable. Install the tracker.js snippet and verify again.`;
    }
  } catch (err) {
    errBanner.value = err instanceof Error ? err.message : 'Unable to verify website.';
  } finally {
    verifyingSite.value = false;
  }
}

async function copyTrackerSnippet(): Promise<void> {
  try {
    await navigator.clipboard.writeText(trackerSnippet.value);
    savedBanner.value = 'Tracker script copied to clipboard.';
  } catch {
    savedBanner.value = 'Select and copy the snippet from the box above.';
  }
}

async function sendTestBeacon(): Promise<void> {
  const key = details.value?.trackingKey || store.activeTrackingKey;
  if (!key) return;
  testingBeacon.value = true;
  errBanner.value = '';
  try {
    // A dedicated self-test: it proves the collector accepts this brand's key without posting a
    // pageview, so testing never adds visitors or pageviews to analytics.
    const res = await apiRequest<{ data: { lastTestAt: string } }>(
      '/api/v2/settings/brands/connections/web/test',
      { method: 'POST', body: JSON.stringify({ blogId: store.activeBlogId }) }
    );
    await store.bootstrap();
    savedBanner.value = `Test beacon accepted at ${res.data.lastTestAt.slice(0, 16).replace('T', ' ')} UTC. Test traffic is not counted in analytics.`;
  } catch (err) {
    errBanner.value = err instanceof Error ? err.message : 'Unable to send test beacon.';
  } finally {
    testingBeacon.value = false;
  }
}

async function syncConnectedNow(): Promise<void> {
  syncingChannels.value = true;
  errBanner.value = '';
  savedBanner.value = '';
  try {
    const res = await apiRequest<{
      data: { syncedNetworks: string[]; skippedNetworks: string[]; details?: Record<string, string> };
    }>(
      `/api/v2/brands/${store.activeBlogId}/sync`,
      { method: 'POST' }
    );
    await store.bootstrap();
    const synced = res.data.syncedNetworks;
    if (synced.length > 0) {
      const notes = synced.map((n) => (res.data.details?.[n] ? `${n} (${res.data.details[n]})` : n)).join(', ');
      savedBanner.value = `Synced live metrics for: ${notes}.`;
    }
    if (res.data.skippedNetworks.length) {
      errBanner.value = res.data.skippedNetworks.map(n => n + ' - ' + (res.data.details?.[n] || 'No data imported')).join(' / ');
    } else if (!synced.length) {
      errBanner.value =
        'No verified real accounts synced yet. Authenticate a social channel with OAuth2/API credentials or verify your website tracker first.';
    }
  } catch (err) {
    errBanner.value = err instanceof Error ? err.message : 'Unable to sync connected channels.';
  } finally {
    syncingChannels.value = false;
  }
}

async function disconnect(net: NetworkKey): Promise<void> {
  await store.toggleNetworkConnection(net, undefined, false);
}

watch(() => route.path, (p) => {
  activeTab.value = tabFromPath(p);
});

watch(activeTab, (t) => {
  savedBanner.value = '';
  const target = `/brands/${t}`;
  if (route.path !== target) {
    router.replace({ path: target, query: route.query });
  }
});

watch(() => store.activeBlogId, loadDetails);
onMounted(loadDetails);
</script>

<style scoped>
.bm-page-sub {
  color: var(--bm-text-muted);
}

.bm-back-link,
.bm-oauth-setup-btn {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  padding: 0 1rem;
  border: 1px solid var(--bm-control-border);
  border-radius: var(--radius-buttons);
  text-decoration: none;
  font-size: 13.5px;
  font-weight: 500;
  color: var(--bm-text);
}

.bm-oauth-setup-btn:hover {
  background: var(--bm-subtle);
}

.bm-saved-banner {
  padding: 0.75rem 1rem;
  border-radius: var(--bm-radius-md);
  background: var(--bm-success-bg);
  color: var(--bm-success-text);
  border: 1px solid var(--bm-success-border);
  font-weight: 600;
}

.bm-error-banner {
  padding: 0.75rem 1rem;
  border-radius: var(--bm-radius-md);
  background: var(--bm-danger-bg);
  color: var(--bm-danger-text);
  border: 1px solid var(--bm-danger-border);
  font-weight: 600;
}

.bm-tracker-card {
  padding: clamp(16px, 2.3vw, 30px);
  display: flex;
  flex-direction: column;
  gap: 0.875rem;
}

.bm-snippet-box {
  padding: 0.75rem 1rem;
  background: var(--bm-subtle);
  border: 1px solid var(--bm-divider);
  border-radius: var(--bm-radius-md);
  overflow-x: auto;
  font-size: 0.8125rem;
}

.bm-web-verify-row {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 0.75rem;
}

.bm-web-verify-input {
  flex: 1;
  min-width: 220px;
}

.bm-verify-box {
  padding: 0.75rem 1rem;
  border-radius: var(--bm-radius-md);
  font-size: 0.85rem;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.bm-verify-box p {
  margin: 0;
}

.bm-verify-box--ok {
  background: var(--bm-success-bg);
  color: var(--bm-success-text);
  border: 1px solid var(--bm-success-border);
}

.bm-verify-box--warn {
  background: color-mix(in srgb, #f59e0b 12%, var(--bm-elevated));
  color: var(--bm-text);
  border: 1px solid color-mix(in srgb, #f59e0b 38%, var(--bm-divider));
}

.bm-oauth-box {
  padding: 0.875rem;
  border-radius: var(--bm-radius-md);
  background: var(--bm-subtle);
  border: 1px solid var(--bm-divider);
  display: flex;
  flex-direction: column;
  gap: 0.625rem;
}

.bm-conn-group h2 {
  font-size: clamp(1.4rem, 2.0vw, 1.75rem);
  margin-bottom: 0.75rem;
}

.bm-conn-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 260px), 1fr));
  gap: 0.875rem;
}

.bm-conn-card {
  padding: 1rem 1.125rem;
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
}

.bm-conn-card__top {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 0.5rem;
}

.bm-conn-card__title {
  display: inline-flex;
  align-items: center;
  gap: 0.5rem;
}

.bm-conn-handle {
  font-size: 0.8125rem;
  color: var(--bm-text-muted);
  min-height: 2.5rem;
  overflow-wrap: anywhere;
}

.bm-conn-card__actions {
  margin-top: auto;
}

.bm-form-card {
  max-width: 680px;
  padding: clamp(16px, 2.3vw, 30px);
  display: flex;
  flex-direction: column;
  gap: 1rem;
}

.bm-form-stack {
  display: flex;
  flex-direction: column;
  gap: 1rem;
}

.bm-two-col {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0.75rem;
}

.bm-tag-form {
  display: grid;
  grid-template-columns: 1fr auto;
  gap: 0.75rem;
}

.bm-tag-list {
  display: flex;
  flex-wrap: wrap;
  gap: 0.625rem;
}

.bm-tag-item {
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  padding: 0.25rem 0.5rem;
  border: 1px solid var(--bm-divider);
  border-radius: var(--bm-radius-md);
}

.bm-tag-del {
  border: none;
  background: transparent;
  color: var(--bm-danger-text);
  font-size: 0.75rem;
  font-weight: 700;
}

.bm-check-inline {
  display: inline-flex;
  align-items: center;
  gap: 0.5rem;
  min-height: 44px;
  font-weight: 600;
}

.bm-color-input {
  width: 88px;
  height: 44px;
  border: 1px solid var(--bm-control-border);
  border-radius: var(--bm-radius-md);
  background: var(--bm-surface);
  padding: 0.25rem;
}

.bm-modal-actions {
  display: flex;
  justify-content: flex-end;
  gap: 0.625rem;
}

@media (max-width: 640px) {
  .bm-two-col,
  .bm-tag-form {
    grid-template-columns: 1fr;
  }
}
</style>
