<template>
  <div class="bs-root">
    <!-- Collapsible Data Coverage / Auth Notice Banner -->
    <details v-if="showCoverageBanner" class="bs-coverage">
      <summary class="bs-coverage__summary">
        <span class="bs-coverage__left">
          <svg class="bs-coverage__ico" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="10" />
            <line x1="12" y1="16" x2="12" y2="12" />
            <line x1="12" y1="8" x2="12.01" y2="8" />
          </svg>
          <strong>{{ coverageHeadline }}</strong>
        </span>
        <span class="bs-coverage__right">
          <span>Data coverage</span>
          <svg class="bs-coverage__chev" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <polyline points="6 9 12 15 18 9" />
          </svg>
        </span>
      </summary>
      <div class="bs-coverage__body">
        <div v-if="unverifiedChannels.length > 0" class="bs-coverage__auth">
          <p>
            <strong>{{ unverifiedChannels.length }} channel(s) need OAuth sign-in:</strong>
            Sign in with your real {{ unverifiedChannels.map((c) => c.label).join(', ') }} account(s) in Brand Connections to sync live impressions, reach, and top posts.
          </p>
          <router-link
            :to="{ path: '/brands/connections', query: { blogId } }"
            class="bs-coverage__cta"
          >
            Sign in with OAuth
          </router-link>
        </div>
        <p v-if="summary.analyticsNotice">{{ summary.analyticsNotice }}</p>
        <p v-if="summary.dayConvention" data-testid="day-convention">
          Days follow {{ summary.dayConvention.timeZone }} (brand timezone).
          <template v-if="summary.dayConvention.providerDays.length">
            {{ summary.dayConvention.providerDays.map((p) => p.network).join(', ') }}:
            provider days ({{ Array.from(new Set(summary.dayConvention.providerDays.map((p) => p.timeZone))).join(', ') }}).
          </template>
        </p>
        <ul v-if="kpiMethodologyNotes.length" class="bs-coverage__notes">
          <li v-for="item in kpiMethodologyNotes" :key="item.id">
            <strong>{{ item.label }}:</strong> {{ item.detail }}
          </li>
        </ul>
      </div>
    </details>

    <div v-if="errorMsg" class="bs-error" role="alert">
      <p>Could not update analytics ({{ errorMsg }}). Showing {{ summary.periodLabel.toLowerCase() }}.</p>
      <BmButton variant="secondary" size="sm" @click="$emit('retry')">Retry</BmButton>
    </div>

    <!-- 4-Column KPI Grid -->
    <dl class="bs-metrics" aria-label="Key metrics">
      <div
        v-for="(kpi, index) in summary.kpis"
        :key="kpi.id"
        class="bs-card bs-metric"
        :class="{ 'bs-metric--featured': index === 0 }"
      >
        <dt class="bs-metric__head">
          <span class="bs-metric__icon" aria-hidden="true">
            <svg v-if="kpiIconType(kpi, index) === 'impressions'" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" />
              <circle cx="12" cy="12" r="3" />
            </svg>
            <svg v-else-if="kpiIconType(kpi, index) === 'reach'" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="12" cy="12" r="9" />
              <circle cx="12" cy="12" r="5" />
              <circle cx="12" cy="12" r="1.5" />
            </svg>
            <svg v-else-if="kpiIconType(kpi, index) === 'audience'" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
              <circle cx="9" cy="7" r="4" />
              <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
              <path d="M16 3.13a4 4 0 0 1 0 7.75" />
            </svg>
            <svg v-else width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z" />
            </svg>
          </span>
          <button type="button" class="bs-metric__label" style="background:none;border:none;padding:0;cursor:pointer;text-decoration:underline dotted;text-underline-offset:4px" :title="'Inspect '+kpi.label" @click="emit('inspect',kpi.id)">{{ shortKpiLabel(kpi) }}</button>
        </dt>
        <dd class="bs-metric__value tabular-nums">
          <AnimatedNumber :value="kpi.value" />
        </dd>
        <dd class="bs-metric__note" :title="kpi.deltaText">
          <template v-if="kpi.id === 'impressions' && summary.comparison?.basis === 'subset'">
            {{ compactKpiNote(kpi).lead }} on {{ summary.comparison.comparedAccountDays }} of
            {{ summary.comparison.expectedAccountDays }} account-days
            ({{ summary.comparison.currentValue.toLocaleString() }} vs {{ summary.comparison.previousValue.toLocaleString() }})
          </template>
          <template v-else-if="compactKpiNote(kpi).lead">
            <span :class="compactKpiNote(kpi).tone">{{ compactKpiNote(kpi).lead }}</span>{{ compactKpiNote(kpi).rest }}
          </template>
          <template v-else>{{ compactKpiNote(kpi).rest }}</template>
        </dd>
      </div>
    </dl>

    <!-- UMKM Command Center: Monthly Goal Pace + Weekly Action Brief -->
    <CommandCenterPanel
      v-if="summary.commandCenter"
      :data="summary.commandCenter"
      :blog-id="blogId"
      @goals-updated="$emit('goalsUpdated')"
    />

    <!-- 2-Column Insights Split: Trend Chart + Connected Channels -->
    <div class="bs-insights" :class="{ 'bs-insights--single': connectedChannels.length === 0 }">
      <section class="bs-card bs-trend" aria-labelledby="impressions-trend">
        <div class="bs-panel-head">
          <div>
            <h2 id="impressions-trend">{{ barLabel }} and reach</h2>
            <p class="bs-panel-sub" aria-live="polite">
              Daily trend · {{ summary.periodLabel }}
              <template v-if="summary.dayCoverage && summary.dayCoverage.unmeasuredDays > 0">
                · {{ summary.dayCoverage.measuredDays }} of {{ summary.dayCoverage.days }} days measured
              </template>
            </p>
          </div>
          <div class="bs-legend" role="group" aria-label="Chart series visibility">
            <select v-if="barUnits.length > 1" v-model="selectedUnit" aria-label="Daily delivery metric" class="bs-legend-btn">
              <option v-for="unit in barUnits" :key="unit" :value="unit">{{ unitLabels[unit] }}</option>
            </select>
            <button
              type="button"
              class="bs-legend-btn"
              :aria-pressed="showBars"
              @click="showBars = !showBars"
            >
              <i class="bs-swatch bs-swatch--bar" aria-hidden="true"></i>
              <span>{{ barLabel }}</span>
            </button>
            <button
              type="button"
              class="bs-legend-btn"
              :aria-pressed="showLine"
              @click="showLine = !showLine"
            >
              <i class="bs-swatch bs-swatch--line" aria-hidden="true"></i>
              <span>Reach</span>
            </button>
          </div>
        </div>

        <InteractiveMetricChart
          :series="chartSeries"
          :bar-label="barLabel"
          :show-bars="showBars"
          :show-line="showLine"
          liquid-style
        />
      </section>

      <section v-if="connectedChannels.length > 0" class="bs-card bs-channels" aria-labelledby="connected-channels">
        <div class="bs-panel-head bs-panel-head--tight">
          <div>
            <h2 id="connected-channels">Connected channels</h2>
            <p class="bs-panel-sub">Active workspace status</p>
          </div>
          <span class="bs-count-badge tabular-nums">{{ connectedChannels.length }}</span>
        </div>

        <ul class="bs-channel-list">
          <li v-for="channel in connectedChannels" :key="channel.network">
            <router-link
              :to="channel.verified === false
                ? { path: '/brands/connections', query: { blogId, connect: channel.network } }
                : { path: `/evolution/${channel.network}`, query: { blogId } }"
              class="bs-channel-row"
            >
              <NetworkBadge :network="channel.network" />
              <span class="bs-channel-row__name">{{ channel.label }}</span>
              <span
                class="bs-status-pill"
                :class="channel.verified === false ? 'bs-status-pill--warn' : 'bs-status-pill--live'"
              >
                <i class="bs-status-dot" aria-hidden="true"></i>
                {{ channel.verified === false ? 'Needs auth' : 'Live' }}
              </span>
            </router-link>
          </li>
        </ul>

        <router-link
          :to="{ path: '/brands/connections', query: { blogId } }"
          class="bs-manage-btn"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
            <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
          </svg>
          <span>Manage connections</span>
        </router-link>
      </section>
    </div>

    <!-- Content Pillar Intelligence + Cross-Channel Mirror Comparison -->
    <ContentIntelligencePanel
      v-if="summary.contentIntelligence"
      :data="summary.contentIntelligence"
      :blog-id="blogId"
      :suggested-network="summary.commandCenter?.nextBestSlot?.network"
      :suggested-local-time="summary.commandCenter?.nextBestSlot?.localDateTime ?? undefined"
      @pillars-updated="$emit('pillarsUpdated')"
    />

    <!-- Bottom Full-Width Card: Top Performing Posts (or Paid Campaigns CTA for Ad Accounts) -->
    <section v-if="isPaidChannel && summary.topPosts.length === 0" class="bs-card bs-posts" aria-labelledby="paid-campaigns-heading">
      <div class="bs-panel-head bs-posts__head">
        <div>
          <h2 id="paid-campaigns-heading">Campaigns &amp; ad spend</h2>
          <p class="bs-panel-sub">Paid campaign performance, daily spend, CPC, and conversions</p>
        </div>
      </div>

      <BmStateView
        kind="empty"
        badge-text="Paid advertising"
        title="Inspect campaign spend and conversions in Ads"
        description="Organic post rankings do not apply to ad accounts. Open the Advertising workspace to review individual campaigns, spend, clicks, and conversions."
        action-label="Open Ads workspace"
        @action="$emit('openAds')"
      />
    </section>

    <section v-else class="bs-card bs-posts" aria-labelledby="top-posts-heading">
      <div class="bs-panel-head bs-posts__head">
        <div>
          <h2 id="top-posts-heading">Top performing posts</h2>
          <p class="bs-panel-sub" title="Posts published inside the selected dates (brand timezone). Their metrics are lifetime totals as of the last sync.">
            Published in this period · Lifetime metrics
          </p>
        </div>
        <button
          v-if="summary.topPosts.length > 5"
          type="button"
          class="bs-shown-pill tabular-nums"
          @click="showAllPosts = !showAllPosts"
        >
          {{ showAllPosts ? `Showing all ${summary.topPosts.length}` : '5 shown' }}
        </button>
        <span v-else class="bs-shown-pill bs-shown-pill--static tabular-nums">
          {{ summary.topPosts.length }} shown
        </span>
      </div>

      <BmStateView
        v-if="summary.topPosts.length === 0"
        kind="empty"
        badge-text="No posts in this period"
        title="No posts published in the selected period"
        description="Only posts published inside the selected dates are listed. Pick a wider period, or schedule or publish content from the Planning workspace."
        action-label="Open Planning"
        @action="$emit('openPlanning')"
      />

      <template v-else>
        <div class="bs-table-scroll" role="region" aria-label="Top performing posts table" tabindex="0">
          <table class="bs-table">
            <thead>
              <tr>
                <th scope="col">Post</th>
                <th scope="col">Channel</th>
                <th scope="col" :aria-sort="ariaSortFor('published')">
                  <button
                    type="button"
                    class="bs-sort-btn"
                    :class="{ 'bs-sort-btn--active': sortKey === 'published' }"
                    @click="toggleSort('published')"
                  >
                    <span>Published</span>
                    <span class="bs-sort-ico" aria-hidden="true">{{ sortArrow('published') }}</span>
                  </button>
                </th>
                <th scope="col">Format</th>
                <th v-if="summary.contentIntelligence" scope="col">Pillar</th>
                <th scope="col" class="bs-num" :aria-sort="ariaSortFor('reach')">
                  <button
                    type="button"
                    class="bs-sort-btn bs-sort-btn--right"
                    :class="{ 'bs-sort-btn--active': sortKey === 'reach' }"
                    @click="toggleSort('reach')"
                  >
                    <span>Reach</span>
                    <span class="bs-sort-ico" aria-hidden="true">{{ sortArrow('reach') }}</span>
                  </button>
                </th>
                <th scope="col" class="bs-num" :aria-sort="ariaSortFor('engagement')">
                  <button
                    type="button"
                    class="bs-sort-btn bs-sort-btn--right"
                    :class="{ 'bs-sort-btn--active': sortKey === 'engagement' }"
                    @click="toggleSort('engagement')"
                  >
                    <span>Engagement</span>
                    <span class="bs-sort-ico" aria-hidden="true">{{ sortArrow('engagement') }}</span>
                  </button>
                </th>
                <th scope="col" class="bs-num">Clicks</th>
                <th scope="col" class="bs-num">Action</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="post in visiblePosts" :key="post.id">
                <td class="bs-post-cell">
                  <a
                    v-if="validUrl(post.permalink)"
                    :href="validUrl(post.permalink)"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="bs-post-link"
                    :title="post.title || 'Untitled'"
                  >
                    <strong class="bs-post-title">{{ postCopy(post.title).headline }}</strong>
                    <span v-if="postCopy(post.title).excerpt" class="bs-post-excerpt">{{ postCopy(post.title).excerpt }}</span>
                  </a>
                  <div v-else class="bs-post-link" :title="post.title || 'Untitled'">
                    <strong class="bs-post-title">{{ postCopy(post.title).headline }}</strong>
                    <span v-if="postCopy(post.title).excerpt" class="bs-post-excerpt">{{ postCopy(post.title).excerpt }}</span>
                  </div>
                </td>
                <td class="bs-channel-cell">
                  <div class="bs-channel-inline">
                    <NetworkBadge :network="post.network" />
                    <span>{{ networkLabel(post.network) }}</span>
                  </div>
                </td>
                <td class="tabular-nums bs-nowrap">{{ shortDate(post.publishedAt) }}</td>
                <td class="bs-nowrap">{{ formatLabel(post.format) }}</td>
                <td v-if="summary.contentIntelligence" class="bs-nowrap">
                  <select
                    class="bs-pillar-select"
                    :aria-label="`Content pillar for ${postCopy(post.title).headline}`"
                    :value="pillarForPost(post.id)"
                    :disabled="savingPillarPostId === post.id"
                    @change="onPillarChange(post.id, ($event.target as HTMLSelectElement).value)"
                  >
                    <option
                      v-for="rule in summary.contentIntelligence.pillarsConfigured"
                      :key="rule.id"
                      :value="rule.id"
                    >
                      {{ rule.label }}
                    </option>
                    <option value="uncategorized">Uncategorized</option>
                  </select>
                </td>
                <td class="tabular-nums bs-num bs-nowrap" :title="post.reach === null ? 'Not measured by the provider for this post' : undefined">
                  {{ formatPostMetric(post.reach) }}
                </td>
                <td class="tabular-nums bs-num bs-nowrap bs-eng" :title="postEngagementTitle(post)">
                  {{ formatPostEngagement(post) }}
                </td>
                <td class="tabular-nums bs-num bs-nowrap" :title="post.clicks === null ? 'Not measured by the provider for this post' : undefined">
                  {{ formatPostMetric(post.clicks) }}
                </td>
                <td class="bs-num bs-nowrap">
                  <button type="button" class="bs-remix-btn" @click="remixPostInPlanner(post)">
                    Remix
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <div class="bs-table-foot">
          <span class="bs-table-foot__notice" :role="pillarError ? 'alert' : 'status'">
            {{ pillarError || summary.topPostsNotice || 'Sorted by ' + sortKeyLabel + ' · Click headers to sort' }}
          </span>
          <span class="bs-table-foot__count tabular-nums">
            {{ summary.topPosts.length }} {{ summary.topPosts.length === 1 ? 'post' : 'posts' }} reported for {{ summary.periodLabel.toLowerCase() }}
          </span>
        </div>
      </template>
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import BmButton from '@/components/common/designSystem/atoms/BmButton.vue';
import BmStateView from '@/components/common/designSystem/atoms/BmStateView.vue';
import NetworkBadge from '@/components/common/designSystem/atoms/NetworkBadge.vue';
import AnimatedNumber from '@/components/common/motion/AnimatedNumber.vue';
import InteractiveMetricChart from '@/components/common/motion/InteractiveMetricChart.vue';
import { apiRequest } from '@/services/api';
import type { EvolutionPostRow, EvolutionSummaryResponse, NetworkKey } from '@/types/api';
import CommandCenterPanel from './CommandCenterPanel.vue';
import ContentIntelligencePanel from './ContentIntelligencePanel.vue';
import { buildPlannerRemixQuery, compactKpiNote, httpUrl as validUrl, kpiIconType, postCopy, shortDate, shortKpiLabel } from './analytics';

