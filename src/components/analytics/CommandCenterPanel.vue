<template>
  <section class="cc-grid" aria-label="UMKM Command Center">
    <!-- Left Card: Monthly Goal & Pace Tracker -->
    <article class="bs-card cc-card" aria-labelledby="cc-goals-heading">
      <div class="cc-head">
        <div>
          <h2 id="cc-goals-heading">Monthly goals &amp; pace</h2>
          <p class="cc-sub">
            {{ data.monthLabel }} · Day {{ data.dayOfMonth }} of {{ data.daysInMonth }} ({{ data.daysRemaining }}d left)
          </p>
        </div>
        <button
          type="button"
          class="cc-ghost-btn"
          :aria-expanded="editingGoals"
          @click="toggleGoalEditor"
        >
          {{ editingGoals ? 'Close' : hasAnyGoal ? 'Edit targets' : 'Set targets' }}
        </button>
      </div>

      <form v-if="editingGoals" class="cc-goal-form" @submit.prevent="saveGoals">
        <div class="cc-goal-inputs">
          <label class="cc-field">
            <span>Posts / month</span>
            <input v-model="draft.postsTarget" type="number" min="1" max="100000000" step="1" placeholder="e.g. 16" />
          </label>
          <label class="cc-field">
            <span>Reach / month</span>
            <input v-model="draft.reachTarget" type="number" min="1" max="100000000" step="1" placeholder="e.g. 10000" />
          </label>
          <label class="cc-field">
            <span>Net followers / month</span>
            <input v-model="draft.followersDeltaTarget" type="number" min="1" max="100000000" step="1" placeholder="e.g. 200" />
          </label>
          <label v-if="data.hasClickTracking || draft.clicksTarget !== ''" class="cc-field">
            <span>Clicks / month</span>
            <input v-model="draft.clicksTarget" type="number" min="1" max="100000000" step="1" placeholder="e.g. 300" />
          </label>
        </div>
        <p v-if="saveError" class="cc-error" role="alert">{{ saveError }}</p>
        <div class="cc-form-actions">
          <button type="button" class="cc-ghost-btn" :disabled="saving" @click="applyStarterPreset">
            Use starter UMKM preset
          </button>
          <button type="submit" class="cc-primary-btn" :disabled="saving">
            {{ saving ? 'Saving...' : 'Save targets' }}
          </button>
        </div>
      </form>

      <div v-if="!hasAnyGoal && !editingGoals" class="cc-empty-goals">
        <p>Set monthly targets to track whether your brand is on pace this month.</p>
        <button type="button" class="cc-primary-btn" :disabled="saving" @click="applyStarterAndSave">
          {{ saving ? 'Applying...' : 'Apply starter targets (16 posts · 10k reach · +200 followers)' }}
        </button>
      </div>

      <ul class="cc-pace-list" aria-label="Monthly goal progress">
        <li v-for="item in data.pace" :key="item.key" class="cc-pace-item">
          <div class="cc-pace-top">
            <span class="cc-pace-label">{{ item.label }}</span>
            <span class="cc-pace-nums tabular-nums">
              <strong>{{ formatMetric(item.actual) }}</strong>
              <span v-if="item.target !== null" class="cc-pace-target"> / {{ formatMetric(item.target) }}</span>
              <span class="cc-badge" :class="`cc-badge--${item.status}`">{{ statusLabel(item.status) }}</span>
            </span>
          </div>
          <div v-if="item.target !== null" class="cc-bar" aria-hidden="true">
            <span
              class="cc-bar__fill"
              :class="`cc-bar__fill--${item.status}`"
              :style="{ width: `${Math.min(100, Math.max(0, item.progressPct ?? 0))}%` }"
            ></span>
          </div>
          <p class="cc-pace-note">{{ item.note }}</p>
        </li>
      </ul>
    </article>

    <!-- Right Card: Weekly Action Brief -->
    <article class="bs-card cc-card" aria-labelledby="cc-brief-heading">
      <div class="cc-head">
        <div>
          <h2 id="cc-brief-heading">Weekly action brief</h2>
          <p class="cc-sub">Data-backed next moves from your recent performance</p>
        </div>
        <span v-if="data.nextBestSlot" class="cc-slot-pill" :title="`Avg. ${data.nextBestSlot.avgScore.toLocaleString()} ${data.nextBestSlot.scoreUnit}`">
          Highest average · {{ data.nextBestSlot.dayLabel }} {{ data.nextBestSlot.hourRange }} · n={{ data.nextBestSlot.sampleCount }}<template v-if="data.nextBestSlot.sampleCount < 3"> · Small sample</template>
        </span>
      </div>

      <div v-if="data.actionBrief.length === 0" class="cc-empty-brief">
        <p>Sync a social channel or publish a post to unlock tailored weekly actions.</p>
      </div>

      <ul v-else class="cc-brief-list" aria-label="Recommended weekly actions">
        <li v-for="action in data.actionBrief" :key="action.id" class="cc-brief-item">
          <div class="cc-brief-body">
            <div class="cc-brief-title-row">
              <span class="cc-dot" :class="`cc-dot--${action.priority}`" aria-hidden="true"></span>
              <strong>{{ action.title }}</strong>
            </div>
            <p class="cc-brief-detail">{{ action.detail }}</p>
            <div class="cc-brief-meta">
              <span class="cc-evidence">{{ action.evidence }}</span>
              <button
                v-if="action.cta"
                type="button"
                class="cc-cta-btn"
                @click="runActionCta(action.cta)"
              >
                {{ action.cta.label }}
              </button>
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
import { apiRequest } from '@/services/api';
import type { ActionBriefCta, BrandCommandCenter, BrandMonthlyGoals, GoalPaceStatus } from '@/types/api';
import { buildPlannerRemixQuery } from './analytics';

