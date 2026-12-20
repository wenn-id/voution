import { randomToken } from '../security/crypto.js';
import { contactTransition, stepKey } from '../flowSteps.js';
import { fetchJsonWithTimeout, fetchWithTimeout } from '../security/authGuard.js';
import {
  ensureFreshOAuthCredential,
  metaGraphUrl,
  resolveInstagramGraphContext
} from './socialTransport.js';
import type {
  AutomationFlow,
  EdgeEnv,
  FlowContactStateRow,
  FlowDelayPreset,
  FlowDeliveryStepKind,
  FlowDmButton,
  FlowKeywordMatchMode,
  FlowPostScope,
  FlowQuickReplyButton,
  FlowTriggerType,
  NetworkKey,
  PlatformRepository,
  StructuredFlowDmPayload
} from '../types.js';

export const DEFAULT_FOLLOW_PROMPT_TEXT =
  'Thanks for reaching out! Please follow our account first, then reply DONE to receive your link.';

export const DEFAULT_FOLLOW_VERIFY_PROMPT_TEXT =
  'Thanks for reaching out! Tap the button below so we can verify your follow status and send your link.';

export const DEFAULT_OPENING_DM_TEXT =
  'Hey! Tap the button below and I will send your link right away.';

export const DEFAULT_OPENING_BUTTON_TEXT = 'Send me the link';

export const FLOW_POSTBACK_PREFIX = 'voution_flow:';

export const CTA_CARD_TEXT_LIMITS: Record<AutomationFlow['network'], number> = {
  instagram: 160,
  facebook: 640,
  tiktok: 0
};

export const FLOW_DELAY_RANGES: Record<
  FlowDelayPreset,
  { label: string; minSec: number; maxSec: number }
> = {
  instant: { label: 'Instant (0s)', minSec: 0, maxSec: 0 },
  casual: { label: 'Casual (15-45s)', minSec: 15, maxSec: 45 },
  human: { label: 'Natural human (1-3m)', minSec: 60, maxSec: 180 },
  relaxed: { label: 'Relaxed batch (5-10m)', minSec: 300, maxSec: 600 }
};

export interface DecodedFlowDmPayload {
  structured: boolean;
  text: string;
  buttons: FlowDmButton[];
  quickReplies: FlowQuickReplyButton[];
  displayText: string;
  cardTruncatedRisk?: boolean;
}

export function buildStructuredFlowDmPayload(input: {
  text: string;
  buttons?: FlowDmButton[];
  quickReplies?: FlowQuickReplyButton[];
}): StructuredFlowDmPayload | null {
  const cleanText = String(input.text || '').trim();
  const buttons = (input.buttons ?? [])
    .filter((b) => b && typeof b.title === 'string' && b.title.trim() && typeof b.url === 'string' && b.url.trim())
    .slice(0, 3)
    .map((b) => ({ title: b.title.trim().slice(0, 20), url: b.url.trim() }));
  const quickReplies = (input.quickReplies ?? [])
    .filter((q) => q && typeof q.title === 'string' && q.title.trim() && typeof q.payload === 'string' && q.payload.trim())
    .slice(0, 5)
    .map((q) => ({ title: q.title.trim().slice(0, 20), payload: q.payload.trim().slice(0, 256) }));

  if (buttons.length === 0 && quickReplies.length === 0) {
    return null;
  }
  return {
    __voutionDm: 1,
    text: cleanText,
    ...(buttons.length > 0 ? { buttons } : {}),
    ...(quickReplies.length > 0 ? { quickReplies } : {})
  };
}

export function formatFlowDmFallbackText(
  payload: Pick<StructuredFlowDmPayload, 'text' | 'buttons' | 'quickReplies'>,
  stepKind?: FlowDeliveryStepKind | null
): string {
  const base = String(payload.text || '').trim();
  const buttons = Array.isArray(payload.buttons) ? payload.buttons : [];
  if (buttons.length > 0) {
    const lines = [base].filter(Boolean);
    for (const btn of buttons) {
      lines.push(`[${btn.title}] ${btn.url}`);
    }
    return lines.join('\n');
  }
  const quickReplies = Array.isArray(payload.quickReplies) ? payload.quickReplies : [];
  const instance = parseFlowPostbackPayload(quickReplies[0]?.payload)?.instance;
  const suffix = instance ? ' ' + instance : '';
  if (quickReplies.length > 0) {
    if (stepKind === 'opening') {
      return `${base}\n\nReply SEND${suffix} to receive your link.`.trim();
    }
    if (stepKind === 'follow_verify') {
      return `${base}\n\nReply VERIFY${suffix} so we can check your follow status and send your link.`.trim();
    }
    if (stepKind === 'follow_gate') {
      return `${base}\n\nReply DONE${suffix} once you have followed.`.trim();
    }
    return `${base}\n\nReply SEND to continue.`.trim();
  }
  return base;
}

export function encodeFlowDmPayload(input: {
  text: string;
  buttons?: FlowDmButton[];
  quickReplies?: FlowQuickReplyButton[];
}): string {
  const structured = buildStructuredFlowDmPayload(input);
  if (!structured) return String(input.text || '').trim();
  return JSON.stringify(structured);
}

