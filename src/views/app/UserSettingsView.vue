<template>
  <AppShell class="bm-shell--editorial">
    <div class="bm-workspace-page bm-settings-page">
      <header class="bm-workspace-head">
        <div>
          <h1>User Settings, Billing & Security</h1>
          <p class="bm-page-sub">
            Manage operator profile, subscription checkout, REST API token, MCP scopes, and RFC 6238
            TOTP 2FA.
          </p>
        </div>
      </header>

      <BmTabs v-model="activeTab" :tabs="tabs" label="User settings tabs" />

      <p v-if="savedMsg" class="bm-saved-banner" role="status">{{ savedMsg }}</p>
      <p v-if="errMsg" class="bm-error-banner" role="alert">{{ errMsg }}</p>

      <!-- Tab 1: Account -->
      <section v-if="activeTab === 'account'" class="bm-card bm-settings-card bm-settings-card--profile">
        <h2>Account Profile</h2>
        <form class="bm-form-stack" @submit.prevent="saveProfile">
          <div>
            <label for="us-name" class="bm-label">Display name</label>
            <input id="us-name" v-model="nameInput" type="text" class="bm-input" required />
          </div>
          <div>
            <label for="us-email" class="bm-label">Email address</label>
            <input id="us-email" v-model="emailInput" type="email" class="bm-input" required />
          </div>
          <div>
            <label for="us-cur-pwd" class="bm-label">Current password (required to change email or password)</label>
            <input
              id="us-cur-pwd"
              v-model="currentPasswordInput"
              type="password"
              autocomplete="current-password"
              class="bm-input"
              placeholder="Required when updating email or password"
            />
          </div>
          <div>
            <label for="us-new-pwd" class="bm-label">New password (min 6 characters)</label>
            <input
              id="us-new-pwd"
              v-model="newPasswordInput"
              type="password"
              autocomplete="new-password"
              minlength="6"
              class="bm-input"
              placeholder="Enter new password"
            />
          </div>
          <div class="bm-meta-row">
            <span>User ID: <strong class="tabular-nums">{{ store.user?.userId }}</strong></span>
            <span>Status: <BmBadge tone="success">{{ store.user?.status }}</BmBadge></span>
            <span>
              Email:
              <BmBadge :tone="store.user?.emailVerified ? 'success' : 'warning'">
                {{ store.user?.emailVerified ? 'Verified' : 'Pending verification' }}
              </BmBadge>
            </span>
          </div>
          <div class="bm-token-actions">
            <BmButton type="submit" variant="primary" :loading="saving">Save account settings</BmButton>
            <BmButton
              v-if="store.user && !store.user.emailVerified"
              type="button"
              variant="secondary"
              :loading="resendingVerification"
              @click="resendVerificationEmail"
            >
              Resend verification email
            </BmButton>
          </div>
        </form>
      </section>

      <!-- Tab 2: Subscription Plan & Checkout -->
      <template v-else-if="activeTab === 'plan'">
        <section v-if="isUnlimitedUser" class="bm-card bm-trial-banner" role="status">
          <div>
            <strong>Unlimited Owner Account Active</strong>
            <p class="bm-trial-sub">
              All Voution features, brands, scheduled posts, PDF report exports, Reporting
              Studio, White Label branding, and Operator Backoffice are permanently unlocked without limits.
            </p>
          </div>
          <BmBadge tone="accent">Unlimited</BmBadge>
        </section>

        <section v-else-if="store.user?.trialActive" class="bm-card bm-trial-banner" role="status">
          <div>
            <strong>14-Day Growth Free Trial Active ({{ store.user.trialDaysRemaining ?? 14 }} day(s) remaining)</strong>
            <p class="bm-trial-sub">
              Full Growth access (up to 8 brands, unlimited scheduled posts, Paid Ads ROAS, PDF reports, and Remote MCP)
              runs until <span class="tabular-nums">{{ store.user.trialEndsAt?.slice(0, 16).replace('T', ' ') }}</span> UTC.
              Subscribe below anytime to keep paid access active without interruption.
            </p>
          </div>
          <BmBadge tone="accent">Free Trial</BmBadge>
        </section>

        <section class="bm-card bm-checkout-bar">
          <div class="bm-checkout-controls">
            <div>
              <label for="pay-provider" class="bm-label">Payment gateway</label>
              <select id="pay-provider" v-model="paymentProvider" class="bm-select">
                <option value="midtrans">Midtrans Snap (IDR - QRIS, VA, Card)</option>
                <option value="stripe">Stripe Checkout (USD - International Card)</option>
              </select>
            </div>
            <div>
              <label for="pay-coupon" class="bm-label">Discount coupon (optional)</label>
              <input
                id="pay-coupon"
                v-model="couponCode"
                type="text"
                class="bm-input"
                placeholder="e.g. LAUNCH20"
              />
            </div>
          </div>
        </section>

        <section class="bm-plan-grid">
          <article
            v-for="p in plans"
            :key="p.id"
            class="bm-card bm-plan-card"
            :class="{ 'bm-plan-card--current': store.user?.plan === p.id }"
          >
            <div class="bm-plan-card__head">
              <h2>{{ p.label }}</h2>
              <BmBadge v-if="store.user?.plan === p.id && store.user?.trialActive" tone="warning">
                14-day trial
              </BmBadge>
              <BmBadge v-else-if="store.user?.plan === p.id" tone="accent">Active plan</BmBadge>
            </div>
            <p class="bm-plan-price">{{ p.price }}</p>
            <p class="bm-plan-desc">{{ p.desc }}</p>
            <p v-if="planCheckoutAction(p.id, store.user) === 'renew'" class="bm-plan-desc">
              Access through {{ store.user?.validUntil?.slice(0, 16).replace('T', ' ') }} UTC
            </p>
            <BmButton
              :variant="planCheckoutAction(p.id, store.user) === 'current' ? 'secondary' : 'primary'"
              :disabled="planCheckoutAction(p.id, store.user) === 'current' || saving"
              @click="startCheckout(p.id)"
            >
              {{ checkoutLabel(p.id, p.label) }}
            </BmButton>
          </article>
        </section>

        <section v-if="paymentOrders.length > 0" class="bm-card bm-settings-card bm-wide-card">
          <h2>Billing Orders</h2>
          <div class="bm-table-scroll">
            <table class="bm-table">
              <thead>
                <tr>
                  <th>Order ID</th>
                  <th>Plan</th>
                  <th>Gateway</th>
                  <th>Amount (IDR / USD)</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="ord in paymentOrders" :key="ord.orderId">
                  <td><code>{{ ord.orderId }}</code></td>
                  <td>{{ ord.plan }}</td>
                  <td>{{ ord.provider }}</td>
                  <td class="tabular-nums">Rp {{ ord.amountIdr.toLocaleString() }} (${{ ord.amountUsd }})</td>
                  <td>
                    <BmBadge :tone="ord.status === 'PAID' ? 'success' : 'warning'">{{ ord.status }}</BmBadge>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>
      </template>

      <!-- Tab 3: REST API Token, MCP OAuth & RFC 6238 TOTP 2FA -->
      <section v-else-if="activeTab === 'api'" class="bm-api-stack">
        <article class="bm-card bm-settings-card bm-wide-card">
          <h2>REST API Access Token</h2>
          <p class="bm-page-sub">
            Pass this token in <code>Authorization: Bearer &lt;token&gt;</code> or <code>X-Mc-Auth</code> for AI Agents (MCP), automated scripts, and Looker Studio. Tokens are stored hashed (SHA-256) and shown strictly once upon generation or rotation.
          </p>
          <div class="bm-token-box">
            <code v-if="apiToken">{{ showLiveToken ? apiToken : maskedApiToken }}</code>
            <code v-else-if="hasApiToken">{{ apiTokenPrefix || 'bm_live_••••••••' }} (stored hashed; rotate to issue a new visible key)</code>
            <code v-else>No static API token issued yet. Verify your email and generate one below.</code>
          </div>
          <p v-if="apiToken" class="bm-page-sub">
            Copy this token now. Once you leave or reload this page, only its masked prefix is shown.
          </p>
          <p v-if="hasApiToken" class="bm-page-sub">
            <span v-if="apiTokenCreatedAt">Created {{ formatAuditTime(apiTokenCreatedAt) }}</span>
            <span v-if="apiTokenLastUsedAt"> · Last used {{ formatAuditTime(apiTokenLastUsedAt) }}</span>
            <span v-if="apiTokenExpiresAt"> · Expires {{ formatAuditTime(apiTokenExpiresAt) }}</span>
          </p>
          <div class="bm-token-actions">
            <BmButton v-if="apiToken" variant="secondary" size="sm" @click="showLiveToken = !showLiveToken">
              {{ showLiveToken ? 'Mask token' : 'Reveal token' }}
            </BmButton>
            <BmButton v-if="apiToken" variant="secondary" size="sm" @click="copyText(apiToken, 'token')">
              {{ copiedKey === 'token' ? 'Copied token' : 'Copy token' }}
            </BmButton>
            <BmButton variant="danger" size="sm" @click="openRegenModal">
              {{ hasApiToken ? 'Regenerate token' : 'Generate token' }}
            </BmButton>
          </div>
        </article>

        <article class="bm-card bm-settings-card bm-wide-card">
          <div class="bm-card-head-row">
            <div>
              <h2>Connect AI Agent (MCP &amp; OpenAPI 3.1)</h2>
              <p class="bm-page-sub">
                Connect Antigravity, Claude, Cursor, Windsurf, ChatGPT Custom GPT Actions, or n8n to your live workspace. High-impact external writes always require signed-in human approval in My Tasks.
              </p>
            </div>
            <label for="mcp-include-token" class="bm-check-inline bm-check-compact">
              <input id="mcp-include-token" v-model="includeLiveTokenInSnippet" type="checkbox" />
              <span>Insert live token in snippet</span>
            </label>
          </div>

          <div class="bm-endpoint-grid">
            <div class="bm-token-box">
              <div class="bm-endpoint-label">Remote MCP Endpoint (Streamable HTTP)</div>
              <div class="bm-endpoint-row">
                <code>{{ mcpEndpointUrl }}</code>
                <BmButton variant="secondary" size="sm" @click="copyText(mcpEndpointUrl, 'mcp-url')">
                  {{ copiedKey === 'mcp-url' ? 'Copied' : 'Copy' }}
                </BmButton>
              </div>
            </div>
            <div class="bm-token-box">
              <div class="bm-endpoint-label">OpenAPI 3.1 Schema (ChatGPT Actions / n8n)</div>
              <div class="bm-endpoint-row">
                <code>{{ openApiUrl }}</code>
                <BmButton variant="secondary" size="sm" @click="copyText(openApiUrl, 'openapi-url')">
                  {{ copiedKey === 'openapi-url' ? 'Copied' : 'Copy' }}
                </BmButton>
              </div>
            </div>
            <div class="bm-token-box">
              <div class="bm-endpoint-label">OAuth 2.1 Discovery (1-Click Claude / ChatGPT MCP)</div>
              <div class="bm-endpoint-row">
                <code>{{ oauthDiscoveryUrl }}</code>
                <BmButton variant="secondary" size="sm" @click="copyText(oauthDiscoveryUrl, 'oauth-url')">
                  {{ copiedKey === 'oauth-url' ? 'Copied' : 'Copy' }}
                </BmButton>
              </div>
            </div>
          </div>

          <BmTabs v-model="snippetTab" :tabs="snippetTabs" label="AI Agent config snippets" />
          <pre class="bm-code-block"><code>{{ activeConfigSnippet }}</code></pre>
          <div class="bm-token-actions">
            <BmButton variant="primary" size="sm" @click="copyText(activeConfigSnippet, 'snippet')">
              {{ copiedKey === 'snippet' ? 'Copied config' : 'Copy config snippet' }}
            </BmButton>
          </div>
        </article>

        <article class="bm-card bm-settings-card bm-wide-card">
          <div class="bm-card-head-row">
            <div>
              <h2>Connected AI Apps (OAuth 2.1 PKCE)</h2>
              <p class="bm-page-sub">
                External MCP connectors authorized via OAuth 2.1 + PKCE (S256). Effective permissions are the intersection of each app's granted scopes and your account MCP scopes below.
              </p>
            </div>
            <BmButton variant="secondary" size="sm" :disabled="loadingGrants" @click="loadOAuthGrants">
              {{ loadingGrants ? 'Refreshing...' : 'Refresh apps' }}
            </BmButton>
          </div>
          <p v-if="oauthGrants.length === 0" class="bm-page-sub">
            No OAuth 2.1 AI apps connected yet. Paste <code>{{ mcpEndpointUrl }}</code> into Claude Connectors, ChatGPT Custom MCP, or Cursor to authorize in 1 click.
          </p>
          <div v-else class="bm-scope-list">
            <div v-for="g in oauthGrants" :key="g.id" class="bm-oauth-grant-row">
              <div class="bm-scope-item__body">
                <span class="bm-scope-item__title">
                  <strong>{{ g.clientName }}</strong>
                  <BmBadge :tone="g.active ? 'success' : 'warning'">
                    {{ g.active ? 'Active' : 'Revoked' }}
                  </BmBadge>
                  <BmBadge tone="neutral">
                    {{ g.allowedBrandIds?.length ? `${g.allowedBrandIds.length} brand(s)` : 'All accessible brands' }}
                  </BmBadge>
                </span>
                <small>
                  Scopes: <code>{{ g.scopes.join(', ') }}</code> · Connected {{ formatAuditTime(g.createdAt) }}
                  <span v-if="g.lastUsedAt"> · Refreshed {{ formatAuditTime(g.lastUsedAt) }}</span>
                  <span v-if="g.revokeReason"> · {{ g.revokeReason }}</span>
                </small>
              </div>
              <BmButton
                v-if="g.active"
                variant="secondary"
                size="sm"
                :disabled="revokingGrantId === g.id"
                @click="revokeOAuthGrant(g.id)"
              >
                {{ revokingGrantId === g.id ? 'Revoking...' : 'Revoke' }}
              </BmButton>
            </div>
          </div>
        </article>

        <article class="bm-card bm-settings-card bm-wide-card">
          <div class="bm-card-head-row">
            <div>
              <h2>AI Agent MCP Scopes</h2>
              <p class="bm-page-sub">
                Control exactly what connected AI Agents can read, draft, or queue for human review. Scopes can only be edited from a signed-in browser session.
              </p>
            </div>
            <BmButton variant="primary" size="sm" :disabled="savingScopes" @click="saveMcpScopes">
              {{ savingScopes ? 'Saving...' : 'Save MCP scopes' }}
            </BmButton>
          </div>

          <div v-for="grp in groupedScopeCatalog" :key="grp.key" class="bm-scope-group">
            <div class="bm-scope-group__head">
              <h3>{{ grp.title }}</h3>
              <BmBadge :tone="grp.badgeTone">{{ grp.badge }}</BmBadge>
            </div>
            <p class="bm-page-sub">{{ grp.hint }}</p>
            <div class="bm-scope-list">
              <label v-for="sc in grp.items" :key="sc.id" :for="`scope-${sc.id}`" class="bm-scope-item">
                <input
                  :id="`scope-${sc.id}`"
                  type="checkbox"
                  :checked="approvedScopes.includes(sc.id)"
                  @change="toggleScope(sc.id, ($event.target as HTMLInputElement).checked)"
                />
                <span class="bm-scope-item__body">
                  <span class="bm-scope-item__title">
                    <strong>{{ sc.label }}</strong>
                    <code>{{ sc.id }}</code>
                  </span>
                  <small>{{ sc.description }}</small>
                </span>
              </label>
            </div>
          </div>
        </article>

        <article class="bm-card bm-settings-card bm-wide-card">
          <div class="bm-card-head-row">
            <div>
              <h2>Recent AI Agent Activity</h2>
              <p class="bm-page-sub">
                Last 50 MCP tool calls recorded on this account, including denied scope or revision checks.
              </p>
            </div>
            <BmButton variant="secondary" size="sm" :disabled="loadingAudit" @click="loadMcpAudit">
              {{ loadingAudit ? 'Refreshing...' : 'Refresh log' }}
            </BmButton>
          </div>
          <p v-if="mcpAuditLog.length === 0" class="bm-page-sub">
            No AI Agent tool invocations recorded yet.
          </p>
          <div v-else class="bm-table-scroll">
            <table class="bm-table">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Tool</th>
                  <th>Status</th>
                  <th>Brand</th>
                  <th>Detail</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="row in mcpAuditLog" :key="row.id">
                  <td class="tabular-nums">{{ formatAuditTime(row.at) }}</td>
                  <td><code>{{ row.tool }}</code></td>
                  <td>
                    <BmBadge :tone="row.status === 'ok' ? 'success' : row.status === 'denied' ? 'warning' : 'danger'">
                      {{ row.status }}
                    </BmBadge>
                  </td>
                  <td class="tabular-nums">{{ row.blogId ?? '-' }}</td>
                  <td>{{ row.detail }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </article>

        <article class="bm-card bm-settings-card bm-wide-card">
          <h2>Two-Factor Authentication (RFC 6238 TOTP)</h2>
          <div class="bm-meta-row">
            <BmBadge :tone="totpEnabled ? 'success' : 'warning'">
              2FA {{ totpEnabled ? 'Enabled' : 'Disabled' }}
            </BmBadge>
            <BmButton v-if="totpEnabled" variant="secondary" size="sm" @click="openDisableTotpModal">
              Disable 2FA
            </BmButton>
            <BmButton v-else variant="primary" size="sm" @click="beginTotpSetup">
              Configure authenticator app
            </BmButton>
          </div>

          <form v-if="totpSetupSecret && !totpEnabled" class="bm-totp-setup" @submit.prevent="confirmTotpEnable">
            <p class="bm-page-sub">
              Add this Base32 key to Google Authenticator, Authy, or 1Password, then enter the
              6-digit code below:
            </p>
            <div class="bm-token-box">
              <strong>Secret:</strong> <code>{{ totpSetupSecret }}</code>
            </div>
            <div class="bm-token-box">
              <small><code>{{ totpSetupUri }}</code></small>
            </div>
            <div>
              <label for="totp-verify" class="bm-label">6-digit code from authenticator</label>
              <input
                id="totp-verify"
                v-model="totpVerifyCode"
                type="text"
                inputmode="numeric"
                pattern="[0-9]{6}"
                maxlength="6"
                class="bm-input tabular-nums"
                placeholder="000000"
                required
              />
            </div>
            <div>
              <BmButton type="submit" variant="primary" size="sm">Verify &amp; enable 2FA</BmButton>
            </div>
          </form>
        </article>
      </section>

      <!-- Tab 4: Notifications -->
      <div v-else class="bm-notif-stack">
        <section class="bm-card bm-settings-card">
          <h2>Account Alert Preferences</h2>
          <label for="n-digest" class="bm-check-inline">
            <input id="n-digest" v-model="notifPrefs.weeklyDigest" type="checkbox" />
            <span>Receive weekly channel summary email</span>
          </label>
          <label for="n-fail" class="bm-check-inline">
            <input id="n-fail" v-model="notifPrefs.publishFailure" type="checkbox" />
            <span>Notify immediately when a scheduled post fails</span>
          </label>
          <div>
            <BmButton variant="primary" size="sm" :loading="saving" @click="saveNotificationPrefs">
              Save account preferences
            </BmButton>
          </div>
        </section>

        <section v-if="store.activeBlogId" class="bm-card bm-settings-card" aria-labelledby="brand-alerts-heading">
          <div class="bm-brand-alerts-head">
            <div>
              <h2 id="brand-alerts-heading">Proactive Brand Alerts</h2>
              <p class="bm-page-sub">
                Automatic alerts for <strong>{{ store.activeBrand?.name || 'active brand' }}</strong> after background or manual sync.
              </p>
            </div>
            <label for="ba-enabled" class="bm-check-inline">
              <input id="ba-enabled" v-model="brandAlertCfg.enabled" type="checkbox" />
              <span>Enabled</span>
            </label>
          </div>

          <div class="bm-brand-alerts-grid" :class="{ 'bm-brand-alerts-grid--muted': !brandAlertCfg.enabled }">
            <div class="bm-alert-rule">
              <label for="ba-viral" class="bm-check-inline">
                <input id="ba-viral" v-model="brandAlertCfg.viralBreakout" type="checkbox" :disabled="!brandAlertCfg.enabled" />
                <span><strong>Viral / breakout post alert</strong> (last 72h post beats channel median)</span>
              </label>
              <label class="bm-inline-select">
                <span>Threshold</span>
                <select v-model.number="brandAlertCfg.viralMultiplier" class="bm-select" :disabled="!brandAlertCfg.enabled || !brandAlertCfg.viralBreakout">
                  <option :value="2">2.0x median</option>
                  <option :value="2.5">2.5x median</option>
                  <option :value="3">3.0x median</option>
                  <option :value="4">4.0x median</option>
                </select>
              </label>
            </div>

            <label for="ba-drop" class="bm-check-inline">
              <input id="ba-drop" v-model="brandAlertCfg.reachDrop" type="checkbox" :disabled="!brandAlertCfg.enabled" />
              <span><strong>Sharp reach drop</strong> (3-day average drops 50%+ vs prior week)</span>
            </label>

            <label for="ba-health" class="bm-check-inline">
              <input id="ba-health" v-model="brandAlertCfg.syncHealth" type="checkbox" :disabled="!brandAlertCfg.enabled" />
              <span><strong>OAuth &amp; sync health</strong> (token expiring within 72h or unverified channel)</span>
            </label>

            <div class="bm-alert-rule">
              <span class="bm-label">Posting streak gap reminder</span>
              <select v-model="postingGapSelection" class="bm-select" :disabled="!brandAlertCfg.enabled">
                <option value="off">Off</option>
                <option value="3">After 3 days without a post</option>
                <option value="5">After 5 days without a post</option>
                <option value="7">After 7 days without a post</option>
                <option value="14">After 14 days without a post</option>
              </select>
            </div>

            <hr class="bm-alert-divider" />

            <label for="ba-email" class="bm-check-inline">
              <input id="ba-email" v-model="brandAlertCfg.emailEnabled" type="checkbox" :disabled="!brandAlertCfg.enabled" />
              <span>Also send proactive alerts by email ({{ store.user?.email }})</span>
            </label>

            <div>
              <label for="ba-webhook" class="bm-label">Webhook URL (optional, public HTTPS only)</label>
              <input
                id="ba-webhook"
                v-model="brandAlertWebhook"
                type="url"
                class="bm-input"
                placeholder="https://hooks.slack.com/services/... or Discord/Telegram/WA bridge"
                :disabled="!brandAlertCfg.enabled"
              />
              <p class="bm-field-hint">
                Receives JSON with <code>text</code>, <code>content</code>, and structured <code>alerts</code> array.
              </p>
            </div>
          </div>

          <div class="bm-alert-actions">
            <BmButton variant="primary" size="sm" :loading="savingBrandAlerts" @click="saveBrandAlerts">
              Save brand alerts
            </BmButton>
            <BmButton variant="secondary" size="sm" :loading="testingBrandAlerts" @click="sendTestBrandAlert">
              Send test alert
            </BmButton>
          </div>
        </section>
      </div>

      <BmModal :open="disableTotpOpen" title="Confirm disable 2FA" @close="disableTotpOpen = false">
        <form class="bm-form-stack" @submit.prevent="confirmDisableTotp">
          <p class="bm-page-sub">
            Enter your current 6-digit authenticator code to disable two-factor authentication.
          </p>
          <div>
            <label for="disable-totp-code" class="bm-label">6-digit authenticator code</label>
            <input
              id="disable-totp-code"
              v-model="disableTotpCode"
              type="text"
              inputmode="numeric"
              pattern="[0-9]{6}"
              maxlength="6"
              class="bm-input tabular-nums"
              placeholder="000000"
              required
            />
          </div>
          <div class="bm-modal-actions">
            <BmButton variant="secondary" @click="disableTotpOpen = false">Cancel</BmButton>
            <BmButton type="submit" variant="danger" :loading="saving">Disable 2FA</BmButton>
          </div>
        </form>
      </BmModal>

      <BmModal :open="regenOpen" :title="hasApiToken ? 'Regenerate API token' : 'Generate API token'" @close="regenOpen = false">
        <form class="bm-form-stack" @submit.prevent="confirmRegen">
          <p class="bm-page-sub">
            Any existing token will be invalidated immediately. Confirm with your
            {{ totpEnabled ? '6-digit authenticator code' : 'current account password' }} and type
            <strong>REGENERATE</strong> in uppercase.
          </p>
          <div v-if="totpEnabled">
            <label for="regen-totp" class="bm-label">6-digit authenticator code</label>
            <input
              id="regen-totp"
              v-model="regenTotpCode"
              type="text"
              inputmode="numeric"
              pattern="[0-9]{6}"
              maxlength="6"
              class="bm-input tabular-nums"
              placeholder="000000"
              required
            />
          </div>
          <div v-else>
            <label for="regen-pwd" class="bm-label">Current account password</label>
            <input
              id="regen-pwd"
              v-model="regenPassword"
              type="password"
              autocomplete="current-password"
              class="bm-input"
              placeholder="Current password"
              required
            />
          </div>
          <div>
            <label for="regen-word" class="bm-label">Confirmation word</label>
            <input id="regen-word" v-model="regenWord" type="text" class="bm-input" placeholder="REGENERATE" required />
          </div>
          <div class="bm-modal-actions">
            <BmButton variant="secondary" :disabled="regeneratingToken" @click="regenOpen = false">Cancel</BmButton>
            <BmButton type="submit" variant="danger" :loading="regeneratingToken" :disabled="regeneratingToken">
              Confirm regeneration
            </BmButton>
          </div>
        </form>
      </BmModal>
    </div>
  </AppShell>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import AppShell from '@/components/layout/AppShell.vue';
import BmBadge from '@/components/common/designSystem/atoms/BmBadge.vue';
import BmButton from '@/components/common/designSystem/atoms/BmButton.vue';
import BmModal from '@/components/common/designSystem/atoms/BmModal.vue';
import BmTabs from '@/components/common/designSystem/atoms/BmTabs.vue';
import { useAppStore } from '@/stores/appStore';
import { apiRequest } from '@/services/api';
import { planCheckoutAction } from '@/utils/planCheckout';
import type { McpAuditEntry, McpOAuthGrantSummary, McpScopeDefinition, UserStatus } from '@/types/api';

const route = useRoute();
const router = useRouter();
const store = useAppStore();

const tabs = [
  { id: 'account', label: 'Account Details' },
  { id: 'plan', label: 'Subscription & Plan' },
  { id: 'api', label: 'API, MCP & 2FA' },
  { id: 'notifications', label: 'Notifications' }
];

function tabFromPath(path: string): string {
  if (path.includes('plan')) return 'plan';
  if (path.includes('api') || path.includes('access')) return 'api';
  if (path.includes('notifications')) return 'notifications';
  return 'account';
}

const activeTab = ref(tabFromPath(route.path));
const nameInput = ref('');
const emailInput = ref('');
const currentPasswordInput = ref('');
const newPasswordInput = ref('');
const saving = ref(false);
const savedMsg = ref('');
const errMsg = ref('');

const isUnlimitedUser = computed(
  () => store.user?.role === 'ADMIN' || (store.user?.brandLimit ?? 0) >= 999999
);

const paymentProvider = ref<'midtrans' | 'stripe'>('midtrans');
const couponCode = ref('');
interface OrderRow {
  orderId: string;
  plan: string;
  provider: string;
  amountIdr: number;
  amountUsd: number;
  status: string;
}
const paymentOrders = ref<OrderRow[]>([]);

const apiToken = ref('');
const revealedTokenCreatedAt = ref<string | null>(null);
const revealedTokenPrefix = ref<string | null>(null);
let apiTabDepartureEpoch = 0;
let tokenIssuanceEpoch = 0;
let totpEpoch = 0;
const hasApiToken = ref(false);
const apiTokenPrefix = ref<string | null>(null);
const apiTokenCreatedAt = ref<string | null>(null);
const apiTokenLastUsedAt = ref<string | null>(null);
const apiTokenExpiresAt = ref<string | null>(null);
const showLiveToken = ref(false);
const includeLiveTokenInSnippet = ref(false);
const copiedKey = ref('');
const snippetTab = ref('antigravity');
const snippetTabs = [
  { id: 'antigravity', label: 'Antigravity / Cursor' },
  { id: 'claude', label: 'Claude Code / Desktop' },
  { id: 'chatgpt', label: 'ChatGPT Actions / cURL' }
];
const totpEnabled = ref(false);
const totpSetupSecret = ref('');
const totpSetupUri = ref('');
const totpVerifyCode = ref('');
const approvedScopes = ref<string[]>([]);
const scopeCatalog = ref<McpScopeDefinition[]>([]);
const savingScopes = ref(false);
const mcpAuditLog = ref<McpAuditEntry[]>([]);
const loadingAudit = ref(false);
const oauthGrants = ref<McpOAuthGrantSummary[]>([]);
const loadingGrants = ref(false);
const revokingGrantId = ref<string | null>(null);

const publicOrigin = computed(() => {
  if (typeof window !== 'undefined' && window.location.origin.startsWith('https://')) {
    return window.location.origin;
  }
  return 'https://voution.com';
});
const mcpEndpointUrl = computed(() => `${publicOrigin.value}/mcp`);
const openApiUrl = computed(() => `${publicOrigin.value}/api/v2/openapi.json`);
const oauthDiscoveryUrl = computed(() => `${publicOrigin.value}/.well-known/oauth-protected-resource`);
const maskedApiToken = computed(() => {
  const t = apiToken.value || '';
  if (t.length <= 12) return '••••••••••••';
  return `${t.slice(0, 10)}••••••••${t.slice(-4)}`;
});
const snippetTokenValue = computed(() =>
  includeLiveTokenInSnippet.value && apiToken.value ? apiToken.value : 'YOUR_VOUTION_API_TOKEN'
);
const activeConfigSnippet = computed(() => {
  const tok = snippetTokenValue.value;
  if (snippetTab.value === 'antigravity') {
    return JSON.stringify(
      {
        mcpServers: {
          voution: {
            serverUrl: mcpEndpointUrl.value,
            headers: {
              Authorization: `Bearer ${tok}`
            }
          }
        }
      },
      null,
      2
    );
  }
  if (snippetTab.value === 'claude') {
    return JSON.stringify(
      {
        mcpServers: {
          voution: {
            type: 'http',
            url: mcpEndpointUrl.value,
            headers: {
              Authorization: `Bearer ${tok}`
            }
          }
        }
      },
      null,
      2
    );
  }
  return `# ChatGPT Custom GPT Action: Import OpenAPI schema URL:\n# ${openApiUrl.value}\n# Authentication: API Key -> Bearer -> ${tok}\n\ncurl -sS -X POST "${mcpEndpointUrl.value}" \\\n  -H "Content-Type: application/json" \\\n  -H "Authorization: Bearer ${tok}" \\\n  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'`;
});
const groupedScopeCatalog = computed(() => {
  const all = scopeCatalog.value;
  return [
    {
      key: 'read',
      title: 'Read Scopes',
      badge: 'Read-only',
      badgeTone: 'neutral' as const,
      hint: 'Allow AI Agents to inspect verified analytics, Command Center pace, pillars, inbox, ads, and reports.',
      items: all.filter((s) => s.group === 'read')
    },
    {
      key: 'safe_write',
      title: 'Safe Write Scopes',
      badge: 'No live publish',
      badgeTone: 'accent' as const,
      hint: 'Allow drafting/scheduling posts (respecting monthly quota), setting goals/pillars, syncing metrics, and configuring alerts.',
      items: all.filter((s) => s.group === 'safe_write')
    },
    {
      key: 'approval_write',
      title: 'Approval-Gated Full Write Scopes',
      badge: 'Human review required',
      badgeTone: 'warning' as const,
      hint: 'Opt-in only. Agents can queue live PUBLISHED posts, Inbox replies, or Meta Ad edits, and execute them ONLY after you approve the exact SHA-256 snapshot in My Tasks via browser login.',
      items: all.filter((s) => s.group === 'approval_write')
    }
  ].filter((g) => g.items.length > 0);
});
const regenOpen = ref(false);
const regeneratingToken = ref(false);
const regenWord = ref('');
const regenPassword = ref('');
const regenTotpCode = ref('');
const disableTotpOpen = ref(false);
const disableTotpCode = ref('');
const notifPrefs = ref({ weeklyDigest: true, publishFailure: true });
const savingBrandAlerts = ref(false);
const testingBrandAlerts = ref(false);
const resendingVerification = ref(false);
const brandAlertCfg = ref({
  enabled: true,
  viralBreakout: true,
  viralMultiplier: 2.5,
  reachDrop: true,
  syncHealth: true,
  postingGapDays: 7 as number | null,
  emailEnabled: false,
  webhookUrl: null as string | null
});
const brandAlertWebhook = ref('');
const postingGapSelection = ref('7');

const plans = [
  { id: 'FREE', label: 'Free', price: '$0 (Rp 0) / mo', desc: '1 brand, 20 monthly posts, 30-day core analytics.' },
  { id: 'STARTER', label: 'Creator', price: '$5 (Rp 49k) / mo', desc: '2 brands, unlimited posts, 90-day analytics + Stories archive, Remote MCP + 6-gate approval, DM Automation.' },
  { id: 'ADVANCED', label: 'Growth', price: '$19 (Rp 199k) / mo', desc: '8 brands, Paid Ads ROAS, 3D web tracker, PDF & Studio reports, Pillars & Mirror, 5 team seats.' },
  {
    id: 'ENTERPRISE_CUSTOM',
    label: 'Agency',
    price: '$59 (Rp 649k) / mo',
    desc: '30 brands, White Label branding, custom email relay, unlimited seats, and API priority.'
  }
] as const;

function checkoutLabel(planId: UserStatus['plan'], label: string): string {
  const action = planCheckoutAction(planId, store.user);
  if (action === 'current') return 'Current tier';
  if (action === 'switch-to-free') return 'Switch to Free';
  if (action === 'subscribe') return `Subscribe to ${label}`;
  if (action === 'renew') return `Renew ${label}`;
  return `Checkout ${label}`;
}

async function syncInputs(): Promise<void> {
  nameInput.value = store.user?.name || '';
  emailInput.value = store.user?.email || '';
  if (store.user?.notificationPrefs) {
    notifPrefs.value = {
      weeklyDigest: store.user.notificationPrefs.weeklyDigest,
      publishFailure: store.user.notificationPrefs.publishFailure
    };
  }
  const syncIssuanceEpoch = tokenIssuanceEpoch;
  const syncDepartureEpoch = apiTabDepartureEpoch;
  const syncTotpEpoch = totpEpoch;
  const [tokRes, ordRes, auditRes] = await Promise.all([
    apiRequest<{
      data: {
        token: string | null;
        hasToken?: boolean;
        tokenPrefix?: string | null;
        createdAt?: string | null;
        lastUsedAt?: string | null;
        expiresAt?: string | null;
        totpEnabled: boolean;
        approvedMcpScopes: string[];
        scopeCatalog?: McpScopeDefinition[];
      };
    }>('/api/v2/settings/users/tokens/current'),
    apiRequest<{ data: OrderRow[] }>('/api/v2/billing/orders').catch(() => ({ data: [] })),
    apiRequest<{ data: McpAuditEntry[] }>('/api/v2/settings/users/mcp-audit').catch(() => ({ data: [] }))
  ]);
  if (syncIssuanceEpoch === tokenIssuanceEpoch) {
    const nextHasToken = Boolean(tokRes.data.hasToken ?? tokRes.data.token);
    const nextPrefix = tokRes.data.tokenPrefix ?? null;
    const nextCreatedAt = tokRes.data.createdAt ?? null;
    if (tokRes.data.token) {
      if (syncDepartureEpoch === apiTabDepartureEpoch && activeTab.value === 'api') {
        apiToken.value = tokRes.data.token;
        revealedTokenCreatedAt.value = nextCreatedAt;
        revealedTokenPrefix.value = nextPrefix;
      }
    } else if (
      !nextHasToken ||
      (apiToken.value &&
        (revealedTokenCreatedAt.value !== nextCreatedAt || revealedTokenPrefix.value !== nextPrefix))
    ) {
      // Discard one-time revealed plaintext whenever no token exists or the server reports a different issuance.
      apiToken.value = '';
      revealedTokenCreatedAt.value = null;
      revealedTokenPrefix.value = null;
      showLiveToken.value = false;
      includeLiveTokenInSnippet.value = false;
    }
    hasApiToken.value = nextHasToken;
    apiTokenPrefix.value = nextPrefix;
    apiTokenCreatedAt.value = nextCreatedAt;
    apiTokenLastUsedAt.value = tokRes.data.lastUsedAt ?? null;
    apiTokenExpiresAt.value = tokRes.data.expiresAt ?? null;
  }
  if (syncTotpEpoch === totpEpoch) {
    totpEnabled.value = tokRes.data.totpEnabled;
  }
  approvedScopes.value = [...tokRes.data.approvedMcpScopes];
  if (Array.isArray(tokRes.data.scopeCatalog)) {
    scopeCatalog.value = tokRes.data.scopeCatalog;
  }
  mcpAuditLog.value = auditRes.data;
  paymentOrders.value = ordRes.data;
}

function toggleScope(scopeId: string, enabled: boolean): void {
  const next = new Set(approvedScopes.value);
  if (enabled) next.add(scopeId);
  else next.delete(scopeId);
  approvedScopes.value = Array.from(next);
}

async function saveMcpScopes(): Promise<void> {
  savingScopes.value = true;
  errMsg.value = '';
  savedMsg.value = '';
  try {
    const res = await apiRequest<{
      data: { approvedMcpScopes: string[]; scopeCatalog?: McpScopeDefinition[] };
    }>('/api/v2/settings/users/mcp-scopes', {
      method: 'PUT',
      body: JSON.stringify({ scopes: approvedScopes.value })
    });
    approvedScopes.value = [...res.data.approvedMcpScopes];
    if (Array.isArray(res.data.scopeCatalog)) {
      scopeCatalog.value = res.data.scopeCatalog;
    }
    savedMsg.value = 'AI Agent MCP scopes saved.';
  } catch (err) {
    errMsg.value = err instanceof Error ? err.message : 'Unable to save MCP scopes.';
  } finally {
    savingScopes.value = false;
  }
}

async function loadMcpAudit(): Promise<void> {
  loadingAudit.value = true;
  try {
    const res = await apiRequest<{ data: McpAuditEntry[] }>('/api/v2/settings/users/mcp-audit');
    mcpAuditLog.value = res.data;
  } catch (err) {
    errMsg.value = err instanceof Error ? err.message : 'Unable to refresh AI Agent activity log.';
  } finally {
    loadingAudit.value = false;
  }
}

async function loadOAuthGrants(): Promise<void> {
  loadingGrants.value = true;
  try {
    const res = await apiRequest<{ data: McpOAuthGrantSummary[] }>('/api/v2/mcp/oauth/grants');
    oauthGrants.value = res.data || [];
  } catch {
    // Non-blocking on initial mount
  } finally {
    loadingGrants.value = false;
  }
}

async function revokeOAuthGrant(id: string): Promise<void> {
  revokingGrantId.value = id;
  errMsg.value = '';
  savedMsg.value = '';
  try {
    await apiRequest(`/api/v2/mcp/oauth/grants/${encodeURIComponent(id)}`, { method: 'DELETE' });
    savedMsg.value = 'OAuth 2.1 AI app connection revoked immediately.';
    await loadOAuthGrants();
  } catch (err) {
    errMsg.value = err instanceof Error ? err.message : 'Unable to revoke OAuth 2.1 connection.';
  } finally {
    revokingGrantId.value = null;
  }
}

async function copyText(value: string, key: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(value);
    copiedKey.value = key;
    window.setTimeout(() => {
      if (copiedKey.value === key) copiedKey.value = '';
    }, 1800);
  } catch {
    errMsg.value = 'Clipboard access denied by browser. Select and copy manually.';
  }
}

