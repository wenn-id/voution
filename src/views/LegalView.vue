<template>
  <div class="bm-public-page">
    <a href="#legal-main" class="bm-skip-link">Skip to content</a>
    <BrandHeaderPublic />
    <main id="legal-main" class="bm-legal-main" tabindex="-1">
      <h1 v-if="isPrivacyOnly"><em>Privacy Policy</em></h1>
      <h1 v-else-if="isTermsOnly"><em>Terms of Service</em></h1>
      <h1 v-else-if="isDataDeletion"><em>Data Deletion</em> Status</h1>
      <h1 v-else>Terms of Service and <em>Privacy Policy</em></h1>

      <section v-if="isDataDeletion" class="bm-legal-document" style="margin-bottom: 24px">
        <div class="bm-legal-section">
          <h2>Meta Data Deletion Request</h2>
          <p v-if="deletionLoading">Checking deletion request status...</p>
          <template v-else-if="deletionRecord">
            <p>
              Confirmation code: <code>{{ deletionRecord.confirmationCode }}</code>
            </p>
            <p>
              Status: <strong>{{ deletionRecord.status }}</strong> (requested
              <span class="tabular-nums">{{ deletionRecord.requestedAt }}</span>)
            </p>
            <p>
              Voution has recorded your Meta data deletion request. If you need assistance or faster
              verification, email
              <a href="mailto:support@voution.com" class="bm-legal-ext-link">support@voution.com</a>
              with your confirmation code.
            </p>
          </template>
          <p v-else-if="deletionError" role="alert">{{ deletionError }}</p>
          <p v-else>
            Supply a confirmation code via <code>?code=...</code> or contact
            <a href="mailto:support@voution.com" class="bm-legal-ext-link">support@voution.com</a>
            to request complete workspace or social connection data deletion.
          </p>
        </div>
      </section>

      <div class="bm-legal-layout">
        <nav class="bm-legal-nav" aria-label="On this page">
          <p>On this page</p>
          <a href="#privacy-policy">Privacy policy &amp; workspace data</a>
          <a href="#google-api-data">Google API Services &amp; Limited Use</a>
          <a href="#connected-channels">Other OAuth channels &amp; revocation</a>
          <a href="#attribution-cookies">Web attribution &amp; cookies</a>
          <a href="#retention-deletion">Data retention, deletion &amp; contact</a>
          <a href="#terms-of-service">Terms of Service</a>
        </nav>
        <article class="bm-legal-document">
          <section id="privacy-policy" class="bm-legal-section">
            <h2>1. Privacy Policy &amp; Workspace Data Isolation</h2>
            <p>
              Effective date: December 2026. Voution (<code>https://voution.com</code>)
              is a social media, web, and advertising analytics workspace. Account profiles, brand
              configurations, scheduled posts, SmartLinks, inbox threads, and analytics snapshots are
              isolated per authenticated workspace on Cloudflare D1 storage. Account passwords are
              salted and hashed with PBKDF2-SHA256 (100,000 iterations), sessions use HttpOnly cookies,
              and third-party OAuth tokens are encrypted at rest with AES-GCM.
            </p>
          </section>

          <section id="google-api-data" class="bm-legal-section">
            <h2>2. Google API Services &amp; Limited Use Policy</h2>
            <p>
              When you choose to connect Google channels in Voution, we request only the OAuth2
              permissions required for the channel you connect:
            </p>
            <ul class="bm-legal-list">
              <li>
                <strong>YouTube</strong> (<code>youtube.readonly</code>, <code>yt-analytics.readonly</code>,
                <code>youtube.upload</code>): reads channel profile statistics, uploaded video metadata,
                and daily YouTube Analytics metrics (views, likes, comments, shares), and publishes videos
                only when explicitly scheduled or triggered by an authorized workspace member.
              </li>
              <li>
                <strong>Google Ads</strong> (<code>adwords</code>): reads accessible Google Ads customer IDs,
                daily account performance (impressions, clicks, interactions), campaign metadata, daily budgets,
                spend, conversions, and conversion values for reporting inside your workspace.
              </li>
              <li>
                <strong>Google Business Profile</strong> (<code>business.manage</code>): verifies your
                authorized business account and retrieves location performance metrics when enabled.
              </li>
              <li>
                <strong>Google Account Email</strong> (<code>userinfo.email</code>): identifies the connected
                Google account label in your Brand Connections settings.
              </li>
            </ul>
            <p>
              Voution's use and transfer to any other app of information received from Google APIs
              will adhere to the
              <a
                href="https://developers.google.com/terms/api-services-user-data-policy"
                target="_blank"
                rel="noopener noreferrer"
                class="bm-legal-ext-link"
              >Google API Services User Data Policy</a>, including the Limited Use requirements.
              We do not sell Google user data, do not share it with third-party data brokers or advertisers,
              and do not use data obtained through Google Workspace or Google APIs to develop, improve,
              or train generalized AI or machine-learning models.
            </p>
            <p>
              By connecting YouTube in Voution, you also agree to be bound by the
              <a
                href="https://www.youtube.com/t/terms"
                target="_blank"
                rel="noopener noreferrer"
                class="bm-legal-ext-link"
              >YouTube Terms of Service</a>
              and acknowledge the
              <a
                href="https://policies.google.com/privacy"
                target="_blank"
                rel="noopener noreferrer"
                class="bm-legal-ext-link"
              >Google Privacy Policy</a>.
              You may revoke Voution's access to your Google data at any time by disconnecting the
              channel in Voution Brand Connections or via
              <a
                href="https://myaccount.google.com/permissions"
                target="_blank"
                rel="noopener noreferrer"
                class="bm-legal-ext-link"
              >Google Security Settings</a>.
            </p>
          </section>

          <section id="connected-channels" class="bm-legal-section">
            <h2>3. Other Connected OAuth Channels &amp; Revocation</h2>
            <p>
              When you connect social or advertising accounts via OAuth2 (Meta / Instagram / Facebook /
              Meta Ads, TikTok, X, LinkedIn, Pinterest, Threads, Bluesky, Twitch), stored access and refresh
              tokens are used exclusively to synchronize metrics, receive authorized inbox webhooks, and
              publish content explicitly scheduled by your workspace members. Disconnecting a channel
              immediately deletes its stored OAuth credential from the database.
            </p>
          </section>

          <section id="attribution-cookies" class="bm-legal-section">
            <h2>4. First-Party Web Attribution &amp; Cookies</h2>
            <p>
              First-party web analytics uses the <code>_bm</code> cookie and optional
              <code>tracker.js</code> embed script solely to associate page views, outbound link clicks,
              and UTM campaign parameters with the brand workspace configured by the site owner. Country
              level aggregation uses standard Cloudflare edge request metadata without storing raw visitor
              personal identities.
            </p>
          </section>

          <section id="retention-deletion" class="bm-legal-section">
            <h2>5. Data Retention, Deletion &amp; Contact</h2>
            <p>
              Raw web events are retained on a rolling 90-day window and summarized into aggregate daily
              facts thereafter. Disconnecting any OAuth channel immediately purges its stored tokens.
              You may delete brands or request complete account and data deletion at any time by emailing
              <a href="mailto:support@voution.com" class="bm-legal-ext-link">support@voution.com</a>
              (requests are completed within 7 business days).
            </p>
          </section>

          <section id="terms-of-service" class="bm-legal-section">
            <h2>6. Terms of Service</h2>
            <p>
              By accessing or using Voution (<code>https://voution.com</code>), you confirm
              that you are authorized to connect and manage the social media, website, and advertising
              accounts linked to your workspace. You are solely responsible for all content scheduled or
              published through your workspace and for complying with the terms of each connected third-party
              platform, including the YouTube Terms of Service, Google Ads Terms, and Meta Platform Terms.
            </p>
            <p>
              Voution displays provider-reported analytics as accurately as upstream APIs return them
              and marks unavailable metrics explicitly rather than estimating missing values. Service
              availability depends in part on third-party platform APIs and quotas. Paid plans, renewals,
              and cancellations are governed by the plan terms shown at checkout. For support or legal
              inquiries, contact
              <a href="mailto:support@voution.com" class="bm-legal-ext-link">support@voution.com</a>.
            </p>
          </section>

          <div class="bm-legal-actions">
            <router-link to="/" class="bm-public-button">Return to Voution home</router-link>
            <router-link v-if="isPrivacyOnly" to="/terms" class="bm-legal-ext-link">Read Terms of Service</router-link>
            <router-link v-else-if="isTermsOnly" to="/privacy" class="bm-legal-ext-link">Read Privacy Policy</router-link>
          </div>
        </article>
      </div>
    </main>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import BrandHeaderPublic from '@/components/common/BrandHeaderPublic.vue';
import { apiRequest } from '@/services/api';

const route = useRoute();
const isPrivacyOnly = computed(() => route.path === '/privacy');
const isTermsOnly = computed(() => route.path === '/terms');
const isDataDeletion = computed(() => route.path === '/legal/data-deletion');

interface DataDeletionStatus {
  confirmationCode: string;
  status: 'PENDING' | 'COMPLETED';
  requestedAt: string;
  updatedAt: string;
}

const deletionLoading = ref(false);
const deletionRecord = ref<DataDeletionStatus | null>(null);
const deletionError = ref('');
let deletionLookupSeq = 0;

async function loadDeletionStatus() {
  const reqId = ++deletionLookupSeq;
  deletionRecord.value = null;
  deletionError.value = '';
  if (!isDataDeletion.value) {
    deletionLoading.value = false;
    return;
  }
  const code = typeof route.query.code === 'string' ? route.query.code.trim() : '';
  if (!code) {
    deletionLoading.value = false;
    return;
  }
  deletionLoading.value = true;
  try {
    const res = await apiRequest<{ data: DataDeletionStatus }>(
      `/api/v2/public/meta/data-deletion/${encodeURIComponent(code)}`
    );
    if (reqId !== deletionLookupSeq) return;
    deletionRecord.value = res.data;
  } catch (err) {
    if (reqId !== deletionLookupSeq) return;
    deletionError.value =
      err instanceof Error ? err.message : 'Unable to look up that data deletion confirmation code.';
  } finally {
    if (reqId === deletionLookupSeq) {
      deletionLoading.value = false;
    }
  }
}

function scrollToRouteSection() {
  if (route.path === '/terms') {
    nextTick(() => {
      document.getElementById('terms-of-service')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }
}

onMounted(() => {
  scrollToRouteSection();
  void loadDeletionStatus();
});
watch(
  () => [route.path, route.query.code],
  () => {
    scrollToRouteSection();
    void loadDeletionStatus();
  }
);
</script>

<style scoped>
.bm-legal-main {
  max-width: 1200px;
  margin-inline: auto;
  padding: clamp(50px, 7vw, 96px) clamp(18px, 3vw, 36px);
}

.bm-legal-main h1 {
  max-width: 17ch;
  margin-bottom: clamp(28px, 4vw, 56px);
  font-size: clamp(2.7rem, 6.3vw, 5.6rem);
  font-weight: 300;
  line-height: 1;
  letter-spacing: -0.05em;
}

.bm-legal-layout {
  display: grid;
  grid-template-columns: minmax(190px, 0.8fr) minmax(0, 3fr);
  align-items: start;
  gap: 18px;
}

.bm-legal-nav,
.bm-legal-document {
  min-width: 0;
  padding: clamp(18px, 2.7vw, 38px);
  border: 1px solid var(--bm-divider);
  border-radius: var(--radius-cards);
  background: var(--bm-elevated);
}

.bm-legal-nav {
  position: sticky;
  top: 88px;
  display: grid;
  padding: 16px;
}

.bm-legal-nav p {
  margin: 0 0 8px;
  color: var(--bm-text-muted);
  font-family: var(--font-data);
  font-size: 11px;
  letter-spacing: 0.035em;
  text-transform: uppercase;
}

.bm-legal-nav a {
  display: flex;
  align-items: center;
  min-height: 44px;
  border-top: 1px solid var(--bm-divider);
  font-size: 14px;
  text-underline-offset: 3px;
}

.bm-legal-document {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 24px;
}

.bm-legal-section {
  width: 100%;
  scroll-margin-top: 92px;
}

.bm-legal-section + .bm-legal-section {
  padding-top: 24px;
  border-top: 1px solid var(--bm-divider);
}

.bm-legal-section h2 {
  margin-bottom: 12px;
  font-size: clamp(1.5rem, 2.8vw, 2.1rem);
  font-weight: 300;
  letter-spacing: -0.025em;
}

.bm-legal-section p {
  max-width: 72ch;
  color: var(--bm-text-muted);
  line-height: 1.7;
  overflow-wrap: anywhere;
}

.bm-legal-section p + p,
.bm-legal-list + p {
  margin-top: 12px;
}

.bm-legal-list {
  max-width: 72ch;
  margin: 12px 0;
  padding-left: 20px;
  color: var(--bm-text-muted);
  line-height: 1.7;
  display: grid;
  gap: 8px;
}

.bm-legal-ext-link {
  color: var(--bm-text);
  text-decoration: underline;
  text-underline-offset: 3px;
}

.bm-legal-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 18px;
}

@media (max-width: 740px) {
  .bm-legal-layout {
    grid-template-columns: minmax(0, 1fr);
  }

  .bm-legal-nav {
    position: static;
  }
}
</style>
