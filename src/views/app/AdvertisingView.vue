<template>
  <AppShell class="bm-shell--editorial">
    <div class="bm-workspace-page">
      <header class="bm-workspace-head">
        <div>
          <p v-if="store.activeBrand" class="bm-workspace-context">{{ store.activeBrand.name }}</p>
          <h1>Advertising</h1>
          <p class="bm-page-sub">Track spend, performance, and campaigns across Meta, Google, and TikTok Ads.</p>
        </div>
        <div v-if="connectedPlatforms.length > 0" class="bm-head-actions">
          <select
            v-if="activeTab === 'campaigns'"
            v-model="selectedDays"
            class="bm-select"
            aria-label="Campaign date window"
            @change="loadAds"
          >
            <option value="import">Imported 30d window</option>
            <option value="7">Last 7 days</option>
            <option value="14">Last 14 days</option>
            <option value="30">Last 30 days</option>
          </select>
          <BmButton v-if="activeTab === 'campaigns'" variant="primary" @click="modalOpen = true">
            + New campaign
          </BmButton>
          <BmButton v-else-if="activeTab === 'groups'" variant="primary" @click="groupModalOpen = true">
            + New ad group
          </BmButton>
          <BmButton v-else-if="activeTab === 'keywords'" variant="primary" @click="kwModalOpen = true">
            + Add keyword
          </BmButton>
        </div>
      </header>

      <div class="bm-ads-toolbar">
        <BmTabs v-model="activeTab" :tabs="tabs" label="Advertising views" />
        <div v-if="connectedPlatforms.length" class="bm-ads-platforms">
          <span>Connected platforms</span>
          <NetworkBadge v-for="platform in connectedPlatforms" :key="platform" :network="platform" />
        </div>
      </div>

      <p v-if="statusMsg" class="bm-ads-status" role="status">{{ statusMsg }}</p>
      <p v-if="errorMsg" class="bm-ads-error" role="alert">{{ errorMsg }}</p>

      <BmStateView
        v-if="loading"
        kind="loading"
        title="Loading advertising data"
        description="Fetching connected ad accounts, campaigns, ad sets, keywords, and recommendations."
      />

      <!-- Empty / Disconnected State -->
      <template v-else-if="connectedPlatforms.length === 0">
        <div class="bm-card bm-ads-intro">
          <h2>{{ disconnectedCopy.title }}</h2>
          <p>{{ disconnectedCopy.description }}</p>
        </div>

        <div class="bm-connect-grid">
          <article class="bm-card bm-connect-card">
            <div class="bm-connect-card__head">
              <h3>Meta Ads</h3>
              <NetworkBadge network="metaAds" />
            </div>
            <p>Manage Facebook and Instagram paid campaigns in one table.</p>
            <BmButton variant="primary" @click="connectAdPlatform('metaAds')">
              Connect Meta Ads
            </BmButton>
          </article>

          <article class="bm-card bm-connect-card">
            <div class="bm-connect-card__head">
              <h3>Google Ads</h3>
              <NetworkBadge network="googleAds" />
            </div>
            <p>Track search, display, keyword bids, and conversion attribution.</p>
            <BmButton variant="primary" @click="connectAdPlatform('googleAds')">
              Connect Google Ads
            </BmButton>
          </article>

          <article class="bm-card bm-connect-card">
            <div class="bm-connect-card__head">
              <h3>TikTok Ads</h3>
              <NetworkBadge network="tiktokAds" />
            </div>
            <p>Monitor short-form paid campaigns and cost per acquisition.</p>
            <BmButton variant="primary" @click="connectAdPlatform('tiktokAds')">
              Connect TikTok Ads
            </BmButton>
          </article>
        </div>
      </template>

      <template v-else>
        <dl class="bm-scorecard" aria-label="Advertising performance">
          <div class="bm-kpi-card">
            <dt class="bm-kpi-card__label"><button type="button" aria-controls="ad-method" :aria-expanded="inspecting==='Total Spend'" @click="inspecting=inspecting==='Total Spend'?'':'Total Spend'">Total Spend</button></dt>
            <dd class="bm-kpi-card__value tabular-nums">{{ totalSpendDisplay }}</dd>
          </div>
          <div class="bm-kpi-card">
            <dt class="bm-kpi-card__label"><button type="button" aria-controls="ad-method" :aria-expanded="inspecting==='Impressions'" @click="inspecting=inspecting==='Impressions'?'':'Impressions'">Impressions</button></dt>
            <dd class="bm-kpi-card__value tabular-nums">{{ adTotals?.available === false ? '—' : totals.impressions.toLocaleString() }}</dd>
          </div>
          <div class="bm-kpi-card">
            <dt class="bm-kpi-card__label"><button type="button" aria-controls="ad-method" :aria-expanded="inspecting==='Average CPC'" @click="inspecting=inspecting==='Average CPC'?'':'Average CPC'">Average CPC</button></dt>
            <dd class="bm-kpi-card__value tabular-nums">{{ avgCpcDisplay }}</dd>
          </div>
          <div class="bm-kpi-card">
            <dt class="bm-kpi-card__label"><button type="button" aria-controls="ad-method" :aria-expanded="inspecting==='Blended ROAS'" @click="inspecting=inspecting==='Blended ROAS'?'':'Blended ROAS'">Blended ROAS</button></dt>
            <dd class="bm-kpi-card__value tabular-nums">{{ blendedRoas }}</dd>
          </div>
        </dl>
        <section v-if="inspecting && adTotals" id="ad-method" class="bm-card" style="padding:16px">
          <strong>{{ inspecting }} inputs</strong>
          <p v-if="inspecting==='Impressions'">Sum of impressions for included campaigns. Repeated displays count separately.</p>
          <p v-else-if="inspecting==='Total Spend'">Sum of included campaign costs in each original currency.</p>
          <p v-else-if="inspecting==='Average CPC'">Spend divided by measured clicks in the same currency and window.</p>
          <p v-else>Purchase revenue divided by spend on campaigns reporting purchase values. A missing value excludes that campaign from both totals.</p>
          <p v-for="r in adTotals.spendByCurrency" :key="r.currency||'unknown'">{{r.currency||'Unknown currency'}} / Spend {{r.spend}} / Clicks {{r.clicks}} / Revenue {{r.revenue??'unavailable'}} / Covered spend {{r.revenueSpend??'unavailable'}} / {{r.revenueCampaigns}} of {{r.campaigns}} campaigns with purchase values</p>
          <details><summary>Campaign sources and exclusions</summary>
            <p v-for="c in campaigns" :key="c.id">{{c.name}} / {{c.platform}} / {{c.providerAccountId||'Account unknown'}} / {{c.reportingTimeZone||'Ad account calendar'}} / {{c.metricsStatus}} / Last read {{fmtDay(c.metricsAsOf??null)}} / {{c.dailyMetrics?.filter(d=> d.date >= (c.metricsWindow?.since||'') && d.date <= (c.metricsWindow?.until||'9999')).length??0}} stored days / {{c.attributionWindow||'Attribution window unknown'}}</p>
          </details>
        </section>
        <p v-for="note in metricsWindowNotes"  :key="note" class="bm-obj-text">{{ note }}</p>

        <!-- Tab 1: Campaigns -->
        <template v-if="activeTab === 'campaigns'">
          <BmStateView
            v-if="campaigns.length === 0"
            kind="empty"
            badge-text="No campaigns"
            :title="adTotals?.warnings?.length ? 'Campaign data unavailable' : 'Ad account connected, zero campaigns logged yet'"
            :description="adTotals?.warnings?.length ? 'Retry the account sync to load campaign data.' : 'Create a campaign entry to monitor daily budget, spend, and ROAS.'"
            action-label="+ New campaign"
            @action="modalOpen = true"
          />

          <div v-else class="bm-card bm-table-scroll" role="region" aria-label="Campaign performance" tabindex="0">
            <table class="bm-table">
              <thead>
                <tr>
                  <th>Campaign</th>
                  <th>Platform</th>
                  <th>Status</th>
                  <th>Daily Budget</th>
                  <th>Spend</th>
                  <th>Clicks</th>
                  <th>Conversions</th>
                  <th>ROAS</th>
                  <th>Control</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="c in campaigns" :key="c.id">
                  <td>
                    <strong>{{ c.name }}</strong>
                    <div class="bm-obj-text">
                      {{ c.objective }}
                      <span v-if="isImportedCampaign(c)"> &middot; Imported<template v-if="campaignWindowLabel(c)"> &middot; {{ campaignWindowLabel(c) }}</template></span>
                      <span v-else> &middot; Local plan</span>
                    </div>
                  </td>
                  <td><NetworkBadge :network="c.platform" /></td>
                  <td>
                    <BmBadge :tone="c.status === 'ACTIVE' ? 'success' : 'warning'">
                      {{ c.status }}
                    </BmBadge>
                  </td>
                  <td class="tabular-nums">{{ formatCampaignMoney(c.dailyBudget, c.currency) }}</td>
                  <td class="tabular-nums">{{ c.spend == null ? '—' : formatCampaignMoney(c.spend, c.currency) }}</td>
                  <td class="tabular-nums">{{ c.clicks?.toLocaleString() ?? '—' }}</td>
                  <td class="tabular-nums" :title="c.conversionDefinition || undefined">{{ c.conversions ?? '—' }}</td>
                  <td class="tabular-nums" :title="[c.revenueDefinition, c.attributionWindow].filter(Boolean).join(' · ')">{{ formatRoas(c.roas) }}</td>
                  <td>
                    <a
                      v-if="isImportedCampaign(c) && c.platform !== 'metaAds'"
                      class="bm-btn bm-btn--secondary bm-btn--sm"
                      :href="c.providerManageUrl || (c.platform === 'googleAds' ? 'https://ads.google.com/' : 'https://ads.tiktok.com/')"
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      Manage in {{ platformLabels[c.platform] }}
                    </a>
                    <BmButton v-else variant="secondary" size="sm" @click="toggleCampaign(c)">
                      {{ c.status === 'ACTIVE' ? 'Pause' : 'Resume' }}
                    </BmButton>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </template>

        <!-- Tab 2: Ad Groups -->
        <template v-else-if="activeTab === 'groups'">
          <BmStateView
            v-if="adGroups.length === 0"
            kind="empty"
            badge-text="No ad groups"
            title="No ad groups created yet"
            description="Add an ad set or ad group to track bidding strategy and CPA."
            action-label="+ New ad group"
            @action="groupModalOpen = true"
          />

          <div v-else class="bm-card bm-table-scroll" role="region" aria-label="Ad group performance" tabindex="0">
            <table class="bm-table">
              <thead>
                <tr>
                  <th>Ad Group</th>
                  <th>Platform</th>
                  <th>Parent Campaign</th>
                  <th>Bid Strategy</th>
                  <th>Status</th>
                  <th>Budget</th>
                  <th>Spend</th>
                  <th>CPA</th>
                  <th>Control</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="g in adGroups" :key="g.id">
                  <td><strong>{{ g.name }}</strong></td>
                  <td><NetworkBadge :network="g.platform" /></td>
                  <td>{{ g.campaignName }}</td>
                  <td>{{ g.bidStrategy }}</td>
                  <td>
                    <BmBadge :tone="g.status === 'ACTIVE' ? 'success' : 'warning'">{{ g.status }}</BmBadge>
                  </td>
                  <td class="tabular-nums">{{ formatCampaignMoney(g.dailyBudget, g.currency) }}</td>
                  <td class="tabular-nums">{{ formatCampaignMoney(g.spend, g.currency) }}</td>
                  <td class="tabular-nums">{{ g.cpa === null ? '—' : formatCampaignMoney(g.cpa, g.currency) }}</td>
                  <td>
                    <BmButton variant="secondary" size="sm" @click="toggleAdGroup(g)">
                      {{ g.status === 'ACTIVE' ? 'Pause' : 'Resume' }}
                    </BmButton>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </template>

        <!-- Tab 3: Advertisements -->
        <template v-else-if="activeTab === 'advertisements'">
          <BmStateView
            v-if="adCreatives.length === 0"
            kind="empty"
            badge-text="No ads"
            title="No individual ad creatives synced yet"
            description="Connect an active campaign with running creatives to inspect CTR and conversions."
          />

          <div v-else class="bm-card bm-table-scroll" role="region" aria-label="Advertisement performance" tabindex="0">
            <table class="bm-table">
              <thead>
                <tr>
                  <th>Creative Headline</th>
                  <th>Platform</th>
                  <th>Ad Group</th>
                  <th>Format</th>
                  <th>Impressions</th>
                  <th>CTR</th>
                  <th>Conversions</th>
                  <th>Status</th>
                  <th>Control</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="ad in adCreatives" :key="ad.id">
                  <td><strong>{{ ad.headline }}</strong></td>
                  <td><NetworkBadge :network="ad.platform" /></td>
                  <td>{{ ad.adGroupName }}</td>
                  <td>{{ ad.format }}</td>
                  <td class="tabular-nums">{{ ad.impressions.toLocaleString() }}</td>
                  <td class="tabular-nums">{{ ad.ctr }}%</td>
                  <td class="tabular-nums">{{ ad.conversions }}</td>
                  <td>
                    <BmBadge :tone="ad.status === 'ACTIVE' ? 'success' : 'warning'">{{ ad.status }}</BmBadge>
                  </td>
                  <td>
                    <BmButton variant="secondary" size="sm" @click="toggleCreative(ad)">
                      {{ ad.status === 'ACTIVE' ? 'Pause' : 'Resume' }}
                    </BmButton>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </template>

        <!-- Tab 4: Keywords -->
        <template v-else-if="activeTab === 'keywords'">
          <BmStateView
            v-if="keywords.length === 0"
            kind="empty"
            badge-text="No keywords"
            title="No search keywords tracked for this brand"
            description="Add Google Ads search terms to monitor CPC, clicks, and quality score."
            action-label="+ Add keyword"
            @action="kwModalOpen = true"
          />

          <div v-else class="bm-card bm-table-scroll" role="region" aria-label="Keyword performance" tabindex="0">
            <table class="bm-table">
              <thead>
                <tr>
                  <th>Keyword</th>
                  <th>Match Type</th>
                  <th>Target CPC</th>
                  <th>Avg CPC</th>
                  <th>Impressions</th>
                  <th>Clicks</th>
                  <th>Conversions</th>
                  <th>Quality Score</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="kw in keywords" :key="kw.id">
                  <td><strong>{{ kw.keyword }}</strong></td>
                  <td><BmBadge tone="neutral">{{ kw.matchType }}</BmBadge></td>
                  <td class="tabular-nums">{{ kw.targetCpc === null ? '—' : formatAdMoney(kw.targetCpc, defaultBrandCurrency) }}</td>
                  <td class="tabular-nums">{{ kw.avgCpc === null ? '—' : formatAdMoney(kw.avgCpc, defaultBrandCurrency) }}</td>
                  <td class="tabular-nums">{{ kw.impressions === null ? '—' : kw.impressions.toLocaleString() }}</td>
                  <td class="tabular-nums">{{ kw.clicks === null ? '—' : kw.clicks.toLocaleString() }}</td>
                  <td class="tabular-nums">{{ kw.conversions ?? '—' }}</td>
                  <td class="tabular-nums">{{ kw.qualityScore === null ? '—' : `${kw.qualityScore} / 10` }}</td>
                </tr>
              </tbody>
            </table>
            <p v-if="keywords.some((kw) => kw.metricsSource !== 'provider')" class="bm-chart-period">
              Target CPC is the bid you entered. Avg CPC, impressions, clicks, conversions and Quality Score come from the ad platform's keyword report and show — until that report is imported.
            </p>
          </div>
        </template>

        <!-- Tab 5: Recommendations -->
        <template v-else>
          <BmStateView
            v-if="recommendations.length === 0"
            kind="empty"
            badge-text="All optimized"
            title="No pending ad optimization recommendations"
            description="Recommendations appear here when spend or keyword patterns suggest improvements."
          />

          <div v-else class="bm-connect-grid">
            <article v-for="rec in recommendations" :key="rec.id" class="bm-card bm-connect-card">
              <div class="bm-connect-card__head">
                <BmBadge :tone="rec.applied ? 'success' : 'accent'">
                  {{ rec.applied ? 'Applied' : rec.category }}
                </BmBadge>
                <NetworkBadge :network="rec.platform" />
              </div>
              <h3>{{ rec.title }}</h3>
              <p>{{ rec.impact }}</p>
              <BmButton
                :variant="rec.applied ? 'secondary' : 'primary'"
                :disabled="rec.applied"
                size="sm"
                @click="applyRecommendation(rec.id)"
              >
                {{ rec.applied ? 'Recommendation applied' : 'Apply recommendation' }}
              </BmButton>
            </article>
          </div>
        </template>
      </template>

      <!-- Modals -->
      <BmModal :open="modalOpen" title="Create Ad Campaign" @close="modalOpen = false">
        <form class="bm-form-stack" @submit.prevent="submitCampaign">
          <div>
            <label for="cmp-platform" class="bm-label">Platform</label>
            <select id="cmp-platform" v-model="cmpForm.platform" class="bm-select">
              <option value="metaAds">Meta Ads</option>
              <option value="googleAds">Google Ads</option>
              <option value="tiktokAds">TikTok Ads</option>
            </select>
          </div>
          <div>
            <label for="cmp-name" class="bm-label">Campaign name</label>
            <input id="cmp-name" v-model="cmpForm.name" type="text" class="bm-input" placeholder="Holiday Retargeting" required />
          </div>
          <div class="bm-two-col">
            <div>
              <label for="cmp-obj" class="bm-label">Objective</label>
              <input id="cmp-obj" v-model="cmpForm.objective" type="text" class="bm-input" placeholder="Conversions" required />
            </div>
            <div>
              <label for="cmp-budget" class="bm-label">Daily budget ({{ defaultBrandCurrency }})</label>
              <input id="cmp-budget" v-model.number="cmpForm.dailyBudget" type="number" min="1" class="bm-input" required />
            </div>
          </div>
          <div class="bm-modal-actions">
            <BmButton variant="secondary" @click="modalOpen = false">Cancel</BmButton>
            <BmButton type="submit" variant="primary">Create campaign</BmButton>
          </div>
        </form>
      </BmModal>

      <BmModal :open="groupModalOpen" title="Create Ad Group" @close="groupModalOpen = false">
        <form class="bm-form-stack" @submit.prevent="submitAdGroup">
          <div>
            <label for="ag-name" class="bm-label">Ad group name</label>
            <input id="ag-name" v-model="groupForm.name" type="text" class="bm-input" placeholder="Retargeting Site Visitors" required />
          </div>
          <div class="bm-two-col">
            <div>
              <label for="ag-plat" class="bm-label">Platform</label>
              <select id="ag-plat" v-model="groupForm.platform" class="bm-select">
                <option value="metaAds">Meta Ads</option>
                <option value="googleAds">Google Ads</option>
                <option value="tiktokAds">TikTok Ads</option>
              </select>
            </div>
            <div>
              <label for="ag-budget" class="bm-label">Daily budget ({{ newGroupCurrencyLabel }})</label>
              <input id="ag-budget" v-model.number="groupForm.dailyBudget" type="number" min="1" class="bm-input" required />
            </div>
          </div>
          <div class="bm-modal-actions">
            <BmButton variant="secondary" @click="groupModalOpen = false">Cancel</BmButton>
            <BmButton type="submit" variant="primary">Create ad group</BmButton>
          </div>
        </form>
      </BmModal>

      <BmModal :open="kwModalOpen" title="Add Search Keyword" @close="kwModalOpen = false">
        <form class="bm-form-stack" @submit.prevent="submitKeyword">
          <div>
            <label for="kw-text" class="bm-label">Keyword</label>
            <input id="kw-text" v-model="kwForm.keyword" type="text" class="bm-input" placeholder="content calendar software" required />
          </div>
          <div class="bm-two-col">
            <div>
              <label for="kw-match" class="bm-label">Match type</label>
              <select id="kw-match" v-model="kwForm.matchType" class="bm-select">
                <option value="EXACT">EXACT</option>
                <option value="PHRASE">PHRASE</option>
                <option value="BROAD">BROAD</option>
              </select>
            </div>
            <div>
              <label for="kw-cpc" class="bm-label">Target CPC ({{ defaultBrandCurrency }})</label>
              <input id="kw-cpc" v-model.number="kwForm.targetCpc" type="number" step="0.01" min="0.05" class="bm-input" required />
            </div>
          </div>
          <div class="bm-modal-actions">
            <BmButton variant="secondary" @click="kwModalOpen = false">Cancel</BmButton>
            <BmButton type="submit" variant="primary">Save keyword</BmButton>
          </div>
        </form>
      </BmModal>
      <SocialOAuthModal
        ref="oauthModal"
        @connected="onAdPlatformConnected"
        @error="onAdPlatformError"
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
import BmModal from '@/components/common/designSystem/atoms/BmModal.vue';
import BmStateView from '@/components/common/designSystem/atoms/BmStateView.vue';
import BmTabs from '@/components/common/designSystem/atoms/BmTabs.vue';
import NetworkBadge from '@/components/common/designSystem/atoms/NetworkBadge.vue';
import SocialOAuthModal from '@/components/common/SocialOAuthModal.vue';
import { useAppStore } from '@/stores/appStore';
import { apiRequest } from '@/services/api';
import { createLatestRequestGuard } from '@/utils/latestRequest';
import type {
  AdCampaign,
  AdCampaignTotals,
  AdCreative,
  AdGroup,
  AdKeyword,
  AdRecommendation,
  NetworkKey
} from '@/types/api';