type ChannelSummaryItem = {
  network: NetworkKey;
  label: string;
  connected: boolean;
  verified?: boolean;
};

const props = defineProps<{
  summary: EvolutionSummaryResponse;
  connectedChannels: ChannelSummaryItem[];
  unverifiedChannels: ChannelSummaryItem[];
  blogId: number;
  errorMsg?: string;
  isPaidChannel?: boolean;
}>();

const emit = defineEmits<{
  inspect: [field:string];
  retry: [];
  openPlanning: [];
  openAds: [];
  goalsUpdated: [];
  pillarsUpdated: [];
}>();

const router = useRouter();
const savingPillarPostId = ref<string | null>(null);
const pillarError = ref('');

function pillarForPost(postId: string): string {
  return props.summary.contentIntelligence?.postPillars?.[postId]?.pillarId ?? 'uncategorized';
}

async function onPillarChange(postId: string, pillarId: string): Promise<void> {
  savingPillarPostId.value = postId;
  pillarError.value = '';
  try {
    await apiRequest(`/api/v2/brands/${props.blogId}/pillars/override`, {
      method: 'PUT',
      body: JSON.stringify({ postId, pillarId })
    });
    emit('pillarsUpdated');
  } catch (err) {
    pillarError.value = err instanceof Error ? err.message : 'Unable to update post pillar.';
  } finally {
    savingPillarPostId.value = null;
  }
}

