<template>
  <div ref="landing" class="bm-public-page bm-ag-landing">
    <a href="#landing-main" class="bm-skip-link">Skip to content</a>
    <BrandHeaderPublic :show-announcement="true" v-model:lang="heroLang" />

    <main id="landing-main" tabindex="-1">
      <!-- 1. Centered Weightless Hero (Typewriter Entrance -> Lockup & Pill CTAs Bloom) -->
      <section ref="heroSection" class="bm-ag-hero" aria-labelledby="landing-title">
        <HeroSignalField :dark="store.theme === 'dark'" :scroll-progress="heroScroll" variant="hero" />

        <div class="bm-ag-hero__content" :style="heroLiftStyle">
          <div class="bm-ag-hero__lockup" :class="{ 'bm-is-visible': heroTyped }">
            <VoutionMotionLogo v-if="heroTyped" mode="once" :height="32" />
            <VoutionLogo v-else variant="lockup" :height="32" />
          </div>

          <h1 id="landing-title" class="bm-ag-hero__title">
            <TypewriterText
              :key="heroLang"
              :lines="heroLang === 'en' ? ['Run social media with AI.', 'Publish only what you approve.'] : ['Kelola sosmed pakai AI.', 'Tayang hanya yang kamu setujui.']"
              trigger="mount"
              :active="store.splashComplete"
              :char-delay-ms="22"
              :start-delay-ms="40"
              @complete="heroTyped = true"
            />
          </h1>

          <div class="bm-ag-hero__actions" :class="{ 'bm-is-visible': heroTyped }">
            <router-link to="/docs" class="bm-public-button">
              {{ heroLang === 'en' ? 'Connect AI Agent (MCP)' : 'Hubungkan AI Agent (MCP)' }}
            </router-link>
            <router-link
              :to="store.isAuthenticated ? '/evolution/brandSummary' : '/register'"
              class="bm-public-button bm-public-button--primary"
            >
              <span>
                {{
                  store.isAuthenticated
                    ? 'Open workspace'
                    : heroLang === 'en'
                      ? 'Start 14-day free trial'
                      : 'Coba gratis 14 hari'
                }}
              </span>
              <span aria-hidden="true">↗</span>
            </router-link>
          </div>

          <div class="bm-agent-strip" :class="{ 'bm-is-visible': heroTyped }" aria-label="Compatible AI agents">
            <span class="bm-agent-strip__label">{{ heroLang === 'en' ? 'Works with' : 'Terhubung ke' }}</span>
            <div class="bm-agent-logos" role="list">
              <span
                v-for="agent in compatibleAgents"
                :key="agent.id"
                class="bm-agent-chip"
                role="listitem"
                :title="agent.name"
              >
                <img
                  :src="agent.logo"
                  :alt="`${agent.name} logo`"
                  width="18"
                  height="18"
                  class="bm-agent-chip__logo"
                  :class="{ 'bm-agent-chip__logo--mono': agent.mono }"
                />
                <span class="bm-agent-chip__name">{{ agent.name }}</span>
              </span>
            </div>
          </div>
        </div>

        <a
          href="#showcase"
          class="bm-scroll-cue"
          :class="{ 'bm-is-visible': heroTyped }"
          :style="{ opacity: heroTyped ? Math.max(0, 1 - heroScroll * 3.2) : 0 }"
        >
          <span>Scroll to explore</span>
          <span aria-hidden="true">↓</span>
        </a>
      </section>

      <!-- 2. Full-Width Scroll-Scrubbed Antigravity Product Demo Video Stage (+ Interactive Sandbox Switch) -->
      <section id="showcase" ref="showcaseSection" class="bm-ag-stage-wrap" aria-label="Product demo video showcase">
        <div v-if="stageMode === 'video'" class="bm-ag-cinema-stage" :style="stageStyle">
          <ProductDemoReel @open-sandbox="stageMode = 'sandbox'" />
        </div>

        <div v-else class="bm-ag-stage" :style="stageStyle">
          <div class="bm-ag-stage__bar">
            <div class="bm-ag-stage__brand">
              <span class="bm-stage-dot" aria-hidden="true"></span>
              <span>Voution Live Workspace Sandbox</span>
            </div>
            <div class="bm-stage-tabs" role="tablist" aria-label="Interactive preview modes">
              <button
                type="button"
                class="bm-stage-tab bm-stage-tab--back"
                @click="stageMode = 'video'"
              >
                ← Back to video demo
              </button>
              <button
                type="button"
                role="tab"
                class="bm-stage-tab"
                :class="{ 'bm-stage-tab--active': stageTab === 'analytics' }"
                :aria-selected="stageTab === 'analytics'"
                @click="stageTab = 'analytics'"
              >
                Analytics Chart
              </button>
              <button
                type="button"
                role="tab"
                class="bm-stage-tab"
                :class="{ 'bm-stage-tab--active': stageTab === 'ai' }"
                :aria-selected="stageTab === 'ai'"
                @click="stageTab = 'ai'"
              >
                AI Caption Composer
              </button>
              <button
                type="button"
                role="tab"
                class="bm-stage-tab"
                :class="{ 'bm-stage-tab--active': stageTab === 'tracker' }"
                :aria-selected="stageTab === 'tracker'"
                @click="stageTab = 'tracker'"
              >
                Live Web Tracker
              </button>
            </div>
          </div>

          <div class="bm-ag-stage__body">
            <!-- Tab 1: Interactive Analytics Demo -->
            <section
              v-if="stageTab === 'analytics'"
              id="analytics-demo"
              class="bm-stage-pane"
              aria-labelledby="analytics-demo-title"
              tabindex="-1"
            >
              <div class="bm-stage-pane__head">
                <div>
                  <span class="bm-stage-kicker">Sample data</span>
                  <h2 id="analytics-demo-title">Brand Summary trend</h2>
                </div>
                <div class="bm-stage-controls">
                  <label for="stage-days" class="sr-only">Demo date range</label>
                  <select id="stage-days" v-model.number="demoDays" class="bm-stage-select">
                    <option v-for="days in [7, 14, 30]" :key="days" :value="days">Last {{ days }} days</option>
                  </select>
                </div>
              </div>

              <dl class="bm-stage-kpis" aria-live="polite">
                <div class="bm-stage-kpi">
                  <dt>Total impressions</dt>
                  <dd class="tabular-nums">{{ demoImpressions.toLocaleString() }}</dd>
                </div>
                <div class="bm-stage-kpi">
                  <dt>Average daily reach</dt>
                  <dd class="tabular-nums">{{ demoAverageReach.toLocaleString() }}</dd>
                </div>
                <div class="bm-stage-kpi">
                  <dt>Estimated clicks</dt>
                  <dd class="tabular-nums">{{ demoTotalClicks.toLocaleString() }}</dd>
                </div>
              </dl>

              <InteractiveMetricChart :key="demoDays" :series="demoSeries" />
            </section>

            <!-- Tab 2: Live Workers AI Caption Composer -->
            <section v-else-if="stageTab === 'ai'" class="bm-stage-pane" aria-label="Live caption composer">
              <div class="bm-stage-pane__head">
                <div>
                  <span class="bm-stage-kicker">Live Workers AI endpoint</span>
                  <h2>Draft a LinkedIn post in Indonesian</h2>
                </div>
                <code class="bm-stage-endpoint">POST /api/v2/integrations/ai/natural-language-scheduling</code>
              </div>

              <form class="bm-stage-ai-form" @submit.prevent="runAiComposer">
                <label for="hero-ai-input" class="sr-only">Post topic</label>
                <input
                  id="hero-ai-input"
                  v-model="aiPrompt"
                  type="text"
                  class="bm-stage-input"
                  placeholder="Describe what you are announcing..."
                  required
                />
                <button type="submit" class="bm-stage-submit" :disabled="aiLoading">
                  {{ aiLoading ? 'Drafting...' : 'Generate draft' }}
                </button>
              </form>

              <div class="bm-stage-ai-actions">
                <button
                  type="button"
                  class="bm-stage-text-btn"
                  @click="aiPrompt = 'Tulis pengumuman peluncuran koleksi akhir tahun untuk LinkedIn'"
                >
                  Insert sample Indonesian prompt
                </button>
              </div>

              <p v-if="aiError" class="bm-stage-alert" role="alert">{{ aiError }}</p>
              <div v-if="aiResult" class="bm-stage-output" role="status">{{ aiResult }}</div>
            </section>

            <!-- Tab 3: Live First-Party Web Tracker -->
            <section v-else class="bm-stage-pane" aria-label="Live web attribution tracker">
              <div class="bm-stage-pane__head">
                <div>
                  <span class="bm-stage-kicker">First-party telemetry</span>
                  <h2>Live Cloudflare Edge attribution log</h2>
                </div>
                <button type="button" class="bm-stage-outline-btn" @click="loadTelemetry">
                  Refresh session log
                </button>
              </div>

              <p class="bm-stage-desc">
                Your current browser session is captured directly via <code>/tracker.js</code> and stored in Cloudflare D1.
              </p>

              <dl class="bm-stage-telemetry">
                <div>
                  <dt>Visitor ID</dt>
                  <dd>{{ snapshot.visitorId || 'Initializing...' }}</dd>
                </div>
                <div>
                  <dt>Session cookie</dt>
                  <dd>{{ snapshot.cookie || 'Pending session' }}</dd>
                </div>
                <div>
                  <dt>Latest event</dt>
                  <dd v-if="recentEvents.length">
                    {{ recentEvents[0].eventName }} on {{ recentEvents[0].path }} ({{ recentEvents[0].timestamp.slice(11, 19) }})
                  </dd>
                  <dd v-else>Waiting for a session event.</dd>
                </div>
                <div>
                  <dt>Edge API status</dt>
                  <dd>{{ readiness || 'Checking...' }}</dd>
                </div>
              </dl>
            </section>
          </div>
        </div>
      </section>

      <!-- 3. Undulating Floating Icon Wave + Scroll-Triggered Typewriter Statement -->
      <section class="bm-ag-wave-section" aria-labelledby="platform-statement">
        <FloatingIconWave />
        <div class="bm-ag-container bm-statement-wrap">
          <h2 id="platform-statement" class="bm-statement-text">
            <TypewriterText
              :lines="[
                'Voution is our real-time analytics and',
                'publishing platform, letting teams manage',
                'every brand from one Cloudflare Edge workspace.'
              ]"
              trigger="scroll"
              :char-delay-ms="18"
              :start-delay-ms="60"
              :show-caret="true"
              :persist-caret="true"
            />
          </h2>
        </div>
      </section>

      <!-- 4. Open-Canvas Split Feature Rows (Antigravity Product Surfaces) -->
      <section id="capabilities" class="bm-ag-container bm-ag-surfaces" aria-label="Product surfaces">
        <!-- Row 1: Analytics & 3D Telemetry (Light Atmospheric Frame) -->
        <article class="bm-surface-row" data-scroll-reveal>
          <div class="bm-surface-copy">
            <h3>Voution Analytics</h3>
            <p>
              Compare impressions, reach, followers, and paid ROAS across 15 channels. Inspect active website visitors on a live 3D globe backed by Cloudflare country headers.
            </p>
            <router-link :to="workspaceLink('/evolution/web/real-time')" class="bm-surface-link">
              Open Real-Time Analytics <span aria-hidden="true">↗</span>
            </router-link>
          </div>
          <div class="bm-surface-frame bm-surface-frame--mist">
            <div class="bm-preview-card">
              <div class="bm-preview-card__top">
                <span class="bm-preview-pill">tracker.js · Live 5s</span>
                <span class="bm-preview-meta">{{ readiness || 'Cloudflare D1 Edge' }}</span>
              </div>
              <div class="bm-preview-rows">
                <div class="bm-preview-item">
                  <strong>First-party attribution</strong>
                  <span>Captures pageviews, UTMs, referrers, and country codes without third-party cookies.</span>
                </div>
                <div class="bm-preview-item">
                  <strong>Competitor benchmark &amp; hashtags</strong>
                  <span>Compare public profile cadence alongside your brand trend series.</span>
                </div>
                <div class="bm-preview-item">
                  <strong>RFC 4180 CSV exports</strong>
                  <span>Download clean daily breakdowns for any 7, 14, or 30 day window.</span>
                </div>
              </div>
            </div>
          </div>
        </article>

        <!-- Row 2: Planner, Cron & Comment-to-DM (Dark Obsidian Surface) -->
        <article class="bm-surface-row" data-scroll-reveal>
          <div class="bm-surface-copy">
            <h3>Voution Planner</h3>
            <p>
              Schedule campaigns across networks from one calendar, automate evergreen queues with AutoLists, and answer comments instantly via signed Comment-to-DM webhooks.
            </p>
            <router-link :to="workspaceLink('/planner')" class="bm-surface-link">
              Open Planning Calendar <span aria-hidden="true">↗</span>
            </router-link>
          </div>
          <div class="bm-surface-frame bm-surface-frame--obsidian">
            <div class="bm-obsidian-grid">
              <div class="bm-obsidian-pane">
                <span class="bm-stage-kicker">Cloudflare Cron · */5 * * * *</span>
                <h4>Automated Publishing Queue</h4>
                <ul>
                  <li>OAuth2 auto-refresh for Google/YouTube, X, and TikTok tokens</li>
                  <li>Single-tenant workspace isolation on manual trigger</li>
                  <li>Workers AI caption drafting with brand voice &amp; banned words</li>
                </ul>
              </div>
              <div class="bm-obsidian-pane">
                <span class="bm-stage-kicker">HMAC-SHA256 Webhooks</span>
                <h4>Comment-to-DM Automation</h4>
                <ul>
                  <li>Fail-closed webhook signature verification</li>
                  <li>Keyword-matched instant DM &amp; link dispatch</li>
                  <li>Execution timeline log &amp; Unified Inbox sync</li>
                </ul>
              </div>
            </div>
          </div>
        </article>

        <!-- Row 3: SmartLinks & Reporting Studio (Crisp White Surface) -->
        <article class="bm-surface-row" data-scroll-reveal>
          <div class="bm-surface-copy">
            <h3>Voution Studio &amp; SmartLinks</h3>
            <p>
              Publish custom bio pages at <code>/bio/:slug</code> with outbound click tracking, assemble modular Reporting Studio decks, and export binary PDF 1.4 client reports.
            </p>
            <router-link :to="workspaceLink('/smartlink')" class="bm-surface-link">
              Open SmartLinks &amp; Studio <span aria-hidden="true">↗</span>
            </router-link>
          </div>
          <div class="bm-surface-frame bm-surface-frame--clean">
            <div class="bm-preview-card bm-preview-card--flat">
              <div class="bm-preview-card__top">
                <span class="bm-preview-pill">/bio/:slug &amp; PDF 1.4</span>
                <span class="bm-preview-meta">White-label ready</span>
              </div>
              <div class="bm-preview-rows">
                <div class="bm-preview-item">
                  <strong>Global SmartLink resolution</strong>
                  <span>Public bio links resolve globally from Cloudflare D1 and record every click.</span>
                </div>
                <div class="bm-preview-item">
                  <strong>Binary PDF 1.4 reports</strong>
                  <span>Generate executive KPI summaries and daily breakdowns with custom brand headers.</span>
                </div>
                <div class="bm-preview-item">
                  <strong>Unified Inbox &amp; Approvals</strong>
                  <span>Review posts with team members and triage DMs, comments, and reviews in one queue.</span>
                </div>
              </div>
            </div>
          </div>
        </article>
      </section>

      <!-- 5. Split Editorial Header + Interactive Use-Case Switcher -->
      <section id="use-cases" class="bm-ag-container bm-ag-usecases" aria-labelledby="usecases-heading">
        <div class="bm-usecases-head" data-scroll-reveal>
          <h2 id="usecases-heading">Built for teams managing multiple brands</h2>
          <p>
            Voution scales cleanly whether you run a solo creator channel, an agency portfolio, or cross-network paid media campaigns.
          </p>
        </div>

        <div class="bm-carousel-stage" data-scroll-reveal>
          <article class="bm-case-slide">
            <div class="bm-case-slide__visual">
              <span class="bm-case-badge">{{ activeCase.badge }}</span>
              <h3>{{ activeCase.headline }}</h3>
              <ul class="bm-case-metrics">
                <li v-for="pt in activeCase.highlights" :key="pt">{{ pt }}</li>
              </ul>
            </div>
            <div class="bm-case-slide__footer">
              <div>
                <h4>{{ activeCase.title }}</h4>
                <p>{{ activeCase.description }}</p>
                <router-link :to="workspaceLink(activeCase.to)" class="bm-surface-link">
                  {{ activeCase.cta }} <span aria-hidden="true">↗</span>
                </router-link>
              </div>
              <div class="bm-case-controls" aria-label="Switch use case">
                <button
                  type="button"
                  class="bm-circle-btn"
                  aria-label="Previous use case"
                  @click="stepCase(-1)"
                >
                  &lt;
                </button>
                <span class="bm-case-counter tabular-nums">{{ caseIndex + 1 }} / {{ useCases.length }}</span>
                <button
                  type="button"
                  class="bm-circle-btn"
                  aria-label="Next use case"
                  @click="stepCase(1)"
                >
                  &gt;
                </button>
              </div>
            </div>
          </article>
        </div>
      </section>

      <!-- 6. Expandable Supported Channels Table -->
      <section id="channels" class="bm-ag-container bm-ag-channels" aria-label="Supported channels">
        <details class="bm-ag-details" data-scroll-reveal>
          <summary>Supported channels and sync architecture (15 integrations)</summary>
          <div class="bm-table-scroll">
            <table class="bm-channel-table">
              <thead>
                <tr>
                  <th>Channel</th>
                  <th>Authentication</th>
                  <th>Capabilities</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="row in channelCapabilityRows" :key="row.name">
                  <th scope="row">{{ row.name }}</th>
                  <td>{{ row.auth }}</td>
                  <td>{{ row.sync }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </details>
      </section>

      <!-- 6.5 Honest Live vs Roadmap & AI Governance Strip -->
      <section class="bm-ag-container bm-roadmap-band" aria-labelledby="roadmap-title">
        <div class="bm-roadmap-head">
          <h2 id="roadmap-title">Built transparently: Live today vs Next up</h2>
          <p>
            No inflated claims or missing-data zeros. Every metric reports measured observations or <code>unavailable</code>, and every AI publish is locked behind a 6-gate SHA-256 approval task.
          </p>
        </div>
        <div class="bm-roadmap-grid">
          <article class="bm-roadmap-card">
            <span class="bm-rm-badge bm-rm-badge--live">Live now</span>
            <h3>11-Channel Publishing, Automation, AI Reply &amp; Safe MCP</h3>
            <ul>
              <li>Live publish to 11 channels (IG Feed/Reels/Stories/Collab, FB, Threads 11-part, TikTok + drafts, YouTube/Shorts up to 1 GB via VPS streamer, LinkedIn PDF carousel, X, Bluesky, Pinterest, Telegram, Discord)</li>
              <li>Self-hosted VPS media server (97 GiB) with multipart uploads up to 1 GB, Range streaming, <code>ffmpeg</code> H.264/AAC auto-transcode &amp; JPEG poster thumbnails</li>
              <li>Flows v2 (Comment-to-DM, keyword DM, Story reply/mention, mandatory-follow gate, natural human delays, spam keyword auto-hide, FB comment auto-like)</li>
              <li>Unified Inbox (incl. FB Messenger) with Knowledge-backed AI Reply Agent (FAQ/catalog/PDF), <code>Draft AI</code> citations &amp; human handoff</li>
              <li>Remote MCP (<code>/mcp</code>, 18 tools) with <strong>OAuth 2.1 + PKCE (S256) + Dynamic Client Registration</strong>, per-brand consent scoping &amp; 6-gate human approval</li>
            </ul>
          </article>
          <article class="bm-roadmap-card">
            <span class="bm-rm-badge">In progress · Roadmap</span>
            <h3>Public App Reviews &amp; Billing Keys</h3>
            <ul>
              <li>Public Meta, Threads, TikTok &amp; Google OAuth App Reviews on <code>voution.com</code> (Phase 5)</li>
              <li>Official Claude &amp; ChatGPT connector directory listing using OAuth 2.1 PKCE at <code>https://voution.com/mcp</code></li>
              <li>Live Stripe (USD) &amp; Midtrans (IDR QRIS/VA) production checkout keys</li>
            </ul>
          </article>
        </div>
      </section>

      <!-- 7. Closing Weightless Liftoff Band -->
      <section class="bm-ag-closing" aria-labelledby="closing-title">
        <HeroSignalField :dark="store.theme === 'dark'" variant="closing" :show-controls="false" />
        <div class="bm-ag-closing__content" data-scroll-reveal>
          <h2 id="closing-title">Ready to ship with verified data?</h2>
          <p>
            Start with a 14-day Growth free trial: up to 8 brands, unlimited scheduled posts, Paid Ads ROAS, PDF/CSV exports, and Remote MCP. Creator starts at $5/mo (Rp49k).
          </p>
          <div class="bm-ag-hero__actions bm-is-visible">
            <router-link to="/pricing" class="bm-public-button">Compare plans</router-link>
            <router-link
              :to="store.isAuthenticated ? '/evolution/brandSummary' : '/register'"
              class="bm-public-button bm-public-button--primary"
            >
              <span>{{ store.isAuthenticated ? 'Open workspace' : 'Start 14-day free trial' }}</span>
              <span aria-hidden="true">↗</span>
            </router-link>
          </div>
        </div>
      </section>
    </main>

    <footer class="bm-ag-footer">
      <div class="bm-ag-container bm-ag-footer__inner">
        <router-link to="/" class="bm-footer-brand" aria-label="Voution home">
          <VoutionLogo variant="lockup" :height="22" decorative />
        </router-link>
        <nav aria-label="Footer navigation">
          <a href="#showcase" class="bm-footer-link">Live Demo</a>
          <a href="#capabilities" class="bm-footer-link">Capabilities</a>
          <router-link to="/pricing" class="bm-footer-link">Pricing</router-link>
          <router-link to="/docs" class="bm-footer-link">Docs &amp; MCP</router-link>
          <router-link to="/changelog" class="bm-footer-link">Changelog</router-link>
          <router-link to="/login" class="bm-footer-link">Sign in</router-link>
          <router-link to="/privacy" class="bm-footer-link">Privacy Policy</router-link>
          <router-link to="/terms" class="bm-footer-link">Terms of Service</router-link>
        </nav>
      </div>
    </footer>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import BrandHeaderPublic from '@/components/common/BrandHeaderPublic.vue';
import VoutionLogo from '@/components/common/VoutionLogo.vue';
import VoutionMotionLogo from '@/components/common/VoutionMotionLogo.vue';
import FloatingIconWave from '@/components/common/motion/FloatingIconWave.vue';
import HeroSignalField from '@/components/common/motion/HeroSignalField.vue';
import InteractiveMetricChart from '@/components/common/motion/InteractiveMetricChart.vue';
import ProductDemoReel from '@/components/common/motion/ProductDemoReel.vue';
import TypewriterText from '@/components/common/motion/TypewriterText.vue';
import { apiRequest } from '@/services/api';
import { getAttributionSnapshot } from '@/services/attribution';
import { useAppStore } from '@/stores/appStore';
import type { AttributionEvent, DailyMetricPoint } from '@/types/api';

const store = useAppStore();
const landing = ref<HTMLElement | null>(null);
const heroSection = ref<HTMLElement | null>(null);
const showcaseSection = ref<HTMLElement | null>(null);

const reducedMotion =
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const heroLang = ref<'en' | 'id'>('en');
const compatibleAgents = [
  { id: 'claude', name: 'Claude', logo: '/logos/agents/claude.svg', mono: false },
  { id: 'chatgpt', name: 'ChatGPT', logo: '/logos/agents/chatgpt.svg', mono: true },
  { id: 'antigravity', name: 'Antigravity', logo: '/logos/agents/antigravity.svg', mono: false },
  { id: 'cursor', name: 'Cursor', logo: '/logos/agents/cursor.svg', mono: true },
  { id: 'devin', name: 'Devin', logo: '/logos/agents/devin.svg', mono: false },
  { id: 'hermes', name: 'Hermes Agent', logo: '/logos/agents/hermes.svg', mono: true },
  { id: 'openclaw', name: 'OpenClaw', logo: '/logos/agents/openclaw.svg', mono: false },
  { id: 'n8n', name: 'n8n', logo: '/logos/agents/n8n.svg', mono: false }
] as const;
const heroTyped = ref(reducedMotion);
const heroScroll = ref(0);
const stageReveal = ref(0);
const stageMode = ref<'video' | 'sandbox'>('video');
const stageTab = ref<'analytics' | 'ai' | 'tracker'>('analytics');
const caseIndex = ref(0);

const heroLiftStyle = computed(() => {
  if (reducedMotion) return {};
  const p = heroScroll.value;
  return {
    transform: `translate3d(0, ${Math.round(-p * 32)}px, 0) scale(${(1 - p * 0.025).toFixed(4)})`,
    opacity: String(Math.max(0.28, 1 - p * 0.85))
  };
});

const stageStyle = computed(() => {
  if (reducedMotion) return {};
  const r = stageReveal.value;
  const smooth = r * r * (3 - 2 * r);
  const compactViewport = typeof window !== 'undefined' && window.innerWidth < 768;
  const minScale = compactViewport ? 0.88 : 0.48;
  const scale = minScale + smooth * (1 - minScale);
  const y = Math.round((1 - smooth) * 20);
  return {
    transformOrigin: 'center top',
    transform: `translate3d(0, ${y}px, 0) scale(${scale.toFixed(4)})`
  };
});

const useCases = [
  {
    badge: 'Multi-Brand Agencies',
    headline: 'Isolated client workspaces, review approvals, and white-label PDF decks.',
    title: 'Agency & Studio Operations',
    description:
      'Switch between client brands with Ctrl+K, collect stakeholder approvals before publishing, and deliver branded PDF 1.4 and CSV reports.',
    highlights: [
      'Up to 30 isolated client brands with role-based permissions',
      'Public shareable Reporting Studio decks & binary PDF exports',
      'Centralized Unified Inbox per client brand'
    ],
    cta: 'Open Reporting & Studio',
    to: '/reporting'
  },
  {
    badge: 'Creators & Founders',
    headline: 'Turn every bio click and comment into measurable growth.',
    title: 'Solo Creators & Brands',
    description:
      'Launch a custom SmartLink at /bio/:slug, schedule weeks of posts with Workers AI captions, and reply automatically to comments.',
    highlights: [
      '14-day Growth free trial active on every new account',
      'Live outbound click counts on every SmartLink button',
      'Automated Comment-to-DM flows with execution history'
    ],
    cta: 'Open SmartLinks Studio',
    to: '/smartlink'
  },
  {
    badge: 'Paid Media Operators',
    headline: 'Evaluate Meta, Google, and TikTok ROAS beside live organic visits.',
    title: 'Growth & Performance Teams',
    description:
      'Pair paid campaign metrics, ad groups, and keyword CPCs with first-party tracker.js web traffic on Cloudflare Edge.',
    highlights: [
      'Cross-network campaigns, ad groups, creatives, and keywords',
      'Real-time country breakdown from Cloudflare headers',
      'REST API token access for Looker Studio connectors'
    ],
    cta: 'Open Advertising Suite',
    to: '/advertising/campaigns'
  }
];

const activeCase = computed(() => useCases[caseIndex.value]);

function stepCase(delta: number): void {
  caseIndex.value = (caseIndex.value + delta + useCases.length) % useCases.length;
}

const demoDays = ref(14);
const demoSample: DailyMetricPoint[] = [
  3400, 4200, 5700, 5300, 4600, 2800, 3100, 3800, 5100, 6600,
  5800, 6000, 3500, 3700, 4500, 6100, 7200, 8600, 6400, 3800,
  4100, 5900, 7500, 6300, 8400, 9600, 5100, 4300, 6700, 8100
].map((impressions, index) => {
  const reach = Math.round(impressions * (0.62 + (index % 4) * 0.035));
  return {
    date: `2026-09-${String(index + 1).padStart(2, '0')}`,
    impressions,
    reach,
    followers: 8360 + index * 21,
    interactions: Math.round(reach * 0.048),
    clicks: Math.round(reach * 0.019)
  };
});

const demoSeries = computed(() => demoSample.slice(-demoDays.value));
const demoImpressions = computed(() =>
  demoSeries.value.reduce((total, day) => total + (day.impressions ?? 0), 0)
);
const demoAverageReach = computed(() => {
  const total = demoSeries.value.reduce((sum, day) => sum + (day.reach ?? 0), 0);
  return Math.round(total / demoSeries.value.length);
});
const demoTotalClicks = computed(() =>
  demoSeries.value.reduce((total, day) => total + (day.clicks ?? 0), 0)
);

const recentEvents = ref<AttributionEvent[]>([]);
const snapshot = ref(getAttributionSnapshot());
const readiness = ref('');

const aiPrompt = ref('');
const aiLoading = ref(false);
const aiResult = ref('');
const aiError = ref('');

const channelCapabilityRows = [
  { name: 'Website & Blog', auth: 'First-party tracker.js', sync: 'Real-time visits, countries, UTMs, 3D globe' },
  { name: 'Instagram, Facebook & Threads', auth: 'Meta OAuth2 + HMAC Webhooks', sync: 'Metrics, publishing, Comment-to-DM' },
  { name: 'TikTok & YouTube', auth: 'OAuth2 with auto-refresh', sync: 'Channel followers, video stats, publishing' },
  { name: 'X (Twitter) & LinkedIn', auth: 'OAuth2 PKCE', sync: 'Direct scheduled publishing and profile sync' },
  { name: 'Meta, Google & TikTok Ads', auth: 'OAuth2', sync: 'Campaign spend, CPC, conversions, and ROAS' },
  { name: 'SmartLinks Bio', auth: 'Built in (/bio/:slug)', sync: 'Public bio rendering and button click logs' }
];

function workspaceLink(path: string): string {
  return store.isAuthenticated ? path : '/register';
}

async function runAiComposer(): Promise<void> {
  if (!aiPrompt.value.trim() || aiLoading.value) return;
  aiLoading.value = true;
  aiError.value = '';
  aiResult.value = '';
  try {
    const res = await apiRequest<{ data: { generatedCopy: string; suggestedHashtags: string[] } }>(
      '/api/v2/integrations/ai/natural-language-scheduling',
      {
        method: 'POST',
        timeoutMs: 60_000,
        body: JSON.stringify({
          prompt: aiPrompt.value.trim(),
          network: 'linkedin',
          language: 'id'
        })
      }
    );
    aiResult.value = `${res.data.generatedCopy} ${res.data.suggestedHashtags.join(' ')}`;
  } catch (err) {
    aiError.value = err instanceof Error ? err.message : 'Could not generate a draft. Try again.';
  } finally {
    aiLoading.value = false;
  }
}

async function loadTelemetry(): Promise<void> {
  snapshot.value = getAttributionSnapshot();
  const [attRes, readyRes] = await Promise.all([
    store.isAuthenticated
      ? apiRequest<{ data: AttributionEvent[] }>('/api/v2/attribution/recent').catch(() => ({ data: [] }))
      : Promise.resolve({ data: [] as AttributionEvent[] }),
    apiRequest<{ ok: boolean; storageDriver: string; d1Bound: boolean }>('/api/v2/system/readiness').catch(() => null)
  ]);
  recentEvents.value = attRes.data;
  if (readyRes?.ok) readiness.value = `Online (${readyRes.storageDriver.toUpperCase()})`;
}

let revealObserver: IntersectionObserver | undefined;
let rafScroll = 0;

function updateScrollDynamics(): void {
  rafScroll = 0;
  const vh = Math.max(1, window.innerHeight);
  if (heroSection.value) {
    const rect = heroSection.value.getBoundingClientRect();
    const h = Math.max(1, rect.height);
    heroScroll.value = Math.min(1, Math.max(0, -rect.top / (h * 0.85)));
  }
  if (showcaseSection.value) {
    const rect = showcaseSection.value.getBoundingClientRect();
    const progress = (vh * 0.98 - rect.top) / (vh * 0.9);
    stageReveal.value = Math.min(1, Math.max(0, progress));
  }
}

function onScroll(): void {
  if (reducedMotion || rafScroll) return;
  rafScroll = requestAnimationFrame(updateScrollDynamics);
}

onMounted(() => {
  setTimeout(loadTelemetry, 220);
  updateScrollDynamics();
  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', onScroll, { passive: true });

  if (typeof IntersectionObserver === 'undefined') return;

  revealObserver = new IntersectionObserver(
    (entries, observer) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.classList.add('bm-revealed');
        observer.unobserve(entry.target);
      }
    },
    { threshold: 0.12, rootMargin: '0px 0px -40px 0px' }
  );

  landing.value?.querySelectorAll('[data-scroll-reveal]').forEach((el) => {
    if (el.getBoundingClientRect().top < window.innerHeight * 0.95) {
      el.classList.add('bm-revealed');
    } else {
      revealObserver?.observe(el);
    }
  });
});

