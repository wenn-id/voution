<template>
  <AppShell class="bm-shell--editorial">
    <div class="bm-workspace-page bm-inbox-page">
      <header class="bm-workspace-head bm-inbox-head">
        <div>
          <p v-if="store.activeBrand" class="bm-workspace-context">{{ store.activeBrand.name }}</p>
          <h1>Unified Inbox</h1>
          <p class="bm-page-sub">
            Triage comments, direct messages, FB Messenger, Story replies, and Knowledge-backed AI reply drafts.
          </p>
        </div>
        <div class="bm-inbox-head__actions">
          <BmButton variant="secondary" size="sm" @click="openKnowledgeModal">
            Knowledge Base &amp; AI ({{ kbEntries.length }})
          </BmButton>
        </div>
      </header>

      <div v-if="errorMsg" class="bm-inline-alert" role="alert">
        <span>{{ errorMsg }}</span>
        <button type="button" class="bm-inline-alert__close" aria-label="Dismiss error" @click="errorMsg = ''">✕</button>
      </div>

      <div v-if="actionNotice" class="bm-inline-notice" role="status">
        <span>{{ actionNotice }}</span>
        <button type="button" class="bm-inline-alert__close" aria-label="Dismiss notice" @click="actionNotice = ''">✕</button>
      </div>

      <div class="bm-inbox-grid" :class="{ 'bm-inbox-grid--reading': reading && selectedThread }">
        <aside class="bm-card bm-inbox-filters" aria-label="Inbox filters">
          <h2>Status</h2>
          <div class="bm-filter-list">
            <button
              v-for="st in statuses"
              :key="st.id"
              type="button"
              class="bm-filter-btn"
              :class="{ 'bm-filter-btn--active': statusFilter === st.id }"
              :aria-pressed="statusFilter === st.id"
              @click="statusFilter = st.id"
            >
              {{ st.label }}
            </button>
          </div>

          <h2>AI Handoff</h2>
          <div class="bm-filter-list">
            <button
              v-for="hf in handoffFilters"
              :key="hf.id"
              type="button"
              class="bm-filter-btn"
              :class="{ 'bm-filter-btn--active': handoffFilter === hf.id }"
              :aria-pressed="handoffFilter === hf.id"
              @click="handoffFilter = hf.id"
            >
              {{ hf.label }}
            </button>
          </div>

          <h2>Channel</h2>
          <div class="bm-filter-list">
            <button
              type="button"
              class="bm-filter-btn"
              :class="{ 'bm-filter-btn--active': networkFilter === 'ALL' && subtypeFilter === 'ALL' }"
              :aria-pressed="networkFilter === 'ALL' && subtypeFilter === 'ALL'"
              @click="selectChannel('ALL', 'ALL')"
            >
              All channels
            </button>
            <button
              type="button"
              class="bm-filter-btn"
              :class="{ 'bm-filter-btn--active': subtypeFilter === 'messenger' }"
              :aria-pressed="subtypeFilter === 'messenger'"
              @click="selectChannel('facebook', 'messenger')"
            >
              <NetworkBadge network="facebook" /> Messenger
            </button>
            <button
              v-for="ch in channelList"
              :key="ch"
              type="button"
              class="bm-filter-btn"
              :class="{ 'bm-filter-btn--active': networkFilter === ch && subtypeFilter === 'ALL' }"
              :aria-pressed="networkFilter === ch && subtypeFilter === 'ALL'"
              @click="selectChannel(ch, 'ALL')"
            >
              <NetworkBadge :network="ch" /> {{ ch }}
            </button>
          </div>
        </aside>

        <section class="bm-card bm-inbox-list" aria-label="Conversations">
          <header class="bm-inbox-list__head">
            <h2 ref="listTitle" tabindex="-1">Conversations</h2>
            <span v-if="!loading" class="tabular-nums">{{ threads.length }}</span>
          </header>
          <BmStateView
            v-if="loading"
            kind="loading"
            title="Loading conversations"
            description="Fetching incoming DMs, Messenger threads, and comments."
          />

          <BmStateView
            v-else-if="threads.length === 0"
            kind="empty"
            badge-text="Inbox clear"
            title="No conversations match the current filter"
            description="Connect active social profiles or reset filters to see message threads."
            action-label="Brand Connections"
            @action="router.push(`/brands/connections?blogId=${store.activeBlogId}`)"
          />

          <div v-else class="bm-thread-items">
            <button
              v-for="thr in threads"
              :key="thr.id"
              type="button"
              class="bm-thread-row"
              :class="{ 'bm-thread-row--active': selectedThread?.id === thr.id }"
              :aria-current="selectedThread?.id === thr.id ? 'true' : undefined"
              @click="openThread(thr.id)"
            >
              <div class="bm-thread-row__top">
                <span class="bm-thread-row__author">
                  <NetworkBadge :network="thr.network" />
                  <strong>{{ thr.contactName }}</strong>
                </span>
                <BmBadge :tone="statusTone(thr.status)">{{ thr.status }}</BmBadge>
              </div>
              <p class="bm-thread-row__handle">
                {{ thr.contactHandle }} · {{ subtypeLabel(thr) }}
              </p>
              <div
                v-if="thr.handoffStatus === 'NEEDS_HUMAN' || thr.handoffStatus === 'HUMAN_ACTIVE' || thr.hiddenSpam || thr.commentLiked"
                class="bm-thread-row__tags"
              >
                <BmBadge v-if="thr.handoffStatus === 'NEEDS_HUMAN'" tone="warning">Needs human</BmBadge>
                <BmBadge v-else-if="thr.handoffStatus === 'HUMAN_ACTIVE'" tone="accent">Human active</BmBadge>
                <BmBadge v-if="thr.hiddenSpam" tone="danger">Hidden spam</BmBadge>
                <BmBadge v-if="thr.commentLiked" tone="success">Liked</BmBadge>
              </div>
              <p class="bm-thread-row__snippet">{{ thr.messages[thr.messages.length - 1]?.text }}</p>
            </button>
          </div>
        </section>

        <section class="bm-card bm-inbox-detail" aria-label="Conversation thread detail">
          <BmStateView
            v-if="!selectedThread"
            kind="empty"
            badge-text="No selection"
            title="Select a conversation"
            description="Choose a thread from the list to read its messages, draft an AI reply, or moderate comments."
          />

          <template v-else>
            <BmButton class="bm-inbox-back" variant="secondary" size="sm" @click="backToThreads">
              Back to conversations
            </BmButton>
            <div class="bm-detail-head">
              <div>
                <h2 ref="threadTitle" tabindex="-1">{{ selectedThread.contactName }}</h2>
                <p class="bm-detail-meta">
                  {{ selectedThread.contactHandle }} on {{ selectedThread.network }} ({{ subtypeLabel(selectedThread) }})
                </p>
                <div class="bm-detail-badges">
                  <BmBadge v-if="selectedThread.handoffStatus === 'NEEDS_HUMAN'" tone="warning">
                    Needs human{{ selectedThread.handoffReason ? `: ${selectedThread.handoffReason}` : '' }}
                  </BmBadge>
                  <BmBadge v-else-if="selectedThread.handoffStatus === 'HUMAN_ACTIVE'" tone="accent">
                    Human active
                  </BmBadge>
                  <BmBadge v-else tone="neutral">AI draft ready</BmBadge>
                  <BmBadge v-if="selectedThread.hiddenSpam" tone="danger">Comment hidden</BmBadge>
                  <BmBadge v-if="selectedThread.commentLiked" tone="success">Comment liked</BmBadge>
                </div>
              </div>
              <div class="bm-detail-actions">
                <BmButton
                  v-if="selectedThread.channelType === 'COMMENT' && (selectedThread.externalCommentId || selectedThread.externalTargetId)"
                  variant="secondary"
                  size="sm"
                  :disabled="moderating || Boolean(selectedThread.commentLiked)"
                  @click="likeSelectedComment(selectedThread)"
                >
                  {{ selectedThread.commentLiked ? 'Liked' : 'Like comment' }}
                </BmButton>
                <BmButton
                  v-if="selectedThread.channelType === 'COMMENT' && (selectedThread.externalCommentId || selectedThread.externalTargetId)"
                  variant="secondary"
                  size="sm"
                  :disabled="moderating || Boolean(selectedThread.hiddenSpam)"
                  @click="hideSelectedComment(selectedThread)"
                >
                  {{ selectedThread.hiddenSpam ? 'Hidden' : 'Hide spam' }}
                </BmButton>
                <BmButton
                  variant="secondary"
                  size="sm"
                  @click="cycleHandoff(selectedThread)"
                >
                  {{ handoffButtonLabel(selectedThread.handoffStatus) }}
                </BmButton>
                <BmButton
                  variant="secondary"
                  size="sm"
                  @click="toggleResolved(selectedThread)"
                >
                  {{ selectedThread.status === 'RESOLVED' ? 'Reopen thread' : 'Mark resolved' }}
                </BmButton>
              </div>
            </div>

            <div class="bm-messages">
              <article
                v-for="msg in selectedThread.messages"
                :key="msg.id"
                class="bm-msg"
                :class="msg.sender === 'operator' ? 'bm-msg--operator' : 'bm-msg--contact'"
              >
                <div class="bm-msg__head">
                  <strong>{{ msg.authorName }}</strong>
                  <BmBadge
                    v-if="msg.sender === 'operator' && msg.deliveryStatus"
                    :tone="msg.deliveryStatus === 'SENT' ? 'success' : 'danger'"
                  >
                    {{ msg.deliveryStatus }}
                  </BmBadge>
                  <time class="tabular-nums">{{ msg.sentAt.slice(0, 16).replace('T', ' ') }}</time>
                </div>
                <p>{{ msg.text }}</p>
                <small v-if="msg.deliveryStatus === 'FAILED' && msg.deliveryDetail" class="bm-detail-meta">
                  {{ msg.deliveryDetail }}
                </small>
              </article>
            </div>

            <div v-if="lastDraft" class="bm-ai-draft-box" aria-label="AI reply grounding details">
              <div class="bm-ai-draft-box__top">
                <div class="bm-ai-draft-box__meta">
                  <strong>AI Draft Grounding</strong>
                  <BmBadge :tone="confidenceTone(lastDraft.confidence)">
                    {{ lastDraft.confidence }} confidence
                  </BmBadge>
                  <span class="bm-detail-meta">via {{ lastDraft.provider }}</span>
                </div>
                <button
                  type="button"
                  class="bm-inline-alert__close"
                  aria-label="Clear AI draft details"
                  @click="lastDraft = null"
                >
                  ✕
                </button>
              </div>
              <div v-if="lastDraft.suggestHandoff" class="bm-ai-handoff-warn">
                <span>
                  Human handoff recommended: {{ lastDraft.handoffReason || 'Review carefully before sending.' }}
                </span>
                <BmButton
                  v-if="selectedThread.handoffStatus !== 'NEEDS_HUMAN'"
                  variant="secondary"
                  size="sm"
                  @click="setHandoff(selectedThread, 'NEEDS_HUMAN', lastDraft.handoffReason || undefined)"
                >
                  Flag for human
                </BmButton>
              </div>
              <div v-if="lastDraft.citations.length > 0" class="bm-citation-list">
                <span
                  v-for="cit in lastDraft.citations"
                  :key="cit.id"
                  class="bm-citation-chip"
                  :title="cit.excerpt"
                >
                  {{ cit.title }} ({{ cit.category }} · {{ cit.score }})
                </span>
              </div>
              <p v-else class="bm-detail-meta">
                No Knowledge Base documents matched this question. Add FAQ/catalog docs in Knowledge Base &amp; AI.
              </p>
            </div>

            <form class="bm-reply-form" @submit.prevent="sendReply">
              <div class="bm-reply-head">
                <label for="inbox-reply" class="bm-label">Reply to {{ selectedThread.contactName }}</label>
                <span class="bm-detail-meta">Drafts never auto-send without clicking Send reply.</span>
              </div>
              <input
                v-model="aiInstruction"
                type="text"
                class="bm-input bm-ai-hint"
                placeholder="Optional AI draft guidance (e.g., offer 10% coupon or ask for order ID)..."
              />
              <textarea
                id="inbox-reply"
                v-model="replyText"
                class="bm-textarea"
                placeholder="Write your reply message or click Draft AI..."
                required
              ></textarea>
              <div class="bm-reply-actions">
                <BmButton
                  type="button"
                  variant="secondary"
                  :loading="draftingAi"
                  @click="draftAiReply"
                >
                  Draft AI
                </BmButton>
                <BmButton type="submit" variant="primary" :loading="sending">Send reply</BmButton>
              </div>
            </form>
          </template>
        </section>
      </div>

      <BmModal
        :open="kbModalOpen"
        title="Knowledge Base & AI Reply Agent"
        @close="kbModalOpen = false"
      >
        <div class="bm-kb-tabs">
          <button
            type="button"
            class="bm-filter-btn"
            :class="{ 'bm-filter-btn--active': kbTab === 'docs' }"
            @click="kbTab = 'docs'"
          >
            Knowledge Docs ({{ kbEntries.length }})
          </button>
          <button
            type="button"
            class="bm-filter-btn"
            :class="{ 'bm-filter-btn--active': kbTab === 'config' }"
            @click="kbTab = 'config'"
          >
            AI Agent Settings
          </button>
        </div>

        <div v-if="kbNotice" class="bm-inline-notice" role="status">
          <span>{{ kbNotice }}</span>
          <button type="button" class="bm-inline-alert__close" @click="kbNotice = ''">✕</button>
        </div>

        <div v-if="kbTab === 'docs'" class="bm-kb-stack">
          <form class="bm-kb-form" @submit.prevent="createKnowledgeDoc">
            <div class="bm-kb-two">
              <div>
                <label for="kb-title" class="bm-label">Document title</label>
                <input
                  id="kb-title"
                  v-model="kbForm.title"
                  type="text"
                  class="bm-input"
                  placeholder="Shipping & Return FAQ"
                  required
                />
              </div>
              <div>
                <label for="kb-cat" class="bm-label">Category</label>
                <select id="kb-cat" v-model="kbForm.category" class="bm-select">
                  <option value="FAQ">FAQ</option>
                  <option value="CATALOG">CATALOG</option>
                  <option value="POLICY">POLICY</option>
                  <option value="PDF">PDF</option>
                  <option value="GENERAL">GENERAL</option>
                </select>
              </div>
            </div>
            <div class="bm-kb-two">
              <div>
                <label for="kb-tags" class="bm-label">Tags (comma-separated)</label>
                <input
                  id="kb-tags"
                  v-model="kbForm.tagsText"
                  type="text"
                  class="bm-input"
                  placeholder="ongkir, harga, garansi, refund"
                />
              </div>
              <div>
                <label for="kb-file" class="bm-label">Import .txt / .md / .csv / .pdf (optional)</label>
                <input
                  id="kb-file"
                  type="file"
                  class="bm-input"
                  accept=".txt,.md,.csv,.pdf,text/plain,text/markdown,text/csv,application/pdf"
                  @change="onKbFileSelected"
                />
              </div>
            </div>
            <div>
              <label for="kb-content" class="bm-label">Knowledge text (answers, pricing, policy)</label>
              <textarea
                id="kb-content"
                v-model="kbForm.content"
                class="bm-textarea"
                rows="4"
                placeholder="Paste verified facts here. Compressed/scanned PDFs cannot be extracted automatically; paste key text directly."
              ></textarea>
            </div>
            <div class="bm-reply-actions">
              <BmButton type="submit" variant="primary" size="sm" :loading="kbSaving">
                Add to Knowledge Base
              </BmButton>
            </div>
          </form>

          <p v-if="kbLoading" class="bm-detail-meta">Loading knowledge base...</p>
          <p v-else-if="kbEntries.length === 0" class="bm-detail-meta">
            No knowledge documents yet for this brand.
          </p>
          <div v-else class="bm-kb-list">
            <article v-for="doc in kbEntries" :key="doc.id" class="bm-kb-item">
              <div class="bm-kb-item__head">
                <div>
                  <strong>{{ doc.title }}</strong>
                  <div class="bm-detail-badges">
                    <BmBadge tone="accent">{{ doc.category }}</BmBadge>
                    <BmBadge :tone="doc.enabled ? 'success' : 'warning'">
                      {{ doc.enabled ? 'Enabled' : 'Paused' }}
                    </BmBadge>
                    <span v-if="doc.sourceFilename" class="bm-detail-meta">{{ doc.sourceFilename }}</span>
                  </div>
                </div>
                <div class="bm-detail-actions">
                  <BmButton variant="secondary" size="sm" @click="toggleKnowledgeDoc(doc)">
                    {{ doc.enabled ? 'Pause' : 'Enable' }}
                  </BmButton>
                  <BmButton variant="secondary" size="sm" @click="deleteKnowledgeDoc(doc)">
                    Delete
                  </BmButton>
                </div>
              </div>
              <p class="bm-kb-item__body">{{ doc.content.slice(0, 260) }}{{ doc.content.length > 260 ? '...' : '' }}</p>
            </article>
          </div>
        </div>

        <form v-else class="bm-kb-form" @submit.prevent="saveAiConfig">
          <label class="bm-check-row">
            <input v-model="aiConfig.enabled" type="checkbox" />
            <span>Enable Knowledge-backed Draft AI suggestions for this brand</span>
          </label>
          <div class="bm-kb-two">
            <div>
              <label for="ai-tone" class="bm-label">Tone of voice</label>
              <input id="ai-tone" v-model="aiConfig.tone" type="text" class="bm-input" />
            </div>
            <div>
              <label for="ai-lang" class="bm-label">Reply language</label>
              <select id="ai-lang" v-model="aiConfig.language" class="bm-select">
                <option value="auto">Auto (match customer)</option>
                <option value="id">Indonesian (id)</option>
                <option value="en">English (en)</option>
                <option value="es">Spanish (es)</option>
                <option value="fr">French (fr)</option>
                <option value="de">German (de)</option>
              </select>
            </div>
          </div>
          <label class="bm-check-row">
            <input v-model="aiConfig.fallbackToHumanOnLowConfidence" type="checkbox" />
            <span>Recommend human handoff when no Knowledge Base document matches</span>
          </label>
          <div>
            <label for="ai-hkw" class="bm-label">Human-handoff trigger keywords (comma-separated)</label>
            <input
              id="ai-hkw"
              v-model="handoffKeywordsText"
              type="text"
              class="bm-input"
              placeholder="refund, komplain, cancel order, manager, legal"
            />
          </div>
          <div>
            <label for="ai-notes" class="bm-label">System guardrail notes</label>
            <textarea id="ai-notes" v-model="aiConfig.systemNotes" class="bm-textarea" rows="3"></textarea>
          </div>
          <div>
            <label for="ai-sig" class="bm-label">Optional sign-off signature</label>
            <input id="ai-sig" v-model="aiConfig.signature" type="text" class="bm-input" placeholder="Voution Support Team" />
          </div>
          <div class="bm-reply-actions">
            <BmButton type="submit" variant="primary" size="sm" :loading="kbSaving">
              Save AI settings
            </BmButton>
          </div>
        </form>
      </BmModal>
    </div>
  </AppShell>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import AppShell from '@/components/layout/AppShell.vue';