const route = useRoute();
const router = useRouter();
const store = useAppStore();

const tabs = [
  { id: 'campaigns', label: 'Campaigns' },
  { id: 'groups', label: 'Ad Groups' },
  { id: 'advertisements', label: 'Advertisements' },
  { id: 'keywords', label: 'Keywords' },
  { id: 'recommendations', label: 'Recommendations' }
];

function tabFromPath(path: string): string {
  const seg = path.split('/')[2] || 'campaigns';
  return tabs.some((t) => t.id === seg) ? seg : 'campaigns';
}

const activeTab = ref(tabFromPath(route.path));
const loading = ref(true);
const modalOpen = ref(false);
const groupModalOpen = ref(false);
const kwModalOpen = ref(false);
const statusMsg = ref('');
const errorMsg = ref('');
const oauthModal = ref<InstanceType<typeof SocialOAuthModal> | null>(null);

const platformLabels: Record<AdCampaign['platform'], string> = {
  metaAds: 'Meta Ads',
  googleAds: 'Google Ads',
  tiktokAds: 'TikTok Ads'
};

const disconnectedCopy = computed(() => {
  const brandName = store.activeBrand?.name || 'this workspace';
  switch (activeTab.value) {
    case 'groups':
      return {
        title: 'Organize ad groups and bid strategies',
        description: `No advertising accounts are connected to ${brandName} yet. Connect Meta Ads, Google Ads, or TikTok Ads below to manage ad sets, budgets, and CPA.`
      };
    case 'advertisements':
      return {
        title: 'Inspect individual ad creatives',
        description: `Connect an ad network for ${brandName} below to review live creative impressions, CTR, conversions, and pause or resume ads.`
      };
    case 'keywords':
      return {
        title: 'Track search keywords and target CPC',
        description: `Connect Google Ads or another supported ad account for ${brandName} below to monitor match types, clicks, CPC, and quality score.`
      };
    case 'recommendations':
      return {
        title: 'Review automated ad optimization tips',
        description: `Connect an advertising account for ${brandName} below to surface budget, keyword, and creative recommendations.`
      };
    default:
      return {
        title: 'Manage your advertising campaigns',
        description: `No advertising accounts are connected to ${brandName} yet. Connect one of the supported ad networks below to load spend, CPC, conversions, and ROAS.`
      };
  }
});

