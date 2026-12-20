<template>
  <AppShell class="bm-shell--editorial">
    <div class="bm-workspace-page bm-auto-page">
      <!-- Top Header -->
      <header class="bm-workspace-head">
        <div>
          <p v-if="store.activeBrand" class="bm-workspace-context">{{ store.activeBrand.name }}</p>
          <h1>{{ builderOpen ? (editingFlowId ? 'Edit Automation' : 'New Comment-to-DM Automation') : 'Automations' }}</h1>
          <p class="bm-page-sub">
            {{
              builderOpen
                ? 'Configure triggers, target posts, interactive DM buttons, and test matching live before activating.'
                : 'ManyChat-style Comment-to-DM, keyword DM, Story reply, follow gates, and interactive CTA buttons.'
            }}
          </p>
        </div>
        <div class="bm-auto-head-actions">
          <template v-if="builderOpen">
            <BmButton variant="secondary" @click="closeBuilder">Back to list</BmButton>
            <BmButton variant="primary" :loading="savingFlow" @click="saveFlow">
              {{ editingFlowId ? 'Save changes' : 'Save & activate' }}
            </BmButton>
          </template>
          <template v-else>
            <BmButton variant="secondary" @click="webhookDrawerOpen = !webhookDrawerOpen">
              {{ webhookDrawerOpen ? 'Hide Webhook Setup' : 'Webhook Setup' }}
            </BmButton>
            <BmButton variant="primary" @click="openNewBuilder">+ New automation</BmButton>
          </template>
        </div>
      </header>

      <p v-if="errorBanner" class="bm-error-banner" role="alert">{{ errorBanner }}</p>
      <p v-if="savedBanner" class="bm-saved-banner" role="status">{{ savedBanner }}</p>

      <BmStateView
        v-if="loading"
        kind="loading"
        title="Loading automations"
        description="Fetching saved flows, templates, synced posts, and Meta webhook readiness."
      />

      <!-- ================================================================
           OVERVIEW MODE (List + Templates + Webhook Setup Card)
           ================================================================ -->
      <template v-else-if="!builderOpen">
        <!-- Summary Strip -->
        <section class="bm-auto-stats" aria-label="Automation summary">
          <article class="bm-card bm-auto-stat">
            <span class="bm-auto-stat__label">Active automations</span>
            <strong class="bm-auto-stat__val tabular-nums">{{ activeFlowsCount }} / {{ flows.length }}</strong>
          </article>
          <article class="bm-card bm-auto-stat">
            <span class="bm-auto-stat__label">Total triggered runs</span>
            <strong class="bm-auto-stat__val tabular-nums">{{ totalExecutionsCount }}</strong>
          </article>
          <article class="bm-card bm-auto-stat">
            <span class="bm-auto-stat__label">Instagram channel</span>
            <strong class="bm-auto-stat__val">
              <BmBadge :tone="webhookStatus?.connectedChannels.instagram.connected ? 'success' : 'warning'">
                {{
                  webhookStatus?.connectedChannels.instagram.connected
                    ? webhookStatus.connectedChannels.instagram.handle || 'Connected'
                    : 'Not connected'
                }}
              </BmBadge>
            </strong>
          </article>
          <article class="bm-card bm-auto-stat">
            <span class="bm-auto-stat__label">Webhook Config</span>
            <strong class="bm-auto-stat__val">
              <BmBadge :tone="webhookConfigSummary.tone">
                {{ webhookConfigSummary.label }}
              </BmBadge>
            </strong>
          </article>
        </section>

        <!-- Collapsible Meta Webhook Setup & Health Card -->
        <p v-if="webhookDrawerOpen && webhookError" role="alert">{{ webhookError }}</p>
        <section v-if="webhookDrawerOpen && webhookStatus" class="bm-card bm-auto-webhook">
          <div class="bm-auto-webhook__head">
            <div>
              <h2>Meta Webhook Configuration &amp; Account Subscription</h2>
              <p class="bm-page-sub">
                As a brand Owner or Admin, configure app-level webhooks in Meta, then enable account-level subscriptions below so live comments, DMs, and button taps arrive.
              </p>
            </div>
            <router-link to="/brands/connections" class="bm-auto-link">Manage connections</router-link>
          </div>

          <p v-for="entry in webhookStatus.webhookReview" :key="entry.network + entry.accountId" role="alert">
            Check the webhook subscription for {{ entry.network }} account {{ entry.accountId }} in Meta.
            The last attempt on {{ new Date(entry.attemptedAt).toLocaleString() }} could not be confirmed.
          </p>
          <div class="bm-auto-webhook__grid">
            <div class="bm-auto-webhook__urlbox">
              <span class="bm-label">Instagram Callback URL</span>
              <div class="bm-auto-copyrow">
                <code>{{ webhookStatus.instagramCallbackUrl }}</code>
                <BmButton variant="secondary" size="sm" @click="copyText(webhookStatus.instagramCallbackUrl, 'Instagram callback URL')">
                  Copy
                </BmButton>
              </div>
              <small class="bm-auto-hint">
                Subscribe fields: <code>{{ webhookStatus.requiredSubscriptions.instagram.join(', ') }}</code>
              </small>
              <div class="bm-auto-webhook__subrow">
                <BmBadge
                  :tone="webhookStatus.connectedChannels.instagram.accountWebhookSubscribed ? 'success' : 'warning'"
                >
                  {{
                    webhookStatus.connectedChannels.instagram.accountWebhookSubscribed
                      ? 'Account subscribed'
                      : 'Account webhook not enabled'
                  }}
                </BmBadge>
                <BmButton
                  v-if="webhookStatus.connectedChannels.instagram.connected"
                  variant="secondary"
                  size="sm"
                  :loading="subscribingNet === 'instagram'"
                  @click="subscribeChannelWebhook('instagram')"
                >
                  {{
                    webhookStatus.connectedChannels.instagram.accountWebhookSubscribed
                      ? 'Re-subscribe IG account'
                      : 'Enable IG account webhook'
                  }}
                </BmButton>
              </div>
            </div>

            <div class="bm-auto-webhook__urlbox">
              <span class="bm-label">Facebook / Messenger Callback URL</span>
              <div class="bm-auto-copyrow">
                <code>{{ webhookStatus.facebookCallbackUrl }}</code>
                <BmButton variant="secondary" size="sm" @click="copyText(webhookStatus.facebookCallbackUrl, 'Facebook callback URL')">
                  Copy
                </BmButton>
              </div>
              <small class="bm-auto-hint">
                Reconnect existing Facebook Pages to grant <code>pages_manage_metadata</code> before enabling webhooks.<br />
                Subscribe fields: <code>{{ webhookStatus.requiredSubscriptions.facebook.join(', ') }}</code>
              </small>
              <div class="bm-auto-webhook__subrow">
                <BmBadge
                  :tone="webhookStatus.connectedChannels.facebook.accountWebhookSubscribed ? 'success' : 'warning'"
                >
                  {{
                    webhookStatus.connectedChannels.facebook.accountWebhookSubscribed
                      ? 'Page subscribed'
                      : 'Page webhook not enabled'
                  }}
                </BmBadge>
                <BmButton
                  v-if="webhookStatus.connectedChannels.facebook.connected"
                  variant="secondary"
                  size="sm"
                  :loading="subscribingNet === 'facebook'"
                  @click="subscribeChannelWebhook('facebook')"
                >
                  {{
                    webhookStatus.connectedChannels.facebook.accountWebhookSubscribed
                      ? 'Re-subscribe FB Page'
                      : 'Enable FB Page webhook'
                  }}
                </BmButton>
              </div>
            </div>
          </div>

          <div class="bm-auto-webhook__checks">
            <BmBadge :tone="webhookStatus.flowsEnabled ? 'success' : 'danger'">
              ENABLE_FLOWS: {{ webhookStatus.flowsEnabled ? 'ON' : 'DISABLED' }}
            </BmBadge>
            <BmBadge :tone="webhookStatus.instagramSigningConfigured ? 'success' : 'warning'">
              IG Signing Secret: {{ webhookStatus.instagramSigningConfigured ? 'Configured' : 'Missing' }}
            </BmBadge>
            <BmBadge :tone="webhookStatus.facebookSigningConfigured ? 'success' : 'warning'">
              FB Signing Secret: {{ webhookStatus.facebookSigningConfigured ? 'Configured' : 'Missing' }}
            </BmBadge>
            <BmBadge :tone="webhookStatus.verifyTokenConfigured ? 'success' : 'warning'">
              Verify Token: {{ webhookStatus.verifyTokenConfigured ? 'Configured' : 'Missing' }}
            </BmBadge>
            <BmBadge :tone="webhookStatus.connectedChannels.facebook.connected ? 'success' : 'neutral'">
              Facebook Page: {{ webhookStatus.connectedChannels.facebook.connected ? (webhookStatus.connectedChannels.facebook.handle || 'Connected') : 'Disconnected' }}
            </BmBadge>
          </div>
        </section>

        <!-- Quick-Start Templates -->
        <section class="bm-auto-section">
          <div class="bm-auto-section__head">
            <h2>Quick-start templates</h2>
            <span class="bm-auto-hint">Start from a proven Comment-to-DM or Story workflow</span>
          </div>
          <div class="bm-auto-tpl-grid">
            <article v-for="tpl in flowTemplates" :key="tpl.id" class="bm-card bm-auto-tpl">
              <div class="bm-auto-tpl__top">
                <NetworkBadge :network="tpl.network" />
                <BmBadge tone="accent">{{ formatTriggerLabel(tpl.triggerType) }}</BmBadge>
              </div>
              <h3>{{ tpl.name }}</h3>
              <p>{{ tpl.description }}</p>
              <div class="bm-auto-tags">
                <BmBadge v-if="tpl.openingDmEnabled" tone="success">2-Step Opening DM</BmBadge>
                <BmBadge v-if="tpl.requireFollow" tone="warning">Follow gate</BmBadge>
                <BmBadge v-if="tpl.dmButtons?.length" tone="neutral">CTA Button</BmBadge>
                <BmBadge v-if="tpl.dedupePerUserPerPost" tone="neutral">Once / user</BmBadge>
                <BmBadge v-if="tpl.autoHideSpam || tpl.triggerType === 'spam_guard'" tone="danger">Spam guard</BmBadge>
              </div>
              <BmButton variant="secondary" size="sm" @click="applyTemplate(tpl)">Use template</BmButton>
            </article>
          </div>
        </section>

        <!-- Saved Automations -->
        <section class="bm-auto-section">
          <div class="bm-auto-section__head">
            <h2>Your automations ({{ flows.length }})</h2>
          </div>

          <BmStateView
            v-if="flows.length === 0"
            kind="empty"
            badge-text="No automations"
            title="No Comment-to-DM automations yet"
            description="Create your first Comment-to-DM flow to auto-send links, interactive buttons, and public comment replies."
            action-label="+ New automation"
            @action="openNewBuilder"
          />

          <div v-else class="bm-auto-list">
            <article v-for="fl in flows" :key="fl.id" class="bm-card bm-auto-card">
              <div class="bm-auto-card__head">
                <div class="bm-auto-card__title">
                  <NetworkBadge :network="fl.network" />
                  <div>
                    <h3>{{ fl.name }}</h3>
                    <span class="bm-auto-hint">
                      {{ formatTriggerLabel(fl.triggerType) }}
                      <template v-if="(fl.triggerType || 'comment') === 'comment'">
                        · {{ fl.postScope === 'specific' ? `${fl.targetPostIds?.length || 0} specific post(s)` : 'Any post / Reel' }}
                      </template>
                    </span>
                  </div>
                </div>
                <BmBadge :tone="fl.status === 'ACTIVE' ? 'success' : 'warning'">{{ fl.status }}</BmBadge>
              </div>

              <div class="bm-auto-tags">
                <BmBadge tone="accent">
                  {{
                    fl.commentTrigger === 'all'
                      ? 'All comments / messages'
                      : `${formatMatchMode(fl.keywordMatchMode)}: ${fl.keywords.slice(0, 4).join(', ')}${fl.keywords.length > 4 ? ` +${fl.keywords.length - 4}` : ''}`
                  }}
                </BmBadge>
                <BmBadge v-if="fl.excludeKeywords?.length" tone="danger">
                  Exclude: {{ fl.excludeKeywords.slice(0, 3).join(', ') }}
                </BmBadge>
                <BmBadge v-if="fl.openingDmEnabled" tone="success">2-Step Opening DM</BmBadge>
                <BmBadge v-if="fl.dmButtons?.length" tone="neutral">{{ fl.dmButtons.length }} CTA button(s)</BmBadge>
                <BmBadge v-if="fl.requireFollow" tone="warning">Follow gate</BmBadge>
                <BmBadge v-if="fl.dedupePerUserPerPost" tone="neutral">
                  {{ fl.cooldownMinutes ? `Cooldown ${fl.cooldownMinutes}m` : 'Once / user / post' }}
                </BmBadge>
                <BmBadge v-if="fl.sendPublicReply" tone="neutral">Public reply</BmBadge>
                <BmBadge v-if="fl.delayPreset && fl.delayPreset !== 'instant'" tone="neutral">
                  Delay: {{ formatDelayLabel(fl.delayPreset) }}
                </BmBadge>
              </div>

              <p class="bm-auto-card__copy">{{ fl.dmText }}</p>

              <div class="bm-auto-card__foot">
                <span class="bm-auto-runs tabular-nums">{{ fl.executionsCount }} runs</span>
                <div class="bm-auto-card__actions">
                  <BmButton variant="secondary" size="sm" @click="openEditBuilder(fl)">Edit</BmButton>
                  <BmButton variant="secondary" size="sm" @click="openLogsModal(fl)">Logs</BmButton>
                  <BmButton variant="secondary" size="sm" @click="duplicateFlow(fl)">Duplicate</BmButton>
                  <BmButton variant="secondary" size="sm" @click="toggleFlowStatus(fl)">
                    {{ fl.status === 'ACTIVE' ? 'Pause' : 'Activate' }}
                  </BmButton>
                  <BmButton variant="secondary" size="sm" @click="deleteFlow(fl)">Delete</BmButton>
                </div>
              </div>
            </article>
          </div>
        </section>
      </template>

      <!-- ================================================================
           SPLIT-SCREEN MANYCHAT BUILDER MODE (Create / Edit + Live Preview)
           ================================================================ -->
      <section v-else class="bm-auto-builder">
        <!-- LEFT: Step-by-Step Builder Cards -->
        <div class="bm-auto-builder__steps" :inert="savingFlow">
          <!-- STEP 1: Trigger, Post Picker & Keywords -->
          <article class="bm-card bm-auto-step">
            <div class="bm-auto-step__head">
              <span class="bm-auto-step__num">1</span>
              <div>
                <h2>When someone... (Trigger &amp; Posts)</h2>
                <p class="bm-auto-hint">Choose the channel, trigger event, target posts, and matching keywords.</p>
              </div>
            </div>

            <div class="bm-auto-fields">
              <div>
                <label for="auto-name" class="bm-label">Automation name</label>
                <input
                  id="auto-name"
                  v-model="draft.name"
                  type="text"
                  class="bm-input"
                  placeholder="e.g. Reel Freebie Comment-to-DM"
                />
              </div>

              <div class="bm-auto-row-2">
                <div>
                  <label for="auto-net" class="bm-label">Channel</label>
                  <select id="auto-net" v-model="draft.network" class="bm-select" @change="onChannelChange">
                    <option value="instagram">Instagram</option>
                    <option value="facebook">Facebook / Messenger</option>
                    <option value="tiktok">TikTok</option>
                  </select>
                </div>
                <div>
                  <label for="auto-trig" class="bm-label">Trigger</label>
                  <select id="auto-trig" v-model="draft.triggerType" class="bm-select">
                    <option value="comment">Comment on Post or Reel</option>
                    <option value="dm_keyword">Incoming DM / Messenger keyword</option>
                    <option value="story_reply">Story reply</option>
                    <option value="story_mention">Story mention</option>
                    <option value="spam_guard">Spam keyword auto-hide only</option>
                  </select>
                </div>
              </div>

              <!-- Specific Post / Reel Picker (Comment trigger) -->
              <div v-if="draft.triggerType === 'comment'" class="bm-auto-postscope">
                <span class="bm-label">Which post or Reel triggers this?</span>
                <div class="bm-auto-seg">
                  <button
                    type="button"
                    class="bm-auto-seg__btn"
                    :class="{ 'is-active': draft.postScope === 'any' }"
                    @click="draft.postScope = 'any'"
                  >
                    Any post or Reel
                  </button>
                  <button
                    type="button"
                    class="bm-auto-seg__btn"
                    :class="{ 'is-active': draft.postScope === 'specific' }"
                    @click="draft.postScope = 'specific'"
                  >
                    Specific post(s) or Reel(s)
                  </button>
                </div>

                <div v-if="draft.postScope === 'specific'" class="bm-auto-postpicker">
                  <div v-if="loadingPosts" class="bm-auto-hint">Loading synced posts...</div>
                  <div v-else-if="selectablePosts.length > 0" class="bm-auto-postgrid">
                    <button
                      v-for="p in selectablePosts"
                      :key="p.postId"
                      type="button"
                      class="bm-auto-posttile"
                      :class="{ 'is-selected': draft.targetPostIds.includes(p.postId) }"
                      :aria-pressed="draft.targetPostIds.includes(p.postId)"
                      @click="toggleTargetPost(p.postId)"
                    >
                      <div class="bm-auto-posttile__thumb">
                        <img v-if="p.thumbnailUrl" :src="p.thumbnailUrl" :alt="p.title" />
                        <span v-else class="bm-auto-posttile__ph">{{ p.contentKind.toUpperCase() }}</span>
                        <span v-if="draft.targetPostIds.includes(p.postId)" class="bm-auto-posttile__check">Selected</span>
                      </div>
                      <span class="bm-auto-posttile__title">{{ p.title }}</span>
                    </button>
                  </div>
                  <p v-else class="bm-auto-hint">
                    No synced {{ draft.network }} posts found yet. Sync analytics or publish from Planning, or paste a Post/Media ID below.
                  </p>

                  <div class="bm-auto-manualpost">
                    <input
                      v-model="manualPostIdInput"
                      type="text"
                      class="bm-input"
                      placeholder="Paste IG Media ID or FB Post ID manually..."
                      @keydown.enter.prevent="addManualPostId"
                    />
                    <BmButton type="button" variant="secondary" size="sm" @click="addManualPostId">Add ID</BmButton>
                  </div>

                  <div v-if="draft.targetPostIds.length > 0" class="bm-auto-chips">
                    <span v-for="pid in draft.targetPostIds" :key="pid" class="bm-auto-chip">
                      <code>{{ pid }}</code>
                      <button type="button" :aria-label="`Remove post ${pid}`" @click="toggleTargetPost(pid)">x</button>
                    </span>
                  </div>
                </div>
              </div>

              <!-- Keyword Match Rule -->
              <div class="bm-auto-row-2">
                <div>
                  <label for="auto-mode" class="bm-label">Trigger condition</label>
                  <select id="auto-mode" v-model="draft.commentTrigger" class="bm-select">
                    <option value="withKeywords">Specific keywords</option>
                    <option value="all">Any comment / message</option>
                  </select>
                </div>
                <div v-if="draft.commentTrigger === 'withKeywords' && draft.triggerType !== 'spam_guard'">
                  <label for="auto-kmode" class="bm-label">Keyword match mode</label>
                  <select id="auto-kmode" v-model="draft.keywordMatchMode" class="bm-select">
                    <option value="word">Whole word (MAU matches "mau dong", skips "semaunya")</option>
                    <option value="contains">Contains anywhere</option>
                    <option value="exact">Exact comment match</option>
                  </select>
                </div>
              </div>

              <div v-if="draft.commentTrigger === 'withKeywords'">
                <label for="auto-kw" class="bm-label">
                  {{ draft.triggerType === 'spam_guard' ? 'Spam keywords to auto-hide (comma-separated)' : 'Trigger keywords (comma-separated)' }}
                </label>
                <input
                  id="auto-kw"
                  v-model="draft.keywordsText"
                  type="text"
                  class="bm-input"
                  placeholder="MAU, LINK, GUIDE, INFO"
                />
              </div>

              <div v-if="draft.triggerType !== 'spam_guard'">
                <label for="auto-exkw" class="bm-label">Exclude keywords (optional, comma-separated)</label>
                <input
                  id="auto-exkw"
                  v-model="draft.excludeKeywordsText"
                  type="text"
                  class="bm-input"
                  placeholder="SCAM, MAHAL, NO"
                />
              </div>
            </div>
          </article>

          <div class="bm-auto-connector" aria-hidden="true"></div>

          <!-- STEP 2: Comment Actions, Safety & Delay -->
          <article v-if="draft.triggerType !== 'spam_guard'" class="bm-card bm-auto-step">
            <div class="bm-auto-step__head">
              <span class="bm-auto-step__num">2</span>
              <div>
                <h2>Comment actions &amp; anti-spam safety</h2>
                <p class="bm-auto-hint">Public reply rotation, per-user deduplication, and natural pacing.</p>
              </div>
            </div>

            <div class="bm-auto-fields">
              <template v-if="draft.triggerType === 'comment'">
                <label class="bm-check-row">
                  <input v-model="draft.sendPublicReply" type="checkbox" />
                  <span>Reply publicly under their comment (rotates randomly to look natural)</span>
                </label>

                <div v-if="draft.sendPublicReply" class="bm-auto-subbox">
                  <div v-for="(_rep, idx) in draft.publicReplies" :key="`pubrep-${idx}`" class="bm-auto-replyrow">
                    <input
                      v-model="draft.publicReplies[idx]"
                      type="text"
                      class="bm-input"
                      :placeholder="`Public reply variation #${idx + 1}`"
                    />
                    <BmButton
                      v-if="draft.publicReplies.length > 1"
                      type="button"
                      variant="secondary"
                      size="sm"
                      @click="draft.publicReplies.splice(idx, 1)"
                    >
                      Remove
                    </BmButton>
                  </div>
                  <BmButton
                    v-if="draft.publicReplies.length < 10"
                    type="button"
                    variant="secondary"
                    size="sm"
                    @click="draft.publicReplies.push('')"
                  >
                    + Add reply variation
                  </BmButton>
                </div>

                <label class="bm-check-row">
                  <input v-model="draft.autoLikeComment" type="checkbox" />
                  <span>Auto-like matching comment (Facebook Graph live; Instagram/TikTok log skipped)</span>
                </label>

                <label class="bm-check-row">
                  <input v-model="draft.autoHideSpam" type="checkbox" />
                  <span>Auto-hide spam comments before sending any DM</span>
                </label>
                <input
                  v-if="draft.autoHideSpam"
                  v-model="draft.spamKeywordsText"
                  type="text"
                  class="bm-input"
                  placeholder="JUDOL, SLOT, GACOR, CRYPTO SIGNAL"
                />
              </template>

              <div class="bm-auto-row-2">
                <div>
                  <label class="bm-check-row">
                    <input v-model="draft.dedupePerUserPerPost" type="checkbox" />
                    <span>Prevent duplicate DMs to the same user</span>
                  </label>
                  <div v-if="draft.dedupePerUserPerPost" class="bm-auto-cooldown">
                    <label for="auto-cd" class="bm-label">Cooldown (minutes, 0 = once per post)</label>
                    <input id="auto-cd" v-model.number="draft.cooldownMinutes" type="number" min="0" max="43200" class="bm-input" />
                  </div>
                </div>
                <div>
                  <label for="auto-delay" class="bm-label">Natural human delay</label>
                  <select id="auto-delay" v-model="draft.delayPreset" class="bm-select">
                    <option value="instant">Instant (0s)</option>
                    <option value="casual">Casual (15-45s)</option>
                    <option value="human">Natural human (1-3m)</option>
                    <option value="relaxed">Relaxed batch (5-10m)</option>
                  </select>
                </div>
              </div>
            </div>
          </article>

          <div v-if="draft.triggerType !== 'spam_guard'" class="bm-auto-connector" aria-hidden="true"></div>

          <!-- STEP 3: Opening DM (2-Step Opt-In) & Follow Gate -->
          <article v-if="draft.triggerType !== 'spam_guard'" class="bm-card bm-auto-step">
            <div class="bm-auto-step__head">
              <span class="bm-auto-step__num">3</span>
              <div>
                <h2>Opening DM &amp; Follow Gate (Optional)</h2>
                <p class="bm-auto-hint">ManyChat 2-step opt-in unlocks the 24h DM window; follow gate verifies followers via IG Graph API.</p>
              </div>
            </div>

            <div class="bm-auto-fields">
              <label class="bm-check-row">
                <input v-model="draft.openingDmEnabled" type="checkbox" />
                <span>Enable 2-Step Opening DM (user taps a Quick Reply button first to receive the link)</span>
              </label>

              <div v-if="draft.openingDmEnabled" class="bm-auto-subbox">
                <div>
                  <label for="auto-open-txt" class="bm-label">Opening DM text</label>
                  <textarea
                    id="auto-open-txt"
                    v-model="draft.openingDmText"
                    class="bm-textarea"
                    rows="2"
                    placeholder="Hey! Tap the button below and I will send your link right away."
                  ></textarea>
                </div>
                <div>
                  <label for="auto-open-btn" class="bm-label">Opening button label (max 20 chars)</label>
                  <input
                    id="auto-open-btn"
                    v-model="draft.openingButtonText"
                    type="text"
                    maxlength="20"
                    class="bm-input"
                    placeholder="Send me the link"
                  />
                </div>
              </div>

              <label v-if="draft.network === 'instagram'" class="bm-check-row">
                <input v-model="draft.requireFollow" type="checkbox" />
                <span>Require Instagram follow before sending link (live Graph API verification)</span>
              </label>

              <div v-if="draft.requireFollow" class="bm-auto-subbox">
                <label for="auto-follow-txt" class="bm-label">Message sent to non-followers</label>
                <textarea
                  id="auto-follow-txt"
                  v-model="draft.followPromptText"
                  class="bm-textarea"
                  rows="2"
                  placeholder="Please follow our account first, then tap I'm following! to unlock your link."
                ></textarea>
              </div>
            </div>
          </article>

          <div v-if="draft.triggerType !== 'spam_guard'" class="bm-auto-connector" aria-hidden="true"></div>

          <!-- STEP 4: Main DM & Interactive CTA Buttons -->
          <article v-if="draft.triggerType !== 'spam_guard'" class="bm-card bm-auto-step">
            <div class="bm-auto-step__head">
              <span class="bm-auto-step__num">4</span>
              <div>
                <h2>Automated DM &amp; Interactive CTA Buttons</h2>
                <p class="bm-auto-hint">Delivered as a Meta interactive card with automatic plain-text fallback if unsupported.</p>
              </div>
            </div>

            <div class="bm-auto-fields">
              <div>
                <label for="auto-dm" class="bm-label">Main DM message</label>
                <textarea
                  id="auto-dm"
                  v-model="draft.dmText"
                  class="bm-textarea"
                  rows="3"
                  placeholder="Here is the resource you requested! Tap the button below."
                ></textarea>
                <p
                  v-if="previewButtons.length > 0 && ctaCardLimit > 0"
                  class="bm-auto-hint bm-auto-charcount"
                  :class="{ 'is-over': ctaExceedsCardLimit }"
                >
                  {{ combinedMainDmLength }} / {{ ctaCardLimit }} chars (interactive card limit).
                  <template v-if="ctaExceedsCardLimit">
                    Exceeds card limit: will send full text with clickable links instead of truncating.
                  </template>
                </p>
              </div>

              <div class="bm-auto-buttons-editor">
                <div class="bm-auto-buttons-editor__head">
                  <span class="bm-label">Interactive CTA Link Buttons (up to 3)</span>
                  <div class="bm-auto-buttons-editor__tools">
                    <BmButton
                      v-if="firstSmartLinkUrl"
                      type="button"
                      variant="secondary"
                      size="sm"
                      @click="insertSmartLinkButton"
                    >
                      Use brand SmartLink
                    </BmButton>
                    <BmButton
                      v-if="draft.dmButtons.length < 3"
                      type="button"
                      variant="secondary"
                      size="sm"
                      @click="draft.dmButtons.push({ title: 'Open link', url: '' })"
                    >
                      + Add button
                    </BmButton>
                  </div>
                </div>

                <div v-for="(btn, bIdx) in draft.dmButtons" :key="`dmbtn-${bIdx}`" class="bm-auto-btnrow">
                  <input
                    v-model="btn.title"
                    type="text"
                    maxlength="20"
                    class="bm-input"
                    placeholder="Button label (max 20)"
                  />
                  <input
                    v-model="btn.url"
                    type="url"
                    class="bm-input"
                    placeholder="https://voution.com/bio/your-brand"
                  />
                  <BmButton
                    type="button"
                    variant="secondary"
                    size="sm"
                    @click="draft.dmButtons.splice(bIdx, 1)"
                  >
                    Remove
                  </BmButton>
                </div>
                <p v-if="draft.dmButtons.length === 0" class="bm-auto-hint">
                  No CTA buttons added. You can add up to 3 clickable link buttons or send a plain-text DM.
                </p>
              </div>

              <div>
                <label for="auto-followup" class="bm-label">Optional follow-up note (appended below main text)</label>
                <input
                  id="auto-followup"
                  v-model="draft.followUpText"
                  type="text"
                  class="bm-input"
                  placeholder="Reply here anytime if you have questions!"
                />
              </div>
            </div>
          </article>
        </div>

        <!-- RIGHT: Sticky Live Phone Preview + Interactive Simulator -->
        <aside class="bm-auto-builder__preview">
          <div class="bm-card bm-auto-phonecard">
            <div class="bm-auto-phonecard__head">
              <strong>Live Preview</strong>
              <div class="bm-auto-seg bm-auto-seg--sm">
                <button
                  type="button"
                  class="bm-auto-seg__btn"
                  :class="{ 'is-active': previewMode === 'comment' }"
                  @click="previewMode = 'comment'"
                >
                  Comment
                </button>
                <button
                  type="button"
                  class="bm-auto-seg__btn"
                  :class="{ 'is-active': previewMode === 'dm' }"
                  @click="previewMode = 'dm'"
                >
                  DM Flow
                </button>
              </div>
            </div>

            <!-- Phone Frame -->
            <div class="bm-auto-phone">
              <div class="bm-auto-phone__bar">
                <span>{{ brandHandlePreview }}</span>
                <NetworkBadge :network="draft.network" />
              </div>

              <!-- Comment Preview -->
              <div v-if="previewMode === 'comment'" class="bm-auto-phone__body">
                <div class="bm-auto-prev-post">
                  <img v-if="previewSelectedPost?.thumbnailUrl" :src="previewSelectedPost.thumbnailUrl" alt="Selected post" />
                  <div v-else class="bm-auto-prev-post__ph">
                    {{ draft.postScope === 'specific' ? 'Selected Post / Reel' : 'Any Post / Reel' }}
                  </div>
                  <p class="bm-auto-prev-post__cap">
                    {{ previewSelectedPost?.title || 'Comment a trigger keyword below to get the link in your DM!' }}
                  </p>
                </div>

                <div class="bm-auto-comment">
                  <strong>@customer</strong>
                  <span>{{ simComment || (parsedKeywords[0] ? `${parsedKeywords[0]} dong kak!` : 'Info linknya kak!') }}</span>
                  <span v-if="draft.autoLikeComment" class="bm-auto-like">Liked</span>
                </div>

                <div v-if="draft.sendPublicReply && firstPublicReply" class="bm-auto-comment bm-auto-comment--reply">
                  <strong>{{ brandHandlePreview }}</strong>
                  <span>{{ firstPublicReply }}</span>
                </div>
              </div>

              <!-- DM Flow Preview -->
              <div v-else class="bm-auto-phone__body bm-auto-dmthread">
                <!-- Opening DM Step -->
                <template v-if="draft.openingDmEnabled">
                  <div class="bm-auto-bubble bm-auto-bubble--bot">
                    {{ draft.openingDmText.trim() || 'Hey! Tap the button below and I will send your link right away.' }}
                  </div>
                  <div class="bm-auto-qr-row">
                    <span class="bm-auto-qr-pill">{{ draft.openingButtonText.trim() || 'Send me the link' }}</span>
                  </div>
                  <div class="bm-auto-bubble bm-auto-bubble--user">
                    {{ draft.openingButtonText.trim() || 'Send me the link' }}
                  </div>
                </template>

                <!-- Follow Gate Step -->
                <template v-if="draft.requireFollow">
                  <div class="bm-auto-bubble bm-auto-bubble--bot bm-auto-bubble--gate">
                    <small class="bm-auto-bubble__tag">If not following</small>
                    {{ draft.followPromptText.trim() || 'Please follow our account first, then tap "I\'m following!" to unlock your link.' }}
                  </div>
                  <div class="bm-auto-qr-row">
                    <span class="bm-auto-qr-pill">I'm following!</span>
                  </div>
                </template>

                <!-- Main DM Card -->
                <div class="bm-auto-dmcard">
                  <small v-if="previewUsesPlainLinks" class="bm-auto-dmcard__mode">
                    Full-text link delivery (exceeds card limit or channel has no card buttons)
                  </small>
                  <p class="bm-auto-dmcard__text">
                    {{ draft.dmText.trim() || 'Your automated DM message will appear here...' }}
                  </p>
                  <p v-if="draft.followUpText.trim()" class="bm-auto-dmcard__sub">
                    {{ draft.followUpText.trim() }}
                  </p>
                  <div v-if="previewButtons.length > 0 && !previewUsesPlainLinks" class="bm-auto-dmcard__btns">
                    <span v-for="(b, idx) in previewButtons" :key="`pbtn-${idx}`" class="bm-auto-dmcard__btn">
                      {{ b.title }}
                    </span>
                  </div>
                  <div v-else-if="previewButtons.length > 0" class="bm-auto-dmcard__plainlinks">
                    <span v-for="(b, idx) in previewButtons" :key="`plink-${idx}`">
                      [{{ b.title }}] {{ b.url || 'https://...' }}
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <!-- Interactive Comment Test Simulator -->
          <div class="bm-card bm-auto-sim">
            <h3>Test Comment Simulator</h3>
            <p class="bm-auto-hint">Dry-run your draft rules against a sample comment (no live DMs sent).</p>

            <div class="bm-auto-fields">
              <div>
                <label for="sim-text" class="bm-label">Sample comment or DM</label>
                <input
                  id="sim-text"
                  v-model="simComment"
                  type="text"
                  class="bm-input"
                  placeholder="e.g. MAU linknya kak!"
                  @keydown.enter.prevent="runSimulation"
                />
              </div>

              <div class="bm-auto-row-2">
                <div v-if="draft.triggerType === 'comment'">
                  <label for="sim-post" class="bm-label">Simulated Post ID</label>
                  <input
                    id="sim-post"
                    v-model="simPostId"
                    type="text"
                    class="bm-input"
                    placeholder="Optional post ID"
                  />
                </div>
                <div>
                  <label for="sim-follow" class="bm-label">Follower state</label>
                  <select id="sim-follow" v-model="simFollowerState" class="bm-select">
                    <option value="unknown">Unknown</option>
                    <option value="yes">Already follows</option>
                    <option value="no">Not following</option>
                  </select>
                </div>
              </div>

              <BmButton type="button" variant="secondary" :loading="simulating" @click="runSimulation">
                Run simulation
              </BmButton>

              <div v-if="simResult" class="bm-auto-simres">
                <div class="bm-auto-simres__head">
                  <BmBadge
                    :tone="simResult.spamBlocked ? 'danger' : simResult.matched ? 'success' : 'warning'"
                  >
                    {{
                      simResult.spamBlocked
                        ? 'BLOCKED AS SPAM'
                        : simResult.matched
                          ? 'WOULD SEND DM'
                          : 'SKIPPED (NO MATCH)'
                    }}
                  </BmBadge>
                </div>

                <template v-if="simResult.spamBlocked">
                  <p class="bm-auto-hint">
                    Matched spam keyword: <strong>{{ simResult.spamMatches[0]?.matchedKeyword }}</strong>. Comment would be hidden and no DM sent.
                  </p>
                </template>
                <template v-else-if="simResult.matched && simResult.matches[0]">
                  <p class="bm-auto-hint">
                    Step: <strong>{{ simResult.matches[0].openingStep ? 'Opening DM (2-Step)' : simResult.matches[0].gatedByFollow ? 'Follow Gate Prompt' : 'Main DM Card' }}</strong>
                    <template v-if="simResult.matches[0].matchedKeyword"> · Keyword: <code>{{ simResult.matches[0].matchedKeyword }}</code></template>
                    · Delay: <code>{{ simResult.matches[0].delaySeconds }}s</code>
                  </p>
                  <p v-if="simResult.matches[0].publicReplyText" class="bm-auto-hint">
                    Public reply: "{{ simResult.matches[0].publicReplyText }}"
                  </p>
                  <pre class="bm-auto-simres__pre">{{ simResult.matches[0].dm.displayText }}</pre>
                </template>
                <template v-else>
                  <p class="bm-auto-hint">
                    {{ simResult.skipped[0]?.reason || 'No rule matched this comment.' }}
                  </p>
                </template>
              </div>
            </div>
          </div>
        </aside>
      </section>

      <!-- Execution Logs Modal -->
      <BmModal
        :open="logsModalOpen"
        :wide="true"
        :title="`Execution logs: ${logsFlowName}`"
        @close="closeLogsModal"
      >
        <div v-if="loadingLogs" class="bm-auto-hint">Loading execution timeline...</div>
        <BmStateView
          v-else-if="logsEntries.length === 0"
          kind="empty"
          badge-text="No runs"
          title="No executions recorded yet"
          description="Once live comments or DMs match this automation, each delivery attempt and status appears here."
        />
        <div v-else class="bm-auto-logs">
          <article v-for="entry in logsEntries" :key="entry.id" class="bm-auto-logrow">
            <div class="bm-auto-logrow__top">
              <BmBadge :tone="entry.status === 'SUCCESS' ? 'success' : entry.status === 'FAILED' ? 'danger' : 'warning'">
                {{ entry.status }}
              </BmBadge>
              <strong class="bm-auto-logrow__trig">{{ entry.triggeredBy }}</strong>
              <time class="bm-auto-hint tabular-nums">{{ formatTimestamp(entry.timestamp) }}</time>
            </div>
            <p class="bm-auto-logrow__act">{{ entry.actionTaken }}</p>
          </article>
        </div>
      </BmModal>
    </div>
  </AppShell>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import AppShell from '@/components/layout/AppShell.vue';