onBeforeUnmount(() => {
  window.removeEventListener('scroll', onScroll);
  window.removeEventListener('resize', onScroll);
  if (rafScroll) cancelAnimationFrame(rafScroll);
  revealObserver?.disconnect();
});
</script>

<style scoped>
.bm-ag-container {
  width: 100%;
  max-width: 1240px;
  margin-inline: auto;
  padding-inline: clamp(18px, 3vw, 40px);
}

/* 1. Centered Antigravity Hero */
.bm-ag-hero {
  position: relative;
  min-height: calc(100svh - 104px);
  display: grid;
  place-items: center;
  padding: clamp(56px, 8vw, 110px) clamp(18px, 4vw, 40px) clamp(76px, 10vw, 118px);
  background: var(--bm-bg);
  overflow: clip;
}

.bm-ag-hero__content {
  position: relative;
  z-index: 2;
  max-width: 980px;
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  will-change: transform, opacity;
}

.bm-ag-hero__lockup {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 20px;
  font-family: var(--font-display);
  font-size: clamp(1.05rem, 1.8vw, 1.3rem);
  font-weight: 500;
  letter-spacing: -0.02em;
  color: var(--bm-text);
  opacity: 0;
  transform: translateY(10px);
  transition: opacity 640ms var(--ease-liftoff), transform 680ms var(--ease-liftoff);
}