const connectedPlatforms = ref<AdCampaign['platform'][]>([]);
const campaigns = ref<AdCampaign[]>([]);
const adGroups = ref<AdGroup[]>([]);
const adCreatives = ref<AdCreative[]>([]);
const keywords = ref<AdKeyword[]>([]);
const recommendations = ref<AdRecommendation[]>([]);

const cmpForm = ref({
  platform: 'metaAds' as AdCampaign['platform'],
  name: '',
  objective: 'Traffic & Conversions',
  dailyBudget: 35
});

const groupForm = ref({
  platform: 'metaAds' as AdGroup['platform'],
  name: '',
  dailyBudget: 25
});

const kwForm = ref({
  keyword: '',
  matchType: 'PHRASE' as AdKeyword['matchType'],
  targetCpc: 0.45
});

const inspecting=ref('');
const adTotals = ref<AdCampaignTotals | null>(null);

const totals = computed(() => ({
  impressions: adTotals.value?.impressions ?? 0,
  clicks: adTotals.value?.clicks ?? 0
}));

const defaultBrandCurrency = computed(() => (store.activeBrand?.currency || 'USD').toUpperCase());

function formatAdMoney(amount: number, currency?: string): string {
  const code = (currency || defaultBrandCurrency.value || 'USD').trim().toUpperCase();
  const safeAmount = Number.isFinite(amount) ? amount : 0;
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: code,
      maximumFractionDigits: code === 'JPY' || code === 'KRW' || code === 'VND' || code === 'IDR' ? 0 : 2
    }).format(safeAmount);
  } catch {
    return `${code} ${safeAmount.toLocaleString()}`;
  }
}

