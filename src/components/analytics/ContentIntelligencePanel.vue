<template>
  <section class="ci-grid" aria-label="Content Pillar Intelligence and Cross-Channel Mirror Comparison">
    <!-- Left Card: Content Pillars -->
    <article class="bs-card ci-card" aria-labelledby="ci-pillars-heading">
      <div class="ci-head">
        <div>
          <h2 id="ci-pillars-heading">Content pillars</h2>
          <p class="ci-sub">
            {{ data.totalClassifiedPosts }} {{ data.totalClassifiedPosts === 1 ? 'post' : 'posts' }} classified ·
            Median {{ data.scoreUnit }} lift against other topics at the same post age, account and format. At least three posts per group.
          </p>
        </div>
        <div class="ci-head-actions">
          <button
            v-if="data.topPillar"
            type="button"
            class="ci-cta-btn"
            @click="remixWinningPillar"
          >
            Remix {{ data.topPillar.label }}
          </button>
          <button
            type="button"
            class="ci-ghost-btn"
            :aria-expanded="editingPillars"
            @click="toggleEditor"
          >
            {{ editingPillars ? 'Close' : 'Customize' }}
          </button>
        </div>
      </div>

      <form v-if="editingPillars" class="ci-editor" @submit.prevent="savePillars">
        <div v-for="(rule, idx) in draftRules" :key="rule.key" class="ci-editor-row">
          <input
            v-model="rule.label"
            type="text"
            class="ci-input ci-input--label"
            placeholder="Pillar name"
            maxlength="40"
            required
          />
          <input
            v-model="rule.keywordsText"
            type="text"
            class="ci-input ci-input--kw"
            placeholder="Keywords (comma separated, e.g. tips, cara, tutorial)"
            required
          />
          <button
            v-if="draftRules.length > 1"
            type="button"
            class="ci-remove-btn"
            aria-label="Remove pillar"
            @click="removeDraftRule(idx)"
          >
            ✕
          </button>
        </div>
        <p v-if="saveError" class="ci-error" role="alert">{{ saveError }}</p>
        <div class="ci-editor-actions">
          <div class="ci-editor-left">
            <button
              v-if="draftRules.length < 12"
              type="button"
              class="ci-ghost-btn"
              @click="addDraftRule"
            >
              + Add pillar
            </button>
            <button
              v-if="!data.isDefaultPillars"
              type="button"
              class="ci-ghost-btn"
              :disabled="saving"
              @click="resetDefaults"
            >
              Reset UMKM defaults
            </button>
          </div>
          <button type="submit" class="ci-primary-btn" :disabled="saving">
            {{ saving ? 'Saving...' : 'Save pillars' }}
          </button>
        </div>
      </form>

      <p v-if="data.totalClassifiedPosts === 0" class="ci-empty">
        Publish or sync non-story posts in this period to compare topic performance across content pillars.
      </p>

      <ul v-else class="ci-pillar-list" aria-label="Content pillar performance">
        <li v-for="pillar in data.pillars" :key="pillar.id" class="ci-pillar-row">
          <div class="ci-pillar-top">
            <span class="ci-pillar-name">
              <i class="ci-dot" :style="{ background: pillar.color }" aria-hidden="true"></i>
              <strong>{{ pillar.label }}</strong>
              <span class="ci-count tabular-nums">n={{ pillar.postsCount }} ({{ pillar.sharePct }}%)</span>
            </span>
            <span
              class="ci-lift tabular-nums"
              :class="liftClass(pillar.liftVsMedianPct)"
              :title="pillar.smallSample ? 'Small sample (fewer than 3 measured posts)' : undefined"
            >
              {{ formatLift(pillar.liftVsMedianPct) }}
              <template v-if="pillar.smallSample && pillar.measuredCount > 0"> · small n</template>
            </span>
          </div>
          <div class="ci-bar" aria-hidden="true">
            <span class="ci-bar__fill" :style="{ width: `${Math.min(100, pillar.sharePct)}%`, background: pillar.color }"></span>
          </div>
          <p class="ci-pillar-meta tabular-nums">
            Avg reach {{ formatNum(pillar.avgReach) }} · Avg views {{ formatNum(pillar.avgViews) }} · Avg ER {{ pillar.avgEngagementRate !== null ? `${pillar.avgEngagementRate}%` : '-' }}
          </p>
        </li>
      </ul>
    </article>

    <!-- Right Card: Cross-Channel Mirror Comparison -->
    <article class="bs-card ci-card" aria-labelledby="ci-mirrors-heading">
      <div class="ci-head">
        <div>
          <h2 id="ci-mirrors-heading">Cross-channel mirror comparison</h2>
          <p class="ci-sub">Same content paired across channels within 72h</p>
        </div>
        <button
          v-if="data.mirrors.length > 4"
          type="button"
          class="ci-ghost-btn"
          @click="showAllMirrors = !showAllMirrors"
        >
          {{ showAllMirrors ? 'Show top 4' : `Show all ${data.mirrors.length}` }}
        </button>
      </div>

      <div v-if="data.mirrorScoreboard.length > 0" class="ci-scoreboard" aria-label="Mirror platform scoreboard">
        <span v-for="score in data.mirrorScoreboard" :key="score.network" class="ci-score-pill">
          <NetworkBadge :network="score.network" />
          <strong>{{ score.networkLabel }}</strong>
          <span class="tabular-nums">{{ score.wins }}/{{ score.appearances }} wins</span>
        </span>
      </div>

      <div v-if="data.mirrors.length === 0" class="ci-empty-box" role="status">
        <p>No mirrored posts paired across 2+ channels in this period yet.</p>
        <span>Mirroring the same post via Planner or posting matching captions across Instagram, Facebook, or TikTok within 72h will automatically compare them side by side here.</span>
      </div>

      <ul v-else class="ci-mirror-list" aria-label="Mirrored posts comparison">
        <li v-for="group in visibleMirrors" :key="group.groupId" class="ci-mirror-card">
          <div class="ci-mirror-top">
            <div class="ci-mirror-title-wrap">
              <strong class="ci-mirror-title" :title="group.headline">{{ group.headline }}</strong>
              <span class="ci-mirror-tags">
                <span class="ci-tag">{{ group.pillarLabel }}</span>
                <span class="ci-tag ci-tag--muted">
                  {{ group.matchBasis === 'planner' ? 'Planner match' : `Auto ${group.similarityPct}%` }}
                </span>
                <span class="ci-tag ci-tag--muted tabular-nums">{{ shortDate(group.publishedDate) }}</span>
              </span>
            </div>
            <span v-if="group.winnerNetwork" class="ci-winner-pill">
              {{ winnerLabel(group) }}
            </span>
            <span v-else-if="!group.winnerMetric" class="ci-tag ci-tag--muted">No comparable measurements</span>
          </div>

          <div class="ci-mirror-channels">
            <div
              v-for="ch in group.channels"
              :key="ch.postId"
              class="ci-mirror-ch"
              :class="{ 'ci-mirror-ch--win': group.winnerNetwork === ch.network }"
            >
              <div class="ci-mirror-ch-left">
                <NetworkBadge :network="ch.network" />
                <a
                  v-if="httpUrl(ch.permalink)"
                  :href="httpUrl(ch.permalink)"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="ci-ch-link"
                >
                  {{ ch.networkLabel }}
                </a>
                <span v-else class="ci-ch-name">{{ ch.networkLabel }}</span>
                <span class="ci-ch-fmt">{{ ch.format }}</span>
              </div>
              <div class="ci-mirror-ch-stats tabular-nums">
                <span title="Reach">Reach <strong>{{ formatNum(ch.reach) }}</strong></span>
                <span v-if="ch.impressions != null">Impressions <strong>{{ formatNum(ch.impressions) }}</strong></span>
                <span v-if="ch.views != null">Views <strong>{{ formatNum(ch.views) }}</strong></span>
                <span title="Engagement rate">ER <strong>{{ ch.engagementRate !== null ? `${ch.engagementRate}%` : '-' }}</strong></span>
              </div>
            </div>
          </div>
        </li>
      </ul>
    </article>
  </section>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import NetworkBadge from '@/components/common/designSystem/atoms/NetworkBadge.vue';