.bm-ag-hero__lockup.bm-is-visible {
  opacity: 1;
  transform: translateY(0);
}

.bm-ag-hero__title {
  font-family: var(--font-display);
  font-size: clamp(2.55rem, 6.2vw, 5.25rem);
  font-weight: 400;
  line-height: 1.08;
  letter-spacing: -0.045em;
  color: var(--bm-text);
}

.bm-ag-hero__actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 12px;
  margin-top: 34px;
  opacity: 0;
  transform: translateY(16px);
  transition: opacity 680ms var(--ease-liftoff) 90ms, transform 720ms var(--ease-liftoff) 90ms;
}

.bm-ag-hero__actions.bm-is-visible {
  opacity: 1;
  transform: translateY(0);
}

.bm-ag-hero__actions .bm-public-button {
  min-height: 48px;
  padding: 0 26px;
  font-size: 15px;
}

.bm-scroll-cue {
  position: absolute;
  bottom: 22px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 3;
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 44px;
  padding: 0 12px;
  color: var(--bm-text-muted);
  font-family: var(--font-display);
  font-size: 13px;
  font-weight: 500;
  text-decoration: none;
  transition: opacity 500ms ease, color 160ms ease;
}

.bm-scroll-cue:hover {
  color: var(--bm-text);
}