/** Campaign amounts: a currency the provider did not return is shown as unknown, never as the brand's. */
function formatCampaignMoney(amount: number, currency?: string | null): string {
  if (!currency || !currency.trim()) {
    const safeAmount = Number.isFinite(amount) ? amount : 0;
    return `${safeAmount.toLocaleString('en-US')} (currency unknown)`;
  }
  return formatAdMoney(amount, currency);
}

const totalSpendDisplay = computed(() => {
  if (!adTotals.value || adTotals.value.available === false) return '—';
  const rows = adTotals.value.spendByCurrency;
  if (rows.length === 0) return formatAdMoney(0, defaultBrandCurrency.value);
  return rows.map((r) => formatCampaignMoney(r.spend, r.currency)).join(' + ');
});

// The server divides only matching spend and clicks (one currency, one date window); null = unavailable.
const avgCpcDisplay = computed(() => {
  const t = adTotals.value;
  if (!t) return '—';
  if (t.avgCpc !== null) return formatCampaignMoney(t.avgCpc, t.avgCpcCurrency);
  const perCurrency = t.spendByCurrency.filter((r) => r.currency && r.cpc !== null);
  if (t.spendByCurrency.length > 1 && perCurrency.length > 0) {
    return perCurrency.map((r) => formatCampaignMoney(r.cpc!, r.currency)).join(' · ');
  }
  return '—';
});