import BmBadge from '@/components/common/designSystem/atoms/BmBadge.vue';
import BmButton from '@/components/common/designSystem/atoms/BmButton.vue';
import BmModal from '@/components/common/designSystem/atoms/BmModal.vue';
import BmStateView from '@/components/common/designSystem/atoms/BmStateView.vue';
import NetworkBadge from '@/components/common/designSystem/atoms/NetworkBadge.vue';
import { useAppStore } from '@/stores/appStore';
import { apiRequest } from '@/services/api';
import { createLatestRequestGuard } from '@/utils/latestRequest';
import type {
  AiReplyAgentConfig,
  AiReplyDraftResult,
  InboxHandoffStatus,
  InboxThread,
  KnowledgeBaseEntry
} from '@/types/api';

const router = useRouter();
const store = useAppStore();
const inboxRequests = createLatestRequestGuard();
const errorMsg = ref('');
const actionNotice = ref('');

const statuses = [
  { id: 'ALL', label: 'All messages' },
  { id: 'UNREAD', label: 'Unread' },
  { id: 'PENDING', label: 'Pending' },
  { id: 'RESOLVED', label: 'Resolved' }
];

const handoffFilters = [
  { id: 'ALL', label: 'All queues' },
  { id: 'NEEDS_HUMAN', label: 'Needs human' },
  { id: 'HUMAN_ACTIVE', label: 'Human active' },
  { id: 'BOT_READY', label: 'AI ready' }
];