@media (prefers-reduced-motion: no-preference) {
  [data-scroll-reveal] {
    opacity: 0;
    transform: translateY(34px) scale(0.988);
    transition: opacity 720ms var(--ease-liftoff), transform 780ms var(--ease-liftoff);
  }

  [data-scroll-reveal].bm-revealed {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}

@media (prefers-reduced-motion: reduce) {
  .bm-ag-hero__lockup,
  .bm-ag-hero__actions {
    opacity: 1;
    transform: none;
    transition: none;
  }
}

/* 2. Full-Width Obsidian Product Demo Video Stage */
.bm-ag-stage-wrap {
  position: relative;
  z-index: 2;
  width: 100%;
  max-width: min(1840px, 96vw);
  margin-inline: auto;
  padding: 8px clamp(10px, 1.5vw, 24px) clamp(64px, 7vw, 108px);
  scroll-margin-top: 24px;
}

.bm-ag-cinema-stage {
  will-change: transform;
}

.bm-stage-tab--back {
  color: #8ab4f8;
  border: 1px solid rgba(138, 180, 248, 0.28);
}

.bm-stage-tab--back:hover {
  color: #ffffff;
  background: rgba(138, 180, 248, 0.16);
}

.bm-ag-stage {
  --bm-elevated: #141720;
  --bm-surface: #1d212e;
  --bm-subtle: #11131b;
  --bm-text: #f5f7fa;
  --bm-text-muted: #9ca5b5;
  --bm-divider: #262b3a;
  --bm-border-soft: #262b3a;
  --bm-accent: #8ab4f8;
  --bm-chart-bar: #8ab4f8;
  --bm-chart-bar-muted: rgba(138, 180, 248, 0.25);
  --bm-chart-line: #5eead4;

  border-radius: 28px;
  border: 1px solid #262b3a;
  background: #0c0e14;
  color: #f5f7fa;
  box-shadow: 0 28px 72px -20px rgba(11, 12, 16, 0.32);
  overflow: hidden;
  will-change: transform;
  color-scheme: dark;
}

.bm-ag-stage__bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px 20px;
  padding: 14px clamp(16px, 2.5vw, 28px);
  border-bottom: 1px solid #222634;
  background: #12151f;
}

