<template>
  <div class="bm-deep-dive">
    <!-- Sticky Liquid Glass 5-Tab Navigation -->
    <nav class="dd-tabs" aria-label="Channel deep-dive views">
      <div class="dd-tabs__list" role="tablist">
        <button
          v-for="tab in availableTabs"
          :key="tab.key"
          :id="'dd-tab-' + tab.key"
          type="button"
          role="tab"
          class="dd-tab"
          :aria-selected="activeTab === tab.key"
          :aria-controls="'dd-panel-' + tab.key"
          @click="activeTab = tab.key"
        >
          <span>{{ tab.label }}</span>
          <span v-if="tab.badge !== undefined" class="dd-tab__badge tabular-nums">{{ tab.badge }}</span>
        </button>
      </div>
    </nav>

    <p v-if="data.coverageNotice" class="text-sm text-muted-foreground" role="status">{{ data.coverageNotice }}</p>

    <!-- TAB 1: OVERVIEW -->
    <div
      v-if="activeTab === 'overview'"
      id="dd-panel-overview"
      role="tabpanel"
      aria-labelledby="dd-tab-overview"
      class="dd-panel"
    >
      <!-- 3 Hero KPI Cards (Followers, Net Follower Change, Published Content) -->
      <dl class="dd-hero-kpis" aria-label="Primary channel KPIs">
        <div class="dd-card dd-hero-kpi dd-hero-kpi--featured">
          <dt class="dd-hero-kpi__head">
            <span class="dd-hero-kpi__icon" aria-hidden="true">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
                <circle cx="9" cy="7" r="4" />
                <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
                <path d="M16 3.13a4 4 0 0 1 0 7.75" />
              </svg>
            </span>
            <button type="button" style="color:inherit;background:none;border:none;cursor:pointer;text-decoration:underline dotted;text-underline-offset:4px" @click="$emit('inspect','followers')">Followers</button>
          </dt>
          <dd class="dd-hero-kpi__val-row">
            <strong class="dd-hero-kpi__val tabular-nums">{{ metric(data.community?.followers) }}</strong>
            <span
              v-if="hasNumber(data.compare?.metrics?.followers?.deltaPct)"
              class="dd-delta"
              :data-sign="signOf(data.compare?.metrics?.followers?.deltaPct)"
            >{{ signedPercent(data.compare?.metrics?.followers?.deltaPct) }}</span>
          </dd>
          <dd class="dd-hero-kpi__sub">
            <template v-if="hasNumber(data.community?.following)">Following {{ metric(data.community?.following) }}</template>
            <template v-else>Latest observed audience</template>
          </dd>
        </div>

        <div class="dd-card dd-hero-kpi">
          <dt class="dd-hero-kpi__head">
            <span class="dd-hero-kpi__icon" aria-hidden="true">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="22 7 13.5 15.5 8.5 10.5 2 17" />
                <polyline points="16 7 22 7 22 13" />
              </svg>
            </span>
            <button type="button" style="color:inherit;background:none;border:none;cursor:pointer;text-decoration:underline dotted;text-underline-offset:4px" @click="$emit('inspect','followersDelta')">Net follower change</button>
          </dt>
          <dd class="dd-hero-kpi__val-row">
            <strong
              class="dd-hero-kpi__val tabular-nums"
              :class="deltaClass(data.community?.followersDelta)"
            >{{ signedMetric(data.community?.followersDelta) }}</strong>
          </dd>
          <dd class="dd-hero-kpi__sub">
            <template v-if="hasNumber(data.community?.cadence?.dailyFollowers)">
              Avg {{ signedMetric(data.community?.cadence?.dailyFollowers) }}/day
              <template v-if="hasNumber(data.community?.acquired)"> · +{{ metric(data.community?.acquired) }} acquired</template>
            </template>
            <template v-else-if="hasNumber(data.community?.acquired)">+{{ metric(data.community?.acquired) }} acquired in period</template>
            <template v-else>Period net change</template>
          </dd>
        </div>

        <div class="dd-card dd-hero-kpi">
          <dt class="dd-hero-kpi__head">
            <span class="dd-hero-kpi__icon" aria-hidden="true">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <rect x="3" y="3" width="18" height="18" rx="2" />
                <line x1="3" y1="9" x2="21" y2="9" />
                <line x1="9" y1="21" x2="9" y2="9" />
              </svg>
            </span>
            <button type="button" style="color:inherit;background:none;border:none;cursor:pointer;text-decoration:underline dotted;text-underline-offset:4px" @click="$emit('inspect','contentCount')">Published content</button>
          </dt>
          <dd class="dd-hero-kpi__val-row">
            <strong class="dd-hero-kpi__val tabular-nums">{{ metric(data.community?.totalContent) }}</strong>
            <span
              v-if="hasNumber(data.compare?.metrics?.contentCount?.deltaPct)"
              class="dd-delta"
              :data-sign="signOf(data.compare?.metrics?.contentCount?.deltaPct)"
            >{{ signedPercent(data.compare?.metrics?.contentCount?.deltaPct) }}</span>
          </dd>
          <dd class="dd-hero-kpi__sub">{{ contentBreakdownSummary }}</dd>
        </div>
      </dl>

      <!-- 2 Short Stacked Charts with Aligned Date Axes -->
      <div class="dd-aligned-charts">
        <article class="dd-card dd-overview__card">
          <div class="dd-head">
            <h3>Follower growth</h3>
            <span v-if="data.interval" class="dd-muted">{{ data.interval.dateFrom }} to {{ data.interval.dateTo }}</span>
          </div>
          <InteractiveComboChart
            v-if="hasFollowerSeries"
            label="Follower growth"
            :metrics="followerGrowthMetrics"
            :days="communityDays"
            legend-mode="inline"
            short-height
            fixed-axis-gutter
            tight-line-scale
            hide-readout
          />
          <div v-else class="dd-empty-inline" role="status">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
              <circle cx="12" cy="12" r="10" /><line x1="12" y1="16" x2="12" y2="12" /><line x1="12" y1="8" x2="12.01" y2="8" />
            </svg>
            <span>Daily follower history builds automatically from the date this channel was connected.</span>
          </div>
        </article>

        <article class="dd-card dd-overview__card">
          <div class="dd-head">
            <h3>Publishing activity</h3>
            <span class="dd-muted">{{ contentBreakdownSummary }}</span>
          </div>
          <InteractiveComboChart
            label="Publishing activity"
            :metrics="publishingMetrics"
            :days="communityDays"
            :details="publishingMetrics"
            legend-mode="inline"
            short-height
            fixed-axis-gutter
            :color-offset="3"
          />
        </article>
      </div>

      <!-- Follower Balance + Community Cadence -->
      <div class="dd-split">
        <article class="dd-card dd-overview__card">
          <h3>Follower balance</h3>
          <InteractiveComboChart
            v-if="hasBalanceSeries"
            label="Follower balance"
            :metrics="balanceMetrics"
            :days="communityDays"
            legend-mode="inline"
            compact-height
          />
          <div v-else class="dd-empty-inline" role="status">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
              <circle cx="12" cy="12" r="10" /><line x1="12" y1="16" x2="12" y2="12" /><line x1="12" y1="8" x2="12.01" y2="8" />
            </svg>
            <span>No daily follow/unfollow balance measurements were returned for this period.</span>
          </div>
        </article>

        <article class="dd-card dd-overview__card">
          <h3>Publishing &amp; growth cadence</h3>
          <dl class="dd-overview__cadence" aria-label="Community cadence">
            <div v-for="item in communityCadence" :key="item.label">
              <dt>{{ item.label }}</dt>
              <dd>{{ metric(item.value) }}</dd>
            </div>
          </dl>
        </article>
      </div>

      <!-- Compare Period -->
      <article v-if="data.compare" class="dd-card dd-overview__card" aria-labelledby="evolution-comparison-title">
        <div class="dd-head">
          <h3 id="evolution-comparison-title">Compare Period</h3>
          <p class="dd-muted">vs. {{ comparisonPeriod }}</p>
        </div>
        <dl class="dd-strip" aria-label="Change from the previous period">
          <div v-for="item in compareMetrics" :key="item.key" class="dd-overview__compare">
            <dt>{{ item.label }}</dt>
            <dd class="dd-overview__compare-val">
              <span>{{ metric(item.values?.current) }}</span>
              <span class="dd-delta" :data-sign="item.sign">{{ signedPercent(item.values?.deltaPct) }}</span>
            </dd>
            <dd class="dd-muted">Prev {{ metric(item.values?.previous) }}</dd>
            <dd
              v-if="item.values?.expectedAccountDays && item.values.comparedAccountDays !== item.values.expectedAccountDays"
              class="dd-muted"
            >
              Matched {{ item.values.comparedAccountDays }} of {{ item.values.expectedAccountDays }} account-days
              <template v-if="item.values.comparedAccountDays">
                · Observed totals {{ metric(item.values.observedCurrent) }} vs {{ metric(item.values.observedPrevious) }}
              </template>
            </dd>
          </div>
        </dl>
      </article>

      <!-- Account Activity (concise status when empty vs chart when measured) -->
      <article v-if="hasSection('account')" class="dd-card dd-overview__card" aria-labelledby="evolution-account-title">
        <h3 id="evolution-account-title">Account Activity</h3>
        <div v-if="!hasAccountActivityData" class="dd-empty-inline" role="status">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
            <circle cx="12" cy="12" r="10" /><line x1="12" y1="16" x2="12" y2="12" /><line x1="12" y1="8" x2="12.01" y2="8" />
          </svg>
          <span>{{ data.accountActivity?.reason || 'No profile views, website clicks, or page visits were returned for this period.' }}</span>
        </div>
        <InteractiveComboChart
          v-else
          label="Account Activity"
          :metrics="accountMetrics"
          :days="accountDays"
          compact-height
        />
      </article>
    </div>

    <!-- TAB 2: AUDIENCE -->
    <div
      v-else-if="activeTab === 'audience'"
      id="dd-panel-audience"
      role="tabpanel"
      aria-labelledby="dd-tab-audience"
      class="dd-panel"
    >
      <DemographicsPanel :data="data.demographics" />
    </div>

    <!-- TAB 3: CONTENT (Subtabs Posts / Reels / Stories / Collabs) -->
    <div
      v-else-if="activeTab === 'content'"
      id="dd-panel-content"
      role="tabpanel"
      aria-labelledby="dd-tab-content"
      class="dd-panel"
    >
      <div v-if="contentKinds.length > 1" class="dd-subtabs" role="tablist" aria-label="Content format">
        <button
          v-for="kind in contentKinds"
          :key="kind"
          type="button"
          role="tab"
          class="dd-subtab"
          :aria-selected="activeContentKind === kind"
          @click="activeContentKind = kind"
        >
          <span>{{ contentKindLabels[kind] }}</span>
          <span class="dd-subtab__count tabular-nums">{{ contentKindCount(kind) }}</span>
        </button>
      </div>

      <ContentSectionBlock
        :key="activeContentKind"
        :kind="activeContentKind"
        :group="data.contentGroups?.[activeContentKind]"
        :time-zone="timeZone"
      />
    </div>

    <!-- TAB 4: INSIGHTS (Explore Insights + List of Hashtags) -->
    <div
      v-else-if="activeTab === 'insights'"
      id="dd-panel-insights"
      role="tabpanel"
      aria-labelledby="dd-tab-insights"
      class="dd-panel"
    >
      <ExploreInsightsPanel
        :data="data.exploreInsights"
        :blog-id="blogId"
        :network="data.network"
        :time-zone="timeZone"
        :reference-date="data.interval?.dateTo"
      />
      <AutoHashtagsTable v-if="hasSection('hashtags')" :rows="data.autoHashtags ?? []" />
    </div>

    <!-- TAB 5: COMPETITORS -->
    <div
      v-else-if="activeTab === 'competitors'"
      id="dd-panel-competitors"
      role="tabpanel"
      aria-labelledby="dd-tab-competitors"
      class="dd-panel"
    >
      <section id="evolution-competitors" class="dd-section" aria-labelledby="evolution-competitors-title">
        <div class="dd-card dd-overview__competitors">
          <div>
            <h2 id="evolution-competitors-title">Competitor Benchmark</h2>
            <p class="dd-muted">Compare follower growth, posting cadence, and engagement against tracked benchmark accounts.</p>
          </div>
          <router-link class="dd-overview__link" :to="{ path: '/evolution/competitors', query: { blogId } }">
            Open Competitor Benchmark
          </router-link>
        </div>
      </section>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { EvolutionCompareSummary, EvolutionContentGroup, EvolutionDeepDiveData, EvolutionDeepDiveSectionKey } from '@/types/api';