function formatAuditTime(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleString(undefined, {
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  });
}

async function saveProfile(): Promise<void> {
  saving.value = true;
  savedMsg.value = '';
  errMsg.value = '';
  try {
    const emailChanged =
      emailInput.value.trim().toLowerCase() !== (store.user?.email || '').trim().toLowerCase();
    const payload: Record<string, string> = {
      name: nameInput.value,
      email: emailInput.value
    };
    if (emailChanged || newPasswordInput.value) {
      payload.currentPassword = currentPasswordInput.value;
    }
    if (newPasswordInput.value) {
      payload.newPassword = newPasswordInput.value;
    }
    const res = await apiRequest<{ emailVerificationRequired?: boolean }>('/api/v2/settings/users/profile', {
      method: 'PATCH',
      body: JSON.stringify(payload)
    });
    currentPasswordInput.value = '';
    newPasswordInput.value = '';
    await store.bootstrap();
    savedMsg.value = res.emailVerificationRequired
      ? 'Email updated. Please verify your new email address via the link sent to your inbox.'
      : payload.newPassword
        ? 'Account profile and password updated.'
        : 'Account profile updated.';
  } catch (err) {
    errMsg.value = err instanceof Error ? err.message : 'Unable to update profile.';
  } finally {
    saving.value = false;
  }
}