export function decodeFlowDmPayload(
  raw: string,
  explicitStructured?: StructuredFlowDmPayload | null,
  stepKind?: FlowDeliveryStepKind | null
): DecodedFlowDmPayload {
  if (explicitStructured && explicitStructured.__voutionDm === 1 && typeof explicitStructured.text === 'string') {
    const buttons: FlowDmButton[] = Array.isArray(explicitStructured.buttons)
      ? explicitStructured.buttons
          .filter((b) => b && typeof b.title === 'string' && typeof b.url === 'string' && b.title.trim() && b.url.trim())
          .slice(0, 3)
          .map((b) => ({ title: b.title.trim().slice(0, 20), url: b.url.trim() }))
      : [];
    const quickReplies: FlowQuickReplyButton[] = Array.isArray(explicitStructured.quickReplies)
      ? explicitStructured.quickReplies
          .filter((q) => q && typeof q.title === 'string' && typeof q.payload === 'string' && q.title.trim() && q.payload.trim())
          .slice(0, 5)
          .map((q) => ({ title: q.title.trim().slice(0, 20), payload: q.payload.trim() }))
      : [];
    const text = explicitStructured.text.trim();
    return {
      structured: buttons.length > 0 || quickReplies.length > 0,
      text,
      buttons,
      quickReplies,
      displayText: formatFlowDmFallbackText({ text, buttons, quickReplies }, stepKind)
    };
  }
  const trimmed = String(raw || '').trim();
  if (trimmed.startsWith('{"__voutionDm":1')) {
    try {
      const parsed = JSON.parse(trimmed) as Partial<StructuredFlowDmPayload>;
      if (parsed && parsed.__voutionDm === 1 && typeof parsed.text === 'string') {
        const buttons: FlowDmButton[] = Array.isArray(parsed.buttons)
          ? parsed.buttons
              .filter((b) => b && typeof b.title === 'string' && typeof b.url === 'string' && b.title.trim() && b.url.trim())
              .slice(0, 3)
              .map((b) => ({ title: b.title.trim().slice(0, 20), url: b.url.trim() }))
          : [];
        const quickReplies: FlowQuickReplyButton[] = Array.isArray(parsed.quickReplies)
          ? parsed.quickReplies
              .filter((q) => q && typeof q.title === 'string' && typeof q.payload === 'string' && q.title.trim() && q.payload.trim())
              .slice(0, 5)
              .map((q) => ({ title: q.title.trim().slice(0, 20), payload: q.payload.trim() }))
          : [];
        const text = parsed.text.trim();
        return {
          structured: buttons.length > 0 || quickReplies.length > 0,
          text,
          buttons,
          quickReplies,
          displayText: formatFlowDmFallbackText({ text, buttons, quickReplies }, stepKind)
        };
      }
    } catch {
      // Fall through to plain-text handling
    }
  }
  return {
    structured: false,
    text: trimmed,
    buttons: [],
    quickReplies: [],
    displayText: trimmed
  };
}

export function computeFlowOfferRevision(flow: AutomationFlow): string {
  const canonical = JSON.stringify({
    network: flow.network,
    triggerType: normalizeFlowTriggerType(flow.triggerType),
    postScope: normalizeFlowPostScope(flow.postScope),
    targetPostIds: [...(flow.targetPostIds ?? [])].sort(),
    dmText: flow.dmText ?? '',
    followUpText: flow.followUpText ?? '',
    dmButtons: Array.isArray(flow.dmButtons) ? flow.dmButtons : null,
    buttonUrl: flow.buttonUrl ?? '',
    requireFollow: Boolean(flow.requireFollow),
    openingDmEnabled: Boolean(flow.openingDmEnabled)
  });
  let h1 = 2166136261;
  let h2 = 33554467;
  for (let i = 0; i < canonical.length; i += 1) {
    const ch = canonical.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 16777619);
    h2 ^= ch + i;
    h2 = Math.imul(h2, 2654435761);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`.slice(0, 12);
}

export function buildFlowPostbackPayload(
  flowId: string,
  action: 'unlock' | 'check_follow',
  flowRevision?: string
): string {
  return flowRevision
    ? `${FLOW_POSTBACK_PREFIX}${flowId}:${action}:${flowRevision}`
    : `${FLOW_POSTBACK_PREFIX}${flowId}:${action}`;
}

export function parseFlowPostbackPayload(
  raw: string | null | undefined
): { flowId: string; action: 'unlock' | 'check_follow'; revision: string | null; instance: string | null } | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const match = /^voution_flow:([A-Za-z0-9_-]{3,80}):(unlock|check_follow)(?::([a-f0-9]{6,24})(?::([a-f0-9]{12}))?)?$/.exec(trimmed);
  if (!match) return null;
  return {
    flowId: match[1],
    action: match[2] as 'unlock' | 'check_follow',
    revision: match[3] || null,
    instance: match[4] || null
  };
}

export function normalizeFlowTriggerType(raw: unknown): FlowTriggerType {
  if (
    raw === 'comment' ||
    raw === 'dm_keyword' ||
    raw === 'story_reply' ||
    raw === 'story_mention' ||
    raw === 'spam_guard'
  ) {
    return raw;
  }
  return 'comment';
}

export function normalizeFlowDelayPreset(raw: unknown): FlowDelayPreset {
  if (raw === 'instant' || raw === 'casual' || raw === 'human' || raw === 'relaxed') {
    return raw;
  }
  return 'instant';
}

export function normalizeFlowKeywordMatchMode(raw: unknown): FlowKeywordMatchMode {
  if (raw === 'contains' || raw === 'word' || raw === 'exact') {
    return raw;
  }
  return 'contains';
}

export function normalizeFlowPostScope(raw: unknown): FlowPostScope {
  return raw === 'specific' ? 'specific' : 'any';
}

/**
 * Deterministic jitter within the chosen natural delay window when a seed string is given,
 * keeping retries reproducible and avoiding robotic burst patterns.
 */
export function computeFlowDelaySeconds(
  preset: FlowDelayPreset | undefined,
  seed?: string
): number {
  const key = normalizeFlowDelayPreset(preset);
  const range = FLOW_DELAY_RANGES[key];
  if (range.maxSec <= range.minSec) return range.minSec;
  const span = range.maxSec - range.minSec + 1;
  if (seed) {
    let h = 2166136261;
    for (let i = 0; i < seed.length; i += 1) {
      h ^= seed.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return range.minSec + (Math.abs(h) % span);
  }
  return range.minSec + Math.floor(Math.random() * span);
}

export interface InboundFlowMatchInput {
  flows: AutomationFlow[];
  blogId: number;
  network: NetworkKey;
  eventKind: 'comment' | 'dm_keyword' | 'story_reply' | 'story_mention';
  text: string;
  postId?: string | null;
  senderId?: string | null;
  postbackPayload?: string | null;
  isFollower?: boolean | null;
  contactStates?: FlowContactStateRow[];
  activeDedupeFlowIds?: Iterable<string>;
  nowMs?: number;
  seed?: string;
}

export interface MatchedAutomationFlow {
  id: string;
  name: string;
  triggerType: FlowTriggerType;
  /** Always human-readable text for rollback safety in pending_flow_deliveries.dm_payload. */
  dmPayload: string;
  /** Structured Meta template / quick-reply instructions stored separately in flow_delivery_extensions. */
  structuredPayload: StructuredFlowDmPayload | null;
  stepKind: FlowDeliveryStepKind;
  flowRevision: string;
  delaySeconds: number;
  gatedByFollow: boolean;
  openingStep: boolean;
  autoLikeComment: boolean;
  publicReplyText: string | null;
  matchedKeyword: string | null;
  dedupeKey: string | null;
  cooldownMinutes: number;
  postId: string | null;
}

export interface MatchedSpamFlow {
  id: string;
  name: string;
  matchedKeyword: string;
}

export interface SkippedAutomationFlow {
  id: string;
  name: string;
  reason: string;
}

const FOLLOW_UNLOCK_WORDS = new Set([
  'done',
  'followed',
  'sudah',
  'udah',
  'ok',
  'ready',
  'verify',
  'verified',
  'check',
  'cek',
  'imfollowing'
]);

const OPENING_CONTINUE_WORDS = new Set([
  'send',
  'yes',
  'ok',
  'link',
  'lanjut',
  'kirim',
  'mau',
  'ready',
  'go'
]);

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeExactText(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^[\s"'`.,!?#@]+|[\s"'`.,!?]+$/g, '')
    .replace(/\s+/g, ' ');
}