async function remixPostInPlanner(post: EvolutionPostRow): Promise<void> {
  const headline = postCopy(post.title).headline;
  const query = buildPlannerRemixQuery({
    blogId: props.blogId,
    network: post.network,
    scheduledAt: props.summary.commandCenter?.nextBestSlot?.localDateTime ?? undefined,
    aiPrompt: `Create a fresh ${formatLabel(post.format)} follow-up for ${post.network} inspired by our top post: "${headline}". Keep an engaging hook and clear CTA.`,
    sourceNote: `Remix of top post: ${headline}`
  });
  await router.push({ path: '/planner', query });
}

const unitLabels = { impressions: 'Impressions', views: 'Views', pageviews: 'Pageviews' };
const selectedUnit = ref(props.summary.deliveryUnit ?? 'impressions');
const barUnits = computed(() => (Object.keys(unitLabels) as Array<keyof typeof unitLabels>)
  .filter((unit) => props.summary.deliveryTotals?.[unit] != null));
const barLabel = computed(() => unitLabels[selectedUnit.value]);
const chartSeries = computed(() => props.summary.series.map((day) =>
  day.deliveries ? { ...day, impressions: day.deliveries[selectedUnit.value] } : day
));
const showBars = ref(true);
const showLine = ref(true);
const showAllPosts = ref(false);
const sortKey = ref<'engagement' | 'reach' | 'published'>('engagement');
const sortDesc = ref(true);

