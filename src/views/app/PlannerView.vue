<template>
  <AppShell class="bm-shell--editorial">
    <div class="bm-workspace-page bm-planner-page">
      <!-- Meta-Style Single-Scroll Voution Content Composer -->
      <section v-if="composerOpen" class="vm-composer" aria-label="Create post">
        <header class="vm-topbar">
          <div class="vm-topbar__left">
            <button type="button" class="vm-back" @click="composerOpen = false">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>
              <span>Calendar</span>
            </button>
            <span class="vm-topbar__sep" aria-hidden="true">/</span>
            <h1 class="vm-topbar__title">Create post</h1>
            <span class="vm-status-pill" :class="{ 'vm-status-pill--live': !scheduleEnabled }">
              {{ !scheduleEnabled ? 'Publish now' : postForm.requestReview ? 'Review draft' : 'Scheduled' }}
            </span>
          </div>
          <div class="vm-topbar__right">
            <button type="button" class="vm-btn vm-mobile-prev" @click="scrollToStudioPreview">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>
              <span>Preview</span>
            </button>
          </div>
        </header>

        <div v-if="remixHint" class="bm-remix-banner" role="status">
          <span>{{ remixHint }}</span>
          <button type="button" class="bm-remix-banner__close" aria-label="Dismiss hint" @click="remixHint = ''">✕</button>
        </div>

        <div class="vm-split">
          <!-- LEFT COLUMN: Single-Scroll Form + Permanently Pinned Action Footer -->
          <div class="vm-left">
            <div class="vm-left__scroll">
              <!-- Card 1: Post to (Channels & Formats) -->
              <section class="vm-card">
                <div class="vm-card__head">
                  <h2 class="vm-card__title">Post to</h2>
                  <span class="vm-muted tabular-nums">{{ postForm.networks.length }} selected</span>
                </div>

                <button
                  type="button"
                  class="vm-dest-trigger"
                  :aria-expanded="channelsDropdownOpen"
                  @click="channelsDropdownOpen = !channelsDropdownOpen"
                >
                  <span class="vm-dest-trigger__main">
                    <span v-if="postForm.networks.length > 0" class="vm-dest-badges">
                      <NetworkBadge v-for="net in postForm.networks.slice(0, 4)" :key="`hdr-${net}`" :network="net" />
                    </span>
                    <span class="vm-dest-trigger__text">{{ destinationsSummary }}</span>
                  </span>
                  <svg class="vm-chev" :class="{ 'vm-chev--open': channelsDropdownOpen }" viewBox="0 0 24 24" aria-hidden="true">
                    <path d="m6 9 6 6 6-6"/>
                  </svg>
                </button>

                <!-- Quick 1-click format switcher always visible -->
                <div v-if="postForm.networks.length > 0 && (hasVerticalVideoChannel || hasStoryChannel)" class="vm-quick-formats">
                  <span class="vm-quick-formats__label">Format</span>
                  <div class="vm-quick-formats__pills">
                    <button
                      type="button"
                      class="bm-format-chip"
                      :class="{ 'bm-format-chip--active': activeQuickFormat === 'FEED' }"
                      @click="applyQuickFormat('FEED')"
                    >
                      Feed / Carousel
                    </button>
                    <button
                      v-if="hasVerticalVideoChannel"
                      type="button"
                      class="bm-format-chip"
                      :class="{ 'bm-format-chip--active': activeQuickFormat === 'REELS' }"
                      @click="applyQuickFormat('REELS')"
                    >
                      Reels / Shorts
                    </button>
                    <button
                      v-if="hasStoryChannel"
                      type="button"
                      class="bm-format-chip"
                      :class="{ 'bm-format-chip--active': activeQuickFormat === 'STORY' }"
                      @click="applyQuickFormat('STORY')"
                    >
                      Story 9:16
                    </button>
                  </div>
                </div>

                <!-- Expandable multi-channel + per-channel format list -->
                <div v-if="channelsDropdownOpen" class="vm-channel-drawer">
                  <div v-for="net in composerNetworks" :key="`row-${net}`" class="vm-channel-row">
                    <label :for="`net-${net}`" class="vm-channel-row__check">
                      <input :id="`net-${net}`" v-model="postForm.networks" type="checkbox" :value="net" />
                      <NetworkBadge :network="net" />
                      <span class="vs-cap">{{ net }}</span>
                    </label>
                    <select
                      class="vm-channel-row__select"
                      :aria-label="`Format for ${net}`"
                      :disabled="!postForm.networks.includes(net)"
                      :value="effectiveFormatFor(net)"
                      @change="handleNetworkFormatSelect(net, ($event.target as HTMLSelectElement).value as SocialPostFormat)"
                    >
                      <option
                        v-for="opt in formatOptionsFor(net)"
                        :key="`${net}-${opt.value}`"
                        :value="opt.value"
                      >
                        {{ opt.label }}
                      </option>
                    </select>
                  </div>
                </div>
              </section>

              <!-- Card 2: Media (Vertical Drag-Reorder List + Multi-Select + Auto-Thumb + Cover Picker) -->
              <section
                class="vm-card vm-media-card"
                :class="{ 'vm-media-card--drag': draggingMedia }"
                @dragover.prevent="onMediaCardDragOver"
                @dragleave.prevent="onMediaCardDragLeave"
                @drop.prevent="handleMediaDrop"
              >
                <div class="vm-card__head">
                  <h2 class="vm-card__title">Media</h2>
                  <span class="vm-muted tabular-nums">
                    {{ postForm.media.length }} {{ postForm.media.length === 1 ? 'file' : 'files' }} ·
                    {{
                      mediaCaps?.backend === 'vps' || mediaCaps?.multipartSupported
                        ? 'Up to 1 GB'
                        : 'Up to 1 MB'
                    }}
                  </span>
                </div>
                <p class="vm-card__sub">
                  Share photos, videos, or PDFs. Up to 10 photos on Instagram, 35 on TikTok. Drag rows to reorder.
                </p>

                <input
                  id="post-media"
                  ref="mediaFileInputEl"
                  type="file"
                  multiple
                  accept="image/png,image/jpeg,image/webp,image/gif,video/mp4,video/webm,video/quicktime,application/pdf"
                  hidden
                  @change="handleMediaFileChange"
                />

                <div v-if="uploadingMedia" class="bm-upload-progress" role="status">
                  <span>{{ uploadStatusText || 'Uploading media...' }} ({{ uploadProgressPct }}%)</span>
                  <div class="bm-upload-bar">
                    <div class="bm-upload-bar__fill" :style="{ width: `${uploadProgressPct}%` }"></div>
                  </div>
                  <button
                    v-if="activeMultipartAbort"
                    type="button"
                    class="bm-slot-del"
                    @click="cancelMultipartUpload"
                  >
                    Cancel
                  </button>
                </div>

                <!-- Meta-style clean vertical media rows -->
                <div v-if="postForm.media.length > 0" class="vm-media-list">
                  <div
                    v-for="(m, mIdx) in postForm.media"
                    :key="`${m.id || m.url}-${mIdx}`"
                    class="vm-media-row"
                    :class="{
                      'vm-media-row--active': previewSlideIndex === mIdx,
                      'vm-media-row--dragging': draggedMediaIdx === mIdx,
                      'vm-media-row--drop-target': dragOverMediaIdx === mIdx && draggedMediaIdx !== mIdx
                    }"
                    draggable="true"
                    @click="previewSlideIndex = mIdx"
                    @dragstart="onMediaRowDragStart(mIdx, $event)"
                    @dragover.prevent="onMediaRowDragOver(mIdx, $event)"
                    @drop.prevent.stop="onMediaRowDrop(mIdx, $event)"
                    @dragend="onMediaRowDragEnd"
                  >
                    <span class="vm-grip" title="Drag to reorder" aria-hidden="true">
                      <svg viewBox="0 0 16 16"><circle cx="5.5" cy="3.5" r="1.1"/><circle cx="10.5" cy="3.5" r="1.1"/><circle cx="5.5" cy="8" r="1.1"/><circle cx="10.5" cy="8" r="1.1"/><circle cx="5.5" cy="12.5" r="1.1"/><circle cx="10.5" cy="12.5" r="1.1"/></svg>
                    </span>

                    <div class="vm-media-row__thumbwrap">
                      <img
                        v-if="mediaThumbSrc(m)"
                        :src="mediaThumbSrc(m)"
                        :alt="`${m.title || m.type} thumbnail`"
                        class="vm-media-row__thumb"
                        @load="recordMediaDimensions(m, $event)"
                      />
                      <span v-else class="vm-media-row__thumb vm-media-row__thumb--empty">
                        {{ m.type === 'DOCUMENT' ? 'PDF' : m.type === 'VIDEO' ? 'VID' : 'IMG' }}
                      </span>
                      <span v-if="postForm.media.length > 1" class="vm-media-row__idx tabular-nums">{{ mIdx + 1 }}</span>
                    </div>

                    <div class="vm-media-row__meta">
                      <strong class="tabular-nums" :title="m.title || m.url">
                        {{ localMediaDims[mediaThumbKey(m)] || m.title || m.type }}
                      </strong>
                      <small>
                        <span v-if="localMediaDims[mediaThumbKey(m)] && m.title" class="vm-media-row__fname">{{ m.title }}</span>
                        <span v-else>{{ m.type === 'VIDEO' ? 'Video' : m.type === 'DOCUMENT' ? 'PDF' : 'Photo' }}</span>
                        <template v-if="m.customThumbnail"> · Custom cover</template>
                        <template v-else-if="m.transcoded"> · H.264 ready</template>
                        <template v-else-if="m.type === 'VIDEO' && (m.processingStatus === 'queued' || m.processingStatus === 'processing')"> · Optimizing...</template>
                      </small>
                    </div>

                    <div class="vm-media-row__actions">
                      <button
                        v-if="m.type === 'VIDEO'"
                        type="button"
                        class="vm-icon-btn"
                        :class="{ 'vm-icon-btn--active': coverPickerIndex === mIdx }"
                        :title="coverPickerIndex === mIdx ? 'Close cover picker' : 'Choose video cover / thumbnail'"
                        :aria-label="coverPickerIndex === mIdx ? 'Close cover picker' : 'Choose video cover'"
                        @click.stop="openCoverPicker(mIdx)"
                      >
                        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>
                      </button>
                      <button
                        v-if="m.type === 'VIDEO' && m.id && m.processingStatus === 'error'"
                        type="button"
                        class="vm-icon-btn"
                        title="Retry video processing"
                        aria-label="Retry video processing"
                        :disabled="processingMediaId === m.id"
                        @click.stop="processAttachedVideo(m)"
                      >
                        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.6-6.4L21 8m0-5v5h-5"/></svg>
                      </button>
                      <template v-if="postForm.media.length > 1">
                        <button
                          type="button"
                          class="vm-icon-btn"
                          :disabled="mIdx === 0"
                          title="Move up"
                          aria-label="Move up"
                          @click.stop="moveMediaItem(mIdx, -1)"
                        >
                          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m18 15-6-6-6 6"/></svg>
                        </button>
                        <button
                          type="button"
                          class="vm-icon-btn"
                          :disabled="mIdx === postForm.media.length - 1"
                          title="Move down"
                          aria-label="Move down"
                          @click.stop="moveMediaItem(mIdx, 1)"
                        >
                          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
                        </button>
                      </template>
                      <button
                        type="button"
                        class="vm-icon-btn vm-icon-btn--danger"
                        title="Remove media"
                        :aria-label="`Remove ${m.title || 'media'}`"
                        @click.stop="removeMediaItem(mIdx)"
                      >
                        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2m-7 4v7m6-7v7M5 6l1 14h12l1-14"/></svg>
                      </button>
                    </div>
                  </div>
                </div>

                <!-- Inline Video Cover / Frame Picker -->
                <div
                  v-if="coverPickerIndex !== null && postForm.media[coverPickerIndex]?.type === 'VIDEO'"
                  class="bm-cover-picker"
                >
                  <div class="vm-card__head">
                    <strong>Video cover &amp; thumbnail (all platforms)</strong>
                    <button type="button" class="vm-link" @click="closeCoverPicker">Done</button>
                  </div>
                  <p class="vm-card__sub">
                    Pick any frame from your video or upload a custom cover image for Instagram Reels, YouTube, TikTok, Facebook, and previews.
                  </p>

                  <div v-if="coverPickerLoading" class="vm-muted">Extracting video frames...</div>
                  <p v-if="coverPickerNote" class="vm-muted">{{ coverPickerNote }}</p>

                  <div v-if="coverFilmstrip.length > 0" class="bm-filmstrip">
                    <button
                      v-for="(frame, fIdx) in coverFilmstrip"
                      :key="`cf-${fIdx}`"
                      type="button"
                      class="bm-filmstrip__btn"
                      :class="{ 'bm-filmstrip__btn--active': Math.abs(coverSelectedTimeSec - frame.timeSec) < 0.08 }"
                      @click="selectCoverFrame(frame.timeSec, frame.dataUrl)"
                    >
                      <img :src="frame.dataUrl" :alt="`Frame at ${frame.timeSec}s`" />
                      <span class="tabular-nums">{{ frame.timeSec.toFixed(1) }}s</span>
                    </button>
                  </div>

                  <div v-if="coverDurationSec > 0.2" class="bm-scrubber-row">
                    <label for="cover-scrub" class="vm-muted tabular-nums">
                      Frame time: {{ coverSelectedTimeSec.toFixed(1) }}s / {{ coverDurationSec.toFixed(1) }}s
                    </label>
                    <input
                      id="cover-scrub"
                      type="range"
                      min="0"
                      :max="Math.max(0.1, coverDurationSec - 0.1)"
                      step="0.1"
                      :value="coverSelectedTimeSec"
                      @change="handleCoverScrubChange"
                    />
                  </div>

                  <div class="bm-cover-picker__actions">
                    <BmButton
                      v-if="coverPreviewDataUrl"
                      type="button"
                      variant="primary"
                      size="sm"
                      :loading="savingCustomCover"
                      @click="applySelectedVideoFrameCover"
                    >
                      Use frame ({{ coverSelectedTimeSec.toFixed(1) }}s) as cover
                    </BmButton>
                    <label class="bm-cover-upload-btn">
                      <input
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        class="sr-only"
                        :disabled="savingCustomCover"
                        @change="handleCustomCoverUpload"
                      />
                      <span>{{ savingCustomCover ? 'Uploading cover...' : 'Upload custom cover image' }}</span>
                    </label>
                    <button
                      v-if="coverFilmstrip.length === 0 && !coverPickerLoading"
                      type="button"
                      class="bm-media-pill__proc"
                      @click="loadCoverFilmstripForActive"
                    >
                      Load video frames
                    </button>
                  </div>
                </div>

                <button type="button" class="vm-add-media-btn" @click="triggerMediaPicker">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="m21 15-5-5L5 20"/></svg>
                  <span>Add photo / video</span>
                </button>
              </section>

              <!-- Card 3: Post details (Meta-style Toggle for Per-Platform Customization + Caption + First Comment) -->
              <section class="vm-card">
                <h2 class="vm-card__title">Post details</h2>

                <label v-if="postForm.networks.length > 1" class="vm-switch-row">
                  <span class="vm-switch">
                    <input
                      v-model="customizePerChannel"
                      type="checkbox"
                      @change="handleCustomizeToggle"
                    />
                    <span class="vm-switch__track" aria-hidden="true"></span>
                  </span>
                  <span>Customize post for each platform</span>
                </label>

                <!-- Unified Shared Caption Mode -->
                <template v-if="!customizePerChannel || postForm.networks.length <= 1">
                  <div class="vm-field">
                    <div class="vm-card__head">
                      <label class="vm-label" for="post-text">
                        Text{{ allDestinationsAreStories ? ' (optional for Story)' : '' }}
                      </label>
                      <button type="button" class="vm-ai-btn" @click="openAiAssistantModal">
                        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 4 2.3 5.7L20 12l-5.7 2.3L12 20l-2.3-5.7L4 12l5.7-2.3L12 4Zm7-3 1 2 2 1-2 1-1 2-1-2-2-1 2-1Z"/></svg>
                        <span>AI Assistant</span>
                      </button>
                    </div>
                    <div class="vm-textbox">
                      <textarea
                        id="post-text"
                        ref="captionTextareaEl"
                        v-model="postForm.text"
                        :placeholder="allDestinationsAreStories ? 'Optional internal note (Stories do not show feed captions)...' : 'Write your post caption...'"
                      ></textarea>
                      <div class="vm-textbox__bar">
                        <div class="vm-textbox__tools">
                          <button type="button" class="vm-mini-btn" title="Insert hashtag" aria-label="Insert hashtag" @click="insertCaptionSymbol('#')">
                            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 3-3 18M17 3l-3 18M3 9h18M2 15h18"/></svg>
                          </button>
                          <button type="button" class="vm-mini-btn" title="Insert mention" aria-label="Insert mention" @click="insertCaptionSymbol('@')">
                            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M16 8v6c0 4 5 2 5-2a9 9 0 1 0-4 7"/></svg>
                          </button>
                        </div>
                        <span
                          class="vm-muted tabular-nums"
                          :class="{ 'bm-char-count--over': isOverLimit(activeDevicePreviewNet) }"
                        >
                          {{ postForm.text.length }} chars{{ maxCharsFor(activeDevicePreviewNet) ? ` / ${maxCharsFor(activeDevicePreviewNet)}` : '' }}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div
                    v-if="postForm.networks.includes('instagram') || postForm.networks.includes('facebook')"
                    class="vm-field"
                  >
                    <label class="vm-label" for="post-comment">First comment (optional, Instagram &amp; Facebook)</label>
                    <input
                      id="post-comment"
                      v-model="postForm.firstComment"
                      type="text"
                      class="bm-input"
                      placeholder="Add hashtags, CTA, or link posted right after publishing..."
                    />
                  </div>
                </template>

                <!-- Customized Per-Platform Mode -->
                <template v-else>
                  <div class="vm-channel-pills" role="tablist" aria-label="Customize per platform">
                    <button
                      v-for="net in postForm.networks"
                      :key="`cpill-${net}`"
                      type="button"
                      role="tab"
                      class="vm-channel-pill"
                      :class="{ 'vm-channel-pill--active': activeOverrideSelectNet === net }"
                      :aria-selected="activeOverrideSelectNet === net"
                      @click="selectOverrideChannel(net)"
                    >
                      <NetworkBadge :network="net" />
                      <span class="vs-cap">{{ net }}</span>
                      <span v-if="hasOverrideFor(net)" class="vm-pill-dot" aria-hidden="true"></span>
                    </button>
                  </div>

                  <div class="vm-field">
                    <div class="vm-card__head">
                      <label class="vm-label vs-cap" for="vm-override-caption">
                        {{ activeOverrideSelectNet }} caption
                      </label>
                      <button type="button" class="vm-ai-btn" @click="openAiAssistantModal">
                        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 4 2.3 5.7L20 12l-5.7 2.3L12 20l-2.3-5.7L4 12l5.7-2.3L12 4Zm7-3 1 2 2 1-2 1-1 2-1-2-2-1 2-1Z"/></svg>
                        <span>AI Assistant</span>
                      </button>
                    </div>
                    <div class="vm-textbox">
                      <textarea
                        id="vm-override-caption"
                        :value="getOverride(activeOverrideSelectNet).text ?? postForm.text"
                        :placeholder="`Write custom caption for ${activeOverrideSelectNet}...`"
                        @input="setOverrideField(activeOverrideSelectNet, 'text', ($event.target as HTMLTextAreaElement).value)"
                      ></textarea>
                      <div class="vm-textbox__bar">
                        <span class="vm-muted">
                          {{ getOverride(activeOverrideSelectNet).text ? 'Custom override active' : 'Using shared base text' }}
                        </span>
                        <span
                          class="vm-muted tabular-nums"
                          :class="{ 'bm-char-count--over': isOverLimit(activeOverrideSelectNet) }"
                        >
                          {{ effectivePreviewText(activeOverrideSelectNet).length }}{{ maxCharsFor(activeOverrideSelectNet) ? ` / ${maxCharsFor(activeOverrideSelectNet)}` : '' }}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div
                    v-if="activeOverrideSelectNet === 'instagram' || activeOverrideSelectNet === 'facebook'"
                    class="vm-field"
                  >
                    <label class="vm-label vs-cap">First comment for {{ activeOverrideSelectNet }}</label>
                    <input
                      type="text"
                      class="bm-input"
                      :value="getOverride(activeOverrideSelectNet).firstComment ?? postForm.firstComment"
                      placeholder="Optional first comment..."
                      @input="setOverrideField(activeOverrideSelectNet, 'firstComment', ($event.target as HTMLInputElement).value)"
                    />
                  </div>
                </template>
              </section>

              <!-- Card 4: Scheduling options (Meta-style Toggle: Set date and time -> Schedule vs Publish now) -->
              <section class="vm-card">
                <div class="vm-card__head">
                  <h2 class="vm-card__title">Scheduling options</h2>
                  <label class="vm-switch-inline">
                    <span class="vm-muted">Set date and time</span>
                    <span class="vm-switch">
                      <input v-model="scheduleEnabled" type="checkbox" />
                      <span class="vm-switch__track" aria-hidden="true"></span>
                    </span>
                  </label>
                </div>

                <template v-if="scheduleEnabled">
                  <div class="vm-field">
                    <label for="post-dt" class="vm-label">Publish date &amp; time ({{ brandTimeZone }})</label>
                    <input id="post-dt" v-model="postForm.scheduledAt" type="datetime-local" class="bm-input" required />
                  </div>

                  <label for="post-review" class="vm-switch-row">
                    <span class="vm-switch">
                      <input id="post-review" v-model="postForm.requestReview" type="checkbox" />
                      <span class="vm-switch__track" aria-hidden="true"></span>
                    </span>
                    <span>Request team approval in My Tasks before publishing</span>
                  </label>

                  <div v-if="postForm.requestReview" class="vm-field">
                    <label for="post-reviewer" class="vm-label">Assigned reviewer</label>
                    <select
                      v-if="availableReviewers.length > 0"
                      id="post-reviewer"
                      v-model="postForm.assigneeEmail"
                      class="bm-select"
                      required
                    >
                      <option v-for="rev in availableReviewers" :key="rev.email" :value="rev.email">
                        {{ rev.name }} ({{ rev.email }} · {{ rev.role }})
                      </option>
                    </select>
                    <p class="bm-field-hint">
                      Reviewers must be active members of this brand.
                      <router-link to="/user-management">Invite a reviewer in Team &amp; Users</router-link>.
                    </p>
                  </div>
                </template>
                <p v-else class="vm-card__sub">
                  Your post will be dispatched immediately to the selected channels when you click <strong>Publish now</strong>.
                </p>
              </section>

              <!-- Card 5: Collaborators (Meta-style dedicated card when Instagram is selected) -->
              <section v-if="postForm.networks.includes('instagram')" class="vm-card">
                <h2 class="vm-card__title">Collaborators</h2>
                <p class="vm-card__sub">Invite up to 3 Instagram collaborator handles (comma-separated) to share credit on this post.</p>
                <input
                  type="text"
                  class="bm-input"
                  :value="(getOverride('instagram').collaborators || []).join(', ')"
                  placeholder="Enter usernames, e.g. partner1, partner2"
                  @input="setInstagramCollaborators(($event.target as HTMLInputElement).value)"
                />
              </section>

              <!-- Card 6: Platform-specific settings (contextual: only shown when relevant channels are selected) -->
              <section v-if="hasPlatformSpecificOptions" class="vm-card">
                <h2 class="vm-card__title">Platform settings</h2>

                <div v-if="postForm.networks.includes('tiktok')" class="vm-subblock">
                  <div class="vm-subblock__head">
                    <NetworkBadge network="tiktok" />
                    <strong>TikTok</strong>
                  </div>
                  <div class="bm-ov-grid">
                    <div>
                      <label class="vm-label">Publish mode</label>
                      <select
                        :value="getOverride('tiktok').mode || 'DIRECT_POST'"
                        class="bm-select"
                        @change="setOverrideField('tiktok', 'mode', ($event.target as HTMLSelectElement).value)"
                      >
                        <option value="DIRECT_POST">Direct publish</option>
                        <option value="DRAFT_INBOX">Export draft to Creator Inbox</option>
                      </select>
                    </div>
                    <div>
                      <label class="vm-label">Privacy level</label>
                      <select
                        :value="getOverride('tiktok').privacyLevel || 'SELF_ONLY'"
                        class="bm-select"
                        @change="setOverrideField('tiktok', 'privacyLevel', ($event.target as HTMLSelectElement).value)"
                      >
                        <option value="PUBLIC_TO_EVERYONE">Public</option>
                        <option value="MUTUAL_FOLLOW_FRIENDS">Friends</option>
                        <option value="FOLLOWER_OF_CREATOR">Followers</option>
                        <option value="SELF_ONLY">Self only (sandbox safe)</option>
                      </select>
                    </div>
                  </div>
                </div>

                <div v-if="postForm.networks.includes('youtube')" class="vm-subblock">
                  <div class="vm-subblock__head">
                    <NetworkBadge network="youtube" />
                    <strong>YouTube</strong>
                  </div>
                  <div class="bm-ov-grid">
                    <div>
                      <label class="vm-label">Video title (max 100 chars)</label>
                      <input
                        type="text"
                        class="bm-input"
                        :value="getOverride('youtube').title || ''"
                        placeholder="Leave blank to use first line of caption"
                        @input="setOverrideField('youtube', 'title', ($event.target as HTMLInputElement).value)"
                      />
                    </div>
                    <div>
                      <label class="vm-label">Visibility</label>
                      <select
                        :value="getOverride('youtube').privacyLevel || 'private'"
                        class="bm-select"
                        @change="setOverrideField('youtube', 'privacyLevel', ($event.target as HTMLSelectElement).value)"
                      >
                        <option value="public">Public</option>
                        <option value="unlisted">Unlisted</option>
                        <option value="private">Private</option>
                      </select>
                    </div>
                  </div>
                </div>

                <div v-if="postForm.networks.includes('threads')" class="vm-subblock">
                  <div class="bm-copy-head">
                    <div class="vm-subblock__head">
                      <NetworkBadge network="threads" />
                      <strong>Threads multi-part (up to 11)</strong>
                    </div>
                    <div class="bm-threads-controls">
                      <label class="bm-char-count">
                        Delay (s):
                        <input
                          type="number"
                          min="0"
                          max="30"
                          class="bm-input bm-input--tiny"
                          :value="getOverride('threads').threadDelaySeconds ?? 0"
                          @input="setOverrideField('threads', 'threadDelaySeconds', Number(($event.target as HTMLInputElement).value) || 0)"
                        />
                      </label>
                      <BmButton
                        type="button"
                        variant="secondary"
                        size="sm"
                        :disabled="(getOverride('threads').threadParts?.length || 0) >= 11"
                        @click="addThreadPart"
                      >
                        + Add part
                      </BmButton>
                    </div>
                  </div>
                  <div
                    v-for="(part, pIdx) in getOverride('threads').threadParts || []"
                    :key="`tp-${pIdx}`"
                    class="bm-thread-part"
                  >
                    <span class="bm-char-count tabular-nums">{{ pIdx + 1 }}/11</span>
                    <input
                      type="text"
                      class="bm-input"
                      :value="part"
                      maxlength="500"
                      :placeholder="`Thread reply part ${pIdx + 1}...`"
                      @input="updateThreadPart(pIdx, ($event.target as HTMLInputElement).value)"
                    />
                    <button type="button" class="bm-slot-del" @click="removeThreadPart(pIdx)">x</button>
                  </div>
                </div>

                <div v-if="postForm.networks.includes('pinterest')" class="vm-subblock">
                  <div class="vm-subblock__head">
                    <NetworkBadge network="pinterest" />
                    <strong>Pinterest</strong>
                  </div>
                  <div class="bm-ov-grid">
                    <div>
                      <label class="vm-label">Board ID</label>
                      <input
                        type="text"
                        class="bm-input"
                        :value="getOverride('pinterest').boardId || ''"
                        placeholder="Pinterest board ID"
                        @input="setOverrideField('pinterest', 'boardId', ($event.target as HTMLInputElement).value)"
                      />
                    </div>
                    <div>
                      <label class="vm-label">Pin title</label>
                      <input
                        type="text"
                        class="bm-input"
                        :value="getOverride('pinterest').title || ''"
                        placeholder="Optional pin headline"
                        @input="setOverrideField('pinterest', 'title', ($event.target as HTMLInputElement).value)"
                      />
                    </div>
                    <div>
                      <label class="vm-label">Destination link (https://)</label>
                      <input
                        type="url"
                        class="bm-input"
                        :value="getOverride('pinterest').link || ''"
                        placeholder="https://yoursite.com/offer"
                        @input="setOverrideField('pinterest', 'link', ($event.target as HTMLInputElement).value)"
                      />
                    </div>
                  </div>
                </div>

                <div v-if="postForm.networks.includes('linkedin')" class="vm-subblock">
                  <div class="vm-subblock__head">
                    <NetworkBadge network="linkedin" />
                    <strong>LinkedIn</strong>
                  </div>
                  <div>
                    <label class="vm-label">Document / PDF carousel title</label>
                    <input
                      type="text"
                      class="bm-input"
                      :value="getOverride('linkedin').title || ''"
                      placeholder="e.g. Q4 Growth Playbook (PDF)"
                      @input="setOverrideField('linkedin', 'title', ($event.target as HTMLInputElement).value)"
                    />
                  </div>
                </div>

                <div v-if="postForm.networks.includes('telegram')" class="vm-subblock">
                  <div class="vm-subblock__head">
                    <NetworkBadge network="telegram" />
                    <strong>Telegram</strong>
                  </div>
                  <div class="bm-ov-grid">
                    <div>
                      <label class="vm-label">Target Chat ID override</label>
                      <input
                        type="text"
                        class="bm-input"
                        :value="getOverride('telegram').chatId || ''"
                        placeholder="@mychannel or -100..."
                        @input="setOverrideField('telegram', 'chatId', ($event.target as HTMLInputElement).value)"
                      />
                    </div>
                    <div>
                      <label class="vm-label">Parse mode</label>
                      <select
                        :value="getOverride('telegram').parseMode || ''"
                        class="bm-select"
                        @change="setOverrideField('telegram', 'parseMode', ($event.target as HTMLSelectElement).value || undefined)"
                      >
                        <option value="">Plain text</option>
                        <option value="HTML">HTML</option>
                        <option value="MarkdownV2">MarkdownV2</option>
                      </select>
                    </div>
                  </div>
                </div>

                <div v-if="postForm.networks.includes('discord')" class="vm-subblock">
                  <div class="vm-subblock__head">
                    <NetworkBadge network="discord" />
                    <strong>Discord</strong>
                  </div>
                  <div class="bm-ov-grid">
                    <div>
                      <label class="vm-label">Embed title</label>
                      <input
                        type="text"
                        class="bm-input"
                        :value="getOverride('discord').embedTitle || ''"
                        placeholder="Release announcement"
                        @input="setOverrideField('discord', 'embedTitle', ($event.target as HTMLInputElement).value)"
                      />
                    </div>
                    <div>
                      <label class="vm-label">Webhook display username</label>
                      <input
                        type="text"
                        class="bm-input"
                        :value="getOverride('discord').username || ''"
                        placeholder="Voution Updates"
                        @input="setOverrideField('discord', 'username', ($event.target as HTMLInputElement).value)"
                      />
                    </div>
                  </div>
                </div>
              </section>

              <!-- Compatibility warnings right in flow -->
              <div v-if="composerCapabilityWarnings.length > 0" class="vm-warning" role="status">
                <strong>Check channel compatibility</strong>
                <p>{{ composerCapabilityWarnings.join(' ') }}</p>
              </div>
            </div>

            <!-- Inline Validation / DST Errors Pinned Right Above Action Footer -->
            <div v-if="formError || dstSuggestion" class="vm-alerts">
              <div v-if="formError" class="bm-inline-alert" role="alert">
                <span>{{ formError }}</span>
                <button type="button" class="bm-inline-alert__close" aria-label="Dismiss error" @click="formError = ''">✕</button>
              </div>
              <div v-if="dstSuggestion" class="bm-dst-prompt" role="status">
                <span>
                  That wall-clock time is skipped by DST in {{ brandTimeZone }}. Next valid time:
                  <strong>{{ dstSuggestion.localTime.replace('T', ' ') }}</strong>
                </span>
                <BmButton type="button" variant="secondary" size="sm" :loading="saving" @click="confirmDstShift">
                  Schedule at {{ dstSuggestion.localTime.replace('T', ' ') }}
                </BmButton>
              </div>
            </div>

            <!-- Pinned Action Footer (Always visible at bottom of left column, just like Meta) -->
            <footer class="vm-left__footer">
              <button type="button" class="vm-btn vm-btn--ghost" :disabled="saving" @click="composerOpen = false">
                Cancel
              </button>
              <div class="vm-left__footer-right">
                <button type="button" class="vm-btn" :disabled="saving" @click="saveStudioDraft">
                  Save draft
                </button>
                <button type="button" class="vm-btn vm-btn--primary" :disabled="saving" @click="handleComposerPrimarySubmit">
                  {{ saving ? 'Working...' : composerPrimaryLabel }}
                </button>
              </div>
            </footer>
          </div>

          <!-- RIGHT COLUMN: Spacious Airy Native Platform Preview Canvas -->
          <aside ref="studioPreviewEl" class="vm-right" aria-label="Live post preview">
            <div class="vm-prev-bar">
              <div class="vm-prev-bar__left">
                <div class="vm-prev-select-wrap">
                  <NetworkBadge v-if="postForm.networks.length > 0" :network="activeDevicePreviewNet" />
                  <select
                    class="vm-prev-select"
                    aria-label="Preview channel"
                    :disabled="postForm.networks.length === 0"
                    :value="activeDevicePreviewNet"
                    @change="devicePreviewNet = ($event.target as HTMLSelectElement).value as NetworkKey"
                  >
                    <option v-for="net in postForm.networks" :key="`pnet-${net}`" :value="net">
                      {{ previewOptionLabel(net) }}
                    </option>
                  </select>
                </div>
                <button
                  v-if="postForm.networks.length > 1"
                  type="button"
                  class="vm-btn vm-btn--sm"
                  @click="compareModalOpen = true"
                >
                  Compare
                </button>
              </div>

              <div class="vm-prev-bar__right">
                <button
                  v-if="activePreviewMedia?.type === 'VIDEO'"
                  type="button"
                  class="vm-btn vm-btn--sm"
                  @click="previewVideoPlaying = !previewVideoPlaying"
                >
                  {{ previewVideoPlaying ? 'Overlay view' : 'Play video' }}
                </button>
                <div class="vm-vp-toggle" role="group" aria-label="Preview viewport">
                  <button
                    type="button"
                    class="vm-vp-btn"
                    :class="{ 'vm-vp-btn--active': previewViewport === 'desktop' }"
                    title="Desktop preview"
                    aria-label="Desktop preview"
                    @click="previewViewport = 'desktop'"
                  >
                    <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="4" width="20" height="13" rx="2"/><path d="M8 21h8m-4-4v4"/></svg>
                  </button>
                  <button
                    type="button"
                    class="vm-vp-btn"
                    :class="{ 'vm-vp-btn--active': previewViewport === 'mobile' }"
                    title="Mobile preview"
                    aria-label="Mobile preview"
                    @click="previewViewport = 'mobile'"
                  >
                    <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="2" width="12" height="20" rx="2.5"/><path d="M10.5 18.5h3"/></svg>
                  </button>
                </div>
              </div>
            </div>

            <div class="vm-prev-canvas">
              <div v-if="postForm.networks.length === 0" class="vm-prev-empty">
                Select at least one destination channel on the left to preview your post.
              </div>

              <!-- CASE 1: 9:16 Vertical Formats (Story / Reels / Shorts / TikTok) -->
              <div
                v-else-if="previewSpecFor(activeDevicePreviewNet).layout === 'story' || previewSpecFor(activeDevicePreviewNet).layout === 'vertical-video'"
                class="vm-phone-frame bm-ar--9-16"
                :class="{ 'vm-phone-frame--mobile': previewViewport === 'mobile' }"
              >
                <template v-if="previewVideoPlaying && activePreviewMedia?.type === 'VIDEO'">
                  <video
                    controls
                    playsinline
                    preload="metadata"
                    :poster="mediaThumbSrc(activePreviewMedia) || undefined"
                    :src="videoPlaybackSrc(activePreviewMedia)"
                    class="vm-media-video"
                  ></video>
                </template>
                <template v-else>
                  <img
                    v-if="activePreviewMedia && mediaThumbSrc(activePreviewMedia)"
                    :src="mediaThumbSrc(activePreviewMedia)"
                    :alt="`${activeDevicePreviewNet} vertical preview`"
                    class="vm-media-img"
                  />
                  <div v-else class="vm-media-placeholder">
                    {{ postForm.media.length > 0 ? 'Loading preview...' : 'Add photo or video to preview' }}
                  </div>

                  <div v-if="previewSpecFor(activeDevicePreviewNet).layout === 'story'" class="bm-story-bars" aria-hidden="true">
                    <span
                      v-for="barIdx in Math.max(1, Math.min(10, postForm.media.length))"
                      :key="`story-bar-${barIdx}`"
                      class="bm-story-bar"
                      :class="{ 'bm-story-bar--active': barIdx - 1 <= previewSlideIndex }"
                    ></span>
                  </div>

                  <template v-if="previewSpecFor(activeDevicePreviewNet).layout === 'story' && postForm.media.length > 1">
                    <button type="button" class="vm-slide-arrow vm-slide-arrow--prev" aria-label="Previous story slide" @click="stepPreviewSlide(-1)">&lsaquo;</button>
                    <button type="button" class="vm-slide-arrow vm-slide-arrow--next" aria-label="Next story slide" @click="stepPreviewSlide(1)">&rsaquo;</button>
                  </template>

                  <div class="vm-phone-shade" aria-hidden="true"></div>

                  <div class="vm-phone-head">
                    <span>
                      {{ previewSpecFor(activeDevicePreviewNet).shortFormat }}
                      <template v-if="previewSpecFor(activeDevicePreviewNet).layout === 'story' && postForm.media.length > 1">
                        · {{ previewSlideIndex + 1 }}/{{ Math.min(10, postForm.media.length) }}
                      </template>
                    </span>
                    <NetworkBadge :network="activeDevicePreviewNet" />
                  </div>

                  <div v-if="previewSpecFor(activeDevicePreviewNet).layout === 'vertical-video'" class="vm-phone-rail" aria-hidden="true">
                    <svg viewBox="0 0 24 24"><path d="M12 20 4.5 13C-2 6 7 0 12 7c5-7 14-1 7.5 6Z"/></svg>
                    <svg viewBox="0 0 24 24"><path d="M20 11a8 8 0 0 1-8 8H8l-5 2 1.5-5A8 8 0 1 1 20 11Z"/></svg>
                    <svg viewBox="0 0 24 24"><path d="m2 10 19-7-5 18-5-7-9-4Zm9 4L21 3"/></svg>
                  </div>

                  <div class="vm-phone-foot">
                    <div class="vm-phone-brand">
                      <span class="vm-avatar vm-avatar--sm">{{ (store.activeBrand?.name || 'VO').slice(0, 2).toUpperCase() }}</span>
                      <strong>{{ store.activeBrand?.name || 'Workspace' }}</strong>
                    </div>
                    <p v-if="previewSpecFor(activeDevicePreviewNet).layout === 'vertical-video'" class="vm-phone-caption">
                      {{ effectivePreviewText(activeDevicePreviewNet) || 'Your caption will appear here.' }}
                    </p>
                  </div>
                </template>
              </div>

              <!-- CASE 2: Native Facebook Feed Card (with Multi-Photo Meta Collage Grid!) -->
              <article
                v-else-if="activeDevicePreviewNet === 'facebook'"
                class="vm-native-card"
                :class="{ 'vm-native-card--mobile': previewViewport === 'mobile' }"
              >
                <header class="vm-native-card__head">
                  <span class="vm-avatar">{{ (store.activeBrand?.name || 'VO').slice(0, 2).toUpperCase() }}</span>
                  <div class="vm-native-card__author">
                    <strong>{{ store.activeBrand?.name || 'Workspace' }}</strong>
                    <small>Just now · Public</small>
                  </div>
                  <span class="vm-native-card__dots" aria-hidden="true">···</span>
                </header>

                <p v-if="effectivePreviewText('facebook')" class="vm-native-card__text vm-native-card__text--top">
                  {{ effectivePreviewText('facebook') }}
                </p>

                <div v-if="postForm.media.length > 0" class="vm-fb-media">
                  <template v-if="previewVideoPlaying && activePreviewMedia?.type === 'VIDEO'">
                    <video
                      controls
                      playsinline
                      preload="metadata"
                      :poster="mediaThumbSrc(activePreviewMedia) || undefined"
                      :src="videoPlaybackSrc(activePreviewMedia)"
                      class="vm-fb-video"
                    ></video>
                  </template>
                  <!-- Single photo/video -->
                  <div v-else-if="postForm.media.length === 1" class="vm-fb-single">
                    <img
                      v-if="mediaThumbSrc(postForm.media[0])"
                      :src="mediaThumbSrc(postForm.media[0])"
                      alt="Facebook preview"
                    />
                    <span v-else class="vm-media-placeholder">Loading preview...</span>
                    <span v-if="postForm.media[0].type === 'VIDEO'" class="bm-play-pill" aria-hidden="true">&#9654;</span>
                  </div>
                  <!-- 2 photos side-by-side -->
                  <div v-else-if="postForm.media.length === 2" class="vm-fb-collage vm-fb-collage--2">
                    <div
                      v-for="(item, idx) in postForm.media.slice(0, 2)"
                      :key="`fb2-${idx}`"
                      class="vm-fb-tile"
                      role="button"
                      tabindex="0"
                      :aria-label="`Preview slide ${idx + 1}`"
                      :aria-pressed="previewSlideIndex === idx"
                      @click="selectPreviewTile(idx)"
                      @keydown.enter.prevent="selectPreviewTile(idx)"
                      @keydown.space.prevent="selectPreviewTile(idx)"
                    >
                      <img v-if="mediaThumbSrc(item)" :src="mediaThumbSrc(item)" :alt="`Slide ${idx + 1}`" />
                      <span v-else class="vm-media-placeholder">{{ item.type }}</span>
                    </div>
                  </div>
                  <!-- 3 photos: 1 large left + 2 stacked right -->
                  <div v-else-if="postForm.media.length === 3" class="vm-fb-collage vm-fb-collage--3">
                    <div
                      class="vm-fb-tile vm-fb-tile--lead"
                      role="button"
                      tabindex="0"
                      aria-label="Preview slide 1"
                      :aria-pressed="previewSlideIndex === 0"
                      @click="selectPreviewTile(0)"
                      @keydown.enter.prevent="selectPreviewTile(0)"
                      @keydown.space.prevent="selectPreviewTile(0)"
                    >
                      <img v-if="mediaThumbSrc(postForm.media[0])" :src="mediaThumbSrc(postForm.media[0])" alt="Slide 1" />
                    </div>
                    <div class="vm-fb-tile-stack">
                      <div
                        v-for="(item, idx) in postForm.media.slice(1, 3)"
                        :key="`fb3-${idx}`"
                        class="vm-fb-tile"
                        role="button"
                        tabindex="0"
                        :aria-label="`Preview slide ${idx + 2}`"
                        :aria-pressed="previewSlideIndex === idx + 1"
                        @click="selectPreviewTile(idx + 1)"
                        @keydown.enter.prevent="selectPreviewTile(idx + 1)"
                        @keydown.space.prevent="selectPreviewTile(idx + 1)"
                      >
                        <img v-if="mediaThumbSrc(item)" :src="mediaThumbSrc(item)" :alt="`Slide ${idx + 2}`" />
                      </div>
                    </div>
                  </div>
                  <!-- 4+ photos: 1 large left + 3 stacked right (Meta Business Suite classic collage!) -->
                  <div v-else class="vm-fb-collage vm-fb-collage--4">
                    <div
                      class="vm-fb-tile vm-fb-tile--lead"
                      role="button"
                      tabindex="0"
                      aria-label="Preview slide 1"
                      :aria-pressed="previewSlideIndex === 0"
                      @click="selectPreviewTile(0)"
                      @keydown.enter.prevent="selectPreviewTile(0)"
                      @keydown.space.prevent="selectPreviewTile(0)"
                    >
                      <img v-if="mediaThumbSrc(postForm.media[0])" :src="mediaThumbSrc(postForm.media[0])" alt="Slide 1" />
                    </div>
                    <div class="vm-fb-tile-stack vm-fb-tile-stack--3">
                      <div
                        v-for="(item, idx) in postForm.media.slice(1, 4)"
                        :key="`fb4-${idx}`"
                        class="vm-fb-tile"
                        role="button"
                        tabindex="0"
                        :aria-label="`Preview slide ${idx + 2}`"
                        :aria-pressed="previewSlideIndex === idx + 1"
                        @click="selectPreviewTile(idx + 1)"
                        @keydown.enter.prevent="selectPreviewTile(idx + 1)"
                        @keydown.space.prevent="selectPreviewTile(idx + 1)"
                      >
                        <img v-if="mediaThumbSrc(item)" :src="mediaThumbSrc(item)" :alt="`Slide ${idx + 2}`" />
                        <span v-if="idx === 2 && postForm.media.length > 4" class="vm-fb-more tabular-nums">
                          +{{ postForm.media.length - 4 }}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
                <div v-else class="vm-native-card__empty">
                  Add photos or video to see your Facebook Feed layout
                </div>

                <div class="vm-fb-actions" aria-hidden="true">
                  <span>Like</span>
                  <span>Comment</span>
                  <span>Share</span>
                </div>
                <div v-if="effectivePreviewFirstComment('facebook')" class="vm-first-comment-prev">
                  <strong>{{ store.activeBrand?.name || 'Workspace' }}</strong>
                  <span>{{ effectivePreviewFirstComment('facebook') }}</span>
                </div>
              </article>

              <!-- CASE 3: Native Instagram Feed / Carousel Card -->
              <article
                v-else-if="activeDevicePreviewNet === 'instagram'"
                class="vm-native-card"
                :class="{ 'vm-native-card--mobile': previewViewport === 'mobile' }"
              >
                <header class="vm-native-card__head">
                  <span class="vm-avatar vm-avatar--ig">{{ (store.activeBrand?.name || 'VO').slice(0, 2).toUpperCase() }}</span>
                  <div class="vm-native-card__author">
                    <strong>{{ store.activeBrand?.name || 'Workspace' }}</strong>
                    <small v-if="getOverride('instagram').collaborators?.length">
                      with {{ getOverride('instagram').collaborators?.join(', ') }}
                    </small>
                  </div>
                  <span class="vm-native-card__dots" aria-hidden="true">···</span>
                </header>

                <div class="vm-ig-stage bm-ar--4-5">
                  <template v-if="previewVideoPlaying && activePreviewMedia?.type === 'VIDEO'">
                    <video
                      controls
                      playsinline
                      preload="metadata"
                      :poster="mediaThumbSrc(activePreviewMedia) || undefined"
                      :src="videoPlaybackSrc(activePreviewMedia)"
                      class="vm-media-video"
                    ></video>
                  </template>
                  <template v-else-if="activePreviewMedia && mediaThumbSrc(activePreviewMedia)">
                    <img
                      :src="mediaThumbSrc(activePreviewMedia)"
                      alt="Instagram feed preview"
                      class="vm-media-img"
                    />
                    <span v-if="activePreviewMedia.type === 'VIDEO'" class="bm-play-pill" aria-hidden="true">&#9654;</span>
                  </template>
                  <div v-else class="vm-media-placeholder">
                    Add photo or video to preview Instagram Feed
                  </div>

                  <template v-if="postForm.media.length > 1 && !previewVideoPlaying">
                    <span class="vm-ig-counter tabular-nums">{{ previewSlideIndex + 1 }}/{{ postForm.media.length }}</span>
                    <button type="button" class="vm-slide-arrow vm-slide-arrow--prev" aria-label="Previous slide" @click="stepPreviewSlide(-1)">&lsaquo;</button>
                    <button type="button" class="vm-slide-arrow vm-slide-arrow--next" aria-label="Next slide" @click="stepPreviewSlide(1)">&rsaquo;</button>
                  </template>
                </div>

                <div class="vm-ig-bar" aria-hidden="true">
                  <div class="vm-ig-bar__left">
                    <svg viewBox="0 0 24 24"><path d="M12 20 4.5 13C-2 6 7 0 12 7c5-7 14-1 7.5 6Z"/></svg>
                    <svg viewBox="0 0 24 24"><path d="M20 11a8 8 0 0 1-8 8H8l-5 2 1.5-5A8 8 0 1 1 20 11Z"/></svg>
                    <svg viewBox="0 0 24 24"><path d="m2 10 19-7-5 18-5-7-9-4Zm9 4L21 3"/></svg>
                  </div>
                  <div v-if="postForm.media.length > 1" class="vm-ig-dots">
                    <span
                      v-for="(_, dotIdx) in postForm.media.slice(0, 10)"
                      :key="`dot-${dotIdx}`"
                      class="vm-ig-dot"
                      :class="{ 'vm-ig-dot--active': dotIdx === previewSlideIndex }"
                    ></span>
                  </div>
                  <svg viewBox="0 0 24 24"><path d="M6 3h12v18l-6-4-6 4V3Z"/></svg>
                </div>

                <p class="vm-native-card__text vm-native-card__text--bottom">
                  <strong>{{ store.activeBrand?.name || 'Workspace' }}</strong>
                  {{ effectivePreviewText('instagram') || 'Your caption will appear here.' }}
                </p>
                <div v-if="effectivePreviewFirstComment('instagram')" class="vm-first-comment-prev">
                  <strong>{{ store.activeBrand?.name || 'Workspace' }}</strong>
                  <span>{{ effectivePreviewFirstComment('instagram') }}</span>
                </div>
              </article>

              <!-- CASE 4: YouTube / Pinterest / LinkedIn / Threads / X / Bluesky / Telegram / Discord -->
              <article
                v-else
                class="vm-native-card"
                :class="{ 'vm-native-card--mobile': previewViewport === 'mobile' }"
              >
                <header class="vm-native-card__head">
                  <span class="vm-avatar">{{ (store.activeBrand?.name || 'VO').slice(0, 2).toUpperCase() }}</span>
                  <div class="vm-native-card__author">
                    <strong>{{ store.activeBrand?.name || 'Workspace' }}</strong>
                    <small class="vs-cap">{{ activeDevicePreviewNet }} · {{ previewSpecFor(activeDevicePreviewNet).shortFormat }}</small>
                  </div>
                  <NetworkBadge :network="activeDevicePreviewNet" />
                </header>

                <p
                  v-if="activeDevicePreviewNet !== 'youtube' && activeDevicePreviewNet !== 'pinterest'"
                  class="vm-native-card__text vm-native-card__text--top"
                >
                  {{ effectivePreviewText(activeDevicePreviewNet) || 'Your caption will appear here.' }}
                </p>

                <div
                  v-if="postForm.media.length > 0"
                  class="vm-ig-stage"
                  :class="previewSpecFor(activeDevicePreviewNet).aspectClass"
                >
                  <template v-if="previewVideoPlaying && activePreviewMedia?.type === 'VIDEO'">
                    <video
                      controls
                      playsinline
                      preload="metadata"
                      :poster="mediaThumbSrc(activePreviewMedia) || undefined"
                      :src="videoPlaybackSrc(activePreviewMedia)"
                      class="vm-media-video"
                    ></video>
                  </template>
                  <template v-else-if="activePreviewMedia && mediaThumbSrc(activePreviewMedia)">
                    <img
                      :src="mediaThumbSrc(activePreviewMedia)"
                      :alt="`${activeDevicePreviewNet} preview`"
                      class="vm-media-img"
                    />
                    <span v-if="activePreviewMedia.type === 'VIDEO'" class="bm-play-pill" aria-hidden="true">&#9654;</span>
                  </template>
                  <div v-else class="vm-media-placeholder">
                    {{ activePreviewMedia?.type === 'DOCUMENT' ? activePreviewMedia.title || 'PDF document' : 'Loading preview...' }}
                  </div>
                  <template v-if="postForm.media.length > 1 && !previewVideoPlaying">
                    <span class="vm-ig-counter tabular-nums">{{ previewSlideIndex + 1 }}/{{ postForm.media.length }}</span>
                    <button type="button" class="vm-slide-arrow vm-slide-arrow--prev" aria-label="Previous slide" @click="stepPreviewSlide(-1)">&lsaquo;</button>
                    <button type="button" class="vm-slide-arrow vm-slide-arrow--next" aria-label="Next slide" @click="stepPreviewSlide(1)">&rsaquo;</button>
                  </template>
                </div>

                <div
                  v-if="activeDevicePreviewNet === 'youtube' || activeDevicePreviewNet === 'pinterest'"
                  class="vm-native-card__meta"
                >
                  <strong>
                    {{
                      (activeDevicePreviewNet === 'youtube'
                        ? getOverride('youtube').title
                        : getOverride('pinterest').title) ||
                      effectivePreviewText(activeDevicePreviewNet).split('\n')[0] ||
                      'Untitled post'
                    }}
                  </strong>
                  <p>{{ effectivePreviewText(activeDevicePreviewNet) || 'Description preview will appear here.' }}</p>
                </div>
              </article>

              <!-- Subtle Preview Meta Caption -->
              <div v-if="postForm.networks.length > 0" class="vm-prev-meta tabular-nums">
                <span>{{ previewSpecFor(activeDevicePreviewNet).ratioLabel }}</span>
                <span>·</span>
                <span>{{ scheduleEnabled ? `Scheduled ${formattedStudioSchedule}` : 'Publishes immediately' }}</span>
              </div>
            </div>
          </aside>
        </div>
      </section>

      <!-- Main Planner Workspace (Calendar, List, Idea Board, AutoLists, Flows, Library, Trash, History, Best Times) -->
      <template v-else>
      <header class="bm-workspace-head">
        <div>
          <p v-if="store.activeBrand" class="bm-workspace-context">{{ store.activeBrand.name }}</p>
          <h1>Planning, Flows & AI Scheduler</h1>
          <p class="bm-page-sub">
            Schedule posts, automate DM flows, manage reusable templates, and review peak hours.
          </p>
        </div>
        <div class="bm-head-actions">
          <BmButton variant="secondary" @click="openBulkModal">Bulk CSV</BmButton>
          <BmButton variant="primary" @click="openComposer">+ Create post</BmButton>
        </div>
      </header>

      <BmTabs v-model="activeTab" :tabs="tabs" label="Planner views" />

      <div v-if="pageError" class="bm-inline-alert" role="alert">
        <span>{{ pageError }}</span>
        <button type="button" class="bm-inline-alert__close" aria-label="Dismiss error" @click="pageError = ''">✕</button>
      </div>

      <BmStateView
        v-if="loading"
        kind="loading"
        title="Loading planner workspace"
        description="Fetching calendar queue, AutoLists, Flows, and Posts Library."
      />

      <!-- Calendar View -->
      <template v-else-if="activeTab === 'calendar'">
        <div class="bm-calendar-bar bm-card">
          <div>
            <p class="bm-cal-range tabular-nums" aria-live="polite">{{ calendarRangeLabel }}</p>
            <div class="bm-row-actions">
              <BmButton variant="secondary" size="sm" @click="weekOffset -= 1">Prev week</BmButton>
              <BmButton variant="secondary" size="sm" @click="weekOffset = 0">This week</BmButton>
              <BmButton variant="secondary" size="sm" @click="weekOffset += 1">Next week</BmButton>
            </div>
          </div>
          <div class="bm-row-actions">
            <BmButton variant="secondary" size="sm" @click="runDueQueueNow">
              Run due queue
            </BmButton>
            <BmButton variant="secondary" size="sm" @click="activeTab = 'best-times'">
              Best Time to Post
            </BmButton>
          </div>
        </div>

        <p class="bm-calendar-hint">Scroll across the calendar to see all seven days.</p>
        <div class="bm-calendar-grid" role="region" aria-label="Weekly publishing calendar" tabindex="0">
          <section
            v-for="day in calendarDays"
            :key="day.iso"
            class="bm-card bm-day-col"
            :class="{ 'bm-day-col--today': day.isToday }"
          >
            <header class="bm-day-col__head" :aria-current="day.isToday ? 'date' : undefined">
              <strong>{{ day.label }}</strong>
              <time :datetime="day.iso" :aria-label="day.iso" class="tabular-nums">{{ day.iso.slice(-2) }}</time>
            </header>

            <div class="bm-day-col__list">
              <div v-if="postsForDay(day.iso).length === 0" class="bm-day-empty">
                No posts queued
              </div>
              <article
                v-for="post in postsForDay(day.iso)"
                :key="post.id"
                class="bm-post-slot bm-card"
              >
                <div class="bm-post-slot__top">
                  <time class="tabular-nums">{{ formatPostTime(post.scheduledAt) }}</time>
                  <BmBadge :tone="postTone(post.status)">{{ post.status }}</BmBadge>
                </div>
                <div class="bm-post-slot__nets">
                  <NetworkBadge v-for="n in post.networks" :key="n" :network="n" />
                </div>
                <p class="bm-post-slot__copy">{{ post.text }}</p>
                <p v-if="post.notes && post.status === 'FAILED'" class="bm-error-text">{{ post.notes }}</p>
                <p v-if="post.publishHold" class="bm-error-text">{{ post.publishHold.reason }}</p>
                <div class="bm-post-slot__actions">
                  <button v-if="post.publishHold?.code === 'RECONCILE_HOLD'" type="button"
                    class="bm-slot-link" @click="returnHeldToDraft(post)">Return to draft</button>
                  <button
                    v-if="post.status === 'SCHEDULED'"
                    type="button"
                    class="bm-slot-link"
                    :disabled="Boolean(post.publishHold)"
                    @click="markPublished(post)"
                  >
                    Publish now
                  </button>
                  <button type="button" class="bm-slot-del" @click="deletePost(post.id)">
                    Move to trash
                  </button>
                </div>
              </article>
            </div>
          </section>
        </div>
      </template>

      <!-- List / History View -->
      <template v-else-if="activeTab === 'list' || activeTab === 'history'">
        <BmStateView
          v-if="filteredPosts.length === 0"
          kind="empty"
          badge-text="Queue empty"
          :title="activeTab === 'history' ? 'No published posts in archive' : 'No scheduled posts queued'"
          description="Use Create post to schedule content or restore deleted items."
          action-label="+ Create post"
          @action="openComposer"
        />

        <div v-else class="bm-card bm-table-scroll">
          <table class="bm-table">
            <thead>
              <tr>
                <th>Scheduled Time</th>
                <th>Target Networks</th>
                <th>Post Copy</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="post in filteredPosts" :key="post.id">
                <td class="tabular-nums">{{ formatPostDateTime(post.scheduledAt) }}</td>
                <td>
                  <div class="bm-net-list">
                    <NetworkBadge v-for="n in post.networks" :key="n" :network="n" />
                  </div>
                </td>
                <td>
                  <div>{{ post.text }}</div>
                  <small v-if="post.notes && post.status === 'FAILED'" class="bm-error-text">{{ post.notes }}</small>
                  <small v-if="post.publishHold" class="bm-error-text">{{ post.publishHold.reason }}</small>
                </td>
                <td><BmBadge :tone="postTone(post.status)">{{ post.status }}</BmBadge></td>
                <td>
                  <div class="bm-row-actions">
                    <button v-if="post.publishHold?.code === 'RECONCILE_HOLD'" type="button"
                      class="bm-slot-link" @click="returnHeldToDraft(post)">Return to draft</button>
                    <BmButton
                      v-if="post.status === 'SCHEDULED'"
                      variant="secondary"
                      size="sm"
                      :disabled="Boolean(post.publishHold)"
                      @click="markPublished(post)"
                    >
                      Mark published
                    </BmButton>
                    <BmButton variant="danger" size="sm" @click="deletePost(post.id)">
                      Move to trash
                    </BmButton>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>

      <!-- AutoLists -->
      <template v-else-if="activeTab === 'autolists'">
        <div class="bm-card bm-autolist-create">
          <h2>Create evergreen AutoList</h2>
          <form class="bm-autolist-form" @submit.prevent="createAutoList">
            <div>
              <label for="al-name" class="bm-label">List name</label>
              <input id="al-name" v-model="autoName" type="text" class="bm-input" placeholder="Product Tips Queue" required />
            </div>
            <div>
              <label for="al-rule" class="bm-label">Schedule cadence</label>
              <input id="al-rule" v-model="autoRule" type="text" class="bm-input" placeholder="Every Wednesday at 10:00" required />
            </div>
            <BmButton type="submit" variant="primary">Add AutoList</BmButton>
          </form>
        </div>

        <BmStateView
          v-if="autolists.length === 0"
          kind="empty"
          badge-text="No AutoLists"
          title="No recurring AutoLists created yet"
          description="Create an evergreen queue above to recycle posts automatically."
        />

        <div v-else class="bm-autolist-grid">
          <article v-for="al in autolists" :key="al.id" class="bm-card bm-al-card">
            <div class="bm-al-card__head">
              <h3>{{ al.name }}</h3>
              <BmBadge :tone="al.active ? 'success' : 'neutral'">
                {{ al.active ? 'Active' : 'Paused' }}
              </BmBadge>
            </div>
            <p class="bm-al-card__rule">{{ al.scheduleRule }}</p>
            <p v-if="al.lastEditedVia === 'api_token'" class="bm-al-card__meta">
              Last changed by an API token or AI agent. It only creates drafts until you pause or activate it here.
            </p>
            <p v-if="al.nextRunAt" class="bm-al-card__meta">
              Next scheduled run:
              <span class="tabular-nums">{{ formatScheduleForDisplay(al.nextRunAt) }}</span>
              <span v-if="al.lastRunAt"> · Last run: {{ formatScheduleForDisplay(al.lastRunAt) }}</span>
            </p>
            <div class="bm-net-list">
              <NetworkBadge v-for="n in al.networks" :key="n" :network="n" />
            </div>
            <ul v-if="al.entries?.length" class="bm-al-entries">
              <li v-for="entry in al.entries" :key="entry.id" class="bm-al-entry">
                <span>
                  {{ entry.text }}
                  <template v-if="entry.addedVia === 'api_token'">
                    <BmBadge tone="warning">Needs approval</BmBadge>
                    <small class="bm-al-entry__held">
                      Added by an API token or AI agent. It only creates drafts until you approve it.
                      <template v-if="entry.firstComment"> First comment: {{ entry.firstComment }}</template>
                      <template v-for="(m, mi) in entry.media ?? []" :key="mi">
                        {{ ' ' }}{{ m.type }}: {{ m.url }}<template v-if="m.customThumbnail && m.thumbnailUrl"> · Custom cover: {{ m.thumbnailUrl }}</template><template v-if="typeof m.coverOffsetMs === 'number' && Number.isFinite(m.coverOffsetMs) && m.coverOffsetMs >= 0"> · Cover offset: {{ Math.round(m.coverOffsetMs) }}ms</template>
                      </template>
                    </small>
                  </template>
                </span>
                <button
                  v-if="entry.addedVia === 'api_token'"
                  type="button"
                  class="bm-al-entry__ok"
                  aria-label="Approve queued post"
                  @click="approveAutoListEntry(al, entry)"
                >
                  Approve
                </button>
                <button
                  type="button"
                  class="bm-al-entry__del"
                  aria-label="Remove queued post"
                  @click="removeAutoListEntry(al, entry.id)"
                >
                  Remove
                </button>
              </li>
            </ul>
            <form class="bm-al-entry-form" @submit.prevent="addAutoListEntry(al)">
              <input
                v-model="autoEntryDrafts[al.id]"
                type="text"
                class="bm-input"
                placeholder="Add evergreen caption to this queue..."
                required
              />
              <BmButton type="submit" variant="secondary" size="sm">+ Queue</BmButton>
            </form>
            <div class="bm-al-card__foot">
              <span class="tabular-nums">{{ al.postsCount }} queued posts</span>
              <BmButton variant="secondary" size="sm" @click="toggleAutoList(al)">
                {{ al.active ? 'Pause list' : 'Activate list' }}
              </BmButton>
            </div>
          </article>
        </div>
      </template>

      <!-- Flows Automation -->
      <template v-else-if="activeTab === 'flows'">
        <div class="bm-card bm-autolist-create">
          <div class="bm-flow-head">
            <div>
              <h2>Automation Flows v2</h2>
              <p class="bm-page-sub">
                Comment-to-DM, keyword DM, Story reply/mention, mandatory-follow gates, natural human delays, spam auto-hide, and FB comment auto-like.
              </p>
            </div>
            <BmButton variant="primary" size="sm" @click="openNewFlowModal">+ New flow</BmButton>
          </div>
        </div>

        <section class="bm-flow-templates">
          <h3>Ready-to-use Flow Templates</h3>
          <div class="bm-autolist-grid">
            <article v-for="ftpl in flowTemplates" :key="ftpl.id" class="bm-card bm-al-card">
              <div class="bm-al-card__head">
                <strong>{{ ftpl.name }}</strong>
                <NetworkBadge :network="ftpl.network" />
              </div>
              <div class="bm-flow-tags">
                <BmBadge tone="accent">{{ formatTriggerLabel(ftpl.triggerType) }}</BmBadge>
                <BmBadge v-if="ftpl.requireFollow" tone="warning">Follow gate</BmBadge>
                <BmBadge v-if="ftpl.autoHideSpam || ftpl.triggerType === 'spam_guard'" tone="danger">Spam auto-hide</BmBadge>
                <BmBadge v-if="ftpl.delayPreset && ftpl.delayPreset !== 'instant'" tone="neutral">
                  Delay: {{ ftpl.delayPreset }}
                </BmBadge>
              </div>
              <p class="bm-al-card__rule">{{ ftpl.description }}</p>
              <BmButton variant="secondary" size="sm" @click="applyFlowTemplate(ftpl)">
                Use flow template
              </BmButton>
            </article>
          </div>
        </section>

        <BmStateView
          v-if="flows.length === 0"
          kind="empty"
          badge-text="No flows"
          title="No automation flows configured for this brand"
          description="Create a Comment-to-DM, Story reply, keyword DM, or spam-guard flow, or apply a template above."
        />

        <div v-else class="bm-autolist-grid">
          <article v-for="fl in flows" :key="fl.id" class="bm-card bm-al-card">
            <div class="bm-al-card__head">
              <span class="bm-flow-title">
                <NetworkBadge :network="fl.network" />
                <strong>{{ fl.name }}</strong>
              </span>
              <BmBadge :tone="fl.status === 'ACTIVE' ? 'success' : 'warning'">{{ fl.status }}</BmBadge>
            </div>
            <div class="bm-flow-tags">
              <BmBadge tone="accent">{{ formatTriggerLabel(fl.triggerType) }}</BmBadge>
              <BmBadge v-if="fl.delayPreset && fl.delayPreset !== 'instant'" tone="neutral">
                Delay: {{ formatDelayLabel(fl.delayPreset) }}
              </BmBadge>
              <BmBadge v-if="fl.requireFollow" tone="warning">Follow gate</BmBadge>
              <BmBadge v-if="fl.autoHideSpam || fl.triggerType === 'spam_guard'" tone="danger">Spam auto-hide</BmBadge>
              <BmBadge v-if="fl.autoLikeComment" tone="success">Auto-like</BmBadge>
              <BmBadge v-if="fl.sendPublicReply" tone="neutral">Public reply</BmBadge>
            </div>
            <p class="bm-al-card__rule">
              {{ fl.commentTrigger === 'all' ? 'Trigger: all inbound items' : `Keywords: ${fl.keywords.join(', ')}` }}
            </p>
            <p v-if="fl.spamKeywords?.length" class="bm-al-card__rule">
              Spam hide keywords: {{ fl.spamKeywords.join(', ') }}
            </p>
            <p class="bm-post-slot__copy">{{ fl.dmText }}</p>
            <div class="bm-al-card__foot">
              <span class="tabular-nums">{{ fl.executionsCount }} runs</span>
              <div class="bm-flow-actions">
                <BmButton variant="secondary" size="sm" @click="toggleFlowStatus(fl)">
                  {{ fl.status === 'ACTIVE' ? 'Pause' : 'Activate' }}
                </BmButton>
                <BmButton variant="secondary" size="sm" @click="deleteFlow(fl)">
                  Delete
                </BmButton>
              </div>
            </div>
          </article>
        </div>
      </template>

      <!-- Posts Library -->
      <template v-else-if="activeTab === 'library'">
        <div class="bm-card bm-autolist-create">
          <h2>Save Reusable Post Template</h2>
          <form class="bm-autolist-form" @submit.prevent="createLibraryTemplate">
            <div>
              <label for="lib-title" class="bm-label">Template title</label>
              <input id="lib-title" v-model="libTitle" type="text" class="bm-input" placeholder="Product Launch Reminder" required />
            </div>
            <div>
              <label for="lib-copy" class="bm-label">Template caption</label>
              <input id="lib-copy" v-model="libText" type="text" class="bm-input" placeholder="Reusable caption text..." required />
            </div>
            <BmButton type="submit" variant="primary">Save to library</BmButton>
          </form>
        </div>

        <BmStateView
          v-if="libraryPosts.length === 0"
          kind="empty"
          badge-text="Library empty"
          title="No saved templates in Posts Library"
          description="Save repeatable captions above to insert them quickly into the post scheduler."
        />

        <div v-else class="bm-autolist-grid">
          <article v-for="item in libraryPosts" :key="item.id" class="bm-card bm-al-card">
            <h3>{{ item.title }}</h3>
            <p class="bm-al-card__rule">{{ item.text }}</p>
            <div class="bm-al-card__foot">
              <BmButton variant="primary" size="sm" @click="useLibraryItem(item)">
                Use in composer
              </BmButton>
              <BmButton variant="danger" size="sm" @click="deleteLibraryItem(item.id)">
                Remove
              </BmButton>
            </div>
          </article>
        </div>
      </template>

      <!-- Idea Board (4-Stage Content Kanban) -->
      <template v-else-if="activeTab === 'ideas'">
        <div class="bm-card bm-idea-toolbar">
          <form class="bm-idea-form" @submit.prevent="createIdea">
            <input
              v-model="ideaDraft.title"
              type="text"
              class="bm-input"
              placeholder="New content idea or hook..."
              required
            />
            <input
              v-model="ideaDraft.pillar"
              type="text"
              class="bm-input"
              placeholder="Pillar (e.g. Education, Promo)"
            />
            <select v-model="ideaDraft.stage" class="bm-select" aria-label="Initial stage">
              <option value="BACKLOG">Backlog</option>
              <option value="WRITING">Writing</option>
              <option value="READY">Ready</option>
              <option value="SCHEDULED">Scheduled</option>
            </select>
            <BmButton type="submit" variant="primary" size="sm" :loading="savingIdea">+ Add idea</BmButton>
            <textarea
              v-model="ideaDraft.notes"
              class="bm-textarea bm-idea-form__notes"
              placeholder="Optional draft angles, CTA, reference notes..."
            ></textarea>
          </form>
        </div>

        <div class="bm-idea-board">
          <section v-for="col in ideaColumns" :key="col.stage" class="bm-idea-col bm-card">
            <header class="bm-idea-col__head">
              <strong>{{ col.label }}</strong>
              <BmBadge tone="neutral">{{ ideasByStage(col.stage).length }}</BmBadge>
            </header>
            <p v-if="ideasByStage(col.stage).length === 0" class="bm-page-sub bm-idea-empty">
              No ideas in {{ col.label.toLowerCase() }}.
            </p>
            <article v-for="idea in ideasByStage(col.stage)" :key="idea.id" class="bm-idea-card">
              <div class="bm-idea-card__top">
                <strong>{{ idea.title }}</strong>
                <BmBadge v-if="idea.pillar" tone="accent">{{ idea.pillar }}</BmBadge>
              </div>
              <p v-if="idea.notes" class="bm-idea-card__notes">{{ idea.notes }}</p>
              <div class="bm-idea-card__nets">
                <NetworkBadge v-for="n in idea.targetNetworks" :key="n" :network="n" />
              </div>
              <div class="bm-idea-card__foot">
                <select
                  :value="idea.stage"
                  class="bm-select bm-select--xs"
                  :aria-label="`Move ${idea.title} stage`"
                  @change="moveIdeaStage(idea, ($event.target as HTMLSelectElement).value as PlannerIdeaStage)"
                >
                  <option value="BACKLOG">Backlog</option>
                  <option value="WRITING">Writing</option>
                  <option value="READY">Ready</option>
                  <option value="SCHEDULED">Scheduled</option>
                </select>
                <BmButton
                  variant="secondary"
                  size="sm"
                  @click="openIdeaInComposer(idea)"
                >
                  Compose
                </BmButton>
                <BmButton
                  v-if="!idea.linkedPostId"
                  variant="primary"
                  size="sm"
                  @click="promoteIdeaToDraft(idea)"
                >
                  To draft
                </BmButton>
                <BmButton
                  variant="danger"
                  size="sm"
                  @click="deleteIdea(idea.id)"
                >
                  Del
                </BmButton>
              </div>
            </article>
          </section>
        </div>
      </template>

      <!-- Deleted Posts Trash -->
      <template v-else-if="activeTab === 'deleted'">
        <BmStateView
          v-if="deletedPosts.length === 0"
          kind="empty"
          badge-text="Trash empty"
          title="No deleted posts waiting for recovery"
          description="Posts removed from the Calendar or List appear here so you can restore them."
        />

        <div v-else class="bm-card bm-table-scroll">
          <div class="bm-calendar-bar">
            <span class="bm-page-sub tabular-nums">
              Showing {{ deletedTotal === 0 ? 0 : deletedOffset + 1 }}-{{
                Math.min(deletedOffset + deletedPosts.length, deletedTotal)
              }}
              of {{ deletedTotal }} deleted posts
            </span>
            <div class="bm-calendar-bar__actions">
              <BmButton
                variant="secondary"
                size="sm"
                :disabled="deletedOffset === 0"
                @click="loadDeletedPage(Math.max(0, deletedOffset - deletedLimit))"
              >
                Previous
              </BmButton>
              <BmButton
                variant="secondary"
                size="sm"
                :disabled="!deletedHasMore"
                @click="loadDeletedPage(deletedOffset + deletedLimit)"
              >
                Next
              </BmButton>
            </div>
          </div>
          <table class="bm-table">
            <thead>
              <tr>
                <th>Original Schedule</th>
                <th>Networks</th>
                <th>Caption</th>
                <th>Deleted At</th>
                <th>Restore</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="dp in deletedPosts" :key="dp.id">
                <td class="tabular-nums">{{ dp.scheduledAt.replace('T', ' ') }}</td>
                <td>
                  <div class="bm-net-list">
                    <NetworkBadge v-for="n in dp.networks" :key="n" :network="n" />
                  </div>
                </td>
                <td>{{ dp.text }}</td>
                <td class="tabular-nums">{{ dp.deletedAt.slice(0, 10) }}</td>
                <td>
                  <BmButton variant="secondary" size="sm" @click="restorePost(dp.id)">
                    Restore to calendar
                  </BmButton>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>

      <!-- Best Time to Post Heatmap -->
      <template v-else>
        <div class="bm-card bm-heatmap-card">
          <div class="bm-heatmap-head">
            <div>
              <h2>Audience Activity Heatmap (0 to 100 engagement score)</h2>
              <p>Select a channel to view suggested publication windows.</p>
            </div>
            <div>
              <label for="bt-network" class="sr-only">Heatmap channel</label>
              <select id="bt-network" v-model="bestTimesNetwork" class="bm-select" @change="loadBestTimes">
                <option value="instagram">Instagram</option>
                <option value="tiktok">TikTok</option>
                <option value="linkedin">LinkedIn</option>
                <option value="youtube">YouTube</option>
              </select>
            </div>
          </div>

          <div class="bm-table-scroll">
            <table class="bm-heat-table">
              <thead>
                <tr>
                  <th>Day</th>
                  <th v-for="hr in 24" :key="hr" class="tabular-nums">{{ String(hr - 1).padStart(2, '0') }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="(row, dIdx) in bestTimesMatrix" :key="dIdx">
                  <th>{{ bestTimesDays[dIdx] }}</th>
                  <td
                    v-for="(score, hIdx) in row"
                    :key="hIdx"
                    class="bm-heat-cell tabular-nums"
                    :class="score >= 70 ? 'bm-heat--high' : score >= 45 ? 'bm-heat--mid' : 'bm-heat--low'"
                    :title="`${bestTimesDays[dIdx]} ${String(hIdx).padStart(2, '0')}:00 - score ${score}`"
                  >
                    {{ score }}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </template>

      <!-- End Main Planner Workspace -->
      </template>

      <!-- AI Caption Assistant Modal -->
      <BmModal :open="aiModalOpen" title="AI Caption Assistant" @close="aiModalOpen = false">
        <form class="vs-stack" @submit.prevent="generateAiCopy">
          <p class="vs-sub">Describe your topic and generate a ready-to-publish draft using your configured AI model.</p>
          <div>
            <label for="ai-prompt" class="bm-label">Post topic</label>
            <input
              id="ai-prompt"
              v-model="aiPrompt"
              type="text"
              class="bm-input"
              placeholder="e.g. Weekend flash sale 20% off new collection"
            />
          </div>
          <div>
            <label for="ai-lang" class="bm-label">Language</label>
            <select id="ai-lang" v-model="aiLang" class="bm-select">
              <option value="id">Indonesian</option>
              <option value="en">English</option>
              <option value="es">Spanish</option>
            </select>
          </div>
          <p v-if="aiModalError" class="bm-error-text" role="alert">{{ aiModalError }}</p>
          <div class="bm-modal-actions">
            <BmButton type="button" variant="secondary" @click="aiModalOpen = false">Cancel</BmButton>
            <BmButton type="submit" variant="primary" :loading="aiGenerating">
              Generate draft
            </BmButton>
          </div>
        </form>
      </BmModal>

      <!-- Compare All Channels Modal -->
      <BmModal :open="compareModalOpen" :wide="true" title="Compare channels" @close="compareModalOpen = false">
        <div v-if="postForm.networks.length === 0" class="vs-sub">
          Select destination channels first to compare previews side-by-side.
        </div>
        <div v-else class="vs-multigrid">
          <article v-for="net in postForm.networks" :key="`cmp-${net}`" class="vs-multicard">
            <div class="vs-multicard__head">
              <NetworkBadge :network="net" />
              <strong class="vs-cap">{{ net }}</strong>
              <small>{{ previewSpecFor(net).shortFormat }}</small>
            </div>
            <div :class="['vs-multicard__pic', previewSpecFor(net).aspectClass]">
              <img
                v-if="activePreviewMedia && mediaThumbSrc(activePreviewMedia)"
                :src="mediaThumbSrc(activePreviewMedia)"
                :alt="`${net} preview`"
              />
              <span v-else class="vs-sub">No media</span>
            </div>
            <p v-if="previewSpecFor(net).layout !== 'story'" class="vs-multicard__copy">
              {{ effectivePreviewText(net) || 'Your caption will appear here.' }}
            </p>
            <p v-else class="vs-multicard__copy vs-sub">
              24h Story (full-screen vertical, no feed caption)
            </p>
          </article>
        </div>
      </BmModal>

      <!-- CSV Bulk Import Modal -->
      <BmModal :open="bulkModalOpen" :wide="true" title="Bulk CSV Import (up to 100 rows)" @close="bulkModalOpen = false">
        <div class="bm-form-stack">
          <div class="bm-copy-head">
            <p class="bm-page-sub">
              Required columns: <code>text</code>, <code>scheduledAt</code>, <code>networks</code>. Optional: <code>status</code>, <code>firstComment</code>, <code>mediaUrls</code>, <code>igPlacement</code>, <code>collaborators</code>, <code>title</code>, <code>boardId</code>, <code>link</code>, <code>threadParts</code> (separated by <code>||</code>).
            </p>
            <BmButton type="button" variant="secondary" size="sm" @click="downloadCsvTemplate">
              Download template
            </BmButton>
          </div>
          <div class="bm-ov-grid">
            <div>
              <label for="bulk-csv-file" class="bm-label">Upload .csv file</label>
              <input id="bulk-csv-file" type="file" accept=".csv,text/csv" class="bm-input" @change="handleBulkFileSelect" />
            </div>
            <div>
              <label for="bulk-csv-status" class="bm-label">Default row status</label>
              <select id="bulk-csv-status" v-model="bulkDefaultStatus" class="bm-select">
                <option value="DRAFT">DRAFT (recommended for review)</option>
                <option value="SCHEDULED">SCHEDULED (counts toward monthly quota)</option>
              </select>
            </div>
          </div>
          <div>
            <label for="bulk-csv-text" class="bm-label">Or paste CSV directly</label>
            <textarea
              id="bulk-csv-text"
              v-model="bulkCsvText"
              class="bm-textarea"
              placeholder="text,scheduledAt,networks,status,mediaUrls&#10;&quot;Hello Voution!&quot;,2026-12-15T10:00,&quot;instagram,telegram&quot;,DRAFT,https://example.com/banner.jpg"
            ></textarea>
          </div>
          <p v-if="bulkError" class="bm-error-text" role="alert">{{ bulkError }}</p>
          <div v-if="bulkPreview" class="bm-bulk-preview">
            <p class="bm-page-sub">
              Parsed <strong>{{ bulkPreview.totalRows }}</strong> rows:
              <strong>{{ bulkPreview.validCount }}</strong> valid,
              <strong>{{ bulkPreview.errorCount }}</strong> with errors
              <span v-if="bulkPreview.truncated">(capped at 100 rows)</span>.
            </p>
            <div class="bm-table-scroll">
              <table class="bm-bulk-table">
                <thead>
                  <tr>
                    <th>Row</th>
                    <th>Status</th>
                    <th>Networks</th>
                    <th>Notes / Errors</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="row in bulkPreview.rows.slice(0, 30)" :key="row.rowNumber">
                    <td class="tabular-nums">{{ row.rowNumber }}</td>
                    <td>
                      <BmBadge :tone="row.ok ? 'success' : 'danger'">{{ row.ok ? 'Valid' : 'Error' }}</BmBadge>
                    </td>
                    <td>{{ row.post?.networks.join(', ') || '-' }}</td>
                    <td>
                      {{ row.ok ? (row.warnings.join('; ') || row.post?.text.slice(0, 70)) : row.errors.join('; ') }}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
          <div class="bm-modal-actions">
            <BmButton variant="secondary" @click="bulkModalOpen = false">Cancel</BmButton>
            <BmButton variant="secondary" :loading="bulkRunning" @click="runBulkImport(true)">
              Preview &amp; validate
            </BmButton>
            <BmButton
              variant="primary"
              :loading="bulkRunning"
              :disabled="!bulkCsvText.trim()"
              @click="runBulkImport(false)"
            >
              Import valid rows
            </BmButton>
          </div>
        </div>
      </BmModal>

      <!-- Create Flow Modal -->
      <BmModal :open="flowModalOpen" title="Create Automation Flow" @close="flowModalOpen = false">
        <form class="bm-form-stack" @submit.prevent="submitFlow">
          <div>
            <label for="fl-name" class="bm-label">Flow name</label>
            <input id="fl-name" v-model="flowForm.name" type="text" class="bm-input" placeholder="Comment Guide Delivery" required />
          </div>
          <div class="bm-two-col">
            <div>
              <label for="fl-net" class="bm-label">Network</label>
              <select id="fl-net" v-model="flowForm.network" class="bm-select">
                <option value="instagram">Instagram</option>
                <option value="facebook">Facebook / Messenger</option>
                <option value="tiktok">TikTok</option>
              </select>
            </div>
            <div>
              <label for="fl-trig" class="bm-label">Trigger type</label>
              <select id="fl-trig" v-model="flowForm.triggerType" class="bm-select">
                <option value="comment">Comment-to-DM</option>
                <option value="dm_keyword">Keyword DM / Messenger</option>
                <option value="story_reply">Story reply</option>
                <option value="story_mention">Story mention</option>
                <option value="spam_guard">Spam keyword auto-hide</option>
              </select>
            </div>
          </div>
          <div class="bm-two-col">
            <div>
              <label for="fl-mode" class="bm-label">Match rule</label>
              <select id="fl-mode" v-model="flowForm.commentTrigger" class="bm-select">
                <option value="withKeywords">Specific keywords</option>
                <option value="all">All messages / comments</option>
              </select>
            </div>
            <div>
              <label for="fl-delay" class="bm-label">Natural delay preset</label>
              <select id="fl-delay" v-model="flowForm.delayPreset" class="bm-select">
                <option value="instant">Instant (0s)</option>
                <option value="casual">Casual (15-45s)</option>
                <option value="human">Natural human (1-3m)</option>
                <option value="relaxed">Relaxed batch (5-10m)</option>
              </select>
            </div>
          </div>
          <div v-if="flowForm.commentTrigger === 'withKeywords'">
            <label for="fl-kw" class="bm-label">
              {{ flowForm.triggerType === 'spam_guard' ? 'Spam keywords to auto-hide (comma-separated)' : 'Trigger keywords (comma-separated)' }}
            </label>
            <input id="fl-kw" v-model="flowForm.keywordsText" type="text" class="bm-input" placeholder="GUIDE, CHECKLIST, PROMO" />
          </div>
          <div v-if="flowForm.triggerType !== 'spam_guard'">
            <label for="fl-dm" class="bm-label">Automated DM message</label>
            <textarea id="fl-dm" v-model="flowForm.dmText" class="bm-textarea" placeholder="Here is the requested link..." required></textarea>
          </div>
          <div v-if="flowForm.triggerType !== 'spam_guard'">
            <label for="fl-url" class="bm-label">Destination link URL (optional)</label>
            <input id="fl-url" v-model="flowForm.buttonUrl" type="url" class="bm-input" placeholder="https://example.com/guide" />
          </div>

          <div v-if="flowForm.triggerType !== 'spam_guard'" class="bm-flow-checks">
            <label class="bm-check-row">
              <input v-model="flowForm.requireFollow" type="checkbox" />
              <span>Mandatory-follow gate (send follow prompt until follower is verified)</span>
            </label>
            <input
              v-if="flowForm.requireFollow"
              v-model="flowForm.followPromptText"
              type="text"
              class="bm-input"
              placeholder="Please follow our account first, then reply DONE to unlock your link."
            />

            <label v-if="flowForm.triggerType === 'comment'" class="bm-check-row">
              <input v-model="flowForm.sendPublicReply" type="checkbox" />
              <span>Rotate optional public reply under the comment</span>
            </label>
            <input
              v-if="flowForm.triggerType === 'comment' && flowForm.sendPublicReply"
              v-model="flowForm.publicRepliesText"
              type="text"
              class="bm-input"
              placeholder="Sent to your DM!, Check your inbox!"
            />

            <label v-if="flowForm.triggerType === 'comment'" class="bm-check-row">
              <input v-model="flowForm.autoLikeComment" type="checkbox" />
              <span>Auto-like matching comment (FB Graph live; TikTok API unsupported, logs skipped)</span>
            </label>

            <label v-if="flowForm.triggerType === 'comment'" class="bm-check-row">
              <input v-model="flowForm.autoHideSpam" type="checkbox" />
              <span>Also auto-hide spam comments before running DM</span>
            </label>
            <input
              v-if="flowForm.triggerType === 'comment' && flowForm.autoHideSpam"
              v-model="flowForm.spamKeywordsText"
              type="text"
              class="bm-input"
              placeholder="JUDOL, SLOT, GACOR, CRYPTO SIGNAL"
            />
          </div>

          <div class="bm-modal-actions">
            <BmButton variant="secondary" @click="flowModalOpen = false">Cancel</BmButton>
            <BmButton type="submit" variant="primary">Create flow</BmButton>
          </div>
        </form>
      </BmModal>
    </div>
  </AppShell>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import AppShell from '@/components/layout/AppShell.vue';
import BmBadge from '@/components/common/designSystem/atoms/BmBadge.vue';
import BmButton from '@/components/common/designSystem/atoms/BmButton.vue';
import BmModal from '@/components/common/designSystem/atoms/BmModal.vue';
import BmStateView from '@/components/common/designSystem/atoms/BmStateView.vue';
import BmTabs from '@/components/common/designSystem/atoms/BmTabs.vue';
import NetworkBadge from '@/components/common/designSystem/atoms/NetworkBadge.vue';
import { useAppStore } from '@/stores/appStore';
import { ApiError, apiRequest } from '@/services/api';
import { extractVideoFilmstrip, extractVideoFrame } from '@/utils/videoThumbnail';
import {
  formatDateTimeInTimeZone,
  todayDateInTimeZone,
  utcIsoToZonedLocal
} from '@/utils/timezone';
import type {
  AutoList,
  AutoListEntry,
  AutomationFlow,
  DeletedPlannerPost,
  FlowDelayPreset,
  FlowTemplate,
  FlowTriggerType,
  LibraryPostTemplate,
  MediaCapabilities,
  NetworkKey,
  NetworkPostOverride,
  PlannerIdea,
  PlannerIdeaStage,
  PlannerMediaItem,
  PlannerPost,
  SocialPostFormat
} from '@/types/api';
import { createLatestRequestGuard } from '@/utils/latestRequest';

const route = useRoute();
const router = useRouter();
const store = useAppStore();
const plannerRequests = createLatestRequestGuard();
const pageError = ref('');

const tabs = [
  { id: 'calendar', label: 'Calendar' },
  { id: 'list', label: 'List' },
  { id: 'ideas', label: 'Idea Board' },
  { id: 'autolists', label: 'AutoLists' },
  { id: 'flows', label: 'Flows' },
  { id: 'library', label: 'Posts Library' },
  { id: 'deleted', label: 'Trash' },
  { id: 'history', label: 'History' },
  { id: 'best-times', label: 'Best Time to Post' }
];

function resolveTabFromPath(path: string): string {
  const seg = path.split('/')[2] || '';
  if (
    seg === 'list' ||
    seg === 'ideas' ||
    seg === 'autolists' ||
    seg === 'flows' ||
    seg === 'library' ||
    seg === 'deleted' ||
    seg === 'history' ||
    seg === 'best-times'
  ) {
    return seg;
  }
  return 'calendar';
}

const activeTab = ref(resolveTabFromPath(route.path));
const loading = ref(true);
const saving = ref(false);
const composerOpen = ref(false);
const remixHint = ref('');
const flowModalOpen = ref(false);
const formError = ref('');
const dstSuggestion = ref<{ localTime: string; utcIso: string } | null>(null);

const posts = ref<PlannerPost[]>([]);
const deletedPosts = ref<DeletedPlannerPost[]>([]);
const deletedTotal = ref(0);
const deletedOffset = ref(0);
const deletedLimit = 50;
const deletedHasMore = ref(false);
const pendingReviewDraft = ref<{
  id: string;
  blogId: number;
  submissionId: string;
  text: string;
  networks: NetworkKey[];
  scheduledAt: string;
} | null>(null);
const libraryPosts = ref<LibraryPostTemplate[]>([]);
const autolists = ref<AutoList[]>([]);
const flows = ref<AutomationFlow[]>([]);
const flowTemplates = ref<FlowTemplate[]>([]);

const autoName = ref('');
const autoRule = ref('Every Monday and Thursday at 09:30');
const autoEntryDrafts = ref<Record<string, string>>({});
const libTitle = ref('');
const libText = ref('');

const bestTimesNetwork = ref('instagram');
const bestTimesDays = ref<string[]>([]);
const bestTimesMatrix = ref<number[][]>([]);

const brandTimeZone = computed(() => store.activeBrand?.timezone || 'Asia/Jakarta');

function computeDefaultLocalSchedule(): string {
  return utcIsoToZonedLocal(
    new Date(Date.now() + 2 * 3600 * 1000).toISOString(),
    brandTimeZone.value
  );
}

function formatScheduleForDisplay(iso: string): string {
  return `${utcIsoToZonedLocal(iso, brandTimeZone.value).replace('T', ' ')} (${brandTimeZone.value})`;
}

const composerNetworks: NetworkKey[] = [
  'instagram',
  'facebook',
  'threads',
  'tiktok',
  'youtube',
  'linkedin',
  'twitter',
  'bluesky',
  'pinterest',
  'telegram',
  'discord'
];
const MAX_TEXT_BY_NETWORK: Partial<Record<NetworkKey, number>> = {
  twitter: 280,
  bluesky: 300,
  threads: 500,
  pinterest: 800,
  discord: 2000,
  instagram: 2200,
  tiktok: 2200,
  linkedin: 3000,
  telegram: 4096,
  youtube: 5000
};
const availableReviewers = ref<Array<{ email: string; name: string; role: string; isDefault: boolean }>>([]);
const mediaCaps = ref<MediaCapabilities | null>(null);
const channelsDropdownOpen = ref(false);
const customizePerChannel = ref(false);
const scheduleEnabled = ref(true);
const previewViewport = ref<'desktop' | 'mobile'>('desktop');
const devicePreviewNet = ref<NetworkKey>('instagram');
const previewSlideIndex = ref(0);
const previewVideoPlaying = ref(false);

function selectPreviewTile(idx: number): void {
  previewVideoPlaying.value = false;
  previewSlideIndex.value = idx;
}
const activeOverrideNet = ref<NetworkKey | null>(null);
const composerIdempotencyKey = ref('');
const draggingMedia = ref(false);
const draggedMediaIdx = ref<number | null>(null);
const dragOverMediaIdx = ref<number | null>(null);
const aiModalOpen = ref(false);
const aiModalError = ref('');
const compareModalOpen = ref(false);
const captionTextareaEl = ref<HTMLTextAreaElement | null>(null);
const mediaFileInputEl = ref<HTMLInputElement | null>(null);
const studioPreviewEl = ref<HTMLElement | null>(null);

// Instant client-side thumbnails, pixel dimensions & local video object URLs kept strictly out of persisted postForm.media JSON
const localMediaThumbs = ref<Record<string, string>>({});
const localMediaDims = ref<Record<string, string>>({});
const localVideoFiles = new Map<string, File>();
const localVideoObjectUrls = new Map<string, string>();
const activeMetaPollTimers = new Map<string, number>();

function revokeLocalVideoUrls(): void {
  for (const url of localVideoObjectUrls.values()) {
    URL.revokeObjectURL(url);
  }
  localVideoObjectUrls.clear();
}

function videoPlaybackSrc(m: PlannerMediaItem): string {
  const key = mediaThumbKey(m);
  const localFile = localVideoFiles.get(key);
  if (localFile) {
    let url = localVideoObjectUrls.get(key);
    if (!url) {
      url = URL.createObjectURL(localFile);
      localVideoObjectUrls.set(key, url);
    }
    return url;
  }
  return m.url;
}

function recordMediaDimensions(m: PlannerMediaItem, ev: Event): void {
  const img = ev.target as HTMLImageElement | null;
  if (!img || !img.naturalWidth || !img.naturalHeight) return;
  const key = mediaThumbKey(m);
  const label = `${img.naturalWidth} × ${img.naturalHeight}`;
  if (localMediaDims.value[key] !== label) {
    localMediaDims.value = { ...localMediaDims.value, [key]: label };
  }
}

function onMediaCardDragOver(ev: DragEvent): void {
  if (draggedMediaIdx.value !== null) return;
  if (ev.dataTransfer?.types?.includes('Files')) {
    draggingMedia.value = true;
  }
}

function onMediaCardDragLeave(ev: DragEvent): void {
  const current = ev.currentTarget as HTMLElement | null;
  const related = ev.relatedTarget as Node | null;
  if (current && related && current.contains(related)) return;
  draggingMedia.value = false;
}

function onMediaRowDragStart(idx: number, ev: DragEvent): void {
  draggedMediaIdx.value = idx;
  dragOverMediaIdx.value = idx;
  if (ev.dataTransfer) {
    ev.dataTransfer.effectAllowed = 'move';
    ev.dataTransfer.setData('text/plain', String(idx));
  }
}

function onMediaRowDragOver(idx: number, ev: DragEvent): void {
  if (draggedMediaIdx.value !== null) {
    if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'move';
    dragOverMediaIdx.value = idx;
    return;
  }
  if (ev.dataTransfer?.types?.includes('Files')) {
    draggingMedia.value = true;
  }
}

async function onMediaRowDrop(targetIdx: number, ev: DragEvent): Promise<void> {
  if (ev.dataTransfer?.files && ev.dataTransfer.files.length > 0 && draggedMediaIdx.value === null) {
    await handleMediaDrop(ev);
    return;
  }
  const fromIdx = draggedMediaIdx.value;
  draggedMediaIdx.value = null;
  dragOverMediaIdx.value = null;
  if (fromIdx === null || fromIdx === targetIdx) return;
  const list = [...postForm.value.media];
  const [moved] = list.splice(fromIdx, 1);
  if (!moved) return;
  list.splice(targetIdx, 0, moved);
  postForm.value.media = list;
  previewSlideIndex.value = targetIdx;
  if (coverPickerIndex.value === fromIdx) coverPickerIndex.value = targetIdx;
}

function onMediaRowDragEnd(): void {
  draggedMediaIdx.value = null;
  dragOverMediaIdx.value = null;
}

function scrollToStudioPreview(): void {
  studioPreviewEl.value?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function triggerMediaPicker(): void {
  mediaFileInputEl.value?.click();
}

function insertCaptionSymbol(symbol: '#' | '@'): void {
  const el = captionTextareaEl.value;
  if (!el) {
    postForm.value.text += symbol;
    return;
  }
  const start = el.selectionStart ?? postForm.value.text.length;
  const end = el.selectionEnd ?? postForm.value.text.length;
  const before = postForm.value.text.slice(0, start);
  const after = postForm.value.text.slice(end);
  postForm.value.text = `${before}${symbol}${after}`;
  window.requestAnimationFrame(() => {
    el.focus();
    el.setSelectionRange(start + symbol.length, start + symbol.length);
  });
}

function openAiAssistantModal(): void {
  aiModalError.value = '';
  aiModalOpen.value = true;
}

const destinationsSummary = computed(() => {
  const nets = postForm.value.networks;
  if (nets.length === 0) return 'Select channels to post to';
  const pretty = nets.map((n) => n.charAt(0).toUpperCase() + n.slice(1));
  if (pretty.length === 1) return pretty[0];
  if (pretty.length === 2) return `${pretty[0]} and ${pretty[1]}`;
  return `${pretty[0]}, ${pretty[1]} +${pretty.length - 2} more`;
});

function previewOptionLabel(net: NetworkKey): string {
  const name = net.charAt(0).toUpperCase() + net.slice(1);
  return `${name} ${previewSpecFor(net).shortFormat} preview`;
}

const hasPlatformSpecificOptions = computed(() =>
  postForm.value.networks.some(
    (n) =>
      n === 'tiktok' ||
      n === 'youtube' ||
      n === 'threads' ||
      n === 'pinterest' ||
      n === 'linkedin' ||
      n === 'telegram' ||
      n === 'discord'
  )
);

const activeOverrideSelectNet = computed<NetworkKey>(() => {
  const nets = postForm.value.networks;
  if (activeOverrideNet.value && nets.includes(activeOverrideNet.value)) return activeOverrideNet.value;
  return nets[0] || 'instagram';
});

function selectOverrideChannel(net: NetworkKey): void {
  activeOverrideNet.value = net;
  devicePreviewNet.value = net;
}

function handleCustomizeToggle(): void {
  if (customizePerChannel.value && postForm.value.networks.length > 0) {
    const target = activeOverrideSelectNet.value;
    activeOverrideNet.value = target;
    devicePreviewNet.value = target;
  }
}

function handleNetworkFormatSelect(net: NetworkKey, fmt: SocialPostFormat): void {
  setNetworkFormat(net, fmt);
  devicePreviewNet.value = net;
}

const formattedStudioSchedule = computed(() => {
  const raw = postForm.value.scheduledAt?.trim();
  if (!raw) return 'Select publish time';
  return `${raw.replace('T', ', ')} (${brandTimeZone.value})`;
});

const composerPrimaryLabel = computed(() => {
  if (!scheduleEnabled.value) return 'Publish now';
  return postForm.value.requestReview ? 'Submit for review' : 'Schedule';
});

async function saveStudioDraft(): Promise<void> {
  await submitPost(undefined, { forceDraft: true });
}

async function handleComposerPrimarySubmit(): Promise<void> {
  await submitPost(undefined, { publishNow: !scheduleEnabled.value });
}

const coverPickerIndex = ref<number | null>(null);
const coverPickerLoading = ref(false);
const coverPickerNote = ref('');
const coverDurationSec = ref(0);
const coverSelectedTimeSec = ref(0);
const coverPreviewDataUrl = ref('');
const coverFilmstrip = ref<Array<{ timeSec: number; dataUrl: string }>>([]);
const savingCustomCover = ref(false);

function mediaThumbKey(m: PlannerMediaItem): string {
  return m.id || m.url;
}

function mediaThumbSrc(m: PlannerMediaItem): string {
  if (m.type === 'IMAGE') return m.url;
  if (m.thumbnailUrl) return m.thumbnailUrl;
  return localMediaThumbs.value[mediaThumbKey(m)] || '';
}

const activePreviewMedia = computed<PlannerMediaItem | null>(() => {
  const list = postForm.value.media;
  if (list.length === 0) return null;
  const idx = Math.max(0, Math.min(previewSlideIndex.value, list.length - 1));
  return list[idx] || list[0];
});

function stepPreviewSlide(delta: number): void {
  const len = postForm.value.media.length;
  previewVideoPlaying.value = false;
  if (len <= 1) {
    previewSlideIndex.value = 0;
    return;
  }
  previewSlideIndex.value = (previewSlideIndex.value + delta + len) % len;
}

const activeDevicePreviewNet = computed<NetworkKey>(() => {
  const nets = postForm.value.networks;
  if (nets.includes(devicePreviewNet.value)) return devicePreviewNet.value;
  return nets[0] || 'instagram';
});

function formatOptionsFor(net: NetworkKey): Array<{ value: SocialPostFormat; label: string }> {
  if (net === 'instagram') {
    return [
      { value: 'FEED', label: 'Feed / Carousel' },
      { value: 'REELS', label: 'Reels 9:16' },
      { value: 'STORY', label: 'Story 9:16' }
    ];
  }
  if (net === 'facebook') {
    return [
      { value: 'FEED', label: 'Feed / Album' },
      { value: 'REELS', label: 'Reels 9:16' },
      { value: 'STORY', label: 'Story 9:16' }
    ];
  }
  if (net === 'youtube') {
    return [
      { value: 'VIDEO', label: 'Video 16:9' },
      { value: 'SHORT', label: 'Shorts 9:16' }
    ];
  }
  if (net === 'tiktok') {
    return [
      { value: 'VIDEO', label: 'Video 9:16' },
      { value: 'CAROUSEL', label: 'Photo Carousel' }
    ];
  }
  if (net === 'pinterest') {
    return [
      { value: 'PIN', label: 'Pin 2:3' },
      { value: 'CAROUSEL', label: 'Pin Carousel' }
    ];
  }
  if (net === 'linkedin') {
    return [
      { value: 'FEED', label: 'Post' },
      { value: 'DOCUMENT', label: 'PDF Carousel' }
    ];
  }
  if (net === 'threads') {
    return [
      { value: 'FEED', label: 'Post' },
      { value: 'THREAD', label: 'Thread' }
    ];
  }
  return [{ value: 'FEED', label: 'Post' }];
}

function effectiveFormatFor(net: NetworkKey): SocialPostFormat {
  const ov = getOverride(net);
  const hasVideo = postForm.value.media.some((m) => m.type === 'VIDEO');
  const imgCount = postForm.value.media.filter((m) => m.type === 'IMAGE').length;
  const hasDoc = postForm.value.media.some((m) => m.type === 'DOCUMENT');

  if (net === 'instagram') {
    if (ov.igPlacement === 'STORY' || ov.postFormat === 'STORY') return 'STORY';
    if (ov.igPlacement === 'REELS' || ov.postFormat === 'REELS') return 'REELS';
    if (ov.igPlacement === 'FEED' || ov.postFormat === 'FEED' || ov.postFormat === 'CAROUSEL') return 'FEED';
    return hasVideo && postForm.value.media.length === 1 ? 'REELS' : 'FEED';
  }
  if (net === 'facebook') {
    if (ov.fbPlacement === 'STORY' || ov.postFormat === 'STORY') return 'STORY';
    if (ov.fbPlacement === 'REELS' || ov.postFormat === 'REELS') return 'REELS';
    if (ov.fbPlacement === 'FEED' || ov.postFormat === 'FEED') return 'FEED';
    return 'FEED';
  }
  if (net === 'youtube') {
    return ov.isShort || ov.postFormat === 'SHORT' ? 'SHORT' : 'VIDEO';
  }
  if (net === 'tiktok') {
    if (ov.postFormat === 'CAROUSEL') return 'CAROUSEL';
    if (ov.postFormat === 'VIDEO') return 'VIDEO';
    return !hasVideo && imgCount > 0 ? 'CAROUSEL' : 'VIDEO';
  }
  if (net === 'pinterest') {
    if (ov.postFormat === 'CAROUSEL') return 'CAROUSEL';
    if (ov.postFormat === 'PIN') return 'PIN';
    return imgCount > 1 ? 'CAROUSEL' : 'PIN';
  }
  if (net === 'linkedin') {
    return hasDoc || ov.postFormat === 'DOCUMENT' ? 'DOCUMENT' : 'FEED';
  }
  if (net === 'threads') {
    return (ov.threadParts?.length || 0) > 1 || ov.postFormat === 'THREAD' ? 'THREAD' : 'FEED';
  }
  return 'FEED';
}

function setNetworkFormat(net: NetworkKey, fmt: SocialPostFormat): void {
  if (net === 'instagram') {
    setOverrideField('instagram', 'igPlacement', fmt === 'REELS' || fmt === 'STORY' || fmt === 'FEED' ? fmt : 'FEED');
    setOverrideField('instagram', 'postFormat', fmt);
    return;
  }
  if (net === 'facebook') {
    setOverrideField('facebook', 'fbPlacement', fmt === 'REELS' || fmt === 'STORY' || fmt === 'FEED' ? fmt : 'FEED');
    setOverrideField('facebook', 'postFormat', fmt);
    return;
  }
  if (net === 'youtube') {
    setOverrideField('youtube', 'isShort', fmt === 'SHORT' ? true : undefined);
    setOverrideField('youtube', 'postFormat', fmt);
    return;
  }
  if (net === 'threads' && fmt === 'THREAD' && (getOverride('threads').threadParts?.length || 0) < 2) {
    addThreadPart();
  }
  setOverrideField(net, 'postFormat', fmt === 'FEED' ? undefined : fmt);
}

const hasVerticalVideoChannel = computed(() =>
  postForm.value.networks.some((n) => n === 'instagram' || n === 'facebook' || n === 'youtube' || n === 'tiktok')
);

const hasStoryChannel = computed(() =>
  postForm.value.networks.some((n) => n === 'instagram' || n === 'facebook')
);

const activeQuickFormat = computed<'FEED' | 'REELS' | 'STORY' | ''>(() => {
  const nets = postForm.value.networks;
  if (nets.length === 0) return '';
  const storyNets = nets.filter((n) => n === 'instagram' || n === 'facebook');
  if (storyNets.length > 0 && storyNets.every((n) => effectiveFormatFor(n) === 'STORY')) return 'STORY';
  const reelNets = nets.filter((n) => n === 'instagram' || n === 'facebook' || n === 'youtube' || n === 'tiktok');
  if (
    reelNets.length > 0 &&
    reelNets.every((n) => {
      const f = effectiveFormatFor(n);
      return f === 'REELS' || f === 'SHORT' || (n === 'tiktok' && f === 'VIDEO');
    })
  ) {
    return 'REELS';
  }
  return 'FEED';
});

function applyQuickFormat(mode: 'FEED' | 'REELS' | 'STORY'): void {
  for (const net of postForm.value.networks) {
    if (mode === 'STORY') {
      if (net === 'instagram' || net === 'facebook') setNetworkFormat(net, 'STORY');
    } else if (mode === 'REELS') {
      if (net === 'instagram' || net === 'facebook') setNetworkFormat(net, 'REELS');
      else if (net === 'youtube') setNetworkFormat(net, 'SHORT');
      else if (net === 'tiktok') setNetworkFormat(net, 'VIDEO');
    } else {
      if (net === 'instagram' || net === 'facebook') setNetworkFormat(net, 'FEED');
      else if (net === 'youtube') setNetworkFormat(net, 'VIDEO');
      else if (net === 'tiktok' && postForm.value.media.some((m) => m.type === 'IMAGE')) setNetworkFormat(net, 'CAROUSEL');
    }
  }
}

const allDestinationsAreStories = computed(() => {
  const nets = postForm.value.networks;
  if (nets.length === 0 || postForm.value.media.length === 0) return false;
  return nets.every((n) => (n === 'instagram' || n === 'facebook') && effectiveFormatFor(n) === 'STORY');
});

function nextIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `voution-${crypto.randomUUID()}`;
  }
  return `voution-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

const postForm = ref({
  scheduledAt: computeDefaultLocalSchedule(),
  text: '',
  firstComment: '',
  media: [] as PlannerMediaItem[],
  networks: ['instagram', 'linkedin'] as NetworkKey[],
  networkOverrides: {} as Partial<Record<NetworkKey, NetworkPostOverride>>,
  requestReview: false,
  assigneeEmail: '',
  customAssigneeEmail: ''
});

function getOverride(net: NetworkKey): NetworkPostOverride {
  return postForm.value.networkOverrides[net] ?? {};
}

function setOverrideField<K extends keyof NetworkPostOverride>(
  net: NetworkKey,
  field: K,
  val: unknown
): void {
  const curr = { ...(postForm.value.networkOverrides[net] ?? {}) };
  if (val === undefined || val === '' || val === false) {
    delete curr[field];
  } else {
    (curr as Record<string, unknown>)[field] = val;
  }
  if (Object.keys(curr).length === 0) {
    const next = { ...postForm.value.networkOverrides };
    delete next[net];
    postForm.value.networkOverrides = next;
  } else {
    postForm.value.networkOverrides = {
      ...postForm.value.networkOverrides,
      [net]: curr
    };
  }
}

function hasOverrideFor(net: NetworkKey): boolean {
  const ov = postForm.value.networkOverrides[net];
  return Boolean(ov && Object.keys(ov).length > 0);
}

function setInstagramCollaborators(raw: string): void {
  const list = raw
    .split(/[,;\s]+/)
    .map((s) => s.replace(/^@+/, '').trim())
    .filter(Boolean)
    .slice(0, 3);
  setOverrideField('instagram', 'collaborators', list.length ? list : undefined);
}

function addThreadPart(): void {
  const parts = [...(getOverride('threads').threadParts ?? [])];
  if (parts.length === 0) {
    parts.push(postForm.value.text || '');
  }
  if (parts.length < 11) {
    parts.push('');
    setOverrideField('threads', 'threadParts', parts);
  }
}

function updateThreadPart(idx: number, value: string): void {
  const parts = [...(getOverride('threads').threadParts ?? [])];
  parts[idx] = value;
  setOverrideField('threads', 'threadParts', parts);
}

function removeThreadPart(idx: number): void {
  const parts = [...(getOverride('threads').threadParts ?? [])];
  parts.splice(idx, 1);
  setOverrideField('threads', 'threadParts', parts.length ? parts : undefined);
}

function effectivePreviewText(net: NetworkKey): string {
  const ov = getOverride(net);
  return ov.text?.trim() ? ov.text : postForm.value.text;
}

function effectivePreviewFirstComment(net: NetworkKey): string {
  const ov = getOverride(net);
  return ov.firstComment !== undefined ? ov.firstComment : postForm.value.firstComment;
}

function maxCharsFor(net: NetworkKey): number | undefined {
  return MAX_TEXT_BY_NETWORK[net];
}

function isOverLimit(net: NetworkKey): boolean {
  const max = maxCharsFor(net);
  return Boolean(max && effectivePreviewText(net).length > max);
}

interface NetworkPreviewSpec {
  layout: 'story' | 'vertical-video' | 'youtube-landscape' | 'pin' | 'feed';
  aspectClass: 'bm-ar--9-16' | 'bm-ar--16-9' | 'bm-ar--2-3' | 'bm-ar--4-5' | 'bm-ar--1-1';
  badge: string;
  shortFormat: string;
  ratioLabel: string;
}

function previewSpecFor(net: NetworkKey): NetworkPreviewSpec {
  const fmt = effectiveFormatFor(net);
  const ov = getOverride(net);
  const mediaCount = postForm.value.media.length;

  if ((net === 'instagram' || net === 'facebook') && fmt === 'STORY') {
    const slideCount = Math.min(10, mediaCount);
    return {
      layout: 'story',
      aspectClass: 'bm-ar--9-16',
      badge: slideCount > 1 ? `Story 9:16 · ${slideCount} slides` : 'Story 9:16',
      shortFormat: 'Story',
      ratioLabel: '9:16 · Portrait'
    };
  }
  if ((net === 'instagram' || net === 'facebook') && fmt === 'REELS') {
    const collab = net === 'instagram' && ov.collaborators?.length ? ` · ${ov.collaborators.length} collab` : '';
    return {
      layout: 'vertical-video',
      aspectClass: 'bm-ar--9-16',
      badge: `Reels 9:16${collab}`,
      shortFormat: 'Reels',
      ratioLabel: '9:16 · Portrait'
    };
  }
  if (net === 'youtube') {
    if (fmt === 'SHORT') {
      return {
        layout: 'vertical-video',
        aspectClass: 'bm-ar--9-16',
        badge: 'Shorts 9:16',
        shortFormat: 'Shorts',
        ratioLabel: '9:16 · Portrait'
      };
    }
    return {
      layout: 'youtube-landscape',
      aspectClass: 'bm-ar--16-9',
      badge: 'Video 16:9',
      shortFormat: 'Video',
      ratioLabel: '16:9 · Landscape'
    };
  }
  if (net === 'tiktok') {
    if (fmt === 'CAROUSEL') {
      const modeTag = ov.mode === 'DRAFT_INBOX' ? ' · Draft' : '';
      return {
        layout: 'feed',
        aspectClass: 'bm-ar--4-5',
        badge: `${mediaCount > 1 ? `Carousel (${mediaCount})` : 'Photo'}${modeTag}`,
        shortFormat: 'Photo Carousel',
        ratioLabel: '4:5 · Carousel'
      };
    }
    const modeTag = ov.mode === 'DRAFT_INBOX' ? ' · Draft' : '';
    return {
      layout: 'vertical-video',
      aspectClass: 'bm-ar--9-16',
      badge: `TikTok 9:16${modeTag}`,
      shortFormat: 'Video',
      ratioLabel: '9:16 · Portrait'
    };
  }
  if (net === 'pinterest') {
    return {
      layout: 'pin',
      aspectClass: 'bm-ar--2-3',
      badge: mediaCount > 1 ? `Pin Carousel (${mediaCount})` : 'Pin 2:3',
      shortFormat: mediaCount > 1 ? 'Pin Carousel' : 'Pin',
      ratioLabel: '2:3 · Vertical Pin'
    };
  }
  if (net === 'linkedin') {
    if (postForm.value.media.some((m) => m.type === 'DOCUMENT')) {
      return {
        layout: 'feed',
        aspectClass: 'bm-ar--4-5',
        badge: 'PDF Carousel',
        shortFormat: 'PDF Carousel',
        ratioLabel: '4:5 · Document'
      };
    }
    return {
      layout: 'feed',
      aspectClass: 'bm-ar--16-9',
      badge: 'Post',
      shortFormat: 'Post',
      ratioLabel: '16:9 · Landscape'
    };
  }
  if (net === 'threads' && (ov.threadParts?.length || 0) > 1) {
    return {
      layout: 'feed',
      aspectClass: 'bm-ar--4-5',
      badge: `${ov.threadParts?.length}-part Thread`,
      shortFormat: `${ov.threadParts?.length}-part Thread`,
      ratioLabel: '4:5 · Thread'
    };
  }
  if (net === 'instagram' || net === 'facebook') {
    const label = mediaCount > 1 ? `Carousel (${mediaCount})` : 'Feed';
    return {
      layout: 'feed',
      aspectClass: 'bm-ar--4-5',
      badge: label,
      shortFormat: label,
      ratioLabel: '4:5 · Feed'
    };
  }
  return {
    layout: 'feed',
    aspectClass: 'bm-ar--16-9',
    badge: mediaCount > 1 ? `Gallery (${mediaCount})` : 'Post',
    shortFormat: mediaCount > 1 ? 'Gallery' : 'Post',
    ratioLabel: '16:9 · Post'
  };
}

function buildCompactOverrides(): Partial<Record<NetworkKey, NetworkPostOverride>> | undefined {
  const out: Partial<Record<NetworkKey, NetworkPostOverride>> = {};
  for (const net of postForm.value.networks) {
    const ov = postForm.value.networkOverrides[net];
    if (!ov) continue;
    const cleaned = { ...ov };
    if (cleaned.threadParts) {
      cleaned.threadParts = cleaned.threadParts.map((p) => p.trim()).filter(Boolean).slice(0, 11);
      if (cleaned.threadParts.length === 0) delete cleaned.threadParts;
    }
    if (Object.keys(cleaned).length > 0) out[net] = cleaned;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

const composerCapabilityWarnings = computed(() => {
  const warnings: string[] = [];
  const nets = postForm.value.networks;
  const imgCount = postForm.value.media.filter((m) => m.type === 'IMAGE').length;
  const hasImage = imgCount > 0;
  const hasVideo = postForm.value.media.some((m) => m.type === 'VIDEO');
  const hasDoc = postForm.value.media.some((m) => m.type === 'DOCUMENT');
  const hasFirstComment = Boolean(postForm.value.firstComment.trim());

  if (nets.includes('instagram') && !hasImage && !hasVideo) {
    warnings.push('Instagram requires an attached image or video (Feed, Reels, or Story).');
  }
  if (nets.includes('instagram') && imgCount > 10) {
    warnings.push(`Instagram supports up to 10 images per carousel (${imgCount} attached).`);
  }
  if (nets.includes('facebook') && effectiveFormatFor('facebook') === 'REELS' && !hasVideo) {
    warnings.push('Facebook Reels requires a video attachment.');
  }
  if (nets.includes('facebook') && effectiveFormatFor('facebook') === 'STORY' && !hasImage && !hasVideo) {
    warnings.push('Facebook Story requires an image or video attachment.');
  }
  if (nets.includes('tiktok') && !hasImage && !hasVideo) {
    warnings.push('TikTok requires at least 1 video or image attachment.');
  }
  if (nets.includes('tiktok') && imgCount > 35) {
    warnings.push(`TikTok supports up to 35 photos per carousel (${imgCount} attached).`);
  }
  if (nets.includes('youtube') && !hasVideo) {
    warnings.push('YouTube / Shorts requires a video attachment.');
  }
  if (nets.includes('pinterest') && !hasImage) {
    warnings.push('Pinterest requires at least 1 image (max 5).');
  }
  const noImageNets = nets.filter((n) => n === 'twitter' || n === 'bluesky' || n === 'youtube');
  if (hasImage && noImageNets.length > 0) {
    warnings.push(`Image attachments are not supported on: ${noImageNets.join(', ')}.`);
  }
  const noVideoNets = nets.filter(
    (n) => n === 'twitter' || n === 'bluesky' || n === 'linkedin' || n === 'pinterest'
  );
  if (hasVideo && noVideoNets.length > 0) {
    warnings.push(`Video attachments are not supported on: ${noVideoNets.join(', ')}.`);
  }
  const noDocNets = nets.filter(
    (n) => n !== 'linkedin' && n !== 'telegram' && n !== 'discord'
  );
  if (hasDoc && noDocNets.length > 0) {
    warnings.push(`PDF documents are only supported on LinkedIn, Telegram, and Discord (blocked on: ${noDocNets.join(', ')}).`);
  }
  const noFcNets = nets.filter((n) => n !== 'instagram' && n !== 'facebook');
  if (hasFirstComment && noFcNets.length > 0) {
    warnings.push(`First comment auto-posting applies to Instagram & Facebook only (blocked on: ${noFcNets.join(', ')}).`);
  }
  const overNets = nets.filter((n) => isOverLimit(n));
  if (overNets.length > 0) {
    warnings.push(`Caption exceeds character limit for: ${overNets.join(', ')}.`);
  }
  return warnings;
});

const uploadingMedia = ref(false);
const uploadProgressPct = ref(0);
const uploadStatusText = ref('');
const activeMultipartAbort = ref<(() => Promise<void>) | null>(null);
const ideas = ref<PlannerIdea[]>([]);
const savingIdea = ref(false);
const ideaColumns: Array<{ stage: PlannerIdeaStage; label: string }> = [
  { stage: 'BACKLOG', label: 'Backlog' },
  { stage: 'WRITING', label: 'Writing' },
  { stage: 'READY', label: 'Ready' },
  { stage: 'SCHEDULED', label: 'Scheduled' }
];
const ideaDraft = ref({
  title: '',
  pillar: '',
  stage: 'BACKLOG' as PlannerIdeaStage,
  notes: ''
});

function ideasByStage(stage: PlannerIdeaStage): PlannerIdea[] {
  return ideas.value.filter((i) => i.stage === stage);
}

const bulkModalOpen = ref(false);
const bulkCsvText = ref('');
const bulkDefaultStatus = ref<'DRAFT' | 'SCHEDULED'>('DRAFT');
const bulkRunning = ref(false);
const bulkError = ref('');
const bulkPreview = ref<{
  totalRows: number;
  validCount: number;
  errorCount: number;
  truncated: boolean;
  rows: Array<{
    rowNumber: number;
    ok: boolean;
    errors: string[];
    warnings: string[];
    post?: { text: string; networks: NetworkKey[] };
  }>;
} | null>(null);
const weekOffset = ref(0);

const aiPrompt = ref('');
const aiLang = ref('id');
const aiGenerating = ref(false);

const processingMediaId = ref<string | null>(null);

const flowForm = ref({
  name: '',
  network: 'instagram' as 'instagram' | 'tiktok' | 'facebook',
  triggerType: 'comment' as FlowTriggerType,
  commentTrigger: 'withKeywords' as 'all' | 'withKeywords',
  delayPreset: 'instant' as FlowDelayPreset,
  keywordsText: 'GUIDE, LINK',
  dmText: '',
  buttonUrl: '',
  requireFollow: false,
  followPromptText: '',
  autoHideSpam: false,
  spamKeywordsText: '',
  autoLikeComment: false,
  sendPublicReply: false,
  publicRepliesText: 'Sent to your DM!, Check your inbox!'
});

function formatTriggerLabel(t?: FlowTriggerType): string {
  switch (t) {
    case 'dm_keyword':
      return 'Keyword DM';
    case 'story_reply':
      return 'Story reply';
    case 'story_mention':
      return 'Story mention';
    case 'spam_guard':
      return 'Spam guard';
    default:
      return 'Comment-to-DM';
  }
}

function formatDelayLabel(d?: FlowDelayPreset): string {
  switch (d) {
    case 'casual':
      return '15-45s';
    case 'human':
      return '1-3m';
    case 'relaxed':
      return '5-10m';
    default:
      return '0s';
  }
}

function openNewFlowModal(): void {
  flowForm.value = {
    name: '',
    network: 'instagram',
    triggerType: 'comment',
    commentTrigger: 'withKeywords',
    delayPreset: 'instant',
    keywordsText: 'GUIDE, LINK',
    dmText: '',
    buttonUrl: '',
    requireFollow: false,
    followPromptText: '',
    autoHideSpam: false,
    spamKeywordsText: '',
    autoLikeComment: false,
    sendPublicReply: false,
    publicRepliesText: 'Sent to your DM!, Check your inbox!'
  };
  flowModalOpen.value = true;
}

const dayNamesShort = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const calendarDays = computed(() => {
  const today = todayDateInTimeZone(brandTimeZone.value);
  const [y, m, d] = today.split('-').map(Number);
  const base = new Date(Date.UTC(y, m - 1, d));
  const startOffset = weekOffset.value * 7 - 1;
  return Array.from({ length: 7 }, (_, i) => {
    const dt = new Date(base.getTime() + (startOffset + i) * 86400000);
    const iso = dt.toISOString().slice(0, 10);
    return {
      label: dayNamesShort[dt.getUTCDay()],
      iso,
      isToday: iso === today
    };
  });
});

const calendarRangeLabel = computed(() => {
  const list = calendarDays.value;
  return `${list[0].iso} to ${list[list.length - 1].iso} (${brandTimeZone.value})`;
});

const filteredPosts = computed(() => {
  if (activeTab.value === 'history') {
    return posts.value.filter((p) => p.status === 'PUBLISHED');
  }
  return posts.value;
});

function formatPostTime(scheduledAt: string): string {
  return utcIsoToZonedLocal(scheduledAt, brandTimeZone.value).slice(11, 16);
}

function formatPostDateTime(scheduledAt: string): string {
  return `${formatDateTimeInTimeZone(scheduledAt, brandTimeZone.value)} (${brandTimeZone.value})`;
}

function postsForDay(dayIso: string): PlannerPost[] {
  return posts.value.filter(
    (p) => utcIsoToZonedLocal(p.scheduledAt, brandTimeZone.value).slice(0, 10) === dayIso
  );
}

function postTone(st: PlannerPost['status']): 'accent' | 'success' | 'neutral' | 'danger' {
  if (st === 'PUBLISHED') return 'success';
  if (st === 'SCHEDULED') return 'accent';
  if (st === 'FAILED') return 'danger';
  return 'neutral';
}

async function loadDeletedPage(offset = 0): Promise<void> {
  const res = await apiRequest<{
    data: DeletedPlannerPost[];
    total?: number;
    hasMore?: boolean;
  }>(`/api/v2/planner/deleted?blogId=${store.activeBlogId}&limit=${deletedLimit}&offset=${offset}`);
  deletedPosts.value = res.data;
  deletedOffset.value = offset;
  deletedTotal.value = res.total ?? res.data.length;
  deletedHasMore.value = Boolean(res.hasMore);
}

function resetBrandScopedReviewer(
  reviewers: Array<{ email: string; name: string; role: string; isDefault: boolean }>
): void {
  availableReviewers.value = reviewers;
  postForm.value.customAssigneeEmail = '';
  postForm.value.assigneeEmail =
    reviewers.find((r) => r.isDefault)?.email || reviewers[0]?.email || '';
}

async function loadPlanner(): Promise<void> {
  const blogId = store.activeBlogId;
  const ticket = plannerRequests.begin(String(blogId));
  if (ticket.scopeChanged) {
    posts.value = [];
    deletedPosts.value = [];
    libraryPosts.value = [];
    autolists.value = [];
    flows.value = [];
  }
  loading.value = true;
  pageError.value = '';
  try {
    const [postsRes, delRes, libRes, alRes, flRes, ftRes, revRes, ideasRes, capsRes] = await Promise.all([
      apiRequest<{ data: PlannerPost[] }>(`/api/v2/planner/posts?blogId=${blogId}`),
      apiRequest<{ data: DeletedPlannerPost[]; total?: number; hasMore?: boolean }>(
        `/api/v2/planner/deleted?blogId=${blogId}&limit=${deletedLimit}&offset=0`
      ),
      apiRequest<{ data: LibraryPostTemplate[] }>(`/api/v2/planner/library?blogId=${blogId}`),
      apiRequest<{ data: AutoList[] }>(`/api/v2/planner/autolists?blogId=${blogId}`),
      apiRequest<{ data: AutomationFlow[] }>(`/api/v2/flows?blogId=${blogId}`),
      apiRequest<{ data: FlowTemplate[] }>('/api/v2/flows/templates'),
      apiRequest<{ data: Array<{ email: string; name: string; role: string; isDefault: boolean }> }>(
        `/api/v2/tasks/reviewers?blogId=${blogId}`
      ).catch(() => ({ data: [] })),
      apiRequest<{ data: PlannerIdea[] }>(`/api/v2/planner/ideas?blogId=${blogId}`).catch(() => ({ data: [] })),
      apiRequest<{ data: MediaCapabilities }>('/api/v2/media/capabilities').catch(() => ({ data: null }))
    ]);
    if (!ticket.accept()) return;
    posts.value = postsRes.data;
    deletedPosts.value = delRes.data;
    deletedOffset.value = 0;
    deletedTotal.value = delRes.total ?? delRes.data.length;
    deletedHasMore.value = Boolean(delRes.hasMore);
    libraryPosts.value = libRes.data;
    autolists.value = alRes.data;
    flows.value = flRes.data;
    flowTemplates.value = ftRes.data;
    ideas.value = ideasRes.data;
    if (capsRes.data) mediaCaps.value = capsRes.data;
    resetBrandScopedReviewer(revRes.data);
    loading.value = false;
    await loadBestTimes().catch(() => undefined);
  } catch (err) {
    if (!ticket.isCurrent()) return;
    pageError.value = err instanceof Error ? err.message : 'Unable to load planner workspace.';
    loading.value = false;
  }
}

async function loadBestTimes(): Promise<void> {
  const res = await apiRequest<{ data: { days: string[]; matrix: number[][] } }>(
    `/api/v2/planner/best-times?network=${bestTimesNetwork.value}`
  );
  bestTimesDays.value = res.data.days;
  bestTimesMatrix.value = res.data.matrix;
}

function openComposer(): void {
  formError.value = '';
  remixHint.value = '';
  dstSuggestion.value = null;
  pendingReviewDraft.value = null;
  activeOverrideNet.value = null;
  channelsDropdownOpen.value = false;
  customizePerChannel.value = false;
  scheduleEnabled.value = true;
  previewSlideIndex.value = 0;
  previewVideoPlaying.value = false;
  closeCoverPicker();
  composerIdempotencyKey.value = nextIdempotencyKey();
  postForm.value.scheduledAt = computeDefaultLocalSchedule();
  // Ensure reviewer selection ALWAYS belongs to the active brand roster on open
  const validEmails = new Set(availableReviewers.value.map((r) => r.email));
  if (!validEmails.has(postForm.value.assigneeEmail)) {
    resetBrandScopedReviewer(availableReviewers.value);
  }
  composerOpen.value = true;
}

async function confirmDstShift(): Promise<void> {
  if (!dstSuggestion.value) return;
  await submitPost('shift-forward');
}

async function generateAiCopy(): Promise<void> {
  if (!aiPrompt.value.trim()) {
    aiModalError.value = 'Enter a short prompt for the AI assistant first.';
    return;
  }
  aiGenerating.value = true;
  aiModalError.value = '';
  formError.value = '';
  try {
    const res = await apiRequest<{
      data: { generatedCopy: string; suggestedHashtags: string[]; suggestedTime: string };
    }>('/api/v2/integrations/ai/natural-language-scheduling', {
      method: 'POST',
      timeoutMs: 60_000,
      body: JSON.stringify({
        blogId: store.activeBlogId,
        prompt: aiPrompt.value,
        language: aiLang.value,
        network: postForm.value.networks[0] || 'instagram'
      })
    });
    postForm.value.text = `${res.data.generatedCopy} ${res.data.suggestedHashtags.join(' ')}`;
    postForm.value.scheduledAt = utcIsoToZonedLocal(res.data.suggestedTime, brandTimeZone.value);
    aiModalOpen.value = false;
  } catch (err) {
    aiModalError.value = err instanceof Error ? err.message : 'Unable to generate AI draft.';
  } finally {
    aiGenerating.value = false;
  }
}

async function submitPost(
  dstGapPolicy?: 'reject' | 'shift-forward' | Event,
  opts?: { forceDraft?: boolean; publishNow?: boolean }
): Promise<void> {
  const forceDraft = Boolean(opts?.forceDraft);
  const publishNow = !forceDraft && Boolean(opts?.publishNow);
  if (postForm.value.networks.length === 0) {
    formError.value = 'Select at least one destination channel.';
    channelsDropdownOpen.value = true;
    return;
  }
  const resolvedBaseText =
    postForm.value.text.trim() ||
    postForm.value.networks.map((n) => getOverride(n).text?.trim()).find(Boolean) ||
    '';
  if (!resolvedBaseText && !allDestinationsAreStories.value) {
    formError.value = 'Enter a caption before saving or publishing this post.';
    return;
  }
  const rawLocalSchedule =
    publishNow || (!scheduleEnabled.value && forceDraft)
      ? utcIsoToZonedLocal(new Date().toISOString(), brandTimeZone.value)
      : postForm.value.scheduledAt.trim();
  if (!rawLocalSchedule) {
    formError.value = 'Enter a valid schedule date and time.';
    return;
  }
  const policy = dstGapPolicy === 'shift-forward' ? 'shift-forward' : undefined;
  saving.value = true;
  formError.value = '';
  dstSuggestion.value = null;
  try {
    let createdPost: PlannerPost;
    const isReviewFlow = !forceDraft && !publishNow && postForm.value.requestReview;
    const reusePending =
      isReviewFlow &&
      pendingReviewDraft.value &&
      pendingReviewDraft.value.blogId === store.activeBlogId;

    const compactOverrides = buildCompactOverrides();
    if (reusePending) {
      // Previous draft save succeeded while task creation failed: reuse/update existing draft
      // instead of creating duplicate drafts on retry.
      const patched = await apiRequest<{ data: PlannerPost }>(
        `/api/v2/planner/posts/${pendingReviewDraft.value!.id}`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            scheduledAt: rawLocalSchedule,
            ...(policy ? { dstGapPolicy: policy } : {}),
            text: resolvedBaseText,
            firstComment: postForm.value.firstComment,
            media: postForm.value.media,
            networks: postForm.value.networks,
            networkOverrides: compactOverrides ?? null,
            status: 'DRAFT'
          })
        }
      );
      createdPost = patched.data;
    } else {
      const idemKey = composerIdempotencyKey.value || nextIdempotencyKey();
      composerIdempotencyKey.value = idemKey;
      const created = await apiRequest<{ data: PlannerPost }>('/api/v2/planner/posts', {
        method: 'POST',
        headers: { 'Idempotency-Key': idemKey },
        body: JSON.stringify({
          blogId: store.activeBlogId,
          scheduledAt: rawLocalSchedule,
          ...(policy ? { dstGapPolicy: policy } : {}),
          text: resolvedBaseText,
          firstComment: postForm.value.firstComment,
          media: postForm.value.media,
          networks: postForm.value.networks,
          ...(compactOverrides ? { networkOverrides: compactOverrides } : {}),
          status: forceDraft || isReviewFlow ? 'DRAFT' : 'SCHEDULED'
        })
      });
      createdPost = created.data;
      if (isReviewFlow) {
        const submissionId = `revsub-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
        pendingReviewDraft.value = {
          id: createdPost.id,
          blogId: store.activeBlogId,
          submissionId,
          text: createdPost.text,
          networks: createdPost.networks,
          scheduledAt: createdPost.scheduledAt
        };
      }
    }

    if (publishNow) {
      await apiRequest<{ data: PlannerPost }>(`/api/v2/planner/posts/${createdPost.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: 'PUBLISHED' })
      });
    } else if (isReviewFlow) {
      const selectedReviewer = postForm.value.assigneeEmail.trim();
      const submissionId =
        pendingReviewDraft.value?.submissionId ||
        `revsub-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      await apiRequest('/api/v2/tasks', {
        method: 'POST',
        body: JSON.stringify({
          blogId: store.activeBlogId,
          postId: createdPost.id,
          submissionId,
          postText: createdPost.text,
          network: createdPost.networks[0],
          networks: createdPost.networks,
          firstComment: createdPost.firstComment || '',
          media: createdPost.media || [],
          scheduledAt: createdPost.scheduledAt,
          ...(selectedReviewer
            ? {
                assigneeEmail: selectedReviewer,
                assigneeSource: 'roster'
              }
            : {})
        })
      });
    }

    pendingReviewDraft.value = null;
    stopAllMetaPolls();
    closeCoverPicker();
    revokeLocalVideoUrls();
    localVideoFiles.clear();
    localMediaThumbs.value = {};
    localMediaDims.value = {};
    previewSlideIndex.value = 0;
    previewVideoPlaying.value = false;
    channelsDropdownOpen.value = false;
    customizePerChannel.value = false;
    postForm.value.text = '';
    postForm.value.firstComment = '';
    postForm.value.media = [];
    postForm.value.networkOverrides = {};
    activeOverrideNet.value = null;
    composerIdempotencyKey.value = nextIdempotencyKey();
    postForm.value.requestReview = false;
    postForm.value.customAssigneeEmail = '';
    dstSuggestion.value = null;
    composerOpen.value = false;
    await loadPlanner();
  } catch (err) {
    if (
      err instanceof ApiError &&
      err.data?.code === 'NONEXISTENT_DST_TIME' &&
      typeof err.data.suggestedLocalTime === 'string'
    ) {
      dstSuggestion.value = {
        localTime: err.data.suggestedLocalTime,
        utcIso: typeof err.data.suggestedUtcIso === 'string' ? err.data.suggestedUtcIso : ''
      };
    }
    formError.value = err instanceof Error ? err.message : 'Unable to save post.';
  } finally {
    saving.value = false;
  }
}