async function resendVerificationEmail(): Promise<void> {
  resendingVerification.value = true;
  savedMsg.value = '';
  errMsg.value = '';
  try {
    const res = await apiRequest<{
      ok?: boolean;
      alreadyVerified?: boolean;
      verificationEmailSent?: boolean;
      previousLinkPreserved?: boolean;
      message?: string;
    }>('/api/v2/auth/resend-verification', { method: 'POST' });
    if (res.alreadyVerified) {
      await store.bootstrap();
      savedMsg.value = 'Your email address is already verified.';
    } else if (res.verificationEmailSent === false) {
      errMsg.value = res.previousLinkPreserved
        ? 'Unable to deliver the verification email right now. Your previous verification link remains active if unexpired; please try again later.'
        : 'Unable to deliver the verification email right now. Please try again shortly.';
    } else {
      savedMsg.value = res.message || 'Verification email sent. Please check your inbox.';
    }
  } catch (err) {
    errMsg.value = err instanceof Error ? err.message : 'Unable to resend verification email.';
  } finally {
    resendingVerification.value = false;
  }
}

async function startCheckout(planId: string): Promise<void> {
  saving.value = true;
  savedMsg.value = '';
  errMsg.value = '';
  try {
    const res = await apiRequest<{
      data: {
        activatedImmediately: boolean;
        order: { checkoutUrl: string | null; orderId: string };
      };
    }>('/api/v2/billing/checkout', {
      method: 'POST',
      body: JSON.stringify({
        plan: planId,
        provider: paymentProvider.value,
        couponCode: couponCode.value || undefined
      })
    });
    if (res.data.activatedImmediately) {
      await store.bootstrap();
      await syncInputs();
      savedMsg.value = `Subscription updated to ${planId}.`;
    } else if (res.data.order.checkoutUrl) {
      window.location.href = res.data.order.checkoutUrl;
    }
  } catch (err) {
    errMsg.value = err instanceof Error ? err.message : 'Unable to start checkout.';
  } finally {
    saving.value = false;
  }
}