watch(() => props.summary, () => {
  selectedUnit.value = props.summary.deliveryUnit ?? 'impressions';
  showAllPosts.value = false;
});

const showCoverageBanner = computed(
  () => Boolean(props.summary.analyticsNotice || props.unverifiedChannels.length > 0 || props.summary.dayConvention)
);

const coverageHeadline = computed(() => {
  if (props.summary.analyticsNotice) return 'Some metrics are unavailable';
  if (props.unverifiedChannels.length > 0) return `${props.unverifiedChannels.length} channel(s) need OAuth sign-in`;
  return `Reporting timezone: ${props.summary.dayConvention?.timeZone || 'UTC'}`;
});

const kpiMethodologyNotes = computed(() =>
  props.summary.kpis
    .filter((kpi) => (kpi.deltaText || '').length > 52)
    .map((kpi) => ({ id: kpi.id, label: shortKpiLabel(kpi), detail: kpi.deltaText }))
);

function formatLabel(format: string | null | undefined): string {
  const raw = (format || 'Post').trim();
  if (!raw) return 'Post';
  const low = raw.toLowerCase();
  if (low.includes('carousel')) return 'Carousel';
  if (low.includes('reel')) return 'Reel';
  if (low.includes('story')) return 'Story';
  if (low.includes('video')) return 'Video';
  if (low.includes('image') || low.includes('photo')) return 'Image';
  return raw.charAt(0).toUpperCase() + raw.slice(1).toLowerCase();
}