/** A return that could not be computed is unavailable, never 0.00x. */
function formatRoas(roas: number | null | undefined): string {
  return typeof roas === 'number' && Number.isFinite(roas) ? `${roas.toFixed(2)}x` : '—';
}

// A new ad group is attached to the brand's first campaign and its amounts are in that campaign's
// currency; without a campaign the currency is unknown, not the brand's.
const newGroupCurrencyLabel = computed(() => campaigns.value[0]?.currency?.trim().toUpperCase() || 'currency unknown');

// One ratio only when every amount is in one verified currency and one date window.
const blendedRoas = computed(() => {
  const t = adTotals.value;
  if (!t) return '—';
  if (t.blendedRoas !== null) return `${t.blendedRoas.toFixed(2)}x`;
  const perCurrency = t.spendByCurrency.filter((r) => r.currency && r.roas !== null);
  if (t.spendByCurrency.length > 1 && perCurrency.length > 0) {
    return perCurrency.map((r) => `${r.currency} ${r.roas!.toFixed(2)}x`).join(' · ');
  }
  return '—';
});

function fmtDay(iso: string | null): string {
  return iso ? iso.slice(0, 10) : 'unknown';
}

const metricsWindowNotes = computed(() => {
  const t = adTotals.value;
  if (!t) return [] as string[];
  const notes = t.windows.map(
    (w) =>
      `Imported figures cover ${w.preset === 'last_30d' ? 'the last 30 days' : w.preset}` +
      (w.since && w.until ? ` (${w.since} to ${w.until})` : '') +
      `, read ${fmtDay(w.asOf)}.`
  );
  notes.unshift(...(t.warnings ?? []));
  if ((t.excluded.windowMismatch ?? 0) > 0) {
    notes.push(
      `${t.excluded.windowMismatch} campaign(s) lack verified coverage for this window and are excluded.`
    );
  }
  if (t.windowUnknownCampaigns > 0) {
    notes.push(
      `${t.windowUnknownCampaigns} imported campaign(s) have no recorded date window yet; it is set by the next completed import.`
    );
  }
  if (t.excluded.pending > 0) {
    notes.push(`${t.excluded.pending} campaign(s) from an import still in progress are not in the totals.`);
  }
  if (t.excluded.stale > 0) {
    notes.push(`${t.excluded.stale} campaign(s) have stale data and are excluded from totals.`);
  }
  if (t.avgCpcNote) notes.push(`Average CPC: ${t.avgCpcNote}`);
  if (t.blendedRoasNote) notes.push(`Blended ROAS: ${t.blendedRoasNote}`);
  return notes;
});