import BmBadge from '@/components/common/designSystem/atoms/BmBadge.vue';
import BmButton from '@/components/common/designSystem/atoms/BmButton.vue';
import BmModal from '@/components/common/designSystem/atoms/BmModal.vue';
import BmStateView from '@/components/common/designSystem/atoms/BmStateView.vue';
import NetworkBadge from '@/components/common/designSystem/atoms/NetworkBadge.vue';
import { apiRequest } from '@/services/api';
import { useAppStore } from '@/stores/appStore';
import type {
  AutomationFlow,
  FlowDelayPreset,
  FlowDmButton,
  FlowKeywordMatchMode,
  FlowPostScope,
  FlowTemplate,
  FlowTriggerType,
  SmartLink
} from '@/types/api';

interface SelectableFlowPost {
  postId: string;
  network: string;
  title: string;
  format: string;
  contentKind: 'post' | 'reel' | 'story' | 'collab';
  publishedAt: string;
  thumbnailUrl: string | null;
  permalink: string | null;
  comments: number | null;
  likes: number | null;
}

interface WebhookChannelStatus {
  connected: boolean;
  handle: string | null;
  accountId: string | null;
  signingConfigured: boolean;
  accountWebhookSubscribed: boolean;
  webhookSubscribedAt: string | null;
}