async function returnHeldToDraft(post: PlannerPost): Promise<void> {
  if (!window.confirm('Have you checked every destination and confirmed this post was never published?')) return;
  pageError.value = '';
  try {
    await apiRequest(`/api/v2/planner/posts/${encodeURIComponent(post.id)}`, {
      method: 'PATCH', body: JSON.stringify({ status: 'DRAFT', confirmedAbsent: true })
    });
    await loadPlanner();
  } catch (err) {
    pageError.value = err instanceof Error ? err.message : 'Unable to return post to draft.';
  }
}

async function markPublished(post: PlannerPost): Promise<void> {
  pageError.value = '';
  try {
    await apiRequest(`/api/v2/planner/posts/${post.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'PUBLISHED' })
    });
    await loadPlanner();
  } catch (err) {
    pageError.value = err instanceof Error ? err.message : 'Unable to publish post.';
  }
}

async function runDueQueueNow(): Promise<void> {
  pageError.value = '';
  try {
    await apiRequest('/api/v2/planner/run-scheduler', { method: 'POST', timeoutMs: 120_000 });
    await loadPlanner();
  } catch (err) {
    pageError.value = err instanceof Error ? err.message : 'Unable to run scheduled queue.';
  }
}

async function cancelMultipartUpload(): Promise<void> {
  const fn = activeMultipartAbort.value;
  if (fn) {
    activeMultipartAbort.value = null;
    await fn().catch(() => undefined);
  }
}

function stopAllMetaPolls(): void {
  for (const timerId of activeMetaPollTimers.values()) {
    window.clearTimeout(timerId);
  }
  activeMetaPollTimers.clear();
}

function stopMetaPoll(mediaId?: string): void {
  if (!mediaId) return;
  const existing = activeMetaPollTimers.get(mediaId);
  if (existing !== undefined) {
    window.clearTimeout(existing);
    activeMetaPollTimers.delete(mediaId);
  }
}

function startAutoPollVideoMeta(mediaId: string): void {
  if (!mediaId || activeMetaPollTimers.has(mediaId)) return;
  let attempts = 0;
  const maxAttempts = 30;

  const tick = async () => {
    activeMetaPollTimers.delete(mediaId);
    if (!composerOpen.value) return;
    const item = postForm.value.media.find((m) => m.id === mediaId);
    if (!item) return;
    attempts += 1;
    try {
      const res = await apiRequest<{
        data: {
          thumbnailUrl?: string | null;
          transcoded?: boolean;
          processingStatus?: string;
          mimeType?: string;
        };
      }>(`/api/v2/media/${encodeURIComponent(mediaId)}/meta`);
      const target = postForm.value.media.find((m) => m.id === mediaId);
      if (!target) return;
      if (res.data.thumbnailUrl && !target.customThumbnail) {
        target.thumbnailUrl = res.data.thumbnailUrl;
      }
      if (typeof res.data.transcoded === 'boolean') target.transcoded = res.data.transcoded;
      if (res.data.processingStatus) target.processingStatus = res.data.processingStatus;
      if (res.data.mimeType) target.mimeType = res.data.mimeType;

      const done =
        target.processingStatus === 'ready' ||
        target.processingStatus === 'error' ||
        target.processingStatus === 'ffmpeg_unavailable' ||
        target.processingStatus === 'unsupported';
      if (done) return;
    } catch {
      // Transient fetch failure: continue polling until attempts cap
    }
    if (attempts < maxAttempts && composerOpen.value) {
      const timer = window.setTimeout(tick, 1500);
      activeMetaPollTimers.set(mediaId, timer);
    }
  };

  const timer = window.setTimeout(tick, 1200);
  activeMetaPollTimers.set(mediaId, timer);
}

function moveMediaItem(idx: number, delta: number): void {
  const list = [...postForm.value.media];
  const nextIdx = idx + delta;
  if (nextIdx < 0 || nextIdx >= list.length) return;
  const [moved] = list.splice(idx, 1);
  list.splice(nextIdx, 0, moved);
  postForm.value.media = list;
  previewSlideIndex.value = nextIdx;
  if (coverPickerIndex.value === idx) coverPickerIndex.value = nextIdx;
  else if (coverPickerIndex.value === nextIdx) coverPickerIndex.value = idx;
}

function removeMediaItem(idx: number): void {
  const removed = postForm.value.media[idx];
  if (removed?.id) stopMetaPoll(removed.id);
  if (removed) {
    const key = mediaThumbKey(removed);
    localVideoFiles.delete(key);
    const objUrl = localVideoObjectUrls.get(key);
    if (objUrl) {
      URL.revokeObjectURL(objUrl);
      localVideoObjectUrls.delete(key);
    }
    const nextThumbs = { ...localMediaThumbs.value };
    delete nextThumbs[key];
    localMediaThumbs.value = nextThumbs;
    const nextDims = { ...localMediaDims.value };
    delete nextDims[key];
    localMediaDims.value = nextDims;
  }
  previewVideoPlaying.value = false;
  postForm.value.media.splice(idx, 1);
  if (previewSlideIndex.value >= postForm.value.media.length) {
    previewSlideIndex.value = Math.max(0, postForm.value.media.length - 1);
  }
  if (coverPickerIndex.value === idx) closeCoverPicker();
  else if (coverPickerIndex.value !== null && coverPickerIndex.value > idx) {
    coverPickerIndex.value -= 1;
  }
}

function closeCoverPicker(): void {
  coverPickerIndex.value = null;
  coverFilmstrip.value = [];
  coverDurationSec.value = 0;
  coverSelectedTimeSec.value = 0;
  coverPreviewDataUrl.value = '';
  coverPickerNote.value = '';
}

async function loadCoverFilmstripForActive(): Promise<void> {
  if (coverPickerIndex.value === null) return;
  const item = postForm.value.media[coverPickerIndex.value];
  if (!item || item.type !== 'VIDEO') return;
  const source: File | string = localVideoFiles.get(mediaThumbKey(item)) || item.url;
  coverPickerLoading.value = true;
  coverPickerNote.value = '';
  try {
    const strip = await extractVideoFilmstrip(source, 6, 320);
    coverDurationSec.value = strip.durationSec;
    coverFilmstrip.value = strip.frames;
    if (strip.frames.length > 0) {
      const initialSec =
        typeof item.coverOffsetMs === 'number'
          ? item.coverOffsetMs / 1000
          : strip.frames[0].timeSec;
      coverSelectedTimeSec.value = initialSec;
      coverPreviewDataUrl.value = strip.frames[0].dataUrl;
    }
  } catch (err) {
    coverPickerNote.value =
      err instanceof Error
        ? err.message
        : 'Browser could not decode this video directly; upload a custom cover image or retry once H.264 finishes.';
  } finally {
    coverPickerLoading.value = false;
  }
}

async function openCoverPicker(idx: number): Promise<void> {
  if (coverPickerIndex.value === idx) {
    closeCoverPicker();
    return;
  }
  coverPickerIndex.value = idx;
  coverFilmstrip.value = [];
  coverDurationSec.value = 0;
  coverSelectedTimeSec.value = 0;
  coverPreviewDataUrl.value = '';
  coverPickerNote.value = '';
  previewSlideIndex.value = idx;
  await loadCoverFilmstripForActive();
}

function selectCoverFrame(timeSec: number, dataUrl: string): void {
  coverSelectedTimeSec.value = timeSec;
  coverPreviewDataUrl.value = dataUrl;
  if (coverPickerIndex.value !== null) {
    const item = postForm.value.media[coverPickerIndex.value];
    if (item) {
      localMediaThumbs.value = { ...localMediaThumbs.value, [mediaThumbKey(item)]: dataUrl };
    }
  }
}

async function handleCoverScrubChange(ev: Event): Promise<void> {
  if (coverPickerIndex.value === null) return;
  const item = postForm.value.media[coverPickerIndex.value];
  if (!item) return;
  const sec = Number((ev.target as HTMLInputElement).value);
  if (!Number.isFinite(sec)) return;
  coverSelectedTimeSec.value = sec;
  const source: File | string = localVideoFiles.get(mediaThumbKey(item)) || item.url;
  try {
    const frame = await extractVideoFrame(source, sec, 720, 0.85);
    coverPreviewDataUrl.value = frame.dataUrl;
    localMediaThumbs.value = { ...localMediaThumbs.value, [mediaThumbKey(item)]: frame.dataUrl };
  } catch {
    // Keep previous frame preview
  }
}

async function uploadCoverImageDataUrl(filename: string, mimeType: string, dataBase64: string): Promise<string> {
  const res = await apiRequest<{ data: { url: string } }>('/api/v2/media/upload', {
    method: 'POST',
    timeoutMs: 120_000,
    body: JSON.stringify({
      blogId: store.activeBlogId,
      filename,
      mimeType,
      dataBase64
    })
  });
  return res.data.url;
}

async function applySelectedVideoFrameCover(): Promise<void> {
  if (coverPickerIndex.value === null) return;
  const item = postForm.value.media[coverPickerIndex.value];
  if (!item) return;
  savingCustomCover.value = true;
  formError.value = '';
  try {
    const source: File | string = localVideoFiles.get(mediaThumbKey(item)) || item.url;
    let hiResDataUrl = coverPreviewDataUrl.value;
    try {
      const frame = await extractVideoFrame(source, coverSelectedTimeSec.value, 1080, 0.9);
      hiResDataUrl = frame.dataUrl;
    } catch {
      // Use already-extracted preview frame
    }
    const coverUrl = await uploadCoverImageDataUrl(
      `cover-${Date.now()}.jpg`,
      'image/jpeg',
      hiResDataUrl
    );
    item.thumbnailUrl = coverUrl;
    item.coverOffsetMs = Math.round(coverSelectedTimeSec.value * 1000);
    item.customThumbnail = true;
    localMediaThumbs.value = { ...localMediaThumbs.value, [mediaThumbKey(item)]: hiResDataUrl };
    coverPickerNote.value = `Saved frame at ${coverSelectedTimeSec.value.toFixed(1)}s as custom cover.`;
  } catch (err) {
    formError.value = err instanceof Error ? err.message : 'Unable to save video frame cover.';
  } finally {
    savingCustomCover.value = false;
  }
}

async function handleCustomCoverUpload(ev: Event): Promise<void> {
  const input = ev.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file || coverPickerIndex.value === null) return;
  const item = postForm.value.media[coverPickerIndex.value];
  if (!item) return;
  savingCustomCover.value = true;
  formError.value = '';
  try {
    const dataBase64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Failed to read cover image.'));
      reader.readAsDataURL(file);
    });
    const mime = file.type || 'image/jpeg';
    const coverUrl = await uploadCoverImageDataUrl(file.name, mime, dataBase64);
    item.thumbnailUrl = coverUrl;
    item.customThumbnail = true;
    delete item.coverOffsetMs;
    localMediaThumbs.value = { ...localMediaThumbs.value, [mediaThumbKey(item)]: dataBase64 };
    coverPickerNote.value = `Custom cover "${file.name}" applied.`;
  } catch (err) {
    formError.value = err instanceof Error ? err.message : 'Unable to upload custom cover image.';
  } finally {
    savingCustomCover.value = false;
  }
}

async function uploadSingleMediaFile(file: File, fileIndex: number, totalFiles: number): Promise<void> {
  const batchPrefix = totalFiles > 1 ? `[${fileIndex + 1}/${totalFiles}] ` : '';
  const resolvedMime =
    file.type ||
    (file.name.toLowerCase().endsWith('.pdf')
      ? 'application/pdf'
      : file.name.toLowerCase().endsWith('.mov')
        ? 'video/quicktime'
        : '');
  const isVideoFile = resolvedMime.startsWith('video/') || /\.(mp4|mov|webm|m4v)$/i.test(file.name);

  // Grab an instant client-side video frame in parallel so thumbnail appears immediately with zero extra clicks
  const instantThumbPromise: Promise<string | null> = isVideoFile
    ? extractVideoFrame(file, undefined, 720, 0.82)
        .then((f) => f.dataUrl)
        .catch(() => null)
    : Promise.resolve(null);

  const caps = mediaCaps.value;
  const singleCap = caps?.maxSingleUploadBytes ?? 1_000_000;
  const shouldUseMultipart = file.size > singleCap;
  let appended: PlannerMediaItem;

  if (shouldUseMultipart) {
    if (!caps?.multipartSupported) {
      throw new Error(
        `${file.name} is ${(file.size / (1024 * 1024)).toFixed(1)} MB. Enable VPS media server or R2 for multipart uploads up to 1 GB; assets <= 1 MB work immediately.`
      );
    }
    const initRes = await apiRequest<{
      data: {
        id: string;
        uploadId: string;
        uploadToken: string;
        backend?: 'r2' | 'vps';
        directUploadBaseUrl?: string | null;
        mimeType: string;
        mediaType: 'IMAGE' | 'VIDEO' | 'DOCUMENT';
        chunkSizeBytes: number;
      };
    }>('/api/v2/media/multipart/init', {
      method: 'POST',
      body: JSON.stringify({
        blogId: store.activeBlogId,
        filename: file.name,
        mimeType: resolvedMime,
        totalBytes: file.size
      })
    });
    const { uploadId, uploadToken, chunkSizeBytes, directUploadBaseUrl } = initRes.data;
    const directBase = directUploadBaseUrl ? directUploadBaseUrl.replace(/\/+$/, '') : '';
    let cancelled = false;
    activeMultipartAbort.value = async () => {
      cancelled = true;
      const abortUrl = directBase
        ? `${directBase}/multipart/${encodeURIComponent(uploadId)}`
        : `/api/v2/media/multipart/${encodeURIComponent(uploadId)}`;
      await fetch(abortUrl, {
        method: 'DELETE',
        credentials: directBase ? 'omit' : 'include',
        headers: { 'X-Upload-Token': uploadToken }
      });
    };

    const totalParts = Math.ceil(file.size / chunkSizeBytes);
    const uploadedParts: Array<{ partNumber: number; etag: string }> = [];
    for (let partNumber = 1; partNumber <= totalParts; partNumber += 1) {
      if (cancelled) throw new Error('Multipart upload cancelled.');
      const start = (partNumber - 1) * chunkSizeBytes;
      const end = Math.min(file.size, start + chunkSizeBytes);
      const chunk = file.slice(start, end);
      uploadStatusText.value = `${batchPrefix}Uploading ${file.name} (${partNumber}/${totalParts})...`;
      const partUrl = directBase
        ? `${directBase}/multipart/${encodeURIComponent(uploadId)}/part/${partNumber}`
        : `/api/v2/media/multipart/${encodeURIComponent(uploadId)}/part/${partNumber}`;
      const partResp = await fetch(partUrl, {
        method: 'PUT',
        credentials: directBase ? 'omit' : 'include',
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-Upload-Token': uploadToken
        },
        body: chunk
      });
      const partJson = (await partResp.json().catch(() => ({}))) as {
        data?: { partNumber: number; etag: string };
        error?: string;
      };
      if (!partResp.ok || !partJson.data?.etag) {
        await activeMultipartAbort.value?.().catch(() => undefined);
        throw new Error(partJson.error || `Chunk ${partNumber} failed (HTTP ${partResp.status}).`);
      }
      uploadedParts.push({ partNumber: partJson.data.partNumber, etag: partJson.data.etag });
      const fileFrac = partNumber / totalParts;
      uploadProgressPct.value = Math.min(
        98,
        Math.round(((fileIndex + fileFrac * 0.95) / totalFiles) * 100)
      );
    }

    uploadStatusText.value = `${batchPrefix}Finalizing ${file.name}...`;
    type MultipartCompletePayload = {
      data: {
        id: string;
        url: string;
        mimeType: string;
        mediaType: 'IMAGE' | 'VIDEO' | 'DOCUMENT';
        thumbnailUrl?: string;
        transcoded?: boolean;
        processingStatus?: string;
      };
    };
    const reconcileCompletedUpload = async (): Promise<MultipartCompletePayload['data'] | null> => {
      try {
        const listRes = await apiRequest<{
          data?: Array<{
            id: string;
            url: string;
            mimeType: string;
            mediaType?: 'IMAGE' | 'VIDEO' | 'DOCUMENT';
          }>;
        }>(`/api/v2/media?blogId=${encodeURIComponent(String(store.activeBlogId))}`, {
          timeoutMs: 20_000
        });
        const found = (listRes.data || []).find((m) => m.id === initRes.data.id);
        if (!found) return null;
        let meta: { thumbnailUrl?: string | null; transcoded?: boolean; processingStatus?: string } | null = null;
        try {
          const metaRes = await apiRequest<{
            data?: { thumbnailUrl?: string | null; transcoded?: boolean; processingStatus?: string };
          }>(`/api/v2/media/${encodeURIComponent(found.id)}/meta`, { timeoutMs: 15_000 });
          meta = metaRes.data ?? null;
        } catch {
          meta = null;
        }
        return {
          id: found.id,
          url: found.url,
          mimeType: found.mimeType || initRes.data.mimeType,
          mediaType: found.mediaType || initRes.data.mediaType,
          ...(meta?.thumbnailUrl ? { thumbnailUrl: meta.thumbnailUrl } : {}),
          ...(meta?.transcoded !== undefined ? { transcoded: meta.transcoded } : {}),
          ...(meta?.processingStatus ? { processingStatus: meta.processingStatus } : {})
        };
      } catch {
        return null;
      }
    };
    const requestMultipartComplete = () =>
      apiRequest<MultipartCompletePayload>(
        `/api/v2/media/multipart/${encodeURIComponent(uploadId)}/complete`,
        {
          method: 'POST',
          // Match the server's 120s VPS assembly budget plus margin so large files are not aborted at 30s.
          timeoutMs: 135_000,
          headers: { 'X-Upload-Token': uploadToken },
          body: JSON.stringify({ parts: uploadedParts })
        }
      );

    let completedData: MultipartCompletePayload['data'];
    try {
      const doneRes = await requestMultipartComplete();
      if (cancelled) throw new Error('Multipart upload cancelled.');
      completedData = doneRes.data;
    } catch (completeErr) {
      const unknownOutcome =
        !(completeErr instanceof ApiError) ||
        completeErr.status === 408 ||
        completeErr.status >= 502;
      if (!unknownOutcome) throw completeErr;
      if (cancelled) throw new Error('Multipart upload cancelled.');
      uploadStatusText.value = `${batchPrefix}Checking upload status for ${file.name}...`;
      const existing = await reconcileCompletedUpload();
      if (cancelled) throw new Error('Multipart upload cancelled.');
      if (existing) {
        completedData = existing;
      } else {
        uploadStatusText.value = `${batchPrefix}Retrying finalization for ${file.name}...`;
        try {
          const retryRes = await requestMultipartComplete();
          if (cancelled) throw new Error('Multipart upload cancelled.');
          completedData = retryRes.data;
        } catch (retryErr) {
          if (cancelled) throw new Error('Multipart upload cancelled.');
          const lateMatch = await reconcileCompletedUpload();
          if (cancelled) throw new Error('Multipart upload cancelled.');
          if (lateMatch) {
            completedData = lateMatch;
          } else {
            throw retryErr;
          }
        }
      }
    }
    appended = {
      id: completedData.id,
      url: completedData.url,
      type: completedData.mediaType,
      title: file.name,
      mimeType: completedData.mimeType,
      ...(completedData.thumbnailUrl ? { thumbnailUrl: completedData.thumbnailUrl } : {}),
      ...(completedData.transcoded !== undefined ? { transcoded: completedData.transcoded } : {}),
      ...(completedData.processingStatus ? { processingStatus: completedData.processingStatus } : {})
    };
  } else {
    uploadStatusText.value = `${batchPrefix}Uploading ${file.name}...`;
    uploadProgressPct.value = Math.round(((fileIndex + 0.4) / totalFiles) * 100);
    const dataBase64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error(`Failed to read ${file.name}.`));
      reader.readAsDataURL(file);
    });
    const res = await apiRequest<{
      data: {
        id?: string;
        url: string;
        mimeType: string;
        mediaType?: 'IMAGE' | 'VIDEO' | 'DOCUMENT';
        thumbnailUrl?: string;
        transcoded?: boolean;
        processingStatus?: string;
      };
    }>('/api/v2/media/upload', {
      method: 'POST',
      timeoutMs: 120_000,
      body: JSON.stringify({
        blogId: store.activeBlogId,
        filename: file.name,
        mimeType: resolvedMime,
        dataBase64
      })
    });
    const inferredType =
      res.data.mediaType ||
      (res.data.mimeType.startsWith('video/')
        ? 'VIDEO'
        : res.data.mimeType === 'application/pdf'
          ? 'DOCUMENT'
          : 'IMAGE');
    appended = {
      ...(res.data.id ? { id: res.data.id } : {}),
      url: res.data.url,
      type: inferredType,
      title: file.name,
      mimeType: res.data.mimeType,
      ...(res.data.thumbnailUrl ? { thumbnailUrl: res.data.thumbnailUrl } : {}),
      ...(res.data.transcoded !== undefined ? { transcoded: res.data.transcoded } : {}),
      ...(res.data.processingStatus ? { processingStatus: res.data.processingStatus } : {})
    };
  }

  postForm.value.media.push(appended);
  const key = mediaThumbKey(appended);
  if (appended.type === 'VIDEO') {
    localVideoFiles.set(key, file);
    const instantThumb = await instantThumbPromise;
    if (instantThumb) {
      localMediaThumbs.value = { ...localMediaThumbs.value, [key]: instantThumb };
    }
    if (
      appended.id &&
      (!appended.thumbnailUrl ||
        appended.processingStatus === 'queued' ||
        appended.processingStatus === 'processing')
    ) {
      startAutoPollVideoMeta(appended.id);
    }
  }
  uploadProgressPct.value = Math.round(((fileIndex + 1) / totalFiles) * 100);
}

async function handleMediaFiles(files: File[]): Promise<void> {
  if (files.length === 0) return;
  uploadingMedia.value = true;
  uploadProgressPct.value = 0;
  uploadStatusText.value = `Preparing ${files.length} file${files.length > 1 ? 's' : ''}...`;
  activeMultipartAbort.value = null;
  formError.value = '';
  try {
    for (let idx = 0; idx < files.length; idx += 1) {
      await uploadSingleMediaFile(files[idx], idx, files.length);
    }
  } catch (err) {
    formError.value = err instanceof Error ? err.message : 'Media upload failed.';
  } finally {
    activeMultipartAbort.value = null;
    uploadingMedia.value = false;
    uploadStatusText.value = '';
  }
}

async function handleMediaFileChange(ev: Event): Promise<void> {
  const input = ev.target as HTMLInputElement;
  const files = input.files ? Array.from(input.files) : [];
  input.value = '';
  await handleMediaFiles(files);
}

async function handleMediaDrop(ev: DragEvent): Promise<void> {
  draggingMedia.value = false;
  const files = ev.dataTransfer?.files ? Array.from(ev.dataTransfer.files) : [];
  await handleMediaFiles(files);
}

watch(composerOpen, (open) => {
  if (!open) {
    stopAllMetaPolls();
    closeCoverPicker();
    previewVideoPlaying.value = false;
  }
});

onUnmounted(() => {
  stopAllMetaPolls();
  revokeLocalVideoUrls();
  localVideoFiles.clear();
});

async function createIdea(): Promise<void> {
  if (!ideaDraft.value.title.trim()) return;
  savingIdea.value = true;
  pageError.value = '';
  try {
    const res = await apiRequest<{ data: PlannerIdea }>('/api/v2/planner/ideas', {
      method: 'POST',
      body: JSON.stringify({
        blogId: store.activeBlogId,
        title: ideaDraft.value.title,
        pillar: ideaDraft.value.pillar,
        stage: ideaDraft.value.stage,
        notes: ideaDraft.value.notes,
        targetNetworks: ['instagram']
      })
    });
    ideas.value.unshift(res.data);
    ideaDraft.value = { title: '', pillar: '', stage: 'BACKLOG', notes: '' };
  } catch (err) {
    pageError.value = err instanceof Error ? err.message : 'Unable to save idea.';
  } finally {
    savingIdea.value = false;
  }
}

async function moveIdeaStage(idea: PlannerIdea, stage: PlannerIdeaStage): Promise<void> {
  try {
    const res = await apiRequest<{ data: PlannerIdea }>(`/api/v2/planner/ideas/${idea.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ stage })
    });
    const idx = ideas.value.findIndex((i) => i.id === idea.id);
    if (idx >= 0) ideas.value[idx] = res.data;
  } catch (err) {
    pageError.value = err instanceof Error ? err.message : 'Unable to move idea.';
  }
}