import AutoHashtagsTable from './AutoHashtagsTable.vue';
import ContentSectionBlock from './ContentSectionBlock.vue';
import DemographicsPanel from './DemographicsPanel.vue';
import ExploreInsightsPanel from './ExploreInsightsPanel.vue';
import InteractiveComboChart from './InteractiveComboChart.vue';
import { hasNumber, metric, signedPercent, type ChartMetric } from './analytics';
import './deepDive.css';

defineEmits<{ inspect:[field:string] }>();
const props = defineProps<{ data: EvolutionDeepDiveData; blogId: number; timeZone?: string }>();

type TabKey = 'overview' | 'audience' | 'content' | 'insights' | 'competitors';
type ContentKind = EvolutionContentGroup['kind'];

const activeTab = ref<TabKey>('overview');
const contentKindLabels: Record<ContentKind, string> = {
  posts: 'Posts',
  reels: 'Reels',
  stories: 'Stories',
  collabs: 'Collabs'
};

const hasSection = (key: EvolutionDeepDiveSectionKey) => props.data.sections.includes(key);

const contentKinds = computed<ContentKind[]>(() => {
  const order: ContentKind[] = ['posts', 'reels', 'stories', 'collabs'];
  const present = order.filter((kind) => hasSection(kind) && Boolean(props.data.contentGroups?.[kind]));
  return present.length ? present : ['posts'];
});

