<template>
  <div class="bm-ic-wrap" :class="{ 'bm-ic-wrap--liquid': liquidStyle }">
    <div v-if="activePoint" class="bm-ic-readout tabular-nums">
      <select
        :value="pointIndex"
        class="bm-ic-readout__date"
        aria-label="Day shown in chart"
        @change="selectDay"
      >
        <option v-for="(day, index) in series" :key="day.date" :value="index">
          {{ liquidStyle ? shortDayLabel(day.date) : day.date }}
        </option>
      </select>
      <div class="bm-ic-readout__metrics" aria-live="polite">
        <span v-if="showBars">
          {{ barLabel }} <strong>{{ activePoint.impressions === null ? '-' : activePoint.impressions.toLocaleString() }}</strong>
        </span>
        <span v-if="showLine">
          Reach <strong>{{ activePoint.reach === null ? '-' : activePoint.reach.toLocaleString() }}</strong>
        </span>
        <span v-if="activePoint.measured === false" class="bm-ic-readout__nodata">No data recorded for this day</span>
        <span
          v-if="!liquidStyle || activePoint.followersObserved !== false"
          :title="activePoint.followersAsOf ? `Last observed ${activePoint.followersAsOf}` : undefined"
        >
          Followers <strong>{{ activePoint.followersObserved === false ? '-' : activePoint.followers.toLocaleString() }}</strong>
        </span>
      </div>
    </div>

    <div ref="plotBox" class="bm-ic-svg-box">
      <svg
        :viewBox="`0 0 ${width} ${height}`"
        class="bm-ic-svg"
        role="group"
        :aria-label="`Interactive daily ${barLabel} and reach chart`"
        @pointerleave="activeIdx = null"
      >
        <defs>
          <linearGradient :id="gradId" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="var(--bm-chart-line)" :stop-opacity="liquidStyle ? 0.1 : 0.16" />
            <stop offset="100%" stop-color="var(--bm-chart-line)" stop-opacity="0.0" />
          </linearGradient>
        </defs>

        <!-- Subtle horizontal reference lines -->
        <g v-for="level in gridLevels" :key="level" aria-hidden="true">
          <line
            :x1="plotLeft"
            :x2="plotRight"
            :y1="valY(maxVal * level)"
            :y2="valY(maxVal * level)"
            stroke="var(--bm-divider)"
            :stroke-dasharray="level === 0 && liquidStyle ? undefined : '4 4'"
          />
          <text
            :x="plotLeft - 9"
            :y="valY(maxVal * level)"
            text-anchor="end"
            dominant-baseline="middle"
            font-size="11"
            fill="var(--bm-text-muted)"
          >{{ axisNumber.format(maxVal * level) }}</text>
        </g>

        <!-- Selected / hovered vertical highlight band (Liquid Glass mode) -->
        <rect
          v-if="liquidStyle && activePoint"
          :x="slotLeft(pointIndex) + Math.max(1, slotStep * 0.08)"
          :y="plotTop - 4"
          :width="Math.max(barWidth + 6, slotStep * 0.84)"
          :height="plotBottom - plotTop + 6"
          rx="5"
          class="bm-ic-band"
          aria-hidden="true"
        />

        <!-- Impressions bars -->
        <g v-for="(pt, idx) in series" :key="pt.date">
          <rect
            v-if="showBars && pt.impressions !== null"
            :x="barX(idx)"
            :y="bar(pt.impressions).y"
            :width="barWidth"
            :height="bar(pt.impressions).height"
            :fill="liquidStyle
              ? (pointIndex === idx ? 'var(--bm-chart-bar-active, var(--bm-chart-bar))' : 'var(--bm-chart-bar)')
              : (highlightedIndex === idx ? 'var(--bm-chart-bar)' : 'var(--bm-chart-bar-muted)')"
            rx="4"
            class="bm-ic-bar"
          />
          <text
            v-if="idx % labelStride === 0 || (liquidStyle && idx === series.length - 1 && (series.length - 1) % labelStride > 1)"
            :x="pointX(idx)"
            :y="height - 8"
            text-anchor="middle"
            font-size="11"
            fill="var(--bm-text-muted)"
          >
            {{ liquidStyle ? shortDayLabel(pt.date) : pt.date.slice(5) }}
          </text>
        </g>

        <!-- Smooth Reach area & curve -->
        <template v-if="showLine">
          <path v-if="areaPath" :d="areaPath" :fill="`url(#${gradId})`" />
          <path
            v-if="curvePath"
            :d="curvePath"
            fill="none"
            stroke="var(--bm-chart-line)"
            :stroke-width="liquidStyle ? 2.4 : 2.75"
            stroke-linecap="round"
            stroke-linejoin="round"
            class="bm-ic-line"
          />
        </template>

        <!-- Magnetic crosshair & active dot -->
        <g v-if="(highlightedIndex !== null || liquidStyle) && activePoint" aria-hidden="true">
          <line
            v-if="!liquidStyle && highlightedIndex !== null"
            :x1="pointX(pointIndex)"
            :x2="pointX(pointIndex)"
            y1="14"
            :y2="plotBottom"
            stroke="var(--bm-accent)"
            stroke-width="1.2"
            stroke-dasharray="3 3"
          />
          <circle
            v-if="showLine && activePoint.reach !== null"
            :cx="pointX(pointIndex)"
            :cy="valY(activePoint.reach)"
            :r="liquidStyle ? 5 : 5.5"
            fill="var(--bm-elevated)"
            stroke="var(--bm-chart-line)"
            stroke-width="2.5"
          />
        </g>

        <!-- Invisible hit columns for smooth scrubbing + keyboard focus -->
        <g v-for="(pt, idx) in series" :key="`hit-${pt.date}`">
          <rect
            :x="slotLeft(idx)"
            y="8"
            :width="slotStep"
            :height="plotBottom - 4"
            fill="transparent"
            tabindex="0"
            role="button"
            :aria-label="pt.measured === false ? `${pt.date}: no data recorded` : `${pt.date}: ${pt.impressions ?? 'unknown'} ${barLabel}, ${pt.reach ?? 'unknown'} reach`"
            @pointerenter="activeIdx = idx"
            @click="selectedIdx = idx"
            @focus="activeIdx = idx"
            @blur="activeIdx = null"
            @keydown.enter.prevent="selectedIdx = idx"
            @keydown.space.prevent="selectedIdx = idx"
          />
        </g>
      </svg>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { DailyMetricPoint } from '@/types/api';