const props = defineProps<{
  data: BrandCommandCenter;
  blogId: number;
}>();

const emit = defineEmits<{
  goalsUpdated: [];
}>();

const router = useRouter();
const editingGoals = ref(false);
const saving = ref(false);
const saveError = ref('');

const draft = ref({
  postsTarget: '',
  reachTarget: '',
  followersDeltaTarget: '',
  clicksTarget: ''
});

function hydrateDraft(goals: BrandMonthlyGoals): void {
  draft.value = {
    postsTarget: goals.postsTarget !== null ? String(goals.postsTarget) : '',
    reachTarget: goals.reachTarget !== null ? String(goals.reachTarget) : '',
    followersDeltaTarget: goals.followersDeltaTarget !== null ? String(goals.followersDeltaTarget) : '',
    clicksTarget: goals.clicksTarget !== null ? String(goals.clicksTarget) : ''
  };
}

watch(() => props.data.goals, (goals) => {
  if (!editingGoals.value) hydrateDraft(goals);
}, { immediate: true, deep: true });

const hasAnyGoal = computed(() => {
  const g = props.data.goals;
  return g.postsTarget !== null || g.reachTarget !== null || g.followersDeltaTarget !== null || g.clicksTarget !== null;
});

function toggleGoalEditor(): void {
  saveError.value = '';
  if (!editingGoals.value) hydrateDraft(props.data.goals);
  editingGoals.value = !editingGoals.value;
}

function applyStarterPreset(): void {
  draft.value = {
    postsTarget: '16',
    reachTarget: '10000',
    followersDeltaTarget: '200',
    clicksTarget: props.data.hasClickTracking ? '300' : ''
  };
}

async function applyStarterAndSave(): Promise<void> {
  applyStarterPreset();
  await saveGoals();
}

function parseDraftNumber(raw: string): number | null {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return null;
  const n = Number(trimmed);
  return Number.isFinite(n) ? Math.round(n) : NaN;
}

async function saveGoals(): Promise<void> {
  if (saving.value) return;
  saveError.value = '';
  const payload = {
    postsTarget: parseDraftNumber(draft.value.postsTarget),
    reachTarget: parseDraftNumber(draft.value.reachTarget),
    followersDeltaTarget: parseDraftNumber(draft.value.followersDeltaTarget),
    clicksTarget: parseDraftNumber(draft.value.clicksTarget)
  };
  saving.value = true;
  try {
    await apiRequest<{ data: BrandMonthlyGoals }>(`/api/v2/brands/${props.blogId}/goals`, {
      method: 'PUT',
      body: JSON.stringify(payload)
    });
    editingGoals.value = false;
    emit('goalsUpdated');
  } catch (err) {
    saveError.value = err instanceof Error ? err.message : 'Unable to save monthly goals.';
  } finally {
    saving.value = false;
  }
}

function formatMetric(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '-';
  return new Intl.NumberFormat('en-US').format(value);
}