const activeContentKind = ref<ContentKind>('posts');
watch(
  contentKinds,
  (kinds) => {
    if (!kinds.includes(activeContentKind.value)) {
      activeContentKind.value = kinds[0] ?? 'posts';
    }
  },
  { immediate: true }
);

function contentKindCount(kind: ContentKind): number {
  const group = props.data.contentGroups?.[kind];
  return group?.summary?.count ?? group?.items?.length ?? 0;
}

const availableTabs = computed<Array<{ key: TabKey; label: string; badge?: number }>>(() => {
  const tabs: Array<{ key: TabKey; label: string; badge?: number }> = [
    { key: 'overview', label: 'Overview' },
    { key: 'audience', label: 'Audience' },
    {
      key: 'content',
      label: 'Content',
      badge: hasNumber(props.data.community?.totalContent) ? props.data.community?.totalContent : undefined
    },
    { key: 'insights', label: 'Insights' }
  ];
  if (hasSection('competitors')) {
    tabs.push({ key: 'competitors', label: 'Competitors' });
  }
  return tabs;
});

watch(availableTabs, (tabs) => {
  if (!tabs.some((tab) => tab.key === activeTab.value)) {
    activeTab.value = 'overview';
  }
});

const signOf = (value: number | null | undefined) =>
  hasNumber(value) && value !== 0 ? (value > 0 ? 'up' : 'down') : undefined;