import { barGeometry, chartAxisMax, type BarGeometry } from '@/utils/metricChartGeometry';

const props = withDefaults(
  defineProps<{
    series: DailyMetricPoint[];
    barLabel?: string;
    showBars?: boolean;
    showLine?: boolean;
    liquidStyle?: boolean;
  }>(),
  {
    barLabel: 'Impressions',
    showBars: true,
    showLine: true,
    liquidStyle: false
  }
);

const plotBox = ref<HTMLDivElement | null>(null);
const width = ref(760);
const height = computed(() => {
  if (props.liquidStyle) return width.value < 520 ? 186 : 228;
  return width.value < 520 ? 162 : 210;
});
const plotLeft = 46;
const plotRight = computed(() => width.value - 18);
const plotTop = 18;
const plotBottom = computed(() => height.value - 26);
const gridLevels = computed(() => (props.liquidStyle ? [1, 0.6667, 0.3333, 0] : [1, 0.5, 0]));
const axisNumber = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });
const shortMonthFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' });
const gradId = `bm-reach-grad-${Math.random().toString(36).slice(2, 8)}`;

function shortDayLabel(isoDate: string): string {
  const m = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return isoDate;
  const parsed = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return Number.isFinite(parsed.getTime()) ? shortMonthFormat.format(parsed) : isoDate.slice(5);
}

const activeIdx = ref<number | null>(null);
const selectedIdx = ref<number | null>(null);
const highlightedIndex = computed(() => activeIdx.value ?? selectedIdx.value);
const pointIndex = computed(() => highlightedIndex.value ?? Math.max(0, props.series.length - 1));
const activePoint = computed(() => props.series[pointIndex.value] ?? null);

watch(() => props.series, (series, previous) => {
  activeIdx.value = null;
  if (selectedIdx.value === null) return;
  const selectedDate = previous[selectedIdx.value]?.date;
  const index = series.findIndex((point) => point.date === selectedDate);
  selectedIdx.value = index < 0 ? null : index;
});

let plotObserver: ResizeObserver | undefined;

onMounted(() => {
  if (!plotBox.value || typeof ResizeObserver === 'undefined') return;
  plotObserver = new ResizeObserver(([entry]) => {
    if (entry.contentRect.width > 0) width.value = Math.max(150, Math.floor(entry.contentRect.width));
  });
  plotObserver.observe(plotBox.value);
});

onBeforeUnmount(() => plotObserver?.disconnect());

function selectDay(event: Event): void {
  selectedIdx.value = Number((event.target as HTMLSelectElement).value);
  activeIdx.value = null;
}

const maxVal = computed(() =>
  chartAxisMax(
    props.series.flatMap((p) => [
      props.showBars ? p.impressions : null,
      props.showLine ? p.reach : null
    ])
  )
);

function bar(value: number): BarGeometry {
  return barGeometry(value, maxVal.value, plotTop, plotBottom.value);
}

