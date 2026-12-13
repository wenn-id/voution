<template>
  <section class="dd-section" aria-labelledby="evolution-insights-title">
    <div class="dd-head">
      <h2 id="evolution-insights-title">Explore Insights</h2>
      <p v-if="data" class="dd-muted">Sample size {{ metric(data.sampleSize) }} · Median {{ data.scoreUnit || 'score' }} {{ metric(data.medianScore) }}</p>
    </div>

    <div v-if="!data" class="dd-card dd-insights__empty-note" role="status">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
        <circle cx="12" cy="12" r="10" /><line x1="12" y1="16" x2="12" y2="12" /><line x1="12" y1="8" x2="12.01" y2="8" />
      </svg>
      <span>Insights are unavailable for this period.</span>
    </div>

    <template v-else>
      <div class="dd-split">
        <article class="dd-card dd-insights__card">
          <div class="dd-head">
            <h3>Best Time to Post Heatmap</h3>
            <p v-if="timeZone" class="dd-muted">{{ timeZone }}</p>
          </div>
          <table class="dd-insights__heatmap" aria-label="Average performance by day and four-hour block">
            <thead>
              <tr>
                <th scope="col">Day</th>
                <th v-for="hour in hours" :key="hour" scope="col" :title="hourRange(hour)">{{ pad(hour) }}h</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="day in grid" :key="day.label">
                <th scope="row">{{ day.label }}</th>
                <td
                  v-for="cell in day.cells"
                  :key="cell.hour"
                  :class="{ 'dd-insights__heatmap-best': cell.best, 'dd-insights__heatmap-filled': cell.intensity > 0 }"
                  :style="{ '--heat': cell.intensity + '%' }"
                  :title="cell.description"
                >
                  <span aria-hidden="true">{{ compactMetric(cell.score) }}</span>
                  <span class="sr-only">{{ cell.description }}</span>
                </td>
              </tr>
            </tbody>
          </table>
          <p class="dd-muted">Avg. {{ data.scoreUnit || 'score' }} per item. Hover any cell to inspect exact post sample count.</p>
        </article>

        <article class="dd-card dd-insights__card">
          <h3>Key Takeaways</h3>
          <div v-if="data.bestSlot" class="dd-insights__best">
            <div class="dd-insights__best-top">
              <span class="dd-insights__best-tag">Highest average slot</span>
              <span
                class="dd-insights__sample-badge"
                :class="{ 'dd-insights__sample-badge--low': (data.bestSlot.count ?? 0) < 3 }"
              >
                n={{ metric(data.bestSlot.count) }} {{ data.bestSlot.count === 1 ? 'post' : 'posts' }}
                <template v-if="(data.bestSlot.count ?? 0) < 3"> · Small sample</template>
              </span>
            </div>
            <p v-if="data.timingEvidence?.sample" class="dd-muted">
              Later weeks, {{ data.timingEvidence.sample }} posts. Median lift {{ data.timingEvidence.lift?.toFixed(1) }}%
              against other slots at 24 hours. Range {{ data.timingEvidence.spread?.map(n=>n.toFixed(1)+'%').join(' to ') }}.
            </p>
            <p v-else class="dd-muted">Scheduling advice needs comparable posts in later weeks.</p>
            <strong>{{ data.bestSlot.dayLabel }} {{ data.bestSlot.hourRange }}</strong>
            <div class="dd-insights__best-foot">
              <span class="dd-muted">
                Avg. {{ data.scoreUnit }} {{ metric(data.bestSlot.avgScore) }} based on {{ metric(data.bestSlot.count) }} {{ data.bestSlot.count === 1 ? 'post' : 'posts' }}
              </span>
              <button
                v-if="blogId && data.timingEvidence?.supported && data.bestSlot.count >= 3 && data.bestSlot.avgScore > 0"
                type="button"
                class="dd-insights__action-btn"
                @click="scheduleBestSlot"
              >
                Schedule on best slot
              </button>
            </div>
          </div>
          <ul v-if="data.takeaways?.length" class="dd-insights__takeaways" aria-label="Key takeaways">
            <li v-for="(takeaway, index) in data.takeaways" :key="index">{{ takeaway }}</li>
          </ul>
          <p v-else class="dd-empty">Not enough posts yet to extract automated takeaways.</p>
        </article>
      </div>

      <div class="dd-grid">
        <article class="dd-card dd-insights__card">
          <h3>Format Winners</h3>
          <p class="dd-muted">Lift vs. channel median {{ data.scoreUnit }}.</p>
          <ul v-if="data.formatWinners?.length" class="dd-insights__ranking">
            <li v-for="item in data.formatWinners" :key="item.format">
              <div>
                <strong>{{ item.format }}</strong>
                <p class="dd-muted">
                  n={{ metric(item.count) }} items · Avg. {{ data.scoreUnit }} {{ metric(item.avgScore) }} · ER {{ metric(item.avgEngagementRate, '%') }}
                </p>
              </div>
              <span class="dd-delta" :data-sign="sign(item.liftPct)">{{ signedPercent(item.liftPct) }}</span>
            </li>
          </ul>
          <p v-else class="dd-empty">No format comparisons available.</p>
        </article>

        <article class="dd-card dd-insights__card">
          <h3>Duration Sweet Spot</h3>
          <div v-if="!hasDurationData" class="dd-insights__empty-inline" role="status">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
              <circle cx="12" cy="12" r="10" /><line x1="12" y1="16" x2="12" y2="12" /><line x1="12" y1="8" x2="12.01" y2="8" />
            </svg>
            <span>No video duration measurements were returned for this period.</span>
          </div>
          <table v-else class="bm-table dd-insights__duration">
            <thead>
              <tr>
                <th scope="col">Duration</th>
                <th scope="col">Avg. views</th>
                <th v-if="data.scoreUnit !== 'views'" scope="col">Avg. {{ data.scoreUnit }}</th>
                <th scope="col">Retention</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="item in duration" :key="item.bucket">
                <th scope="row">
                  {{ item.bucket }}
                  <span class="dd-muted">n={{ metric(item.count) }}</span>
                </th>
                <td>
                  {{ metric(data.scoreUnit === 'views' ? item.avgScore : null) }}
                  <span v-if="data.scoreUnit === 'views' && hasNumber(item.avgScore)" class="dd-insights__track" aria-hidden="true">
                    <i :style="{ width: durationScoreWidth(item.avgScore) }"></i>
                  </span>
                </td>
                <td v-if="data.scoreUnit !== 'views'">
                  {{ metric(item.avgScore) }}
                  <span v-if="hasNumber(item.avgScore)" class="dd-insights__track" aria-hidden="true">
                    <i :style="{ width: durationScoreWidth(item.avgScore) }"></i>
                  </span>
                </td>
                <td>
                  {{ metric(item.avgRetentionPct, '%') }}
                  <span v-if="hasNumber(item.avgRetentionPct)" class="dd-insights__track dd-insights__track--ret" aria-hidden="true">
                    <i :style="{ width: Math.max(0, Math.min(100, item.avgRetentionPct)) + '%' }"></i>
                  </span>
                </td>
              </tr>
            </tbody>
          </table>
        </article>

        <article class="dd-card dd-insights__card">
          <h3>Top Hashtag Lift</h3>
          <p class="dd-muted">Median {{ data.scoreUnit }} lift against other posts of the same account, format and age. Each group needs at least three posts.</p>
          <ul v-if="data.hashtagLift?.length" class="dd-insights__ranking dd-insights__scroll">
            <li v-for="item in data.hashtagLift" :key="item.hashtag">
              <div>
                <strong>{{ item.hashtag }}</strong>
                <p class="dd-muted">n={{ metric(item.postsCount) }} posts · Avg. {{ data.scoreUnit }} {{ metric(item.avgScore) }}</p>
              </div>
              <span class="dd-delta" :data-sign="sign(item.liftPct)">{{ signedPercent(item.liftPct) }}</span>
            </li>
          </ul>
          <p v-else class="dd-empty">No hashtag lift measurements available.</p>
        </article>

        <article class="dd-card dd-insights__card">
          <div class="dd-head">
            <h3>Outliers</h3>
            <span class="dd-muted">Includes post age</span>
          </div>
          <p class="dd-muted">Newer posts have had less time to accumulate lifetime {{ data.scoreUnit || 'reach' }}.</p>
          <div class="dd-insights__outlier-groups">
            <div v-for="group in outliers" :key="group.title" class="dd-insights__outlier-group">
              <h4>{{ group.title }}</h4>
              <p v-if="!group.items.length" class="dd-empty">No outliers in this group.</p>
              <ul v-else class="dd-insights__outliers">
                <li v-for="item in group.items" :key="item.id">
                  <ContentThumbnail :src="item.thumbnailUrl" size="sm" />
                  <div class="dd-insights__outlier-body">
                    <a
                      v-if="httpUrl(item.permalink)"
                      :href="httpUrl(item.permalink)"
                      target="_blank"
                      rel="noopener noreferrer"
                      class="dd-insights__outlier-title"
                      :title="item.title || 'Untitled'"
                    >{{ compactCaption(item.title) }}</a>
                    <strong v-else class="dd-insights__outlier-title" :title="item.title || 'Untitled'">
                      {{ compactCaption(item.title) }}
                    </strong>
                    <p class="dd-muted">
                      {{ publicationParts(publicationLabel(item.publishedAt, null, timeZone)).date }}
                      <span v-if="postAgeLabel(item.publishedAt)" class="dd-insights__age-pill">{{ postAgeLabel(item.publishedAt) }}</span>
                      · {{ item.format }} · {{ item.metricLabel }} {{ metric(item.value) }} ({{ metric(item.multiplier, '×') }})
                    </p>
                  </div>
                  <button
                    v-if="blogId && group.isTop"
                    type="button"
                    class="dd-insights__action-btn dd-insights__action-btn--sm"
                    @click="remixOutlier(item)"
                  >
                    Remix
                  </button>
                </li>
              </ul>
            </div>
          </div>
        </article>
      </div>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { useRouter } from 'vue-router';