const channelList = [
  'instagram',
  'facebook',
  'threads',
  'tiktok',
  'youtube',
  'linkedin',
  'twitter',
  'bluesky'
];

const statusFilter = ref('ALL');
const handoffFilter = ref('ALL');
const networkFilter = ref('ALL');
const subtypeFilter = ref('ALL');
const loading = ref(true);
const sending = ref(false);
const draftingAi = ref(false);
const moderating = ref(false);
const threads = ref<InboxThread[]>([]);
const selectedId = ref<string | null>(null);
const reading = ref(false);
const listTitle = ref<HTMLElement | null>(null);
const threadTitle = ref<HTMLElement | null>(null);
const replyText = ref('');
const aiInstruction = ref('');
const lastDraft = ref<AiReplyDraftResult | null>(null);

// Knowledge Base & AI Agent modal state
const kbModalOpen = ref(false);
const kbTab = ref<'docs' | 'config'>('docs');
const kbLoading = ref(false);
const kbSaving = ref(false);
const kbNotice = ref('');
const kbEntries = ref<KnowledgeBaseEntry[]>([]);
const aiConfig = ref<AiReplyAgentConfig>({
  enabled: true,
  tone: 'Helpful, concise, and professional',
  language: 'auto',
  fallbackToHumanOnLowConfidence: true,
  handoffKeywords: ['refund', 'komplain', 'cancel order', 'manager', 'human'],
  systemNotes: 'Answer strictly using the provided knowledge base. Never invent facts.',
  signature: ''
});
const handoffKeywordsText = ref('refund, komplain, cancel order, manager, human');
const kbForm = ref({
  title: '',
  category: 'FAQ' as KnowledgeBaseEntry['category'],
  tagsText: '',
  content: '',
  filename: '',
  dataBase64: ''
});