function compactAckToken(raw: string): string {
  return raw.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
}

export function matchesAnyKeyword(
  haystack: string,
  keywords: string[] | undefined,
  mode: FlowKeywordMatchMode = 'contains'
): string | null {
  if (!Array.isArray(keywords) || keywords.length === 0) return null;
  const trimmedHaystack = String(haystack || '').trim();
  if (!trimmedHaystack) return null;

  if (mode === 'exact') {
    const normHaystack = normalizeExactText(trimmedHaystack);
    for (const raw of keywords) {
      const kw = String(raw || '').trim();
      if (!kw) continue;
      if (normHaystack === normalizeExactText(kw)) return kw;
    }
    return null;
  }

  if (mode === 'word') {
    for (const raw of keywords) {
      const kw = String(raw || '').trim();
      if (!kw) continue;
      const re = new RegExp(`(^|[^\\p{L}\\p{N}_])${escapeRegExp(kw)}($|[^\\p{L}\\p{N}_])`, 'iu');
      if (re.test(trimmedHaystack)) return kw;
    }
    return null;
  }

  const upper = trimmedHaystack.toUpperCase();
  for (const raw of keywords) {
    const kw = String(raw || '').trim();
    if (!kw) continue;
    if (upper.includes(kw.toUpperCase())) return kw;
  }
  return null;
}

function buildMainFlowDmContent(f: AutomationFlow): {
  dmPayload: string;
  structuredPayload: StructuredFlowDmPayload | null;
} {
  const baseText = [f.dmText?.trim(), f.followUpText?.trim()].filter(Boolean).join('\n\n');
  // Distinguish an explicit empty dmButtons array (user chose text-only DM) from undefined (legacy pre-PR flow).
  if (Array.isArray(f.dmButtons)) {
    const buttons = f.dmButtons.filter((b) => b && b.title?.trim() && b.url?.trim()).slice(0, 3);
    if (buttons.length === 0) {
      return { dmPayload: baseText || f.dmText || '', structuredPayload: null };
    }
    const textForCard = baseText || f.dmText || 'Here is your link:';
    const cardLimit = CTA_CARD_TEXT_LIMITS[f.network] ?? 0;
    const plainFallback = formatFlowDmFallbackText({ text: textForCard, buttons }, 'main');
    // Only send a Meta card template when the text fits within the network's card limit without truncation;
    // otherwise deliver the full untruncated text + labeled links so no instructions are silently dropped.
    if (cardLimit > 0 && textForCard.length <= cardLimit) {
      return {
        dmPayload: plainFallback,
        structuredPayload: buildStructuredFlowDmPayload({ text: textForCard, buttons })
      };
    }
    return {
      dmPayload: plainFallback,
      structuredPayload: null
    };
  }
  const legacyText = `${baseText} ${f.buttonUrl || ''}`.trim();
  return { dmPayload: legacyText, structuredPayload: null };
}