import type { EvolutionExploreInsights, EvolutionInsightOutlier, NetworkKey } from '@/types/api';
import ContentThumbnail from './ContentThumbnail.vue';
import { buildPlannerRemixQuery, compactCaption, hasNumber, httpUrl, metric, nextLocalDateTimeForSlot, postAgeLabel as computePostAgeLabel, publicationLabel, publicationParts, signedPercent } from './analytics';

const props = defineProps<{
  data?: EvolutionExploreInsights;
  blogId?: number;
  network?: NetworkKey;
  timeZone?: string;
  referenceDate?: string;
}>();
const router = useRouter();
const hours = [0, 4, 8, 12, 16, 20];
const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const pad = (hour: number) => String(hour).padStart(2, '0');
const hourRange = (hour: number) => pad(hour) + ':00-' + pad(hour + 4) + ':00';
const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });
const compactMetric = (value: number | null | undefined) => hasNumber(value) ? compact.format(value) : '-';
const sign = (value: number | null) => hasNumber(value) && value !== 0 ? value > 0 ? 'up' : 'down' : undefined;

const postAgeLabel = (publishedAt: string) => computePostAgeLabel(publishedAt, props.referenceDate);

const grid = computed(() => {
  const cells = props.data?.bestTimeHeatmap ?? [];
  const best = props.data?.bestSlot;
  const hourStarts = cells.some((cell) => cell.hourBlock > 5);
  const dayLabels = [...weekdays.slice(1), weekdays[0]];
  const cellBySlot = new Map(cells.map((cell) => [
    (cell.dayOfWeek % 7) + '|' + (hourStarts ? cell.hourBlock : cell.hourBlock * 4), cell
  ]));
  const peak = Math.max(1, ...cells.map((cell) => cell.avgScore).filter(hasNumber));
  const bestHour = best?.hourRange.match(/^\s*(\d{1,2})/);
  return dayLabels.map((label) => ({
    label,
    cells: hours.map((hour) => {
      const dayOfWeek = weekdays.indexOf(label);
      const cell = cellBySlot.get(dayOfWeek + '|' + hour);
      const score = cell?.avgScore;
      const isBest = best?.dayLabel.slice(0, 3).toLowerCase() === label.toLowerCase() && !!bestHour && Number(bestHour[1]) === hour;
      const description = label + ' ' + hourRange(hour) + ' · ' + (cell?.scoreUnit ?? props.data?.scoreUnit ?? 'Score')
        + ' ' + metric(score) + ' · n=' + metric(cell?.count) + ' posts' + (isBest ? ' · Highest avg slot' : '');
      return { hour, score, best: isBest, intensity: hasNumber(score) ? 14 + 44 * Math.max(0, score) / peak : 0, description };
    })
  }));
});