import { apiRequest } from '@/services/api';
import type { BrandContentIntelligence, ContentPillarRule, CrossChannelMirrorGroup, NetworkKey } from '@/types/api';
import { buildPlannerRemixQuery, httpUrl, shortDate } from './analytics';

const props = defineProps<{
  data: BrandContentIntelligence;
  blogId: number;
  suggestedNetwork?: NetworkKey;
  suggestedLocalTime?: string;
}>();

const emit = defineEmits<{
  pillarsUpdated: [];
}>();

const router = useRouter();
const editingPillars = ref(false);
const saving = ref(false);
const saveError = ref('');
const showAllMirrors = ref(false);

type DraftRule = { key: string; id: string; label: string; keywordsText: string; color?: string };
const draftRules = ref<DraftRule[]>([]);

function hydrateDraft(rules: ContentPillarRule[]): void {
  draftRules.value = rules.map((r, idx) => ({
    key: `${r.id}-${idx}`,
    id: r.id,
    label: r.label,
    keywordsText: r.keywords.join(', '),
    color: r.color
  }));
}

watch(
  () => props.data.pillarsConfigured,
  (rules) => {
    if (!editingPillars.value) hydrateDraft(rules);
  },
  { immediate: true, deep: true }
);

const visibleMirrors = computed(() =>
  showAllMirrors.value ? props.data.mirrors : props.data.mirrors.slice(0, 4)
);

