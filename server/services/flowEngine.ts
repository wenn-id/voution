import { fetchWithTimeout } from '../security/authGuard.js';
import {
  ensureFreshOAuthCredential,
  metaGraphUrl,
  resolveInstagramGraphContext
} from './socialTransport.js';
import type {
  AutomationFlow,
  EdgeEnv,
  FlowDelayPreset,
  FlowDmButton,
  FlowKeywordMatchMode,
  FlowPostScope,
  FlowTriggerType,
  NetworkKey,
  PlatformRepository
} from '../types.js';

export const DEFAULT_FOLLOW_PROMPT_TEXT =
  'Thanks for reaching out! Please follow our account first, then reply DONE to receive your link.';

export const DEFAULT_OPENING_DM_TEXT =
  'Hey! Tap the button below and I will send your link right away.';

export const DEFAULT_OPENING_BUTTON_TEXT = 'Send me the link';

export const FLOW_POSTBACK_PREFIX = 'voution_flow:';

export const FLOW_DELAY_RANGES: Record<
  FlowDelayPreset,
  { label: string; minSec: number; maxSec: number }
> = {
  instant: { label: 'Instant (0s)', minSec: 0, maxSec: 0 },
  casual: { label: 'Casual (15-45s)', minSec: 15, maxSec: 45 },
  human: { label: 'Natural human (1-3m)', minSec: 60, maxSec: 180 },
  relaxed: { label: 'Relaxed batch (5-10m)', minSec: 300, maxSec: 600 }
};

export interface FlowQuickReplyButton {
  title: string;
  payload: string;
}

export interface StructuredFlowDmPayload {
  __voutionDm: 1;
  text: string;
  buttons?: FlowDmButton[];
  quickReplies?: FlowQuickReplyButton[];
}

export interface DecodedFlowDmPayload {
  structured: boolean;
  text: string;
  buttons: FlowDmButton[];
  quickReplies: FlowQuickReplyButton[];
  displayText: string;
}

export function encodeFlowDmPayload(input: {
  text: string;
  buttons?: FlowDmButton[];
  quickReplies?: FlowQuickReplyButton[];
}): string {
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
    return cleanText;
  }
  const payload: StructuredFlowDmPayload = {
    __voutionDm: 1,
    text: cleanText,
    ...(buttons.length > 0 ? { buttons } : {}),
    ...(quickReplies.length > 0 ? { quickReplies } : {})
  };
  return JSON.stringify(payload);
}