interface WebhookStatusData {
  webhookReview?: Array<{ network: string; accountId: string; attemptedAt: string }>;
  flowsEnabled: boolean;
  instagramCallbackUrl: string;
  facebookCallbackUrl: string;
  verifyTokenConfigured: boolean;
  instagramSigningConfigured: boolean;
  facebookSigningConfigured: boolean;
  appSecretConfigured: boolean;
  connectedChannels: {
    instagram: WebhookChannelStatus;
    facebook: WebhookChannelStatus;
  };
  requiredSubscriptions: {
    instagram: string[];
    facebook: string[];
  };
}

interface SimulationResult {
  matched: boolean;
  spamBlocked: boolean;
  spamMatches: Array<{ id: string; name: string; matchedKeyword: string }>;
  matches: Array<{
    id: string;
    name: string;
    matchedKeyword: string | null;
    delaySeconds: number;
    openingStep: boolean;
    gatedByFollow: boolean;
    publicReplyText: string | null;
    autoLikeComment: boolean;
    dm: {
      structured: boolean;
      text: string;
      buttons: FlowDmButton[];
      quickReplies: Array<{ title: string; payload: string }>;
      displayText: string;
    };
  }>;
  skipped: Array<{ id: string; name: string; reason: string }>;
}

interface FlowDraftForm {
  name: string;
  network: 'instagram' | 'facebook' | 'tiktok';
  triggerType: FlowTriggerType;
  postScope: FlowPostScope;
  targetPostIds: string[];
  commentTrigger: 'all' | 'withKeywords';
  keywordMatchMode: FlowKeywordMatchMode;
  keywordsText: string;
  excludeKeywordsText: string;
  dmText: string;
  dmButtons: FlowDmButton[];
  openingDmEnabled: boolean;
  openingDmText: string;
  openingButtonText: string;
  followUpText: string;
  requireFollow: boolean;
  followPromptText: string;
  delayPreset: FlowDelayPreset;
  dedupePerUserPerPost: boolean;
  cooldownMinutes: number;
  sendPublicReply: boolean;
  publicReplies: string[];
  autoLikeComment: boolean;
  autoHideSpam: boolean;
  spamKeywordsText: string;
}