function openRegenModal(): void {
  regenWord.value = '';
  regenPassword.value = '';
  regenTotpCode.value = '';
  errMsg.value = '';
  regenOpen.value = true;
}

async function confirmRegen(): Promise<void> {
  if (regeneratingToken.value || activeTab.value !== 'api') return;
  regeneratingToken.value = true;
  errMsg.value = '';
  savedMsg.value = '';
  const revealDepartureEpoch = apiTabDepartureEpoch;
  try {
    const res = await apiRequest<{
      data: { token: string; tokenPrefix?: string; createdAt?: string; expiresAt?: string };
    }>(
      '/api/v2/settings/users/tokens/regenerate',
      {
        method: 'POST',
        body: JSON.stringify({
          confirmWord: regenWord.value,
          ...(totpEnabled.value
            ? { totpCode: regenTotpCode.value.trim() }
            : { currentPassword: regenPassword.value })
        })
      }
    );
    // Invalidate any earlier in-flight /tokens/current metadata request so stale metadata
    // cannot overwrite or wipe this newly issued token.
    tokenIssuanceEpoch += 1;
    hasApiToken.value = true;
    apiTokenPrefix.value = res.data.tokenPrefix ?? null;
    apiTokenCreatedAt.value = res.data.createdAt ?? null;
    apiTokenLastUsedAt.value = null;
    apiTokenExpiresAt.value = res.data.expiresAt ?? null;
    regenPassword.value = '';
    regenTotpCode.value = '';
    regenOpen.value = false;
    if (revealDepartureEpoch === apiTabDepartureEpoch && activeTab.value === 'api') {
      apiToken.value = res.data.token;
      revealedTokenCreatedAt.value = res.data.createdAt ?? null;
      revealedTokenPrefix.value = res.data.tokenPrefix ?? null;
      showLiveToken.value = true;
      savedMsg.value = 'New REST API token issued. Copy it now because it will not be shown again.';
    } else {
      apiToken.value = '';
      revealedTokenCreatedAt.value = null;
      revealedTokenPrefix.value = null;
      showLiveToken.value = false;
      includeLiveTokenInSnippet.value = false;
      savedMsg.value =
        'New REST API token issued. Plaintext reveal was discarded because you left the API tab.';
    }
  } catch (err) {
    errMsg.value = err instanceof Error ? err.message : 'Token regeneration failed.';
  } finally {
    regeneratingToken.value = false;
  }
}