function networkLabel(net: NetworkKey): string {
  const found = props.connectedChannels.find((c) => c.network === net);
  if (found) return found.label;
  const map: Partial<Record<NetworkKey, string>> = {
    instagram: 'Instagram',
    facebook: 'Facebook Page',
    tiktok: 'TikTok',
    youtube: 'YouTube',
    linkedin: 'LinkedIn',
    twitter: 'X (Twitter)',
    pinterest: 'Pinterest',
    threads: 'Threads',
    bluesky: 'Bluesky',
    twitch: 'Twitch',
    metaAds: 'Meta Ads',
    googleAds: 'Google Ads',
    tiktokAds: 'TikTok Ads',
    gmb: 'Google Business Profile',
    web: 'Website & Blog'
  };
  return map[net] || net;
}

function formatPostMetric(value: number | null | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? value.toLocaleString() : '-';
}

function formatPostEngagement(post: EvolutionPostRow): string {
  return typeof post.engagementRate === 'number' && Number.isFinite(post.engagementRate)
    ? `${post.engagementRate}%`
    : '-';
}

function postEngagementTitle(post: EvolutionPostRow): string {
  if (!Number.isFinite(post.engagementRate)) {
    return 'Not available: interactions or the engagement denominator were not measured for this post';
  }
  const basis = post.engagementBasis === 'followers' ? 'followers at sync' : 'post reach';
  return `${formatPostMetric(post.interactions)} interactions / ${formatPostMetric(post.engagementDenominator)} ${basis}`;
}

function toggleSort(key: 'engagement' | 'reach' | 'published'): void {
  if (sortKey.value === key) {
    sortDesc.value = !sortDesc.value;
  } else {
    sortKey.value = key;
    sortDesc.value = true;
  }
}

function ariaSortFor(key: 'engagement' | 'reach' | 'published'): 'ascending' | 'descending' | 'none' {
  if (sortKey.value !== key) return 'none';
  return sortDesc.value ? 'descending' : 'ascending';
}

function sortArrow(key: 'engagement' | 'reach' | 'published'): string {
  if (sortKey.value !== key) return '⌄';
  return sortDesc.value ? '⌄' : '⌃';
}