const store = useAppStore();

const loading = ref(true);
const savingFlow = ref(false);
const errorBanner = ref('');
const savedBanner = ref('');

const flows = ref<AutomationFlow[]>([]);
const flowTemplates = ref<FlowTemplate[]>([]);
const brandSmartLinks = ref<SmartLink[]>([]);
const webhookError = ref('');
const webhookStatus = ref<WebhookStatusData | null>(null);
const webhookDrawerOpen = ref(false);
const subscribingNet = ref<'instagram' | 'facebook' | null>(null);

let workspaceLoadSeq = 0;
let postsLoadSeq = 0;
let builderSessionId = 0;
let simulationRequestId = 0;

const builderOpen = ref(false);
const editingFlowId = ref<string | null>(null);
const previewMode = ref<'comment' | 'dm'>('dm');
const selectablePosts = ref<SelectableFlowPost[]>([]);
const loadingPosts = ref(false);
const manualPostIdInput = ref('');

const simComment = ref('');
const simPostId = ref('');
const simFollowerState = ref<'unknown' | 'yes' | 'no'>('unknown');
const simulating = ref(false);
const simResult = ref<SimulationResult | null>(null);

let logsRequestId = 0;
const logsModalOpen = ref(false);
const logsFlowName = ref('');
const loadingLogs = ref(false);
const logsEntries = ref<AutomationFlow['executions']>([]);