function signedMetric(value: number | null | undefined): string {
  if (!hasNumber(value)) return '-';
  return (value > 0 ? '+' : '') + metric(value);
}

function deltaClass(value: number | null | undefined): string {
  if (!hasNumber(value) || value === 0) return '';
  return value > 0 ? 'dd-hero-kpi__val--up' : 'dd-hero-kpi__val--down';
}

const contentBreakdownSummary = computed(() => {
  const parts: string[] = [];
  const c = props.data.community;
  if (hasNumber(c?.postsCount)) parts.push(`${metric(c.postsCount)} Posts`);
  if (hasNumber(c?.reelsCount) && (c.reelsCount > 0 || hasSection('reels'))) parts.push(`${metric(c.reelsCount)} Reels`);
  if (hasNumber(c?.storiesCount) && (c.storiesCount > 0 || hasSection('stories'))) parts.push(`${metric(c.storiesCount)} Stories`);
  const collabsCount = props.data.contentGroups?.collabs?.summary?.count;
  if (hasNumber(collabsCount) && collabsCount > 0) parts.push(`${metric(collabsCount)} Collabs`);
  return parts.length ? parts.join(' · ') : 'Published in selected period';
});

const communityDays = computed(() => (props.data.community?.dailySeries ?? []).map(({ date, followersObserved, ...values }) => ({
  date,
  values: { ...values, followers: followersObserved ? values.followers : null }
})));