const sortKeyLabel = computed(() => ({
  engagement: 'engagement',
  reach: 'reach',
  published: 'publication date'
}[sortKey.value]));

const sortedPosts = computed(() => {
  const list = [...props.summary.topPosts];
  const dir = sortDesc.value ? -1 : 1;
  return list.sort((a, b) => {
    if (sortKey.value === 'published') {
      const aTime = a.publishedTime || a.publishedAt;
      const bTime = b.publishedTime || b.publishedAt;
      return aTime.localeCompare(bTime) * dir;
    }
    const av = sortKey.value === 'reach' ? a.reach : a.engagementRate;
    const bv = sortKey.value === 'reach' ? b.reach : b.engagementRate;
    const aValid = typeof av === 'number' && Number.isFinite(av);
    const bValid = typeof bv === 'number' && Number.isFinite(bv);
    if (!aValid && !bValid) return 0;
    if (!aValid) return 1;
    if (!bValid) return -1;
    if (av !== bv) return (av - bv) * dir;
    const ar = typeof a.reach === 'number' ? a.reach : -1;
    const br = typeof b.reach === 'number' ? b.reach : -1;
    return (ar - br) * dir;
  });
});

const visiblePosts = computed(() =>
  showAllPosts.value ? sortedPosts.value : sortedPosts.value.slice(0, 5)
);
</script>

<style scoped>
.bs-root {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}

.bs-card {
  min-width: 0;
  background: var(--bs-surface);
  border: 1px solid var(--bs-line);
  border-radius: 15px;
  box-shadow: var(--bs-shadow);
}

/* Collapsible Data Coverage Banner */
.bs-coverage {
  border: 1px solid var(--bs-warn-line);
  border-radius: 10px;
  background: var(--bs-warn-bg);
  color: var(--bs-warn);
  font-size: 13px;
}

.bs-coverage__summary {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 8px 14px;
  min-height: 38px;
  padding: 8px 14px;
  cursor: pointer;
  list-style: none;
}

.bs-coverage__summary::-webkit-details-marker {
  display: none;
}