function buildFollowGateContent(
  f: AutomationFlow,
  flowRevision: string,
  followStatusUnknown: boolean
): {
  dmPayload: string;
  structuredPayload: StructuredFlowDmPayload | null;
  stepKind: 'follow_gate' | 'follow_verify';
} {
  const stepKind: 'follow_gate' | 'follow_verify' = followStatusUnknown ? 'follow_verify' : 'follow_gate';
  const instance = randomToken('', 6);
  const promptText = followStatusUnknown
    ? DEFAULT_FOLLOW_VERIFY_PROMPT_TEXT
    : (f.followPromptText?.trim() || DEFAULT_FOLLOW_PROMPT_TEXT)
        .replace(/reply DONE\b/gi, (word) => word + ' ' + instance);
  const usesInteractive =
    followStatusUnknown ||
    Boolean(f.openingDmEnabled) ||
    Boolean(Array.isArray(f.dmButtons) && f.dmButtons.length > 0);
  if (usesInteractive) {
    const quickReplies: FlowQuickReplyButton[] = [
      {
        title: followStatusUnknown ? 'Verify & get link' : "I'm following!",
        payload: buildFlowPostbackPayload(f.id, 'check_follow', flowRevision) + ':' + instance
      }
    ];
    return {
      dmPayload: formatFlowDmFallbackText({ text: promptText, quickReplies }, stepKind),
      structuredPayload: buildStructuredFlowDmPayload({ text: promptText, quickReplies }),
      stepKind
    };
  }
  return {
    dmPayload: promptText.includes(instance) ? promptText : promptText + '\n\nReply DONE ' + instance + ' once you have followed.',
    structuredPayload: null,
    stepKind
  };
}

function buildOpeningStepContent(
  f: AutomationFlow,
  flowRevision: string
): {
  dmPayload: string;
  structuredPayload: StructuredFlowDmPayload | null;
} {
  const text = f.openingDmText?.trim() || DEFAULT_OPENING_DM_TEXT;
  const quickReplies: FlowQuickReplyButton[] = [
    {
      title: f.openingButtonText?.trim() || DEFAULT_OPENING_BUTTON_TEXT,
      payload: buildFlowPostbackPayload(f.id, 'unlock', flowRevision) + ':' + randomToken('', 6)
    }
  ];
  return {
    dmPayload: formatFlowDmFallbackText({ text, quickReplies }, 'opening'),
    structuredPayload: buildStructuredFlowDmPayload({ text, quickReplies })
  };
}

// A reply may race the receipt transaction, or arrive after a worker crash.
// Only the exact random token on the dispatched prompt proves an uncertain send.
export async function recoverFlowPrompt(repo: PlatformRepository, input: InboundFlowMatchInput): Promise<void> {
  if (input.eventKind !== 'dm_keyword' || !input.senderId) return;
  const tap = parseFlowPostbackPayload(input.postbackPayload);
  const token = compactAckToken(input.text);
  const legacyAck = !input.postbackPayload && FOLLOW_UNLOCK_WORDS.has(token);
  if (!tap?.instance && !legacyAck && !/^(send|verify|done)[a-f0-9]{12}$/.test(token)) return;
  const now = input.nowMs ?? Date.now();
  const recent = await repo.listRecentContactDeliveries(
    input.blogId, input.network, input.senderId, new Date(now - 86400000).toISOString()
  );
  const seen = new Set<string>();
  for (const row of recent) {
    if (seen.has(row.flowId)) continue;
    seen.add(row.flowId);
    const flow = input.flows.find((f) => f.id === row.flowId && f.status === 'ACTIVE' &&
      f.blogId === input.blogId && f.network === input.network);
    if (!flow) continue;
    const revision = computeFlowOfferRevision(flow);
    if (legacyAck && row.status === 'SENT' && !row.flowRevision && !row.commentId &&
        flow.requireFollow && flow.triggerType === 'dm_keyword' &&
        row.dmPayload === (flow.followPromptText?.trim() || DEFAULT_FOLLOW_PROMPT_TEXT)) {
      // Only migrate a documented, delivered DM gate. Normal follower verification still runs.
      const transition = contactTransition({ ...row, stepKind: 'follow_gate', flowRevision: revision }, row.updatedAt);
      if (transition) await repo.upsertFlowContactState(transition.state, row.deliveryKey);
      continue;
    }
    if (row.flowRevision !== revision || row.stepKind === 'main') continue;
    const sentAt = row.status === 'SENT' ? row.updatedAt : new Date(now).toISOString();
    const transition = contactTransition(row, sentAt);
    if (!transition) continue;
    const matches = tap?.instance
      ? row.structuredPayload?.quickReplies?.some((q) => q.payload === input.postbackPayload)
      : !input.postbackPayload && !legacyAck && compactAckToken(transition.state.fallbackKeyword ?? '') === token;
    if (!matches) continue;
    if (row.status !== 'SENT') {
      await repo.recordFlowDeliverySent({
        deliveryKey: row.deliveryKey, transition, sentAt,
        deliveryDetail: 'Confirmed by recipient response to this prompt'
      });
    } else if (!transition.expectedKey) {
      await repo.upsertFlowContactState(transition.state, row.deliveryKey);
    }
    return;
  }
}