.bm-ag-stage__brand {
  display: inline-flex;
  align-items: center;
  gap: 9px;
  font-family: var(--font-display);
  font-size: 13px;
  font-weight: 500;
  color: #cbd2df;
}

.bm-stage-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #34a853;
}

.bm-stage-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.bm-stage-tab {
  min-height: 44px;
  padding: 0 16px;
  border: 1px solid transparent;
  border-radius: 9999px;
  background: transparent;
  color: #9ca5b5;
  font-family: var(--font-display);
  font-size: 13px;
  font-weight: 500;
  transition: background-color 160ms ease, color 160ms ease;
}

.bm-stage-tab:hover {
  color: #ffffff;
  background: rgba(255, 255, 255, 0.06);
}

.bm-stage-tab--active {
  background: #ffffff;
  color: #111215;
}

.bm-stage-tab--active:hover {
  background: #f1f3f4;
  color: #111215;
}

.bm-ag-stage__body {
  padding: clamp(22px, 3.2vw, 40px);
}

.bm-stage-pane {
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.bm-stage-pane__head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  justify-content: space-between;
  gap: 12px 20px;
}

.bm-stage-pane__head h2 {
  color: #f5f7fa;
  font-size: clamp(1.45rem, 2.6vw, 2rem);
  font-weight: 500;
  letter-spacing: -0.03em;
  margin-top: 4px;
}