function campaignWindowLabel(c: AdCampaign): string {
  if (c.metricsStatus === 'pending') return 'Import in progress';
  if (c.metricsStatus === 'stale') return 'Stale · last read ' + fmtDay(c.metricsAsOf ?? null);
  if (c.metricsStatus === 'window_unknown') return 'Date window unknown';
  if (c.metricsStatus === 'window_mismatch') return 'No daily rows for window';
  if (c.metricsStatus === 'current' && c.metricsWindow?.since && c.metricsWindow.until) {
    return `${c.metricsWindow.since} to ${c.metricsWindow.until}`;
  }
  return c.metricsStatus === 'current' ? 'Last 30 days' : '';
}

const selectedDays = ref<'import' | '7' | '14' | '30'>('import');

// Advertising responses are applied only for the brand on screen (#149).
const adRequests = createLatestRequestGuard();

function clearAds(): void {
  connectedPlatforms.value = [];
  campaigns.value = [];
  adTotals.value = null;
  adGroups.value = [];
  adCreatives.value = [];
  keywords.value = [];
  recommendations.value = [];
}

async function loadAds(): Promise<void> {
  // The brand this load is for. All five results are applied together, and only while that brand
  // is still the one on screen: a slow answer for another brand must never replace these figures.
  const blogId = store.activeBlogId;
  const rangeParam = selectedDays.value === 'import' ? '' : `&days=${selectedDays.value}`;
  const ticket = adRequests.begin(`${blogId}:${selectedDays.value}`);
  if (ticket.scopeChanged) clearAds();
  loading.value = true;
  errorMsg.value = '';
  try {
    const [cmpRes, grpRes, adRes, kwRes, recRes] = await Promise.all([
      apiRequest<{
        data: { connectedPlatforms: AdCampaign['platform'][]; campaigns: AdCampaign[]; totals?: AdCampaignTotals };
      }>(
        `/api/v2/advertising/campaigns?blogId=${blogId}${rangeParam}`
      ),
      apiRequest<{ data: AdGroup[] }>(`/api/v2/advertising/adgroups?blogId=${blogId}`),
      apiRequest<{ data: AdCreative[] }>(`/api/v2/advertising/ads?blogId=${blogId}`),
      apiRequest<{ data: AdKeyword[] }>(`/api/v2/advertising/keywords?blogId=${blogId}`),
      apiRequest<{ data: AdRecommendation[] }>(
        `/api/v2/advertising/recommendations?blogId=${blogId}`
      )
    ]);
    if (!ticket.accept()) return;
    connectedPlatforms.value = cmpRes.data.connectedPlatforms;
    campaigns.value = cmpRes.data.campaigns;
    adTotals.value = cmpRes.data.totals ?? null;
    adGroups.value = grpRes.data;
    adCreatives.value = adRes.data;
    keywords.value = kwRes.data;
    recommendations.value = recRes.data;
    loading.value = false;
  } catch (err) {
    if (!ticket.isCurrent()) return;
    errorMsg.value = err instanceof Error ? err.message : 'Unable to load advertising data.';
    loading.value = false;
  }
}