async function beginTotpSetup(): Promise<void> {
  errMsg.value = '';
  const res = await apiRequest<{ data: { secret: string; otpauthUri: string } }>(
    '/api/v2/settings/users/totp/setup',
    { method: 'POST' }
  );
  totpSetupSecret.value = res.data.secret;
  totpSetupUri.value = res.data.otpauthUri;
}

async function confirmTotpEnable(): Promise<void> {
  errMsg.value = '';
  savedMsg.value = '';
  try {
    const res = await apiRequest<{ data: { totpEnabled: boolean } }>(
      '/api/v2/settings/users/totp/tokens',
      {
        method: 'POST',
        body: JSON.stringify({ code: totpVerifyCode.value })
      }
    );
    totpEpoch += 1;
    totpEnabled.value = res.data.totpEnabled;
    totpSetupSecret.value = '';
    totpVerifyCode.value = '';
    savedMsg.value = 'Two-factor authentication enabled.';
  } catch (err) {
    errMsg.value = err instanceof Error ? err.message : 'Invalid TOTP verification code.';
  }
}

function openDisableTotpModal(): void {
  disableTotpCode.value = '';
  errMsg.value = '';
  disableTotpOpen.value = true;
}

async function confirmDisableTotp(): Promise<void> {
  saving.value = true;
  errMsg.value = '';
  savedMsg.value = '';
  try {
    const res = await apiRequest<{ data: { totpEnabled: boolean } }>(
      '/api/v2/settings/users/totp/tokens',
      {
        method: 'POST',
        body: JSON.stringify({
          disable: true,
          code: disableTotpCode.value.trim() || undefined
        })
      }
    );
    totpEpoch += 1;
    totpEnabled.value = res.data.totpEnabled;
    disableTotpOpen.value = false;
    savedMsg.value = 'Two-factor authentication disabled.';
  } catch (err) {
    errMsg.value = err instanceof Error ? err.message : 'Unable to disable 2FA.';
  } finally {
    saving.value = false;
  }
}