const selectedThread = computed(
  () => threads.value.find((t) => t.id === selectedId.value) ?? threads.value[0] ?? null
);

function selectChannel(network: string, subtype: string): void {
  networkFilter.value = network;
  subtypeFilter.value = subtype;
}

function subtypeLabel(thr: InboxThread): string {
  if (thr.channelSubtype === 'messenger' || (thr.network === 'facebook' && thr.channelType === 'DM')) {
    return 'FB Messenger';
  }
  if (thr.channelSubtype === 'story_reply') return 'Story Reply';
  if (thr.channelSubtype === 'story_mention') return 'Story Mention';
  return thr.channelType;
}

function handoffButtonLabel(st?: InboxHandoffStatus): string {
  if (st === 'NEEDS_HUMAN') return 'Take over';
  if (st === 'HUMAN_ACTIVE') return 'Return to AI';
  return 'Flag human';
}

function confidenceTone(c: AiReplyDraftResult['confidence']): 'success' | 'warning' | 'danger' {
  if (c === 'high') return 'success';
  if (c === 'medium') return 'warning';
  return 'danger';
}

async function openThread(id: string): Promise<void> {
  selectedId.value = id;
  lastDraft.value = null;
  reading.value = true;
  if (window.matchMedia('(max-width: 960px)').matches) {
    await nextTick();
    threadTitle.value?.focus();
  }
}