function connectAdPlatform(net: AdCampaign['platform']): void {
  errorMsg.value = '';
  statusMsg.value = '';
  oauthModal.value?.openChannel(net, platformLabels[net]);
}

async function onAdPlatformConnected(payload: { network: NetworkKey; detail?: string }): Promise<void> {
  const label = platformLabels[payload.network as AdCampaign['platform']] || payload.network;
  statusMsg.value = payload.detail
    ? `${label} connected (${payload.detail}).`
    : `${label} connected and synced.`;
  await store.refreshConnections();
  await loadAds();
}

function onAdPlatformError(msg: string): void {
  errorMsg.value = msg;
}

function isImportedCampaign(cmp: AdCampaign): boolean {
  if (cmp.source === 'imported') return true;
  if (cmp.source === 'local') return false;
  return Boolean(cmp.externalId) || /^(meta|google|tiktok)-/i.test(cmp.id);
}

async function toggleCampaign(cmp: AdCampaign): Promise<void> {
  errorMsg.value = '';
  statusMsg.value = '';
  try {
    const nextStatus = cmp.status === 'ACTIVE' ? 'PAUSED' : 'ACTIVE';
    const res = await apiRequest<{ data: AdCampaign; providerSynced?: boolean; detail?: string }>(
      `/api/v2/advertising/campaigns/${cmp.id}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus })
      }
    );
    if (res.providerSynced) {
      statusMsg.value = res.detail
        ? `Campaign ${nextStatus.toLowerCase()} in ${platformLabels[cmp.platform]} (${res.detail}).`
        : `Campaign ${nextStatus.toLowerCase()} in ${platformLabels[cmp.platform]}.`;
    }
    await loadAds();
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : 'Unable to update campaign status.';
  }
}

async function toggleAdGroup(g: AdGroup): Promise<void> {
  errorMsg.value = '';
  try {
    await apiRequest(`/api/v2/advertising/adgroups/${g.id}`, { method: 'PATCH', body: JSON.stringify({}) });
    await loadAds();
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : 'Unable to update ad group status.';
  }
}

async function toggleCreative(ad: AdCreative): Promise<void> {
  errorMsg.value = '';
  try {
    await apiRequest(`/api/v2/advertising/ads/${ad.id}`, { method: 'PATCH', body: JSON.stringify({}) });
    await loadAds();
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : 'Unable to update ad creative status.';
  }
}

async function applyRecommendation(id: string): Promise<void> {
  errorMsg.value = '';
  try {
    await apiRequest(`/api/v2/advertising/recommendations/${id}/apply`, { method: 'POST' });
    await loadAds();
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : 'Unable to apply recommendation.';
  }
}

async function submitCampaign(): Promise<void> {
  errorMsg.value = '';
  try {
    await apiRequest('/api/v2/advertising/campaigns', {
      method: 'POST',
      body: JSON.stringify({
        blogId: store.activeBlogId,
        ...cmpForm.value,
        currency: defaultBrandCurrency.value
      })
    });
    cmpForm.value.name = '';
    modalOpen.value = false;
    await loadAds();
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : 'Unable to create campaign.';
  }
}

async function submitAdGroup(): Promise<void> {
  errorMsg.value = '';
  try {
    await apiRequest('/api/v2/advertising/adgroups', {
      method: 'POST',
      body: JSON.stringify({ blogId: store.activeBlogId, ...groupForm.value })
    });
    groupForm.value.name = '';
    groupModalOpen.value = false;
    await loadAds();
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : 'Unable to create ad group.';
  }
}

async function submitKeyword(): Promise<void> {
  errorMsg.value = '';
  try {
    await apiRequest('/api/v2/advertising/keywords', {
      method: 'POST',
      body: JSON.stringify({ blogId: store.activeBlogId, ...kwForm.value })
    });
    kwForm.value.keyword = '';
    kwModalOpen.value = false;
    await loadAds();
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : 'Unable to save keyword.';
  }
}

watch(() => route.path, (p) => {
  activeTab.value = tabFromPath(p);
});

watch(activeTab, (t) => {
  const target = `/advertising/${t}`;
  if (route.path !== target) {
    router.replace({ path: target, query: route.query });
  }
});

watch(() => store.activeBlogId, loadAds);
onMounted(loadAds);
</script>

<style scoped>
.bm-ads-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px 20px;
}

.bm-ads-status,
.bm-ads-error {
  padding: 10px 14px;
  border-radius: var(--radius-inputs);
  font-size: 0.875rem;
  font-weight: 500;
}

.bm-ads-status {
  background: var(--bm-success-bg);
  color: var(--bm-success-text);
  border: 1px solid var(--bm-success-border);
}

.bm-ads-error {
  background: var(--bm-danger-bg);
  color: var(--bm-danger-text);
  border: 1px solid var(--bm-danger-border);
}

.bm-ads-platforms {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 8px;
}

.bm-ads-platforms > span:first-child {
  margin-right: 4px;
  color: var(--bm-text-muted);
  font-family: var(--font-data);
  font-size: 11px;
  text-transform: uppercase;
}

.bm-ads-intro {
  padding: clamp(18px, 2.6vw, 34px);
  background: var(--bm-subtle);
}

.bm-ads-intro h2 {
  margin-bottom: 8px;
  font-size: clamp(1.5rem, 3vw, 2.25rem);
}

.bm-ads-intro p {
  max-width: 66ch;
  color: var(--bm-text-muted);
}

.bm-connect-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 280px), 1fr));
  gap: 1rem;
}

.bm-connect-card {
  min-width: 0;
  padding: clamp(16px, 2vw, 26px);
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
}

.bm-connect-card__head {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}

.bm-connect-card h3 {
  margin: 0;
  font-family: var(--font-signifier);
  font-size: 1.5rem;
  font-weight: 300;
  line-height: 1.16;
}

.bm-connect-card p {
  color: var(--bm-text-muted);
  font-size: 0.875rem;
}

.bm-connect-card .bm-btn {
  margin-top: auto;
  align-self: flex-start;
  white-space: normal;
}

.bm-table-scroll {
  overflow-x: auto;
  scrollbar-color: var(--bm-control-border) var(--bm-subtle);
}

.bm-table {
  width: 100%;
  border-spacing: 0;
  min-width: 760px;
}

.bm-table th,
.bm-table td {
  padding: 12px 14px;
  border-bottom: 1px solid var(--bm-divider);
  text-align: left;
  font-size: 0.875rem;
}

.bm-table tbody tr:last-child > * {
  border-bottom: 0;
}

.bm-table :is(th, td):first-child {
  min-width: 150px;
  max-width: 280px;
  overflow-wrap: anywhere;
}

.bm-obj-text {
  font-size: 0.75rem;
  color: var(--bm-text-muted);
}

.bm-form-stack {
  display: flex;
  flex-direction: column;
  gap: 1rem;
}

.bm-two-col {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.75rem;
}

.bm-modal-actions {
  display: flex;
  justify-content: flex-end;
  gap: 0.625rem;
}

@media (max-width: 820px) {
  .bm-table :is(th, td):first-child {
    position: sticky;
    left: 0;
    z-index: 1;
    min-width: 130px;
    max-width: 156px;
    border-right: 1px solid var(--bm-divider);
    background: var(--bm-elevated);
  }
}

@media (max-width: 560px) {
  .bm-two-col {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