async function saveNotificationPrefs(): Promise<void> {
  saving.value = true;
  errMsg.value = '';
  savedMsg.value = '';
  try {
    await apiRequest('/api/v2/settings/users/profile', {
      method: 'PATCH',
      body: JSON.stringify({ notificationPrefs: notifPrefs.value })
    });
    await store.bootstrap();
    savedMsg.value = 'Notification preferences saved to your account.';
  } catch (err) {
    errMsg.value = err instanceof Error ? err.message : 'Unable to save preferences.';
  } finally {
    saving.value = false;
  }
}

watch(() => route.path, (p) => {
  activeTab.value = tabFromPath(p);
});

watch(activeTab, (tab, prevTab) => {
  if (prevTab === 'api' && tab !== 'api') {
    // End the one-time token reveal, close the confirmation dialog, clear credentials,
    // and invalidate any pending reveal as soon as the user leaves the API tab.
    apiTabDepartureEpoch += 1;
    regenOpen.value = false;
    regenWord.value = '';
    regenPassword.value = '';
    regenTotpCode.value = '';
    apiToken.value = '';
    revealedTokenCreatedAt.value = null;
    revealedTokenPrefix.value = null;
    showLiveToken.value = false;
    includeLiveTokenInSnippet.value = false;
  }
  const target = `/user-settings/${tab}`;
  if (route.path !== target) {
    router.replace({ path: target, query: route.query });
  }
});