const firstSmartLinkUrl = computed(() => {
  const link = brandSmartLinks.value[0];
  if (!link) return '';
  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://voution.com';
  return `${origin}/bio/${link.slug}`;
});

function makeDefaultDraft(): FlowDraftForm {
  const defaultLink = firstSmartLinkUrl.value;
  return {
    name: '',
    network: 'instagram',
    triggerType: 'comment',
    postScope: 'any',
    targetPostIds: [],
    commentTrigger: 'withKeywords',
    keywordMatchMode: 'word',
    keywordsText: 'MAU, LINK, INFO',
    excludeKeywordsText: '',
    dmText: defaultLink
      ? 'Here is the link you requested! Tap the button below to open it.'
      : 'Thanks for your comment! How can we help?',
    dmButtons: defaultLink ? [{ title: 'Open link', url: defaultLink }] : [],
    openingDmEnabled: false,
    openingDmText: 'Hey! Tap the button below and I will send your link right away.',
    openingButtonText: 'Send me the link',
    followUpText: '',
    requireFollow: false,
    followPromptText: 'Please follow our account first, then tap "I\'m following!" to unlock your link.',
    delayPreset: 'casual',
    dedupePerUserPerPost: true,
    cooldownMinutes: 0,
    sendPublicReply: true,
    publicReplies: ['Sent to your DM!', 'Check your inbox now!'],
    autoLikeComment: false,
    autoHideSpam: false,
    spamKeywordsText: ''
  };
}

const draft = ref<FlowDraftForm>(makeDefaultDraft());

const webhookConfigSummary = computed<{ tone: 'success' | 'warning'; label: string }>(() => {
  const wh = webhookStatus.value;
  if (!wh) return { tone: 'warning', label: 'Checking config' };
  const igReady =
    wh.connectedChannels.instagram.connected &&
    wh.connectedChannels.instagram.signingConfigured &&
    wh.connectedChannels.instagram.accountWebhookSubscribed;
  const fbReady =
    wh.connectedChannels.facebook.connected &&
    wh.connectedChannels.facebook.signingConfigured &&
    wh.connectedChannels.facebook.accountWebhookSubscribed;
  if (wh.flowsEnabled && wh.verifyTokenConfigured && (igReady || fbReady)) {
    return { tone: 'success', label: 'Account subscribed' };
  }
  if (wh.verifyTokenConfigured && (wh.instagramSigningConfigured || wh.facebookSigningConfigured)) {
    return { tone: 'warning', label: 'Config OK (subscribe account)' };
  }
  return { tone: 'warning', label: 'Needs env setup' };
});

const ctaCardLimit = computed(() => {
  if (draft.value.network === 'instagram') return 160;
  if (draft.value.network === 'facebook') return 640;
  return 0;
});

const combinedMainDmLength = computed(() => {
  const parts = [draft.value.dmText.trim(), draft.value.followUpText.trim()].filter(Boolean);
  return parts.join('\n\n').length;
});

const ctaExceedsCardLimit = computed(
  () => previewButtons.value.length > 0 && ctaCardLimit.value > 0 && combinedMainDmLength.value > ctaCardLimit.value
);

const previewUsesPlainLinks = computed(
  () => previewButtons.value.length > 0 && (ctaCardLimit.value === 0 || ctaExceedsCardLimit.value)
);

const activeFlowsCount = computed(() => flows.value.filter((f) => f.status === 'ACTIVE').length);
const totalExecutionsCount = computed(() => flows.value.reduce((acc, f) => acc + (f.executionsCount || 0), 0));

const parsedKeywords = computed(() =>
  draft.value.keywordsText
    .split(',')
    .map((k) => k.trim())
    .filter(Boolean)
);

const firstPublicReply = computed(() => draft.value.publicReplies.map((r) => r.trim()).find(Boolean) || '');

const previewButtons = computed(() =>
  draft.value.dmButtons
    .filter((b) => b.title.trim())
    .map((b) => ({ title: b.title.trim(), url: b.url.trim() }))
);

const previewSelectedPost = computed(() => {
  if (draft.value.postScope === 'specific' && draft.value.targetPostIds.length > 0) {
    return selectablePosts.value.find((p) => p.postId === draft.value.targetPostIds[0]) || null;
  }
  return selectablePosts.value[0] || null;
});

const brandHandlePreview = computed(() => {
  if (draft.value.network === 'instagram' && webhookStatus.value?.connectedChannels.instagram.handle) {
    return webhookStatus.value.connectedChannels.instagram.handle;
  }
  if (draft.value.network === 'facebook' && webhookStatus.value?.connectedChannels.facebook.handle) {
    return webhookStatus.value.connectedChannels.facebook.handle;
  }
  return store.activeBrand?.name || '@yourbrand';
});

function formatTriggerLabel(t?: FlowTriggerType): string {
  if (t === 'dm_keyword') return 'Keyword DM';
  if (t === 'story_reply') return 'Story reply';
  if (t === 'story_mention') return 'Story mention';
  if (t === 'spam_guard') return 'Spam auto-hide';
  return 'Comment-to-DM';
}

function formatDelayLabel(d?: FlowDelayPreset): string {
  if (d === 'casual') return '15-45s';
  if (d === 'human') return '1-3m';
  if (d === 'relaxed') return '5-10m';
  return 'Instant';
}

function formatMatchMode(m?: FlowKeywordMatchMode): string {
  if (m === 'exact') return 'Exact';
  if (m === 'word') return 'Word';
  return 'Contains';
}

function formatTimestamp(iso: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString();
}

async function loadWorkspaceData(): Promise<void> {
  const seq = ++workspaceLoadSeq;
  webhookError.value = '';
  const blogId = store.activeBlogId;
  if (!blogId) {
    flows.value = [];
    webhookStatus.value = null;
    brandSmartLinks.value = [];
    loading.value = false;
    return;
  }
  loading.value = true;
  errorBanner.value = '';
  try {
    void apiRequest<{ data: WebhookStatusData }>(`/api/v2/flows/webhook-status?blogId=${blogId}`)
      .then(({ data }) => {
        if (seq === workspaceLoadSeq && store.activeBlogId === blogId) webhookStatus.value = data;
      })
      .catch((err) => {
        if (seq !== workspaceLoadSeq || store.activeBlogId !== blogId) return;
        webhookStatus.value = null;
        webhookError.value = err instanceof Error ? err.message : 'Unable to load webhook status.';
      });
    const [flRes, tplRes, slRes] = await Promise.all([
      apiRequest<{ data: AutomationFlow[] }>(`/api/v2/flows?blogId=${blogId}`),
      apiRequest<{ data: FlowTemplate[] }>('/api/v2/flows/templates'),
      apiRequest<{ data: SmartLink[] }>(`/api/v2/smart-links/links/lite?blogId=${blogId}`).catch(() => ({ data: [] }))
    ]);
    if (seq !== workspaceLoadSeq || store.activeBlogId !== blogId) return;
    flows.value = flRes.data;
    flowTemplates.value = tplRes.data;
    brandSmartLinks.value = slRes.data;
  } catch (err) {
    if (seq !== workspaceLoadSeq || store.activeBlogId !== blogId) return;
    flows.value = [];
    brandSmartLinks.value = [];
    errorBanner.value = err instanceof Error ? err.message : 'Unable to load automations.';
  } finally {
    if (seq === workspaceLoadSeq) {
      loading.value = false;
    }
  }
}