export function evaluateInboundFlows(input: InboundFlowMatchInput): {
  spamMatches: MatchedSpamFlow[];
  dmMatches: MatchedAutomationFlow[];
  skipped: SkippedAutomationFlow[];
} {
  const active = input.flows.filter(
    (f) => f.blogId === input.blogId && f.network === input.network && f.status === 'ACTIVE'
  );
  const skipped: SkippedAutomationFlow[] = [];
  const stateByFlow = new Map<string, FlowContactStateRow>(
    (input.contactStates ?? []).map((s) => [s.flowId, s])
  );
  const activeDedupeSet = new Set<string>(input.activeDedupeFlowIds ?? []);

  // 0. Handle explicit interactive Quick Reply / Postback button taps (2-step Opening DM & Follow Gate)
  const postback = parseFlowPostbackPayload(input.postbackPayload);
  if (!postback && input.postbackPayload?.trim().startsWith(FLOW_POSTBACK_PREFIX)) {
    return { spamMatches: [], dmMatches: [], skipped };
  }
  if (postback) {
    const targetFlow = active.find((f) => f.id === postback.flowId);
    if (!targetFlow) {
      return { spamMatches: [], dmMatches: [], skipped };
    }
    const currentRev = computeFlowOfferRevision(targetFlow);
    const pendingState = stateByFlow.get(targetFlow.id);
    const expectedStage =
      postback.action === 'unlock' ? 'awaiting_opening_reply' : 'awaiting_follow_confirm';

    if (!pendingState || pendingState.stage !== expectedStage) {
      skipped.push({
        id: targetFlow.id,
        name: targetFlow.name,
        reason: 'No matching pending interactive step for this contact'
      });
      return { spamMatches: [], dmMatches: [], skipped };
    }
    if (
      pendingState.flowRevision !== currentRev ||
      postback.revision !== currentRev ||
      // Legacy buttons carried only a revision. Never accept them for a coded prompt.
      !pendingState.fallbackKeyword ||
      (pendingState.fallbackKeyword.split(' ')[1] ?? null) !== postback.instance
    ) {
      skipped.push({
        id: targetFlow.id,
        name: targetFlow.name,
        reason: 'Flow offer changed since this button was sent; contact must re-trigger'
      });
      return { spamMatches: [], dmMatches: [], skipped };
    }

    const requireFollow = Boolean(targetFlow.requireFollow);
    if (requireFollow && input.isFollower !== true) {
      const followUnknown = input.isFollower !== false;
      const gate = buildFollowGateContent(targetFlow, currentRev, followUnknown);
      return {
        spamMatches: [],
        dmMatches: [
          {
            id: targetFlow.id,
            name: targetFlow.name,
            triggerType: normalizeFlowTriggerType(targetFlow.triggerType),
            dmPayload: gate.dmPayload,
            structuredPayload: gate.structuredPayload,
            stepKind: gate.stepKind,
            flowRevision: currentRev,
            delaySeconds: 0,
            gatedByFollow: true,
            openingStep: false,
            autoLikeComment: false,
            publicReplyText: null,
            matchedKeyword: postback.action,
            dedupeKey: stepKey(pendingState),
            cooldownMinutes: 0,
            postId: pendingState.postId
          }
        ],
        skipped
      };
    }

    const main = buildMainFlowDmContent(targetFlow);
    return {
      spamMatches: [],
      dmMatches: [
        {
          id: targetFlow.id,
          name: targetFlow.name,
          triggerType: normalizeFlowTriggerType(targetFlow.triggerType),
          dmPayload: main.dmPayload,
          structuredPayload: main.structuredPayload,
          stepKind: 'main',
          flowRevision: currentRev,
          delaySeconds: 0,
          gatedByFollow: false,
          openingStep: false,
          autoLikeComment: false,
          publicReplyText: null,
          matchedKeyword: postback.action,
          dedupeKey: stepKey(pendingState),
          cooldownMinutes: 0,
          postId: pendingState.postId
        }
      ],
      skipped
    };
  }

  const incomingPostId = typeof input.postId === 'string' ? input.postId.trim() : '';
  const targetsPost = (flow: AutomationFlow) =>
    normalizeFlowPostScope(flow.postScope) !== 'specific' ||
    (incomingPostId && flow.targetPostIds?.some((id) => id.trim() === incomingPostId));

  // 1. Check spam keyword auto-hide rules first on comments (suppresses DM replies on spam!)
  const spamMatches: MatchedSpamFlow[] = [];
  if (input.eventKind === 'comment') {
    for (const f of active) {
      const tType = normalizeFlowTriggerType(f.triggerType);
      const wantsHide = Boolean(f.autoHideSpam) || tType === 'spam_guard';
      if (!wantsHide || !targetsPost(f)) continue;
      const list = tType === 'spam_guard' ? f.keywords : f.spamKeywords;
      const hit = matchesAnyKeyword(input.text, list, 'contains');
      if (hit) {
        spamMatches.push({ id: f.id, name: f.name, matchedKeyword: hit });
      }
    }
  }
  if (spamMatches.length > 0) {
    return { spamMatches, dmMatches: [], skipped };
  }

  // 2. Resume pending contact states on text DM replies (quick-reply fallback & follow-gate DONE/VERIFY)
  const dmMatches: MatchedAutomationFlow[] = [];

  const normToken = compactAckToken(input.text);
  const senderId = typeof input.senderId === 'string' ? input.senderId.trim() : '';

  if (input.eventKind === 'dm_keyword' && stateByFlow.size > 0 && normToken) {
    for (const f of active) {
      const pendingState = stateByFlow.get(f.id);
      if (!pendingState) continue;
      const currentRev = computeFlowOfferRevision(f);
      if (pendingState.flowRevision !== currentRev) continue;

      const fallbackToken = pendingState.fallbackKeyword ? compactAckToken(pendingState.fallbackKeyword) : '';
      const coded = / [a-f0-9]{12}$/.test(pendingState.fallbackKeyword ?? '');
      if (coded && normToken !== fallbackToken) continue;
      const openingBtnToken = compactAckToken(f.openingButtonText || DEFAULT_OPENING_BUTTON_TEXT);

      const matchesOpeningReply =
        pendingState.stage === 'awaiting_opening_reply' &&
        (OPENING_CONTINUE_WORDS.has(normToken) ||
          (Boolean(fallbackToken) && normToken === fallbackToken) ||
          (Boolean(openingBtnToken) && normToken === openingBtnToken));

      const matchesFollowConfirm =
        pendingState.stage === 'awaiting_follow_confirm' &&
        (FOLLOW_UNLOCK_WORDS.has(normToken) ||
          (Boolean(fallbackToken) && normToken === fallbackToken));

      if (!matchesOpeningReply && !matchesFollowConfirm) continue;

      // Never interpret a shared reply as authorization for two offers.
      if (dmMatches.length) {
        dmMatches.length = 0;
        break;
      }
      const requireFollow = Boolean(f.requireFollow);
      if (requireFollow && input.isFollower !== true) {
        const followUnknown = input.isFollower !== false;
        const gate = buildFollowGateContent(f, currentRev, followUnknown);
        dmMatches.push({
          id: f.id,
          name: f.name,
          triggerType: normalizeFlowTriggerType(f.triggerType),
          dmPayload: gate.dmPayload,
          structuredPayload: gate.structuredPayload,
          stepKind: gate.stepKind,
          flowRevision: currentRev,
          delaySeconds: 0,
          gatedByFollow: true,
          openingStep: false,
          autoLikeComment: false,
          publicReplyText: null,
          matchedKeyword: matchesOpeningReply ? 'opening_text_continue' : 'follow_text_confirm',
          dedupeKey: stepKey(pendingState),
          cooldownMinutes: 0,
          postId: pendingState.postId
        });
      } else {
        const main = buildMainFlowDmContent(f);
        dmMatches.push({
          id: f.id,
          name: f.name,
          triggerType: normalizeFlowTriggerType(f.triggerType),
          dmPayload: main.dmPayload,
          structuredPayload: main.structuredPayload,
          stepKind: 'main',
          flowRevision: currentRev,
          delaySeconds: 0,
          gatedByFollow: false,
          openingStep: false,
          autoLikeComment: false,
          publicReplyText: null,
          matchedKeyword: matchesOpeningReply ? 'opening_text_continue' : 'follow_text_confirm',
          dedupeKey: stepKey(pendingState),
          cooldownMinutes: 0,
          postId: pendingState.postId
        });
      }
    }
  }

  const resumedId = dmMatches[0]?.id;

  // 3. Match fresh DM / Comment / Story reply / Story mention triggers
  for (const f of active) {
    if (f.id === resumedId) continue;
    const tType = normalizeFlowTriggerType(f.triggerType);
    if (tType === 'spam_guard') continue;
    if (tType !== input.eventKind) continue;

    // Specific Post / Reel targeting on comments
    if (input.eventKind === 'comment' && !targetsPost(f)) {
      skipped.push({
        id: f.id,
        name: f.name,
        reason: incomingPostId
          ? `Post ${incomingPostId} is not in this flow's selected posts`
          : 'Flow targets specific post(s), but incoming comment had no post ID'
      });
      continue;
    }

    // Exclude keywords check (never trigger if comment/DM contains excluded words)
    if (Array.isArray(f.excludeKeywords) && f.excludeKeywords.length > 0) {
      const excludedHit =
        matchesAnyKeyword(input.text, f.excludeKeywords, 'word') ||
        matchesAnyKeyword(input.text, f.excludeKeywords, 'contains');
      if (excludedHit) {
        skipped.push({
          id: f.id,
          name: f.name,
          reason: `Matched excluded keyword "${excludedHit}"`
        });
        continue;
      }
    }

    const matchMode = normalizeFlowKeywordMatchMode(f.keywordMatchMode);
    const matchedKeyword =
      f.commentTrigger === 'all'
        ? null
        : matchesAnyKeyword(input.text, f.keywords, matchMode);
    const triggerOk = f.commentTrigger === 'all' || Boolean(matchedKeyword);
    if (!triggerOk) {
      skipped.push({
        id: f.id,
        name: f.name,
        reason: `No trigger keyword matched (mode: ${matchMode})`
      });
      continue;
    }

    // Durable per-user-per-post deduplication / cooldown check (populated from flow_dedupe_records)
    const dedupeKey = senderId ? `${senderId}:${incomingPostId || 'global'}` : null;
    const cooldownMinutes =
      typeof f.cooldownMinutes === 'number' && Number.isFinite(f.cooldownMinutes)
        ? Math.max(0, Math.round(f.cooldownMinutes))
        : 0;
    const currentRev = computeFlowOfferRevision(f);
    const unfinished = stateByFlow.get(f.id);
    const restart = unfinished && unfinished.postId === (incomingPostId || null) &&
      unfinished.flowRevision !== currentRev;
    if (f.dedupePerUserPerPost && activeDedupeSet.has(f.id) && !restart) {
      skipped.push({
        id: f.id,
        name: f.name,
        reason:
          cooldownMinutes > 0
            ? `User is within ${cooldownMinutes}-minute cooldown window`
            : 'Already sent once to this user on this post (dedup active)'
      });
      continue;
    }

    const requireFollow = Boolean(f.requireFollow);
    const useOpeningStep = Boolean(f.openingDmEnabled);

    let dmPayload: string;
    let structuredPayload: StructuredFlowDmPayload | null = null;
    let stepKind: FlowDeliveryStepKind = 'main';
    let gatedByFollow = false;

    if (useOpeningStep) {
      const opening = buildOpeningStepContent(f, currentRev);
      dmPayload = opening.dmPayload;
      structuredPayload = opening.structuredPayload;
      stepKind = 'opening';
    } else if (requireFollow && input.isFollower !== true) {
      const followUnknown = input.isFollower !== false;
      const gate = buildFollowGateContent(f, currentRev, followUnknown);
      dmPayload = gate.dmPayload;
      structuredPayload = gate.structuredPayload;
      stepKind = gate.stepKind;
      gatedByFollow = true;
    } else {
      const main = buildMainFlowDmContent(f);
      dmPayload = main.dmPayload;
      structuredPayload = main.structuredPayload;
      stepKind = 'main';
    }

    const delaySeconds = computeFlowDelaySeconds(
      f.delayPreset,
      input.seed ? `${input.seed}:${f.id}` : undefined
    );

    const replies = Array.isArray(f.publicReplies)
      ? f.publicReplies.map((r) => String(r || '').trim()).filter(Boolean)
      : [];
    const pickIdx = replies.length > 0 ? Math.abs((f.executionsCount || 0) % replies.length) : 0;
    const publicReplyText =
      input.eventKind === 'comment' && Boolean(f.sendPublicReply) && replies.length > 0
        ? replies[pickIdx]
        : null;

    dmMatches.push({
      id: f.id,
      name: f.name,
      triggerType: tType,
      dmPayload,
      structuredPayload,
      stepKind,
      flowRevision: currentRev,
      delaySeconds,
      gatedByFollow,
      openingStep: useOpeningStep,
      autoLikeComment: input.eventKind === 'comment' && Boolean(f.autoLikeComment),
      publicReplyText,
      matchedKeyword,
      dedupeKey: f.dedupePerUserPerPost ? dedupeKey : null,
      cooldownMinutes,
      postId: incomingPostId || null
    });
  }

  return { spamMatches, dmMatches, skipped };
}