.bm-stage-kicker {
  display: inline-block;
  font-family: var(--font-data);
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: #8ab4f8;
}

.bm-stage-select {
  min-height: 44px;
  padding: 0 14px;
  border: 1px solid #30374b;
  border-radius: 9999px;
  background: #171b26;
  color: #f5f7fa;
  font-size: 13px;
  font-weight: 500;
}

.bm-stage-kpis {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
  margin: 0;
}

.bm-stage-kpi {
  padding: 16px 18px;
  border: 1px solid #232836;
  border-radius: 16px;
  background: #151822;
}

.bm-stage-kpi dt {
  color: #9ca5b5;
  font-size: 12.5px;
}

.bm-stage-kpi dd {
  margin: 6px 0 0;
  font-family: var(--font-display);
  font-size: clamp(1.35rem, 2.5vw, 1.9rem);
  font-weight: 500;
  color: #ffffff;
  letter-spacing: -0.03em;
}

.bm-stage-endpoint {
  font-family: var(--font-data);
  font-size: 12px;
  color: #9ca5b5;
  padding: 6px 10px;
  border-radius: 8px;
  background: #171b26;
  border: 1px solid #262b3a;
  overflow-wrap: anywhere;
}

.bm-stage-ai-form {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}

.bm-stage-input {
  flex: 1 1 260px;
  min-height: 48px;
  padding: 0 16px;
  border: 1px solid #30374b;
  border-radius: 9999px;
  background: #171b26;
  color: #ffffff;
  font-size: 15px;
}

.bm-stage-input::placeholder {
  color: #8f98a8;
}

.bm-stage-submit,
.bm-stage-outline-btn {
  min-height: 48px;
  padding: 0 24px;
  border-radius: 9999px;
  font-family: var(--font-display);
  font-size: 14px;
  font-weight: 500;
}

.bm-stage-submit {
  border: 1px solid #ffffff;
  background: #ffffff;
  color: #111215;
}

.bm-stage-submit:hover:not(:disabled) {
  background: #e8eaed;
}

.bm-stage-outline-btn {
  min-height: 44px;
  border: 1px solid #343b50;
  background: transparent;
  color: #f5f7fa;
}

.bm-stage-outline-btn:hover {
  background: rgba(255, 255, 255, 0.08);
}

.bm-stage-text-btn {
  min-height: 44px;
  padding: 0;
  border: 0;
  background: transparent;
  color: #8ab4f8;
  font-size: 14px;
  font-weight: 500;
  text-decoration: underline;
  text-underline-offset: 4px;
}

.bm-stage-output {
  padding: 18px 20px;
  border: 1px solid #2a3347;
  border-radius: 16px;
  background: #151924;
  color: #eef2f8;
  line-height: 1.6;
  overflow-wrap: anywhere;
}

.bm-stage-alert {
  padding: 12px 16px;
  border: 1px solid #ea4335;
  border-radius: 12px;
  background: rgba(234, 67, 53, 0.14);
  color: #f6aea9;
  font-size: 14px;
}

