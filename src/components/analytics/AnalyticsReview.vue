<script setup lang="ts">
import { computed, nextTick, ref } from 'vue';
import { apiRequest } from '@/services/api';
import type { metricFacts, comparisons, importHealth } from '../../../server/services/analyticsReview';
import type { cohorts, backtestDrops } from '../../../server/services/analyticsEvidence';
import type { journeys, reconcile } from '../../../server/services/analyticsImports';
import type { Brand } from '../../../server/types';

type Review = {
  engagementField?: string;
  accounts: string[];
  version: string;
  dateFrom: string;
  dateTo: string;
  previousFrom: string;
  previousTo: string;
  facts: ReturnType<typeof metricFacts>;
  comparison: ReturnType<typeof comparisons>;
  health: ReturnType<typeof importHealth>;
  cohorts: ReturnType<typeof cohorts>;
  history: NonNullable<Brand['alertHistory']>;
  backtests: Array<ReturnType<typeof backtestDrops> & { account: string }>;
};
type Traffic = ReturnType<typeof journeys> & {
  postKeys: { id: string; title: string }[];
  retainedFrom: string | null;
};
type Comparison = { differences: ReturnType<typeof reconcile>; archives: { id: string; title: string }[] };
const props = defineProps<{ blogId: number; network: string; days: number }>();
const emit = defineEmits<{ refresh: [] }>();
const panel = ref<HTMLDetailsElement>();
const data = ref<Review>();
const busy = ref(false),
  error = ref(''),
  result = ref(''),
  active = ref('Metrics'),
  field = ref('impressions');
const from = ref(''),
  to = ref(''),
  priorFrom = ref(''),
  priorTo = ref(''),
  account = ref(''),
  completed = ref(false);
const appliedAccount = ref(''),
  mode = ref<'observed' | 'matched'>('matched');
const traffic = ref<Traffic>(),
  comparison = ref<Comparison>(),
  lookback = ref(7);
const provider = computed(() => !['brandSummary', 'web'].includes(props.network));
const tabs = computed(() => [
  'Metrics',
  'Compare',
  'Imports',
  'Cohorts',
  'Alerts',
  ...(provider.value ? ['Reconcile'] : []),
  'Attribution'
]);
const current = computed(() => data.value?.facts.find((f) => f.field === field.value));
const number = (v: number | null | undefined) =>
  v == null ? 'Unavailable' : v.toLocaleString(undefined, { maximumFractionDigits: 2 });
const pct = (v: number | null) => (v == null ? 'Unavailable' : number(v) + '%');
const csv = computed(
  () =>
    '/api/v2/evolution/export.csv?' +
    new URLSearchParams({
      blogId: String(props.blogId),
      network: props.network,
      dateFrom: data.value?.dateFrom ?? '',
      dateTo: data.value?.dateTo ?? '',
      accountId: appliedAccount.value
    })
);
async function run(task: () => Promise<void>) {
  if (busy.value) return;
  busy.value = true;
  error.value = '';
  result.value = '';
  try {
    await task();
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Request failed.';
  } finally {
    busy.value = false;
  }
}
async function load() {
  const query = new URLSearchParams({
    blogId: String(props.blogId),
    network: props.network,
    days: String(props.days),
    completed: completed.value ? '1' : '0'
  });
  for (const [k, v] of Object.entries({
    dateFrom: from.value,
    dateTo: to.value,
    previousFrom: priorFrom.value,
    previousTo: priorTo.value,
    accountId: account.value
  }))
    if (v) query.set(k, v);
  const res = await apiRequest<{ data: Review }>('/api/v2/evolution/review?' + query);
  appliedAccount.value = query.get('accountId') ?? '';
  data.value = res.data;
  traffic.value = undefined;
  comparison.value = undefined;
  if (active.value === 'Attribution') await reloadOrders();
  if (field.value === 'engagement')
    field.value = res.data.engagementField ?? res.data.facts.find((f) => f.field.startsWith('engagement.'))?.field ?? 'engagement';
}
function inspect(id: string) {
  if (!panel.value || busy.value) return;
  field.value = id;
  active.value = 'Metrics';
  from.value = to.value = priorFrom.value = priorTo.value = account.value = '';
  completed.value = false;
  panel.value.open = true;
  void run(load);
  void nextTick(() => panel.value?.scrollIntoView?.({ block: 'start' }));
}
defineExpose({ inspect });
async function reloadOrders() {
  traffic.value = undefined;
  const q = new URLSearchParams({
    blogId: String(props.blogId),
    dateFrom: data.value!.dateFrom,
    dateTo: data.value!.dateTo,
    lookback: String(lookback.value)
  });
  traffic.value = (await apiRequest<{ data: Traffic }>('/api/v2/evolution/attribution?' + q)).data;
}
function post<T>(body: object) {
  return apiRequest<{ data: T }>('/api/v2/evolution/review', {
    method: 'POST',
    body: JSON.stringify({ blogId: props.blogId, ...body })
  });
}
function upload(event: Event, action: 'orders' | 'reconcile') {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  void run(async () => {
    if (file.size > 256000) throw new Error('Choose a JSON file under 256 KB.');
    const rows = JSON.parse(await file.text());
    const res = await post<Comparison>({
      action,
      rows,
      network: props.network,
      dateFrom: data.value!.dateFrom,
      dateTo: data.value!.dateTo
    });
    if (action === 'orders') {
      await reloadOrders();
      result.value = 'Order import complete.';
    } else comparison.value = res.data;
  });
}
function retry(net: string, dates: string[]) {
  void run(async () => {
    await apiRequest('/api/v2/brands/' + props.blogId + '/sync', {
      method: 'POST',
      body: JSON.stringify({ network: net, retryDates: dates.length ? dates.slice(0, 6) : undefined })
    });
    await load();
    emit('refresh');
    result.value = 'Refresh attempted. Check the latest status below.';
  });
}
function dismiss(id: string) {
  void run(async () => {
    await post({ action: 'dismiss', id });
    await load();
  });
}
function toggle() {
  if (panel.value?.open && !data.value) void run(load);
}
function show(tab: string) {
  active.value = tab;
  error.value = result.value = '';
  if (tab === 'Attribution' && !traffic.value) void run(reloadOrders);
}
</script>