async function subscribeChannelWebhook(network: 'instagram' | 'facebook'): Promise<void> {
  const blogId = store.activeBlogId;
  if (!blogId || subscribingNet.value) return;
  errorBanner.value = '';
  savedBanner.value = '';
  subscribingNet.value = network;
  try {
    const res = await apiRequest<{ data: { network: string; subscribedFields: string[]; webhookSubscribedAt: string } }>(
      '/api/v2/flows/webhook-subscribe',
      {
        method: 'POST',
        body: JSON.stringify({ blogId, network })
      }
    );
    if (store.activeBlogId !== blogId) return;
    savedBanner.value = `Enabled ${network} account webhook (${res.data.subscribedFields.join(', ')}).`;
    await loadWorkspaceData();
  } catch (err) {
    if (store.activeBlogId !== blogId) return;
    errorBanner.value = err instanceof Error ? err.message : `Unable to subscribe ${network} webhook.`;
  } finally {
    subscribingNet.value = null;
  }
}

async function loadSelectablePosts(): Promise<void> {
  const seq = ++postsLoadSeq;
  const reqBlogId = store.activeBlogId;
  const reqNetwork = draft.value.network;
  if (!reqBlogId) {
    selectablePosts.value = [];
    loadingPosts.value = false;
    return;
  }
  loadingPosts.value = true;
  try {
    const res = await apiRequest<{ data: SelectableFlowPost[] }>(
      `/api/v2/flows/posts?blogId=${reqBlogId}&network=${encodeURIComponent(reqNetwork)}`
    );
    if (seq !== postsLoadSeq || store.activeBlogId !== reqBlogId || draft.value.network !== reqNetwork) return;
    selectablePosts.value = res.data;
  } catch {
    if (seq !== postsLoadSeq || store.activeBlogId !== reqBlogId || draft.value.network !== reqNetwork) return;
    selectablePosts.value = [];
  } finally {
    if (seq === postsLoadSeq) {
      loadingPosts.value = false;
    }
  }
}

function onChannelChange(): void {
  simulationRequestId++;
  simulating.value = false;
  manualPostIdInput.value = '';
  if (draft.value.network !== 'instagram') draft.value.requireFollow = false;
  draft.value.targetPostIds = [];
  simPostId.value = '';
  selectablePosts.value = [];
  simResult.value = null;
  void loadSelectablePosts();
}

function openNewBuilder(): void {
  builderSessionId += 1;
  simulating.value = false;
  errorBanner.value = '';
  savedBanner.value = '';
  editingFlowId.value = null;
  draft.value = makeDefaultDraft();
  simResult.value = null;
  simComment.value = '';
  simPostId.value = '';
  builderOpen.value = true;
  void loadSelectablePosts();
}

function openEditBuilder(fl: AutomationFlow): void {
  builderSessionId += 1;
  simulating.value = false;
  errorBanner.value = '';
  savedBanner.value = '';
  editingFlowId.value = fl.id;
  const existingButtons: FlowDmButton[] = Array.isArray(fl.dmButtons)
    ? fl.dmButtons.map((b) => ({ title: b.title, url: b.url }))
    : fl.buttonUrl
      ? [{ title: fl.buttonText || 'Open link', url: fl.buttonUrl }]
      : [];
  draft.value = {
    name: fl.name,
    network: fl.network,
    triggerType: fl.triggerType || 'comment',
    postScope: fl.postScope || 'any',
    targetPostIds: [...(fl.targetPostIds || [])],
    commentTrigger: fl.commentTrigger,
    keywordMatchMode: fl.keywordMatchMode || 'contains',
    keywordsText: (fl.keywords || []).join(', '),
    excludeKeywordsText: (fl.excludeKeywords || []).join(', '),
    dmText: fl.dmText || '',
    dmButtons: existingButtons,
    openingDmEnabled: Boolean(fl.openingDmEnabled),
    openingDmText: fl.openingDmText || 'Hey! Tap the button below and I will send your link right away.',
    openingButtonText: fl.openingButtonText || 'Send me the link',
    followUpText: fl.followUpText || '',
    requireFollow: fl.network === 'instagram' && Boolean(fl.requireFollow),
    followPromptText: fl.followPromptText || '',
    delayPreset: fl.delayPreset || 'instant',
    dedupePerUserPerPost: Boolean(fl.dedupePerUserPerPost),
    cooldownMinutes: fl.cooldownMinutes || 0,
    sendPublicReply: Boolean(fl.sendPublicReply),
    publicReplies: fl.publicReplies?.length ? [...fl.publicReplies] : ['Sent to your DM!'],
    autoLikeComment: Boolean(fl.autoLikeComment),
    autoHideSpam: Boolean(fl.autoHideSpam),
    spamKeywordsText: (fl.spamKeywords || []).join(', ')
  };
  simResult.value = null;
  simComment.value = '';
  simPostId.value = fl.targetPostIds?.[0] || '';
  builderOpen.value = true;
  void loadSelectablePosts();
}

function applyTemplate(tpl: FlowTemplate): void {
  builderSessionId += 1;
  simulating.value = false;
  errorBanner.value = '';
  savedBanner.value = '';
  editingFlowId.value = null;
  const fallbackUrl = firstSmartLinkUrl.value;
  const buttons: FlowDmButton[] =
    tpl.dmButtons && tpl.dmButtons.length > 0
      ? tpl.dmButtons.map((b) => ({ title: b.title, url: b.url || fallbackUrl }))
      : tpl.triggerType === 'spam_guard'
        ? []
        : [{ title: tpl.buttonText || 'Open link', url: fallbackUrl }];
  draft.value = {
    name: tpl.name,
    network: tpl.network,
    triggerType: tpl.triggerType || 'comment',
    postScope: tpl.postScope || 'any',
    targetPostIds: [],
    commentTrigger: tpl.commentTrigger,
    keywordMatchMode: tpl.keywordMatchMode || 'word',
    keywordsText: (tpl.keywords || []).join(', '),
    excludeKeywordsText: (tpl.excludeKeywords || []).join(', '),
    dmText: tpl.dmText,
    dmButtons: buttons,
    openingDmEnabled: Boolean(tpl.openingDmEnabled),
    openingDmText: tpl.openingDmText || 'Hey! Tap the button below and I will send your link right away.',
    openingButtonText: tpl.openingButtonText || 'Send me the link',
    followUpText: '',
    requireFollow: tpl.network === 'instagram' && Boolean(tpl.requireFollow),
    followPromptText: tpl.followPromptText || 'Please follow our account first, then tap "I\'m following!" to unlock your link.',
    delayPreset: tpl.delayPreset || 'casual',
    dedupePerUserPerPost: tpl.dedupePerUserPerPost ?? true,
    cooldownMinutes: tpl.cooldownMinutes ?? 0,
    sendPublicReply: Boolean(tpl.sendPublicReply ?? tpl.publicReplies?.length),
    publicReplies: tpl.publicReplies?.length ? [...tpl.publicReplies] : ['Sent to your DM!'],
    autoLikeComment: Boolean(tpl.autoLikeComment),
    autoHideSpam: Boolean(tpl.autoHideSpam),
    spamKeywordsText: (tpl.spamKeywords || []).join(', ')
  };
  simResult.value = null;
  simComment.value = '';
  simPostId.value = '';
  builderOpen.value = true;
  void loadSelectablePosts();
}

function closeBuilder(): void {
  builderSessionId += 1;
  simulating.value = false;
  builderOpen.value = false;
  editingFlowId.value = null;
  simResult.value = null;
}

function toggleTargetPost(postId: string): void {
  const idx = draft.value.targetPostIds.indexOf(postId);
  if (idx >= 0) {
    draft.value.targetPostIds.splice(idx, 1);
  } else {
    draft.value.targetPostIds.push(postId);
    if (!simPostId.value) simPostId.value = postId;
  }
}

function addManualPostId(): void {
  const clean = manualPostIdInput.value.trim();
  if (!clean) return;
  if (!draft.value.targetPostIds.includes(clean)) {
    draft.value.targetPostIds.push(clean);
  }
  if (!simPostId.value) simPostId.value = clean;
  manualPostIdInput.value = '';
}

function insertSmartLinkButton(): void {
  if (!firstSmartLinkUrl.value) return;
  if (draft.value.dmButtons.length === 0) {
    draft.value.dmButtons.push({ title: 'Open link', url: firstSmartLinkUrl.value });
  } else {
    const emptyIdx = draft.value.dmButtons.findIndex((b) => !b.url.trim());
    if (emptyIdx >= 0) {
      draft.value.dmButtons[emptyIdx].url = firstSmartLinkUrl.value;
    } else if (draft.value.dmButtons.length < 3) {
      draft.value.dmButtons.push({ title: 'Open link', url: firstSmartLinkUrl.value });
    }
  }
}