async function loadBrandAlerts(): Promise<void> {
  if (!store.activeBlogId) return;
  try {
    const res = await apiRequest<{
      data: {
        enabled: boolean;
        viralBreakout: boolean;
        viralMultiplier: number;
        reachDrop: boolean;
        syncHealth: boolean;
        postingGapDays: number | null;
        emailEnabled: boolean;
        webhookUrl: string | null;
      };
    }>(`/api/v2/brands/${store.activeBlogId}/alerts/config`);
    brandAlertCfg.value = { ...res.data };
    brandAlertWebhook.value = res.data.webhookUrl || '';
    postingGapSelection.value = res.data.postingGapDays ? String(res.data.postingGapDays) : 'off';
  } catch {
    // Keep defaults if brand config is not readable.
  }
}

async function saveBrandAlerts(): Promise<void> {
  if (!store.activeBlogId || savingBrandAlerts.value) return;
  savingBrandAlerts.value = true;
  errMsg.value = '';
  savedMsg.value = '';
  try {
    const gapVal = postingGapSelection.value === 'off' ? null : Number(postingGapSelection.value);
    const res = await apiRequest<{ data: typeof brandAlertCfg.value }>(
      `/api/v2/brands/${store.activeBlogId}/alerts/config`,
      {
        method: 'PUT',
        body: JSON.stringify({
          ...brandAlertCfg.value,
          postingGapDays: gapVal,
          webhookUrl: brandAlertWebhook.value.trim() || null
        })
      }
    );
    brandAlertCfg.value = { ...res.data };
    brandAlertWebhook.value = res.data.webhookUrl || '';
    savedMsg.value = 'Proactive brand alert settings saved.';
  } catch (err) {
    errMsg.value = err instanceof Error ? err.message : 'Unable to save brand alert settings.';
  } finally {
    savingBrandAlerts.value = false;
  }
}

async function sendTestBrandAlert(): Promise<void> {
  if (!store.activeBlogId || testingBrandAlerts.value) return;
  testingBrandAlerts.value = true;
  errMsg.value = '';
  savedMsg.value = '';
  try {
    const res = await apiRequest<{
      data: { inApp: boolean; emailSent: boolean; emailError?: string; webhookStatus: number | null; webhookError?: string };
    }>(`/api/v2/brands/${store.activeBlogId}/alerts/test`, { method: 'POST', body: JSON.stringify({}) });
    await store.bootstrap();
    const parts = ['In-app alert delivered (check topbar Alerts)'];
    if (brandAlertCfg.value.emailEnabled) {
      parts.push(res.data.emailSent ? 'email sent' : `email skipped (${res.data.emailError || 'not configured'})`);
    }
    if (brandAlertWebhook.value.trim()) {
      parts.push(
        res.data.webhookStatus && res.data.webhookStatus < 300
          ? `webhook HTTP ${res.data.webhookStatus}`
          : `webhook failed (${res.data.webhookError || 'error'})`
      );
    }
    savedMsg.value = `Test alert finished: ${parts.join(' · ')}.`;
  } catch (err) {
    errMsg.value = err instanceof Error ? err.message : 'Unable to send test alert.';
  } finally {
    testingBrandAlerts.value = false;
  }
}