.bm-stage-desc {
  color: #a3abb8;
  font-size: 14.5px;
}

.bm-stage-telemetry {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 210px), 1fr));
  gap: 12px;
  margin: 0;
}

.bm-stage-telemetry div {
  padding: 14px 16px;
  border: 1px solid #232836;
  border-radius: 14px;
  background: #151822;
}

.bm-stage-telemetry dt {
  font-family: var(--font-data);
  font-size: 11px;
  text-transform: uppercase;
  color: #8f98a8;
}

.bm-stage-telemetry dd {
  margin: 6px 0 0;
  font-size: 13.5px;
  color: #f5f7fa;
  overflow-wrap: anywhere;
}

/* 3. Undulating Icon Wave + Scroll-Triggered Typewriter Statement */
.bm-ag-wave-section {
  padding-block: clamp(24px, 4vw, 56px) clamp(56px, 8vw, 112px);
}

.bm-statement-wrap {
  margin-top: clamp(32px, 5vw, 64px);
}

.bm-statement-text {
  max-width: 980px;
  font-family: var(--font-display);
  font-size: clamp(1.75rem, 3.8vw, 3.25rem);
  font-weight: 400;
  line-height: 1.18;
  letter-spacing: -0.038em;
  color: var(--bm-text);
}

/* 4. Open-Canvas Split Feature Surfaces */
.bm-ag-surfaces {
  display: grid;
  gap: clamp(64px, 9vw, 128px);
  padding-block: clamp(32px, 5vw, 72px) clamp(64px, 9vw, 120px);
  scroll-margin-top: 88px;
}

.bm-surface-row {
  display: grid;
  grid-template-columns: minmax(0, 0.72fr) minmax(0, 1.28fr);
  gap: clamp(28px, 5vw, 72px);
  align-items: center;
}

.bm-surface-copy h3 {
  font-family: var(--font-display);
  font-size: clamp(1.65rem, 3vw, 2.35rem);
  font-weight: 500;
  line-height: 1.14;
  letter-spacing: -0.035em;
}

.bm-surface-copy p {
  margin-top: 14px;
  max-width: 40ch;
  color: var(--bm-text-muted);
  font-size: 15.5px;
  line-height: 1.62;
}

.bm-surface-link {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 44px;
  margin-top: 18px;
  color: var(--bm-accent);
  font-family: var(--font-display);
  font-size: 14.5px;
  font-weight: 600;
  text-decoration: none;
}

.bm-surface-link:hover {
  text-decoration: underline;
  text-underline-offset: 4px;
}

.bm-surface-frame {
  border-radius: 28px;
  padding: clamp(22px, 3vw, 40px);
  border: 1px solid var(--bm-divider);
}

.bm-surface-frame--mist {
  background: linear-gradient(145deg, var(--bm-subtle), var(--bm-category-bg));
}

.bm-surface-frame--obsidian {
  background: #0d1017;
  border-color: #232836;
  color: #f5f7fa;
  color-scheme: dark;
}

.bm-surface-frame--clean {
  background: var(--bm-subtle);
}

.bm-preview-card {
  background: var(--bm-elevated);
  border: 1px solid var(--bm-divider);
  border-radius: 20px;
  padding: clamp(18px, 2.4vw, 28px);
  box-shadow: var(--shadow-subtle-2);
}

.bm-preview-card--flat {
  box-shadow: var(--shadow-subtle);
}

.bm-preview-card__top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 14px;
  border-bottom: 1px solid var(--bm-divider);
}

.bm-preview-pill {
  padding: 4px 10px;
  border-radius: 9999px;
  background: var(--bm-accent-soft);
  color: var(--bm-accent-soft-text);
  font-family: var(--font-data);
  font-size: 11.5px;
  font-weight: 500;
}

.bm-preview-meta {
  font-family: var(--font-data);
  font-size: 11.5px;
  color: var(--bm-text-muted);
}

.bm-preview-rows {
  display: grid;
  gap: 14px;
  margin-top: 16px;
}

.bm-preview-item {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.bm-preview-item strong {
  font-family: var(--font-display);
  font-size: 14.5px;
  font-weight: 600;
  color: var(--bm-text);
}

.bm-preview-item span {
  color: var(--bm-text-muted);
  font-size: 13.5px;
  line-height: 1.5;
}

.bm-obsidian-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}

.bm-obsidian-pane {
  padding: 20px;
  border: 1px solid #242a3a;
  border-radius: 18px;
  background: #141824;
}

.bm-obsidian-pane h4 {
  margin-top: 8px;
  color: #ffffff;
  font-size: 17px;
  font-weight: 500;
}

.bm-obsidian-pane ul {
  margin: 14px 0 0;
  padding-left: 18px;
  display: grid;
  gap: 8px;
  color: #a9b2c3;
  font-size: 13.5px;
  line-height: 1.5;
}

/* 5. Split Header + Interactive Use-Case Switcher */
.bm-ag-usecases {
  padding-block: clamp(56px, 8vw, 108px);
  border-top: 1px solid var(--bm-divider);
  display: grid;
  gap: 36px;
  scroll-margin-top: 88px;
}

.bm-usecases-head {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: clamp(20px, 4vw, 64px);
  align-items: start;
}

.bm-usecases-head h2 {
  font-family: var(--font-display);
  font-size: clamp(2rem, 4vw, 3.25rem);
  font-weight: 400;
  line-height: 1.08;
  letter-spacing: -0.04em;
}

.bm-usecases-head p {
  max-width: 46ch;
  color: var(--bm-text-muted);
  font-size: 16px;
  line-height: 1.62;
  padding-top: 6px;
}

.bm-case-slide {
  border: 1px solid var(--bm-divider);
  border-radius: 28px;
  background: var(--bm-subtle);
  overflow: hidden;
}