function toggleEditor(): void {
  saveError.value = '';
  if (!editingPillars.value) hydrateDraft(props.data.pillarsConfigured);
  editingPillars.value = !editingPillars.value;
}

function addDraftRule(): void {
  draftRules.value.push({
    key: `new-${Date.now()}-${draftRules.value.length}`,
    id: '',
    label: '',
    keywordsText: ''
  });
}

function removeDraftRule(idx: number): void {
  draftRules.value.splice(idx, 1);
}

async function savePillars(): Promise<void> {
  if (saving.value) return;
  saveError.value = '';
  saving.value = true;
  try {
    await apiRequest(`/api/v2/brands/${props.blogId}/pillars`, {
      method: 'PUT',
      body: JSON.stringify({
        pillars: draftRules.value.map((r) => ({
          id: r.id || undefined,
          label: r.label,
          keywords: r.keywordsText.split(',').map((k) => k.trim()).filter(Boolean),
          color: r.color
        }))
      })
    });
    editingPillars.value = false;
    emit('pillarsUpdated');
  } catch (err) {
    saveError.value = err instanceof Error ? err.message : 'Unable to save content pillars.';
  } finally {
    saving.value = false;
  }
}

async function resetDefaults(): Promise<void> {
  if (saving.value) return;
  saveError.value = '';
  saving.value = true;
  try {
    await apiRequest(`/api/v2/brands/${props.blogId}/pillars`, {
      method: 'PUT',
      body: JSON.stringify({ resetToDefault: true })
    });
    editingPillars.value = false;
    emit('pillarsUpdated');
  } catch (err) {
    saveError.value = err instanceof Error ? err.message : 'Unable to reset pillars.';
  } finally {
    saving.value = false;
  }
}

function formatNum(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '-';
  return new Intl.NumberFormat('en-US').format(value);
}

function formatLift(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '-';
  return `${value > 0 ? '+' : ''}${value}%`;
}

function liftClass(value: number | null): string {
  if (value === null) return 'ci-lift--neutral';
  if (value > 0) return 'ci-lift--up';
  if (value < 0) return 'ci-lift--down';
  return 'ci-lift--neutral';
}

function winnerLabel(group: CrossChannelMirrorGroup): string {
  const ch = group.channels.find((c) => c.network === group.winnerNetwork);
  const name = ch?.networkLabel ?? group.winnerNetwork ?? '';
  if (group.winnerRatio && group.winnerMetric) {
    return `${name} ${group.winnerRatio}x ${group.winnerMetric}`;
  }
  return `${name} leads`;
}

async function remixWinningPillar(): Promise<void> {
  if (!props.data.topPillar) return;
  const pillar = props.data.topPillar;
  const net = props.suggestedNetwork || 'instagram';
  const query = buildPlannerRemixQuery({
    blogId: props.blogId,
    network: net,
    scheduledAt: props.suggestedLocalTime,
    aiPrompt: `Create a fresh ${net} post under our top performing "${pillar.label}" content pillar. Open with a strong hook and clear call to action.`,
    sourceNote: `Top content pillar: ${pillar.label} (n=${pillar.postsCount})`
  });
  await router.push({ path: '/planner', query });
}
</script>

<style scoped>
.ci-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.15fr);
  gap: 1rem;
}

.ci-card {
  padding: 1.15rem 1.25rem;
  display: flex;
  flex-direction: column;
  gap: 0.9rem;
}

.ci-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.75rem;
  flex-wrap: wrap;
}

.ci-head h2 {
  margin: 0;
  font-size: 0.98rem;
  font-weight: 700;
  letter-spacing: -0.015em;
  color: var(--bm-text-primary);
}

.ci-sub {
  margin: 0.18rem 0 0;
  font-size: 0.78rem;
  color: var(--bm-text-muted);
}