async function backToThreads(): Promise<void> {
  reading.value = false;
  await nextTick();
  listTitle.value?.focus();
}

function statusTone(st: InboxThread['status']): 'warning' | 'accent' | 'success' {
  if (st === 'UNREAD') return 'warning';
  if (st === 'RESOLVED') return 'success';
  return 'accent';
}

async function loadThreads(): Promise<void> {
  const blogId = store.activeBlogId;
  const ticket = inboxRequests.begin(
    `${blogId}|${statusFilter.value}|${networkFilter.value}|${subtypeFilter.value}|${handoffFilter.value}`
  );
  if (ticket.scopeChanged) {
    threads.value = [];
    selectedId.value = null;
    reading.value = false;
    lastDraft.value = null;
  }
  loading.value = true;
  errorMsg.value = '';
  try {
    const params = new URLSearchParams({
      blogId: String(blogId),
      status: statusFilter.value,
      network: networkFilter.value
    });
    if (subtypeFilter.value !== 'ALL') params.set('subtype', subtypeFilter.value);
    if (handoffFilter.value !== 'ALL') params.set('handoff', handoffFilter.value);

    const res = await apiRequest<{ data: InboxThread[] }>(`/api/v2/inbox/threads?${params.toString()}`);
    if (!ticket.accept()) return;
    threads.value = res.data;
    if (!threads.value.some((t) => t.id === selectedId.value)) {
      selectedId.value = threads.value[0]?.id ?? null;
      reading.value = false;
    }
    loading.value = false;
  } catch (err) {
    if (!ticket.isCurrent()) return;
    errorMsg.value = err instanceof Error ? err.message : 'Unable to load inbox conversations.';
    loading.value = false;
  }
}