const buckets = ['<15s', '15-30s', '30-60s', '60s+'] as const;
const duration = computed(() => buckets.map((bucket) =>
  props.data?.durationSweetSpot?.find((item) => item.bucket === bucket)
    ?? { bucket, count: null, avgScore: null, avgRetentionPct: null }
));
const hasDurationData = computed(() =>
  (props.data?.durationSweetSpot ?? []).some((item) => (item.count ?? 0) > 0 || hasNumber(item.avgScore))
);
const durationPeak = computed(() => Math.max(1, ...duration.value.map((item) => item.avgScore).filter(hasNumber)));
const durationScoreWidth = (score: number) => Math.max(0, score) / durationPeak.value * 100 + '%';
const outliers = computed(() => [
  { title: 'Top Winners', isTop: true, items: props.data?.outliers?.top ?? [] },
  { title: 'Underperforming', isTop: false, items: props.data?.outliers?.underperforming ?? [] }
]);

async function scheduleBestSlot(): Promise<void> {
  if (!props.blogId || !props.data?.bestSlot) return;
  const slot = props.data.bestSlot;
  const scheduledAt = nextLocalDateTimeForSlot(slot.dayLabel, slot.hourRange);
  const net = props.network || 'instagram';
  const query = buildPlannerRemixQuery({
    blogId: props.blogId,
    network: net,
    scheduledAt,
    aiPrompt: `Draft an engaging ${net} post scheduled for our best performing ${slot.dayLabel} ${slot.hourRange} slot.`,
    sourceNote: `Best slot: ${slot.dayLabel} ${slot.hourRange} (n=${slot.count})`
  });
  await router.push({ path: '/planner', query });
}