const hasFollowerSeries = computed(() =>
  communityDays.value.some((day) => hasNumber(day.values.followers))
);

const followerGrowthMetrics = computed<ChartMetric[]>(() => [
  { key: 'followers', label: 'Followers', value: props.data.community?.followers, kind: 'line' }
]);

const publishingMetrics = computed<ChartMetric[]>(() => {
  const data = props.data.community;
  const list: ChartMetric[] = [
    { key: 'totalContent', label: 'Total content', value: data?.totalContent, kind: 'line' },
    { key: 'postsCount', label: 'Posts', value: data?.postsCount, kind: 'bar' }
  ];
  if (hasSection('reels') || (data?.reelsCount ?? 0) > 0) {
    list.push({ key: 'reelsCount', label: 'Reels', value: data?.reelsCount, kind: 'bar' });
  }
  if (hasSection('stories') || (data?.storiesCount ?? 0) > 0) {
    list.push({ key: 'storiesCount', label: 'Stories', value: data?.storiesCount, kind: 'bar' });
  }
  return list;
});

const balanceMetrics = computed<ChartMetric[]>(() => [
  { key: 'acquired', label: 'Acquired', value: props.data.community?.acquired, kind: 'bar' },
  { key: 'lost', label: 'Lost', value: props.data.community?.lost, kind: 'line' }
]);

const hasBalanceSeries = computed(() =>
  communityDays.value.some((day) => hasNumber(day.values.acquired) || hasNumber(day.values.lost))
);

const communityCadence = computed(() => {
  const data = props.data.community?.cadence;
  return [
    { label: 'Daily followers', value: data?.dailyFollowers },
    { label: 'Followers/post', value: data?.followersPerPost },
    { label: 'Daily posts', value: data?.dailyPosts },
    { label: 'Posts/week', value: data?.postsPerWeek }
  ];
});

const accountMetrics = computed<ChartMetric[]>(() => {
  const data = props.data.accountActivity;
  return [
    { key: 'profileViews', label: 'Profile views', value: data?.profileViews, kind: 'bar' },
    { key: 'websiteClicks', label: 'Website clicks', value: data?.websiteClicks, kind: 'line' },
    { key: 'pageVisits', label: 'Page visits', value: data?.pageVisits, kind: 'line' }
  ];
});

const accountDays = computed(() => (props.data.accountActivity?.dailySeries ?? []).map(({ date, ...values }) => ({ date, values })));