export function decodeFlowDmPayload(raw: string): DecodedFlowDmPayload {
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
        const lines = [parsed.text.trim()].filter(Boolean);
        for (const btn of buttons) {
          lines.push(`[${btn.title}] ${btn.url}`);
        }
        if (quickReplies.length > 0) {
          lines.push(`Buttons: ${quickReplies.map((q) => `[${q.title}]`).join(' ')}`);
        }
        return {
          structured: true,
          text: parsed.text.trim(),
          buttons,
          quickReplies,
          displayText: lines.join('\n')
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

export function buildFlowPostbackPayload(flowId: string, action: 'unlock' | 'check_follow'): string {
  return `${FLOW_POSTBACK_PREFIX}${flowId}:${action}`;
}

export function parseFlowPostbackPayload(
  raw: string | null | undefined
): { flowId: string; action: 'unlock' | 'check_follow' } | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const match = /^voution_flow:([A-Za-z0-9_-]{3,80}):(unlock|check_follow)$/.exec(trimmed);
  if (!match) return null;
  return { flowId: match[1], action: match[2] as 'unlock' | 'check_follow' };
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
  nowMs?: number;
  seed?: string;
}

export interface MatchedAutomationFlow {
  id: string;
  name: string;
  triggerType: FlowTriggerType;
  dmPayload: string;
  delaySeconds: number;
  gatedByFollow: boolean;
  openingStep: boolean;
  autoLikeComment: boolean;
  publicReplyText: string | null;
  matchedKeyword: string | null;
  dedupeKey: string | null;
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

const FOLLOW_UNLOCK_WORDS = new Set(['done', 'followed', 'sudah', 'udah', 'ok', 'ready']);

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

function buildMainFlowDmPayload(f: AutomationFlow): string {
  const buttons = Array.isArray(f.dmButtons)
    ? f.dmButtons.filter((b) => b && b.title?.trim() && b.url?.trim()).slice(0, 3)
    : [];
  const baseText = [f.dmText?.trim(), f.followUpText?.trim()].filter(Boolean).join('\n\n');
  if (buttons.length > 0) {
    return encodeFlowDmPayload({
      text: baseText || f.dmText || 'Here is your link:',
      buttons
    });
  }
  return `${f.dmText} ${f.buttonUrl}`.trim();
}

function buildFollowGateDmPayload(f: AutomationFlow): string {
  const promptText = f.followPromptText?.trim() || DEFAULT_FOLLOW_PROMPT_TEXT;
  const usesInteractive = Boolean(f.openingDmEnabled) || Boolean(f.dmButtons && f.dmButtons.length > 0);
  if (usesInteractive) {
    return encodeFlowDmPayload({
      text: promptText,
      quickReplies: [
        {
          title: "I'm following!",
          payload: buildFlowPostbackPayload(f.id, 'check_follow')
        }
      ]
    });
  }
  return promptText;
}

export function evaluateInboundFlows(input: InboundFlowMatchInput): {
  spamMatches: MatchedSpamFlow[];
  dmMatches: MatchedAutomationFlow[];
  skipped: SkippedAutomationFlow[];
} {
  const nowMs = input.nowMs ?? Date.now();
  const active = input.flows.filter(
    (f) => f.blogId === input.blogId && f.network === input.network && f.status === 'ACTIVE'
  );
  const skipped: SkippedAutomationFlow[] = [];

  // 0. Handle explicit interactive Quick Reply / Postback button taps (2-step Opening DM & Follow Gate)
  const postback = parseFlowPostbackPayload(input.postbackPayload);
  if (postback) {
    const targetFlow = active.find((f) => f.id === postback.flowId);
    if (!targetFlow) {
      return { spamMatches: [], dmMatches: [], skipped };
    }
    const requireFollow = Boolean(targetFlow.requireFollow);
    const followerVerified = input.isFollower === true;
    const gatedByFollow = requireFollow && !followerVerified;
    const dmPayload = gatedByFollow
      ? buildFollowGateDmPayload(targetFlow)
      : buildMainFlowDmPayload(targetFlow);
    return {
      spamMatches: [],
      dmMatches: [
        {
          id: targetFlow.id,
          name: targetFlow.name,
          triggerType: normalizeFlowTriggerType(targetFlow.triggerType),
          dmPayload,
          delaySeconds: 0,
          gatedByFollow,
          openingStep: false,
          autoLikeComment: false,
          publicReplyText: null,
          matchedKeyword: postback.action,
          dedupeKey: null
        }
      ],
      skipped
    };
  }

  // 1. Check spam keyword auto-hide rules first on comments (suppresses DM replies on spam!)
  const spamMatches: MatchedSpamFlow[] = [];
  if (input.eventKind === 'comment') {
    for (const f of active) {
      const tType = normalizeFlowTriggerType(f.triggerType);
      const wantsHide = Boolean(f.autoHideSpam) || tType === 'spam_guard';
      if (!wantsHide) continue;
      const list = f.spamKeywords?.length
        ? f.spamKeywords
        : tType === 'spam_guard'
          ? f.keywords
          : [];
      const hit = matchesAnyKeyword(input.text, list, 'contains');
      if (hit) {
        spamMatches.push({ id: f.id, name: f.name, matchedKeyword: hit });
      }
    }
  }
  if (spamMatches.length > 0) {
    return { spamMatches, dmMatches: [], skipped };
  }

  // 2. Match DM / Comment / Story reply / Story mention triggers
  const dmMatches: MatchedAutomationFlow[] = [];
  const normToken = input.text.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
  const isUnlockAck = FOLLOW_UNLOCK_WORDS.has(normToken);
  const incomingPostId = typeof input.postId === 'string' ? input.postId.trim() : '';
  const senderId = typeof input.senderId === 'string' ? input.senderId.trim() : '';

  for (const f of active) {
    const tType = normalizeFlowTriggerType(f.triggerType);
    if (tType === 'spam_guard') continue;

    // Allow a follow-gate text unlock ("DONE" / "SUDAH") sent via DM to unlock a comment flow with requireFollow
    const isFollowUnlockDmForCommentFlow =
      input.eventKind === 'dm_keyword' &&
      tType === 'comment' &&
      Boolean(f.requireFollow) &&
      isUnlockAck;

    if (tType !== input.eventKind && !isFollowUnlockDmForCommentFlow) continue;

    // Specific Post / Reel targeting on comments
    if (input.eventKind === 'comment' && normalizeFlowPostScope(f.postScope) === 'specific') {
      const targetIds = Array.isArray(f.targetPostIds)
        ? f.targetPostIds.map((id) => String(id || '').trim()).filter(Boolean)
        : [];
      if (!incomingPostId || !targetIds.includes(incomingPostId)) {
        skipped.push({
          id: f.id,
          name: f.name,
          reason: incomingPostId
            ? `Post ${incomingPostId} is not in this flow's selected posts`
            : 'Flow targets specific post(s), but incoming comment had no post ID'
        });
        continue;
      }
    }

    // Exclude keywords check (never trigger if comment/DM contains excluded words)
    if (!isFollowUnlockDmForCommentFlow && Array.isArray(f.excludeKeywords) && f.excludeKeywords.length > 0) {
      const excludedHit = matchesAnyKeyword(input.text, f.excludeKeywords, 'word') ||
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
    const triggerOk =
      f.commentTrigger === 'all' ||
      Boolean(matchedKeyword) ||
      (Boolean(f.requireFollow) && input.eventKind === 'dm_keyword' && isUnlockAck);
    if (!triggerOk) {
      skipped.push({
        id: f.id,
        name: f.name,
        reason: `No trigger keyword matched (mode: ${matchMode})`
      });
      continue;
    }

    // Per-user-per-post deduplication / cooldown check (skip only on initial trigger, not follow-unlock DM)
    const dedupeKey =
      !isFollowUnlockDmForCommentFlow && senderId
        ? `${senderId}:${incomingPostId || 'global'}`
        : null;
    if (f.dedupePerUserPerPost && dedupeKey && f.sentTracker && Object.hasOwn(f.sentTracker, dedupeKey)) {
      const prevSentMs = Date.parse(f.sentTracker[dedupeKey]);
      const cooldownMin = typeof f.cooldownMinutes === 'number' && Number.isFinite(f.cooldownMinutes)
        ? Math.max(0, f.cooldownMinutes)
        : 0;
      if (cooldownMin === 0) {
        skipped.push({
          id: f.id,
          name: f.name,
          reason: 'Already sent once to this user on this post (dedup active)'
        });
        continue;
      }
      if (Number.isFinite(prevSentMs) && nowMs - prevSentMs < cooldownMin * 60_000) {
        skipped.push({
          id: f.id,
          name: f.name,
          reason: `User is within ${cooldownMin}-minute cooldown window`
        });
        continue;
      }
    }

    // Determine DM payload:
    // 1) If 2-step Opening DM is enabled on the initial trigger, send opt-in message + Quick Reply button first.
    // 2) Else if mandatory-follow gate is enabled and follower is not verified, send follow prompt.
    // 3) Else deliver main DM (interactive CTA button card when dmButtons present, or legacy text + URL).
    const requireFollow = Boolean(f.requireFollow);
    const followerVerified = input.isFollower === true;
    const useOpeningStep =
      Boolean(f.openingDmEnabled) && !isFollowUnlockDmForCommentFlow;

    let dmPayload: string;
    let gatedByFollow = false;
    if (useOpeningStep) {
      dmPayload = encodeFlowDmPayload({
        text: f.openingDmText?.trim() || DEFAULT_OPENING_DM_TEXT,
        quickReplies: [
          {
            title: f.openingButtonText?.trim() || DEFAULT_OPENING_BUTTON_TEXT,
            payload: buildFlowPostbackPayload(f.id, 'unlock')
          }
        ]
      });
    } else if (requireFollow && !followerVerified) {
      gatedByFollow = true;
      dmPayload = buildFollowGateDmPayload(f);
    } else {
      dmPayload = buildMainFlowDmPayload(f);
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
      delaySeconds,
      gatedByFollow,
      openingStep: useOpeningStep,
      autoLikeComment: input.eventKind === 'comment' && Boolean(f.autoLikeComment),
      publicReplyText,
      matchedKeyword,
      dedupeKey: f.dedupePerUserPerPost ? dedupeKey : null
    });
  }

  return { spamMatches, dmMatches, skipped };
}

/**
 * Queries Instagram Graph API for the commenter/DM sender's live follower relationship
 * (`is_user_follow_business`). Returns true/false when Graph API reports the boolean,
 * or null when unavailable/unsupported so the caller degrades safely.
 */
export async function checkInstagramFollowerStatus(params: {
  repo: PlatformRepository;
  env?: EdgeEnv;
  blogId: number;
  senderId: string;
}): Promise<boolean | null> {
  if (!params.senderId?.trim()) return null;
  const stored = await params.repo.getOAuthCredential(params.blogId, 'instagram');
  if (!stored?.accessToken || stored.accessToken.startsWith('public:') || stored.accessToken.startsWith('apikey:')) {
    return null;
  }
  try {
    const cred = await ensureFreshOAuthCredential({ repo: params.repo, env: params.env, cred: stored });
    const { rawToken, graphBase } = resolveInstagramGraphContext(cred, params.env);
    const res = await fetchWithTimeout(
      `${graphBase}/${encodeURIComponent(params.senderId.trim())}?fields=is_user_follow_business&access_token=${encodeURIComponent(rawToken)}`,
      undefined,
      4000
    );
    if (!res.ok) return null;
    const json = (await res.json().catch(() => ({}))) as { is_user_follow_business?: unknown };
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