.ci-head-actions {
  display: flex;
  align-items: center;
  gap: 0.45rem;
  flex-wrap: wrap;
}

.ci-ghost-btn,
.ci-primary-btn,
.ci-cta-btn {
  font: inherit;
  font-size: 0.75rem;
  font-weight: 600;
  border-radius: 999px;
  cursor: pointer;
  white-space: nowrap;
}

.ci-ghost-btn {
  padding: 0.34rem 0.74rem;
  border: 1px solid rgba(15, 23, 42, 0.12);
  background: rgba(255, 255, 255, 0.72);
  color: var(--bm-text-primary);
}

.ci-primary-btn {
  padding: 0.4rem 0.85rem;
  border: 1px solid rgba(16, 185, 129, 0.35);
  background: linear-gradient(135deg, #10b981, #059669);
  color: #fff;
}

.ci-cta-btn {
  padding: 0.34rem 0.76rem;
  border: 1px solid rgba(59, 130, 246, 0.25);
  background: rgba(59, 130, 246, 0.09);
  color: #1d4ed8;
}

.ci-cta-btn:hover {
  background: rgba(59, 130, 246, 0.16);
}

.ci-editor {
  display: flex;
  flex-direction: column;
  gap: 0.55rem;
  padding: 0.75rem;
  border-radius: 12px;
  background: rgba(15, 23, 42, 0.03);
  border: 1px solid rgba(15, 23, 42, 0.08);
}

.ci-editor-row {
  display: grid;
  grid-template-columns: minmax(110px, 0.85fr) minmax(0, 1.5fr) auto;
  gap: 0.45rem;
  align-items: center;
}

.ci-input {
  padding: 0.4rem 0.58rem;
  border-radius: 8px;
  border: 1px solid rgba(15, 23, 42, 0.14);
  background: rgba(255, 255, 255, 0.9);
  color: var(--bm-text-primary);
  font-size: 0.8rem;
  min-width: 0;
}

.ci-remove-btn {
  border: 0;
  background: transparent;
  color: var(--bm-text-muted);
  cursor: pointer;
  padding: 0.25rem 0.4rem;
}

.ci-editor-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  flex-wrap: wrap;
}

.ci-editor-left {
  display: flex;
  align-items: center;
  gap: 0.45rem;
  flex-wrap: wrap;
}

.ci-error {
  margin: 0;
  font-size: 0.77rem;
  color: #b91c1c;
}

.ci-empty {
  margin: 0;
  font-size: 0.81rem;
  color: var(--bm-text-muted);
}

.ci-pillar-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
}

.ci-pillar-row {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
}

.ci-pillar-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  flex-wrap: wrap;
}

.ci-pillar-name {
  display: inline-flex;
  align-items: center;
  gap: 0.42rem;
  font-size: 0.83rem;
  color: var(--bm-text-primary);
}

.ci-dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  flex-shrink: 0;
}

.ci-count {
  font-size: 0.74rem;
  color: var(--bm-text-muted);
  font-weight: 500;
}

.ci-lift {
  font-size: 0.71rem;
  font-weight: 700;
  padding: 0.14rem 0.52rem;
  border-radius: 999px;
}

.ci-lift--up {
  background: rgba(16, 185, 129, 0.14);
  color: #047857;
}

.ci-lift--down {
  background: rgba(239, 68, 68, 0.12);
  color: #b91c1c;
}

.ci-lift--neutral {
  background: rgba(100, 116, 139, 0.12);
  color: var(--bm-text-muted);
}

.ci-bar {
  height: 6px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.08);
  overflow: hidden;
}

.ci-bar__fill {
  display: block;
  height: 100%;
  border-radius: 999px;
}

.ci-pillar-meta {
  margin: 0;
  font-size: 0.74rem;
  color: var(--bm-text-muted);
}

.ci-scoreboard {
  display: flex;
  flex-wrap: wrap;
  gap: 0.45rem;
}

.ci-score-pill {
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  padding: 0.3rem 0.65rem;
  border-radius: 999px;
  font-size: 0.75rem;
  background: rgba(255, 255, 255, 0.65);
  border: 1px solid rgba(15, 23, 42, 0.1);
  color: var(--bm-text-primary);
}

.ci-empty-box {
  padding: 0.85rem 0.95rem;
  border-radius: 12px;
  background: rgba(15, 23, 42, 0.03);
  border: 1px dashed rgba(15, 23, 42, 0.14);
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
}

.ci-empty-box p {
  margin: 0;
  font-size: 0.82rem;
  font-weight: 600;
  color: var(--bm-text-primary);
}