const hasAccountActivityData = computed(() => {
  const a = props.data.accountActivity;
  if (!a?.available) return false;
  if (hasNumber(a.profileViews) || hasNumber(a.websiteClicks) || hasNumber(a.pageVisits)) return true;
  return accountDays.value.some((day) =>
    hasNumber(day.values.profileViews) || hasNumber(day.values.websiteClicks) || hasNumber(day.values.pageVisits)
  );
});

const compareLabels: Record<keyof EvolutionCompareSummary['metrics'], string> = {
  impressions: 'Impressions', reach: 'Reach', interactions: 'Interactions', followers: 'Followers', contentCount: 'Content count'
};
const compareMetrics = computed(() => (Object.keys(compareLabels) as Array<keyof typeof compareLabels>).map((key) => {
  const values = props.data.compare?.metrics?.[key];
  const delta = values?.deltaPct;
  const label = values?.unit === 'views' ? 'Views' : values?.unit === 'pageviews' ? 'Pageviews' : compareLabels[key];
  return { key, label, values, sign: hasNumber(delta) && delta !== 0 ? delta > 0 ? 'up' : 'down' : undefined };
}));

const comparisonPeriod = computed(() => {
  const comparison = props.data.compare;
  return comparison ? comparison.dateFrom + ' to ' + comparison.dateTo : undefined;
});
</script>

<style scoped>
/* Liquid Glass Sticky 5-Tab Bar */
.dd-tabs {
  position: sticky;
  top: 72px;
  z-index: 12;
  padding: 5px;
  border-radius: 13px;
  border: 1px solid var(--bs-line, var(--bm-divider));
  background: var(--bs-glass, rgba(255, 255, 255, 0.82));
  backdrop-filter: blur(18px) saturate(145%);
  -webkit-backdrop-filter: blur(18px) saturate(145%);
  box-shadow: 0 4px 14px rgba(15, 23, 42, 0.05);
}

.dd-tabs__list {
  display: flex;
  gap: 4px;
  overflow-x: auto;
  scrollbar-width: none;
}
.dd-tabs__list::-webkit-scrollbar { display: none; }

.dd-tab {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-height: 36px;
  padding: 0 14px;
  border: 0;
  border-radius: 9px;
  background: transparent;
  color: var(--bs-body, var(--bm-text-muted));
  font-size: 0.84rem;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 130ms ease, color 130ms ease;
}

.dd-tab:hover {
  background: color-mix(in srgb, var(--bs-accent-soft, var(--bm-subtle)) 70%, transparent);
  color: var(--bs-ink, var(--bm-text));
}

.dd-tab[aria-selected='true'] {
  background: var(--bs-accent-soft, var(--bm-accent-soft));
  color: var(--bs-accent-strong, var(--bm-accent));
  font-weight: 720;
}

.dd-tab__badge {
  padding: 1px 6px;
  border-radius: 99px;
  background: color-mix(in srgb, var(--bs-accent, var(--bm-accent)) 14%, transparent);
  color: inherit;
  font-size: 0.72rem;
  font-weight: 700;
}

.dd-panel {
  display: grid;
  gap: 14px;
  min-width: 0;
}

/* 3 Hero KPI Cards */
.dd-hero-kpis {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 13px;
}

.dd-hero-kpi {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-height: 112px;
  padding: 15px 16px !important;
}

.dd-hero-kpi--featured {
  background: linear-gradient(138deg, var(--bs-accent-soft, var(--bm-accent-soft)), var(--bs-surface, var(--bm-elevated)) 92%) !important;
  border-color: color-mix(in srgb, var(--bs-line, var(--bm-divider)), var(--bs-accent, var(--bm-accent)) 18%) !important;
}

.dd-hero-kpi__head {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 0.8125rem;
  font-weight: 630;
  color: var(--bs-body, var(--bm-text-muted));
}

.dd-hero-kpi__icon {
  display: inline-grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border-radius: 8px;
  background: var(--bs-accent-soft, var(--bm-accent-soft));
  color: var(--bs-accent, var(--bm-accent));
}