function buildPayloadFromDraft(): Record<string, unknown> {
  const keywords = draft.value.keywordsText
    .split(',')
    .map((k) => k.trim())
    .filter(Boolean);
  const excludeKeywords = draft.value.excludeKeywordsText
    .split(',')
    .map((k) => k.trim())
    .filter(Boolean);
  const spamKeywords = draft.value.spamKeywordsText
    .split(',')
    .map((k) => k.trim())
    .filter(Boolean);
  const publicReplies = draft.value.publicReplies.map((r) => r.trim()).filter(Boolean);
  if (draft.value.triggerType !== 'spam_guard' && draft.value.dmButtons.some((b) => !b.url.trim())) {
    throw new Error('Enter a URL for each CTA button or remove the button.');
  }
  const cleanButtons = draft.value.dmButtons
    .filter((b) => b.title.trim() || b.url.trim())
    .map((b) => ({ title: b.title.trim() || 'Open link', url: b.url.trim() }));

  return {
    blogId: store.activeBlogId,
    name: draft.value.name.trim(),
    network: draft.value.network,
    triggerType: draft.value.triggerType,
    postScope: draft.value.triggerType === 'comment' ? draft.value.postScope : 'any',
    targetPostIds: draft.value.triggerType === 'comment' && draft.value.postScope === 'specific' ? draft.value.targetPostIds : [],
    commentTrigger: draft.value.commentTrigger,
    keywordMatchMode: draft.value.keywordMatchMode,
    keywords,
    excludeKeywords,
    dmText: draft.value.triggerType === 'spam_guard' ? 'Spam guard (auto-hide only)' : draft.value.dmText.trim(),
    dmButtons: draft.value.triggerType === 'spam_guard' ? [] : cleanButtons,
    buttonText: cleanButtons[0]?.title || 'Open link',
    buttonUrl: cleanButtons[0]?.url || '',
    openingDmEnabled: draft.value.triggerType === 'spam_guard' ? false : draft.value.openingDmEnabled,
    openingDmText: draft.value.openingDmText.trim(),
    openingButtonText: draft.value.openingButtonText.trim(),
    followUpText: draft.value.followUpText.trim(),
    requireFollow: draft.value.triggerType === 'spam_guard' ? false : draft.value.requireFollow,
    followPromptText: draft.value.followPromptText.trim(),
    delayPreset: draft.value.delayPreset,
    dedupePerUserPerPost: draft.value.dedupePerUserPerPost,
    cooldownMinutes: Number(draft.value.cooldownMinutes) || 0,
    sendPublicReply: draft.value.triggerType === 'comment' && draft.value.sendPublicReply,
    publicReplies,
    autoLikeComment: draft.value.triggerType === 'comment' && draft.value.autoLikeComment,
    autoHideSpam: draft.value.triggerType === 'spam_guard' || (draft.value.triggerType === 'comment' && draft.value.autoHideSpam),
    spamKeywords: draft.value.triggerType === 'spam_guard' ? keywords : spamKeywords
  };
}

async function saveFlow(): Promise<void> {
  errorBanner.value = '';
  savedBanner.value = '';
  if (!draft.value.name.trim()) {
    errorBanner.value = 'Please enter a name for this automation.';
    return;
  }
  if (draft.value.triggerType !== 'spam_guard' && !draft.value.dmText.trim()) {
    errorBanner.value = 'Please enter the automated DM message.';
    return;
  }
  if (draft.value.triggerType === 'comment' && draft.value.postScope === 'specific' && draft.value.targetPostIds.length === 0) {
    errorBanner.value = 'Select at least one post/Reel or switch to "Any post or Reel".';
    return;
  }
  const savedName = draft.value.name.trim();
  const saveSessionId = builderSessionId;
  const targetFlowId = editingFlowId.value;
  savingFlow.value = true;
  try {
    const payload = buildPayloadFromDraft();
    if (targetFlowId) {
      await apiRequest(`/api/v2/flows/${encodeURIComponent(targetFlowId)}`, {
        method: 'PATCH',
        body: JSON.stringify(payload)
      });
      savedBanner.value = `Updated automation "${savedName}".`;
    } else {
      await apiRequest('/api/v2/flows', {
        method: 'POST',
        body: JSON.stringify(payload)
      });
      savedBanner.value = `Created and activated "${savedName}".`;
    }
    if (builderSessionId === saveSessionId) {
      closeBuilder();
    }
    await loadWorkspaceData();
  } catch (err) {
    errorBanner.value = err instanceof Error ? err.message : 'Unable to save automation.';
  } finally {
    savingFlow.value = false;
  }
}

async function duplicateFlow(fl: AutomationFlow): Promise<void> {
  openEditBuilder(fl);
  editingFlowId.value = null;
  draft.value.name = `${fl.name} (Copy)`;
}

async function toggleFlowStatus(fl: AutomationFlow): Promise<void> {
  errorBanner.value = '';
  savedBanner.value = '';
  try {
    await apiRequest(`/api/v2/flows/${encodeURIComponent(fl.id)}/status`, {
      method: 'PATCH',
      body: JSON.stringify({})
    });
    await loadWorkspaceData();
  } catch (err) {
    errorBanner.value = err instanceof Error ? err.message : 'Unable to update automation status.';
  }
}

async function deleteFlow(fl: AutomationFlow): Promise<void> {
  errorBanner.value = '';
  savedBanner.value = '';
  try {
    await apiRequest(`/api/v2/flows/${encodeURIComponent(fl.id)}`, { method: 'DELETE' });
    savedBanner.value = `Deleted automation "${fl.name}".`;
    await loadWorkspaceData();
  } catch (err) {
    errorBanner.value = err instanceof Error ? err.message : 'Unable to delete automation.';
  }
}

function closeLogsModal(): void {
  logsRequestId += 1;
  logsModalOpen.value = false;
  loadingLogs.value = false;
  logsEntries.value = [];
}

async function openLogsModal(fl: AutomationFlow): Promise<void> {
  const requestId = ++logsRequestId;
  logsEntries.value = [];
  logsFlowName.value = fl.name;
  logsModalOpen.value = true;
  loadingLogs.value = true;
  try {
    const res = await apiRequest<{ data: AutomationFlow['executions'] }>(
      `/api/v2/flows/${encodeURIComponent(fl.id)}/executions/timeline`
    );
    if (requestId === logsRequestId) logsEntries.value = res.data;
  } catch {
    if (requestId === logsRequestId) logsEntries.value = fl.executions || [];
  } finally {
    if (requestId === logsRequestId) loadingLogs.value = false;
  }
}

async function runSimulation(): Promise<void> {
  const sampleText = simComment.value.trim();
  if (!sampleText) {
    errorBanner.value = 'Enter a sample comment or message to run the simulator.';
    return;
  }
  errorBanner.value = '';
  const sessionId = builderSessionId;
  const requestId = ++simulationRequestId;
  const isCurrent = () => sessionId === builderSessionId && requestId === simulationRequestId;
  simulating.value = true;
  try {
    const eventKind =
      draft.value.triggerType === 'spam_guard' ? 'comment' : draft.value.triggerType;
    const isFollower =
      simFollowerState.value === 'yes' ? true : simFollowerState.value === 'no' ? false : null;
    const res = await apiRequest<{ data: SimulationResult }>('/api/v2/flows/simulate', {
      method: 'POST',
      body: JSON.stringify({
        blogId: store.activeBlogId,
        network: draft.value.network,
        eventKind,
        text: sampleText,
        postId: simPostId.value.trim() || null,
        isFollower,
        isEdit: Boolean(editingFlowId.value),
        flowDraft: buildPayloadFromDraft()
      })
    });
    if (isCurrent()) simResult.value = res.data;
  } catch (err) {
    if (isCurrent()) {
      errorBanner.value = err instanceof Error ? err.message : 'Simulation failed.';
    }
  } finally {
    if (isCurrent()) simulating.value = false;
  }
}

async function copyText(val: string, label: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(val);
    savedBanner.value = `Copied ${label} to clipboard.`;
  } catch {
    errorBanner.value = `Unable to copy ${label}; select and copy it manually.`;
  }
}

watch(
  () => store.activeBlogId,
  () => {
    flows.value = [];
    webhookStatus.value = null;
    brandSmartLinks.value = [];
    selectablePosts.value = [];
    errorBanner.value = '';
    savedBanner.value = '';
    closeLogsModal();
    closeBuilder();
    void loadWorkspaceData();
  }
);

onMounted(() => {
  void loadWorkspaceData();
});
</script>

<style scoped>
.bm-auto-head-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}

.bm-auto-stats {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
  margin-bottom: 18px;
}

.bm-auto-stat {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 14px 16px;
}

.bm-auto-stat__label {
  font-size: 0.78rem;
  color: var(--bm-muted);
}

.bm-auto-stat__val {
  font-size: 1.15rem;
  font-weight: 700;
  color: var(--bm-ink);
}

.bm-auto-webhook {
  padding: 18px;
  margin-bottom: 20px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.bm-auto-webhook__head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
}

.bm-auto-webhook__head h2 {
  margin: 0 0 4px;
  font-size: 1rem;
}

.bm-auto-link {
  font-size: 0.82rem;
  color: var(--bm-accent);
  text-decoration: none;
  font-weight: 600;
  white-space: nowrap;
}

.bm-auto-webhook__grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.bm-auto-webhook__urlbox {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 12px;
  border-radius: 10px;
  border: 1px solid var(--bm-divider);
  background: var(--bm-surface-alt, rgba(255, 255, 255, 0.02));
}

.bm-auto-copyrow {
  display: flex;
  align-items: center;
  gap: 8px;
  justify-content: space-between;
}

.bm-auto-copyrow code {
  font-size: 0.78rem;
  overflow-x: auto;
  word-break: break-all;
}

.bm-auto-webhook__checks {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.bm-auto-webhook__subrow {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 4px;
}

.bm-auto-charcount {
  margin-top: 4px;
}

.bm-auto-charcount.is-over {
  color: #f5b841;
  font-weight: 600;
}

.bm-auto-section {
  margin-bottom: 24px;
}

.bm-auto-section__head {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 12px;
  margin-bottom: 12px;
}

.bm-auto-section__head h2 {
  margin: 0;
  font-size: 1.05rem;
}

.bm-auto-hint {
  font-size: 0.8rem;
  color: var(--bm-muted);
  margin: 0;
}

.bm-auto-tpl-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(250px, 1fr));
  gap: 12px;
}