.ci-empty-box span {
  font-size: 0.76rem;
  line-height: 1.45;
  color: var(--bm-text-muted);
}

.ci-mirror-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.7rem;
}

.ci-mirror-card {
  padding: 0.75rem 0.85rem;
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.58);
  border: 1px solid rgba(15, 23, 42, 0.08);
  display: flex;
  flex-direction: column;
  gap: 0.55rem;
}

.ci-mirror-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.5rem;
  flex-wrap: wrap;
}

.ci-mirror-title-wrap {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  min-width: 0;
}

.ci-mirror-title {
  font-size: 0.83rem;
  color: var(--bm-text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 36ch;
}

.ci-mirror-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
}

.ci-tag {
  font-size: 0.69rem;
  font-weight: 600;
  padding: 0.12rem 0.46rem;
  border-radius: 999px;
  background: rgba(59, 130, 246, 0.1);
  color: #1d4ed8;
}

.ci-tag--muted {
  background: rgba(15, 23, 42, 0.06);
  color: var(--bm-text-muted);
}

.ci-winner-pill {
  font-size: 0.71rem;
  font-weight: 700;
  padding: 0.18rem 0.55rem;
  border-radius: 999px;
  background: rgba(16, 185, 129, 0.14);
  color: #047857;
  white-space: nowrap;
}

.ci-mirror-channels {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
}

.ci-mirror-ch {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  flex-wrap: wrap;
  padding: 0.4rem 0.58rem;
  border-radius: 9px;
  background: rgba(15, 23, 42, 0.03);
  border: 1px solid transparent;
  font-size: 0.77rem;
}

.ci-mirror-ch--win {
  background: rgba(16, 185, 129, 0.08);
  border-color: rgba(16, 185, 129, 0.25);
}

.ci-mirror-ch-left {
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
}

.ci-ch-link {
  color: var(--bm-text-primary);
  font-weight: 600;
  text-decoration: none;
}

.ci-ch-link:hover {
  text-decoration: underline;
}

.ci-ch-name {
  font-weight: 600;
  color: var(--bm-text-primary);
}

.ci-ch-fmt {
  font-size: 0.7rem;
  color: var(--bm-text-muted);
}

.ci-mirror-ch-stats {
  display: inline-flex;
  align-items: center;
  gap: 0.7rem;
  color: var(--bm-text-muted);
  font-size: 0.74rem;
}

.ci-mirror-ch-stats strong {
  color: var(--bm-text-primary);
}

:global([data-theme='dark']) .ci-ghost-btn,
:global([data-theme='dark']) .ci-score-pill {
  background: rgba(255, 255, 255, 0.06);
  border-color: rgba(255, 255, 255, 0.14);
}

:global([data-theme='dark']) .ci-editor,
:global([data-theme='dark']) .ci-mirror-card,
:global([data-theme='dark']) .ci-empty-box {
  background: rgba(255, 255, 255, 0.04);
  border-color: rgba(255, 255, 255, 0.1);
}

:global([data-theme='dark']) .ci-input {
  background: rgba(15, 23, 42, 0.65);
  border-color: rgba(255, 255, 255, 0.14);
}

:global([data-theme='dark']) .ci-bar,
:global([data-theme='dark']) .ci-mirror-ch {
  background: rgba(255, 255, 255, 0.06);
}

:global([data-theme='dark']) .ci-mirror-ch--win {
  background: rgba(16, 185, 129, 0.15);
  border-color: rgba(16, 185, 129, 0.32);
}

:global([data-theme='dark']) .ci-cta-btn,
:global([data-theme='dark']) .ci-tag {
  background: rgba(96, 165, 250, 0.16);
  border-color: rgba(96, 165, 250, 0.3);
  color: #93c5fd;
}

:global([data-theme='dark']) .ci-tag--muted {
  background: rgba(255, 255, 255, 0.08);
  color: var(--bm-text-muted);
}

:global([data-theme='dark']) .ci-lift--up,
:global([data-theme='dark']) .ci-winner-pill {
  background: rgba(16, 185, 129, 0.2);
  color: #6ee7b7;
}

:global([data-theme='dark']) .ci-lift--down {
  background: rgba(239, 68, 68, 0.2);
  color: #fca5a5;
}

@media (max-width: 960px) {
  .ci-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (max-width: 600px) {
  .ci-editor-row {
    grid-template-columns: minmax(0, 1fr) auto;
  }
  .ci-input--kw {
    grid-column: 1 / -1;
  }
}
</style>