.bs-coverage__left,
.bs-coverage__right {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.bs-coverage__left strong {
  font-weight: 650;
}

.bs-coverage__right {
  font-size: 12.5px;
  font-weight: 550;
  opacity: 0.9;
}

.bs-coverage__chev {
  transition: transform 160ms ease;
}

.bs-coverage[open] .bs-coverage__chev {
  transform: rotate(180deg);
}

.bs-coverage__body {
  display: grid;
  gap: 8px;
  padding: 10px 14px 12px 38px;
  border-top: 1px solid color-mix(in srgb, var(--bs-warn-line) 70%, transparent);
  font-size: 12.5px;
  line-height: 1.5;
}

.bs-coverage__notes {
  margin: 2px 0 0;
  padding-left: 16px;
  display: grid;
  gap: 4px;
  font-size: 12px;
}

.bs-coverage__auth {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 8px 12px;
}

.bs-coverage__cta {
  display: inline-flex;
  align-items: center;
  min-height: 30px;
  padding: 0 12px;
  border-radius: 8px;
  background: var(--bs-warn);
  color: var(--bs-surface);
  font-size: 12px;
  font-weight: 650;
  text-decoration: none;
}

.bs-error {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 8px 14px;
  padding: 10px 14px;
  border-radius: 10px;
  border: 1px solid var(--bm-danger-border);
  background: var(--bm-danger-bg);
  color: var(--bm-danger-text);
  font-size: 13px;
}

/* 4-Column KPI Grid */
.bs-metrics {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 13px;
  margin: 0;
}

.bs-metric {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 14px 16px;
  min-height: 108px;
  transition: border-color 150ms ease, transform 150ms ease;
}

.bs-metric:hover {
  border-color: color-mix(in srgb, var(--bs-line), var(--bs-accent) 26%);
}

.bs-metric--featured {
  background: linear-gradient(138deg, var(--bs-accent-soft), var(--bs-surface) 92%);
  border-color: color-mix(in srgb, var(--bs-line), var(--bs-accent) 16%);
}

.bs-metric__head {
  display: flex;
  align-items: center;
  gap: 9px;
}

.bs-metric__icon {
  display: inline-grid;
  place-items: center;
  width: 28px;
  height: 28px;
  flex: none;
  border-radius: 8px;
  background: var(--bs-accent-soft);
  color: var(--bs-accent);
}

.bs-metric__label {
  font-size: 13px;
  font-weight: 630;
  color: var(--bs-body);
}

.bs-metric__value {
  margin: 2px 0 0;
  color: var(--bs-ink);
  font-size: clamp(24px, 2.25vw, 34px);
  line-height: 1.15;
  font-weight: 730;
  letter-spacing: -0.045em;
}

.bs-metric__note {
  margin: 0;
  font-size: 12px;
  line-height: 1.4;
  color: var(--bs-muted);
  overflow-wrap: anywhere;
}

.bs-delta--up {
  color: var(--bs-green);
  font-weight: 700;
}

.bs-delta--down {
  color: var(--bm-danger-text);
  font-weight: 650;
}

/* 2-Column Insights Split */
.bs-insights {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(252px, 27%);
  gap: 15px;
  align-items: stretch;
}

.bs-insights--single {
  grid-template-columns: minmax(0, 1fr);
}

.bs-trend {
  --bm-elevated: var(--bs-surface);
  --bm-surface: var(--bs-bg);
  --bm-text: var(--bs-ink);
  --bm-text-muted: var(--bs-muted);
  --bm-divider: var(--bs-line);
  --bm-border-soft: var(--bs-line);
  --bm-accent: var(--bs-accent);
  --bm-accent-soft: var(--bs-accent-soft);
  --bm-accent-soft-text: var(--bs-accent-strong);
  --bm-chart-bar: var(--bs-plot-bar);
  --bm-chart-bar-active: color-mix(in srgb, var(--bs-plot-bar), var(--bs-plot-line) 32%);
  --bm-chart-line: var(--bs-plot-line);

  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 17px 17px 13px;
}

.bs-panel-head {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: flex-start;
  gap: 10px 14px;
}

.bs-panel-head--tight {
  flex-wrap: nowrap;
  align-items: flex-start;
}

.bs-panel-head h2 {
  margin: 0;
  color: var(--bs-ink);
  font-size: 18px;
  line-height: 1.3;
  letter-spacing: -0.026em;
  font-weight: 720;
}

.bs-panel-sub {
  margin: 2px 0 0;
  color: var(--bs-muted);
  font-size: 12.5px;
}

.bs-legend {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.bs-legend-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 8px;
  border: 1px solid transparent;
  border-radius: 7px;
  background: transparent;
  color: var(--bs-body);
  font-size: 12.5px;
  font-weight: 550;
  cursor: pointer;
  transition: opacity 130ms ease, background-color 130ms ease;
}

.bs-legend-btn:hover {
  background: var(--bs-accent-soft);
}

.bs-legend-btn[aria-pressed='false'] {
  opacity: 0.42;
}

.bs-swatch {
  display: inline-block;
  flex: none;
}

.bs-swatch--bar {
  width: 11px;
  height: 9px;
  border-radius: 3px;
  background: var(--bs-plot-bar);
}

.bs-swatch--line {
  width: 14px;
  height: 2.5px;
  border-radius: 99px;
  background: var(--bs-plot-line);
}

/* Connected Channels Card */
.bs-channels {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 17px 15px 14px;
}

.bs-count-badge {
  display: inline-grid;
  place-items: center;
  min-width: 24px;
  height: 24px;
  padding: 0 6px;
  border-radius: 6px;
  background: var(--bs-accent-soft);
  color: var(--bs-accent-strong);
  font-size: 12px;
  font-weight: 700;
}

.bs-channel-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  flex: 1;
}

.bs-channel-list li {
  border-bottom: 1px solid var(--bs-line);
}

.bs-channel-list li:last-child {
  border-bottom: 0;
}

.bs-channel-row {
  display: flex;
  align-items: center;
  gap: 9px;
  min-height: 40px;
  padding: 4px 4px;
  border-radius: 8px;
  color: var(--bs-ink);
  font-size: 13.5px;
  font-weight: 550;
  text-decoration: none;
  transition: background-color 120ms ease;
}

.bs-channel-row:hover {
  background: var(--bs-accent-soft);
}

.bs-channel-row__name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bs-status-pill {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border-radius: 20px;
  font-size: 11.5px;
  font-weight: 650;
  white-space: nowrap;
}

.bs-status-pill--live {
  background: var(--bs-green-bg);
  color: var(--bs-green);
}

.bs-status-pill--warn {
  background: var(--bs-warn-bg);
  color: var(--bs-warn);
}

.bs-status-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}

.bs-manage-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  min-height: 36px;
  width: 100%;
  margin-top: 4px;
  padding: 0 12px;
  border: 1px solid var(--bs-line);
  border-radius: 9px;
  background: var(--bs-glass);
  color: var(--bs-accent-strong);
  font-size: 13px;
  font-weight: 620;
  text-decoration: none;
  box-shadow: 0 2px 3px rgba(36, 48, 79, 0.04), inset 0 1px 0 rgba(255, 255, 255, 0.25);
  transition: background-color 130ms ease, border-color 130ms ease;
}