const slotStep = computed(() => {
  const n = Math.max(1, props.series.length);
  return (plotRight.value - plotLeft) / n;
});

const barWidth = computed(() => Math.max(2, Math.min(18, Math.floor(slotStep.value * 0.56))));
const labelStride = computed(() => Math.max(1, Math.ceil(props.series.length / (width.value < 520 ? 4 : 8))));
function slotLeft(idx: number): number {
  return plotLeft + idx * slotStep.value;
}

function barX(idx: number): number {
  return slotLeft(idx) + (slotStep.value - barWidth.value) / 2;
}

function pointX(idx: number): number {
  return slotLeft(idx) + slotStep.value / 2;
}

function valY(val: number): number {
  const usable = plotBottom.value - plotTop;
  return plotBottom.value - Math.round((val / maxVal.value) * usable);
}

function segmentPath(pts: Array<{ x: number; y: number }>): string {
  if (pts.length === 0) return '';
  if (pts.length === 1) return `M ${pts[0].x} ${pts[0].y}`;

  let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i === 0 ? i : i - 1];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[i + 2 < pts.length ? i + 2 : i + 1];

    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = Math.min(plotBottom.value, Math.max(plotTop, p1.y + (p2.y - p0.y) / 6));
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = Math.min(plotBottom.value, Math.max(plotTop, p2.y - (p3.y - p1.y) / 6));
    d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }
  return d;
}

const reachSegments = computed(() => {
  const segments: Array<Array<{ x: number; y: number }>> = [];
  let run: Array<{ x: number; y: number }> = [];
  props.series.forEach((p, i) => {
    if (p.reach === null) {
      if (run.length > 0) segments.push(run);
      run = [];
      return;
    }
    run.push({ x: pointX(i), y: valY(p.reach) });
  });
  if (run.length > 0) segments.push(run);
  return segments;
});

const curvePath = computed(() => reachSegments.value.map(segmentPath).join(' '));

const areaPath = computed(() =>
  reachSegments.value
    .filter((pts) => pts.length >= 2)
    .map((pts) => {
      const firstX = pts[0].x.toFixed(1);
      const lastX = pts[pts.length - 1].x.toFixed(1);
      return `${segmentPath(pts)} L ${lastX} ${plotBottom.value} L ${firstX} ${plotBottom.value} Z`;
    })
    .join(' ')
);
</script>

<style scoped>
.bm-ic-wrap {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.bm-ic-readout {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px 14px;
  padding: 5px 10px;
  border-radius: 8px;
  background: var(--bm-surface);
  border: 1px solid var(--bm-border-soft);
  font-family: var(--font-data);
  font-size: 12px;
  color: var(--bm-text-muted);
}

.bm-ic-wrap--liquid .bm-ic-readout {
  padding: 6px 10px;
  border-radius: 9px;
  background: var(--bs-bg, var(--bm-subtle));
  border: 1px solid var(--bs-line, var(--bm-divider));
  font-family: inherit;
  font-size: 13px;
}

.bm-ic-readout strong {
  color: var(--bm-text);
  font-weight: 650;
}

.bm-ic-readout__date {
  min-height: 44px;
  padding: 2px 8px;
  border: 1px solid var(--bm-divider);
  border-radius: 5px;
  background: var(--bm-accent-soft);
  color: var(--bm-accent-soft-text);
  font-weight: 600;
}

.bm-ic-wrap--liquid .bm-ic-readout__date {
  min-height: 30px;
  padding: 2px 8px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--bs-accent-strong, var(--bm-accent));
  font-weight: 700;
  font-size: 13px;
  cursor: pointer;
}

.bm-ic-wrap--liquid .bm-ic-readout__date:hover {
  background: var(--bs-accent-soft, var(--bm-accent-soft));
}

.bm-ic-readout__metrics {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 14px;
}

.bm-ic-band {
  fill: var(--bs-accent-soft, var(--bm-accent-soft));
  opacity: 0.9;
  transition: x 140ms ease;
}

.bm-ic-svg-box {
  width: 100%;
}

.bm-ic-svg {
  display: block;
  width: 100%;
  height: auto;
  font-family: inherit;
}

@media (prefers-reduced-motion: no-preference) {
  .bm-ic-bar {
    transition: fill 160ms var(--ease-out-quart), y 320ms var(--ease-spring),
      height 320ms var(--ease-spring);
  }

  .bm-ic-line {
    stroke-dasharray: 1800;
    stroke-dashoffset: 1800;
    animation: bm-draw-line 720ms var(--ease-out-quart) forwards;
  }
}

@keyframes bm-draw-line {
  to {
    stroke-dashoffset: 0;
  }
}
</style>