/**
 * Queries Instagram Graph API for the commenter/DM sender's live follower relationship
 * (`is_user_follow_business`). Returns true/false when Graph API reports the boolean,
 * or null when unavailable/unsupported (including credential-read errors) so the webhook
 * can still persist the inbound event and treat follow status as unknown.
 */
export async function checkInstagramFollowerStatus(params: {
  repo: PlatformRepository;
  env?: EdgeEnv;
  blogId: number;
  senderId: string;
}): Promise<boolean | null> {
  if (!params.senderId?.trim()) return null;
  try {
    const stored = await params.repo.getOAuthCredential(params.blogId, 'instagram');
    if (
      !stored?.accessToken ||
      stored.accessToken.startsWith('public:') ||
      stored.accessToken.startsWith('apikey:')
    ) {
      return null;
    }
    const cred = await ensureFreshOAuthCredential({ repo: params.repo, env: params.env, cred: stored });
    const { rawToken, graphBase } = resolveInstagramGraphContext(cred, params.env);
    const res = await fetchJsonWithTimeout<{ is_user_follow_business?: unknown }>(
      `${graphBase}/${encodeURIComponent(params.senderId.trim())}?fields=is_user_follow_business&access_token=${encodeURIComponent(rawToken)}`,
      undefined,
      4000
    );
    if (!res.ok) return null;
    const json = res.data ?? {};
    return typeof json.is_user_follow_business === 'boolean' ? json.is_user_follow_business : null;
  } catch {
    return null;
  }
}