.bm-case-slide__visual {
  padding: clamp(30px, 4.5vw, 56px);
  background: linear-gradient(135deg, #10131c 0%, #172138 100%);
  color: #f5f7fa;
  color-scheme: dark;
}

.bm-case-badge {
  display: inline-block;
  padding: 5px 12px;
  border-radius: 9999px;
  background: rgba(138, 180, 248, 0.16);
  color: #a8c7fa;
  font-family: var(--font-data);
  font-size: 11.5px;
  font-weight: 500;
  margin-bottom: 16px;
}

.bm-case-slide__visual h3 {
  max-width: 24ch;
  color: #ffffff;
  font-family: var(--font-display);
  font-size: clamp(1.65rem, 3.2vw, 2.5rem);
  font-weight: 400;
  line-height: 1.14;
  letter-spacing: -0.035em;
}

.bm-case-metrics {
  margin: 24px 0 0;
  padding: 0;
  list-style: none;
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}

.bm-case-metrics li {
  padding: 14px 16px;
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 14px;
  background: rgba(255, 255, 255, 0.04);
  color: #d6deed;
  font-size: 13.5px;
  line-height: 1.45;
}

.bm-case-slide__footer {
  padding: clamp(20px, 3vw, 32px);
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  justify-content: space-between;
  gap: 20px;
}

.bm-case-slide__footer h4 {
  font-size: 19px;
  font-weight: 500;
}

.bm-case-slide__footer p {
  margin-top: 6px;
  max-width: 56ch;
  color: var(--bm-text-muted);
  font-size: 14.5px;
  line-height: 1.55;
}

.bm-case-controls {
  display: inline-flex;
  align-items: center;
  gap: 10px;
}

.bm-circle-btn {
  width: 44px;
  height: 44px;
  border-radius: 50%;
  border: 1px solid var(--bm-control-border);
  background: var(--bm-elevated);
  color: var(--bm-text);
  font-family: var(--font-display);
  font-size: 16px;
  font-weight: 500;
  transition: background-color 160ms ease, transform 160ms ease;
}

.bm-circle-btn:hover {
  background: var(--bm-surface);
  transform: translateY(-1px);
}

.bm-case-counter {
  font-family: var(--font-data);
  font-size: 12.5px;
  color: var(--bm-text-muted);
  min-width: 38px;
  text-align: center;
}

/* 6. Channels Accordion */
.bm-ag-channels {
  padding-bottom: clamp(56px, 7vw, 96px);
  scroll-margin-top: 88px;
}

.bm-ag-details {
  padding: 0 22px;
  border: 1px solid var(--bm-divider);
  border-radius: 20px;
  background: var(--bm-subtle);
}

.bm-ag-details summary {
  min-height: 54px;
  padding-block: 16px;
  font-family: var(--font-display);
  font-size: 15px;
  font-weight: 500;
  color: var(--bm-text);
}

.bm-table-scroll {
  overflow-x: auto;
}

.bm-channel-table {
  width: 100%;
  min-width: 540px;
  margin-bottom: 18px;
  border-collapse: collapse;
  font-size: 14px;
}

.bm-channel-table th,
.bm-channel-table td {
  padding: 12px 10px 12px 0;
  border-top: 1px solid var(--bm-divider);
  text-align: left;
}

.bm-channel-table td {
  color: var(--bm-text-muted);
}

/* 7. Closing Liftoff Band */
.bm-ag-closing {
  position: relative;
  padding: clamp(80px, 11vw, 148px) clamp(18px, 4vw, 40px);
  border-top: 1px solid var(--bm-divider);
  background: var(--bm-bg);
  text-align: center;
  overflow: clip;
}

.bm-ag-closing__content {
  position: relative;
  z-index: 2;
  max-width: 680px;
  margin-inline: auto;
}

.bm-ag-closing__content h2 {
  font-family: var(--font-display);
  font-size: clamp(2.4rem, 5.4vw, 4.4rem);
  font-weight: 400;
  line-height: 1.06;
  letter-spacing: -0.045em;
}

.bm-ag-closing__content p {
  margin: 18px auto 0;
  max-width: 48ch;
  color: var(--bm-text-muted);
  font-size: 16.5px;
  line-height: 1.6;
}

/* Footer */
.bm-ag-footer {
  padding-block: 28px;
  border-top: 1px solid var(--bm-divider);
  background: var(--bm-bg);
}

.bm-ag-footer__inner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px 24px;
}

.bm-ag-footer__inner nav {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 20px;
}

.bm-footer-brand {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  color: var(--bm-text);
  text-decoration: none;
}

.bm-footer-link {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  color: var(--bm-text-muted);
  font-size: 14px;
  text-decoration: none;
}

.bm-footer-link:hover {
  color: var(--bm-text);
  text-decoration: underline;
  text-underline-offset: 4px;
}

@media (max-width: 960px) {
  .bm-surface-row,
  .bm-usecases-head,
  .bm-obsidian-grid,
  .bm-case-metrics {
    grid-template-columns: minmax(0, 1fr);
  }
}

.bm-agent-strip {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.7rem;
  margin-top: 1.15rem;
  opacity: 0;
  transition: opacity 0.6s ease;
}

.bm-agent-strip.bm-is-visible {
  opacity: 1;
}

.bm-agent-strip__label {
  font-size: 0.72rem;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--bm-text-muted);
}

.bm-agent-logos {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  align-items: center;
  gap: 0.5rem;
  max-width: 720px;
}

.bm-agent-chip {
  display: inline-flex;
  align-items: center;
  gap: 0.48rem;
  padding: 0.42rem 0.85rem;
  border-radius: 999px;
  border: 1px solid var(--bm-divider);
  background: color-mix(in srgb, var(--bm-elevated, var(--bm-surface)) 88%, transparent);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  font-family: var(--font-display);
  font-size: 0.8rem;
  font-weight: 600;
  color: var(--bm-text);
  transition: transform 160ms ease, border-color 160ms ease, background-color 160ms ease;
}

.bm-agent-chip:hover {
  transform: translateY(-1px);
  border-color: var(--bm-control-border);
  background: var(--bm-elevated, var(--bm-surface));
}

.bm-agent-chip__logo {
  width: 18px;
  height: 18px;
  object-fit: contain;
  display: block;
  flex-shrink: 0;
}

:global([data-theme='dark'] .bm-agent-chip__logo--mono) {
  filter: invert(1);
}

.bm-agent-chip__name {
  line-height: 1;
  white-space: nowrap;
}

.bm-roadmap-band {
  padding-block: clamp(48px, 6vw, 84px);
  display: flex;
  flex-direction: column;
  gap: 1.5rem;
}

.bm-roadmap-head {
  max-width: 64ch;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.bm-roadmap-head h2 {
  font-family: var(--font-display);
  font-size: clamp(1.7rem, 3.2vw, 2.5rem);
  font-weight: 400;
  letter-spacing: -0.035em;
  margin: 0;
}

.bm-roadmap-head p {
  margin: 0;
  color: var(--bm-text-muted);
  line-height: 1.55;
}

.bm-roadmap-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 320px), 1fr));
  gap: 1rem;
}

.bm-roadmap-card {
  padding: 1.4rem;
  border-radius: var(--bm-radius-lg, 14px);
  border: 1px solid var(--bm-divider);
  background: var(--bm-elevated, var(--bm-surface));
  display: flex;
  flex-direction: column;
  gap: 0.65rem;
}

.bm-roadmap-card h3 {
  margin: 0;
  font-size: 1.15rem;
  font-weight: 600;
}

.bm-roadmap-card ul {
  margin: 0;
  padding-left: 1.2rem;
  display: flex;
  flex-direction: column;
  gap: 0.45rem;
  color: var(--bm-text-muted);
  font-size: 0.9rem;
  line-height: 1.45;
}

.bm-rm-badge {
  display: inline-flex;
  align-self: flex-start;
  padding: 0.22rem 0.65rem;
  border-radius: 999px;
  border: 1px solid var(--bm-divider);
  background: var(--bm-subtle);
  font-size: 0.75rem;
  font-weight: 700;
  color: var(--bm-text-muted);
}

.bm-rm-badge--live {
  background: var(--bm-success-bg);
  color: var(--bm-success-text);
  border-color: var(--bm-success-border);
}

@media (max-width: 680px) {
  .bm-stage-kpis {
    grid-template-columns: minmax(0, 1fr);
  }

  .bm-ag-hero {
    min-height: calc(92svh - 100px);
  }

  .bm-ag-hero__actions .bm-public-button {
    width: 100%;
  }
}
</style>