function statusLabel(status: GoalPaceStatus): string {
  if (status === 'achieved') return 'Achieved';
  if (status === 'on_track') return 'On track';
  if (status === 'behind') return 'Behind';
  if (status === 'unavailable') return 'No data yet';
  return 'Unset';
}

async function runActionCta(cta: ActionBriefCta): Promise<void> {
  if (cta.kind === 'connections') {
    await router.push({ path: '/brands/connections', query: { blogId: String(props.blogId) } });
    return;
  }
  const query = buildPlannerRemixQuery({
    blogId: props.blogId,
    network: cta.network,
    scheduledAt: cta.suggestedLocalTime,
    aiPrompt: cta.aiPrompt,
    sourceNote: cta.sourcePostId ? `Inspired by top post ${cta.sourcePostId}` : 'Scheduled from Command Center brief'
  });
  await router.push({ path: '/planner', query });
}
</script>

<style scoped>
.cc-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.15fr);
  gap: 1rem;
}

.cc-card {
  padding: 1.15rem 1.25rem;
  display: flex;
  flex-direction: column;
  gap: 0.9rem;
}

.cc-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.75rem;
}

.cc-head h2 {
  margin: 0;
  font-size: 0.98rem;
  font-weight: 700;
  letter-spacing: -0.015em;
  color: var(--bm-text-primary);
}

.cc-sub {
  margin: 0.18rem 0 0;
  font-size: 0.78rem;
  color: var(--bm-text-muted);
}

.cc-ghost-btn,
.cc-primary-btn,
.cc-cta-btn {
  font: inherit;
  font-size: 0.76rem;
  font-weight: 600;
  border-radius: 999px;
  cursor: pointer;
  transition: background 0.16s ease, border-color 0.16s ease, transform 0.12s ease;
  white-space: nowrap;
}

.cc-ghost-btn {
  padding: 0.36rem 0.78rem;
  border: 1px solid rgba(15, 23, 42, 0.12);
  background: rgba(255, 255, 255, 0.72);
  color: var(--bm-text-primary);
}

.cc-ghost-btn:hover {
  background: rgba(255, 255, 255, 0.96);
  border-color: rgba(15, 23, 42, 0.22);
}

.cc-primary-btn {
  padding: 0.42rem 0.9rem;
  border: 1px solid rgba(16, 185, 129, 0.35);
  background: linear-gradient(135deg, #10b981, #059669);
  color: #fff;
}

.cc-primary-btn:hover:not(:disabled) {
  filter: brightness(1.04);
}

.cc-primary-btn:disabled,
.cc-ghost-btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.cc-empty-goals {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 0.55rem;
  padding: 0.75rem 0.85rem;
  border-radius: 12px;
  background: rgba(16, 185, 129, 0.07);
  border: 1px dashed rgba(16, 185, 129, 0.35);
}

.cc-empty-goals p {
  margin: 0;
  font-size: 0.8rem;
  color: var(--bm-text-primary);
}

.cc-goal-form {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  padding: 0.8rem;
  border-radius: 12px;
  background: rgba(15, 23, 42, 0.03);
  border: 1px solid rgba(15, 23, 42, 0.08);
}

.cc-goal-inputs {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.6rem;
}

.cc-field {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  font-size: 0.75rem;
  font-weight: 600;
  color: var(--bm-text-muted);
}

.cc-field input {
  padding: 0.42rem 0.6rem;
  border-radius: 8px;
  border: 1px solid rgba(15, 23, 42, 0.14);
  background: rgba(255, 255, 255, 0.88);
  color: var(--bm-text-primary);
  font-size: 0.84rem;
}

.cc-form-actions {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 0.5rem;
  flex-wrap: wrap;
}

.cc-error {
  margin: 0;
  font-size: 0.78rem;
  color: #b91c1c;
}

.cc-pace-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
}

.cc-pace-item {
  display: flex;
  flex-direction: column;
  gap: 0.32rem;
}

.cc-pace-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  flex-wrap: wrap;
}

.cc-pace-label {
  font-size: 0.83rem;
  font-weight: 600;
  color: var(--bm-text-primary);
}

.cc-pace-nums {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  font-size: 0.82rem;
  color: var(--bm-text-primary);
}

.cc-pace-target {
  color: var(--bm-text-muted);
}

.cc-badge {
  font-size: 0.69rem;
  font-weight: 700;
  padding: 0.14rem 0.5rem;
  border-radius: 999px;
}

.cc-badge--achieved {
  background: rgba(16, 185, 129, 0.14);
  color: #047857;
}