.bm-auto-tpl {
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.bm-auto-tpl__top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.bm-auto-tpl h3 {
  margin: 0;
  font-size: 0.94rem;
}

.bm-auto-tpl p {
  margin: 0;
  font-size: 0.82rem;
  color: var(--bm-muted);
  flex: 1;
}

.bm-auto-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.bm-auto-list {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(360px, 1fr));
  gap: 14px;
}

.bm-auto-card {
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.bm-auto-card__head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 10px;
}

.bm-auto-card__title {
  display: flex;
  align-items: center;
  gap: 10px;
}

.bm-auto-card__title h3 {
  margin: 0;
  font-size: 0.96rem;
}

.bm-auto-card__copy {
  margin: 0;
  font-size: 0.86rem;
  color: var(--bm-ink);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.bm-auto-card__foot {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  padding-top: 10px;
  border-top: 1px solid var(--bm-divider);
  flex-wrap: wrap;
}

.bm-auto-runs {
  font-size: 0.82rem;
  color: var(--bm-muted);
  font-weight: 600;
}

.bm-auto-card__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

/* Split-Screen Builder */
.bm-auto-builder {
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(320px, 0.85fr);
  gap: 20px;
  align-items: start;
}

.bm-auto-builder__steps {
  display: flex;
  flex-direction: column;
}

.bm-auto-step {
  padding: 18px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.bm-auto-step__head {
  display: flex;
  align-items: flex-start;
  gap: 12px;
}

.bm-auto-step__num {
  width: 28px;
  height: 28px;
  border-radius: 8px;
  background: var(--bm-accent);
  color: #0b0d0e;
  font-weight: 800;
  font-size: 0.84rem;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.bm-auto-step__head h2 {
  margin: 0 0 2px;
  font-size: 0.98rem;
}

.bm-auto-connector {
  width: 2px;
  height: 18px;
  margin: 0 auto;
  background: var(--bm-divider);
}

.bm-auto-fields {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.bm-auto-row-2 {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.bm-auto-seg {
  display: inline-flex;
  border: 1px solid var(--bm-divider);
  border-radius: 9px;
  padding: 3px;
  gap: 4px;
  background: var(--bm-surface-alt, rgba(255, 255, 255, 0.02));
}

.bm-auto-seg__btn {
  border: 0;
  background: transparent;
  color: var(--bm-muted);
  font-size: 0.82rem;
  font-weight: 600;
  padding: 6px 12px;
  border-radius: 7px;
  cursor: pointer;
}

.bm-auto-seg--sm .bm-auto-seg__btn {
  padding: 4px 10px;
  font-size: 0.76rem;
}

.bm-auto-seg__btn.is-active {
  background: var(--bm-accent);
  color: #0b0d0e;
}

.bm-auto-postscope {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.bm-auto-postpicker {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
  border-radius: 10px;
  border: 1px solid var(--bm-divider);
}

.bm-auto-postgrid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(112px, 1fr));
  gap: 8px;
  max-height: 250px;
  overflow-y: auto;
}

.bm-auto-posttile {
  border: 1px solid var(--bm-divider);
  border-radius: 8px;
  padding: 6px;
  background: transparent;
  color: var(--bm-ink);
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 6px;
  text-align: left;
}

.bm-auto-posttile.is-selected {
  border-color: var(--bm-accent);
  box-shadow: 0 0 0 1px var(--bm-accent);
}

.bm-auto-posttile__thumb {
  position: relative;
  aspect-ratio: 1;
  border-radius: 6px;
  overflow: hidden;
  background: rgba(255, 255, 255, 0.04);
  display: flex;
  align-items: center;
  justify-content: center;
}

.bm-auto-posttile__thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.bm-auto-posttile__ph {
  font-size: 0.7rem;
  font-weight: 700;
  color: var(--bm-muted);
}

.bm-auto-posttile__check {
  position: absolute;
  bottom: 4px;
  right: 4px;
  background: var(--bm-accent);
  color: #0b0d0e;
  font-size: 0.65rem;
  font-weight: 700;
  padding: 2px 6px;
  border-radius: 999px;
}

.bm-auto-posttile__title {
  font-size: 0.74rem;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.bm-auto-manualpost {
  display: flex;
  gap: 8px;
}

.bm-auto-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.bm-auto-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 8px;
  border-radius: 6px;
  border: 1px solid var(--bm-divider);
  font-size: 0.76rem;
}

.bm-auto-chip button {
  border: 0;
  background: transparent;
  color: var(--bm-muted);
  cursor: pointer;
  font-weight: 700;
}

.bm-auto-subbox {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
  border-radius: 10px;
  border: 1px solid var(--bm-divider);
}

.bm-auto-replyrow {
  display: flex;
  gap: 8px;
  align-items: center;
}

.bm-auto-cooldown {
  margin-top: 8px;
}

.bm-auto-buttons-editor {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.bm-auto-buttons-editor__head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.bm-auto-buttons-editor__tools {
  display: flex;
  gap: 6px;
}

.bm-auto-btnrow {
  display: grid;
  grid-template-columns: minmax(120px, 0.7fr) minmax(0, 1.3fr) auto;
  gap: 8px;
  align-items: center;
}

/* Sticky Right Preview + Simulator */
.bm-auto-builder__preview {
  position: sticky;
  top: 76px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.bm-auto-phonecard {
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.bm-auto-phonecard__head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}

.bm-auto-phone {
  border: 1px solid var(--bm-divider);
  border-radius: 18px;
  overflow: hidden;
  background: #0d1012;
  color: #f3f5f7;
}

.bm-auto-phone__bar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 10px 14px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  font-size: 0.82rem;
  font-weight: 600;
}

.bm-auto-phone__body {
  padding: 14px;
  min-height: 240px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.bm-auto-prev-post {
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 10px;
  overflow: hidden;
}

.bm-auto-prev-post img {
  width: 100%;
  max-height: 150px;
  object-fit: cover;
  display: block;
}

.bm-auto-prev-post__ph {
  height: 110px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(255, 255, 255, 0.04);
  color: #9ba5ad;
  font-size: 0.78rem;
}

.bm-auto-prev-post__cap {
  margin: 0;
  padding: 8px 10px;
  font-size: 0.76rem;
  color: #c8d0d6;
}

.bm-auto-comment {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 0.8rem;
  padding: 8px 10px;
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.05);
}

.bm-auto-comment--reply {
  margin-left: 18px;
  border-left: 2px solid var(--bm-accent);
}

.bm-auto-like {
  margin-left: auto;
  font-size: 0.7rem;
  color: var(--bm-accent);
  font-weight: 700;
}

.bm-auto-dmthread {
  gap: 8px;
}

.bm-auto-bubble {
  max-width: 88%;
  padding: 9px 12px;
  border-radius: 12px;
  font-size: 0.82rem;
  line-height: 1.4;
  white-space: pre-wrap;
}

.bm-auto-bubble--bot {
  align-self: flex-start;
  background: #1b2024;
  color: #f2f5f7;
}

.bm-auto-bubble--user {
  align-self: flex-end;
  background: var(--bm-accent);
  color: #0b0d0e;
  font-weight: 600;
}

.bm-auto-bubble--gate {
  border: 1px dashed rgba(245, 184, 65, 0.6);
}

.bm-auto-bubble__tag {
  display: block;
  font-size: 0.68rem;
  color: #f5b841;
  margin-bottom: 3px;
  font-weight: 700;
}

.bm-auto-qr-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.bm-auto-qr-pill {
  font-size: 0.76rem;
  padding: 5px 11px;
  border-radius: 999px;
  border: 1px solid var(--bm-accent);
  color: var(--bm-accent);
  font-weight: 600;
}

.bm-auto-dmcard {
  border-radius: 12px;
  background: #1b2024;
  border: 1px solid rgba(255, 255, 255, 0.1);
  overflow: hidden;
  max-width: 92%;
}

.bm-auto-dmcard__text {
  margin: 0;
  padding: 10px 12px;
  font-size: 0.82rem;
  line-height: 1.4;
  white-space: pre-wrap;
}

.bm-auto-dmcard__sub {
  margin: 0;
  padding: 0 12px 10px;
  font-size: 0.76rem;
  color: #9ba5ad;
}

.bm-auto-dmcard__btns {
  display: flex;
  flex-direction: column;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
}

.bm-auto-dmcard__btn {
  padding: 9px 12px;
  text-align: center;
  font-size: 0.8rem;
  font-weight: 700;
  color: var(--bm-accent);
  border-top: 1px solid rgba(255, 255, 255, 0.06);
}

.bm-auto-dmcard__btn:first-child {
  border-top: 0;
}

.bm-auto-dmcard__mode {
  display: block;
  padding: 6px 12px 0;
  font-size: 0.68rem;
  font-weight: 700;
  color: #f5b841;
}

.bm-auto-dmcard__plainlinks {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 12px 10px;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
  font-size: 0.75rem;
  color: var(--bm-accent);
  word-break: break-all;
}

.bm-auto-sim {
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.bm-auto-sim h3 {
  margin: 0;
  font-size: 0.94rem;
}

.bm-auto-simres {
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid var(--bm-divider);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.bm-auto-simres__pre {
  margin: 0;
  padding: 8px;
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.03);
  font-size: 0.76rem;
  white-space: pre-wrap;
  word-break: break-word;
}

.bm-auto-logs {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 60vh;
  overflow-y: auto;
}

.bm-auto-logrow {
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid var(--bm-divider);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.bm-auto-logrow__top {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.bm-auto-logrow__trig {
  font-size: 0.84rem;
  flex: 1;
}

.bm-auto-logrow__act {
  margin: 0;
  font-size: 0.82rem;
  color: var(--bm-muted);
}

@media (max-width: 1024px) {
  .bm-auto-stats {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .bm-auto-webhook__grid {
    grid-template-columns: 1fr;
  }
  .bm-auto-builder {
    grid-template-columns: 1fr;
  }
  .bm-auto-builder__preview {
    position: static;
  }
}

@media (max-width: 640px) {
  .bm-auto-stats,
  .bm-auto-row-2,
  .bm-auto-btnrow {
    grid-template-columns: 1fr;
  }
  .bm-auto-list {
    grid-template-columns: 1fr;
  }
}
</style>