async function loadKnowledge(): Promise<void> {
  if (!store.activeBlogId) return;
  kbLoading.value = true;
  try {
    const res = await apiRequest<{ data: KnowledgeBaseEntry[]; config: AiReplyAgentConfig }>(
      `/api/v2/inbox/knowledge?blogId=${store.activeBlogId}`
    );
    kbEntries.value = res.data || [];
    if (res.config) {
      aiConfig.value = res.config;
      handoffKeywordsText.value = (res.config.handoffKeywords || []).join(', ');
    }
  } catch {
    // Non-blocking background count load
  } finally {
    kbLoading.value = false;
  }
}

async function openKnowledgeModal(): Promise<void> {
  kbNotice.value = '';
  kbModalOpen.value = true;
  await loadKnowledge();
}

function onKbFileSelected(e: Event): void {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) {
    kbForm.value.filename = '';
    kbForm.value.dataBase64 = '';
    return;
  }
  kbForm.value.filename = file.name;
  if (!kbForm.value.title.trim()) {
    kbForm.value.title = file.name.replace(/\.[^.]+$/, '');
  }
  if (file.name.toLowerCase().endsWith('.pdf')) {
    kbForm.value.category = 'PDF';
  }
  const reader = new FileReader();
  reader.onload = () => {
    kbForm.value.dataBase64 = String(reader.result || '');
  };
  reader.readAsDataURL(file);
}

async function createKnowledgeDoc(): Promise<void> {
  kbSaving.value = true;
  kbNotice.value = '';
  errorMsg.value = '';
  try {
    const res = await apiRequest<{ data: KnowledgeBaseEntry; extractionNote?: string }>(
      '/api/v2/inbox/knowledge',
      {
        method: 'POST',
        body: JSON.stringify({
          blogId: store.activeBlogId,
          title: kbForm.value.title,
          category: kbForm.value.category,
          tags: kbForm.value.tagsText.split(',').map((t) => t.trim()).filter(Boolean),
          content: kbForm.value.content,
          filename: kbForm.value.filename || undefined,
          dataBase64: kbForm.value.dataBase64 || undefined
        })
      }
    );
    kbForm.value = { title: '', category: 'FAQ', tagsText: '', content: '', filename: '', dataBase64: '' };
    kbNotice.value = res.extractionNote || `Saved "${res.data.title}" to Knowledge Base.`;
    await loadKnowledge();
  } catch (err) {
    kbNotice.value = err instanceof Error ? err.message : 'Unable to save knowledge document.';
  } finally {
    kbSaving.value = false;
  }
}

async function toggleKnowledgeDoc(doc: KnowledgeBaseEntry): Promise<void> {
  try {
    await apiRequest(`/api/v2/inbox/knowledge/${encodeURIComponent(doc.id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ enabled: !doc.enabled })
    });
    await loadKnowledge();
  } catch (err) {
    kbNotice.value = err instanceof Error ? err.message : 'Unable to update knowledge document.';
  }
}

async function deleteKnowledgeDoc(doc: KnowledgeBaseEntry): Promise<void> {
  try {
    await apiRequest(`/api/v2/inbox/knowledge/${encodeURIComponent(doc.id)}`, {
      method: 'DELETE'
    });
    await loadKnowledge();
  } catch (err) {
    kbNotice.value = err instanceof Error ? err.message : 'Unable to delete knowledge document.';
  }
}

async function saveAiConfig(): Promise<void> {
  kbSaving.value = true;
  kbNotice.value = '';
  try {
    const res = await apiRequest<{ data: AiReplyAgentConfig }>('/api/v2/inbox/ai-config', {
      method: 'PUT',
      body: JSON.stringify({
        blogId: store.activeBlogId,
        config: {
          ...aiConfig.value,
          handoffKeywords: handoffKeywordsText.value
            .split(',')
            .map((k) => k.trim().toLowerCase())
            .filter(Boolean)
        }
      })
    });
    aiConfig.value = res.data;
    handoffKeywordsText.value = (res.data.handoffKeywords || []).join(', ');
    kbNotice.value = 'AI Reply Agent settings saved.';
  } catch (err) {
    kbNotice.value = err instanceof Error ? err.message : 'Unable to save AI settings.';
  } finally {
    kbSaving.value = false;
  }
}

async function draftAiReply(): Promise<void> {
  if (!selectedThread.value) return;
  draftingAi.value = true;
  errorMsg.value = '';
  try {
    const res = await apiRequest<{ data: AiReplyDraftResult }>(
      `/api/v2/inbox/threads/${encodeURIComponent(selectedThread.value.id)}/draft-ai`,
      {
        method: 'POST',
        timeoutMs: 60_000,
        body: JSON.stringify({
          instruction: aiInstruction.value.trim() || undefined,
          autoFlagHandoff: false
        })
      }
    );
    lastDraft.value = res.data;
    replyText.value = res.data.draftText;
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : 'Unable to draft AI reply.';
  } finally {
    draftingAi.value = false;
  }
}

async function setHandoff(
  thr: InboxThread,
  handoffStatus: InboxHandoffStatus,
  reason?: string
): Promise<void> {
  errorMsg.value = '';
  try {
    await apiRequest(`/api/v2/inbox/threads/${encodeURIComponent(thr.id)}/handoff`, {
      method: 'PATCH',
      body: JSON.stringify({ handoffStatus, reason })
    });
    actionNotice.value = `Thread handoff updated to ${handoffStatus}.`;
    await loadThreads();
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : 'Unable to update handoff state.';
  }
}

async function cycleHandoff(thr: InboxThread): Promise<void> {
  if (thr.handoffStatus === 'NEEDS_HUMAN') {
    await setHandoff(thr, 'HUMAN_ACTIVE');
  } else if (thr.handoffStatus === 'HUMAN_ACTIVE') {
    await setHandoff(thr, 'BOT_READY');
  } else {
    await setHandoff(thr, 'NEEDS_HUMAN');
  }
}

async function hideSelectedComment(thr: InboxThread): Promise<void> {
  moderating.value = true;
  errorMsg.value = '';
  actionNotice.value = '';
  try {
    const res = await apiRequest<{ ok: boolean; detail: string }>(
      `/api/v2/inbox/threads/${encodeURIComponent(thr.id)}/hide-comment`,
      { method: 'POST', body: JSON.stringify({}) }
    );
    actionNotice.value = res.detail;
    if (res.ok) await loadThreads();
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : 'Unable to hide comment.';
  } finally {
    moderating.value = false;
  }
}

async function likeSelectedComment(thr: InboxThread): Promise<void> {
  moderating.value = true;
  errorMsg.value = '';
  actionNotice.value = '';
  try {
    const res = await apiRequest<{ ok: boolean; unsupported?: boolean; detail: string }>(
      `/api/v2/inbox/threads/${encodeURIComponent(thr.id)}/like-comment`,
      { method: 'POST', body: JSON.stringify({}) }
    );
    actionNotice.value = res.detail;
    if (res.ok) await loadThreads();
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : 'Unable to like comment.';
  } finally {
    moderating.value = false;
  }
}

async function sendReply(): Promise<void> {
  if (!selectedThread.value || !replyText.value.trim()) return;
  sending.value = true;
  errorMsg.value = '';
  try {
    await apiRequest(`/api/v2/inbox/threads/${selectedThread.value.id}/messages`, {
      method: 'POST',
      body: JSON.stringify({ text: replyText.value })
    });
    replyText.value = '';
    aiInstruction.value = '';
    lastDraft.value = null;
    await loadThreads();
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : 'Unable to send reply.';
  } finally {
    sending.value = false;
  }
}

async function toggleResolved(thr: InboxThread): Promise<void> {
  errorMsg.value = '';
  try {
    const nextStatus = thr.status === 'RESOLVED' ? 'PENDING' : 'RESOLVED';
    await apiRequest(`/api/v2/inbox/threads/${thr.id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status: nextStatus })
    });
    await loadThreads();
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : 'Unable to update conversation status.';
  }
}

