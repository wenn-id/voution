<template>
  <AppShell class="bm-shell--analytics" :class="{ 'bm-shell--brand-summary': useLiquidChrome }">
    <div class="bm-evo-layout" :class="{ 'bm-evo-layout--brand-summary': useLiquidChrome }">
      <header class="bm-page-head">
        <div>
          <div v-if="useLiquidChrome" class="bm-bs-crumb">
            <span>Analytics</span>
            <span class="bm-bs-crumb__sep" aria-hidden="true">›</span>
            <span class="bm-bs-crumb__cur">{{ isBrandSummary ? 'Overview' : pageHeading }}</span>
            <span v-if="store.activeBrand?.isSample" class="bm-demo-label">Sample data</span>
          </div>
          <div v-else class="bm-page-context">
            <span>{{ brandName }}</span>
            <span v-if="store.activeBrand?.isSample" class="bm-demo-label">Sample data</span>
          </div>
          <h1 ref="pageTitle" tabindex="-1">{{ pageHeading }}</h1>
          <p v-if="useLiquidChrome && brandSummarySubtitle" class="bm-bs-subtitle">
            {{ brandSummarySubtitle }}
          </p>
        </div>

        <div class="bm-page-controls">
          <BmButton
            class="bm-evo-sidebar-toggle"
            variant="secondary"
            :aria-expanded="mobileSectionsOpen"
            aria-controls="analytics-sections"
            @click="mobileSectionsOpen = !mobileSectionsOpen"
          >
            Analytics sections
          </BmButton>
          <div
            v-if="activeSection !== 'hashtag-tracker' && activeSection !== 'competitors' && activeSection !== 'real-time'"
            class="bm-date-controls"
          >
            <label for="evo-range" class="sr-only">Date range</label>
            <span v-if="useLiquidChrome" class="bm-bs-select-pill">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
                <line x1="16" y1="2" x2="16" y2="6" />
                <line x1="8" y1="2" x2="8" y2="6" />
                <line x1="3" y1="10" x2="21" y2="10" />
              </svg>
              <select id="evo-range" v-model.number="days" class="bm-bs-select" @change="loadSummary">
                <option :value="7">Last 7 days</option>
                <option :value="14">Last 14 days</option>
                <option :value="30">Last 30 days</option>
                <option :value="60">Last 60 days</option>
                <option :value="90">Last 90 days</option>
              </select>
            </span>
            <select v-else id="evo-range" v-model.number="days" class="bm-select" @change="loadSummary">
              <option :value="7">Last 7 days</option>
              <option :value="14">Last 14 days</option>
              <option :value="30">Last 30 days</option>
              <option :value="60">Last 60 days</option>
              <option :value="90">Last 90 days</option>
            </select>
            <span v-if="supportsDeepDive" class="bm-bs-select-pill">
              <label for="evo-compare" class="bm-bs-select-label">Compare</label>
              <select id="evo-compare" v-model="compare" class="bm-bs-select" @change="loadSummary">
                <option value="previous">Previous period</option>
                <option value="none">No comparison</option>
              </select>
            </span>
            <button
              v-if="useLiquidChrome && hasConnectedData"
              type="button"
              class="bm-bs-btn"
              :disabled="syncingLive"
              @click="syncLiveNow"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" :class="{ 'bm-spin': syncingLive }" aria-hidden="true">
                <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                <polyline points="21 3 21 9 15 9" />
              </svg>
              <span>{{ syncingLive ? 'Syncing…' : 'Sync live data' }}</span>
            </button>
            <BmButton
              v-else-if="hasConnectedData"
              variant="secondary"
              size="sm"
              :loading="syncingLive"
              @click="syncLiveNow"
            >
              Sync live data
            </BmButton>
            <button
              v-if="useLiquidChrome && hasConnectedData"
              type="button"
              class="bm-bs-btn bm-bs-btn--primary"
              @click="exportCsv"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="7 10 12 15 17 10" />
                <line x1="12" y1="15" x2="12" y2="3" />
              </svg>
              <span>Export CSV</span>
            </button>
            <BmButton
              v-else-if="hasConnectedData"
              variant="secondary"
              size="sm"
              @click="exportCsv"
            >
              Export CSV
            </BmButton>
            <span role="status" :class="(loading || deepLoading) && hasConnectedData ? 'bm-date-status' : 'sr-only'">
              {{ (loading || deepLoading) && hasConnectedData ? 'Updating metrics…' : '' }}
            </span>
          </div>
        </div>
      </header>

      <aside
        id="analytics-sections"
        class="bm-evo-sidebar"
        :class="{ 'bm-evo-sidebar--open': mobileSectionsOpen }"
        aria-label="Analytics sections"
      >
        <div class="bm-sidebar-group">
          <p class="bm-sidebar-heading">Overview</p>
          <button
            type="button"
            class="bm-side-item"
            :class="{ 'bm-side-item--active': activeSection === 'brandSummary' }"
            :aria-current="activeSection === 'brandSummary' ? 'page' : undefined"
            @click="selectSection('brandSummary')"
          >
            <span class="bm-side-ico" aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <rect x="3" y="3" width="7" height="7" rx="1.5" />
                <rect x="14" y="3" width="7" height="7" rx="1.5" />
                <rect x="3" y="14" width="7" height="7" rx="1.5" />
                <rect x="14" y="14" width="7" height="7" rx="1.5" />
              </svg>
            </span>
            <span>Brand Summary</span>
          </button>
          <div class="bm-side-row" :class="{ 'bm-side-row--active': activeSection === 'web' }">
            <button
              type="button"
              class="bm-side-item"
              :class="{ 'bm-side-item--active': activeSection === 'web' }"
              :aria-current="activeSection === 'web' ? 'page' : undefined"
              @click="selectSection('web')"
            >
              <NetworkBadge network="web" />
              <span>Website &amp; Blog</span>
              <span v-if="isConnected('web')" class="bm-conn-tag">On</span>
            </button>
            <button
              v-if="!isConnected('web')"
              type="button"
              class="bm-side-plus"
              aria-label="Connect Website and Blog"
              @click="openQuickConnect('web')"
            >+</button>
          </div>
          <button
            type="button"
            class="bm-side-item"
            :class="{ 'bm-side-item--active': activeSection === 'real-time' }"
            :aria-current="activeSection === 'real-time' ? 'page' : undefined"
            @click="selectSection('real-time')"
          >
            <NetworkBadge network="realtime" />
            <span>Real-Time Web</span>
          </button>
        </div>

        <div class="bm-sidebar-group">
          <p class="bm-sidebar-heading">Social Networks</p>
          <div
            v-for="net in socialChannels"
            :key="net"
            class="bm-side-row"
            :class="{ 'bm-side-row--active': activeSection === net }"
          >
            <button
              type="button"
              class="bm-side-item"
              :class="{ 'bm-side-item--active': activeSection === net }"
              :aria-current="activeSection === net ? 'page' : undefined"
              @click="selectSection(net)"
            >
              <NetworkBadge :network="net" />
              <span>{{ channelLabel(net) }}</span>
              <span v-if="isConnected(net)" class="bm-conn-tag">On</span>
            </button>
            <button
              v-if="!isConnected(net)"
              type="button"
              class="bm-side-plus"
              :aria-label="`Connect ${channelLabel(net)}`"
              @click="openQuickConnect(net)"
            >+</button>
          </div>
        </div>

        <div class="bm-sidebar-group">
          <p class="bm-sidebar-heading">Local & Paid</p>
          <div class="bm-side-row" :class="{ 'bm-side-row--active': activeSection === 'gmb' }">
            <button
              type="button"
              class="bm-side-item"
              :class="{ 'bm-side-item--active': activeSection === 'gmb' }"
              :aria-current="activeSection === 'gmb' ? 'page' : undefined"
              @click="selectSection('gmb')"
            >
              <NetworkBadge network="gmb" />
              <span>Google Business Profile</span>
              <span v-if="isConnected('gmb')" class="bm-conn-tag">On</span>
            </button>
            <button
              v-if="!isConnected('gmb')"
              type="button"
              class="bm-side-plus"
              aria-label="Connect Google Business Profile"
              @click="openQuickConnect('gmb')"
            >+</button>
          </div>
          <div
            v-for="adNet in adChannels"
            :key="adNet"
            class="bm-side-row"
            :class="{ 'bm-side-row--active': activeSection === adNet }"
          >
            <button
              type="button"
              class="bm-side-item"
              :class="{ 'bm-side-item--active': activeSection === adNet }"
              :aria-current="activeSection === adNet ? 'page' : undefined"
              @click="selectSection(adNet)"
            >
              <NetworkBadge :network="adNet" />
              <span>{{ channelLabel(adNet) }}</span>
              <span v-if="isConnected(adNet)" class="bm-conn-tag">On</span>
            </button>
            <button
              v-if="!isConnected(adNet)"
              type="button"
              class="bm-side-plus"
              :aria-label="`Connect ${channelLabel(adNet)}`"
              @click="openQuickConnect(adNet)"
            >+</button>
          </div>
        </div>

        <div class="bm-sidebar-group">
          <p class="bm-sidebar-heading">Tools &amp; Settings</p>
          <button
            type="button"
            class="bm-side-item"
            :class="{ 'bm-side-item--active': activeSection === 'competitors' }"
            :aria-current="activeSection === 'competitors' ? 'page' : undefined"
            @click="selectSection('competitors')"
          >
            <span class="bm-side-ico" aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
                <circle cx="9" cy="7" r="4" />
                <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
                <path d="M16 3.13a4 4 0 0 1 0 7.75" />
              </svg>
            </span>
            <span>Competitors</span>
          </button>
          <button
            type="button"
            class="bm-side-item"
            :class="{ 'bm-side-item--active': activeSection === 'hashtag-tracker' }"
            :aria-current="activeSection === 'hashtag-tracker' ? 'page' : undefined"
            @click="selectSection('hashtag-tracker')"
          >
            <span class="bm-side-ico" aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <line x1="4" y1="9" x2="20" y2="9" />
                <line x1="4" y1="15" x2="20" y2="15" />
                <line x1="10" y1="3" x2="8" y2="21" />
                <line x1="16" y1="3" x2="14" y2="21" />
              </svg>
            </span>
            <span>Hashtag Tracker</span>
          </button>
          <router-link :to="`/brands/configuration?blogId=${store.activeBlogId}`" class="bm-side-item">
            <span class="bm-side-ico" aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <line x1="4" y1="21" x2="4" y2="14" />
                <line x1="4" y1="10" x2="4" y2="3" />
                <line x1="12" y1="21" x2="12" y2="12" />
                <line x1="12" y1="8" x2="12" y2="3" />
                <line x1="20" y1="21" x2="20" y2="16" />
                <line x1="20" y1="12" x2="20" y2="3" />
                <line x1="1" y1="14" x2="7" y2="14" />
                <line x1="9" y1="8" x2="15" y2="8" />
                <line x1="17" y1="16" x2="23" y2="16" />
              </svg>
            </span>
            <span>Brand Settings</span>
          </router-link>
          <router-link :to="`/brands/connections?blogId=${store.activeBlogId}`" class="bm-side-item">
            <span class="bm-side-ico" aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
                <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
              </svg>
            </span>
            <span>Brand Connections</span>
          </router-link>
        </div>
      </aside>

      <section class="bm-evo-content">
        <!-- Real-Time Web Telemetry Mode -->
        <template v-if="activeSection === 'real-time'">
          <BmStateView
            v-if="realtime && !realtime.connected"
            kind="empty"
            title="Website analytics tracking is not connected"
            description="Connect Website & Blog in Brand Connections to inspect active visitors and live page views."
            action-label="Connect Website & Blog"
            @action="connectWebNow"
          />
          <BmStateView
            v-else-if="!realtime"
            kind="loading"
            title="Loading real-time activity"
            description="Fetching active visitors and page views for this brand."
          />
          <template v-else>
            <div class="bm-kpi-grid">
              <TiltSurface class="bm-card bm-kpi-card">
                <div class="bm-rt-head">
                  <p class="bm-kpi-card__label">Active Visitors Right Now</p>
                  <BmBadge tone="success" :dot="true">Live 5s</BmBadge>
                </div>
                <p class="bm-kpi-card__value tabular-nums">
                  <AnimatedNumber :value="realtime.activeVisitors" />
                </p>
                <p class="bm-kpi-card__delta">Unique visitors in last {{ realtime.activeWindowMinutes }} minutes</p>
              </TiltSurface>
              <TiltSurface class="bm-card bm-kpi-card">
                <p class="bm-kpi-card__label">Page Views ({{ realtime.listWindowMinutes }}m)</p>
                <p class="bm-kpi-card__value tabular-nums">
                  <AnimatedNumber :value="realtime.pageViewsLast30m" />
                </p>
                <p class="bm-kpi-card__delta">Page loads from tracker.js and SmartLink pages; clicks are not page views</p>
              </TiltSurface>
            </div>

            <RealtimeGlobe3D
              :countries="realtime.countries"
              :country-count="realtime.activeCountries"
              :window-minutes="realtime.listWindowMinutes"
              :theme="store.theme"
            />

            <div class="bm-rt-grid">
              <section class="bm-card bm-posts-card">
                <h2>Top Pages (last {{ realtime.listWindowMinutes }} min)</h2>
                <table class="bm-table bm-table--realtime">
                  <thead>
                    <tr>
                      <th>Path</th>
                      <th>Visitors ({{ realtime.listWindowMinutes }} min)</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr v-for="pg in realtime.topActivePages" :key="pg.path">
                      <td><code>{{ pg.path }}</code></td>
                      <td class="tabular-nums">{{ pg.visitors }}</td>
                    </tr>
                  </tbody>
                </table>
              </section>
              <section class="bm-card bm-posts-card">
                <h2>Referrers & Countries (last {{ realtime.listWindowMinutes }} min)</h2>
                <table class="bm-table bm-table--realtime">
                  <thead>
                    <tr>
                      <th>Source / Country</th>
                      <th>Visitors ({{ realtime.listWindowMinutes }} min)</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr v-for="rf in realtime.topReferrers" :key="rf.source">
                      <td>{{ rf.source }}</td>
                      <td class="tabular-nums">{{ rf.visitors }}</td>
                    </tr>
                    <tr v-for="ct in realtime.countries" :key="ct.code">
                      <td>{{ ct.country }} ({{ ct.code }})</td>
                      <td class="tabular-nums">{{ ct.visitors }}</td>
                    </tr>
                  </tbody>
                </table>
              </section>
            </div>
          </template>
        </template>

        <!-- Competitors Mode -->
        <template v-else-if="activeSection === 'competitors'">
          <div class="bm-card bm-hashtag-form-wrap">
            <h2>Add a competitor profile</h2>
            <form class="bm-hashtag-form" @submit.prevent="addCompetitor">
              <div>
                <label for="comp-handle" class="bm-label">Competitor handle</label>
                <input id="comp-handle" v-model="compHandle" type="text" class="bm-input" placeholder="@competitor" required />
              </div>
              <div>
                <label for="comp-net" class="bm-label">Network</label>
                <select id="comp-net" v-model="compNet" class="bm-select">
                  <option value="instagram">Instagram</option>
                  <option value="tiktok">TikTok</option>
                  <option value="youtube">YouTube</option>
                  <option value="twitter">X (Twitter)</option>
                </select>
              </div>
              <div>
                <BmButton type="submit" variant="primary">Track competitor</BmButton>
              </div>
            </form>
          </div>

          <div v-if="errorMsg && (activeSection === 'competitors' || activeSection === 'hashtag-tracker')" class="bm-inline-alert" role="alert">
            <span>{{ errorMsg }}</span>
            <button type="button" class="bm-sync-banner__close" aria-label="Dismiss error" @click="errorMsg = ''">✕</button>
          </div>

          <BmStateView
            v-if="competitors.length === 0"
            kind="empty"
            title="No competitors tracked for this brand yet"
            description="Enter a public profile handle above to keep a competitor list. Competitor profiles are not measured automatically: a row shows figures only when real observations exist."
          />

          <div v-else class="bm-card bm-table-scroll">
            <table class="bm-table">
              <thead>
                <tr>
                  <th>Profile</th>
                  <th>Channel</th>
                  <th>Followers</th>
                  <th>Posts</th>
                  <th>Avg Likes / Post</th>
                  <th>Engagement Rate</th>
                  <th>Basis</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="c in competitors" :key="c.id">
                  <td>
                    <strong>{{ c.name }}</strong>
                    <div class="bm-handle-sub">{{ c.handle }}</div>
                  </td>
                  <td><NetworkBadge :network="c.network" /></td>
                  <td class="tabular-nums">{{ c.followers === null ? '—' : c.followers.toLocaleString() }}</td>
                  <td class="tabular-nums">{{ c.postsCount === null ? '—' : c.postsCount }}</td>
                  <td class="tabular-nums">{{ c.likesPerPost === null ? '—' : c.likesPerPost }}</td>
                  <td class="tabular-nums">{{ c.engagementRate === null ? '—' : `${c.engagementRate}%` }}</td>
                  <td>{{ competitorBasis(c) }}</td>
                  <td>
                    <BmButton variant="danger" size="sm" @click="removeCompetitor(c.id)">Remove</BmButton>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </template>

        <!-- Hashtag Tracker Mode -->
        <template v-else-if="activeSection === 'hashtag-tracker'">
          <div v-if="errorMsg" class="bm-inline-alert" role="alert">
            <span>{{ errorMsg }}</span>
            <button type="button" class="bm-sync-banner__close" aria-label="Dismiss error" @click="errorMsg = ''">✕</button>
          </div>
          <div class="bm-card bm-hashtag-form-wrap">
            <h2>Track a hashtag</h2>
            <form class="bm-hashtag-form" @submit.prevent="addHashtag">
              <div>
                <label for="ht-tag" class="bm-label">Hashtag</label>
                <input id="ht-tag" v-model="newHashtag" type="text" class="bm-input" placeholder="#campaign" required />
              </div>
              <div>
                <label for="ht-net" class="bm-label">Network</label>
                <select id="ht-net" v-model="newHashtagNet" class="bm-select">
                  <option value="instagram">Instagram</option>
                  <option value="tiktok">TikTok</option>
                  <option value="twitter">X (Twitter)</option>
                </select>
              </div>
              <div>
                <BmButton type="submit" variant="primary">Track hashtag</BmButton>
              </div>
            </form>
          </div>

          <BmStateView
            v-if="hashtags.length === 0"
            kind="empty"
            title="No hashtags tracked for this brand yet"
            description="Submit a hashtag above to count your published posts that use it on that network, with their measured impressions."
          />

          <div v-else class="bm-card bm-table-scroll">
            <table class="bm-table">
              <thead>
                <tr>
                  <th>Hashtag</th>
                  <th>Network</th>
                  <th>Published Posts</th>
                  <th>Measured Impressions</th>
                  <th>Last Updated</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="h in hashtags" :key="h.id">
                  <td><strong>{{ h.hashtag }}</strong></td>
                  <td><NetworkBadge :network="h.network" /></td>
                  <td class="tabular-nums">{{ h.postsCount.toLocaleString() }}</td>
                  <td
                    class="tabular-nums"
                    :title="h.impressions === null ? 'No matching publication has provider-measured impressions yet' : `Measured for ${h.impressionsMeasuredPublications ?? 0} of ${h.publications ?? 0} publication(s)`"
                  >{{ h.impressions === null ? '—' : h.impressions.toLocaleString() }}</td>
                  <td class="tabular-nums">{{ (h.computedAt ?? h.trackedAt).slice(0, 10) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </template>

        <!-- Evolution Analytics Mode -->
        <template v-else>
          <div v-if="syncFeedback && hasConnectedData" class="bm-sync-banner" role="status">
            <span>{{ syncFeedback }}</span>
            <button type="button" class="bm-sync-banner__close" aria-label="Dismiss notification" @click="clearSyncFeedback">✕</button>
          </div>

          <div v-if="oauthErrorMsg" class="bm-inline-alert" role="alert">
            <span>{{ oauthErrorMsg }}</span>
            <button type="button" class="bm-sync-banner__close" aria-label="Dismiss OAuth error" @click="oauthErrorMsg = ''">✕</button>
          </div>

          <div v-if="errorMsg && deepDive" class="bm-inline-alert" role="alert">
            <span>{{ errorMsg }}</span>
            <button type="button" class="bm-sync-banner__close" aria-label="Dismiss error" @click="errorMsg = ''">✕</button>
          </div>

          <AnalyticsReview v-if="store.activeBlogId" ref="review" :key="[store.activeBlogId,activeSection,days].join('-')"
            :blog-id="store.activeBlogId" :network="activeSection" :days="days" @refresh="loadSummary" />

          <EvolutionDeepDive
            @inspect="review?.inspect($event)"
            v-if="deepDive"
            :key="store.activeBlogId + ':' + activeSection"
            :data="deepDive"
            :blog-id="store.activeBlogId"
            :time-zone="store.activeBrand?.timezone"
          />

          <BmStateView
            v-else-if="(loading || deepLoading) && !hasConnectedData"
            kind="loading"
            title="Loading channel analytics"
            description="Fetching metric series and top posts for the selected period."
          />

          <BmStateView
            v-else-if="errorMsg && !hasConnectedData"
            kind="error"
            title="Unable to load analytics"
            :description="errorMsg"
            action-label="Retry"
            @action="loadSummary"
          />

          <!-- Branded Metricool-style Connect Hero Banner for disconnected channels -->
          <div v-else-if="summary && !summary.connected && activeSection !== 'brandSummary'" class="bm-connect-landing">
            <section class="bm-card bm-connect-banner">
              <div class="bm-connect-banner__left">
                <NetworkBadge :network="activeSection" />
                <div>
                  <h2>Connect your {{ sectionTitle }} account</h2>
                  <p>
                    Sign in with 1 click to track audience growth, impressions, reach, and top performing posts on {{ summary.brandName }}.
                  </p>
                </div>
              </div>
              <BmButton variant="primary" @click="openQuickConnect(activeSection as NetworkKey)">
                Connect {{ sectionTitle }}
              </BmButton>
            </section>

            <div class="bm-connect-preview-grid">
              <article class="bm-card bm-connect-preview">
                <h3>Get to know your audience</h3>
                <p>
                  Monitor follower growth, daily reach, and engagement rate across windows from 7 to 90 days.
                </p>
              </article>
              <article class="bm-card bm-connect-preview">
                <h3>Compare top performing posts</h3>
                <p>
                  Automatically pull your recent posts, videos, and campaigns so you can double down on what converts best.
                </p>
              </article>
            </div>
          </div>

          <BmStateView
            v-else-if="summary && !summary.connected"
            kind="empty"
            title="No channels connected to this brand yet"
            description="Click any + button on the left panel or open Brand Connections to sign in with your real social accounts or website."
            action-label="Go to Brand Connections"
            @action="handleEmptyAction"
          />

          <BrandSummaryPanel
            @inspect="review?.inspect($event)"
            v-else-if="summary"
            :summary="summary"
            :connected-channels="isBrandSummary ? connectedChannels : []"
            :unverified-channels="isBrandSummary ? unverifiedChannels : []"
            :blog-id="store.activeBlogId"
            :error-msg="errorMsg"
            :is-paid-channel="isPaidSection"
            @retry="loadSummary"
            @goals-updated="loadSummary"
            @pillars-updated="loadSummary"
            @open-planning="router.push(`/planner?blogId=${store.activeBlogId}`)"
            @open-ads="router.push(`/advertising?blogId=${store.activeBlogId}`)"
          />
        </template>
      </section>
    </div>

    <SocialOAuthModal
      ref="oauthModal"
      @connected="onChannelConnected"
      @error="onChannelError"
    />
  </AppShell>
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent, h, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import AppShell from '@/components/layout/AppShell.vue';
import BmBadge from '@/components/common/designSystem/atoms/BmBadge.vue';
import BmButton from '@/components/common/designSystem/atoms/BmButton.vue';
import BmStateView from '@/components/common/designSystem/atoms/BmStateView.vue';
import NetworkBadge from '@/components/common/designSystem/atoms/NetworkBadge.vue';
import SocialOAuthModal from '@/components/common/SocialOAuthModal.vue';
import AnimatedNumber from '@/components/common/motion/AnimatedNumber.vue';
import BrandSummaryPanel from '@/components/analytics/BrandSummaryPanel.vue';
import EvolutionDeepDive from '@/components/analytics/EvolutionDeepDive.vue';
import TiltSurface from '@/components/common/motion/TiltSurface.vue';
import { useAppStore } from '@/stores/appStore';
import AnalyticsReview from '@/components/analytics/AnalyticsReview.vue';
import { apiRequest } from '@/services/api';
import { createLatestRequestGuard } from '@/utils/latestRequest';

const RealtimeGlobe3D = defineAsyncComponent({
  loader: () => import('@/components/three/RealtimeGlobe3D.vue'),
  loadingComponent: () =>
    h(
      'div',
      {
        class: 'bm-card',
        style: 'padding:24px;text-align:center;color:var(--bm-text-muted);'
      },
      'Loading 3D visitor globe...'
    )
});
import type {
  CompetitorProfile,
  EvolutionDeepDiveData,
  EvolutionSummaryResponse,
  HashtagTrack,
  NetworkKey,
  RealtimeOverview
} from '@/types/api';

const route = useRoute();
const router = useRouter();
const store = useAppStore();
const mobileSectionsOpen = ref(false);
const pageTitle = ref<HTMLElement | null>(null);
const oauthModal = ref<InstanceType<typeof SocialOAuthModal> | null>(null);

const socialChannels: NetworkKey[] = [
  'instagram',
  'facebook',
  'tiktok',
  'youtube',
  'linkedin',
  'twitter',
  'pinterest',
  'threads',
  'bluesky',
  'twitch'
];

const adChannels: NetworkKey[] = ['metaAds', 'googleAds', 'tiktokAds'];

const review = ref<InstanceType<typeof AnalyticsReview>>();
const days = ref(30);
const compare = ref<'previous' | 'none'>('previous');
const loading = ref(true);
const deepLoading = ref(false);
const syncingLive = ref(false);
const syncFeedback = ref('');
let latestSummaryRequest = 0;
// Real-time, competitor and hashtag responses: applied only for the brand and section on screen.
const liveRequests = createLatestRequestGuard();
const errorMsg = ref('');
const oauthErrorMsg = ref('');
const summary = ref<EvolutionSummaryResponse | null>(null);
const deepDive = ref<EvolutionDeepDiveData | null>(null);
const realtime = ref<RealtimeOverview | null>(null);
const competitors = ref<CompetitorProfile[]>([]);
const hashtags = ref<HashtagTrack[]>([]);

const newHashtag = ref('');
const newHashtagNet = ref<'instagram' | 'twitter' | 'tiktok'>('instagram');
const compHandle = ref('');
const compNet = ref<NetworkKey>('instagram');

const activeSection = computed(() => {
  if (route.path.includes('/web/real-time')) return 'real-time';
  if (route.path.includes('competitors')) return 'competitors';
  if (route.path.includes('hashtag-tracker')) return 'hashtag-tracker';
  const net = String(route.params.network || 'brandSummary');
  if (net === 'facebookPage') return 'facebook';
  if (net === 'facebookAds') return 'metaAds';
  return net;
});

const supportsDeepDive = computed(() =>
  socialChannels.some((network) => network !== 'pinterest' && network === activeSection.value)
);
const hasConnectedData = computed(() => Boolean(summary.value?.connected || deepDive.value?.connected));
const isBrandSummary = computed(() => activeSection.value === 'brandSummary');
const isPaidSection = computed(
  () => activeSection.value === 'metaAds' || activeSection.value === 'googleAds' || activeSection.value === 'tiktokAds'
);
const useLiquidChrome = computed(() => true);

const rangeDateFmt = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' });
const rangeFullDateFmt = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const brandSummarySubtitle = computed(() => {
  const parts: string[] = [];
  const interval = deepDive.value?.interval;
  const series = summary.value?.series ?? [];
  const first = interval?.dateFrom || series[0]?.date;
  const last = interval?.dateTo || series[series.length - 1]?.date;
  if (first && last) {
    const startMs = Date.parse(`${first}T00:00:00Z`);
    const endMs = Date.parse(`${last}T00:00:00Z`);
    if (Number.isFinite(startMs) && Number.isFinite(endMs)) {
      const sameYear = first.slice(0, 4) === last.slice(0, 4);
      const startLabel = sameYear ? rangeDateFmt.format(new Date(startMs)) : rangeFullDateFmt.format(new Date(startMs));
      const endLabel = rangeFullDateFmt.format(new Date(endMs));
      parts.push(`${startLabel} - ${endLabel}`);
    }
  } else if (summary.value?.periodLabel) {
    parts.push(summary.value.periodLabel);
  }
  const tz = summary.value?.dayConvention?.timeZone || store.activeBrand?.timezone;
  if (tz) parts.push(tz);
  return parts.join(' · ');
});

const brandName = computed(() => {
  const brand = store.activeBrand;
  if (!brand) return 'Loading…';
  return brand.isSample ? brand.name.replace(/\s*\[SAMPLE DATA\]$/, '') : brand.name;
});
const connectedChannels = computed(() => store.connections.filter((channel) => channel.connected));
const unverifiedChannels = computed(() =>
  connectedChannels.value.filter((channel) => channel.network !== 'web' && channel.verified === false)
);

function channelLabel(net: string): string {
  const found = store.connections.find((c) => c.network === net);
  if (found) return found.label;
  if (net === 'brandSummary') return 'Brand Summary';
  return net.charAt(0).toUpperCase() + net.slice(1);
}

const sectionTitle = computed(() => channelLabel(activeSection.value));

const pageHeading = computed(() => {
  if (activeSection.value === 'real-time') return 'Real-Time Website Activity';
  if (activeSection.value === 'competitors') return 'Competitor Benchmark';
  if (activeSection.value === 'hashtag-tracker') return 'Hashtag Tracker';
  return sectionTitle.value;
});

function isConnected(net: NetworkKey): boolean {
  return Boolean(store.connections.find((c) => c.network === net)?.connected);
}

async function selectSection(sec: string): Promise<void> {
  const restoreFocus = mobileSectionsOpen.value;
  mobileSectionsOpen.value = false;
  let path = `/evolution/${sec}`;
  if (sec === 'real-time') path = '/evolution/web/real-time';
  if (sec === 'competitors') path = '/evolution/competitors';
  if (sec === 'hashtag-tracker') path = '/evolution/hashtag-tracker';
  await router.push({
    path,
    query: { blogId: String(store.activeBlogId) }
  });
  if (restoreFocus) {
    await nextTick();
    pageTitle.value?.focus();
  }
}

async function loadSummary(): Promise<void> {
  // The brand and section this request is for. A response is applied only while they are still the
  // ones on screen: a slow answer for another brand must never be shown under this one.
  const blogId = store.activeBlogId;
  const section = activeSection.value;

  if (section === 'real-time') {
    const ticket = liveRequests.begin(`${blogId}|${section}`);
    const res = await apiRequest<{ data: RealtimeOverview }>(
      `/api/v2/evolution/realtime?blogId=${blogId}`
    );
    if (ticket.accept()) realtime.value = res.data;
    return;
  }

  if (section === 'competitors') {
    const ticket = liveRequests.begin(`${blogId}|${section}`);
    const res = await apiRequest<{ data: CompetitorProfile[] }>(
      `/api/v2/evolution/competitors?blogId=${blogId}`
    );
    if (ticket.accept()) competitors.value = res.data;
    return;
  }

  if (section === 'hashtag-tracker') {
    const ticket = liveRequests.begin(`${blogId}|${section}`);
    const res = await apiRequest<{ data: HashtagTrack[] }>(
      `/api/v2/hashtags/historical?blogId=${blogId}`
    );
    if (ticket.accept()) hashtags.value = res.data;
    return;
  }

  const request = ++latestSummaryRequest;
  const selectedDays = days.value;
  const selectedCompare = compare.value;
  const isCurrent = () => request === latestSummaryRequest && blogId === store.activeBlogId &&
    section === activeSection.value && selectedDays === days.value && selectedCompare === compare.value;
  const query = new URLSearchParams({ blogId: String(blogId), network: section, days: String(selectedDays) });
  const deepQuery = new URLSearchParams(query);
  deepQuery.set('compare', selectedCompare);
  loading.value = true;
  errorMsg.value = '';
  if (!supportsDeepDive.value) deepDive.value = null;
  deepLoading.value = supportsDeepDive.value;

  if (supportsDeepDive.value) {
    let deepLoaded = false;
    try {
      const res = await apiRequest<{ data: EvolutionDeepDiveData }>(`/api/v2/evolution/deep-dive?${deepQuery}`);
      const data = res?.data;
      if (isCurrent() && data?.connected && data.network === section && Array.isArray(data.sections) && data.sections.length) {
        deepDive.value = selectedCompare === 'none' ? { ...data, compare: null } : data;
        summary.value = null;
        deepLoaded = true;
      } else if (isCurrent()) {
        deepDive.value = null;
      }
    } catch {
      if (isCurrent()) deepDive.value = null;
    } finally {
      if (isCurrent()) deepLoading.value = false;
    }
    if (deepLoaded) {
      if (isCurrent()) loading.value = false;
      return;
    }
  }

  try {
    const res = await apiRequest<{ data: EvolutionSummaryResponse }>(
      `/api/v2/evolution/summary?${query}`
    );
    if (isCurrent()) summary.value = res.data;
  } catch (err) {
    if (isCurrent()) {
      errorMsg.value = err instanceof Error ? err.message : 'Unable to load summary.';
    }
  } finally {
    if (isCurrent()) loading.value = false;
  }
}

async function connectWebNow(): Promise<void> {
  await router.push(`/brands/connections?blogId=${store.activeBlogId}`);
}

/** Where a competitor row's figures come from; a row without observations is pending, not zero. */
function competitorBasis(c: CompetitorProfile): string {
  if (c.status === 'pending') return 'Not measured yet';
  const origin = c.status === 'measured' ? 'Measured' : 'Entered manually';
  const asOf = c.asOf ? `as of ${c.asOf}` : 'date unknown';
  const win = c.windowDays ? ` · ${c.windowDays}-day window` : '';
  return `${origin} · ${asOf}${win}`;
}

async function addCompetitor(): Promise<void> {
  if (!compHandle.value.trim()) return;
  errorMsg.value = '';
  try {
    await apiRequest('/api/v2/evolution/competitors', {
      method: 'POST',
      body: JSON.stringify({
        blogId: store.activeBlogId,
        network: compNet.value,
        handle: compHandle.value
      })
    });
    compHandle.value = '';
    await loadSummary();
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : 'Unable to track competitor.';
  }
}

async function removeCompetitor(id: string): Promise<void> {
  errorMsg.value = '';
  try {
    await apiRequest(`/api/v2/evolution/competitors/${id}`, { method: 'DELETE' });
    await loadSummary();
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : 'Unable to remove competitor.';
  }
}

async function addHashtag(): Promise<void> {
  if (!newHashtag.value.trim()) return;
  errorMsg.value = '';
  try {
    await apiRequest('/api/v2/hashtags/historical', {
      method: 'POST',
      body: JSON.stringify({
        blogId: store.activeBlogId,
        hashtag: newHashtag.value,
        network: newHashtagNet.value
      })
    });
    newHashtag.value = '';
    await loadSummary();
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : 'Unable to track hashtag.';
  }
}

function openQuickConnect(net: NetworkKey): void {
  oauthErrorMsg.value = '';
  oauthModal.value?.openChannel(net, channelLabel(net));
}

let syncFeedbackTimer: ReturnType<typeof setTimeout> | null = null;

function clearSyncFeedback(): void {
  if (syncFeedbackTimer) {
    clearTimeout(syncFeedbackTimer);
    syncFeedbackTimer = null;
  }
  syncFeedback.value = '';
}

function showSyncFeedback(message: string, autoDismissMs = 6000): void {
  clearSyncFeedback();
  syncFeedback.value = message;
  if (autoDismissMs > 0) {
    syncFeedbackTimer = setTimeout(() => {
      syncFeedback.value = '';
      syncFeedbackTimer = null;
    }, autoDismissMs);
  }
}

async function onChannelConnected(payload: { network: NetworkKey; detail?: string }): Promise<void> {
  oauthErrorMsg.value = '';
  const cleanDetail = payload.detail?.replace(/^Connected\s+/i, '').trim();
  showSyncFeedback(
    cleanDetail
      ? `${channelLabel(payload.network)} connected (${cleanDetail}).`
      : `${channelLabel(payload.network)} connected and synced.`
  );
  await loadSummary();
}

function onChannelError(msg: string): void {
  oauthErrorMsg.value = msg;
}

async function handleEmptyAction(): Promise<void> {
  if (activeSection.value === 'brandSummary') {
    await router.push(`/brands/connections?blogId=${store.activeBlogId}`);
  } else {
    openQuickConnect(activeSection.value as NetworkKey);
  }
}

async function syncLiveNow(): Promise<void> {
  if (!store.activeBlogId || syncingLive.value) return;
  syncingLive.value = true;
  clearSyncFeedback();
  try {
    const syncQuery =
      activeSection.value !== 'brandSummary' && isConnected(activeSection.value as NetworkKey)
        ? `?network=${encodeURIComponent(activeSection.value)}&rebackfill=1`
        : '';
    const res = await apiRequest<{
      data: { syncedNetworks: string[]; skippedNetworks: string[]; details?: Record<string, string> };
    }>(`/api/v2/brands/${store.activeBlogId}/sync${syncQuery}`, { method: 'POST' });
    await store.refreshConnections();
    await loadSummary();
    const synced = res.data.syncedNetworks;
    if (synced.length > 0) {
      const notes = synced.map((n) => (res.data.details?.[n] ? `${n}: ${res.data.details[n]}` : n)).join(' | ');
      showSyncFeedback(`Live sync completed (${notes}).`);
    } else {
      showSyncFeedback(
        'No verified OAuth2 or live tracker channels synced yet. Authenticate your real accounts in Brand Connections.'
      );
    }
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : 'Unable to sync live metrics.';
  } finally {
    syncingLive.value = false;
  }
}

async function exportCsv(): Promise<void> {
  errorMsg.value = '';
  const url = `/api/v2/evolution/export.csv?blogId=${encodeURIComponent(String(store.activeBlogId))}&network=${encodeURIComponent(activeSection.value)}&days=${days.value}`;
  try {
    const res = await fetch(url, { credentials: 'include' });
    if (!res.ok) {
      let msg = `CSV export failed (HTTP ${res.status}).`;
      try {
        const body = (await res.json()) as { error?: string };
        if (body?.error) msg = body.error;
      } catch {
        // Response body may be plain text or empty.
      }
      errorMsg.value = msg;
      return;
    }
    const blob = await res.blob();
    const objUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = objUrl;
    a.download = `voution-${activeSection.value}-${days.value}d.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(objUrl);
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : 'Unable to export CSV.';
  }
}

let rtTimer: ReturnType<typeof setInterval> | null = null;

watch([() => store.activeBlogId, activeSection], ([blogId], previous) => {
  latestSummaryRequest += 1;
  liveRequests.invalidate();
  clearSyncFeedback();
  summary.value = null;
  deepDive.value = null;
  deepLoading.value = false;
  if (blogId !== previous?.[0]) {
    // Another brand: nothing loaded for the previous one may stay on screen while this one loads.
    realtime.value = null;
    competitors.value = [];
    hashtags.value = [];
  }
  return loadSummary();
}, { immediate: true });
onMounted(() => {
  rtTimer = setInterval(() => {
    if (activeSection.value === 'real-time' && store.activeBlogId) {
      loadSummary().catch(() => undefined);
    }
  }, 5000);
});
onUnmounted(() => {
  if (rtTimer) clearInterval(rtTimer);
  latestSummaryRequest += 1;
  liveRequests.invalidate();
  clearSyncFeedback();
});
</script>

<style scoped>
.bm-evo-layout {
  flex: 1;
  display: grid;
  grid-template:
    'sidebar header' max-content
    'sidebar content' 1fr / 256px minmax(0, 1fr);
  gap: 0;
  min-height: calc(100dvh - 69px);
  align-items: start;
}

.bm-page-controls > .bm-evo-sidebar-toggle {
  display: none;
}

.bm-evo-sidebar {
  grid-area: sidebar;
  position: sticky;
  top: 69px;
  height: calc(100dvh - 69px);
  overflow-y: auto;
  scrollbar-width: thin;
  padding: 18px 14px 28px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  background: var(--bm-subtle);
  border: 0;
  border-right: 1px solid var(--bm-divider);
  border-radius: 0;
  box-shadow: none;
}

.bm-sidebar-group {
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.bm-sidebar-group + .bm-sidebar-group {
  padding-top: 10px;
  border-top: 1px solid var(--bm-divider);
}

.bm-sidebar-heading {
  padding: 3px 8px 5px;
  color: var(--bm-text-muted);
  font-family: var(--font-data);
  font-size: 10px;
  font-weight: 500;
  text-transform: uppercase;
  letter-spacing: 0.055em;
}

.bm-side-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 44px;
  padding: 5px 10px;
  border: 1px solid transparent;
  border-radius: 10px;
  background: transparent;
  color: var(--bm-text-muted);
  text-align: left;
  text-decoration: none;
  font-size: 13.5px;
  font-weight: 500;
}

.bm-side-item:hover {
  background: color-mix(in srgb, var(--bm-text) 5%, transparent);
  color: var(--bm-text);
}

.bm-side-item--active,
.bm-side-item--active:hover {
  background: var(--bm-surface);
  color: var(--bm-text);
  font-weight: 600;
}

.bm-side-item:active {
  background: var(--bm-accent-soft);
  color: var(--bm-accent-soft-text);
}

.bm-conn-tag {
  margin-left: auto;
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--bm-success-bg);
  color: var(--bm-success-text);
  font-size: 10px;
  font-weight: 600;
}

.bm-evo-content {
  grid-area: content;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 20px;
  padding: 0 clamp(20px, 2.5vw, 36px) 36px;
}

.bm-page-head {
  grid-area: header;
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: flex-end;
  gap: 14px;
  padding: 28px clamp(20px, 2.5vw, 36px) 22px;
}

.bm-page-head h1 {
  margin-top: 9px;
  font-family: var(--font-signifier);
  font-size: clamp(2.75rem, 5.6vw, 5rem);
  line-height: 1;
  font-weight: 300;
  letter-spacing: -0.045em;
  overflow-wrap: anywhere;
}

.bm-page-context,
.bm-page-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.bm-page-context {
  color: var(--bm-text-muted);
  font-family: var(--font-data);
  font-size: 11px;
  letter-spacing: 0.045em;
  text-transform: uppercase;
  overflow-wrap: anywhere;
}

.bm-demo-label {
  padding: 2px 7px;
  border: 1px solid var(--bm-divider);
  border-radius: 999px;
  background: var(--bm-subtle);
  font-size: 10px;
}

.bm-date-controls {
  position: relative;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-width: 134px;
}

.bm-date-controls .bm-select {
  width: auto;
  min-width: 140px;
  border-radius: 8px;
  font-size: 13px;
  font-weight: 500;
}

.bm-compare-control {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  color: var(--bm-text-muted);
  font-size: 13px;
  font-weight: 500;
}

.bm-date-status {
  position: absolute;
  inset-block-start: calc(100% + 2px);
  inset-inline-start: 0;
  color: var(--bm-text-muted);
  font-size: 11px;
  line-height: 1.2;
  white-space: nowrap;
}

.bm-date-error {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 16px;
  padding: 10px 14px;
  border: 1px solid var(--bm-danger-border);
  border-radius: var(--radius-inputs);
  background: var(--bm-danger-bg);
  color: var(--bm-danger-text);
}

.bm-kpi-grid,
.bm-rt-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 210px), 1fr));
  gap: 16px;
}

.bm-rt-grid {
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 280px), 1fr));
}

.bm-rt-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 12px;
}

.bm-kpi-grid .bm-kpi-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 18px 20px;
}

.bm-kpi-grid .bm-kpi-card__label {
  color: var(--bm-text-muted);
  font-size: 13px;
  font-weight: 500;
}

.bm-kpi-grid .bm-kpi-card__value {
  font-size: 26px;
  font-weight: 500;
  line-height: 1.15;
}

.bm-kpi-grid .bm-kpi-card__delta {
  color: var(--bm-accent);
  font-size: 13px;
  font-weight: 500;
}

.bm-performance-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 16px;
}

@media (min-width: 1180px) {
  .bm-performance-grid--channels {
    grid-template-columns: minmax(0, 1fr) clamp(240px, 18vw, 300px);
  }
}

.bm-chart-card {
  --bm-elevated: #191a1b;
  --bm-surface: #252627;
  --bm-text: #f5f5f7;
  --bm-text-muted: #b5b5b7;
  --bm-divider: #3f4041;
  --bm-border-soft: var(--bm-divider);
  --bm-accent: #d1c9ff;
  --bm-accent-soft: #2e2e2e;
  --bm-accent-soft-text: #f5f5f7;
  --bm-chart-bar: #d1c9ff;
  --bm-chart-bar-muted: #696a77;
  --bm-chart-line: #00b3dd;

  display: flex;
  flex-direction: column;
  min-width: 0;
  padding: clamp(16px, 2.2vw, 32px);
  border: 1px solid var(--bm-divider);
  border-radius: var(--radius-cards);
  background: var(--bm-elevated);
  color: var(--bm-text);
  color-scheme: dark;
}

.bm-chart-card :deep(.bm-ic-wrap) {
  flex: 1;
  justify-content: space-between;
}

.bm-chart-period {
  margin-top: 4px;
  color: var(--bm-text-muted);
  font-family: var(--font-data);
  font-size: 11px;
}

.bm-channels-card,
.bm-posts-card,
.bm-hashtag-form-wrap {
  min-width: 0;
  padding: clamp(16px, 1.7vw, 24px);
  border: 1px solid var(--bm-divider);
  border-radius: var(--radius-cards);
  background: var(--bm-elevated);
  box-shadow: none;
}

.bm-channels-card {
  padding: 16px;
}

.bm-channels-head,
.bm-chart-card__head,
.bm-posts-card__head {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  margin-bottom: 14px;
}

.bm-channels-head h2,
.bm-chart-card__head h2,
.bm-posts-card h2,
.bm-hashtag-form-wrap h2 {
  font-family: var(--font-signifier);
  font-size: 22px;
  font-weight: 300;
  letter-spacing: -0.025em;
}

.bm-chart-card__head h2 {
  font-size: clamp(1.75rem, 2.65vw, 2.375rem);
}

.bm-channels-head {
  flex-wrap: nowrap;
  gap: 8px;
}

.bm-chart-legend {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 14px;
  color: var(--bm-text-muted);
  font-size: 12px;
}

.bm-chart-legend span {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.bm-legend-swatch {
  display: inline-block;
  width: 10px;
  height: 10px;
  border-radius: 3px;
}

.bm-legend-swatch--bar {
  background: var(--bm-chart-bar-muted);
}

.bm-legend-swatch--line {
  width: 14px;
  height: 3px;
  background: var(--bm-chart-line);
}

.bm-channel-count {
  flex: none;
  min-width: 26px;
  padding: 2px 6px;
  border-radius: 6px;
  background: var(--bm-surface);
  color: var(--bm-text);
  text-align: center;
  font-size: 12px;
  font-family: var(--font-data);
}

.bm-channel-list {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 165px), 1fr));
  gap: 0 16px;
  margin: 0;
  padding: 0;
  list-style: none;
}

@media (min-width: 1180px) {
  .bm-channel-list {
    max-height: 308px;
    overflow-y: auto;
  }
}

.bm-channel-link,
.bm-manage-channels {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 44px;
  font-size: 13px;
  font-weight: 550;
  text-decoration: none;
}

.bm-channel-link {
  border-bottom: 1px solid var(--bm-divider);
}

.bm-channel-link:hover,
.bm-manage-channels:hover {
  text-decoration: underline;
  text-underline-offset: 3px;
}

.bm-manage-channels {
  margin-top: 4px;
  color: var(--bm-text);
  text-decoration: underline;
  text-decoration-color: var(--bm-control-border);
  text-underline-offset: 3px;
}

.bm-table-scroll {
  overflow-x: auto;
}

.bm-table {
  width: 100%;
  min-width: 540px;
  border-collapse: collapse;
}

.bm-table--realtime {
  min-width: 0;
  overflow-wrap: anywhere;
}

.bm-table th,
.bm-table td {
  padding: 8px 10px;
  border-bottom: 1px solid var(--bm-divider);
  text-align: left;
  font-size: 13px;
}

.bm-post-title-clamp {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  max-width: 300px;
  line-height: 1.3;
  word-break: break-word;
}

.bm-table th {
  background: var(--bm-subtle);
  color: var(--bm-text-muted);
  font-family: var(--font-data);
  font-size: 11px;
  font-weight: 500;
  text-transform: uppercase;
}

.bm-posts-table {
  min-width: 690px;
}

.bm-posts-table :is(th, td):first-child {
  width: 34%;
}

.bm-posts-table :is(th, td):nth-last-child(-n + 3) {
  text-align: right;
}

.bm-posts-table td:nth-child(3) {
  white-space: nowrap;
}

.bm-posts-notice {
  margin: 0 0 12px;
  color: var(--bm-text-muted);
  font-size: 12px;
}

.bm-handle-sub,
.bm-posts-basis,
.bm-posts-count {
  color: var(--bm-text-muted);
  font-size: 12px;
}

.bm-hashtag-form {
  display: grid;
  grid-template-columns: 1fr 220px auto;
  align-items: end;
  gap: 14px;
  margin-top: 14px;
}

@media (max-width: 960px) {
  .bm-evo-layout {
    grid-template:
      'header' max-content
      'content' 1fr / minmax(0, 1fr);
    min-height: 0;
    gap: 0;
  }

  .bm-evo-layout:has(.bm-evo-sidebar--open) {
    grid-template:
      'header' max-content
      'sidebar' max-content
      'content' 1fr / minmax(0, 1fr);
  }

  .bm-page-head {
    padding: 20px 16px 14px;
  }

  .bm-evo-content {
    padding: 0 16px 28px;
  }

  .bm-page-controls > .bm-evo-sidebar-toggle {
    display: inline-flex;
    padding-inline: 11px;
    border-radius: 8px;
    font-size: 13px;
    box-shadow: none;
  }

  .bm-evo-sidebar:not(.bm-evo-sidebar--open) {
    display: none;
  }

  .bm-evo-sidebar {
    position: static;
    top: auto;
    height: auto;
    overflow-y: visible;
    border-right: 0;
    border-bottom: 1px solid var(--bm-divider);
    padding: 14px 16px;
    margin-bottom: 16px;
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 195px), 1fr));
  }

  .bm-sidebar-group + .bm-sidebar-group {
    padding-top: 0;
    border-top: 0;
  }

  .bm-hashtag-form {
    grid-template-columns: 1fr;
  }
}

@media (prefers-reduced-motion: no-preference) {
  .bm-side-item {
    transition: background-color 160ms var(--ease-out-quart), color 160ms var(--ease-out-quart),
      transform 160ms var(--ease-out-quart);
  }

  .bm-side-item:active {
    transform: translateY(1px);
  }

  @media (max-width: 960px) {
    .bm-evo-sidebar--open {
      animation: bm-analytics-menu-in 200ms var(--ease-out-quart);
    }
  }
}

@keyframes bm-analytics-menu-in {
  from {
    opacity: 0;
    transform: translateY(-6px);
  }
}

@media (max-width: 600px) {
  .bm-page-head {
    flex-direction: column;
    align-items: flex-start;
  }
}

.bm-sync-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding: 0.75rem 1rem;
  border-radius: var(--bm-radius-md);
  background: var(--bm-success-bg);
  color: var(--bm-success-text);
  border: 1px solid var(--bm-success-border);
  font-size: 0.875rem;
  font-weight: 500;
}

.bm-inline-alert {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding: 0.75rem 1rem;
  border-radius: var(--bm-radius-md);
  background: rgba(239, 68, 68, 0.1);
  color: #b91c1c;
  border: 1px solid rgba(239, 68, 68, 0.28);
  font-size: 0.875rem;
  font-weight: 500;
}

:global([data-theme='dark']) .bm-inline-alert {
  background: rgba(239, 68, 68, 0.16);
  color: #fca5a5;
  border-color: rgba(248, 113, 113, 0.35);
}

.bm-sync-banner__close {
  border: 0;
  background: transparent;
  color: inherit;
  font-size: 0.875rem;
  line-height: 1;
  padding: 0.25rem 0.4rem;
  border-radius: var(--bm-radius-sm);
  cursor: pointer;
  opacity: 0.75;
}

.bm-sync-banner__close:hover,
.bm-sync-banner__close:focus-visible {
  opacity: 1;
  background: rgba(0, 0, 0, 0.08);
}

.bm-auth-notice {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem 1rem;
  padding: 0.875rem 1.125rem;
  border-radius: var(--bm-radius-md);
  background: color-mix(in srgb, #f59e0b 10%, var(--bm-elevated));
  border: 1px solid color-mix(in srgb, #f59e0b 38%, var(--bm-divider));
  font-size: 0.875rem;
}

.bm-auth-notice strong {
  display: block;
  color: var(--bm-text);
  margin-bottom: 2px;
}

.bm-auth-notice p {
  margin: 0;
  color: var(--bm-text-muted);
}

.bm-auth-notice__cta {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  padding: 0 1rem;
  border-radius: 9999px;
  background: var(--bm-text);
  color: var(--bm-bg);
  font-weight: 500;
  font-size: 0.8125rem;
  text-decoration: none;
  white-space: nowrap;
}

.bm-channel-status {
  margin-left: auto;
  padding: 2px 8px;
  border-radius: 9999px;
  font-size: 0.7rem;
  font-weight: 600;
}

.bm-channel-status--live {
  background: var(--bm-success-bg);
  color: var(--bm-success-text);
}

.bm-channel-status--warn {
  background: color-mix(in srgb, #f59e0b 16%, transparent);
  color: #b45309;
}

.bm-side-ico {
  width: 22px;
  height: 22px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 6px;
  background: var(--bm-surface);
  color: var(--bm-text-muted);
  flex-shrink: 0;
}

.bm-side-item--active .bm-side-ico {
  background: color-mix(in srgb, var(--bm-accent) 16%, transparent);
  color: var(--bm-accent);
}

.bm-side-row {
  display: flex;
  align-items: center;
  gap: 4px;
  border-radius: 10px;
}

.bm-side-row--active {
  background: var(--bm-surface);
}

.bm-side-row .bm-side-item {
  flex: 1;
  min-width: 0;
}

.bm-side-row--active .bm-side-item {
  background: transparent;
}

.bm-side-plus {
  width: 28px;
  height: 28px;
  margin-right: 4px;
  padding: 0;
  border-radius: 9999px;
  border: 1px solid var(--bm-divider);
  background: transparent;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 14px;
  font-weight: 500;
  line-height: 1;
  color: var(--bm-text-muted);
  flex-shrink: 0;
  cursor: pointer;
  transition: background-color 150ms ease, color 150ms ease, border-color 150ms ease;
}

.bm-side-plus:hover {
  background: var(--bm-text);
  color: var(--bm-bg);
  border-color: var(--bm-text);
}

.bm-connect-landing {
  display: flex;
  flex-direction: column;
  gap: 1rem;
}

.bm-connect-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 1rem 1.5rem;
  padding: clamp(18px, 2.6vw, 28px);
  background: color-mix(in srgb, var(--bm-accent) 7%, var(--bm-elevated));
  border-color: color-mix(in srgb, var(--bm-accent) 24%, var(--bm-divider));
}

.bm-connect-banner__left {
  display: flex;
  align-items: center;
  gap: 14px;
  max-width: 68ch;
}

.bm-connect-banner__left :deep(.bm-net-svg) {
  width: 34px;
  height: 34px;
}

.bm-connect-banner h2 {
  margin: 0 0 4px;
  font-size: 1.15rem;
}

.bm-connect-banner p {
  margin: 0;
  font-size: 0.9rem;
  color: var(--bm-text-muted);
}

.bm-connect-preview-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: 1rem;
}

.bm-connect-preview {
  padding: 1.25rem;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.bm-connect-preview h3 {
  margin: 0;
  font-size: 1rem;
}

.bm-connect-preview p {
  margin: 0;
  font-size: 0.875rem;
  color: var(--bm-text-muted);
}

/* ==========================================================================
   Liquid Glass Redesign Scope for /evolution/brandSummary
   ========================================================================== */
.bm-shell.bm-shell--brand-summary {
  --bs-bg: #f5f7fb;
  --bs-surface: #ffffff;
  --bs-ink: #171c2e;
  --bs-body: #46516a;
  --bs-muted: #606d86;
  --bs-line: #e6eaf2;
  --bs-accent: #3455d8;
  --bs-accent-strong: #2947c9;
  --bs-accent-soft: #eef2ff;
  --bs-glass: rgba(255, 255, 255, 0.8);
  --bs-plot-bar: #bfccff;
  --bs-plot-line: #3759e8;
  --bs-green: #137251;
  --bs-green-bg: #ebf8f0;
  --bs-warn: #815415;
  --bs-warn-bg: #fbf4e6;
  --bs-warn-line: #f0e2c5;
  --bs-shadow: 0 2px 4px rgba(37, 49, 81, 0.03), 0 12px 24px rgba(39, 49, 91, 0.04);

  background: radial-gradient(ellipse at 78% -12%, #e9eeff 0%, transparent 46%) no-repeat, var(--bs-bg);
  color: var(--bs-ink);
}

:global([data-theme='dark']) .bm-shell.bm-shell--brand-summary {
  --bs-bg: #111523;
  --bs-surface: #1a2031;
  --bs-ink: #f1f4ff;
  --bs-body: #c1c9df;
  --bs-muted: #a0abc5;
  --bs-line: #303950;
  --bs-accent: #a4b5ff;
  --bs-accent-strong: #d0d9ff;
  --bs-accent-soft: #272f50;
  --bs-glass: rgba(25, 31, 49, 0.85);
  --bs-plot-bar: #5366ad;
  --bs-plot-line: #a5b5ff;
  --bs-green: #91e7bc;
  --bs-green-bg: #203d34;
  --bs-warn: #f5cb8a;
  --bs-warn-bg: #382e25;
  --bs-warn-line: #504032;
  --bs-shadow: 0 8px 22px rgba(9, 11, 24, 0.24);

  background: radial-gradient(ellipse at 78% -12%, #272d50 0%, transparent 45%) no-repeat, var(--bs-bg);
  color: var(--bs-ink);
}

.bm-shell.bm-shell--brand-summary :deep(.bm-topbar) {
  background: var(--bs-glass);
  backdrop-filter: blur(20px) saturate(150%);
  -webkit-backdrop-filter: blur(20px) saturate(150%);
  border-bottom: 1px solid var(--bs-line);
}

.bm-shell.bm-shell--brand-summary :deep(.bm-nav-item--active) {
  background: var(--bs-accent-soft);
  color: var(--bs-accent-strong);
  font-weight: 700;
}

.bm-shell.bm-shell--brand-summary :deep(.bm-topbar-btn:not(.bm-topbar-btn--filled)) {
  background: var(--bs-glass);
  border-color: var(--bs-line);
  color: var(--bs-ink);
}

.bm-evo-layout--brand-summary .bm-evo-sidebar {
  background: var(--bs-glass);
  backdrop-filter: blur(22px) saturate(145%);
  -webkit-backdrop-filter: blur(22px) saturate(145%);
  border-right: 1px solid var(--bs-line);
}

.bm-evo-layout--brand-summary .bm-sidebar-group + .bm-sidebar-group {
  border-top-color: var(--bs-line);
}

.bm-evo-layout--brand-summary .bm-sidebar-heading {
  color: var(--bs-muted);
  font-weight: 650;
  letter-spacing: 0.07em;
}

.bm-evo-layout--brand-summary .bm-side-item {
  min-height: 38px;
  color: var(--bs-body);
  border-radius: 10px;
}

.bm-evo-layout--brand-summary .bm-side-item:hover {
  background: color-mix(in srgb, var(--bs-accent-soft) 65%, transparent);
  color: var(--bs-ink);
}

.bm-evo-layout--brand-summary .bm-side-item--active,
.bm-evo-layout--brand-summary .bm-side-item--active:hover {
  background: var(--bs-accent-soft);
  color: var(--bs-accent-strong);
  font-weight: 680;
}

.bm-evo-layout--brand-summary .bm-conn-tag {
  width: 7px;
  height: 7px;
  padding: 0;
  border-radius: 50%;
  background: #2aab76;
  color: transparent;
  overflow: hidden;
  font-size: 0;
}

.bm-evo-layout--brand-summary .bm-page-head {
  padding: 24px clamp(19px, 2.5vw, 38px) 18px;
}

.bm-evo-layout--brand-summary .bm-page-head h1 {
  margin-top: 4px;
  font-family: Inter, 'Segoe UI', system-ui, sans-serif;
  font-size: clamp(30px, 3vw, 44px);
  line-height: 1.08;
  font-weight: 740;
  letter-spacing: -0.05em;
  color: var(--bs-ink);
}

.bm-evo-layout--brand-summary .bm-evo-content {
  padding: 0 clamp(19px, 2.5vw, 38px) 42px;
  gap: 16px;
}

/* Unified Liquid Chrome cards for Real-Time Web, Competitors, Hashtag Tracker, and Connect banners */
.bm-evo-layout--brand-summary .bm-card,
.bm-evo-layout--brand-summary .bm-posts-card,
.bm-evo-layout--brand-summary .bm-hashtag-form-wrap,
.bm-evo-layout--brand-summary .bm-connect-preview {
  background: var(--bs-surface);
  border: 1px solid var(--bs-line);
  border-radius: 16px;
  box-shadow: var(--bs-shadow);
  color: var(--bs-ink);
}

.bm-evo-layout--brand-summary .bm-connect-banner {
  background: linear-gradient(135deg, var(--bs-surface) 0%, var(--bs-accent-soft) 100%);
  border: 1px solid var(--bs-line);
  border-radius: 16px;
  box-shadow: var(--bs-shadow);
}

.bm-evo-layout--brand-summary .bm-posts-card h2,
.bm-evo-layout--brand-summary .bm-hashtag-form-wrap h2,
.bm-evo-layout--brand-summary .bm-connect-banner h2,
.bm-evo-layout--brand-summary .bm-connect-preview h3 {
  font-family: Inter, 'Segoe UI', system-ui, sans-serif;
  font-size: 16px;
  font-weight: 700;
  letter-spacing: -0.02em;
  color: var(--bs-ink);
}

.bm-evo-layout--brand-summary .bm-table th {
  background: transparent;
  color: var(--bs-muted);
  border-bottom: 1px solid var(--bs-line);
  font-family: Inter, 'Segoe UI', system-ui, sans-serif;
  font-size: 11px;
  font-weight: 650;
  letter-spacing: 0.04em;
}

.bm-evo-layout--brand-summary .bm-table td {
  border-bottom-color: var(--bs-line);
  color: var(--bs-ink);
}

.bm-evo-layout--brand-summary .bm-kpi-grid .bm-kpi-card__label {
  color: var(--bs-muted);
  font-weight: 600;
}

.bm-evo-layout--brand-summary .bm-kpi-grid .bm-kpi-card__value {
  font-size: 30px;
  font-weight: 720;
  letter-spacing: -0.03em;
  color: var(--bs-ink);
}

.bm-evo-layout--brand-summary .bm-kpi-grid .bm-kpi-card__delta {
  color: var(--bs-muted);
  font-weight: 500;
}

.bm-bs-crumb {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  color: var(--bs-muted);
}

.bm-bs-crumb__sep {
  opacity: 0.65;
}

.bm-bs-crumb__cur {
  color: var(--bs-accent);
  font-weight: 620;
}

.bm-bs-subtitle {
  margin: 5px 0 0;
  font-size: 13px;
  color: var(--bs-muted);
}

.bm-bs-select-pill {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 38px;
  padding: 0 11px;
  border: 1px solid var(--bs-line);
  border-radius: 9px;
  background: var(--bs-glass);
  color: var(--bs-ink);
  box-shadow: 0 2px 3px rgba(36, 48, 79, 0.04), inset 0 1px 0 rgba(255, 255, 255, 0.25);
  backdrop-filter: blur(12px) saturate(140%);
}

.bm-bs-select-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--bs-muted);
}

.bm-bs-select {
  border: 0;
  background: transparent;
  color: var(--bs-ink);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  outline: none;
  padding-right: 4px;
}

.bm-bs-select option {
  background: var(--bs-surface);
  color: var(--bs-ink);
}

.bm-bs-btn {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 38px;
  padding: 0 13px;
  border: 1px solid var(--bs-line);
  border-radius: 9px;
  background: var(--bs-glass);
  color: var(--bs-ink);
  font-size: 13px;
  font-weight: 620;
  cursor: pointer;
  box-shadow: 0 2px 3px rgba(36, 48, 79, 0.04), inset 0 1px 0 rgba(255, 255, 255, 0.25);
  backdrop-filter: blur(12px) saturate(140%);
  transition: border-color 130ms ease, background-color 130ms ease, transform 120ms ease;
}

.bm-bs-btn:hover:not(:disabled) {
  background: var(--bs-surface);
  border-color: color-mix(in srgb, var(--bs-line), var(--bs-accent) 28%);
}

.bm-bs-btn:disabled {
  opacity: 0.6;
  cursor: wait;
}

.bm-bs-btn--primary {
  border-color: #3956d1;
  background: linear-gradient(180deg, #546ff0, #3d58d6);
  color: #ffffff;
  box-shadow: 0 3px 8px rgba(57, 79, 205, 0.22), inset 0 1px 0 rgba(255, 255, 255, 0.28);
}

.bm-bs-btn--primary:hover:not(:disabled) {
  background: linear-gradient(180deg, #5e78f4, #425de0);
  border-color: #314ec9;
}

.bm-spin {
  animation: bm-spin 900ms linear infinite;
}

@keyframes bm-spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