.cc-badge--on_track {
  background: rgba(59, 130, 246, 0.12);
  color: #1d4ed8;
}

.cc-badge--behind {
  background: rgba(245, 158, 11, 0.16);
  color: #b45309;
}

.cc-badge--unset,
.cc-badge--unavailable {
  background: rgba(100, 116, 139, 0.12);
  color: var(--bm-text-muted);
}

.cc-bar {
  height: 6px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.08);
  overflow: hidden;
}

.cc-bar__fill {
  display: block;
  height: 100%;
  border-radius: 999px;
  transition: width 0.28s ease;
}

.cc-bar__fill--achieved {
  background: #10b981;
}

.cc-bar__fill--on_track {
  background: #3b82f6;
}

.cc-bar__fill--behind {
  background: #f59e0b;
}

.cc-bar__fill--unavailable,
.cc-bar__fill--unset {
  background: #94a3b8;
}

.cc-pace-note {
  margin: 0;
  font-size: 0.75rem;
  color: var(--bm-text-muted);
}

.cc-slot-pill {
  font-size: 0.72rem;
  font-weight: 600;
  padding: 0.26rem 0.65rem;
  border-radius: 999px;
  background: rgba(59, 130, 246, 0.1);
  color: #1d4ed8;
  white-space: nowrap;
}

.cc-empty-brief p {
  margin: 0;
  font-size: 0.82rem;
  color: var(--bm-text-muted);
}

.cc-brief-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.65rem;
}

.cc-brief-item {
  padding: 0.72rem 0.85rem;
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.56);
  border: 1px solid rgba(15, 23, 42, 0.08);
}

.cc-brief-body {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
}

.cc-brief-title-row {
  display: flex;
  align-items: center;
  gap: 0.48rem;
  font-size: 0.84rem;
  color: var(--bm-text-primary);
}

.cc-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex-shrink: 0;
}

.cc-dot--high {
  background: #f59e0b;
}

.cc-dot--positive {
  background: #10b981;
}

.cc-dot--medium {
  background: #3b82f6;
}

.cc-brief-detail {
  margin: 0;
  font-size: 0.77rem;
  line-height: 1.45;
  color: var(--bm-text-muted);
}

.cc-brief-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  margin-top: 0.2rem;
  flex-wrap: wrap;
}

.cc-evidence {
  font-size: 0.71rem;
  font-weight: 600;
  color: var(--bm-text-muted);
  background: rgba(15, 23, 42, 0.05);
  padding: 0.16rem 0.52rem;
  border-radius: 999px;
}

.cc-cta-btn {
  padding: 0.3rem 0.74rem;
  border: 1px solid rgba(59, 130, 246, 0.25);
  background: rgba(59, 130, 246, 0.09);
  color: #1d4ed8;
}

.cc-cta-btn:hover {
  background: rgba(59, 130, 246, 0.16);
}

:global([data-theme='dark']) .cc-ghost-btn {
  background: rgba(255, 255, 255, 0.07);
  border-color: rgba(255, 255, 255, 0.14);
}

:global([data-theme='dark']) .cc-goal-form,
:global([data-theme='dark']) .cc-brief-item {
  background: rgba(255, 255, 255, 0.04);
  border-color: rgba(255, 255, 255, 0.1);
}

:global([data-theme='dark']) .cc-field input {
  background: rgba(15, 23, 42, 0.65);
  border-color: rgba(255, 255, 255, 0.14);
}

:global([data-theme='dark']) .cc-bar {
  background: rgba(255, 255, 255, 0.1);
}

:global([data-theme='dark']) .cc-evidence {
  background: rgba(255, 255, 255, 0.08);
}

:global([data-theme='dark']) .cc-slot-pill,
:global([data-theme='dark']) .cc-cta-btn {
  background: rgba(96, 165, 250, 0.16);
  border-color: rgba(96, 165, 250, 0.32);
  color: #93c5fd;
}

:global([data-theme='dark']) .cc-badge--achieved {
  background: rgba(16, 185, 129, 0.2);
  color: #6ee7b7;
}

:global([data-theme='dark']) .cc-badge--on_track {
  background: rgba(59, 130, 246, 0.2);
  color: #93c5fd;
}

:global([data-theme='dark']) .cc-badge--behind {
  background: rgba(245, 158, 11, 0.22);
  color: #fcd34d;
}

@media (max-width: 960px) {
  .cc-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (max-width: 560px) {
  .cc-goal-inputs {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