.dd-hero-kpi__val-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.dd-hero-kpi__val {
  font-size: clamp(24px, 2.3vw, 34px);
  line-height: 1.15;
  font-weight: 740;
  letter-spacing: -0.045em;
  color: var(--bs-ink, var(--bm-text));
}

.dd-hero-kpi__val--up { color: var(--bs-green, var(--bm-success-text)); }
.dd-hero-kpi__val--down { color: var(--bm-danger-text); }

.dd-hero-kpi__sub {
  font-size: 0.78rem;
  color: var(--bs-muted, var(--bm-text-muted));
  line-height: 1.35;
}

/* Aligned Short Charts */
.dd-aligned-charts {
  display: grid;
  gap: 12px;
}

.dd-overview__card { display: grid; gap: 10px; }

.dd-empty-inline {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid var(--bs-line, var(--bm-divider));
  background: var(--bs-bg, var(--bm-subtle));
  color: var(--bs-muted, var(--bm-text-muted));
  font-size: 0.8125rem;
}
.dd-empty-inline svg { flex: none; }

.dd-overview__cadence {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
.dd-overview__cadence > div {
  padding: 10px 12px;
  border: 1px solid var(--bs-line, var(--bm-divider));
  border-radius: 10px;
  background: var(--bs-bg, var(--bm-subtle));
}
.dd-overview__cadence dt { color: var(--bs-muted, var(--bm-text-muted)); font-size: 0.75rem; }
.dd-overview__cadence dd { font-size: 1.05rem; font-weight: 720; margin-top: 2px; color: var(--bs-ink, var(--bm-text)); }

.dd-overview__compare { display: grid; gap: 2px; align-content: start; }
.dd-overview__compare-val {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.dd-overview__compare dd.dd-muted { font-size: 0.75rem; font-weight: 450; }

/* Content Subtabs */
.dd-subtabs {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.dd-subtab {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-height: 36px;
  padding: 0 14px;
  border: 1px solid var(--bs-line, var(--bm-divider));
  border-radius: 10px;
  background: var(--bs-surface, var(--bm-elevated));
  color: var(--bs-body, var(--bm-text-muted));
  font-size: 0.8125rem;
  font-weight: 620;
  cursor: pointer;
  transition: border-color 130ms ease, background-color 130ms ease, color 130ms ease;
}

.dd-subtab:hover {
  border-color: color-mix(in srgb, var(--bs-line, var(--bm-divider)), var(--bs-accent, var(--bm-accent)) 30%);
  color: var(--bs-ink, var(--bm-text));
}

.dd-subtab[aria-selected='true'] {
  background: var(--bs-accent-soft, var(--bm-accent-soft));
  border-color: color-mix(in srgb, var(--bs-line, var(--bm-divider)), var(--bs-accent, var(--bm-accent)) 45%);
  color: var(--bs-accent-strong, var(--bm-accent));
  font-weight: 720;
}

.dd-subtab__count {
  padding: 1px 6px;
  border-radius: 99px;
  background: color-mix(in srgb, var(--bs-accent, var(--bm-accent)) 12%, transparent);
  font-size: 0.72rem;
  font-weight: 700;
}

.dd-overview__competitors {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 12px 16px;
}
.dd-overview__link {
  display: inline-flex;
  align-items: center;
  min-height: 38px;
  padding: 0 15px;
  border-radius: 9px;
  border: 1px solid #3956d1;
  background: linear-gradient(180deg, #546ff0, #3d58d6);
  color: #ffffff;
  font-size: 0.8125rem;
  font-weight: 650;
  text-decoration: none;
  box-shadow: 0 3px 8px rgba(57, 79, 205, 0.22), inset 0 1px 0 rgba(255, 255, 255, 0.25);
}
.dd-overview__link:hover {
  background: linear-gradient(180deg, #5e78f4, #425de0);
}

@media (max-width: 820px) {
  .dd-hero-kpis {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