async function promoteIdeaToDraft(idea: PlannerIdea): Promise<void> {
  try {
    await apiRequest(`/api/v2/planner/ideas/${idea.id}/promote`, {
      method: 'POST',
      body: JSON.stringify({})
    });
    await loadPlanner();
  } catch (err) {
    pageError.value = err instanceof Error ? err.message : 'Unable to promote idea.';
  }
}

function openIdeaInComposer(idea: PlannerIdea): void {
  openComposer();
  postForm.value.text = idea.notes ? `${idea.title}\n\n${idea.notes}` : idea.title;
  if (idea.targetNetworks.length > 0) {
    postForm.value.networks = [...idea.targetNetworks];
  }
}

async function deleteIdea(id: string): Promise<void> {
  try {
    await apiRequest(`/api/v2/planner/ideas/${id}`, { method: 'DELETE' });
    ideas.value = ideas.value.filter((i) => i.id !== id);
  } catch (err) {
    pageError.value = err instanceof Error ? err.message : 'Unable to delete idea.';
  }
}

function openBulkModal(): void {
  bulkError.value = '';
  bulkPreview.value = null;
  bulkModalOpen.value = true;
}

function downloadCsvTemplate(): void {
  const sample = [
    'text,scheduledAt,networks,status,firstComment,mediaUrls,igPlacement,collaborators,title,threadParts',
    '"Launch teaser with our new workflow",2026-12-20T09:00,"instagram,facebook,telegram",DRAFT,"Link in bio!",https://example.com/launch.jpg,FEED,"partner1",,',
    '"3 quick tips for better retention",2026-12-21T14:00,"threads,linkedin",DRAFT,,,,,Growth Tips,"Part 1: Start with the outcome||Part 2: Cut fluff||Part 3: End with one question"'
  ].join('\n');
  const blob = new Blob([sample], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'voution-bulk-import-template.csv';
  a.click();
  URL.revokeObjectURL(url);
}

async function handleBulkFileSelect(ev: Event): Promise<void> {
  const input = ev.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  bulkCsvText.value = await file.text();
  input.value = '';
}

async function runBulkImport(dryRun: boolean): Promise<void> {
  if (!bulkCsvText.value.trim()) {
    bulkError.value = 'Paste CSV text or select a .csv file first.';
    return;
  }
  bulkRunning.value = true;
  bulkError.value = '';
  try {
    const res = await apiRequest<{
      data: {
        totalRows: number;
        validCount: number;
        errorCount: number;
        truncated: boolean;
        importedCount: number;
        rows: Array<{
          rowNumber: number;
          ok: boolean;
          errors: string[];
          warnings: string[];
          post?: { text: string; networks: NetworkKey[] };
        }>;
      };
    }>('/api/v2/planner/bulk-import', {
      method: 'POST',
      body: JSON.stringify({
        blogId: store.activeBlogId,
        csv: bulkCsvText.value,
        dryRun,
        defaultStatus: bulkDefaultStatus.value
      })
    });
    bulkPreview.value = res.data;
    if (!dryRun && res.data.importedCount > 0) {
      bulkModalOpen.value = false;
      bulkCsvText.value = '';
      await loadPlanner();
    }
  } catch (err) {
    bulkError.value = err instanceof Error ? err.message : 'Bulk CSV import failed.';
  } finally {
    bulkRunning.value = false;
  }
}

async function deletePost(id: string): Promise<void> {
  pageError.value = '';
  try {
    await apiRequest(`/api/v2/planner/posts/${id}`, { method: 'DELETE' });
    await loadPlanner();
  } catch (err) {
    pageError.value = err instanceof Error ? err.message : 'Unable to delete post.';
  }
}

async function restorePost(id: string): Promise<void> {
  pageError.value = '';
  try {
    await apiRequest(`/api/v2/planner/deleted/${id}/restore`, { method: 'POST' });
    await loadPlanner();
  } catch (err) {
    pageError.value = err instanceof Error ? err.message : 'Unable to restore post.';
  }
}

async function createLibraryTemplate(): Promise<void> {
  pageError.value = '';
  try {
    await apiRequest('/api/v2/planner/library', {
      method: 'POST',
      body: JSON.stringify({ blogId: store.activeBlogId, title: libTitle.value, text: libText.value })
    });
    libTitle.value = '';
    libText.value = '';
    await loadPlanner();
  } catch (err) {
    pageError.value = err instanceof Error ? err.message : 'Unable to save template.';
  }
}

function useLibraryItem(item: LibraryPostTemplate): void {
  postForm.value.text = item.text;
  postForm.value.networks = [...item.networks];
  openComposer();
}

async function deleteLibraryItem(id: string): Promise<void> {
  pageError.value = '';
  try {
    await apiRequest(`/api/v2/planner/library/${id}`, { method: 'DELETE' });
    await loadPlanner();
  } catch (err) {
    pageError.value = err instanceof Error ? err.message : 'Unable to delete template.';
  }
}

async function createAutoList(): Promise<void> {
  if (!autoName.value.trim()) return;
  pageError.value = '';
  try {
    await apiRequest('/api/v2/planner/autolists', {
      method: 'POST',
      body: JSON.stringify({
        blogId: store.activeBlogId,
        name: autoName.value,
        scheduleRule: autoRule.value
      })
    });
    autoName.value = '';
    await loadPlanner();
  } catch (err) {
    pageError.value = err instanceof Error ? err.message : 'Unable to create AutoList.';
  }
}

async function toggleAutoList(al: AutoList): Promise<void> {
  pageError.value = '';
  try {
    await apiRequest(`/api/v2/planner/autolists/${al.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ active: !al.active })
    });
    await loadPlanner();
  } catch (err) {
    pageError.value = err instanceof Error ? err.message : 'Unable to update AutoList status.';
  }
}

async function addAutoListEntry(al: AutoList): Promise<void> {
  const caption = (autoEntryDrafts.value[al.id] || '').trim();
  if (!caption) return;
  pageError.value = '';
  try {
    await apiRequest(`/api/v2/planner/autolists/${al.id}/entries`, {
      method: 'POST',
      body: JSON.stringify({ text: caption })
    });
    autoEntryDrafts.value[al.id] = '';
    await loadPlanner();
  } catch (err) {
    pageError.value = err instanceof Error ? err.message : 'Unable to add AutoList entry.';
  }
}

async function approveAutoListEntry(al: AutoList, entry: AutoListEntry): Promise<void> {
  pageError.value = '';
  try {
    // Send the content shown here; the server approves only if it still matches what is stored.
    await apiRequest(`/api/v2/planner/autolists/${al.id}/entries/${entry.id}/approve`, {
      method: 'POST',
      body: JSON.stringify({ text: entry.text, firstComment: entry.firstComment ?? '', media: entry.media ?? [] })
    });
    await loadPlanner();
  } catch (err) {
    pageError.value = err instanceof Error ? err.message : 'Unable to approve AutoList entry.';
  }
}

async function removeAutoListEntry(al: AutoList, entryId: string): Promise<void> {
  pageError.value = '';
  try {
    await apiRequest(`/api/v2/planner/autolists/${al.id}/entries/${entryId}`, {
      method: 'DELETE'
    });
    await loadPlanner();
  } catch (err) {
    pageError.value = err instanceof Error ? err.message : 'Unable to remove AutoList entry.';
  }
}

async function processAttachedVideo(item: PlannerMediaItem): Promise<void> {
  if (!item.id) return;
  processingMediaId.value = item.id;
  formError.value = '';
  try {
    const endpoint = item.thumbnailUrl
      ? `/api/v2/media/${encodeURIComponent(item.id)}/meta`
      : `/api/v2/media/${encodeURIComponent(item.id)}/process`;
    const res = await apiRequest<{
      data: {
        thumbnailUrl?: string | null;
        transcoded?: boolean;
        processingStatus?: string;
        mimeType?: string;
        status?: string;
      };
    }>(
      endpoint,
      item.thumbnailUrl
        ? { method: 'GET' }
        : { method: 'POST', body: JSON.stringify({ wait: true }) }
    );
    if (res.data.thumbnailUrl) item.thumbnailUrl = res.data.thumbnailUrl;
    if (typeof res.data.transcoded === 'boolean') item.transcoded = res.data.transcoded;
    if (res.data.processingStatus) item.processingStatus = res.data.processingStatus;
    else if (res.data.status) item.processingStatus = res.data.status;
    if (res.data.mimeType) item.mimeType = res.data.mimeType;
  } catch (err) {
    formError.value =
      err instanceof Error ? err.message : 'Unable to run video optimization / thumbnail extraction.';
  } finally {
    processingMediaId.value = null;
  }
}

function applyFlowTemplate(ftpl: FlowTemplate): void {
  flowForm.value = {
    name: ftpl.name,
    network: ftpl.network,
    triggerType: ftpl.triggerType || 'comment',
    commentTrigger: ftpl.commentTrigger || 'withKeywords',
    delayPreset: ftpl.delayPreset || 'instant',
    keywordsText: ftpl.keywords.join(', '),
    dmText: ftpl.dmText,
    buttonUrl: '',
    requireFollow: Boolean(ftpl.requireFollow),
    followPromptText: ftpl.followPromptText || '',
    autoHideSpam: Boolean(ftpl.autoHideSpam),
    spamKeywordsText: (ftpl.spamKeywords || []).join(', '),
    autoLikeComment: Boolean(ftpl.autoLikeComment),
    sendPublicReply: Boolean(ftpl.sendPublicReply || (ftpl.publicReplies?.length && ftpl.triggerType !== 'spam_guard')),
    publicRepliesText: (ftpl.publicReplies || []).join(', ')
  };
  flowModalOpen.value = true;
}

async function submitFlow(): Promise<void> {
  pageError.value = '';
  try {
    const keywords = flowForm.value.keywordsText.split(',').map((k) => k.trim()).filter(Boolean);
    const spamKeywords = flowForm.value.spamKeywordsText
      .split(',')
      .map((k) => k.trim())
      .filter(Boolean);
    const publicReplies = flowForm.value.publicRepliesText
      .split(',')
      .map((r) => r.trim())
      .filter(Boolean);
    await apiRequest('/api/v2/flows', {
      method: 'POST',
      body: JSON.stringify({
        blogId: store.activeBlogId,
        name: flowForm.value.name,
        network: flowForm.value.network,
        triggerType: flowForm.value.triggerType,
        commentTrigger: flowForm.value.commentTrigger,
        delayPreset: flowForm.value.delayPreset,
        keywords,
        dmText: flowForm.value.dmText,
        buttonUrl: flowForm.value.buttonUrl.trim() || undefined,
        requireFollow: flowForm.value.requireFollow,
        followPromptText: flowForm.value.followPromptText.trim() || undefined,
        autoHideSpam: flowForm.value.autoHideSpam || flowForm.value.triggerType === 'spam_guard',
        spamKeywords:
          flowForm.value.triggerType === 'spam_guard' && spamKeywords.length === 0
            ? keywords
            : spamKeywords,
        autoLikeComment: flowForm.value.autoLikeComment,
        sendPublicReply: flowForm.value.sendPublicReply,
        publicReplies
      })
    });
    flowModalOpen.value = false;
    await loadPlanner();
  } catch (err) {
    pageError.value = err instanceof Error ? err.message : 'Unable to save automation flow.';
  }
}

async function deleteFlow(fl: AutomationFlow): Promise<void> {
  pageError.value = '';
  try {
    await apiRequest(`/api/v2/flows/${encodeURIComponent(fl.id)}`, { method: 'DELETE' });
    await loadPlanner();
  } catch (err) {
    pageError.value = err instanceof Error ? err.message : 'Unable to delete automation flow.';
  }
}

async function toggleFlowStatus(fl: AutomationFlow): Promise<void> {
  pageError.value = '';
  try {
    await apiRequest(`/api/v2/flows/${fl.id}/status`, { method: 'PATCH', body: JSON.stringify({}) });
    await loadPlanner();
  } catch (err) {
    pageError.value = err instanceof Error ? err.message : 'Unable to update flow status.';
  }
}

watch(() => route.path, (p) => {
  activeTab.value = resolveTabFromPath(p);
});

watch(activeTab, (tab) => {
  if (tab === 'flows') {
    router.push({ path: '/automations', query: route.query });
    return;
  }
  const target = tab === 'calendar' ? '/planner' : `/planner/${tab}`;
  if (route.path !== target) {
    router.replace({ path: target, query: route.query });
  }
});

watch(
  () => store.activeBlogId,
  () => {
    // Immediately clear previous brand's reviewer selection and pending draft on brand switch
    postForm.value.assigneeEmail = '';
    postForm.value.customAssigneeEmail = '';
    pendingReviewDraft.value = null;
    availableReviewers.value = [];
    loadPlanner();
  }
);
function applyRouteComposePrefill(): void {
  if (String(route.query.compose || '') !== '1') return;
  openComposer();

  const rawNet = String(route.query.network || '').trim() as NetworkKey;
  if (composerNetworks.includes(rawNet)) {
    postForm.value.networks = [rawNet];
  }
  const rawSched = String(route.query.scheduledAt || '').trim();
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(rawSched)) {
    postForm.value.scheduledAt = rawSched;
  }
  const rawPrompt = String(route.query.aiPrompt || '').trim();
  if (rawPrompt) {
    aiPrompt.value = rawPrompt.slice(0, 280);
  }
  const rawNote = String(route.query.sourceNote || '').trim();
  remixHint.value = rawNote
    ? `${rawNote} · Click "Generate draft" to draft a fresh hook or write your own.`
    : 'Pre-filled from your Command Center insight. Click "Generate draft" or write your own.';

  const cleanedQuery = { ...route.query };
  delete cleanedQuery.compose;
  delete cleanedQuery.network;
  delete cleanedQuery.scheduledAt;
  delete cleanedQuery.aiPrompt;
  delete cleanedQuery.sourceNote;
  router.replace({ path: route.path, query: cleanedQuery });
}

watch(
  () => route.query.compose,
  (val) => {
    if (String(val || '') === '1') applyRouteComposePrefill();
  }
);

onMounted(async () => {
  await loadPlanner();
  applyRouteComposePrefill();
});
</script>

<style scoped>
.bm-remix-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  margin-bottom: 0.85rem;
  padding: 0.65rem 0.85rem;
  border-radius: var(--radius-inputs);
  background: rgba(59, 130, 246, 0.1);
  border: 1px solid rgba(59, 130, 246, 0.25);
  color: var(--bm-text-primary);
  font-size: 0.82rem;
  font-weight: 500;
}

.bm-remix-banner__close {
  border: 0;
  background: transparent;
  color: inherit;
  cursor: pointer;
  opacity: 0.7;
  padding: 0.15rem 0.35rem;
}

.bm-remix-banner__close:hover {
  opacity: 1;
}

.bm-inline-alert {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding: 0.72rem 0.95rem;
  border-radius: var(--bm-radius-md);
  background: var(--bm-danger-bg);
  color: var(--bm-danger-text);
  border: 1px solid var(--bm-danger-border);
  font-size: 0.85rem;
  font-weight: 500;
}

.bm-inline-alert__close {
  border: 0;
  background: transparent;
  color: inherit;
  cursor: pointer;
  padding: 0.15rem 0.35rem;
}
.bm-page-sub {
  color: var(--bm-text-muted);
}

.bm-dst-prompt {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding: 0.75rem 0.9rem;
  border-radius: var(--radius-inputs);
  border: 1px solid var(--bm-warning-border, #d97706);
  background: var(--bm-warning-bg, rgba(217, 119, 6, 0.1));
  font-size: 0.875rem;
}

.bm-calendar-bar {
  padding: clamp(14px, 2vw, 24px);
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 0.75rem;
}

.bm-cal-range {
  margin-bottom: 10px;
  font-family: var(--font-signifier);
  font-size: clamp(1.2rem, 2.2vw, 1.7rem);
  font-weight: 300;
  letter-spacing: -0.025em;
}

.bm-calendar-grid {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: minmax(165px, 1fr);
  gap: 10px;
  padding: 1px 1px 8px;
  overflow-x: auto;
  scroll-snap-type: x proximity;
  scrollbar-color: var(--bm-control-border) var(--bm-subtle);
}

.bm-calendar-hint {
  display: none;
  color: var(--bm-text-muted);
  font-size: 13px;
}

.bm-day-col {
  min-width: 0;
  min-height: 280px;
  padding: 12px;
  scroll-snap-align: start;
  display: flex;
  flex-direction: column;
  gap: 0.625rem;
}

.bm-day-col--today .bm-day-col__head {
  padding: 7px 9px;
  border: 0;
  border-radius: var(--radius-inputs);
  background: var(--bm-category-bg);
  color: var(--bm-category-text);
}

.bm-day-col__head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding-bottom: 0.5rem;
  border-bottom: 1px solid var(--bm-divider);
  min-height: 42px;
  font-family: var(--font-data);
  font-size: 11px;
  text-transform: uppercase;
}

.bm-day-col__head time {
  font-family: var(--font-signifier);
  font-size: 24px;
  line-height: 1;
}

.bm-day-empty {
  color: var(--bm-text-muted);
  font-size: 0.8125rem;
  padding: 0.5rem 0;
}

.bm-post-slot {
  padding: 10px;
  background: var(--bm-subtle);
  border: 1px solid var(--bm-divider);
  border-radius: var(--radius-inputs);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.bm-post-slot__top {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  justify-content: space-between;
  align-items: center;
  font-size: 0.75rem;
  font-weight: 700;
}

.bm-post-slot__nets,
.bm-net-list {
  display: flex;
  flex-wrap: wrap;
  gap: 0.25rem;
}

.bm-post-slot__copy {
  font-size: 0.8125rem;
  overflow-wrap: anywhere;
}

.bm-post-slot__actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 0.5rem;
  margin-top: 0.25rem;
}

.bm-slot-link,
.bm-slot-del {
  border: none;
  background: transparent;
  font-size: 0.75rem;
  font-weight: 500;
  padding: 0.25rem 0;
  min-height: 44px;
}

.bm-slot-link {
  color: var(--bm-accent);
}

.bm-slot-del {
  color: var(--bm-danger-text);
}

.bm-table-scroll {
  overflow-x: auto;
}

.bm-table {
  width: 100%;
  border-collapse: collapse;
  min-width: 680px;
}

.bm-table th,
.bm-table td {
  padding: 0.75rem;
  border-bottom: 1px solid var(--bm-divider);
  text-align: left;
  font-size: 0.875rem;
}

.bm-row-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
}

.bm-autolist-create,
.bm-heatmap-card {
  padding: 1.25rem;
}

.bm-autolist-form {
  margin-top: 0.875rem;
  display: grid;
  grid-template-columns: 1fr 1fr auto;
  gap: 0.875rem;
  align-items: end;
}

.bm-autolist-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 290px), 1fr));
  gap: 1rem;
}

.bm-flow-head {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 1rem;
}

.bm-flow-templates {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
}

.bm-flow-title {
  display: inline-flex;
  align-items: center;
  gap: 0.5rem;
}

.bm-al-card {
  padding: 1.125rem;
  display: flex;
  flex-direction: column;
  gap: 0.625rem;
}

.bm-al-card__head,
.bm-al-card__foot,
.bm-heatmap-head {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 0.75rem;
}

.bm-al-card__rule {
  color: var(--bm-text-muted);
  font-size: 0.875rem;
}

.bm-heat-table {
  width: 100%;
  border-collapse: collapse;
  min-width: 780px;
  margin-top: 1rem;
}

.bm-heat-table th,
.bm-heat-table td {
  padding: 0.375rem;
  border: 1px solid var(--bm-divider);
  text-align: center;
  font-size: 0.75rem;
}

.bm-heat--high {
  background: var(--bm-category-bg);
  color: var(--bm-category-text);
  font-weight: 500;
}

.bm-heat--mid {
  background: var(--bm-surface);
  color: var(--bm-text);
}

.bm-heat--low {
  background: var(--bm-subtle);
  color: var(--bm-text-muted);
}

.bm-form-stack {
  display: flex;
  flex-direction: column;
  gap: 1rem;
}

.bm-ai-box {
  padding: 0.875rem;
  border-radius: var(--bm-radius-md);
  background: var(--bm-subtle);
  border: 1px solid var(--bm-divider);
  display: flex;
  flex-direction: column;
  gap: 0.625rem;
}

.bm-ai-box__head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 0.5rem;
}

.bm-ai-box__controls {
  display: grid;
  grid-template-columns: 1fr 140px;
  gap: 0.5rem;
}

.bm-net-fieldset {
  min-width: 0;
  border: 1px solid var(--bm-divider);
  border-radius: var(--bm-radius-md);
  padding: 0.75rem;
}

.bm-net-checkboxes {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
}

.bm-check-pill {
  min-height: 44px;
  padding: 0 0.75rem;
  border: 1px solid var(--bm-control-border);
  border-radius: var(--bm-radius-md);
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  font-size: 0.875rem;
  font-weight: 600;
  text-transform: capitalize;
}

.bm-two-col {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0.75rem;
}

.bm-copy-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.bm-char-count {
  font-size: 0.75rem;
  color: var(--bm-text-muted);
}

.bm-error-text {
  color: var(--bm-danger-text);
  font-weight: 600;
}

.bm-modal-actions {
  display: flex;
  justify-content: flex-end;
  gap: 0.625rem;
}

.bm-composer-split {
  display: grid;
  grid-template-columns: minmax(0, 1.2fr) minmax(0, 0.8fr);
  gap: 1.5rem;
  align-items: start;
}

@media (max-width: 1280px) {
  .bm-calendar-hint {
    display: block;
    margin-bottom: -10px;
  }
}

.bm-post-preview {
  display: flex;
  flex-direction: column;
  gap: 10px;
  font-size: 13.5px;
  color: #181615;
}

.bm-post-preview__head {
  display: flex;
  align-items: center;
  gap: 10px;
}

.bm-post-preview__avatar {
  width: 36px;
  height: 36px;
  border-radius: 50%;
  background: #181615;
  color: #ffffff;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
  font-weight: 600;
  flex-shrink: 0;
}

.bm-post-preview__nets {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 2px;
}

.bm-post-preview__media {
  position: relative;
  width: 100%;
  overflow: hidden;
  border-radius: 14px;
  border: 1px solid #e5dfd6;
  background: #141416;
}

.bm-post-preview__media img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.bm-sbs-media {
  position: relative;
  width: 100%;
  overflow: hidden;
  border-radius: var(--bm-radius-sm);
  border: 1px solid var(--bm-border-soft);
  background: #141416;
}

.bm-sbs-media img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.bm-ar--1-1 {
  aspect-ratio: 1 / 1;
}

.bm-ar--4-5 {
  aspect-ratio: 4 / 5;
}

.bm-ar--16-9 {
  aspect-ratio: 16 / 9;
}

.bm-ar--2-3 {
  aspect-ratio: 2 / 3;
  max-height: 290px;
}

.bm-ar--9-16 {
  aspect-ratio: 9 / 16;
}

.bm-vertical-stage {
  position: relative;
  width: 100%;
  aspect-ratio: 9 / 16;
  border-radius: 14px;
  overflow: hidden;
  background: linear-gradient(180deg, #1b1d21 0%, #0d0e11 100%);
  color: #ffffff;
}

.bm-vertical-stage--sbs {
  max-width: 230px;
  margin: 0 auto;
}

.bm-vertical-stage--phone {
  border-radius: 12px;
  min-height: 410px;
}

.bm-vertical-stage__img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.bm-vertical-stage__empty {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 18px;
  text-align: center;
  font-size: 0.78rem;
  color: rgba(255, 255, 255, 0.76);
}

.bm-story-bars {
  position: absolute;
  top: 8px;
  left: 10px;
  right: 10px;
  display: flex;
  gap: 4px;
  z-index: 2;
}

.bm-story-bar {
  flex: 1;
  height: 2.5px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.35);
}

.bm-story-bar--active {
  background: #ffffff;
}

.bm-vertical-stage__top {
  position: absolute;
  top: 16px;
  left: 10px;
  right: 10px;
  display: flex;
  align-items: center;
  gap: 6px;
  z-index: 2;
  text-shadow: 0 1px 4px rgba(0, 0, 0, 0.65);
}

.bm-vertical-stage__avatar {
  width: 24px;
  height: 24px;
  border-radius: 50%;
  background: rgba(16, 185, 129, 0.92);
  color: #ffffff;
  font-size: 10px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.bm-vertical-stage__brand {
  font-size: 11.5px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.bm-vertical-stage__chip {
  margin-left: auto;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 700;
  background: rgba(0, 0, 0, 0.55);
  border: 1px solid rgba(255, 255, 255, 0.25);
  flex-shrink: 0;
}

.bm-vertical-stage__rail {
  position: absolute;
  right: 10px;
  bottom: 72px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  font-size: 15px;
  z-index: 2;
  text-shadow: 0 1px 4px rgba(0, 0, 0, 0.7);
}

.bm-vertical-stage__bottom {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  padding: 28px 36px 12px 12px;
  background: linear-gradient(180deg, transparent 0%, rgba(0, 0, 0, 0.78) 100%);
  z-index: 2;
}

.bm-vertical-stage__bottom p {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.38;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.bm-play-pill {
  position: absolute;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  width: 36px;
  height: 36px;
  border-radius: 50%;
  background: rgba(0, 0, 0, 0.62);
  color: #ffffff;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 13px;
  pointer-events: none;
}

.bm-car-nav {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  width: 28px;
  height: 28px;
  border-radius: 50%;
  border: 0;
  background: rgba(0, 0, 0, 0.62);
  color: #ffffff;
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
  z-index: 3;
}

.bm-car-nav--prev {
  left: 8px;
}

.bm-car-nav--next {
  right: 8px;
}

.bm-car-count {
  position: absolute;
  top: 8px;
  right: 8px;
  padding: 2px 7px;
  border-radius: 999px;
  background: rgba(0, 0, 0, 0.68);
  color: #ffffff;
  font-size: 10.5px;
  font-weight: 700;
  z-index: 3;
}

.bm-car-dots {
  display: flex;
  justify-content: center;
  gap: 5px;
  margin-top: -4px;
}

.bm-car-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #d5cfc6;
}

.bm-car-dot--active {
  background: var(--bm-accent);
}

.bm-format-box {
  border: 1px solid var(--bm-border-soft);
  border-radius: var(--bm-radius-md);
  padding: 10px 12px;
  background: var(--bm-subtle);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.bm-format-quick,
.bm-format-row__opts {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.bm-format-rows {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 6px;
  border-top: 1px solid var(--bm-border-soft);
}

.bm-format-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.bm-format-row__net {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 0.78rem;
  font-weight: 600;
  text-transform: capitalize;
  min-width: 96px;
}

.bm-format-chip {
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid var(--bm-border-soft);
  background: var(--bm-surface);
  color: var(--bm-text);
  font-size: 0.74rem;
  font-weight: 600;
  cursor: pointer;
}

.bm-format-chip--active {
  border-color: var(--bm-accent);
  background: var(--bm-accent);
  color: #ffffff;
}

.bm-dropzone {
  border: 1.5px dashed var(--bm-border-soft);
  border-radius: var(--bm-radius-md);
  padding: 10px;
  background: var(--bm-subtle);
  display: flex;
  flex-direction: column;
  gap: 6px;
  transition: border-color 140ms ease, background 140ms ease;
}

.bm-dropzone--over {
  border-color: var(--bm-accent);
  background: var(--bm-elevated);
}

.bm-dropzone__hint {
  margin: 0;
  font-size: 0.74rem;
  color: var(--bm-text-muted);
  line-height: 1.4;
}

.bm-media-grid {
  margin-top: 8px;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(175px, 1fr));
  gap: 8px;
}

.bm-media-card {
  border: 1px solid var(--bm-border-soft);
  border-radius: var(--bm-radius-sm);
  background: var(--bm-surface);
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.bm-media-card__thumb-wrap {
  position: relative;
  width: 100%;
  aspect-ratio: 16 / 10;
  background: #141416;
  overflow: hidden;
}

.bm-media-card__thumb {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.bm-media-card__placeholder {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 0.76rem;
  font-weight: 700;
  color: rgba(255, 255, 255, 0.75);
}

.bm-media-card__idx {
  position: absolute;
  top: 5px;
  left: 5px;
  padding: 1px 6px;
  border-radius: 999px;
  background: rgba(0, 0, 0, 0.72);
  color: #ffffff;
  font-size: 0.68rem;
  font-weight: 700;
}

.bm-media-card__badge {
  position: absolute;
  bottom: 5px;
  right: 5px;
  padding: 1px 6px;
  border-radius: 4px;
  background: rgba(0, 0, 0, 0.72);
  color: #ffffff;
  font-size: 0.65rem;
  font-weight: 700;
}

.bm-media-card__meta {
  padding: 7px 8px;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.bm-media-card__name {
  font-size: 0.75rem;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.bm-media-card__tags,
.bm-media-card__actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}

.bm-media-pill__tag--accent {
  border-color: var(--bm-accent);
  color: var(--bm-accent);
}

.bm-media-pill__tag--err {
  border-color: var(--bm-danger-text);
  color: var(--bm-danger-text);
}

.bm-cover-picker {
  margin-top: 10px;
  padding: 12px;
  border-radius: var(--bm-radius-md);
  border: 1px solid var(--bm-border-soft);
  background: var(--bm-subtle);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.bm-filmstrip {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 6px;
}

.bm-filmstrip__btn {
  padding: 0;
  border: 2px solid transparent;
  border-radius: 6px;
  overflow: hidden;
  background: #141416;
  cursor: pointer;
  display: flex;
  flex-direction: column;
}

.bm-filmstrip__btn--active {
  border-color: var(--bm-accent);
}

.bm-filmstrip__btn img {
  width: 100%;
  aspect-ratio: 9 / 12;
  object-fit: cover;
  display: block;
}

.bm-filmstrip__btn span {
  font-size: 0.65rem;
  padding: 2px;
  color: #ffffff;
  text-align: center;
  background: rgba(0, 0, 0, 0.75);
}

.bm-scrubber-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.bm-scrubber-row input[type='range'] {
  width: 100%;
  accent-color: var(--bm-accent);
}

.bm-cover-picker__actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.bm-cover-upload-btn {
  display: inline-flex;
  align-items: center;
  padding: 5px 11px;
  border-radius: var(--bm-radius-sm);
  border: 1px solid var(--bm-border-soft);
  background: var(--bm-surface);
  color: var(--bm-text);
  font-size: 0.78rem;
  font-weight: 600;
  cursor: pointer;
}

.bm-cover-upload-btn:hover {
  border-color: var(--bm-accent);
}

.bm-device-wrap {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.bm-post-preview__video {
  padding: 24px 12px;
  border-radius: 14px;
  background: #f3eee7;
  text-align: center;
  font-weight: 600;
}

.bm-post-preview__copy {
  white-space: pre-wrap;
  line-height: 1.48;
  color: #181615;
}

.bm-post-preview__comment {
  padding: 8px 10px;
  border-radius: 10px;
  background: #f3eee7;
  font-size: 12.5px;
}

.bm-post-preview__time {
  margin-top: 6px;
  font-size: 11.5px;
  color: #5a5550;
}

.bm-al-card__meta {
  font-size: 0.78rem;
  color: var(--bm-text-muted);
}

.bm-al-entries {
  list-style: none;
  padding: 0;
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.bm-al-entry {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  border-radius: var(--bm-radius-sm);
  background: var(--bm-subtle);
  font-size: 0.82rem;
}

.bm-al-entry__del {
  border: 0;
  background: transparent;
  color: var(--bm-danger-text);
  font-size: 0.75rem;
  font-weight: 600;
  cursor: pointer;
}

.bm-al-entry__ok {
  border: 0;
  background: transparent;
  color: var(--bm-text);
  font-size: 0.75rem;
  font-weight: 600;
  cursor: pointer;
}

.bm-al-entry__held {
  display: block;
  color: var(--bm-text-muted);
  overflow-wrap: anywhere;
}

.bm-al-entry-form {
  display: flex;
  gap: 8px;
  align-items: center;
}

.bm-head-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.bm-upload-progress {
  margin-top: 6px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 0.78rem;
  color: var(--bm-muted);
}

.bm-upload-bar {
  height: 6px;
  border-radius: 999px;
  background: var(--bm-subtle);
  overflow: hidden;
}

.bm-upload-bar__fill {
  height: 100%;
  background: var(--bm-accent);
  transition: width 160ms ease;
}

.bm-overrides-box {
  border: 1px solid var(--bm-border-soft);
  border-radius: var(--bm-radius-md);
  padding: 12px;
  background: var(--bm-subtle);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.bm-overrides-box__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 0.82rem;
}

.bm-override-tabs,
.bm-preview-mode-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.bm-preview-mode-bar {
  margin-bottom: 10px;
}

.bm-override-tab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid var(--bm-border-soft);
  background: var(--bm-surface);
  color: var(--bm-text);
  font-size: 0.76rem;
  font-weight: 600;
  cursor: pointer;
}

.bm-override-tab--active {
  border-color: var(--bm-accent);
  background: var(--bm-elevated);
}

.bm-ov-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: var(--bm-accent);
}

.bm-override-panel {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding-top: 8px;
  border-top: 1px solid var(--bm-border-soft);
}

.bm-ov-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
  gap: 8px;
}

.bm-textarea--sm {
  min-height: 62px;
}

.bm-input--tiny {
  width: 64px;
  padding: 4px 6px;
  display: inline-block;
  margin-left: 4px;
}

.bm-threads-builder {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.bm-threads-controls {
  display: flex;
  align-items: center;
  gap: 8px;
}

.bm-thread-part {
  display: flex;
  align-items: center;
  gap: 6px;
}

.bm-sbs-grid {
  display: flex;
  flex-direction: column;
  gap: 10px;
  max-height: 520px;
  overflow-y: auto;
  padding-right: 2px;
}

.bm-sbs-card {
  border: 1px solid var(--bm-border-soft);
  border-radius: var(--bm-radius-md);
  background: var(--bm-surface);
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.bm-sbs-card__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.bm-sbs-card__brand {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 0.82rem;
  text-transform: capitalize;
}

.bm-sbs-pill {
  font-size: 0.68rem;
  font-weight: 600;
  padding: 2px 7px;
  border-radius: 999px;
  background: var(--bm-subtle);
  border: 1px solid var(--bm-border-soft);
  color: var(--bm-text);
}

.bm-char-count--over {
  color: var(--bm-danger-text);
  font-weight: 700;
}

.bm-sbs-title {
  margin: 0;
  font-size: 0.84rem;
  font-weight: 700;
  color: var(--bm-text);
}

.bm-sbs-copy {
  margin: 0;
  font-size: 0.8rem;
  line-height: 1.45;
  white-space: pre-wrap;
  color: var(--bm-text);
}

.bm-sbs-thread-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  border-left: 2px solid var(--bm-border-soft);
  padding-left: 8px;
  font-size: 0.76rem;
  color: var(--bm-muted);
}

.bm-idea-toolbar {
  margin-bottom: 14px;
  padding: 14px;
}

.bm-idea-form {
  display: grid;
  grid-template-columns: 2fr 1.2fr 140px auto;
  gap: 8px;
  align-items: center;
}

.bm-idea-form__notes {
  grid-column: 1 / -1;
  min-height: 54px;
}

.bm-idea-board {
  display: grid;
  grid-template-columns: repeat(4, minmax(220px, 1fr));
  gap: 12px;
  overflow-x: auto;
}

.bm-idea-col {
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-height: 220px;
}

.bm-idea-col__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 0.88rem;
}

.bm-idea-empty {
  font-size: 0.78rem;
  margin: 4px 0;
}

.bm-idea-card {
  border: 1px solid var(--bm-border-soft);
  border-radius: var(--bm-radius-sm);
  background: var(--bm-subtle);
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.bm-idea-card__top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 6px;
  font-size: 0.84rem;
}

.bm-idea-card__notes {
  margin: 0;
  font-size: 0.78rem;
  color: var(--bm-muted);
  white-space: pre-wrap;
}

.bm-idea-card__nets {
  display: flex;
  gap: 4px;
  flex-wrap: wrap;
}

.bm-idea-card__foot {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.bm-select--xs {
  padding: 4px 6px;
  font-size: 0.75rem;
  width: auto;
}

.bm-bulk-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.78rem;
}

.bm-bulk-table th,
.bm-bulk-table td {
  padding: 6px 8px;
  text-align: left;
  border-bottom: 1px solid var(--bm-border-soft);
}

.bm-flow-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
}

.bm-flow-actions {
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
}

.bm-flow-checks {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  padding: 0.65rem 0.8rem;
  border: 1px solid var(--bm-divider);
  border-radius: var(--radius-inputs);
  background: var(--bm-subtle);
}

.bm-check-row {
  display: flex;
  align-items: flex-start;
  gap: 0.5rem;
  font-size: 0.85rem;
  color: var(--bm-text);
  cursor: pointer;
}

.bm-media-pill {
  display: inline-flex;
  align-items: center;
  gap: 0.45rem;
}

.bm-media-pill__thumb {
  width: 28px;
  height: 20px;
  object-fit: cover;
  border-radius: 4px;
  border: 1px solid var(--bm-divider);
}

.bm-media-pill__tag {
  font-family: var(--font-data);
  font-size: 0.7rem;
  padding: 0.1rem 0.35rem;
  border-radius: 4px;
  background: var(--bm-surface);
  border: 1px solid var(--bm-divider);
  color: var(--bm-text-muted);
}

.bm-media-pill__proc {
  border: 1px solid var(--bm-divider);
  background: var(--bm-surface);
  color: var(--bm-text);
  border-radius: 4px;
  font-size: 0.72rem;
  padding: 0.12rem 0.42rem;
  cursor: pointer;
}

.bm-media-pill__proc:disabled {
  opacity: 0.6;
  cursor: wait;
}

@media (max-width: 1024px) {
  .bm-idea-board {
    grid-template-columns: repeat(2, minmax(220px, 1fr));
  }
  .bm-idea-form {
    grid-template-columns: 1fr 1fr;
  }
}

@media (max-width: 820px) {
  .bm-composer-split {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 760px) {
  .bm-idea-board,
  .bm-idea-form {
    grid-template-columns: 1fr;
  }
  .bm-calendar-grid {
    grid-auto-columns: minmax(min(235px, 80vw), 1fr);
  }

  .bm-ai-box__head {
    flex-wrap: wrap;
  }

  .bm-autolist-form,
  .bm-two-col,
  .bm-ai-box__controls {
    grid-template-columns: 1fr;
  }
}

/* ==========================================================================
   Voution Meta-Style Single-Scroll Content Composer (Light & Dark Voution Tokens)
   ========================================================================== */
.vm-composer {
  --vm-emerald: #10b981;
  --vm-emerald-deep: #059669;
  --vm-emerald-soft: rgba(16, 185, 129, 0.11);
  --vm-emerald-border: rgba(16, 185, 129, 0.3);
  --vm-canvas-bg: radial-gradient(circle at 14% 12%, rgba(16, 185, 129, 0.06), transparent 46%),
    radial-gradient(circle at 88% 88%, rgba(16, 185, 129, 0.05), transparent 44%),
    var(--bm-subtle);
  display: flex;
  flex-direction: column;
  gap: 14px;
}

:global([data-theme='dark']) .vm-composer {
  --vm-emerald: #34d399;
  --vm-emerald-deep: #10b981;
  --vm-emerald-soft: rgba(16, 185, 129, 0.14);
  --vm-emerald-border: rgba(52, 211, 153, 0.34);
  --vm-canvas-bg: radial-gradient(circle at 14% 12%, rgba(52, 211, 153, 0.08), transparent 46%),
    radial-gradient(circle at 88% 88%, rgba(52, 211, 153, 0.06), transparent 44%),
    #0e1117;
}

.vm-composer svg {
  width: 16px;
  height: 16px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.75;
  stroke-linecap: round;
  stroke-linejoin: round;
  flex: none;
}

.vm-grip svg {
  fill: currentColor;
  stroke: none;
  width: 15px;
  height: 15px;
}

/* Top Slim Header */
.vm-topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.vm-topbar__left,
.vm-topbar__right {
  display: flex;
  align-items: center;
  gap: 10px;
}

.vm-back {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: 0;
  background: transparent;
  padding: 4px 6px 4px 2px;
  border-radius: 8px;
  color: var(--bm-text-muted);
  font-size: 0.84rem;
  font-weight: 600;
  cursor: pointer;
}

.vm-back:hover {
  background: var(--bm-surface);
  color: var(--bm-text);
}

.vm-topbar__sep {
  color: var(--bm-text-muted);
  opacity: 0.55;
  font-size: 0.86rem;
}

.vm-topbar__title {
  margin: 0;
  font-family: var(--font-display);
  font-size: 1.28rem;
  font-weight: 700;
  letter-spacing: -0.025em;
  color: var(--bm-text);
}

.vm-status-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 0.72rem;
  font-weight: 650;
  padding: 3px 10px;
  border-radius: 999px;
  background: var(--bm-surface);
  color: var(--bm-text-muted);
  border: 1px solid var(--bm-border-soft);
}

.vm-status-pill::before {
  content: '';
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}

.vm-status-pill--live {
  background: var(--vm-emerald-soft);
  border-color: var(--vm-emerald-border);
  color: var(--vm-emerald-deep);
}

:global([data-theme='dark']) .vm-status-pill--live {
  color: var(--vm-emerald);
}

/* Main 2-Column Split */
.vm-split {
  display: grid;
  grid-template-columns: minmax(400px, 490px) minmax(0, 1fr);
  gap: 20px;
  align-items: stretch;
}

/* Left Scrollable Column + Pinned Footer */
.vm-left {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--bm-border-soft);
  border-radius: 16px;
  background: var(--bm-subtle);
  overflow: hidden;
  max-height: calc(100vh - 156px);
  min-height: 540px;
}

.vm-left__scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.vm-card {
  background: var(--bm-elevated);
  border: 1px solid var(--bm-border-soft);
  border-radius: 12px;
  padding: 14px 15px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.vm-card__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.vm-card__title {
  margin: 0;
  font-size: 0.92rem;
  font-weight: 700;
  letter-spacing: -0.01em;
  color: var(--bm-text);
}

.vm-card__sub,
.vm-muted {
  margin: 0;
  font-size: 0.77rem;
  line-height: 1.42;
  color: var(--bm-text-muted);
}

.vm-label {
  display: block;
  font-size: 0.78rem;
  font-weight: 600;
  color: var(--bm-text);
  margin-bottom: 4px;
}

.vm-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

/* Post To Dropdown Trigger */
.vm-dest-trigger {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 9px 12px;
  border-radius: 10px;
  border: 1px solid var(--bm-control-border);
  background: var(--bm-elevated);
  color: var(--bm-text);
  font-size: 0.84rem;
  font-weight: 600;
  text-align: left;
  cursor: pointer;
  transition: border-color 140ms ease, background 140ms ease;
}

.vm-dest-trigger:hover {
  border-color: var(--vm-emerald);
}

.vm-dest-trigger__main {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.vm-dest-badges {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  flex-shrink: 0;
}

.vm-dest-trigger__text {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.vm-chev {
  color: var(--bm-text-muted);
  transition: transform 150ms ease;
}

.vm-chev--open {
  transform: rotate(180deg);
}

.vm-quick-formats {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  padding-top: 2px;
}

.vm-quick-formats__label {
  font-size: 0.74rem;
  font-weight: 600;
  color: var(--bm-text-muted);
}

.vm-quick-formats__pills {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}

.vm-channel-drawer {
  border-top: 1px solid var(--bm-border-soft);
  padding-top: 8px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.vm-channel-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 6px 4px;
  border-radius: 8px;
}

.vm-channel-row:hover {
  background: var(--bm-subtle);
}

.vm-channel-row__check {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 0.83rem;
  font-weight: 600;
  color: var(--bm-text);
  cursor: pointer;
}

.vm-channel-row__check input {
  accent-color: var(--vm-emerald);
  width: 16px;
  height: 16px;
}

.vm-channel-row__select {
  border: 1px solid var(--bm-control-border);
  border-radius: 8px;
  padding: 5px 8px;
  background: var(--bm-elevated);
  color: var(--bm-text);
  font-size: 0.76rem;
  font-weight: 600;
  min-width: 136px;
}

.vm-channel-row__select:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

/* Media Card & Vertical Drag-Reorder List */
.vm-media-card {
  transition: border-color 140ms ease, background 140ms ease;
}

.vm-media-card--drag {
  border-color: var(--vm-emerald);
  background: var(--vm-emerald-soft);
}

.vm-media-list {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.vm-media-row {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 7px 8px;
  border-radius: 10px;
  border: 1px solid var(--bm-border-soft);
  background: var(--bm-subtle);
  cursor: pointer;
  transition: border-color 140ms ease, opacity 140ms ease, background 140ms ease;
}

.vm-media-row:hover {
  border-color: var(--bm-control-border);
}

.vm-media-row--active {
  border-color: var(--vm-emerald);
  background: var(--bm-elevated);
}

.vm-media-row--dragging {
  opacity: 0.45;
}

.vm-media-row--drop-target {
  border-color: var(--vm-emerald);
  box-shadow: 0 0 0 2px var(--vm-emerald-soft);
}

.vm-grip {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--bm-text-muted);
  cursor: grab;
  padding: 4px 2px;
}

.vm-grip:active {
  cursor: grabbing;
}

.vm-media-row__thumbwrap {
  position: relative;
  flex-shrink: 0;
}

.vm-media-row__thumb {
  width: 44px;
  height: 44px;
  border-radius: 7px;
  object-fit: cover;
  display: block;
  background: #14161a;
  border: 1px solid var(--bm-border-soft);
}

.vm-media-row__thumb--empty {
  display: grid;
  place-items: center;
  font-size: 0.66rem;
  font-weight: 700;
  color: var(--bm-text-muted);
  background: var(--bm-surface);
}

.vm-media-row__idx {
  position: absolute;
  top: -4px;
  left: -4px;
  min-width: 17px;
  height: 17px;
  padding: 0 4px;
  border-radius: 999px;
  background: var(--bm-brand);
  color: var(--bm-brand-text);
  font-size: 0.63rem;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.vm-media-row__meta {
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.vm-media-row__meta strong {
  font-size: 0.8rem;
  font-weight: 650;
  color: var(--bm-text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.vm-media-row__meta small {
  font-size: 0.71rem;
  color: var(--bm-text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.vm-media-row__actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.vm-icon-btn {
  width: 30px;
  height: 30px;
  border-radius: 8px;
  border: 1px solid var(--bm-border-soft);
  background: var(--bm-elevated);
  color: var(--bm-text);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: background 120ms ease, border-color 120ms ease, color 120ms ease;
}

.vm-icon-btn:hover:not(:disabled) {
  background: var(--bm-surface);
  border-color: var(--bm-control-border);
}

.vm-icon-btn:disabled {
  opacity: 0.36;
  cursor: not-allowed;
}

.vm-icon-btn--active {
  border-color: var(--vm-emerald);
  background: var(--vm-emerald-soft);
  color: var(--vm-emerald-deep);
}

:global([data-theme='dark']) .vm-icon-btn--active {
  color: var(--vm-emerald);
}

.vm-icon-btn--danger:hover:not(:disabled) {
  border-color: var(--bm-danger-border);
  background: var(--bm-danger-bg);
  color: var(--bm-danger-text);
}

.vm-add-media-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  width: fit-content;
  padding: 8px 13px;
  border-radius: 9px;
  border: 1px solid var(--bm-control-border);
  background: var(--bm-elevated);
  color: var(--bm-text);
  font-size: 0.8rem;
  font-weight: 650;
  cursor: pointer;
  transition: background 140ms ease, border-color 140ms ease;
}

.vm-add-media-btn:hover {
  border-color: var(--vm-emerald);
  background: var(--vm-emerald-soft);
}

.vm-link {
  border: 0;
  background: transparent;
  padding: 0;
  color: var(--vm-emerald-deep);
  font-size: 0.76rem;
  font-weight: 650;
  cursor: pointer;
}

:global([data-theme='dark']) .vm-link {
  color: var(--vm-emerald);
}

/* Pill Toggle Switch (Meta ergonomics + Voution Emerald) */
.vm-switch-row,
.vm-switch-inline {
  display: inline-flex;
  align-items: center;
  gap: 9px;
  font-size: 0.82rem;
  font-weight: 600;
  color: var(--bm-text);
  cursor: pointer;
}

.vm-switch {
  position: relative;
  display: inline-flex;
  align-items: center;
  width: 38px;
  height: 22px;
  flex-shrink: 0;
}

.vm-switch input {
  position: absolute;
  opacity: 0;
  width: 100%;
  height: 100%;
  margin: 0;
  cursor: pointer;
}

.vm-switch__track {
  width: 100%;
  height: 100%;
  border-radius: 999px;
  background: var(--bm-control-border);
  transition: background 160ms ease;
  position: relative;
}

.vm-switch__track::after {
  content: '';
  position: absolute;
  top: 2px;
  left: 2px;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: #ffffff;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.22);
  transition: transform 160ms ease;
}

.vm-switch input:checked + .vm-switch__track {
  background: var(--vm-emerald);
}

.vm-switch input:checked + .vm-switch__track::after {
  transform: translateX(16px);
}

.vm-switch input:focus-visible + .vm-switch__track {
  outline: 2px solid var(--vm-emerald);
  outline-offset: 2px;
}

/* Caption Box & AI Button */
.vm-ai-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid var(--vm-emerald-border);
  background: var(--vm-emerald-soft);
  color: var(--vm-emerald-deep);
  font-size: 0.74rem;
  font-weight: 650;
  cursor: pointer;
}

:global([data-theme='dark']) .vm-ai-btn {
  color: var(--vm-emerald);
}

.vm-ai-btn svg {
  width: 13px;
  height: 13px;
}

.vm-textbox {
  border: 1px solid var(--bm-control-border);
  border-radius: 10px;
  background: var(--bm-elevated);
  overflow: hidden;
  transition: border-color 140ms ease;
}

.vm-textbox:focus-within {
  border-color: var(--vm-emerald);
}

.vm-textbox textarea {
  display: block;
  width: 100%;
  min-height: 92px;
  border: 0;
  resize: vertical;
  padding: 11px 12px 6px;
  font-size: 0.86rem;
  line-height: 1.5;
  background: transparent;
  color: var(--bm-text);
  outline: none;
}

.vm-textbox__bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 5px 10px 7px;
  border-top: 1px solid var(--bm-border-soft);
  background: var(--bm-subtle);
}

.vm-textbox__tools {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.vm-mini-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--bm-text-muted);
  cursor: pointer;
}

.vm-mini-btn:hover {
  background: var(--bm-surface);
  color: var(--bm-text);
}

.vm-channel-pills {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}

.vm-channel-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  border-radius: 999px;
  border: 1px solid var(--bm-border-soft);
  background: var(--bm-subtle);
  color: var(--bm-text);
  font-size: 0.76rem;
  font-weight: 600;
  cursor: pointer;
}

.vm-channel-pill--active {
  border-color: var(--vm-emerald);
  background: var(--vm-emerald-soft);
}

.vm-pill-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--vm-emerald);
}

.vm-subblock {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 10px;
  border-top: 1px solid var(--bm-border-soft);
}

.vm-subblock:first-of-type {
  padding-top: 0;
  border-top: 0;
}

.vm-subblock__head {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 0.82rem;
  color: var(--bm-text);
}

.vm-warning {
  padding: 11px 13px;
  border-radius: 10px;
  background: var(--bm-warning-bg);
  color: var(--bm-warning-text);
  border: 1px solid var(--bm-warning-border);
  font-size: 0.79rem;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.vm-warning p {
  margin: 0;
  line-height: 1.42;
}

.vm-alerts {
  padding: 8px 12px 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
  background: var(--bm-elevated);
  border-top: 1px solid var(--bm-border-soft);
}

/* Pinned Left Action Footer */
.vm-left__footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 11px 14px;
  border-top: 1px solid var(--bm-border-soft);
  background: var(--bm-elevated);
  flex-shrink: 0;
}

.vm-left__footer-right {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.vm-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 8px 14px;
  border-radius: 9px;
  border: 1px solid var(--bm-control-border);
  background: var(--bm-elevated);
  color: var(--bm-text);
  font-size: 0.82rem;
  font-weight: 650;
  cursor: pointer;
  transition: background 130ms ease, border-color 130ms ease, opacity 130ms ease;
}

.vm-btn:hover:not(:disabled) {
  background: var(--bm-surface);
}

.vm-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.vm-btn--sm {
  padding: 5px 10px;
  font-size: 0.76rem;
}

.vm-btn--ghost {
  border-color: transparent;
  background: transparent;
  color: var(--bm-text-muted);
}

.vm-btn--ghost:hover:not(:disabled) {
  background: var(--bm-surface);
  color: var(--bm-text);
}

.vm-btn--primary {
  background: var(--bm-brand);
  border-color: var(--bm-brand);
  color: var(--bm-brand-text);
}

.vm-btn--primary:hover:not(:disabled) {
  background: var(--bm-brand-hover);
  border-color: var(--bm-brand-hover);
}

.vm-mobile-prev {
  display: none;
}

/* RIGHT COLUMN: Spacious Airy Live Native Preview Canvas */
.vm-right {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--bm-border-soft);
  border-radius: 16px;
  background: var(--vm-canvas-bg);
  overflow: hidden;
  max-height: calc(100vh - 156px);
  min-height: 540px;
}

.vm-prev-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 12px 18px;
  border-bottom: 1px solid var(--bm-border-soft);
  background: var(--bm-elevated);
}

.vm-prev-bar__left,
.vm-prev-bar__right {
  display: flex;
  align-items: center;
  gap: 8px;
}

.vm-prev-select-wrap {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 4px 10px;
  border-radius: 9px;
  border: 1px solid var(--bm-control-border);
  background: var(--bm-subtle);
}

.vm-prev-select {
  border: 0;
  background: transparent;
  color: var(--bm-text);
  font-size: 0.8rem;
  font-weight: 650;
  outline: none;
  cursor: pointer;
}

.vm-vp-toggle {
  display: inline-flex;
  padding: 2px;
  border-radius: 9px;
  border: 1px solid var(--bm-border-soft);
  background: var(--bm-subtle);
}

.vm-vp-btn {
  width: 30px;
  height: 26px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--bm-text-muted);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}

.vm-vp-btn--active {
  background: var(--bm-elevated);
  color: var(--bm-text);
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.12);
}

.vm-prev-canvas {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 24px 20px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: flex-start;
  gap: 12px;
}

.vm-prev-empty {
  margin: auto;
  max-width: 320px;
  text-align: center;
  font-size: 0.84rem;
  color: var(--bm-text-muted);
  padding: 24px;
  border-radius: 12px;
  border: 1px dashed var(--bm-control-border);
  background: var(--bm-elevated);
}

/* Native Platform Feed Cards (Facebook / Instagram / LinkedIn / YouTube / etc.) */
.vm-native-card {
  width: min(100%, 480px);
  border-radius: 14px;
  border: 1px solid var(--bm-border-soft);
  background: var(--bm-elevated);
  box-shadow: 0 8px 28px rgba(17, 18, 21, 0.08);
  overflow: hidden;
  transition: width 180ms ease;
}

:global([data-theme='dark']) .vm-native-card {
  box-shadow: 0 10px 30px rgba(0, 0, 0, 0.36);
}

.vm-native-card--mobile {
  width: min(100%, 340px);
}

.vm-native-card__head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 14px;
}

.vm-avatar {
  width: 34px;
  height: 34px;
  border-radius: 50%;
  background: var(--bm-brand);
  color: var(--bm-brand-text);
  font-size: 0.74rem;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.vm-avatar--sm {
  width: 24px;
  height: 24px;
  font-size: 0.64rem;
  background: var(--vm-emerald);
  color: #ffffff;
}

.vm-avatar--ig {
  box-shadow: 0 0 0 2px var(--bm-elevated), 0 0 0 3.5px var(--vm-emerald);
}

.vm-native-card__author {
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
}

.vm-native-card__author strong {
  font-size: 0.84rem;
  font-weight: 700;
  color: var(--bm-text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.vm-native-card__author small {
  font-size: 0.72rem;
  color: var(--bm-text-muted);
}

.vm-native-card__dots {
  color: var(--bm-text-muted);
  font-weight: 700;
  letter-spacing: 0.06em;
}

.vm-native-card__text {
  margin: 0;
  font-size: 0.83rem;
  line-height: 1.48;
  color: var(--bm-text);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.vm-native-card__text--top {
  padding: 0 14px 11px;
}

.vm-native-card__text--bottom {
  padding: 6px 14px 12px;
}

.vm-native-card__text--bottom strong {
  margin-right: 6px;
}

.vm-native-card__meta {
  padding: 11px 14px 14px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.vm-native-card__meta strong {
  font-size: 0.88rem;
  color: var(--bm-text);
}

.vm-native-card__meta p {
  margin: 0;
  font-size: 0.78rem;
  line-height: 1.45;
  color: var(--bm-text-muted);
  white-space: pre-wrap;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.vm-native-card__empty {
  min-height: 220px;
  display: grid;
  place-items: center;
  padding: 20px;
  text-align: center;
  font-size: 0.8rem;
  color: var(--bm-text-muted);
  background: var(--bm-subtle);
  border-top: 1px solid var(--bm-border-soft);
  border-bottom: 1px solid var(--bm-border-soft);
}

/* Native Facebook Multi-Photo Collage Grid (1, 2, 3, 4+ tiles) */
.vm-fb-media {
  position: relative;
  background: #111317;
}

.vm-fb-video {
  width: 100%;
  max-height: 400px;
  display: block;
  background: #000000;
}

.vm-fb-single {
  position: relative;
  width: 100%;
  aspect-ratio: 4 / 5;
  max-height: 430px;
  overflow: hidden;
}

.vm-fb-single img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.vm-fb-collage {
  display: grid;
  gap: 2px;
  background: var(--bm-border-soft);
  height: 390px;
}

.vm-native-card--mobile .vm-fb-collage {
  height: 300px;
}

.vm-fb-collage--2 {
  grid-template-columns: 1fr 1fr;
}

.vm-fb-collage--3 {
  grid-template-columns: 1.4fr 1fr;
}

.vm-fb-collage--4 {
  grid-template-columns: 1.55fr 1fr;
}

.vm-fb-tile {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: #161920;
  cursor: pointer;
}

.vm-fb-tile img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.vm-fb-tile-stack {
  display: grid;
  grid-template-rows: repeat(2, 1fr);
  gap: 2px;
  height: 100%;
  min-height: 0;
}

.vm-fb-tile-stack--3 {
  grid-template-rows: repeat(3, 1fr);
}

.vm-fb-more {
  position: absolute;
  inset: 0;
  background: rgba(11, 12, 16, 0.56);
  color: #ffffff;
  font-size: 1.35rem;
  font-weight: 700;
  display: grid;
  place-items: center;
}

.vm-fb-actions {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  padding: 9px 12px;
  border-top: 1px solid var(--bm-border-soft);
  text-align: center;
  font-size: 0.78rem;
  font-weight: 600;
  color: var(--bm-text-muted);
}

/* Native Instagram Carousel Stage */
.vm-ig-stage {
  position: relative;
  width: 100%;
  background: #12151a;
  overflow: hidden;
}

.vm-media-img,
.vm-media-video {
  width: 100%;
  height: 100%;
  display: block;
}

.vm-media-img {
  object-fit: cover;
}

.vm-media-video {
  object-fit: contain;
  background: #000000;
}

.vm-media-placeholder {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  padding: 18px;
  text-align: center;
  font-size: 0.78rem;
  color: rgba(255, 255, 255, 0.74);
}

.vm-ig-counter {
  position: absolute;
  top: 10px;
  right: 10px;
  padding: 3px 8px;
  border-radius: 999px;
  background: rgba(17, 18, 21, 0.72);
  color: #ffffff;
  font-size: 0.7rem;
  font-weight: 700;
}

.vm-slide-arrow {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  width: 30px;
  height: 30px;
  border: 0;
  border-radius: 50%;
  background: rgba(17, 18, 21, 0.62);
  color: #ffffff;
  font-size: 1.15rem;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}

.vm-slide-arrow:hover {
  background: rgba(17, 18, 21, 0.85);
}

.vm-slide-arrow--prev {
  left: 10px;
}

.vm-slide-arrow--next {
  right: 10px;
}

.vm-ig-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 14px 4px;
  color: var(--bm-text);
}

.vm-ig-bar__left {
  display: inline-flex;
  align-items: center;
  gap: 12px;
}

.vm-ig-dots {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.vm-ig-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--bm-control-border);
}

.vm-ig-dot--active {
  background: var(--vm-emerald);
  width: 6px;
  height: 6px;
}

.vm-first-comment-prev {
  margin: 0 14px 12px;
  padding: 7px 10px;
  border-radius: 8px;
  background: var(--bm-subtle);
  font-size: 0.76rem;
  color: var(--bm-text);
  display: flex;
  gap: 6px;
}

/* Vertical 9:16 Phone Frame (Reels / Story / Shorts / TikTok) */
.vm-phone-frame {
  position: relative;
  width: min(100%, 272px);
  border-radius: 24px;
  background: #12151a;
  overflow: hidden;
  border: 5px solid #1e232b;
  box-shadow: 0 14px 34px rgba(17, 18, 21, 0.28);
  color: #ffffff;
  transition: width 180ms ease;
}

.vm-phone-frame--mobile {
  width: min(100%, 236px);
}

.vm-phone-shade {
  position: absolute;
  inset: 0;
  pointer-events: none;
  background: linear-gradient(180deg, rgba(0, 0, 0, 0.56), transparent 24%, transparent 50%, rgba(8, 12, 16, 0.9));
}

.vm-phone-head,
.vm-phone-foot,
.vm-phone-rail {
  position: absolute;
  z-index: 2;
  pointer-events: none;
}

.vm-phone-head {
  top: 14px;
  left: 12px;
  right: 12px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 0.78rem;
  font-weight: 700;
}

.vm-phone-rail {
  bottom: 16px;
  right: 10px;
  display: grid;
  gap: 12px;
}

.vm-phone-foot {
  bottom: 14px;
  left: 12px;
  right: 38px;
}

.vm-phone-brand {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 0.74rem;
}

.vm-phone-caption {
  margin: 6px 0 0;
  font-size: 0.71rem;
  line-height: 1.4;
  white-space: pre-line;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
  overflow-wrap: anywhere;
}

.vm-prev-meta {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 0.74rem;
  color: var(--bm-text-muted);
}

/* Shared Utilities for AI Assistant & Compare Channels Modals */
.vs-cap {
  text-transform: capitalize;
}

.vs-sub {
  margin: 0;
  font-size: 0.78rem;
  color: var(--bm-text-muted);
}

.vs-stack {
  display: grid;
  gap: 8px;
  margin: 6px 0;
}

.vs-multigrid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 14px;
}

.vs-multicard {
  border: 1px solid var(--bm-border-soft);
  border-radius: 12px;
  overflow: hidden;
  background: var(--bm-elevated);
  display: flex;
  flex-direction: column;
}

.vs-multicard__head {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 9px 11px;
  font-size: 0.78rem;
}

.vs-multicard__head small {
  margin-left: auto;
  color: var(--bm-text-muted);
  font-size: 0.7rem;
}

.vs-multicard__pic {
  position: relative;
  width: 100%;
  max-height: 240px;
  background: var(--bm-subtle);
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
}

.vs-multicard__pic img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.vs-multicard__copy {
  margin: 0;
  padding: 9px 11px;
  font-size: 0.76rem;
  line-height: 1.42;
  color: var(--bm-text);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  display: -webkit-box;
  -webkit-line-clamp: 4;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

@media (max-width: 1024px) {
  .vm-split {
    grid-template-columns: 1fr;
  }
  .vm-left,
  .vm-right {
    max-height: none;
    min-height: 0;
  }
  .vm-left__scroll {
    overflow: visible;
  }
  .vm-left__footer {
    position: sticky;
    bottom: 0;
    z-index: 4;
  }
  .vm-mobile-prev {
    display: inline-flex;
  }
}

@media (max-width: 600px) {
  .vm-left__footer {
    flex-wrap: wrap;
  }
  .vm-left__footer-right {
    width: 100%;
  }
  .vm-left__footer-right .vm-btn {
    flex: 1;
  }
}
</style>