watch(
  () => [
    store.activeBlogId,
    statusFilter.value,
    networkFilter.value,
    subtypeFilter.value,
    handoffFilter.value
  ],
  loadThreads
);
watch(() => store.activeBlogId, loadKnowledge);
onMounted(() => {
  void loadThreads();
  void loadKnowledge();
});
</script>

<style scoped>
.bm-inbox-head {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: flex-start;
  gap: 0.75rem;
}

.bm-inbox-head__actions {
  display: inline-flex;
  align-items: center;
  gap: 0.5rem;
}

.bm-page-sub {
  color: var(--bm-text-muted);
}

.bm-inline-alert,
.bm-inline-notice {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding: 0.72rem 0.95rem;
  border-radius: var(--bm-radius-md);
  font-size: 0.85rem;
  font-weight: 500;
}

.bm-inline-alert {
  background: var(--bm-danger-bg);
  color: var(--bm-danger-text);
  border: 1px solid var(--bm-danger-border);
}

.bm-inline-notice {
  background: var(--bm-subtle);
  color: var(--bm-text);
  border: 1px solid var(--bm-divider);
}

.bm-inline-alert__close {
  border: 0;
  background: transparent;
  color: inherit;
  cursor: pointer;
  padding: 0.15rem 0.35rem;
}

.bm-inbox-grid {
  display: grid;
  grid-template-columns: 192px minmax(240px, 0.78fr) minmax(0, 1.45fr);
  gap: 14px;
  min-height: 540px;
}

.bm-inbox-filters,
.bm-inbox-list,
.bm-inbox-detail {
  min-width: 0;
  padding: clamp(14px, 1.55vw, 24px);
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
}

.bm-inbox-filters h2 {
  font-family: var(--font-data);
  font-size: 0.75rem;
  text-transform: uppercase;
  color: var(--bm-text-muted);
}

.bm-filter-list {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
}

.bm-filter-btn {
  min-height: 38px;
  padding: 0 0.7rem;
  border-radius: var(--radius-inputs);
  border: 1px solid transparent;
  background: transparent;
  color: var(--bm-text);
  display: flex;
  align-items: center;
  gap: 0.5rem;
  text-align: left;
  font-size: 13.5px;
  font-weight: 500;
  text-transform: capitalize;
  cursor: pointer;
}

.bm-filter-btn:hover {
  background: var(--bm-subtle);
}

.bm-filter-btn--active {
  background: var(--bm-surface);
  border-color: var(--bm-divider);
}

.bm-inbox-list__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.bm-inbox-list__head h2,
.bm-detail-head h2 {
  font-size: clamp(1.4rem, 2.3vw, 2rem);
  font-weight: 300;
  letter-spacing: -0.025em;
  overflow-wrap: anywhere;
}