.bs-manage-btn:hover {
  background: var(--bs-accent-soft);
  border-color: color-mix(in srgb, var(--bs-line), var(--bs-accent) 25%);
}

/* Top Performing Posts Table Card */
.bs-posts {
  overflow: hidden;
}

.bs-posts__head {
  padding: 16px 17px 12px;
  align-items: center;
}

.bs-shown-pill {
  display: inline-flex;
  align-items: center;
  min-height: 28px;
  padding: 0 10px;
  border: 1px solid transparent;
  border-radius: 7px;
  background: var(--bs-accent-soft);
  color: var(--bs-accent-strong);
  font-size: 12px;
  font-weight: 680;
  cursor: pointer;
  transition: border-color 130ms ease, background-color 130ms ease;
}

.bs-shown-pill:hover:not(.bs-shown-pill--static) {
  border-color: color-mix(in srgb, var(--bs-line), var(--bs-accent) 32%);
}

.bs-shown-pill--static {
  cursor: default;
}

.bs-table-scroll {
  overflow-x: auto;
  max-width: 100%;
}

.bs-table {
  width: 100%;
  min-width: 690px;
  border-collapse: collapse;
  font-size: 13px;
}

.bs-table thead th {
  padding: 9px 12px;
  background: var(--bs-bg);
  border-top: 1px solid var(--bs-line);
  border-bottom: 1px solid var(--bs-line);
  color: var(--bs-muted);
  font-size: 12px;
  font-weight: 620;
  text-align: left;
  white-space: nowrap;
}

.bs-table thead th:first-child,
.bs-table tbody td:first-child {
  padding-left: 17px;
}

.bs-table thead th:last-child,
.bs-table tbody td:last-child {
  padding-right: 17px;
}

.bs-table tbody td {
  padding: 11px 12px;
  border-bottom: 1px solid var(--bs-line);
  color: var(--bs-body);
  vertical-align: middle;
}

.bs-table tbody tr {
  transition: background-color 120ms ease;
}

.bs-table tbody tr:hover {
  background: color-mix(in srgb, var(--bs-accent-soft) 55%, var(--bs-surface));
}

.bs-table tbody tr:last-child td {
  border-bottom: 0;
}

.bs-sort-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
}

.bs-sort-btn--right {
  justify-content: flex-end;
}

.bs-sort-btn--active {
  color: var(--bs-accent-strong);
  font-weight: 700;
}

.bs-sort-ico {
  font-size: 11px;
  line-height: 1;
}

.bs-num {
  text-align: right !important;
}

.bs-nowrap {
  white-space: nowrap;
}

.bs-post-cell {
  max-width: 340px;
}

.bs-post-link {
  display: grid;
  gap: 2px;
  text-decoration: none;
  color: inherit;
}

a.bs-post-link:hover .bs-post-title {
  color: var(--bs-accent);
}

.bs-post-title {
  display: -webkit-box;
  -webkit-line-clamp: 1;
  -webkit-box-orient: vertical;
  overflow: hidden;
  color: var(--bs-ink);
  font-weight: 640;
  font-size: 13px;
  line-height: 1.35;
}

.bs-post-excerpt {
  display: -webkit-box;
  -webkit-line-clamp: 1;
  -webkit-box-orient: vertical;
  overflow: hidden;
  color: var(--bs-muted);
  font-size: 12px;
  line-height: 1.35;
}

.bs-channel-inline {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  white-space: nowrap;
  color: var(--bs-body);
}

.bs-eng {
  color: var(--bs-ink);
  font-weight: 620;
}

.bs-remix-btn {
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid rgba(59, 130, 246, 0.25);
  background: rgba(59, 130, 246, 0.08);
  color: #1d4ed8;
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: background 0.15s ease;
}

.bs-remix-btn:hover {
  background: rgba(59, 130, 246, 0.16);
}

:global([data-theme='dark']) .bs-remix-btn {
  background: rgba(96, 165, 250, 0.16);
  border-color: rgba(96, 165, 250, 0.3);
  color: #93c5fd;
}

.bs-pillar-select {
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  padding: 3px 8px;
  border-radius: 999px;
  border: 1px solid var(--bs-line);
  background: var(--bs-surface);
  color: var(--bs-body);
  max-width: 155px;
  cursor: pointer;
}

.bs-pillar-select:disabled {
  opacity: 0.6;
  cursor: wait;
}

.bs-table-foot {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 6px 14px;
  padding: 10px 17px 11px;
  border-top: 1px solid var(--bs-line);
  font-size: 12px;
  color: var(--bs-muted);
}

@media (max-width: 990px) {
  .bs-metrics {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .bs-insights {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (max-width: 520px) {
  .bs-metrics {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