watch(() => store.activeBlogId, loadBrandAlerts);
watch(() => store.user, syncInputs);
onMounted(async () => {
  await Promise.all([syncInputs(), loadBrandAlerts(), loadOAuthGrants()]);
});
</script>

<style scoped>
.bm-oauth-grant-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding: 0.7rem 0.85rem;
  border-radius: var(--radius-inputs);
  border: 1px solid var(--bm-divider);
  background: var(--bm-subtle);
}

.bm-notif-stack {
  display: flex;
  flex-direction: column;
  gap: 1rem;
}

.bm-brand-alerts-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.75rem;
  flex-wrap: wrap;
}

.bm-brand-alerts-grid {
  display: flex;
  flex-direction: column;
  gap: 0.85rem;
}

.bm-brand-alerts-grid--muted {
  opacity: 0.55;
}

.bm-alert-rule {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  flex-wrap: wrap;
}

.bm-inline-select {
  display: inline-flex;
  align-items: center;
  gap: 0.45rem;
  font-size: 0.82rem;
  color: var(--bm-text-muted);
}

.bm-alert-divider {
  border: 0;
  border-top: 1px solid var(--bm-divider);
  margin: 0.15rem 0;
}

.bm-field-hint {
  margin: 0.3rem 0 0;
  font-size: 0.78rem;
  color: var(--bm-text-muted);
}

.bm-alert-actions {
  display: flex;
  align-items: center;
  gap: 0.65rem;
  flex-wrap: wrap;
}
.bm-page-sub {
  color: var(--bm-text-muted);
}

.bm-saved-banner {
  padding: 0.75rem 1rem;
  border-radius: var(--bm-radius-md);
  background: var(--bm-success-bg);
  color: var(--bm-success-text);
  border: 1px solid var(--bm-success-border);
  font-weight: 600;
}

.bm-error-banner {
  padding: 0.75rem 1rem;
  border-radius: var(--bm-radius-md);
  background: var(--bm-danger-bg);
  color: var(--bm-danger-text);
  border: 1px solid var(--bm-danger-border);
  font-weight: 600;
}

.bm-checkout-bar {
  padding: 1.25rem;
}

.bm-trial-banner {
  --bm-text: var(--bm-category-text);
  --bm-text-muted: var(--bm-category-muted);
  --bm-accent-soft: #e3dcff;
  --bm-accent-soft-text: var(--bm-category-text);

  border-color: transparent;
  background: var(--bm-category-bg);
  color: var(--bm-text);
  padding: 1.25rem 1.5rem;
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: flex-start;
  gap: 1rem;
}

.bm-trial-sub {
  margin-top: 0.25rem;
  font-size: 0.9375rem;
}

.bm-checkout-controls {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 240px), 1fr));
  gap: 1rem;
}

.bm-api-stack {
  display: flex;
  flex-direction: column;
  gap: 1rem;
}

.bm-settings-card {
  min-width: 0;
  padding: clamp(16px, 2.3vw, 32px);
  max-width: 640px;
  display: flex;
  flex-direction: column;
  gap: 0.875rem;
}

.bm-settings-card--profile {
  max-width: 860px;
}

.bm-settings-card--profile .bm-form-stack {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.bm-settings-card--profile .bm-form-stack > :nth-last-child(-n + 2) {
  grid-column: 1 / -1;
}

.bm-wide-card {
  max-width: 100%;
}

.bm-settings-card h2 {
  font-size: clamp(1.4rem, 2.25vw, 1.9rem);
}

.bm-form-stack,
.bm-totp-setup {
  display: flex;
  flex-direction: column;
  gap: 0.875rem;
}

.bm-meta-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 1rem;
  font-size: 13px;
}

.bm-plan-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 236px), 1fr));
  gap: 1rem;
}

.bm-plan-card {
  padding: 1.25rem;
  display: flex;
  flex-direction: column;
  gap: 0.625rem;
}

.bm-plan-card--current {
  border-color: var(--bm-accent);
}

.bm-plan-card__head {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 0.5rem;
}

.bm-plan-card__head h2 {
  font-size: 1.4rem;
  font-weight: 300;
}

.bm-plan-price {
  font-family: var(--font-signifier);
  font-size: 1.85rem;
  font-weight: 300;
  letter-spacing: -0.025em;
}

.bm-plan-desc {
  font-size: 0.875rem;
  color: var(--bm-text-muted);
  margin-bottom: auto;
}

.bm-token-box {
  padding: 0.875rem 1rem;
  background: var(--bm-subtle);
  border: 1px solid var(--bm-divider);
  border-radius: var(--bm-radius-md);
  overflow-wrap: anywhere;
}

.bm-scopes {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  margin-top: 0.375rem;
}

.bm-check-inline {
  display: flex;
  align-items: center;
  gap: 0.625rem;
  min-height: 44px;
  font-weight: 500;
}

.bm-table-scroll {
  overflow-x: auto;
}

.bm-table {
  width: 100%;
  min-width: 580px;
  border-collapse: collapse;
}

.bm-table th,
.bm-table td {
  padding: 0.625rem 0.75rem;
  border-bottom: 1px solid var(--bm-divider);
  text-align: left;
  font-size: 0.875rem;
}

.bm-modal-actions {
  display: flex;
  justify-content: flex-end;
  gap: 0.625rem;
}

.bm-token-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
}

.bm-card-head-row {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: flex-start;
  gap: 0.75rem;
}

.bm-check-compact {
  min-height: 36px;
  font-size: 0.8125rem;
}

.bm-endpoint-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 280px), 1fr));
  gap: 0.75rem;
}

.bm-endpoint-label {
  font-size: 0.75rem;
  font-weight: 600;
  color: var(--bm-text-muted);
  margin-bottom: 0.35rem;
}

.bm-endpoint-row {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 0.5rem;
}

.bm-code-block {
  margin: 0;
  padding: 0.875rem 1rem;
  background: var(--bm-subtle);
  border: 1px solid var(--bm-divider);
  border-radius: var(--bm-radius-md);
  font-size: 0.8125rem;
  line-height: 1.5;
  overflow-x: auto;
}

.bm-scope-group {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  padding-top: 0.75rem;
  border-top: 1px solid var(--bm-divider);
}

.bm-scope-group__head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
}

.bm-scope-group__head h3 {
  font-size: 1rem;
  font-weight: 600;
  margin: 0;
}

.bm-scope-list {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 300px), 1fr));
  gap: 0.625rem;
}

.bm-scope-item {
  display: flex;
  align-items: flex-start;
  gap: 0.625rem;
  padding: 0.75rem;
  border: 1px solid var(--bm-divider);
  border-radius: var(--bm-radius-md);
  background: var(--bm-surface);
  cursor: pointer;
}

.bm-scope-item input {
  margin-top: 0.2rem;
}

.bm-scope-item__body {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
}

.bm-scope-item__title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.35rem;
  font-size: 0.875rem;
}

.bm-scope-item__title code {
  font-size: 0.75rem;
  color: var(--bm-text-muted);
}

.bm-scope-item__body small {
  font-size: 0.78rem;
  color: var(--bm-text-muted);
  line-height: 1.35;
}

@media (max-width: 640px) {
  .bm-settings-card--profile .bm-form-stack {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