.bm-inbox-list__head span {
  color: var(--bm-text-muted);
  font-family: var(--font-data);
  font-size: 12px;
}

.bm-thread-items {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.bm-thread-row {
  width: 100%;
  padding: 0.75rem;
  border-radius: var(--radius-inputs);
  border: 1px solid var(--bm-divider);
  background: var(--bm-subtle);
  color: var(--bm-text);
  text-align: left;
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  cursor: pointer;
}

.bm-thread-row:hover,
.bm-thread-row--active {
  background: var(--bm-surface);
}

.bm-thread-row--active {
  border-color: var(--bm-control-border);
}

.bm-thread-row__top {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 0.5rem;
}

.bm-thread-row__author {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.375rem;
}

.bm-thread-row__handle {
  font-size: 0.75rem;
  color: var(--bm-text-muted);
  overflow-wrap: anywhere;
}

.bm-thread-row__tags,
.bm-detail-badges,
.bm-detail-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.35rem;
  margin-top: 0.2rem;
}

.bm-thread-row__snippet {
  font-size: 0.875rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bm-detail-head {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: flex-start;
  gap: 0.75rem;
  padding-bottom: 0.75rem;
  border-bottom: 1px solid var(--bm-divider);
}

.bm-detail-meta {
  font-size: 0.82rem;
  color: var(--bm-text-muted);
  overflow-wrap: anywhere;
}

.bm-messages {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  padding: 0.5rem 0;
}

.bm-msg {
  padding: 0.75rem 1rem;
  border-radius: var(--radius-inputs);
  border: 1px solid var(--bm-divider);
  max-width: 85%;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}

.bm-msg--contact {
  align-self: flex-start;
  background: var(--bm-subtle);
}

.bm-msg--operator {
  align-self: flex-end;
  background: color-mix(in srgb, var(--bm-accent) 12%, var(--bm-elevated));
  color: var(--bm-accent-soft-text);
}

.bm-msg__head {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 4px 12px;
  font-size: 0.75rem;
  margin-bottom: 0.25rem;
}

.bm-msg__head time {
  color: var(--bm-text-muted);
  font-family: var(--font-data);
  font-size: 11px;
}

.bm-ai-draft-box {
  padding: 0.7rem 0.85rem;
  border-radius: var(--radius-inputs);
  border: 1px solid var(--bm-divider);
  background: var(--bm-subtle);
  display: flex;
  flex-direction: column;
  gap: 0.45rem;
}

.bm-ai-draft-box__top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
}

.bm-ai-draft-box__meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.45rem;
  font-size: 0.82rem;
}

.bm-ai-handoff-warn {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  padding: 0.45rem 0.6rem;
  border-radius: var(--radius-inputs);
  background: var(--bm-surface);
  border: 1px solid var(--bm-divider);
  font-size: 0.8rem;
}

.bm-citation-list {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
}

.bm-citation-chip {
  font-family: var(--font-data);
  font-size: 0.72rem;
  padding: 0.16rem 0.48rem;
  border-radius: 999px;
  background: var(--bm-surface);
  border: 1px solid var(--bm-divider);
  color: var(--bm-text);
}

.bm-reply-form {
  border-top: 1px solid var(--bm-divider);
  padding-top: 0.875rem;
  display: flex;
  flex-direction: column;
  gap: 0.55rem;
}

.bm-reply-head {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: baseline;
  gap: 0.5rem;
}

.bm-ai-hint {
  font-size: 0.84rem;
}

.bm-reply-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 0.5rem;
}

.bm-kb-tabs {
  display: flex;
  gap: 0.4rem;
  margin-bottom: 0.75rem;
  border-bottom: 1px solid var(--bm-divider);
  padding-bottom: 0.5rem;
}

.bm-kb-stack,
.bm-kb-form,
.bm-kb-list {
  display: flex;
  flex-direction: column;
  gap: 0.65rem;
}

.bm-kb-two {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.65rem;
}

.bm-kb-item {
  padding: 0.7rem 0.85rem;
  border-radius: var(--radius-inputs);
  border: 1px solid var(--bm-divider);
  background: var(--bm-subtle);
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
}

.bm-kb-item__head {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: flex-start;
  gap: 0.5rem;
}

.bm-kb-item__body {
  font-size: 0.82rem;
  color: var(--bm-text-muted);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.bm-check-row {
  display: flex;
  align-items: flex-start;
  gap: 0.5rem;
  font-size: 0.85rem;
  color: var(--bm-text);
  cursor: pointer;
}

.bm-inbox-grid .bm-inbox-back {
  display: none;
}

@media (max-width: 960px) {
  .bm-inbox-grid {
    grid-template-columns: minmax(0, 1fr);
    min-height: 0;
  }

  .bm-inbox-grid:not(.bm-inbox-grid--reading) .bm-inbox-detail,
  .bm-inbox-grid--reading :is(.bm-inbox-filters, .bm-inbox-list) {
    display: none;
  }

  .bm-inbox-grid .bm-inbox-back {
    display: inline-flex;
    align-self: flex-start;
  }

  .bm-filter-list {
    flex-direction: row;
    flex-wrap: wrap;
  }

  .bm-msg {
    max-width: 100%;
  }

  .bm-kb-two {
    grid-template-columns: 1fr;
  }
}
</style>