async function remixOutlier(item: EvolutionInsightOutlier): Promise<void> {
  if (!props.blogId) return;
  const slot = props.data?.bestSlot;
  const scheduledAt = slot ? nextLocalDateTimeForSlot(slot.dayLabel, slot.hourRange) : undefined;
  const net = props.network || 'instagram';
  const title = compactCaption(item.title);
  const query = buildPlannerRemixQuery({
    blogId: props.blogId,
    network: net,
    scheduledAt,
    aiPrompt: `Create a fresh ${item.format} sequel for ${net} inspired by our ${item.multiplier}x breakout post: "${title}". Keep a punchy hook and clear CTA.`,
    sourceNote: `Breakout ${item.multiplier}x median: ${title}`
  });
  await router.push({ path: '/planner', query });
}
</script>

<style scoped>
.dd-insights__card { display: grid; gap: 10px; align-content: start; min-width: 0; }
.dd-insights__empty-note,
.dd-insights__empty-inline {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 0.8125rem;
  color: var(--bs-muted, var(--bm-text-muted));
}
.dd-insights__empty-inline {
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--bs-bg, var(--bm-subtle));
  border: 1px solid var(--bs-line, var(--bm-divider));
}
.dd-insights__best {
  display: grid;
  gap: 4px;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid color-mix(in srgb, var(--dd-series-1, #3759e8) 32%, var(--bs-line, var(--bm-divider)));
  background: color-mix(in srgb, var(--dd-series-1, #3759e8) 7%, var(--bs-surface, var(--bm-elevated)));
  font-size: 0.8125rem;
}
.dd-insights__best-top {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 6px;
}
.dd-insights__best-foot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.dd-insights__action-btn {
  padding: 5px 11px;
  border-radius: 999px;
  border: 1px solid color-mix(in srgb, var(--dd-series-1, #3759e8) 32%, var(--bs-line, var(--bm-divider)));
  background: color-mix(in srgb, var(--dd-series-1, #3759e8) 10%, var(--bs-surface, var(--bm-elevated)));
  color: var(--bs-accent-strong, var(--dd-series-1, #3759e8));
  font: inherit;
  font-size: 0.75rem;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
}
.dd-insights__action-btn:hover {
  background: color-mix(in srgb, var(--dd-series-1, #3759e8) 18%, var(--bs-surface, var(--bm-elevated)));
}
.dd-insights__action-btn--sm {
  padding: 4px 10px;
  font-size: 0.72rem;
  align-self: center;
  margin-left: auto;
}
.dd-insights__best-tag {
  font-size: 0.6875rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--bs-accent-strong, var(--dd-series-1, #3759e8));
}
.dd-insights__sample-badge {
  padding: 1px 7px;
  border-radius: 99px;
  background: var(--bs-accent-soft, var(--bm-accent-soft));
  color: var(--bs-accent-strong, var(--bm-accent));
  font-size: 0.7rem;
  font-weight: 680;
}
.dd-insights__sample-badge--low {
  background: var(--bs-warn-bg, var(--bm-warning-bg));
  color: var(--bs-warn, var(--bm-warning-text));
}

.dd-insights__takeaways { display: grid; gap: 7px; list-style: none; font-size: 0.8125rem; line-height: 1.45; }
.dd-insights__takeaways li {
  border-inline-start: 2.5px solid var(--dd-series-1, #3759e8);
  padding-inline-start: 10px;
  overflow-wrap: anywhere;
}

.dd-insights__heatmap { width: 100%; table-layout: fixed; border-spacing: 3px; font-size: 0.75rem; }
.dd-insights__heatmap th { color: var(--bs-muted, var(--bm-text-muted)); font-weight: 600; text-align: center; padding-bottom: 2px; }
.dd-insights__heatmap td {
  height: 29px;
  padding: 0 2px;
  border-radius: 6px;
  text-align: center;
  background: var(--bs-bg, var(--bm-subtle));
  color: var(--bs-muted, var(--bm-text-muted));
  font-weight: 500;
}
.dd-insights__heatmap td.dd-insights__heatmap-filled {
  background: color-mix(in srgb, var(--dd-series-1, #3759e8) var(--heat), var(--bs-bg, var(--bm-subtle)));
  color: var(--bs-ink, var(--bm-text));
  font-weight: 650;
}
.dd-insights__heatmap td.dd-insights__heatmap-best {
  outline: 2px solid var(--dd-series-1, #3759e8);
  outline-offset: -1px;
}

.dd-insights__scroll { max-height: 215px; overflow-y: auto; }
.dd-insights__ranking, .dd-insights__outliers { list-style: none; }
.dd-insights__ranking li {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  padding-block: 6px;
  border-bottom: 1px solid var(--bs-line, var(--bm-divider));
  font-size: 0.8125rem;
}
.dd-insights__ranking li:last-child, .dd-insights__outliers li:last-child { border-bottom: 0; }
.dd-insights__ranking li .dd-delta { white-space: nowrap; }

.dd-insights__outlier-groups { display: grid; gap: 10px; }
.dd-insights__outlier-group { display: grid; gap: 6px; }
.dd-insights__outliers li {
  display: flex;
  align-items: center;
  gap: 8px;
  padding-block: 6px;
  border-bottom: 1px solid var(--bs-line, var(--bm-divider));
  font-size: 0.8125rem;
}
.dd-insights__outlier-body { min-width: 0; flex: 1; display: grid; gap: 2px; }
.dd-insights__outlier-title {
  display: -webkit-box;
  -webkit-line-clamp: 1;
  -webkit-box-orient: vertical;
  overflow: hidden;
  font-weight: 620;
  color: var(--bs-ink, var(--bm-text));
  text-decoration: none;
}
a.dd-insights__outlier-title { color: var(--bs-accent, var(--bm-accent)); }
a.dd-insights__outlier-title:hover { text-decoration: underline; }

.dd-insights__age-pill {
  display: inline-block;
  margin-inline: 3px;
  padding: 0 5px;
  border-radius: 5px;
  background: var(--bs-bg, var(--bm-subtle));
  border: 1px solid var(--bs-line, var(--bm-divider));
  font-size: 0.6875rem;
  font-weight: 620;
  color: var(--bs-body, var(--bm-text));
}

.dd-insights__duration { table-layout: fixed; }
.dd-insights__duration :is(td, th) { padding: 6px 6px; overflow-wrap: anywhere; }
.dd-insights__duration span.dd-muted { display: block; font-size: 0.7rem; }
.dd-insights__track {
  display: block;
  margin-top: 4px;
  height: 5px;
  border-radius: 99px;
  background: var(--bs-bg, var(--bm-subtle));
  overflow: hidden;
}
.dd-insights__track i {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--dd-series-1, #3759e8);
}
.dd-insights__track--ret i {
  background: var(--dd-series-2, #10b981);
}
</style>