<template>
  <details ref="panel" class="review bm-card" @toggle="toggle">
    <summary>Inspect metrics and compare periods</summary>
    <div class="inner">
      <form @submit.prevent="run(load)">
        <label v-if="provider"
          >Account<select v-model="account">
            <option value="">All accounts</option>
            <option v-for="a in data?.accounts" :key="a">{{ a }}</option>
          </select></label
        >
        <label>From<input type="date" v-model="from" :required="!!to" /></label>
        <label>Through<input type="date" v-model="to" :required="!!from" /></label>
        <label v-if="active === 'Compare'"
          >Previous from<input type="date" v-model="priorFrom" :required="!!priorTo"
        /></label>
        <label v-if="active === 'Compare'"
          >Previous through<input type="date" v-model="priorTo" :required="!!priorFrom"
        /></label>
        <label class="check"><input type="checkbox" v-model="completed" /> Completed days only</label>
        <button type="submit" :disabled="busy">Apply</button>
      </form>
      <p role="status" v-if="busy">Loading…</p>
      <p role="alert" v-if="error">{{ error }}</p>
      <p role="status" v-if="result">{{ result }}</p>
      <template v-if="data">
        <p class="muted">
          {{ data.dateFrom }} to {{ data.dateTo }} · {{ appliedAccount || 'All accounts' }} · Calculation
          {{ data.version }} · <a :href="csv">Download CSV</a>
        </p>
        <nav aria-label="Analytics tools">
          <button
            v-for="tab in tabs"
            :key="tab"
            type="button"
            :disabled="busy"
            :aria-pressed="active === tab"
            @click="show(tab)"
          >
            {{ tab }}
          </button>
        </nav>
        <section v-if="active === 'Metrics'">
          <label
            >Metric<select v-model="field">
              <option v-for="f in data.facts" :key="f.field" :value="f.field">
                {{ f.field }} · {{ f.unit }}
              </option>
            </select></label
          >
          <template v-if="current">
            <strong>{{ number(current.value) }} {{ current.unit }} · {{ current.status }}</strong>
            <dl>
              <dt>Calculation</dt>
              <dd>{{ current.formula }}</dd>
              <dt>Source</dt>
              <dd>{{ current.source }} · {{ current.accounts.join(', ') || 'No account identified' }}</dd>
              <dt>Calendar</dt>
              <dd>{{ current.calendar }}</dd>
              <dt>Last observation</dt>
              <dd>{{ current.last || 'Unknown' }}</dd>
              <dt>Coverage</dt>
              <dd>{{ current.measured }} of {{ current.days }} days</dd>
              <dt>Exclusions</dt>
              <dd>{{ current.excluded || 'None recorded' }}</dd>
            </dl>
          </template>
          <p v-else>No measurement returned for this metric.</p>
        </section>
        <section v-else-if="active === 'Compare'">
          <label
            >Comparison basis<select v-model="mode">
              <option value="matched">Matched account-days</option>
              <option value="observed">All observed totals</option>
            </select></label
          >
          <p>
            Previous period {{ data.previousFrom }} to {{ data.previousTo }}. Matches use the same account and
            day offset. Observed totals can cover different days.
          </p>
          <div class="scroll">
            <table>
              <thead>
                <tr>
                  <th>Unit</th>
                  <th>Current</th>
                  <th>Previous</th>
                  <th>Change</th>
                  <th>Matched</th>
                  <th>Only current / previous</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="c in data.comparison" :key="c.field">
                  <th>{{ c.unit }}</th>
                  <td>{{ number(c[mode].now) }}</td>
                  <td>{{ number(c[mode].then) }}</td>
                  <td>{{ pct(c[mode].pct) }}</td>
                  <td>{{ c.paired }} / {{ c.expected }}</td>
                  <td>{{ c.onlyNow }} / {{ c.onlyThen }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>
        <section v-else-if="active === 'Imports'">
          <p>
            Connected accounts across the brand. Reports become stale after a failed refresh or 48 hours
            without a complete import.
          </p>
          <article v-for="h in data.health" :key="h.network">
            <strong>{{ h.network }} · {{ h.account }} · {{ h.status }}{{ h.stale ? ' · Stale' : '' }}</strong>
            <p>
              Last complete refresh {{ h.success || 'unknown' }} · Latest attempt {{ h.attempt || 'unknown' }}
              {{ h.generation }}
            </p>
            <p>{{ [h.issue, h.pages, ...h.missing].filter(Boolean).join(' · ') }}</p>
            <p v-if="h.pendingViews.length">Missing views {{ h.pendingViews.join(', ') }}</p>
            <p v-if="h.pendingInteractions.length">
              Missing interactions {{ h.pendingInteractions.join(', ') }}
            </p>
            <button
              v-if="h.dates.length || h.pages || h.status === 'partial' || h.stale"
              :disabled="busy"
              @click="retry(h.network, h.dates)"
            >
              {{
                h.dates.length
                  ? 'Retry ' + Math.min(h.dates.length, 6) + ' missing days'
                  : 'Retry ' + h.network + ' import'
              }}
            </button>
          </article>
          <p v-if="!data.health.length">No connected providers.</p>
        </section>
        <section v-else-if="active === 'Cohorts'">
          <p>
            {{ data.cohorts.total }} posts · {{ data.cohorts.unidentified }} without account, format or
            publication time. Each group uses the first observation within six hours after its milestone.
          </p>
          <details
            v-for="g in data.cohorts.groups"
            :key="[g.network, g.account, g.format, g.age, g.unit].join('/')"
          >
            <summary>
              {{ g.network }} · {{ g.account }} · {{ g.format }} · {{ g.age }} · Median {{ number(g.median) }}
              {{ g.unit }}
            </summary>
            <p>
              {{ g.count }} measured · Range {{ g.min }} to {{ g.max }} · {{ g.excluded }} without this
              measurement
            </p>
            <p v-for="p in g.posts" :key="p.id">{{ p.title || p.id }} · {{ p.value }} · {{ p.observedAt }}</p>
          </details>
          <p v-if="!data.cohorts.groups.length">No measured milestones yet.</p>
        </section>
        <section v-else-if="active === 'Alerts'">
          <p>
            Reach declines of at least 50% against the prior week. A false alert recovers above that threshold
            over the following three days. The baseline uses the latest day alone.
          </p>
          <p v-for="b in data.backtests" :key="b.account">
            {{ b.account }} · {{ b.tested }} windows · False alerts {{ b.rule.falseAlerts }} /
            {{ b.rule.alerts }} ({{ pct(b.rule.rate) }}) · Baseline {{ b.baseline.falseAlerts }} /
            {{ b.baseline.alerts }} ({{ pct(b.baseline.rate) }})
          </p>
          <h4>Recent brand alerts</h4>
          <article v-for="a in data.history" :key="a.id">
            <strong>{{ a.state }} · {{ a.at }}</strong>
            <p>{{ a.reason }}</p>
            <button
              v-if="
                a.state === 'triggered' &&
                !data.history.some((h) => h.key === a.key && h.state === 'dismissed')
              "
              :disabled="busy"
              @click="dismiss(a.id)"
            >
              Dismiss
            </button>
          </article>
          <p v-if="!data.history.length">No alert decisions recorded yet.</p>
        </section>
        <section v-else-if="active === 'Reconcile'">
          <p>
            Choose an authorized provider export normalized to a JSON array of daily totals. Each row
            specifies its own account. Uploading archives the original and corrected sheets. Incompatible rows
            stay uncorrected. Revenue requires a verified attribution window. TikTok and Meta imports do not provide one.
          </p>
          <code
            >[{"accountId":"123","date":"2026-12-01","unit":"reach","timezone":"America/Los_Angeles","currency":null,"attributionWindow":null,"value":100}]</code
          >
          <label
            >Import daily totals<input
              type="file"
              accept=".json"
              :disabled="busy"
              @change="upload($event, 'reconcile')"
          /></label>
          <template v-if="comparison">
            <a v-for="r in comparison.archives" :key="r.id" :href="'/api/v2/reports/' + r.id + '/download'"
              >{{ r.title }} PDF</a
            >
            <article v-for="(d, i) in comparison.differences" :key="i">
              {{ d.date }} · {{ d.account }} · {{ d.unit }} {{ d.currency }} · {{ d.timezone }}
              {{ d.attributionWindow }}<br />
              Recorded {{ number(d.local) }} · Native {{ number(d.native) }} · Difference
              {{ number(d.delta) }} · {{ d.reason }}
            </article>
          </template>
        </section>
        <section v-else>
          <p>
            Brand-wide attribution. Set utm_content to a post ID on a tracked link. For HTTPS SmartLinks, add
            voution_session=auto to the destination query. Save the resulting session ID at checkout. For
            website clicks, use the tracker session ID. Import confirmed orders with that ID. Duplicate
            transaction IDs count once.
          </p>
          <label
            >Lookback<select v-model.number="lookback" :disabled="busy" @change="run(reloadOrders)">
              <option v-for="n in [1, 7, 30]" :key="n" :value="n">{{ n }} days</option>
            </select></label
          >
          <code
            >[{"transactionId":"order-1","sessionId":"ses_example","at":"2026-12-01T10:00:00Z","currency":"USD","amount":49}]</code
          >
          <label
            >Import orders<input
              type="file"
              accept=".json"
              :disabled="busy"
              @change="upload($event, 'orders')"
          /></label>
          <template v-if="traffic">
            <p>
              {{ traffic.rule }} {{ traffic.clicks }} clicks · {{ traffic.unknownClicks }} without a matching
              post. Retained history starts {{ traffic.retainedFrom || 'at an unknown date' }}.
            </p>
            <details>
              <summary>Post IDs for tracking</summary>
              <p v-for="p in traffic.postKeys" :key="p.id">{{ p.id }} · {{ p.title }}</p>
            </details>
            <article v-for="(g, i) in traffic.groups" :key="i">
              <strong>{{ g.pillar }} · {{ g.source }} · {{ g.post }}</strong>
              <p>
                {{ g.sessions }} converting sessions · {{ g.orders }} orders · {{ g.currency }}
                {{ number(g.revenue) }}
              </p>
            </article>
            <p v-if="!traffic.groups.length">No confirmed orders in this period.</p>
          </template>
        </section>
      </template>
    </div>
  </details>
</template>

<style scoped>
.review {
  margin-bottom: 16px;
  min-width: 0;
  scroll-margin-top: 84px;
  overflow-wrap: anywhere;
  font-size: 0.875rem;
  line-height: 1.5;
}
summary {
  cursor: pointer;
  font-weight: 600;
  padding: 13px 16px;
}
.inner,
section {
  display: grid;
  gap: 14px;
  min-width: 0;
}
.inner {
  padding: 0 16px 18px;
}
form,
nav {
  display: flex;
  flex-wrap: wrap;
  align-items: end;
  gap: 10px;
}
label {
  display: grid;
  gap: 4px;
  max-width: 100%;
  width: fit-content;
  font-weight: 500;
}
.check {
  display: flex;
  align-items: center;
  min-height: 36px;
}
button,
input,
select {
  font: inherit;
  color: inherit;
  background: transparent;
  border: 1px solid color-mix(in srgb, currentColor 26%, transparent);
  border-radius: 7px;
  padding: 7px 10px;
  max-width: 100%;
  min-width: 0;
}
select option {
  color: CanvasText;
  background: Canvas;
}
button {
  cursor: pointer;
  font-weight: 600;
}
button:disabled {
  opacity: 0.6;
}
button[aria-pressed='true'],
button[type='submit'] {
  background: #145844;
  color: white;
}
nav {
  border-bottom: 1px solid color-mix(in srgb, currentColor 18%, transparent);
  padding-bottom: 12px;
}
nav button {
  border-color: transparent;
}
article,
section details,
code {
  background: color-mix(in srgb, currentColor 5%, transparent);
  border-radius: 9px;
  padding: 12px;
}
article,
dl {
  display: grid;
  gap: 7px;
  justify-items: start;
}
dl {
  grid-template-columns: minmax(90px, auto) 1fr;
  column-gap: 20px;
}
dt,
.muted {
  opacity: 0.8;
}
dd,
p,
dl,
h4 {
  margin: 0;
}
.scroll {
  overflow: auto;
}
table {
  width: 100%;
  border-collapse: collapse;
  text-align: left;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
td,
th {
  padding: 9px 12px;
  border-bottom: 1px solid color-mix(in srgb, currentColor 15%, transparent);
}
section summary {
  padding: 0;
}
a {
  color: inherit;
  text-decoration: underline;
}
</style>