export async function hideProviderComment(params: {
  repo: PlatformRepository;
  env?: EdgeEnv;
  blogId: number;
  network: NetworkKey;
  commentId: string;
}): Promise<{ ok: boolean; detail: string }> {
  const stored = await params.repo.getOAuthCredential(params.blogId, params.network);
  if (!stored?.accessToken || stored.accessToken.startsWith('public:') || stored.accessToken.startsWith('apikey:')) {
    return { ok: false, detail: `Missing write OAuth credential for ${params.network} comment hide` };
  }
  const cred = await ensureFreshOAuthCredential({ repo: params.repo, env: params.env, cred: stored });

  try {
    if (params.network === 'instagram') {
      const { rawToken, graphBase } = resolveInstagramGraphContext(cred, params.env);
      const res = await fetchWithTimeout(`${graphBase}/${encodeURIComponent(params.commentId)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hide: true, access_token: rawToken })
      });
      return res.ok
        ? { ok: true, detail: 'Comment hidden via Instagram Graph API' }
        : { ok: false, detail: `Instagram hide HTTP ${res.status}` };
    }
    if (params.network === 'facebook') {
      const res = await fetchWithTimeout(
        metaGraphUrl(encodeURIComponent(params.commentId), params.env),
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ is_hidden: true, access_token: cred.accessToken })
        }
      );
      return res.ok
        ? { ok: true, detail: 'Comment hidden via Facebook Graph API' }
        : { ok: false, detail: `Facebook hide HTTP ${res.status}` };
    }
    return { ok: false, detail: `Auto-hide comment is not exposed by ${params.network} API` };
  } catch (err) {
    return { ok: false, detail: err instanceof Error ? err.message : 'hide request failed' };
  }
}

export async function likeProviderComment(params: {
  repo: PlatformRepository;
  env?: EdgeEnv;
  blogId: number;
  network: NetworkKey;
  commentId: string;
}): Promise<{ ok: boolean; unsupported?: boolean; detail: string }> {
  if (params.network === 'tiktok') {
    return {
      ok: false,
      unsupported: true,
      detail: 'TikTok public API v2 does not expose third-party comment-like mutations'
    };
  }
  if (params.network !== 'facebook') {
    return {
      ok: false,
      unsupported: true,
      detail: `Auto-like comment is only exposed on Facebook Graph API (${params.network} unsupported)`
    };
  }
  const stored = await params.repo.getOAuthCredential(params.blogId, 'facebook');
  if (!stored?.accessToken || stored.accessToken.startsWith('public:') || stored.accessToken.startsWith('apikey:')) {
    return { ok: false, detail: 'Missing connected write Facebook OAuth credential for auto-like' };
  }
  const cred = await ensureFreshOAuthCredential({ repo: params.repo, env: params.env, cred: stored });
  try {
    const res = await fetchWithTimeout(
      metaGraphUrl(`${encodeURIComponent(params.commentId)}/likes`, params.env),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ access_token: cred.accessToken })
      }
    );
    return res.ok
      ? { ok: true, detail: 'Comment liked via Facebook Graph API' }
      : { ok: false, detail: `Facebook like HTTP ${res.status}` };
  } catch (err) {
    return { ok: false, detail: err instanceof Error ? err.message : 'like request failed' };
  }
}

export const PHASE3_FLOW_TEMPLATES = [
  {
    id: 'tpl-ig-comment-dm',
    name: 'IG Reel Comment-to-DM + CTA Card',
    description: 'Auto-DM an interactive link card with public comment reply rotation, whole-word keyword matching, and once-per-user dedup.',
    network: 'instagram' as const,
    triggerType: 'comment' as const,
    commentTrigger: 'withKeywords' as const,
    keywordMatchMode: 'word' as const,
    postScope: 'any' as const,
    keywords: ['GUIDE', 'LINK', 'MAU', 'INFO'],
    excludeKeywords: ['SCAM', 'SPAM'],
    publicReplies: ['Sent to your DM!', 'Check your inbox now!', 'Just sent you the link!'],
    sendPublicReply: true,
    dmText: 'Here is the resource you asked for! Tap the button below to open it directly.',
    dmButtons: [{ title: 'Open guide', url: '' }],
    buttonText: 'Open guide',
    requireFollow: false,
    dedupePerUserPerPost: true,
    cooldownMinutes: 0,
    delayPreset: 'casual' as const
  },
  {
    id: 'tpl-ig-two-step-follow-gate',
    name: '2-Step Opening DM + Follow Gate',
    description: 'ManyChat-style opt-in: send an opening DM button first, verify Instagram follower status live, then deliver the exclusive link.',
    network: 'instagram' as const,
    triggerType: 'comment' as const,
    commentTrigger: 'withKeywords' as const,
    keywordMatchMode: 'word' as const,
    postScope: 'any' as const,
    keywords: ['FREEBIE', 'EBOOK', 'TEMPLATE', 'MAU'],
    publicReplies: ['Sent! Check your DM to unlock it.', 'Just dropped a DM for you!'],
    sendPublicReply: true,
    openingDmEnabled: true,
    openingDmText: 'Hey! Tap the button below and I will send the exclusive link straight to your inbox.',
    openingButtonText: 'Send me the link',
    requireFollow: true,
    followPromptText: 'Quick check: please follow our account first, then tap "I\'m following!" to unlock your link.',
    dmText: 'Thanks for following! Here is your exclusive download:',
    dmButtons: [{ title: 'Download now', url: '' }],
    buttonText: 'Download now',
    dedupePerUserPerPost: true,
    cooldownMinutes: 0,
    delayPreset: 'casual' as const
  },
  {
    id: 'tpl-ig-story-reply',
    name: 'IG Story Reply & Mention Auto-DM',
    description: 'Auto-respond with a clickable promo button whenever someone replies to your Story with a keyword.',
    network: 'instagram' as const,
    triggerType: 'story_reply' as const,
    commentTrigger: 'withKeywords' as const,
    keywordMatchMode: 'word' as const,
    keywords: ['PROMO', 'DISKON', 'PRICE', 'HARGA'],
    publicReplies: [],
    dmText: 'Thanks for replying to our Story! Grab the promo details here:',
    dmButtons: [{ title: 'See promo', url: '' }],
    buttonText: 'See promo',
    dedupePerUserPerPost: true,
    cooldownMinutes: 60,
    delayPreset: 'casual' as const
  },
  {
    id: 'tpl-messenger-keyword',
    name: 'FB Messenger Keyword Auto-Reply',
    description: 'Instantly answer incoming Facebook Messenger DMs matching catalog or booking keywords with a CTA button.',
    network: 'facebook' as const,
    triggerType: 'dm_keyword' as const,
    commentTrigger: 'withKeywords' as const,
    keywordMatchMode: 'word' as const,
    keywords: ['CATALOG', 'KATALOG', 'BOOK', 'ORDER'],
    publicReplies: [],
    dmText: 'Thanks for messaging us! Browse our latest catalog here:',
    dmButtons: [{ title: 'View catalog', url: '' }],
    buttonText: 'View catalog',
    dedupePerUserPerPost: false,
    delayPreset: 'instant' as const
  },
  {
    id: 'tpl-spam-auto-hide',
    name: 'Spam Keyword Auto-Hide Guard',
    description: 'Automatically hide spam/gambling/scam comments on Instagram or Facebook before followers see them.',
    network: 'instagram' as const,
    triggerType: 'spam_guard' as const,
    commentTrigger: 'withKeywords' as const,
    keywordMatchMode: 'contains' as const,
    keywords: ['JUDOL', 'SLOT', 'GACOR', 'CRYPTO SIGNAL', 'WHATSAPP HACK'],
    publicReplies: [],
    dmText: 'Spam guard (auto-hide only, no DM sent)',
    buttonText: 'None',
    autoHideSpam: true,
    spamKeywords: ['JUDOL', 'SLOT', 'GACOR', 'CRYPTO SIGNAL', 'WHATSAPP HACK'],
    delayPreset: 'instant' as const
  }
];
