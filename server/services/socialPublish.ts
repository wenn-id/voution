import { contactTransition, stepKey } from '../flowSteps.js';
import { recordPublishedDeliveries } from './postInventory.js';
import { downloadPublicMedia, mediaTransferTimeout, readBoundedBody } from '../security/publicHttps.js';
import { fetchWithTimeout } from '../security/authGuard.js';
import { hmacSha256Hex, randomToken, sha256Hex, timingSafeEqualStr } from '../security/crypto.js';
import { runAtomicUserMutation } from '../storage/concurrency.js';
import { isFeatureEnabledForAccount } from './featureFlags.js';
import {
  CTA_CARD_TEXT_LIMITS,
  computeFlowOfferRevision,
  formatFlowDmFallbackText
} from './flowEngine.js';
import {
  extractVpsMediaIdFromUrl,
  readMediaObject,
  resolveVpsMediaConfig,
  uploadVpsVideoToYoutube
} from './media.js';
import { parseDiscordWebhookUrl } from './oauthFlow.js';
import {
  computeLegacyPlannerContentRevision,
  computePlannerContentRevision,
  hasOutboundCoverFields
} from './plannerRevision.js';
import {
  ensureFreshOAuthCredential,
  metaGraphUrl,
  resolveInstagramGraphContext
} from './socialTransport.js';
import type {
  BeeloftDatabase,
  EdgeEnv,
  FlowDeliveryStepKind,
  NetworkKey,
  NetworkPostOverride,
  OAuthCredentialRow,
  PendingFlowDeliveryRow,
  PlannerMediaItem,
  PlannerPost,
  PlatformRepository,
  PostDeliveryResult,
  StructuredFlowDmPayload
} from '../types.js';

export interface NetworkPublishCapability {
  supportsImage: boolean;
  maxImages?: number;
  supportsVideo: boolean;
  supportsDocument?: boolean;
  requiresMedia: boolean;
  supportsFirstComment: boolean;
  supportsStories?: boolean;
  supportsReels?: boolean;
  supportsCollaborators?: boolean;
  supportsDraftExport?: boolean;
  maxThreadParts?: number;
  maxTextLength?: number;
}

export const NETWORK_PUBLISH_CAPABILITIES: Partial<Record<NetworkKey, NetworkPublishCapability>> = {
  twitter: {
    supportsImage: false,
    supportsVideo: false,
    requiresMedia: false,
    supportsFirstComment: false,
    maxTextLength: 280
  },
  bluesky: {
    supportsImage: false,
    supportsVideo: false,
    requiresMedia: false,
    supportsFirstComment: false,
    maxTextLength: 300
  },
  threads: {
    supportsImage: true,
    maxImages: 1,
    supportsVideo: true,
    requiresMedia: false,
    supportsFirstComment: false,
    maxThreadParts: 11,
    maxTextLength: 500
  },
  facebook: {
    supportsImage: true,
    maxImages: 10,
    supportsVideo: true,
    requiresMedia: false,
    supportsFirstComment: true,
    supportsStories: true,
    supportsReels: true
  },
  instagram: {
    supportsImage: true,
    maxImages: 10,
    supportsVideo: true,
    requiresMedia: true,
    supportsFirstComment: true,
    supportsStories: true,
    supportsReels: true,
    supportsCollaborators: true,
    maxTextLength: 2200
  },
  linkedin: {
    supportsImage: true,
    maxImages: 1,
    supportsVideo: false,
    supportsDocument: true,
    requiresMedia: false,
    supportsFirstComment: false,
    maxTextLength: 3000
  },
  tiktok: {
    supportsImage: true,
    maxImages: 35,
    supportsVideo: true,
    requiresMedia: true,
    supportsFirstComment: false,
    supportsDraftExport: true,
    maxTextLength: 2200
  },
  youtube: {
    supportsImage: false,
    supportsVideo: true,
    requiresMedia: true,
    supportsFirstComment: false,
    maxTextLength: 5000
  },
  pinterest: {
    supportsImage: true,
    maxImages: 5,
    supportsVideo: false,
    requiresMedia: true,
    supportsFirstComment: false,
    maxTextLength: 800
  },
  telegram: {
    supportsImage: true,
    maxImages: 10,
    supportsVideo: true,
    supportsDocument: true,
    requiresMedia: false,
    supportsFirstComment: false,
    maxTextLength: 4096
  },
  discord: {
    supportsImage: true,
    maxImages: 10,
    supportsVideo: true,
    supportsDocument: true,
    requiresMedia: false,
    supportsFirstComment: false,
    maxTextLength: 2000
  }
};

export function resolveEffectiveNetworkPayload(
  post: Pick<PlannerPost, 'text' | 'firstComment' | 'media' | 'networkOverrides'>,
  net: NetworkKey
): {
  text: string;
  firstComment: string;
  override: NetworkPostOverride;
  media: PlannerMediaItem[];
  threadParts: string[];
} {
  const override: NetworkPostOverride = post.networkOverrides?.[net] ?? {};
  const text = (override.text?.trim() ? override.text : post.text) ?? '';
  const firstComment = (
    override.firstComment !== undefined ? override.firstComment : post.firstComment
  ) ?? '';
  const rawParts = Array.isArray(override.threadParts)
    ? override.threadParts.map((p) => String(p ?? '').trim()).filter(Boolean)
    : [];
  return {
    text,
    firstComment,
    override,
    media: Array.isArray(post.media) ? post.media : [],
    threadParts: rawParts
  };
}

function sleepMs(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function uploadMediaBytes(url: string, init: Omit<RequestInit, 'body'> & { body: Uint8Array }) {
  // Leave the signal attached while the caller reads the provider acknowledgement.
  return fetch(url, {
    ...init, body: init.body as BodyInit, signal: AbortSignal.timeout(mediaTransferTimeout(init.body.byteLength))
  });
}

export async function loadMediaBytesForUpload(
  url: string,
  repo: PlatformRepository,
  env: EdgeEnv | undefined,
  maxBytes = 25 * 1024 * 1024
): Promise<{ bytes: Uint8Array; contentType: string } | { error: string }> {
  const internalMatch = url.match(/\/api\/v2\/media\/(med_[a-zA-Z0-9_-]+)(?:\?.*)?$/);
  if (internalMatch) {
    const obj = await readMediaObject({ repo, env, id: internalMatch[1] });
    if (obj && !('rangeInvalid' in obj)) {
      if ('redirectUrl' in obj) {
        url = obj.redirectUrl;
      } else {
        if ((obj.stream ? obj.contentLength : obj.bytes.byteLength) > maxBytes) {
          await obj.stream?.cancel();
          return { error: `Media asset exceeds ${Math.round(maxBytes / (1024 * 1024))} MB direct transfer cap` };
        }
        const bytes = obj.bytes ?? await readBoundedBody(new Response(obj.stream), maxBytes);
        return { bytes, contentType: obj.contentType };
      }
    }
  }
  const vps = resolveVpsMediaConfig(env);
  const prefix = vps && vps.baseUrl + '/m/';
  if (prefix && url.startsWith(prefix)) {
    // Reconstruct only public object and thumbnail routes on the configured origin.
    const object = /^(med_[a-zA-Z0-9_-]{4,64}(?:\.[a-zA-Z0-9]+|\/thumb\.jpg)?)(?:\?.*)?$/.exec(url.slice(prefix.length));
    if (!object) return { error: 'Invalid media object path.' };
    try {
      const response = await fetch(prefix + object[1], {
        redirect: 'error', signal: AbortSignal.timeout(mediaTransferTimeout(maxBytes))
      });
      if (response.status !== 200) {
        await response.body?.cancel();
        return { error: 'Media server download failed.' };
      }
      return {
        bytes: await readBoundedBody(response, maxBytes),
        contentType: response.headers.get('content-type') || 'application/octet-stream'
      };
    } catch {
      return { error: 'Media server download failed or exceeded the transfer limit.' };
    }
  }
  return downloadPublicMedia(url, maxBytes);
}

function toLinkedInAuthorUrn(accountId: string): string {
  const clean = accountId.trim();
  if (clean.startsWith('urn:li:')) return clean;
  return `urn:li:person:${clean}`;
}

class Processing extends Error {}
class RateLimited extends Error {
  constructor(readonly delay: number) { super('Provider rate limit'); }
}

async function pollInstagramVideoContainer(params: {
  graphBase: string; creationId: string; rawToken: string;
}): Promise<{ ok: true } | { ok: false; detail: string }> {
  const res = await fetchWithTimeout(
    params.graphBase + '/' + encodeURIComponent(params.creationId) +
    '?fields=status_code&access_token=' + encodeURIComponent(params.rawToken)
  ).catch(() => null);
  const body = res?.ok ? await res.json().catch(() => null) as { status_code?: string } | null : null;
  const code = body?.status_code;
  if (code === 'FINISHED' || code === 'PUBLISHED') return { ok: true };
  if (code === 'ERROR' || code === 'EXPIRED') return { ok: false, detail: 'Instagram container ' + code };
  throw new Processing();
}

const providerFetch = fetchWithTimeout;

function receiptAccountKey(r: Pick<PostDeliveryResult, 'accountId'> | undefined): string {
  return (r?.accountId || '').trim();
}

/**
 * Confirmed PUBLISHED receipts recorded for provider accounts other than `currentAccountId`,
 * flattened (never nested) and de-duplicated per account. Receipts without a recorded account are
 * not history: they cannot be told apart from the current destination.
 */
export function collectSupersededAccountReceipts(
  currentAccountId: string,
  ...sources: Array<PostDeliveryResult | undefined>
): PostDeliveryResult[] {
  const current = currentAccountId.trim();
  const byAccount = new Map<string, PostDeliveryResult>();
  for (const src of sources) {
    if (!src) continue;
    for (const cand of [src, ...(src.supersededAccountReceipts ?? [])]) {
      const acc = receiptAccountKey(cand);
      if (cand.status !== 'PUBLISHED' || !acc || acc === current || byAccount.has(acc)) continue;
      const { supersededAccountReceipts: _nested, ...flat } = cand;
      byAccount.set(acc, flat);
    }
  }
  return Array.from(byAccount.values());
}

/**
 * A record's delivery receipts with the earlier-account deliveries kept as history on them listed
 * as receipts of their own (flat, carrying the network of the result they sit on). History with
 * no recorded account is left out: it cannot be told apart from the current destination. Used
 * wherever receipts on a revision record are read, so a delivery to account A that was moved
 * under account B's result is still seen after the record is archived.
 */
export function expandAccountHistoryReceipts(
  results: PostDeliveryResult[] | undefined
): Array<{ receipt: PostDeliveryResult; isHistory: boolean }> {
  const out: Array<{ receipt: PostDeliveryResult; isHistory: boolean }> = [];
  for (const r of results ?? []) {
    out.push({ receipt: r, isHistory: false });
    for (const h of r.supersededAccountReceipts ?? []) {
      if (!receiptAccountKey(h)) continue;
      const { supersededAccountReceipts: _nested, ...flat } = h;
      out.push({ receipt: { ...flat, network: r.network }, isHistory: true });
    }
  }
  return out;
}

export function mergeDeliveryResults(
  existing: PostDeliveryResult[] | undefined,
  incoming: PostDeliveryResult[]
): PostDeliveryResult[] {
  const merged = new Map<NetworkKey, PostDeliveryResult>();
  for (const prev of existing ?? []) {
    merged.set(prev.network, { ...prev });
  }
  for (const next of incoming) {
    const prior = merged.get(next.network);
    const priorAcc = receiptAccountKey(prior);
    const nextAcc = receiptAccountKey(next);
    const differentAccounts = Boolean(priorAcc && nextAcc && priorAcc !== nextAcc);
    // Never overwrite a previously confirmed PUBLISHED receipt with a failure or missing entry
    // for the SAME destination account (an unknown account on either side counts as the same).
    if (prior?.status === 'PUBLISHED' && next.status !== 'PUBLISHED' && !differentAccounts) {
      continue;
    }
    // A result for a different provider account becomes the current result; the earlier account's
    // confirmed delivery is kept as history on it so a retry to that account still skips.
    const history = collectSupersededAccountReceipts(nextAcc, next, prior);
    const { supersededAccountReceipts: _prevHistory, ...nextFlat } = next;
    merged.set(next.network, {
      ...nextFlat,
      ...(history.length > 0 ? { supersededAccountReceipts: history } : {})
    });
  }
  return Array.from(merged.values());
}

/**
 * Networks whose pre-upgrade (cover-less digest) receipt on a custom-cover post is backed by an
 * immutable dispatch checkpoint with the same cover-aware content and the expected destination
 * account. Same evidence rule as the manual publish route.
 */
type LegacyCoverEvidenceInput = {
  plannerPosts: PlannerPost[];
  post: PlannerPost;
  expectedDestinationAccountIds?: Partial<Record<NetworkKey, string>>;
};

function receiptMatchesDestination(receipt: PostDeliveryResult, expectedAccount?: string): boolean {
  const expected = expectedAccount?.trim();
  const recorded = receiptAccountKey(receipt);
  return !expected || !recorded || recorded === expected;
}

/**
 * Whether a delivery receipt is for the destination this post would be sent to now. This is the
 * single rule shared by the publisher (skip an already-delivered destination), the legacy-cover
 * publish hold and Trash restore, so they can never disagree about what counts as "already there".
 *
 * A Telegram post that overrides the destination chat is sent to that chat whatever the
 * credential's default chat is, and the receipt's `accountId` records the default chat, not the
 * chat that received the message. The override is part of the content revision, so a receipt for
 * the same revision is for the same chat: it matches even after the default chat was changed.
 * Every other destination is matched by provider account (an unrecorded account on either side
 * counts as the same account).
 */
export function receiptMatchesPostDestination(
  post: Pick<PlannerPost, 'networkOverrides'>,
  receipt: PostDeliveryResult,
  expectedAccount?: string
): boolean {
  if (receipt.network === 'telegram' && post.networkOverrides?.telegram?.chatId?.trim()) return true;
  return receiptMatchesDestination(receipt, expectedAccount);
}

export async function resolveTrustedLegacyCoverNetworks(params: LegacyCoverEvidenceInput): Promise<Set<NetworkKey>> {
  const receipts = await resolveVerifiedLegacyCoverReceipts(params);
  return new Set(receipts.map((r) => r.network));
}

async function resolveVerifiedLegacyCoverReceipts(params: LegacyCoverEvidenceInput): Promise<PostDeliveryResult[]> {
  const verified: PostDeliveryResult[] = [];
  if (!hasOutboundCoverFields(params.post.media)) return verified;
  const currentDigest = await computePlannerContentRevision(params.post);
  const legacyDigest = await computeLegacyPlannerContentRevision(params.post);
  for (const cp of params.plannerPosts) {
    if (cp.blogId !== params.post.blogId || cp.receiptCheckpoint !== true || !cp.id.startsWith(`${params.post.id}-rev-`)) continue;
    if ((await computePlannerContentRevision(cp)) !== currentDigest) continue;
    for (const r of cp.deliveryResults ?? []) {
      if (r.status !== 'PUBLISHED') continue;
      const expectedAcc = (params.expectedDestinationAccountIds?.[r.network] || '').trim();
      const recordedAcc = receiptAccountKey(r);
      if (expectedAcc ? recordedAcc !== expectedAcc : Boolean(recordedAcc)) continue;
      if (r.contentRevision === legacyDigest || r.contentRevision === currentDigest) {
        verified.push({ ...r, contentRevision: currentDigest });
      }
    }
  }
  return verified;
}

/**
 * Confirmed deliveries of this post's exact current content that are recorded only on one of its
 * `${post.id}-rev-*` records (in the planner or in Trash): the record's own receipts and the
 * earlier-account deliveries kept as history on them. A caption edit moves a partially published
 * post's receipts to such a record and clears the post; putting the caption back leaves the post
 * with the same content and no receipts, so these are the only evidence of the delivery.
 *
 * Same evidence rule as Trash restore: a receipt counts when it is stamped with the current
 * (cover-aware) revision, or when it is unstamped, the post has no custom-cover fields and the
 * record's own snapshot has the current content. Pre-upgrade receipts on a custom-cover post are
 * never returned here; they stay with the unverified-receipt hold. Receipts are returned flat
 * (no nested history), stamped with the current revision, in record order.
 */
export async function findArchivedReceiptsForCurrentContent(params: {
  plannerPosts: PlannerPost[];
  post: PlannerPost;
}): Promise<PostDeliveryResult[]> {
  const { post } = params;
  const found: PostDeliveryResult[] = [];
  let currentDigest: string | null = null;
  const hasCover = hasOutboundCoverFields(post.media);
  for (const rec of params.plannerPosts) {
    if (rec.blogId !== post.blogId || !rec.id.startsWith(`${post.id}-rev-`)) continue;
    const receipts = expandAccountHistoryReceipts(rec.deliveryResults).filter(({ receipt }) => receipt.status === 'PUBLISHED');
    if (receipts.length === 0) continue;
    currentDigest ??= await computePlannerContentRevision(post);
    if (!hasCover && hasOutboundCoverFields(rec.media)) continue;
    const recHasSameUnstampedContent =
      !hasCover &&
      receipts.some(({ receipt }) => !receipt.contentRevision) &&
      (await computePlannerContentRevision(rec)) === currentDigest;
    for (const { receipt } of receipts) {
      if (!post.networks.includes(receipt.network)) continue;
      if (receipt.contentRevision ? receipt.contentRevision !== currentDigest : !recHasSameUnstampedContent) continue;
      const { supersededAccountReceipts: _nested, ...flat } = receipt;
      found.push({ ...flat, contentRevision: currentDigest });
    }
  }
  return found;
}

/**
 * Receipts on a custom-cover post that still carry the pre-upgrade cover-less digest and record a
 * delivery (or partial thread/story progress) that no immutable checkpoint verifies. The publisher
 * drops such receipts, so an automatic dispatch would send those destinations again.
 */
export async function findUnverifiedLegacyCoverReceipts(
  post: PlannerPost,
  trustedLegacyCoverNetworks: ReadonlySet<NetworkKey>,
  expectedDestinationAccountIds?: Partial<Record<NetworkKey, string>>
): Promise<PostDeliveryResult[]> {
  if (!hasOutboundCoverFields(post.media)) return [];
  const currentDigest = await computePlannerContentRevision(post);
  const legacyDigest = await computeLegacyPlannerContentRevision(post);
  if (legacyDigest === currentDigest) return [];
  const unverified = (d: PostDeliveryResult): boolean =>
    post.networks.includes(d.network) &&
    (!d.contentRevision || d.contentRevision === legacyDigest) &&
    (d.status === 'PUBLISHED' || Boolean(d.threadPartIds?.length) || Boolean(d.storySlideIds?.length)) &&
    receiptMatchesPostDestination(post, d, expectedDestinationAccountIds?.[d.network]) &&
    !trustedLegacyCoverNetworks.has(d.network);
  const found: PostDeliveryResult[] = [];
  for (const d of post.deliveryResults ?? []) {
    if (unverified(d)) found.push(d);
    // An earlier account's delivery kept as history on a later account's result is still a
    // delivery to that earlier account. The publisher only reuses history that carries the
    // current cover-aware revision, so after a reconnect back to that account it would send
    // again. History always records its account, and it only counts for that same account.
    for (const h of d.supersededAccountReceipts ?? []) {
      const flat: PostDeliveryResult = { ...h, network: d.network };
      if (receiptAccountKey(flat) && unverified(flat)) found.push(flat);
    }
  }
  return found;
}

export const UNVERIFIED_LEGACY_COVER_RECEIPT_CODE = 'UNVERIFIED_LEGACY_COVER_RECEIPT';

export interface LegacyCoverPublishHold {
  code: typeof UNVERIFIED_LEGACY_COVER_RECEIPT_CODE;
  networks: NetworkKey[];
  reason: string;
}

/**
 * Publish hold for a custom-cover post: destinations that an earlier delivery (recorded before
 * cover-image tracking, so with the cover-less digest) may already have reached, where no
 * immutable checkpoint proves which cover was sent. The evidence can sit on the post itself or
 * on a plain `${post.id}-rev-*` revision record (the Trash-restore case). The publisher does not
 * accept either as a delivery of the current cover, so publishing would send those destinations
 * again. Returns null when nothing is held.
 *
 * Evaluate it on the exact content about to be dispatched: a change to the text, the media files
 * or the per-network overrides produces a new legacy digest and is not held by the old receipt; a
 * cover-only change keeps the legacy digest and stays held, which is why the reason tells the
 * user to create a new post rather than to edit this one.
 */
export async function resolveLegacyCoverPublishHold(params: LegacyCoverEvidenceInput): Promise<LegacyCoverPublishHold | null> {
  const { post } = params;
  const hasCover = hasOutboundCoverFields(post.media);
  if (!hasCover && !params.plannerPosts.some((rec) =>
    rec.blogId === post.blogId && rec.id.startsWith(`${post.id}-rev-`) && hasOutboundCoverFields(rec.media)
  )) return null;
  const currentDigest = await computePlannerContentRevision(post);
  const legacyDigest = await computeLegacyPlannerContentRevision(post);
  const trusted = await resolveTrustedLegacyCoverNetworks(params);
  const held = new Set<NetworkKey>();
  for (const d of await findUnverifiedLegacyCoverReceipts(post, trusted, params.expectedDestinationAccountIds)) {
    held.add(d.network);
  }
  for (const rec of params.plannerPosts) {
    if (rec.blogId !== post.blogId || !rec.id.startsWith(`${post.id}-rev-`)) continue;
    if (!hasCover && !hasOutboundCoverFields(rec.media)) continue;
    // An unstamped receipt is tied to this content by the revision record's own snapshot, the
    // same rule the Trash-restore hold uses. Deliveries to an earlier account that were kept as
    // history on a later account's result are archived with it, so they are read here as well:
    // the publisher only reuses a revision record's receipt when it proves the current
    // cover-aware content, and would send that account again.
    const recReceipts = expandAccountHistoryReceipts(rec.deliveryResults);
    const recHasSameLegacyContent =
      recReceipts.some(({ receipt: r }) => r.status === 'PUBLISHED' && !r.contentRevision) &&
      (await computeLegacyPlannerContentRevision(rec)) === legacyDigest;
    for (const { receipt: r } of recReceipts) {
      if (r.status !== 'PUBLISHED') continue;
      if (r.contentRevision ? r.contentRevision !== legacyDigest : !recHasSameLegacyContent) continue;
      if (!post.networks.includes(r.network) || trusted.has(r.network)) continue;
      // A delivery recorded for a different, known account is not this destination.
      if (!receiptMatchesPostDestination(post, r, params.expectedDestinationAccountIds?.[r.network])) continue;
      held.add(r.network);
    }
  }
  // A destination the publisher will skip (confirmed delivery of this exact cover-aware content)
  // is not re-sent, so it is not held.
  for (const d of post.deliveryResults ?? []) {
    const history = (d.supersededAccountReceipts ?? []).filter((receipt) => receiptAccountKey(receipt));
    const alreadyPublished = [d, ...history].some((receipt) =>
      receipt.status === 'PUBLISHED' &&
      receipt.contentRevision === currentDigest &&
      receiptMatchesPostDestination(post, { ...receipt, network: d.network }, params.expectedDestinationAccountIds?.[d.network])
    );
    if (alreadyPublished) held.delete(d.network);
  }
  // The publisher also skips on a confirmed delivery of this exact cover-aware content that is
  // recorded on a revision record, so that clears the hold the same way.
  if (held.size > 0) {
    for (const receipt of await findArchivedReceiptsForCurrentContent({ plannerPosts: params.plannerPosts, post })) {
      if (receiptMatchesPostDestination(post, receipt, params.expectedDestinationAccountIds?.[receipt.network])) {
        held.delete(receipt.network);
      }
    }
  }
  if (held.size === 0) return null;
  const networks = post.networks.filter((n) => held.has(n));
  return {
    code: UNVERIFIED_LEGACY_COVER_RECEIPT_CODE,
    networks,
    reason: `Publishing is on hold for ${networks.join(', ')}: an earlier delivery of this custom-cover post predates cover-image tracking and cannot be verified, so publishing now could post it there a second time. Check each destination of this post first. If the post is already live at a held destination, do not publish this post again: move this post to Trash, and if other destinations still need the post, create a new post for only those destinations. If it is not live there, create a new post and publish only to destinations where the original is absent. Exclude every destination where it is already live. Changing only the cover image of this post does not release the hold.`
  };
}

export function validatePostDestinationCapabilities(
  post: Pick<PlannerPost, 'text' | 'firstComment' | 'media' | 'networkOverrides'>,
  net: NetworkKey
):
  | { ok: true; acceptedParts: string[]; acceptedAttachmentIds: string[] }
  | { ok: false; status: 'UNSUPPORTED' | 'FAILED'; detail: string; unsupportedParts: string[] } {
  const cap = NETWORK_PUBLISH_CAPABILITIES[net];
  if (!cap) {
    return {
      ok: false,
      status: 'UNSUPPORTED',
      detail: 'Direct publishing API is not supported for this network',
      unsupportedParts: ['network']
    };
  }

  const effective = resolveEffectiveNetworkPayload(post, net);
  const unsupportedParts: string[] = [];
  const imageItems = effective.media.filter((m) => m.type === 'IMAGE');
  const videoItems = effective.media.filter((m) => m.type === 'VIDEO');
  const docItems = effective.media.filter((m) => m.type === 'DOCUMENT');
  const hasImage = imageItems.length > 0;
  const hasVideo = videoItems.length > 0;
  const hasDoc = docItems.length > 0;
  const hasFirstComment = Boolean(effective.firstComment.trim());

  if (hasImage && !cap.supportsImage) unsupportedParts.push('image');
  if (hasImage && cap.supportsImage && cap.maxImages && imageItems.length > cap.maxImages) {
    unsupportedParts.push('image_count');
  }
  if (hasVideo && !cap.supportsVideo) unsupportedParts.push('video');
  if (hasDoc && !cap.supportsDocument) unsupportedParts.push('document');
  if (hasFirstComment && !cap.supportsFirstComment) unsupportedParts.push('firstComment');
  if (
    effective.threadParts.length > 0 &&
    (!cap.maxThreadParts || effective.threadParts.length > cap.maxThreadParts)
  ) {
    unsupportedParts.push('thread_parts');
  }

  if (unsupportedParts.length > 0) {
    const detail = unsupportedParts.includes('image_count')
      ? `Destination ${net} supports at most ${cap.maxImages} images per post (${imageItems.length} attached)`
      : unsupportedParts.includes('thread_parts')
        ? `Destination ${net} supports at most ${cap.maxThreadParts ?? 1} thread parts (${effective.threadParts.length} provided)`
        : `Destination ${net} does not support: ${unsupportedParts.join(', ')}`;
    return {
      ok: false,
      status: 'UNSUPPORTED',
      detail,
      unsupportedParts
    };
  }

  if (cap.maxTextLength && effective.text.length > cap.maxTextLength) {
    return {
      ok: false,
      status: 'FAILED',
      detail: `Post text exceeds ${cap.maxTextLength} character limit for ${net}`,
      unsupportedParts: []
    };
  }
  if (net === 'threads' && effective.threadParts.length > 0) {
    const overPart = effective.threadParts.findIndex((p) => p.length > (cap.maxTextLength ?? 500));
    if (overPart >= 0) {
      return {
        ok: false,
        status: 'FAILED',
        detail: `Threads part ${overPart + 1} exceeds ${cap.maxTextLength ?? 500} character limit`,
        unsupportedParts: []
      };
    }
  }

  const acceptedParts: string[] = ['text'];
  const acceptedAttachmentIds: string[] = [];
  if (hasImage && cap.supportsImage) {
    acceptedParts.push('image');
    if (imageItems.length > 1) acceptedParts.push('carousel');
    for (let idx = 0; idx < imageItems.length; idx += 1) {
      acceptedAttachmentIds.push(imageItems[idx].id || imageItems[idx].url || `image-${idx}`);
    }
  }
  if (hasVideo && cap.supportsVideo) {
    acceptedParts.push('video');
    for (let idx = 0; idx < videoItems.length; idx += 1) {
      acceptedAttachmentIds.push(videoItems[idx].id || videoItems[idx].url || `video-${idx}`);
    }
  }
  if (hasDoc && cap.supportsDocument) {
    acceptedParts.push('document');
    for (let idx = 0; idx < docItems.length; idx += 1) {
      acceptedAttachmentIds.push(docItems[idx].id || docItems[idx].url || `document-${idx}`);
    }
  }
  if (
    net === 'instagram' &&
    (effective.override.igPlacement === 'STORY' || effective.override.postFormat === 'STORY')
  ) {
    acceptedParts.push('story');
  } else if (
    net === 'instagram' &&
    (effective.override.igPlacement === 'REELS' ||
      effective.override.postFormat === 'REELS' ||
      (hasVideo && effective.override.igPlacement !== 'FEED'))
  ) {
    acceptedParts.push('reels');
  }
  if (
    net === 'facebook' &&
    (effective.override.fbPlacement === 'STORY' || effective.override.postFormat === 'STORY')
  ) {
    acceptedParts.push('story');
  } else if (
    net === 'facebook' &&
    (effective.override.fbPlacement === 'REELS' || effective.override.postFormat === 'REELS')
  ) {
    acceptedParts.push('reels');
  }
  if (net === 'instagram' && effective.override.collaborators?.length) {
    acceptedParts.push('collaborators');
  }
  if (net === 'threads' && effective.threadParts.length > 1) {
    acceptedParts.push('thread');
  }
  if (net === 'tiktok' && effective.override.mode === 'DRAFT_INBOX') {
    acceptedParts.push('draft');
  }
  if (hasFirstComment && cap.supportsFirstComment) acceptedParts.push('firstComment');
  return { ok: true, acceptedParts, acceptedAttachmentIds };
}

export class PublishClaimLostError extends Error {
  constructor(message = 'The publishing claim expired.') {
    super(message);
    this.name = 'PublishClaimLostError';
  }
}

export class PreDispatchReplyError extends Error {
  readonly causeErr: unknown;
  constructor(causeErr: unknown) {
    super(causeErr instanceof Error ? causeErr.message : 'Pre-dispatch credential lookup failed.');
    this.name = 'PreDispatchReplyError';
    this.causeErr = causeErr;
  }
}

export async function publishPostToConnectedNetworks(params: {
  repo: PlatformRepository;
  env?: EdgeEnv;
  workspace: BeeloftDatabase;
  post: PlannerPost;
  onDestinationResult?: (partialResults: PostDeliveryResult[]) => Promise<void>;
  claimToken?: string;
  deferPostInventory?: boolean;
  /** Optional approved destination account IDs per network; dispatch fails closed if credential disagrees. */
  expectedDestinationAccountIds?: Partial<Record<NetworkKey, string>>;
  /** When true (approval-gated dispatch), hold/fail any destination whose account ID was not pinned at approval. */
  requirePinnedDestinationAccounts?: boolean;
  /**
   * Networks whose legacy (pre-cover-digest) PUBLISHED receipt is backed by an immutable dispatch
   * checkpoint carrying the exact current cover-aware media. Legacy receipts for custom-cover posts
   * are NEVER upgraded or treated as proving the current cover without this evidence.
   */
  trustedLegacyCoverNetworks?: ReadonlySet<NetworkKey>;
}): Promise<{ allSucceeded: boolean; summaryNote: string; deliveryResults: PostDeliveryResult[] }> {
  const { claimToken, post, repo } = params;
  if (!claimToken) return dispatchPostToConnectedNetworks(params);

  let lostClaim = false;
  const renew = async () => {
    if (!lostClaim) {
      lostClaim = !await repo.renewPublishClaim(post.id, claimToken).catch(() => false) || lostClaim;
    }
  };
  const checkClaim = async () => {
    await renew();
    if (lostClaim) throw new PublishClaimLostError();
  };
  const heartbeat = setInterval(() => { void renew(); }, 30_000);
  try {
    return await dispatchPostToConnectedNetworks({ ...params, checkClaim });
  } finally {
    clearInterval(heartbeat);
  }
}

async function dispatchPostToConnectedNetworks(params: {
  repo: PlatformRepository;
  env?: EdgeEnv;
  workspace: BeeloftDatabase;
  post: PlannerPost;
  onDestinationResult?: (partialResults: PostDeliveryResult[]) => Promise<void>;
  checkClaim?: () => Promise<void>;
  deferPostInventory?: boolean;
  expectedDestinationAccountIds?: Partial<Record<NetworkKey, string>>;
  requirePinnedDestinationAccounts?: boolean;
  trustedLegacyCoverNetworks?: ReadonlySet<NetworkKey>;
}): Promise<{ allSucceeded: boolean; summaryNote: string; deliveryResults: PostDeliveryResult[] }> {
  const results: string[] = [];
  let anyFailure = params.post.networks.length === 0;
  const nowIso = new Date().toISOString();
  const contentInput = {
    text: params.post.text,
    firstComment: params.post.firstComment,
    media: params.post.media,
    ...(params.post.networkOverrides ? { networkOverrides: params.post.networkOverrides } : {})
  };
  const currentContentRevision = await computePlannerContentRevision(contentInput);
  // Stable digest of upload inputs (without cover metadata) so VPS YouTube uploadKey continues
  // to reuse saved video IDs across unchanged pre-upgrade retries.
  const stableUploadInputDigest = await computeLegacyPlannerContentRevision(contentInput);
  // Version-aware compatibility: pre-upgrade receipts on unchanged posts with custom covers carry
  // the legacy digest (without outboundCoverFields). Cover edits via PATCH clear/archive old
  // receipts via v2 outboundPayloadChanged, so legacy matches apply only to unchanged posts.
  const legacyContentRevision = hasOutboundCoverFields(params.post.media)
    ? stableUploadInputDigest
    : null;

  // Seed durable receipt map ONLY with prior receipts that match this exact outbound content revision
  // so editing a partially published post can NEVER inherit a PUBLISHED receipt for copy never sent.
  // For posts carrying custom cover fields, require explicit checkpoint-backed cover evidence
  // (`trustedLegacyCoverNetworks`) before upgrading a pre-upgrade legacy receipt.
  const receiptMap = new Map<NetworkKey, PostDeliveryResult>();
  const priorPublished = new Map<NetworkKey, PostDeliveryResult>();
  const priorAccountHistory = new Map<NetworkKey, PostDeliveryResult[]>();
  // Earlier-account deliveries to keep as history on whatever this run records per destination.
  const supersededForNetwork = new Map<NetworkKey, PostDeliveryResult[]>();
  const verifiedCheckpointReceipts = await resolveVerifiedLegacyCoverReceipts({
    plannerPosts: [...params.workspace.plannerPosts, ...params.workspace.deletedPosts],
    post: params.post,
    expectedDestinationAccountIds: params.expectedDestinationAccountIds
  });
  const priorReceipts = mergeDeliveryResults(params.post.deliveryResults, verifiedCheckpointReceipts);
  for (const prev of priorReceipts) {
    const exactMatch = prev.contentRevision === currentContentRevision ||
      (!prev.contentRevision && legacyContentRevision === null);
    // The trust set is keyed by network, and its checkpoint evidence was verified for the expected
    // destination account only. A receipt recorded for another account keeps its legacy revision:
    // upgrading it would later read as "account A already has the current cover".
    const prevAccount = receiptAccountKey(prev);
    const verifiedCoverAccount = (params.expectedDestinationAccountIds?.[prev.network] || '').trim();
    const verifiedLegacyCoverMatch =
      legacyContentRevision !== null &&
      prev.contentRevision === legacyContentRevision &&
      Boolean(params.trustedLegacyCoverNetworks?.has(prev.network)) &&
      (!prevAccount || prevAccount === verifiedCoverAccount);
    const history = (prev.supersededAccountReceipts ?? []).filter(
      (h) => h.status === 'PUBLISHED' && Boolean(h.accountId?.trim()) && h.contentRevision === currentContentRevision
    );
    if (history.length > 0) priorAccountHistory.set(prev.network, history);
    if (!exactMatch && !verifiedLegacyCoverMatch) continue;
    const upgradedRevision = verifiedLegacyCoverMatch
      ? currentContentRevision
      : prev.contentRevision ?? currentContentRevision;
    receiptMap.set(prev.network, { ...prev, contentRevision: upgradedRevision });
    if (prev.status === 'PUBLISHED') {
      priorPublished.set(prev.network, {
        ...prev,
        contentRevision: upgradedRevision
      });
    }
  }

  // Confirmed deliveries of this exact content recorded only on a revision record (after a caption
  // edit that was later put back, the post itself carries no receipts). Read with the rule Trash
  // restore uses, so a destination restore would count as delivered is never dispatched again.
  const archivedPublished = new Map<NetworkKey, PostDeliveryResult[]>();
  for (const receipt of await findArchivedReceiptsForCurrentContent({
    plannerPosts: [...params.workspace.plannerPosts, ...params.workspace.deletedPosts],
    post: params.post
  })) {
    const bucket = archivedPublished.get(receipt.network);
    if (bucket) bucket.push(receipt);
    else archivedPublished.set(receipt.network, [receipt]);
  }

  const publishBrand = params.workspace.brands.find((b) => b.blogId === params.post.blogId);
  const resolveTargetAccountId = (net: NetworkKey): string =>
    (params.expectedDestinationAccountIds?.[net] || publishBrand?.connections?.[net]?.accountId || '').trim();

  let currentDispatchAccountId = '';

  const recordReceipt = (item: PostDeliveryResult) => {
    if (item.status === 'PUBLISHED' && !item.contentRevision && !String(item.providerPostId ?? '').trim()) {
      anyFailure = true;
      item = { ...item, status: 'UNCONFIRMED', detail: 'Missing provider post ID. Verify before resending.' };
    }
    // Stamp every result (failures and partial progress included) with the account it was
    // attempted on, so it is never mistaken for another account's result or progress.
    const stamped: PostDeliveryResult = {
      ...item,
      ...(!item.accountId && currentDispatchAccountId ? { accountId: currentDispatchAccountId } : {}),
      contentRevision: item.contentRevision ?? currentContentRevision
    };
    const keptHistory = collectSupersededAccountReceipts(
      (stamped.accountId || '').trim(),
      ...(supersededForNetwork.get(stamped.network) ?? [])
    );
    if (keptHistory.length > 0) stamped.supersededAccountReceipts = keptHistory;
    else delete stamped.supersededAccountReceipts;
    const existing = receiptMap.get(stamped.network);
    if (
      existing?.status === 'PUBLISHED' &&
      existing.contentRevision === stamped.contentRevision &&
      (!existing.accountId || !stamped.accountId || existing.accountId === stamped.accountId) &&
      stamped.status !== 'PUBLISHED'
    ) {
      return;
    }
    // Thread/story progress is only carried onto a result for the same provider account: part IDs
    // recorded on another account must never be stamped with this attempt's account ID, where a
    // later retry would resume after parts this account never published.
    const existingProgressAccount = receiptAccountKey(existing);
    const stampedAccount = receiptAccountKey(stamped);
    const sameProgressAccount =
      !existingProgressAccount || !stampedAccount || existingProgressAccount === stampedAccount;
    const carriesProgress = sameProgressAccount && existing?.contentRevision === stamped.contentRevision;
    if (carriesProgress && existing?.threadPartIds && !stamped.threadPartIds) {
      stamped.threadPartIds = existing.threadPartIds;
    }
    if (carriesProgress && existing?.threadRootAttemptedAt && !stamped.threadRootAttemptedAt) {
      stamped.threadRootAttemptedAt = existing.threadRootAttemptedAt;
    }
    if (carriesProgress && existing?.storySlideIds && !stamped.storySlideIds) {
      stamped.storySlideIds = existing.storySlideIds;
    }
    if (carriesProgress && existing?.storyRootAttemptedAt && !stamped.storyRootAttemptedAt) {
      stamped.storyRootAttemptedAt = existing.storyRootAttemptedAt;
    }
    receiptMap.set(stamped.network, stamped);
  };

  const snapshotReceipts = (): PostDeliveryResult[] => {
    const ordered: PostDeliveryResult[] = [];
    const seen = new Set<NetworkKey>();
    for (const net of params.post.networks) {
      const hit = receiptMap.get(net);
      if (hit) {
        ordered.push({ ...hit });
        seen.add(net);
      }
    }
    for (const [net, hit] of receiptMap.entries()) {
      if (!seen.has(net)) ordered.push({ ...hit });
    }
    return ordered;
  };

  const emitProgress = async () => {
    if (params.onDestinationResult) {
      await params.onDestinationResult(snapshotReceipts());
    }
  };

  for (let netIdx = 0; netIdx < params.post.networks.length; netIdx += 1) {
    const net = params.post.networks[netIdx];
    currentDispatchAccountId = '';
    const targetAccountId = resolveTargetAccountId(net);
    const matchesTargetAccount = (r: PostDeliveryResult | undefined): boolean =>
      r !== undefined && receiptMatchesPostDestination(params.post, { ...r, network: net }, targetAccountId);
    const expectedAccountId = params.expectedDestinationAccountIds?.[net]?.trim() || '';
    if (params.requirePinnedDestinationAccounts && !expectedAccountId) {
      receiptMap.delete(net);
      anyFailure = true;
      const detail = `Destination ${net} account was not pinned when approved; reconnect the channel and re-approve before publishing.`;
      recordReceipt({
        network: net,
        status: 'FAILED',
        detail,
        attemptedAt: nowIso,
        acceptedParts: []
      });
      results.push(`${net}: failed (${detail})`);
      continue;
    }
    const previous = receiptMap.get(net);
    if (previous && (previous.status === 'UNCONFIRMED' ||
        (previous.retryAt && Date.parse(previous.retryAt) > Date.now()))) {
      anyFailure = true;
      results.push(net + ': ' + previous.detail);
      continue;
    }
    const currentPublished = priorPublished.get(net);
    // A confirmed delivery to the target account skips the destination, whether it is the current
    // result, history kept from before a reconnect to another account, or a delivery of this same
    // content recorded on a revision record.
    const existingReceipt = matchesTargetAccount(currentPublished)
      ? currentPublished
      : (priorAccountHistory.get(net) ?? []).find((h) => matchesTargetAccount(h)) ??
        (archivedPublished.get(net) ?? []).find((h) => matchesTargetAccount(h));
    supersededForNetwork.set(net, [
      ...(currentPublished ? [currentPublished] : []),
      ...(priorAccountHistory.get(net) ?? []),
      ...(archivedPublished.get(net) ?? [])
    ]);
    // VPS upload keys survive cover edits. The last successful thumbnail write for
    // this video determines whether an older receipt still describes its cover.
    let thumbnailVideoId: string | undefined;
    if (net === 'youtube' && existingReceipt?.providerPostId) {
      let latest: PostDeliveryResult | undefined;
      for (const record of [params.post, ...params.workspace.plannerPosts, ...params.workspace.deletedPosts]) {
        if (record.blogId !== params.post.blogId ||
            (record.id !== params.post.id && !record.id.startsWith(`${params.post.id}-rev-`))) continue;
        for (const { receipt } of expandAccountHistoryReceipts(record.deliveryResults)) {
          if (receipt.network !== net || receipt.status !== 'PUBLISHED' ||
              receipt.providerPostId !== existingReceipt.providerPostId || !matchesTargetAccount(receipt) ||
              !receipt.detail?.includes('custom thumbnail applied')) continue;
          if (!latest || Date.parse(receipt.attemptedAt) > Date.parse(latest.attemptedAt)) latest = receipt;
        }
      }
      const wantsThumbnail = params.post.media.some((m) => m.type === 'VIDEO' && m.customThumbnail && m.thumbnailUrl);
      if (latest ? latest.contentRevision !== currentContentRevision : wantsThumbnail) {
        thumbnailVideoId = existingReceipt.providerPostId;
      }
    }
    if (existingReceipt && !thumbnailVideoId) {
      if (existingReceipt !== currentPublished) receiptMap.delete(net);
      recordReceipt(existingReceipt);
      results.push(`${net}: already published (skipped duplicate)`);
      continue;
    }
    // No confirmed delivery for the target account: another account's receipt must not stay in the
    // active map, where its thread/story part IDs would be reused as this account's progress and
    // its PUBLISHED status would hide this account's failure.
    if (currentPublished) receiptMap.delete(net);

    currentDispatchAccountId = targetAccountId;
    const capCheck = validatePostDestinationCapabilities(params.post, net);
    if (!capCheck.ok) {
      anyFailure = true;
      recordReceipt({
        network: net,
        status: capCheck.status,
        detail: capCheck.detail,
        attemptedAt: nowIso,
        acceptedParts: [],
        unsupportedParts: capCheck.unsupportedParts.length > 0 ? capCheck.unsupportedParts : undefined
      });
      results.push(`${net}: ${capCheck.status.toLowerCase()} (${capCheck.detail})`);
      continue;
    }

    const storedCred: OAuthCredentialRow | null = await params.repo.getOAuthCredential(params.post.blogId, net);
    if (
      !storedCred?.accessToken ||
      storedCred.accessToken.startsWith('public:') ||
      storedCred.accessToken.startsWith('apikey:')
    ) {
      anyFailure = true;
      const detail = 'Missing connected write OAuth credential';
      recordReceipt({
        network: net,
        status: 'FAILED',
        detail,
        attemptedAt: nowIso,
        acceptedParts: []
      });
      results.push(`${net}: failed (${detail})`);
      continue;
    }

    const cred = await ensureFreshOAuthCredential({
      repo: params.repo,
      env: params.env,
      cred: storedCred
    });
    const actualAccountId = (cred.accountId || '').trim();
    currentDispatchAccountId = actualAccountId;
    // Partial progress recorded on a different account than the credential about to be used is
    // not resumable here (its part IDs belong to the other account's thread/story).
    const carriedProgress = receiptMap.get(net);
    const carriedProgressAccount = (carriedProgress?.accountId || '').trim();
    if (carriedProgress && carriedProgressAccount && actualAccountId && carriedProgressAccount !== actualAccountId) {
      receiptMap.delete(net);
    }
    if (expectedAccountId && actualAccountId !== expectedAccountId) {
      anyFailure = true;
      const detail = `Connected ${net} account changed since approval (expected ${expectedAccountId}, found ${actualAccountId || 'none'}); re-approve before publishing.`;
      recordReceipt({
        network: net,
        status: 'FAILED',
        detail,
        attemptedAt: nowIso,
        acceptedParts: []
      });
      results.push(`${net}: failed (${detail})`);
      continue;
    }
    await params.checkClaim?.();

    const attemptIso = new Date().toISOString();
    const effective = resolveEffectiveNetworkPayload(params.post, net);
    const effectiveText = effective.text;
    const effectiveFirstComment = effective.firstComment.trim();
    const override = effective.override;
    const imageItems = effective.media.filter((m) => m.type === 'IMAGE' && Boolean(m.url));
    const videoItems = effective.media.filter((m) => m.type === 'VIDEO' && Boolean(m.url));
    const docItems = effective.media.filter((m) => m.type === 'DOCUMENT' && Boolean(m.url));

    const pending = receiptMap.get(net);
    let jobId = pending?.providerJobId;
    const containers = { ...pending?.containerIds };
    let acceptedWrite = false;
    const attempts = (pending?.attempts ?? 0) + 1;
    const fetchWithTimeout = async (url: string, init: RequestInit = {}, timeout?: number) => {
      const response = await providerFetch(url, init, timeout);
      if (response.status === 429 && !acceptedWrite) {
        const raw = response.headers.get('retry-after')?.trim() || '';
        const delay = /^\d+$/.test(raw) ? Number(raw) * 1000 : Date.parse(raw) - Date.now();
        await response.body?.cancel();
        throw new RateLimited(Math.max(60_000 * 2 ** Math.min(4, attempts - 1), delay || 0));
      }
      if (response.ok && init.method === 'POST') acceptedWrite = true;
      return response;
    };
    const createContainer = async (key: string, url: string, init: RequestInit) => {
      if (containers[key]) return Response.json({ id: containers[key] });
      const res = await fetchWithTimeout(url, init);
      if (res.ok) {
        const data = await res.clone().json().catch(() => null) as { id?: string } | null;
        if (data?.id) containers[key] = data.id;
      }
      return res;
    };
    const recordFail = (detail: string) => {
      anyFailure = true;
      recordReceipt({
        network: net,
        status: 'FAILED',
        detail,
        attemptedAt: attemptIso,
        acceptedParts: []
      });
      results.push(`${net}: ${detail}`);
    };

    try {
      if (thumbnailVideoId && existingReceipt) {
        const url = videoItems[0]?.customThumbnail && videoItems[0].thumbnailUrl?.trim();
        if (!url) {
          recordFail('This video already has a custom thumbnail. Review the thumbnail in YouTube Studio.');
          continue;
        }
        const image = await loadMediaBytesForUpload(url, params.repo, params.env, 2 * 1024 * 1024);
        if ('error' in image) {
          recordFail(image.error);
          continue;
        }
        await params.checkClaim?.();
        const result = await uploadMediaBytes(
          `https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=${encodeURIComponent(thumbnailVideoId)}&uploadType=media`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${cred.accessToken}`,
              'Content-Type': image.contentType.startsWith('image/') ? image.contentType : 'image/jpeg'
            },
            body: image.bytes
          }
        );
        if (!result.ok) {
          recordFail(`YouTube thumbnail update failed (HTTP ${result.status})`);
          continue;
        }
        recordReceipt({ ...existingReceipt, attemptedAt: attemptIso, detail: 'YouTube custom thumbnail applied' });
        results.push('youtube: updated thumbnail on existing video');
      } else if (net === 'twitter') {
        const res = await fetchWithTimeout('https://api.twitter.com/2/tweets', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${cred.accessToken}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ text: effectiveText })
        });
        const body = (await res.json().catch(() => ({}))) as { data?: { id?: string } };
        if (!res.ok) {
          recordFail(`HTTP ${res.status}`);
        } else {
          recordReceipt({
            network: net,
            status: 'PUBLISHED',
            detail: 'Posted live',
            attemptedAt: attemptIso,
            providerPostId: body.data?.id,
            acceptedParts: capCheck.acceptedParts
          });
          results.push('twitter: posted live');
        }
      } else if (net === 'bluesky') {
        if (!cred.accountId) {
          recordFail('Connected Bluesky credential is missing account DID');
        } else {
          const res = await fetchWithTimeout('https://bsky.social/xrpc/com.atproto.repo.createRecord', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${cred.accessToken}`,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({
              repo: cred.accountId,
              collection: 'app.bsky.feed.post',
              record: {
                $type: 'app.bsky.feed.post',
                text: effectiveText,
                createdAt: attemptIso
              }
            })
          });
          const body = (await res.json().catch(() => ({}))) as { uri?: string; cid?: string };
          if (!res.ok) {
            recordFail(`HTTP ${res.status}`);
          } else {
            recordReceipt({
              network: net,
              status: 'PUBLISHED',
              detail: 'Posted live',
              attemptedAt: attemptIso,
              providerPostId: body.uri || body.cid,
              acceptedParts: capCheck.acceptedParts
            });
            results.push('bluesky: posted live');
          }
        }
      } else if (net === 'threads') {
        const parts = effective.threadParts.length > 0 ? effective.threadParts.slice(0, 11) : [effectiveText];
        const delayMs =
          Math.max(0, Math.min(5, Number(override.threadDelaySeconds) || 0)) * 1000;
        const existingThreadReceipt = receiptMap.get(net);
        const partIds = [...(existingThreadReceipt?.threadPartIds ?? [])];
        const rootAttemptIso =
          existingThreadReceipt?.threadRootAttemptedAt ||
          (partIds.length > 0 ? existingThreadReceipt?.attemptedAt : undefined) ||
          attemptIso;
        let thErr: string | null = null;

        for (let idx = partIds.length; idx < parts.length; idx += 1) {
          if (idx > 0 && delayMs > 0) {
            await sleepMs(delayMs);
          }
          if (idx > 0) await params.checkClaim?.();
          const partText = parts[idx];
          const qs = new URLSearchParams();
          if (idx === 0 && videoItems.length > 0) {
            qs.set('media_type', 'VIDEO');
            qs.set('video_url', videoItems[0].url);
          } else if (idx === 0 && imageItems.length > 0) {
            qs.set('media_type', 'IMAGE');
            qs.set('image_url', imageItems[0].url);
          } else {
            qs.set('media_type', 'TEXT');
          }
          qs.set('text', partText);
          if (idx > 0) {
            qs.set('reply_to_id', partIds[idx - 1]);
          }
          qs.set('access_token', cred.accessToken);

          const cRes = await fetchWithTimeout(
            `https://graph.threads.net/v1.0/me/threads?${qs.toString()}`,
            { method: 'POST' }
          );
          const cj = (await cRes.json().catch(() => ({}))) as { id?: string };
          if (!cRes.ok || !cj.id) {
            thErr = parts.length > 1
              ? `part ${idx + 1}/${parts.length} container HTTP ${cRes.status}`
              : `container HTTP ${cRes.status}`;
            break;
          }
          const pRes = await fetchWithTimeout(
            `https://graph.threads.net/v1.0/me/threads_publish?creation_id=${encodeURIComponent(cj.id)}&access_token=${encodeURIComponent(cred.accessToken)}`,
            { method: 'POST' }
          );
          const pj = (await pRes.json().catch(() => ({}))) as { id?: string };
          if (!pRes.ok) {
            thErr = parts.length > 1
              ? `part ${idx + 1}/${parts.length} publish HTTP ${pRes.status}`
              : `publish HTTP ${pRes.status}`;
            break;
          }
          partIds.push(pj.id || cj.id);
          if (partIds.length < parts.length) {
            recordReceipt({
              network: net,
              status: 'FAILED',
              detail: `Published ${partIds.length} of ${parts.length} thread parts`,
              attemptedAt: rootAttemptIso,
              threadPartIds: [...partIds],
              threadRootAttemptedAt: rootAttemptIso
            });
            await emitProgress();
          }
        }

        if (thErr) {
          recordFail(thErr);
        } else {
          const detail =
            parts.length > 1 ? `Posted live (${parts.length}-part thread)` : 'Posted live';
          recordReceipt({
            network: net,
            status: 'PUBLISHED',
            detail,
            attemptedAt: rootAttemptIso,
            providerPostId: partIds[0],
            threadPartIds: partIds,
            threadRootAttemptedAt: rootAttemptIso,
            acceptedParts: capCheck.acceptedParts,
            ...(capCheck.acceptedAttachmentIds.length
              ? { acceptedAttachmentIds: capCheck.acceptedAttachmentIds }
              : {})
          });
          results.push(parts.length > 1 ? `threads: posted ${parts.length}-part thread` : 'threads: posted live');
        }
      } else if (net === 'facebook') {
        if (!cred.accountId) {
          recordFail('Connected Facebook credential is missing Page ID');
        } else {
          let fbPostId: string | undefined;
          let fbErr: string | null = null;
          let fbDetail = 'Posted live';
          let fbStorySlideIds: string[] | undefined;
          let fbAttemptIso = attemptIso;
          const pageNode = encodeURIComponent(cred.accountId);
          const fbPlacement =
            override.fbPlacement ||
            (override.postFormat === 'STORY'
              ? 'STORY'
              : override.postFormat === 'REELS'
                ? 'REELS'
                : 'FEED');

          if (fbPlacement === 'STORY') {
            const fbStoryItems = effective.media
              .filter((m) => (m.type === 'IMAGE' || m.type === 'VIDEO') && Boolean(m.url))
              .slice(0, 10);
            if (fbStoryItems.length === 0) {
              fbErr = 'Facebook Story requires an image or video attachment';
            } else {
              const existingFbReceipt = receiptMap.get(net);
              const slideIds = [...(existingFbReceipt?.storySlideIds ?? [])];
              const rootAttemptIso =
                existingFbReceipt?.storyRootAttemptedAt ||
                (slideIds.length > 0 ? existingFbReceipt?.attemptedAt : undefined) ||
                attemptIso;
              fbAttemptIso = rootAttemptIso;

              for (let idx = slideIds.length; idx < fbStoryItems.length; idx += 1) {
                if (idx > 0) await params.checkClaim?.();
                const slideItem = fbStoryItems[idx];
                const slideLabel = fbStoryItems.length > 1 ? `slide ${idx + 1}/${fbStoryItems.length} ` : '';
                let slideId: string | undefined;

                if (slideItem.type === 'VIDEO') {
                  const startRes = await fetchWithTimeout(metaGraphUrl(`${pageNode}/video_stories`, params.env), {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                      upload_phase: 'start',
                      access_token: cred.accessToken
                    })
                  });
                  const startJson = (await startRes.json().catch(() => ({}))) as {
                    video_id?: string;
                    upload_url?: string;
                  };
                  if (!startRes.ok || !startJson.video_id || !startJson.upload_url) {
                    fbErr = `${slideLabel}video story start HTTP ${startRes.status}`;
                    break;
                  }
                  const upRes = await fetchWithTimeout(startJson.upload_url, {
                    method: 'POST',
                    headers: {
                      Authorization: `OAuth ${cred.accessToken}`,
                      file_url: slideItem.url
                    }
                  });
                  if (!upRes.ok) {
                    fbErr = `${slideLabel}video story upload HTTP ${upRes.status}`;
                    break;
                  }
                  const finRes = await fetchWithTimeout(
                    metaGraphUrl(`${pageNode}/video_stories`, params.env),
                    {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({
                        upload_phase: 'finish',
                        video_id: startJson.video_id,
                        access_token: cred.accessToken
                      })
                    }
                  );
                  const finJson = (await finRes.json().catch(() => ({}))) as {
                    post_id?: string;
                    success?: boolean;
                  };
                  if (!finRes.ok) {
                    fbErr = `${slideLabel}video story finish HTTP ${finRes.status}`;
                    break;
                  }
                  slideId = finJson.post_id || startJson.video_id;
                } else {
                  const pRes = await fetchWithTimeout(metaGraphUrl(`${pageNode}/photos`, params.env), {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                      url: slideItem.url,
                      published: false,
                      access_token: cred.accessToken
                    })
                  });
                  const pBody = (await pRes.json().catch(() => ({}))) as { id?: string };
                  if (!pRes.ok || !pBody.id) {
                    fbErr = `${slideLabel}story photo HTTP ${pRes.status}`;
                    break;
                  }
                  const sRes = await fetchWithTimeout(
                    metaGraphUrl(`${pageNode}/photo_stories`, params.env),
                    {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({
                        photo_id: pBody.id,
                        access_token: cred.accessToken
                      })
                    }
                  );
                  const sBody = (await sRes.json().catch(() => ({}))) as { post_id?: string; id?: string };
                  if (!sRes.ok) {
                    fbErr = `${slideLabel}photo story HTTP ${sRes.status}`;
                    break;
                  }
                  slideId = sBody.post_id || sBody.id || pBody.id;
                }

                slideIds.push(slideId || `fb-story-${idx + 1}`);
                if (slideIds.length < fbStoryItems.length) {
                  recordReceipt({
                    network: net,
                    status: 'FAILED',
                    detail: `Published ${slideIds.length} of ${fbStoryItems.length} Facebook Story slides`,
                    attemptedAt: rootAttemptIso,
                    storySlideIds: [...slideIds],
                    storyRootAttemptedAt: rootAttemptIso
                  });
                  await emitProgress();
                }
              }

              if (!fbErr) {
                fbPostId = slideIds[0];
                fbStorySlideIds = slideIds;
                fbDetail =
                  fbStoryItems.length > 1
                    ? `Posted live (${fbStoryItems.length}-slide Facebook Story)`
                    : fbStoryItems[0].type === 'VIDEO'
                      ? 'Posted live (Facebook Video Story)'
                      : 'Posted live (Facebook Photo Story)';
              }
            }
          } else if (fbPlacement === 'REELS') {
            if (videoItems.length === 0) {
              fbErr = 'Facebook Reels requires a video attachment';
            } else {
              const startRes = await fetchWithTimeout(metaGraphUrl(`${pageNode}/video_reels`, params.env), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  upload_phase: 'start',
                  access_token: cred.accessToken
                })
              });
              const startJson = (await startRes.json().catch(() => ({}))) as {
                video_id?: string;
                upload_url?: string;
              };
              if (!startRes.ok || !startJson.video_id || !startJson.upload_url) {
                fbErr = `reel start HTTP ${startRes.status}`;
              } else {
                const upRes = await fetchWithTimeout(startJson.upload_url, {
                  method: 'POST',
                  headers: {
                    Authorization: `OAuth ${cred.accessToken}`,
                    file_url: videoItems[0].url
                  }
                });
                if (!upRes.ok) {
                  fbErr = `reel upload HTTP ${upRes.status}`;
                } else {
                  const finRes = await fetchWithTimeout(
                    metaGraphUrl(`${pageNode}/video_reels`, params.env),
                    {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({
                        upload_phase: 'finish',
                        video_id: startJson.video_id,
                        video_state: 'PUBLISHED',
                        description: effectiveText,
                        access_token: cred.accessToken
                      })
                    }
                  );
                  const finJson = (await finRes.json().catch(() => ({}))) as {
                    post_id?: string;
                    video_id?: string;
                  };
                  if (!finRes.ok) fbErr = `reel finish HTTP ${finRes.status}`;
                  else {
                    fbPostId = finJson.post_id || finJson.video_id || startJson.video_id;
                    fbDetail = 'Posted live (Facebook Reel)';
                  }
                }
              }
            }
          } else if (videoItems.length > 0) {
            const res = await fetchWithTimeout(metaGraphUrl(`${pageNode}/videos`, params.env), {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                file_url: videoItems[0].url,
                description: effectiveText,
                access_token: cred.accessToken
              })
            });
            const body = (await res.json().catch(() => ({}))) as { id?: string };
            if (!res.ok) fbErr = `video HTTP ${res.status}`;
            else {
              fbPostId = body.id;
              fbDetail = 'Posted live (video)';
            }
          } else if (imageItems.length === 1) {
            const res = await fetchWithTimeout(metaGraphUrl(`${pageNode}/photos`, params.env), {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                url: imageItems[0].url,
                caption: effectiveText,
                published: true,
                access_token: cred.accessToken
              })
            });
            const body = (await res.json().catch(() => ({}))) as { id?: string; post_id?: string };
            if (!res.ok) fbErr = `photo HTTP ${res.status}`;
            else {
              fbPostId = body.post_id || body.id;
              fbDetail = 'Posted live (photo)';
            }
          } else if (imageItems.length > 1) {
            const attachedMedia: Array<{ media_fbid: string }> = [];
            for (let idx = 0; idx < imageItems.length; idx += 1) {
              const pRes = await fetchWithTimeout(metaGraphUrl(`${pageNode}/photos`, params.env), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  url: imageItems[idx].url,
                  published: false,
                  access_token: cred.accessToken
                })
              });
              const pBody = (await pRes.json().catch(() => ({}))) as { id?: string };
              if (!pRes.ok || !pBody.id) {
                fbErr = `photo ${idx + 1} HTTP ${pRes.status}`;
                break;
              }
              attachedMedia.push({ media_fbid: pBody.id });
            }
            if (!fbErr) {
              const res = await fetchWithTimeout(metaGraphUrl(`${pageNode}/feed`, params.env), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  message: effectiveText,
                  attached_media: attachedMedia,
                  access_token: cred.accessToken
                })
              });
              const body = (await res.json().catch(() => ({}))) as { id?: string; post_id?: string };
              if (!res.ok) fbErr = `HTTP ${res.status}`;
              else {
                fbPostId = body.id || body.post_id;
                fbDetail = `Posted live (${imageItems.length}-photo post)`;
              }
            }
          } else {
            const res = await fetchWithTimeout(metaGraphUrl(`${pageNode}/feed`, params.env), {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                message: effectiveText,
                access_token: cred.accessToken
              })
            });
            const body = (await res.json().catch(() => ({}))) as { id?: string; post_id?: string };
            if (!res.ok) fbErr = `HTTP ${res.status}`;
            else fbPostId = body.id || body.post_id;
          }

          if (fbErr) {
            recordFail(fbErr);
          } else {
            if (effectiveFirstComment && fbPlacement !== 'STORY' && fbPostId) {
              const cRes = await fetchWithTimeout(
                metaGraphUrl(`${encodeURIComponent(fbPostId)}/comments`, params.env),
                {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    message: effectiveFirstComment,
                    access_token: cred.accessToken
                  })
                }
              );
              if (!cRes.ok) {
                fbDetail += ` (first comment HTTP ${cRes.status})`;
              }
            }
            recordReceipt({
              network: net,
              status: 'PUBLISHED',
              detail: fbDetail,
              attemptedAt: fbAttemptIso,
              providerPostId: fbPostId,
              ...(fbStorySlideIds ? { storySlideIds: fbStorySlideIds, storyRootAttemptedAt: fbAttemptIso } : {}),
              acceptedParts: capCheck.acceptedParts,
              ...(capCheck.acceptedAttachmentIds.length
                ? { acceptedAttachmentIds: capCheck.acceptedAttachmentIds }
                : {})
            });
            results.push(
              fbStorySlideIds && fbStorySlideIds.length > 1
                ? `facebook: posted ${fbStorySlideIds.length}-slide story`
                : 'facebook: posted live'
            );
          }
        }
      } else if (net === 'instagram') {
        const placement =
          override.igPlacement ||
          (override.postFormat === 'STORY'
            ? 'STORY'
            : override.postFormat === 'REELS'
              ? 'REELS'
              : override.postFormat === 'FEED' || override.postFormat === 'CAROUSEL'
                ? 'FEED'
                : videoItems.length > 0
                  ? 'REELS'
                  : 'FEED');
        const collaborators = override.collaborators?.slice(0, 3);
        const orderedCarouselItems = effective.media.filter(
          (m) => (m.type === 'IMAGE' || m.type === 'VIDEO') && Boolean(m.url)
        );
        const totalMedia = orderedCarouselItems.length;

        if (!cred.accessToken.startsWith('igdirect:') && !cred.accountId) {
          recordFail('Connected Instagram credential is missing Business Account ID');
        } else if (totalMedia === 0) {
          recordFail('media attachment required by Instagram Graph API');
        } else if (placement === 'STORY') {
          const { rawToken, graphBase, targetNode } = resolveInstagramGraphContext(cred, params.env);
          const storyItems = orderedCarouselItems.slice(0, 10);
          const existingIgReceipt = receiptMap.get(net);
          const slideIds = [...(existingIgReceipt?.storySlideIds ?? [])];
          const rootAttemptIso =
            existingIgReceipt?.storyRootAttemptedAt ||
            (slideIds.length > 0 ? existingIgReceipt?.attemptedAt : undefined) ||
            attemptIso;
          let igStoryErr: string | null = null;

          for (let idx = slideIds.length; idx < storyItems.length; idx += 1) {
            if (idx > 0) await params.checkClaim?.();
            const slideItem = storyItems[idx];
            const slideLabel = storyItems.length > 1 ? `slide ${idx + 1}/${storyItems.length} ` : '';
            const storyBody: Record<string, unknown> = {
              media_type: 'STORIES',
              access_token: rawToken
            };
            if (slideItem.type === 'VIDEO') {
              storyBody.video_url = slideItem.url;
            } else {
              storyBody.image_url = slideItem.url;
            }
            const containerRes = await createContainer('slide-' + slideIds.length, `${graphBase}/${targetNode}/media`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(storyBody)
            });
            const containerJson = (await containerRes.json().catch(() => ({}))) as { id?: string };
            if (!containerRes.ok || !containerJson.id) {
              igStoryErr = `${slideLabel}story container error HTTP ${containerRes.status}`;
              break;
            }
            if (slideItem.type === 'VIDEO') {
              const poll = await pollInstagramVideoContainer({
                graphBase,
                creationId: containerJson.id,
                rawToken
              });
              if (!poll.ok) {
                igStoryErr = `${slideLabel}${poll.detail}`;
                break;
              }
            }
            const pubRes = await fetchWithTimeout(`${graphBase}/${targetNode}/media_publish`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                creation_id: containerJson.id,
                access_token: rawToken
              })
            });
            const pubJson = (await pubRes.json().catch(() => ({}))) as { id?: string };
            if (!pubRes.ok) {
              igStoryErr = `${slideLabel}publish HTTP ${pubRes.status}`;
              break;
            }
            if (!pubJson.id) throw new Error('Missing provider post ID');
            slideIds.push(pubJson.id);
            if (slideIds.length < storyItems.length) {
              recordReceipt({
                network: net,
                status: 'FAILED',
                detail: `Published ${slideIds.length} of ${storyItems.length} Instagram Story slides`,
                attemptedAt: rootAttemptIso,
                storySlideIds: [...slideIds],
                storyRootAttemptedAt: rootAttemptIso
              });
              await emitProgress();
            }
          }

          if (igStoryErr) {
            recordFail(igStoryErr);
          } else {
            const successDetail =
              storyItems.length > 1 ? `Posted live (${storyItems.length}-slide Story)` : 'Posted live (Story)';
            recordReceipt({
              network: net,
              status: 'PUBLISHED',
              detail: successDetail,
              attemptedAt: rootAttemptIso,
              providerPostId: slideIds[0],
              storySlideIds: slideIds,
              storyRootAttemptedAt: rootAttemptIso,
              acceptedParts: capCheck.acceptedParts,
              ...(capCheck.acceptedAttachmentIds.length
                ? { acceptedAttachmentIds: capCheck.acceptedAttachmentIds }
                : {})
            });
            results.push(
              storyItems.length > 1
                ? `instagram: posted ${storyItems.length}-slide story`
                : 'instagram: posted live'
            );
          }
        } else {
          const { rawToken, graphBase, targetNode } = resolveInstagramGraphContext(cred, params.env);
          let creationId: string | null = null;
          let igError: string | null = null;
          let needsVideoPoll = false;
          let successDetail = 'Posted live';

          if (placement === 'FEED' && totalMedia >= 2) {
            // Real Instagram Carousel flow (2-10 images and/or videos): child containers -> CAROUSEL parent -> media_publish
            const childIds: string[] = [];
            const cappedItems = orderedCarouselItems.slice(0, 10);
            for (let idx = 0; idx < cappedItems.length; idx += 1) {
              const item = cappedItems[idx];
              const childBody: Record<string, unknown> =
                item.type === 'VIDEO'
                  ? {
                      media_type: 'VIDEO',
                      video_url: item.url,
                      is_carousel_item: true,
                      access_token: rawToken
                    }
                  : {
                      image_url: item.url,
                      is_carousel_item: true,
                      access_token: rawToken
                    };
              const childRes = await createContainer('child-' + idx, `${graphBase}/${targetNode}/media`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(childBody)
              });
              const childJson = (await childRes.json().catch(() => ({}))) as { id?: string };
              if (!childRes.ok || !childJson.id) {
                igError = `carousel item ${idx + 1} container error HTTP ${childRes.status}`;
                break;
              }
              if (item.type === 'VIDEO') {
                const poll = await pollInstagramVideoContainer({
                  graphBase,
                  creationId: childJson.id,
                  rawToken
                });
                if (!poll.ok) {
                  igError = `carousel video ${idx + 1}: ${poll.detail}`;
                  break;
                }
              }
              childIds.push(childJson.id);
            }

            if (!igError) {
              const parentRes = await fetchWithTimeout(`${graphBase}/${targetNode}/media`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  media_type: 'CAROUSEL',
                  children: childIds.join(','),
                  caption: effectiveText,
                  ...(collaborators?.length ? { collaborators } : {}),
                  access_token: rawToken
                })
              });
              const parentJson = (await parentRes.json().catch(() => ({}))) as { id?: string };
              if (!parentRes.ok || !parentJson.id) {
                igError = `carousel container error HTTP ${parentRes.status}`;
              } else {
                creationId = parentJson.id;
                successDetail = `Posted live (${cappedItems.length}-item carousel)`;
              }
            }
          } else if (videoItems.length > 0) {
            const leadVideo = videoItems[0];
            const reelBody: Record<string, unknown> = {
              media_type: 'REELS',
              video_url: leadVideo.url,
              caption: effectiveText,
              access_token: rawToken,
              ...(collaborators?.length ? { collaborators } : {})
            };
            const reelCoverUrl =
              leadVideo.customThumbnail && typeof leadVideo.thumbnailUrl === 'string'
                ? leadVideo.thumbnailUrl.trim()
                : '';
            if (reelCoverUrl && /^https:\/\//i.test(reelCoverUrl)) {
              reelBody.cover_url = reelCoverUrl;
            } else if (
              typeof leadVideo.coverOffsetMs === 'number' &&
              Number.isFinite(leadVideo.coverOffsetMs) &&
              leadVideo.coverOffsetMs >= 0
            ) {
              reelBody.thumb_offset = Math.round(leadVideo.coverOffsetMs);
            }
            const containerRes = await createContainer('reel', `${graphBase}/${targetNode}/media`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(reelBody)
            });
            const containerJson = (await containerRes.json().catch(() => ({}))) as { id?: string };
            if (!containerRes.ok || !containerJson.id) {
              igError = `reels container error HTTP ${containerRes.status}`;
            } else {
              creationId = containerJson.id;
              needsVideoPoll = true;
              successDetail = collaborators?.length
                ? `Posted live (Reel, ${collaborators.length} collaborator${collaborators.length > 1 ? 's' : ''})`
                : 'Posted live (Reel)';
            }
          } else if (imageItems.length === 1) {
            const containerRes = await fetchWithTimeout(`${graphBase}/${targetNode}/media`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                image_url: imageItems[0].url,
                caption: effectiveText,
                ...(collaborators?.length ? { collaborators } : {}),
                access_token: rawToken
              })
            });
            const containerJson = (await containerRes.json().catch(() => ({}))) as { id?: string };
            if (!containerRes.ok || !containerJson.id) {
              igError = `container error HTTP ${containerRes.status}`;
            } else {
              creationId = containerJson.id;
              if (collaborators?.length) {
                successDetail = `Posted live (${collaborators.length} collaborator${collaborators.length > 1 ? 's' : ''})`;
              }
            }
          } else {
            // Fallback carousel for 2-10 images when placement defaulted
            const childIds: string[] = [];
            for (let idx = 0; idx < imageItems.length; idx += 1) {
              const childRes = await fetchWithTimeout(`${graphBase}/${targetNode}/media`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  image_url: imageItems[idx].url,
                  is_carousel_item: true,
                  access_token: rawToken
                })
              });
              const childJson = (await childRes.json().catch(() => ({}))) as { id?: string };
              if (!childRes.ok || !childJson.id) {
                igError = `carousel item ${idx + 1} container error HTTP ${childRes.status}`;
                break;
              }
              childIds.push(childJson.id);
            }

            if (!igError) {
              const parentRes = await fetchWithTimeout(`${graphBase}/${targetNode}/media`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  media_type: 'CAROUSEL',
                  children: childIds.join(','),
                  caption: effectiveText,
                  ...(collaborators?.length ? { collaborators } : {}),
                  access_token: rawToken
                })
              });
              const parentJson = (await parentRes.json().catch(() => ({}))) as { id?: string };
              if (!parentRes.ok || !parentJson.id) {
                igError = `carousel container error HTTP ${parentRes.status}`;
              } else {
                creationId = parentJson.id;
                successDetail = `Posted live (${imageItems.length}-image carousel)`;
              }
            }
          }

          if (!igError && creationId && needsVideoPoll) {
            const poll = await pollInstagramVideoContainer({ graphBase, creationId, rawToken });
            if (!poll.ok) igError = poll.detail;
          }

          if (igError || !creationId) {
            recordFail(igError || 'Instagram container creation failed');
          } else {
            const pubRes = await fetchWithTimeout(`${graphBase}/${targetNode}/media_publish`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                creation_id: creationId,
                access_token: rawToken
              })
            });
            const pubJson = (await pubRes.json().catch(() => ({}))) as { id?: string };
            if (!pubRes.ok) {
              recordFail(`publish HTTP ${pubRes.status}`);
            } else {
              const publishedId = pubJson.id;
              if (!publishedId) throw new Error('Missing provider post ID');
              if (effectiveFirstComment && publishedId) {
                const fcRes = await fetchWithTimeout(
                  `${graphBase}/${encodeURIComponent(publishedId)}/comments`,
                  {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                      message: effectiveFirstComment,
                      access_token: rawToken
                    })
                  }
                );
                if (!fcRes.ok) {
                  successDetail += ` (first comment HTTP ${fcRes.status})`;
                }
              }
              recordReceipt({
                network: net,
                status: 'PUBLISHED',
                detail: successDetail,
                attemptedAt: attemptIso,
                providerPostId: publishedId,
                acceptedParts: capCheck.acceptedParts,
                acceptedAttachmentIds: capCheck.acceptedAttachmentIds
              });
              results.push(
                imageItems.length > 1 && placement === 'FEED'
                  ? `instagram: posted ${imageItems.length}-image carousel`
                  : `instagram: ${successDetail.toLowerCase()}`
              );
            }
          }
        }
      } else if (net === 'linkedin') {
        if (!cred.accountId) {
          recordFail('Connected LinkedIn credential is missing member URN ID');
        } else if (docItems.length > 0 || imageItems.length > 0) {
          const isPdf = docItems.length > 0;
          const mediaItem = isPdf ? docItems[0] : imageItems[0];
          const loaded = await loadMediaBytesForUpload(mediaItem.url, params.repo, params.env);
          if ('error' in loaded) {
            recordFail(loaded.error);
          } else {
            const authorUrn = toLinkedInAuthorUrn(cred.accountId);
            const liVersion = params.env?.LINKEDIN_API_VERSION || '202504';
            const restHeaders = {
              Authorization: `Bearer ${cred.accessToken}`,
              'Content-Type': 'application/json',
              'X-Restli-Protocol-Version': '2.0.0',
              'LinkedIn-Version': liVersion
            };
            const initUrl = isPdf
              ? 'https://api.linkedin.com/rest/documents?action=initializeUpload'
              : 'https://api.linkedin.com/rest/images?action=initializeUpload';
            const initRes = await fetchWithTimeout(initUrl, {
              method: 'POST',
              headers: restHeaders,
              body: JSON.stringify({ initializeUploadRequest: { owner: authorUrn } })
            });
            const initJson = (await initRes.json().catch(() => ({}))) as {
              value?: { uploadUrl?: string; document?: string; image?: string };
            };
            const uploadUrl = initJson.value?.uploadUrl;
            const mediaUrn = isPdf ? initJson.value?.document : initJson.value?.image;
            if (!initRes.ok || !uploadUrl || !mediaUrn) {
              recordFail(`${isPdf ? 'document' : 'image'} init HTTP ${initRes.status}`);
            } else {
              const putRes = await uploadMediaBytes(uploadUrl, {
                method: 'PUT',
                headers: {
                  Authorization: `Bearer ${cred.accessToken}`,
                  'Content-Type': isPdf ? 'application/pdf' : loaded.contentType
                },
                body: loaded.bytes
              });
              if (!putRes.ok) {
                recordFail(`${isPdf ? 'document' : 'image'} upload HTTP ${putRes.status}`);
              } else {
                const postBody = {
                  author: authorUrn,
                  commentary: effectiveText,
                  visibility: 'PUBLIC',
                  distribution: {
                    feedDistribution: 'MAIN_FEED',
                    targetEntities: [],
                    thirdPartyDistributionChannels: []
                  },
                  content: {
                    media: {
                      id: mediaUrn,
                      title:
                        override.title ||
                        mediaItem.title ||
                        (isPdf ? 'Carousel Document' : 'Image Attachment')
                    }
                  },
                  lifecycleState: 'PUBLISHED',
                  isReshareDisabledByAuthor: false
                };
                const postRes = await fetchWithTimeout('https://api.linkedin.com/rest/posts', {
                  method: 'POST',
                  headers: restHeaders,
                  body: JSON.stringify(postBody)
                });
                const postJson = (await postRes.json().catch(() => ({}))) as { id?: string };
                if (!postRes.ok) {
                  recordFail(`HTTP ${postRes.status}`);
                } else {
                  const detail = isPdf ? 'Posted live (PDF carousel)' : 'Posted live (image)';
                  recordReceipt({
                    network: net,
                    status: 'PUBLISHED',
                    detail,
                    attemptedAt: attemptIso,
                    providerPostId: postRes.headers.get('x-restli-id') || postJson.id,
                    acceptedParts: capCheck.acceptedParts,
                    acceptedAttachmentIds: capCheck.acceptedAttachmentIds
                  });
                  results.push(`linkedin: ${detail.toLowerCase()}`);
                }
              }
            }
          }
        } else {
          const res = await fetchWithTimeout('https://api.linkedin.com/v2/ugcPosts', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${cred.accessToken}`,
              'Content-Type': 'application/json',
              'X-Restli-Protocol-Version': '2.0.0'
            },
            body: JSON.stringify({
              author: toLinkedInAuthorUrn(cred.accountId),
              lifecycleState: 'PUBLISHED',
              specificContent: {
                'com.linkedin.ugc.ShareContent': {
                  shareCommentary: { text: effectiveText },
                  shareMediaCategory: 'NONE'
                }
              },
              visibility: { 'com.linkedin.ugc.MemberNetworkVisibility': 'PUBLIC' }
            })
          });
          const body = (await res.json().catch(() => ({}))) as { id?: string };
          if (!res.ok) {
            recordFail(`HTTP ${res.status}`);
          } else {
            recordReceipt({
              network: net,
              status: 'PUBLISHED',
              detail: 'Posted live',
              attemptedAt: attemptIso,
              providerPostId: res.headers.get('x-restli-id') || body.id,
              acceptedParts: capCheck.acceptedParts
            });
            results.push('linkedin: posted live');
          }
        }
      } else if (net === 'tiktok') {
        const mode = override.mode || 'DIRECT_POST';
        const isDraft = mode === 'DRAFT_INBOX';
        const confirmTikTok = async (id?: string) => {
          if (!id) throw new Error('Missing provider post ID');
          jobId = id;
          const res = await providerFetch('https://open.tiktokapis.com/v2/post/publish/status/fetch/', {
            method: 'POST', headers: { Authorization: 'Bearer ' + cred.accessToken, 'Content-Type': 'application/json' },
            body: JSON.stringify({ publish_id: id })
          }).catch(() => null);
          const json = res?.ok ? await res.json().catch(() => null) as {
            data?: { status?: string; publicaly_available_post_id?: Array<string | number>; publicly_available_post_id?: Array<string | number> }
          } | null : null;
          const data = json?.data;
          if (data?.status === 'FAILED') return recordFail('TikTok rejected the upload.');
          const postId = data?.publicaly_available_post_id?.[0] ?? data?.publicly_available_post_id?.[0];
          if (isDraft) {
            if (data?.status !== 'SEND_TO_USER_INBOX' && data?.status !== 'PUBLISH_COMPLETE') throw new Processing();
            recordReceipt({
              network: net, status: 'PUBLISHED', detail: 'Sent to TikTok creator inbox',
              attemptedAt: attemptIso, providerPostId: String(postId || id),
              acceptedParts: capCheck.acceptedParts, acceptedAttachmentIds: capCheck.acceptedAttachmentIds
            });
            results.push('tiktok: sent to creator inbox');
            return;
          }
          if (data?.status !== 'PUBLISH_COMPLETE' || !postId) throw new Processing();
          recordReceipt({
            network: net, status: 'PUBLISHED', detail: 'TikTok confirmed publication',
            attemptedAt: attemptIso, providerPostId: String(postId),
            acceptedParts: capCheck.acceptedParts, acceptedAttachmentIds: capCheck.acceptedAttachmentIds
          });
          results.push('tiktok: publication confirmed');
        };
        if (jobId) {
          await confirmTikTok(jobId);
          await emitProgress();
          continue;
        }
        const privacy =
          override.privacyLevel === 'PUBLIC_TO_EVERYONE' ||
          override.privacyLevel === 'MUTUAL_FOLLOW_FRIENDS' ||
          override.privacyLevel === 'FOLLOWER_OF_CREATOR' ||
          override.privacyLevel === 'SELF_ONLY'
            ? override.privacyLevel
            : 'SELF_ONLY';

        if (videoItems.length === 0 && imageItems.length === 0) {
          recordFail('TikTok requires at least 1 video or image attachment');
        } else if (videoItems.length > 0) {
          const endpoint = isDraft
            ? 'https://open.tiktokapis.com/v2/post/publish/inbox/video/init/'
            : 'https://open.tiktokapis.com/v2/post/publish/video/init/';
          const payload = isDraft
            ? {
                source_info: {
                  source: 'PULL_FROM_URL',
                  video_url: videoItems[0].url
                }
              }
            : {
                post_info: {
                  title: effectiveText.slice(0, 2200),
                  privacy_level: privacy,
                  disable_comment: Boolean(override.disableComment),
                  disable_duet: Boolean(override.disableDuet),
                  disable_stitch: Boolean(override.disableStitch),
                  ...(typeof videoItems[0].coverOffsetMs === 'number' &&
                  Number.isFinite(videoItems[0].coverOffsetMs) &&
                  videoItems[0].coverOffsetMs >= 0
                    ? { video_cover_timestamp_ms: Math.round(videoItems[0].coverOffsetMs) }
                    : {})
                },
                source_info: {
                  source: 'PULL_FROM_URL',
                  video_url: videoItems[0].url
                }
              };
          const res = await fetchWithTimeout(endpoint, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${cred.accessToken}`,
              'Content-Type': 'application/json; charset=UTF-8'
            },
            body: JSON.stringify(payload)
          });
          const body = (await res.json().catch(() => ({}))) as {
            data?: { publish_id?: string };
            error?: { code?: string; message?: string };
          };
          const apiErr = body.error?.code && body.error.code !== 'ok';
          if (!res.ok || apiErr) {
            recordFail(body.error?.message || body.error?.code || `HTTP ${res.status}`);
          } else {
            await confirmTikTok(body.data?.publish_id);
          }
        } else {
          const res = await fetchWithTimeout(
            'https://open.tiktokapis.com/v2/post/publish/content/init/',
            {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${cred.accessToken}`,
                'Content-Type': 'application/json; charset=UTF-8'
              },
              body: JSON.stringify({
                post_info: {
                  title: (override.title || effectiveText.split(/\r?\n/)[0] || '').slice(0, 90),
                  description: effectiveText.slice(0, 4000),
                  privacy_level: privacy,
                  disable_comment: Boolean(override.disableComment),
                  auto_add_music: true
                },
                source_info: {
                  source: 'PULL_FROM_URL',
                  photo_cover_index: 0,
                  photo_images: imageItems.slice(0, 35).map((img) => img.url)
                },
                post_mode: isDraft ? 'MEDIA_UPLOAD' : 'DIRECT_POST',
                media_type: 'PHOTO'
              })
            }
          );
          const body = (await res.json().catch(() => ({}))) as {
            data?: { publish_id?: string };
            error?: { code?: string; message?: string };
          };
          const apiErr = body.error?.code && body.error.code !== 'ok';
          if (!res.ok || apiErr) {
            recordFail(body.error?.message || body.error?.code || `HTTP ${res.status}`);
          } else {
            await confirmTikTok(body.data?.publish_id);
          }
        }
      } else if (net === 'youtube') {
        if (videoItems.length === 0) {
          recordFail('YouTube publishing requires a video attachment');
        } else {
          const rawTitle = (
            override.title ||
            effectiveText.split(/\r?\n/)[0] ||
            'Untitled Video'
          ).trim();
          const withShortTag =
            override.isShort && !/#shorts\b/i.test(rawTitle)
              ? `${rawTitle.slice(0, 92)} #Shorts`
              : rawTitle.slice(0, 100);
          const rawDesc = (override.description || effectiveText).trim();
          const privacyStatus =
            override.privacyLevel === 'public' ||
            override.privacyLevel === 'unlisted' ||
            override.privacyLevel === 'private'
              ? override.privacyLevel
              : 'private';

          // Delegate VPS-hosted videos straight to voutio-media chunked disk streamer (supports up to 1 GB, zero Worker RAM)
          let vpsMediaId: string | null = null;
          if (resolveVpsMediaConfig(params.env)) {
            vpsMediaId = extractVpsMediaIdFromUrl(videoItems[0].url, params.env);
            if (!vpsMediaId) {
              const internalMatch = videoItems[0].url.match(/\/api\/v2\/media\/(med_[a-zA-Z0-9_-]+)(?:\?.*)?$/);
              if (internalMatch) {
                const assetRow = await params.repo.getMediaAsset(internalMatch[1]);
                if (assetRow?.r2Key.startsWith('vps:')) {
                  vpsMediaId = assetRow.id;
                }
              }
            }
          }

          if (vpsMediaId) {
            const channelScope = cred.accountId?.trim() || 'unscoped';
            const streamed = await uploadVpsVideoToYoutube(params.env, {
              mediaId: vpsMediaId,
              accessToken: cred.accessToken,
              title: rawTitle,
              description: rawDesc.slice(0, 5000),
              privacyStatus,
              isShort: Boolean(override.isShort),
              categoryId: '22',
              uploadKey: `${params.post.blogId}/${channelScope}/${params.post.id}/${stableUploadInputDigest}`
            });
            if (!streamed.ok) {
              recordFail(streamed.error);
            } else {
              let detail = override.isShort
                ? `Stream-uploaded YouTube Short via VPS (${privacyStatus}, ${streamed.data.chunksUploaded} chunks)`
                : `Stream-uploaded YouTube video via VPS (${privacyStatus}, ${streamed.data.chunksUploaded} chunks)`;
              const ytStreamThumbUrl =
                videoItems[0].customThumbnail && typeof videoItems[0].thumbnailUrl === 'string'
                  ? videoItems[0].thumbnailUrl.trim()
                  : '';
              if (streamed.data.id && ytStreamThumbUrl) {
                const thumbLoaded = await loadMediaBytesForUpload(
                  ytStreamThumbUrl,
                  params.repo,
                  params.env,
                  2 * 1024 * 1024
                );
                if (!('error' in thumbLoaded)) {
                  const thumbRes = await uploadMediaBytes(
                    `https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=${encodeURIComponent(streamed.data.id)}&uploadType=media`,
                    {
                      method: 'POST',
                      headers: {
                        Authorization: `Bearer ${cred.accessToken}`,
                        'Content-Type': thumbLoaded.contentType.startsWith('image/')
                          ? thumbLoaded.contentType
                          : 'image/jpeg'
                      },
                      body: thumbLoaded.bytes
                    }
                  );
                  detail += thumbRes.ok
                    ? ', custom thumbnail applied'
                    : ` (custom thumbnail HTTP ${thumbRes.status})`;
                }
              }
              recordReceipt({
                network: net,
                status: 'PUBLISHED',
                detail,
                attemptedAt: attemptIso,
                providerPostId: streamed.data.id || undefined,
                acceptedParts: capCheck.acceptedParts,
                acceptedAttachmentIds: capCheck.acceptedAttachmentIds
              });
              results.push(`youtube: ${detail.toLowerCase()}`);
            }
          } else {
            const loaded = await loadMediaBytesForUpload(
              videoItems[0].url,
              params.repo,
              params.env,
              64 * 1024 * 1024
            );
            if ('error' in loaded) {
              recordFail(loaded.error);
            } else {
              const initRes = await fetchWithTimeout(
                'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status',
                {
                  method: 'POST',
                  headers: {
                    Authorization: `Bearer ${cred.accessToken}`,
                    'Content-Type': 'application/json; charset=UTF-8',
                    'X-Upload-Content-Type': loaded.contentType.startsWith('video/')
                      ? loaded.contentType
                      : 'video/mp4',
                    'X-Upload-Content-Length': String(loaded.bytes.byteLength)
                  },
                  body: JSON.stringify({
                    snippet: {
                      title: withShortTag,
                      description: rawDesc.slice(0, 5000),
                      categoryId: '22'
                    },
                    status: {
                      privacyStatus,
                      selfDeclaredMadeForKids: false
                    }
                  })
                }
              );
              const uploadSessionUrl = initRes.headers.get('location');
              if (!initRes.ok || !uploadSessionUrl) {
                recordFail(`resumable init HTTP ${initRes.status}`);
              } else {
                const putRes = await uploadMediaBytes(uploadSessionUrl, {
                  method: 'PUT',
                  headers: {
                    Authorization: `Bearer ${cred.accessToken}`,
                    'Content-Type': loaded.contentType.startsWith('video/')
                      ? loaded.contentType
                      : 'video/mp4',
                    'Content-Length': String(loaded.bytes.byteLength)
                  },
                  body: loaded.bytes
                });
                const putJson = (await putRes.json().catch(() => ({}))) as { id?: string };
                if (!putRes.ok) {
                  recordFail(`video upload HTTP ${putRes.status}`);
                } else if (typeof putJson.id !== 'string' || !putJson.id.trim()) {
                  recordFail('YouTube did not confirm the upload with a video ID.');
                } else {
                  let detail = override.isShort
                    ? `Uploaded YouTube Short (${privacyStatus})`
                    : `Uploaded YouTube video (${privacyStatus})`;
                  const ytDirectThumbUrl =
                    videoItems[0].customThumbnail && typeof videoItems[0].thumbnailUrl === 'string'
                      ? videoItems[0].thumbnailUrl.trim()
                      : '';
                  if (putJson.id && ytDirectThumbUrl) {
                    const thumbLoaded = await loadMediaBytesForUpload(
                      ytDirectThumbUrl,
                      params.repo,
                      params.env,
                      2 * 1024 * 1024
                    );
                    if (!('error' in thumbLoaded)) {
                      const thumbRes = await uploadMediaBytes(
                        `https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=${encodeURIComponent(putJson.id)}&uploadType=media`,
                        {
                          method: 'POST',
                          headers: {
                            Authorization: `Bearer ${cred.accessToken}`,
                            'Content-Type': thumbLoaded.contentType.startsWith('image/')
                              ? thumbLoaded.contentType
                              : 'image/jpeg'
                          },
                          body: thumbLoaded.bytes
                        }
                      );
                      detail += thumbRes.ok
                        ? ', custom thumbnail applied'
                        : ` (custom thumbnail HTTP ${thumbRes.status})`;
                    }
                  }
                  recordReceipt({
                    network: net,
                    status: 'PUBLISHED',
                    detail,
                    attemptedAt: attemptIso,
                    providerPostId: putJson.id,
                    acceptedParts: capCheck.acceptedParts,
                    acceptedAttachmentIds: capCheck.acceptedAttachmentIds
                  });
                  results.push(`youtube: ${detail.toLowerCase()}`);
                }
              }
            }
          }
        }
      } else if (net === 'pinterest') {
        const boardId = (override.boardId || cred.accountId || '').trim();
        if (!boardId) {
          recordFail('Pinterest publishing requires a boardId override or connected board ID');
        } else if (imageItems.length === 0) {
          recordFail('Pinterest publishing requires at least 1 image attachment');
        } else {
          const pinTitle = (override.title || effectiveText.split(/\r?\n/)[0] || '').slice(0, 100);
          const pinDesc = effectiveText.slice(0, 800);
          const mediaSource =
            imageItems.length === 1
              ? { source_type: 'image_url', url: imageItems[0].url }
              : {
                  source_type: 'multiple_image_urls',
                  index: 0,
                  items: imageItems.slice(0, 5).map((img) => ({
                    url: img.url,
                    title: pinTitle,
                    description: pinDesc,
                    ...(override.link ? { link: override.link } : {})
                  }))
                };
          const res = await fetchWithTimeout('https://api.pinterest.com/v5/pins', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${cred.accessToken}`,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({
              board_id: boardId,
              title: pinTitle,
              description: pinDesc,
              ...(override.link ? { link: override.link } : {}),
              media_source: mediaSource
            })
          });
          const body = (await res.json().catch(() => ({}))) as { id?: string; message?: string };
          if (!res.ok) {
            recordFail(body.message || `HTTP ${res.status}`);
          } else {
            const detail =
              imageItems.length > 1
                ? `Posted live (${imageItems.length}-image pin carousel)`
                : 'Posted live (Pin)';
            recordReceipt({
              network: net,
              status: 'PUBLISHED',
              detail,
              attemptedAt: attemptIso,
              providerPostId: body.id,
              acceptedParts: capCheck.acceptedParts,
              acceptedAttachmentIds: capCheck.acceptedAttachmentIds
            });
            results.push(`pinterest: ${detail.toLowerCase()}`);
          }
        }
      } else if (net === 'telegram') {
        const botToken = cred.accessToken.startsWith('tgbot:')
          ? cred.accessToken.slice('tgbot:'.length)
          : cred.accessToken;
        const chatId = (override.chatId || cred.accountId || '').trim();
        if (!botToken || !chatId) {
          recordFail('Connected Telegram credential is missing bot token or chat ID');
        } else {
          const apiBase = `https://api.telegram.org/bot${encodeURIComponent(botToken)}`;
          const parseField = override.parseMode ? { parse_mode: override.parseMode } : {};
          const groupMedia = [...imageItems, ...videoItems].slice(0, 10);
          let tgMethod = 'sendMessage';
          let tgPayload: Record<string, unknown>;

          if (docItems.length > 0 && groupMedia.length === 0) {
            tgMethod = 'sendDocument';
            tgPayload = {
              chat_id: chatId,
              document: docItems[0].url,
              caption: effectiveText.slice(0, 1024),
              ...parseField
            };
          } else if (groupMedia.length > 1) {
            tgMethod = 'sendMediaGroup';
            tgPayload = {
              chat_id: chatId,
              media: groupMedia.map((m, idx) => ({
                type: m.type === 'VIDEO' ? 'video' : 'photo',
                media: m.url,
                ...(idx === 0 && effectiveText
                  ? { caption: effectiveText.slice(0, 1024), ...parseField }
                  : {})
              }))
            };
          } else if (videoItems.length === 1) {
            tgMethod = 'sendVideo';
            tgPayload = {
              chat_id: chatId,
              video: videoItems[0].url,
              caption: effectiveText.slice(0, 1024),
              ...parseField
            };
          } else if (imageItems.length === 1) {
            tgMethod = 'sendPhoto';
            tgPayload = {
              chat_id: chatId,
              photo: imageItems[0].url,
              caption: effectiveText.slice(0, 1024),
              ...parseField
            };
          } else {
            tgMethod = 'sendMessage';
            tgPayload = {
              chat_id: chatId,
              text: effectiveText.slice(0, 4096),
              ...parseField
            };
          }

          const res = await fetchWithTimeout(`${apiBase}/${tgMethod}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(tgPayload)
          });
          type TelegramMessage = { message_id?: number; chat?: { id?: number } };
          const body = (await res.json().catch(() => ({}))) as {
            ok?: boolean;
            description?: string;
            result?: TelegramMessage | TelegramMessage[];
          };
          if (!res.ok || body.ok === false) {
            recordFail(body.description || `HTTP ${res.status}`);
          } else {
            const message = Array.isArray(body.result) ? body.result[0] : body.result;
            const msgId = message?.message_id;
            recordReceipt({
              network: net,
              status: 'PUBLISHED',
              detail: `Posted live (${tgMethod})`,
              attemptedAt: attemptIso,
              providerPostId: msgId !== undefined ? String(msgId) : undefined,
              telegramChatId: message?.chat?.id !== undefined ? String(message.chat.id) : chatId,
              acceptedParts: capCheck.acceptedParts,
              ...(capCheck.acceptedAttachmentIds.length
                ? { acceptedAttachmentIds: capCheck.acceptedAttachmentIds }
                : {})
            });
            results.push(`telegram: posted live (${tgMethod})`);
          }
        }
      } else if (net === 'discord') {
        const rawWebhook = cred.accessToken.startsWith('dcwh:')
          ? cred.accessToken.slice('dcwh:'.length)
          : cred.accessToken;
        const parsedWh = parseDiscordWebhookUrl(rawWebhook);
        if (!parsedWh) {
          recordFail('Connected Discord credential is not a valid official webhook URL');
        } else {
          const embeds: Array<Record<string, unknown>> = [];
          if (override.embedTitle || imageItems.length > 0) {
            embeds.push({
              ...(override.embedTitle ? { title: override.embedTitle } : {}),
              ...(override.embedTitle ? { description: effectiveText.slice(0, 4096) } : {}),
              ...(override.embedColor !== undefined ? { color: override.embedColor } : { color: 0x10b981 }),
              ...(imageItems[0] ? { image: { url: imageItems[0].url } } : {})
            });
            for (const extraImg of imageItems.slice(1, 10)) {
              embeds.push({ image: { url: extraImg.url } });
            }
          }
          const extraLinks = [...videoItems, ...docItems].map((m) => m.url);
          const baseContent = override.embedTitle ? '' : effectiveText;
          const content = [baseContent, ...extraLinks].filter(Boolean).join('\n').slice(0, 2000);

          const res = await fetchWithTimeout(`${parsedWh.cleanUrl}?wait=true`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              ...(content ? { content } : {}),
              ...(override.username ? { username: override.username } : {}),
              ...(embeds.length > 0 ? { embeds } : {})
            })
          });
          const body = (await res.json().catch(() => ({}))) as { id?: string; message?: string };
          if (!res.ok) {
            recordFail(body.message || `HTTP ${res.status}`);
          } else {
            recordReceipt({
              network: net,
              status: 'PUBLISHED',
              detail: 'Posted live (Discord webhook)',
              attemptedAt: attemptIso,
              providerPostId: body.id,
              acceptedParts: capCheck.acceptedParts,
              ...(capCheck.acceptedAttachmentIds.length
                ? { acceptedAttachmentIds: capCheck.acceptedAttachmentIds }
                : {})
            });
            results.push('discord: posted live');
          }
        }
      }
    } catch (err) {
      if (err instanceof PublishClaimLostError) {
        throw err;
      }
      anyFailure = true;
      const processing = err instanceof Processing;
      const retry = err instanceof RateLimited && attempts < 3 && err.delay <= 86400000;
      const delayed = retry || (processing && attempts < 30);
      const status = processing ? (delayed ? 'PROCESSING' : 'UNCONFIRMED') :
        retry ? 'RETRY' : err instanceof RateLimited ? 'FAILED' : 'UNCONFIRMED';
      const detail = status === 'PROCESSING' ? 'Awaiting provider confirmation.' :
        status === 'RETRY' ? 'HTTP 429. Retry scheduled.' :
        status === 'FAILED' ? 'HTTP 429. Automatic retries stopped.' :
        'Delivery unconfirmed. Check the provider before sending again.';
      recordReceipt({
        network: net, status, detail, attempts, providerJobId: jobId, containerIds: containers,
        ...(delayed ? { retryAt: new Date(Date.now() + (retry ? err.delay : 60_000)).toISOString() } : {}),
        attemptedAt: attemptIso, acceptedParts: []
      });
      results.push(`${net}: ${detail}`);
    }

    if (!params.deferPostInventory || netIdx < params.post.networks.length - 1) {
      await emitProgress();
    }
  }

  const deliveryResults = snapshotReceipts();
  const publishedDestinations = deliveryResults.filter((d) => d.status === 'PUBLISHED');
  const allSucceeded = !anyFailure && publishedDestinations.length > 0;
  const summaryNote = results.join('; ') || 'No target network succeeded';
  const waiting = deliveryResults.some(r => r.retryAt && (r.status === 'PROCESSING' || r.status === 'RETRY'));
  params.post.status = allSucceeded ? 'PUBLISHED' : waiting ? 'SCHEDULED' : 'FAILED';
  params.post.deliveryResults = deliveryResults;
  params.post.notes = summaryNote;
  if (!params.deferPostInventory && publishedDestinations.length > 0) {
    const publishedRows = recordPublishedDeliveries(params.workspace, {
      blogId: params.post.blogId,
      plannerPostId: params.post.id,
      rowIdStem: `tp-${params.post.id}`,
      text: params.post.text,
      media: params.post.media,
      deliveries: publishedDestinations,
      fallbackIso: nowIso
    });
    const ownerUserId = params.workspace.brands.find((b) => b.blogId === params.post.blogId)?.userId;
    if (ownerUserId) {
      await params.repo.upsertPostInventory(ownerUserId, publishedRows).catch((error: unknown) => {
        console.error('Could not update post inventory from publish receipts', params.post.id, error);
      });
    }
  }

  return { allSucceeded, summaryNote, deliveryResults };
}

export interface OutboundReplyResult {
  status: 'SENT' | 'FAILED';
  providerMessageId?: string;
  detail: string;
  /** Exact user-visible representation delivered to the provider (for accurate Inbox history). */
  deliveredText?: string;
  ambiguous?: boolean;
  /** True ONLY when failure occurred strictly before any provider HTTP dispatch was attempted. */
  noDispatch?: boolean;
}

function buildMetaMessagingRecipient(params: {
  channelType: 'DM' | 'COMMENT' | 'REVIEW';
  recipientId?: string | null;
  commentId?: string | null;
}): { recipient: { id: string } | { comment_id: string } } | { error: string } {
  if (params.channelType === 'COMMENT') {
    if (params.commentId) {
      return { recipient: { comment_id: params.commentId } };
    }
    if (params.recipientId) {
      return { recipient: { id: params.recipientId } };
    }
    return { error: 'Missing external comment or recipient ID for private reply delivery' };
  }
  // Ordinary DM replies MUST target recipient.id, never comment_id
  if (!params.recipientId) {
    return { error: 'Missing external conversation recipient ID for DM delivery' };
  }
  return { recipient: { id: params.recipientId } };
}

function buildMetaMessagePayload(
  network: 'instagram' | 'facebook',
  plainText: string,
  structuredDm: StructuredFlowDmPayload | null | undefined,
  stepKind: FlowDeliveryStepKind | null | undefined,
  idempotencyKey?: string
): { messageObj: Record<string, unknown>; isStructured: boolean; deliveredText: string; fallbackText: string } {
  const metaPart = idempotencyKey ? { metadata: idempotencyKey } : {};
  if (!structuredDm || structuredDm.__voutionDm !== 1) {
    return {
      messageObj: { text: plainText, ...metaPart },
      isStructured: false,
      deliveredText: plainText,
      fallbackText: plainText
    };
  }
  const cleanText = String(structuredDm.text || '').trim();
  const buttons = Array.isArray(structuredDm.buttons)
    ? structuredDm.buttons
        .filter((b) => b && typeof b.title === 'string' && b.title.trim() && typeof b.url === 'string' && b.url.trim())
        .slice(0, 3)
        .map((b) => ({ title: b.title.trim().slice(0, 20), url: b.url.trim() }))
    : [];
  const quickReplies = Array.isArray(structuredDm.quickReplies)
    ? structuredDm.quickReplies
        .filter((q) => q && typeof q.title === 'string' && q.title.trim() && typeof q.payload === 'string' && q.payload.trim())
        .slice(0, 13)
        .map((q) => ({ title: q.title.trim().slice(0, 20), payload: q.payload.trim() }))
    : [];
  const fallbackText = formatFlowDmFallbackText({ text: cleanText, buttons, quickReplies }, stepKind);

  if (buttons.length > 0) {
    const cardLimit = CTA_CARD_TEXT_LIMITS[network];
    // Never silently truncate instructions past Meta's card limit: send full untruncated text + links instead.
    if (cleanText.length > cardLimit) {
      return {
        messageObj: { text: fallbackText, ...metaPart },
        isStructured: false,
        deliveredText: fallbackText,
        fallbackText
      };
    }
    const webButtons = buttons.map((b) => ({
      type: 'web_url',
      url: b.url,
      title: b.title
    }));
    if (network === 'facebook') {
      return {
        messageObj: {
          attachment: {
            type: 'template',
            payload: {
              template_type: 'button',
              text: cleanText,
              buttons: webButtons
            }
          },
          ...metaPart
        },
        isStructured: true,
        deliveredText: fallbackText,
        fallbackText
      };
    }
    return {
      messageObj: {
        attachment: {
          type: 'template',
          payload: {
            template_type: 'generic',
            elements: [
              {
                title: cleanText.slice(0, 80) || 'Open link',
                ...(cleanText.length > 80 ? { subtitle: cleanText.slice(80, 160) } : {}),
                buttons: webButtons
              }
            ]
          }
        },
        ...metaPart
      },
      isStructured: true,
      deliveredText: fallbackText,
      fallbackText
    };
  }
  if (quickReplies.length > 0) {
    const qrText = cleanText.slice(0, 1000);
    return {
      messageObj: {
        text: qrText,
        quick_replies: quickReplies.map((q) => ({
          content_type: 'text',
          title: q.title,
          payload: q.payload
        })),
        ...metaPart
      },
      isStructured: true,
      deliveredText: `${qrText}\n[${quickReplies.map((q) => q.title).join('] [')}]`,
      fallbackText
    };
  }
  return {
    messageObj: { text: cleanText || plainText, ...metaPart },
    isStructured: false,
    deliveredText: cleanText || plainText,
    fallbackText: cleanText || plainText
  };
}

// A successful Meta status is sufficient for inbox replies. Automation actions
// also track ambiguous receipts so they can hold the webhook idempotency key.
async function sendMetaRequest(url: string, init: RequestInit, requireReceipt = false) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const resp = await fetch(url, { ...init, signal: controller.signal });
    const respBody = await resp.json().catch((error) => {
      if (requireReceipt && resp.ok) throw error;
      return {};
    }) as { message_id?: string; id?: string; error?: { message?: string } } | null;
    return { resp, respBody: respBody ?? {} };
  } finally {
    clearTimeout(timer);
  }
}

export async function dispatchOutboundSocialReply(params: {
  requireReplyReceipt?: boolean;
  repo: PlatformRepository;
  env?: EdgeEnv;
  blogId: number;
  network: NetworkKey;
  channelType: 'DM' | 'COMMENT' | 'REVIEW';
  mode?: 'dm' | 'comment_reply';
  recipientId?: string | null;
  commentId?: string | null;
  text: string;
  /** Explicit structured payload passed ONLY by automation deliveries; ordinary Inbox/MCP text stays literal. */
  structuredDm?: StructuredFlowDmPayload | null;
  stepKind?: FlowDeliveryStepKind | null;
  idempotencyKey?: string;
}): Promise<OutboundReplyResult> {
  let storedCred: OAuthCredentialRow | null;
  try {
    storedCred = await params.repo.getOAuthCredential(params.blogId, params.network);
  } catch (err) {
    throw new PreDispatchReplyError(err);
  }
  if (
    !storedCred?.accessToken ||
    storedCred.accessToken.startsWith('public:') ||
    storedCred.accessToken.startsWith('apikey:')
  ) {
    return {
      status: 'FAILED',
      detail: `No connected write OAuth credential for ${params.network}`,
      noDispatch: true
    };
  }

  let cred: OAuthCredentialRow;
  try {
    cred = await ensureFreshOAuthCredential({
      repo: params.repo,
      env: params.env,
      cred: storedCred
    });
  } catch (err) {
    throw new PreDispatchReplyError(err);
  }

  const effectiveMode =
    params.mode ?? (params.channelType === 'DM' ? 'dm' : 'comment_reply');
  const jsonHeaders: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(params.idempotencyKey ? { 'Idempotency-Key': params.idempotencyKey } : {})
  };
  let requestDispatched = false;

  try {
    if (params.network === 'instagram') {
      const { rawToken, graphBase, targetNode } = resolveInstagramGraphContext(cred, params.env);
      if (effectiveMode === 'comment_reply' && params.commentId) {
        requestDispatched = true;
        const { resp: res, respBody: body } = await sendMetaRequest(
          `${graphBase}/${encodeURIComponent(params.commentId)}/replies`,
          {
            method: 'POST',
            headers: jsonHeaders,
            body: JSON.stringify({ message: params.text, access_token: rawToken })
          },
          params.requireReplyReceipt
        );
        if (!res.ok) {
          return {
            status: 'FAILED',
            detail: body.error?.message || `Instagram comment reply HTTP ${res.status}`
          };
        }
        return { status: 'SENT', providerMessageId: body.id, detail: 'Delivered via Instagram Graph API' };
      }

      const target = buildMetaMessagingRecipient(params);
      if ('error' in target) {
        return { status: 'FAILED', detail: target.error, noDispatch: true };
      }
      const prepared = buildMetaMessagePayload(
        'instagram',
        params.text,
        params.structuredDm,
        params.stepKind,
        params.idempotencyKey
      );
      const sendIgMessage = async (messageObj: Record<string, unknown>) => {
        return sendMetaRequest(`${graphBase}/${targetNode}/messages`, {
          method: 'POST',
          headers: jsonHeaders,
          body: JSON.stringify({
            recipient: target.recipient,
            message: messageObj,
            access_token: rawToken
          })
        });
      };
      requestDispatched = true;
      let { resp: res, respBody: body } = await sendIgMessage(prepared.messageObj);
      let usedFallbackText = false;
      if (!res.ok && prepared.isStructured && res.status >= 400 && res.status < 500) {
        // Fallback to actionable plain text (labeled URLs for CTA cards; explicit reply keyword for quick replies).
        const fallback = await sendIgMessage({
          text: prepared.fallbackText,
          ...(params.idempotencyKey ? { metadata: params.idempotencyKey } : {})
        });
        res = fallback.resp;
        body = fallback.respBody;
        usedFallbackText = true;
      }
      if (!res.ok) {
        return {
          status: 'FAILED',
          detail: body.error?.message || `Instagram DM delivery HTTP ${res.status}`
        };
      }
      return {
        status: 'SENT',
        providerMessageId: body.message_id || body.id,
        deliveredText: usedFallbackText ? prepared.fallbackText : prepared.deliveredText,
        detail: usedFallbackText
          ? 'Delivered via Instagram Messaging API (text fallback)'
          : prepared.isStructured
            ? 'Delivered via Instagram Messaging API (interactive card)'
            : 'Delivered via Instagram Messaging API'
      };
    }

    if (params.network === 'facebook') {
      if (effectiveMode === 'comment_reply' && params.commentId) {
        requestDispatched = true;
        const { resp: res, respBody: body } = await sendMetaRequest(
          metaGraphUrl(`${encodeURIComponent(params.commentId)}/comments`, params.env),
          {
            method: 'POST',
            headers: jsonHeaders,
            body: JSON.stringify({ message: params.text, access_token: cred.accessToken })
          },
          params.requireReplyReceipt
        );
        if (!res.ok) {
          return {
            status: 'FAILED',
            detail: body.error?.message || `Facebook comment reply HTTP ${res.status}`
          };
        }
        return { status: 'SENT', providerMessageId: body.id, detail: 'Delivered via Facebook Graph API' };
      }

      if (!cred.accountId) {
        return {
          status: 'FAILED',
          detail: 'Missing Facebook Page ID for outbound delivery',
          noDispatch: true
        };
      }
      const target = buildMetaMessagingRecipient(params);
      if ('error' in target) {
        return { status: 'FAILED', detail: target.error, noDispatch: true };
      }
      const prepared = buildMetaMessagePayload(
        'facebook',
        params.text,
        params.structuredDm,
        params.stepKind,
        params.idempotencyKey
      );
      const sendFbMessage = async (messageObj: Record<string, unknown>) => {
        return sendMetaRequest(
          metaGraphUrl(`${encodeURIComponent(cred.accountId!)}/messages`, params.env),
          {
            method: 'POST',
            headers: jsonHeaders,
            body: JSON.stringify({
              recipient: target.recipient,
              message: messageObj,
              access_token: cred.accessToken
            })
          }
        );
      };
      requestDispatched = true;
      let { resp: res, respBody: body } = await sendFbMessage(prepared.messageObj);
      let usedFallbackText = false;
      if (!res.ok && prepared.isStructured && res.status >= 400 && res.status < 500) {
        const fallback = await sendFbMessage({
          text: prepared.fallbackText,
          ...(params.idempotencyKey ? { metadata: params.idempotencyKey } : {})
        });
        res = fallback.resp;
        body = fallback.respBody;
        usedFallbackText = true;
      }
      if (!res.ok) {
        return {
          status: 'FAILED',
          detail: body.error?.message || `Facebook DM delivery HTTP ${res.status}`
        };
      }
      return {
        status: 'SENT',
        providerMessageId: body.message_id || body.id,
        deliveredText: usedFallbackText ? prepared.fallbackText : prepared.deliveredText,
        detail: usedFallbackText
          ? 'Delivered via Facebook Messenger API (text fallback)'
          : prepared.isStructured
            ? 'Delivered via Facebook Messenger API (interactive card)'
            : 'Delivered via Facebook Messenger API'
      };
    }

    if (params.network === 'threads' && params.commentId) {
      requestDispatched = true;
      const cRes = await fetchWithTimeout(
        `https://graph.threads.net/v1.0/me/threads?media_type=TEXT&text=${encodeURIComponent(params.text)}&reply_to_id=${encodeURIComponent(params.commentId)}&access_token=${encodeURIComponent(cred.accessToken)}`,
        { method: 'POST', headers: params.idempotencyKey ? { 'Idempotency-Key': params.idempotencyKey } : undefined }
      );
      const cj = (await cRes.json().catch(() => ({}))) as { id?: string };
      if (!cRes.ok || !cj.id) {
        return { status: 'FAILED', detail: `Threads reply container HTTP ${cRes.status}` };
      }
      const pRes = await fetchWithTimeout(
        `https://graph.threads.net/v1.0/me/threads_publish?creation_id=${encodeURIComponent(cj.id)}&access_token=${encodeURIComponent(cred.accessToken)}`,
        { method: 'POST', headers: params.idempotencyKey ? { 'Idempotency-Key': params.idempotencyKey } : undefined }
      );
      const pj = (await pRes.json().catch(() => ({}))) as { id?: string };
      if (!pRes.ok) {
        return { status: 'FAILED', detail: `Threads reply publish HTTP ${pRes.status}` };
      }
      return { status: 'SENT', providerMessageId: pj.id, detail: 'Delivered via Threads API' };
    }

    return {
      status: 'FAILED',
      detail: `Outbound reply API is not supported for ${params.network}`
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Outbound provider network error';
    // Any transport or connection failure after the outbound POST was dispatched leaves provider
    // acceptance unknown; mark ambiguous so the worker holds it for reconciliation instead of resending.
    return {
      status: 'FAILED',
      detail: errMsg,
      ambiguous: requestDispatched
    };
  }
}

async function appendFlowDeliveryReceiptToWorkspace(params: {
  repo: PlatformRepository;
  delivery: PendingFlowDeliveryRow;
  providerMessageId?: string | null;
  deliveryDetail: string;
  deliveredText?: string | null;
  sentAt: string;
}): Promise<void> {
  const { delivery, providerMessageId, deliveryDetail, deliveredText, sentAt } = params;
  // Use a full SHA-256 digest of the complete deliveryKey so distinct deliveries sharing a
  // 48-character prefix never collide into one inbox message or execution record.
  const keyDigest = await sha256Hex(delivery.deliveryKey);
  const msgId = `fmsg-${keyDigest}`;
  const execId = `fex-${keyDigest}`;
  const recordedText = (deliveredText && deliveredText.trim()) || delivery.dmPayload;
  await runAtomicUserMutation(params.repo, delivery.userId, (fresh) => {
    const fl = fresh.workspace.flows.find((item) => item.id === delivery.flowId);
    const thread = fresh.workspace.inboxThreads.find((t) => t.id === delivery.threadId);
    let mutated = false;
    if (fl && !fl.executions.some((e) => e.id === execId)) {
      fl.executionsCount += 1;
      fl.executions.unshift({
        id: execId,
        triggeredBy: `${delivery.contactHandle}: "${delivery.triggerText.slice(0, 60)}"`,
        actionTaken: `Sent DM "${(recordedText || fl.dmText).slice(0, 50)}" (${deliveryDetail})`,
        status: 'SUCCESS',
        timestamp: sentAt
      });
      fl.executions = fl.executions.slice(0, 50);
      mutated = true;
    }
    if (
      thread &&
      !thread.messages.some(
        (m) => m.id === msgId || (providerMessageId && m.externalMessageId === providerMessageId)
      )
    ) {
      thread.messages.push({
        id: msgId,
        sender: 'operator',
        authorName: 'Automation Flow',
        text: recordedText,
        sentAt,
        deliveryStatus: 'SENT',
        externalMessageId: providerMessageId ?? undefined,
        deliveryDetail
      });
      thread.updatedAt = sentAt;
      mutated = true;
    }
    return { save: mutated, value: true };
  });
  await params.repo.markFlowDeliveryInboxRecorded(delivery.deliveryKey);
}

export async function processPendingFlowDeliveries(params: {
  repo: PlatformRepository;
  env?: EdgeEnv;
  deliveryKeys?: string[];
  onlyUserId?: number;
  limit?: number;
  nowMs?: number;
}): Promise<{ attempted: number; delivered: number; failed: number; cancelled: number; ambiguous: number }> {
  const nowMs = params.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const staleIso = new Date(nowMs - 90 * 1000).toISOString();

  // 1. Reconcile expired SENDING claims without blindly re-sending an uncertain in-flight request
  const reconciled = await params.repo.reconcileStaleFlowDeliveries(staleIso, {
    onlyUserId: params.onlyUserId,
    limit: params.limit ?? 30
  });
  for (const amb of reconciled.markedAmbiguous) {
    await runAtomicUserMutation(params.repo, amb.userId, (fresh) => {
      const fl = fresh.workspace.flows.find((item) => item.id === amb.flowId);
      if (!fl) return { save: false, value: false };
      fl.executions.unshift({
        id: randomToken('fex', 4),
        triggeredBy: `${amb.contactHandle}: "${amb.triggerText.slice(0, 60)}"`,
        actionTaken: `Held in AMBIGUOUS state after in-flight interruption (no automatic duplicate send): ${amb.lastError || ''}`,
        status: 'FAILED',
        timestamp: nowIso
      });
      fl.executions = fl.executions.slice(0, 50);
      return { save: true, value: true };
    });
  }

  // 2. Finish recording inbox history for any durable receipts that succeeded before a process crash
  const unrecorded = await params.repo.listUnrecordedFlowReceipts({
    onlyUserId: params.onlyUserId,
    limit: params.limit ?? 30
  });
  for (const item of unrecorded) {
    await appendFlowDeliveryReceiptToWorkspace({
      repo: params.repo,
      delivery: item.delivery,
      providerMessageId: item.receipt.providerMessageId,
      deliveryDetail: item.receipt.deliveryDetail,
      deliveredText: item.receipt.deliveredText,
      sentAt: item.receipt.sentAt
    });
  }

  const due = await params.repo.listDueFlowDeliveries(nowIso, {
    deliveryKeys: params.deliveryKeys,
    onlyUserId: params.onlyUserId,
    limit: params.limit ?? 30
  });
  const globalMeta = due.length > 0 ? await params.repo.getGlobalMeta() : null;

  let attempted = 0;
  let delivered = 0;
  let failed = 0;
  let cancelled = 0;
  let ambiguous = reconciled.markedAmbiguous.length;

  for (const row of due) {
    const claimed = await params.repo.claimFlowDelivery(row.deliveryKey, 90);
    if (!claimed) continue;

    // Recheck live brand, flow, and global ENABLE_FLOWS eligibility right after claiming
    const owner = await params.repo.getUserById(row.userId);
    const flowsGloballyEnabled = isFeatureEnabledForAccount(owner, globalMeta, 'ENABLE_FLOWS');
    const activeBrand =
      owner && owner.status === 'ACTIVE'
        ? owner.workspace.brands.find((b) => b.blogId === row.blogId && !b.deleted)
        : null;
    const activeFlow = activeBrand
      ? owner!.workspace.flows.find(
          (f) => f.id === row.flowId && f.blogId === row.blogId && f.status === 'ACTIVE'
        )
      : null;

    if (!owner || owner.status !== 'ACTIVE' || !flowsGloballyEnabled || !activeBrand || !activeFlow) {
      const cancelReason = !owner || owner.status !== 'ACTIVE'
        ? 'Account inactive; cancelled queued automated DM.'
        : !flowsGloballyEnabled
          ? 'Automation Flows disabled globally (ENABLE_FLOWS=false); cancelled queued automated DM.'
          : !activeBrand
            ? 'Brand deleted; cancelled queued automated DM.'
            : 'Automation flow paused or removed; cancelled queued automated DM.';
      await params.repo.cancelFlowDelivery(row.deliveryKey, cancelReason);
      if (owner && !flowsGloballyEnabled) {
        await runAtomicUserMutation(params.repo, row.userId, (fresh) => {
          const fl = fresh.workspace.flows.find((item) => item.id === row.flowId);
          if (!fl) return { save: false, value: false };
          if (!Array.isArray(fl.executions)) fl.executions = [];
          fl.executions.unshift({
            id: randomToken('fex', 4),
            triggeredBy: `${row.contactHandle}: "${row.triggerText.slice(0, 60)}"`,
            actionTaken: cancelReason,
            status: 'SKIPPED',
            timestamp: nowIso
          });
          fl.executions = fl.executions.slice(0, 50);
          return { save: true, value: true };
        });
      }
      cancelled += 1;
      continue;
    }

    if (row.flowRevision && row.flowRevision !== computeFlowOfferRevision(activeFlow)) {
      await params.repo.cancelFlowDelivery(row.deliveryKey, 'Offer changed after this DM was queued.');
      cancelled += 1;
      continue;
    }

    let delivery: OutboundReplyResult;
    let dispatchStarted = false;
    try {
      if (row.dedupeKey?.startsWith('step:')) {
        const states = row.senderId
          ? await params.repo.listFlowContactStates(row.blogId, row.network, row.senderId, new Date().toISOString())
          : [];
        if (!states.some((state) => state.flowId === row.flowId && stepKey(state) === row.dedupeKey)) {
          await params.repo.cancelFlowDelivery(row.deliveryKey, 'The original prompt expired or was replaced.');
          cancelled += 1;
          continue;
        }
      }
      attempted += 1;
      dispatchStarted = true;
      delivery = await dispatchOutboundSocialReply({
        repo: params.repo,
        env: params.env,
        blogId: row.blogId,
        network: row.network,
        channelType: row.commentId ? 'COMMENT' : 'DM',
        mode: 'dm',
        recipientId: row.senderId,
        commentId: row.commentId,
        text: row.dmPayload,
        structuredDm: row.structuredPayload ?? null,
        stepKind: row.stepKind ?? null,
        idempotencyKey: row.deliveryKey
      });
    } catch (err) {
      delivery = {
        status: 'FAILED',
        detail: err instanceof Error ? err.message : 'Outbound automation failed',
        ambiguous: dispatchStarted
      };
    }

    const attemptIso = new Date().toISOString();
    // A recipient can confirm the prompt before a late provider timeout.
    const confirmed = dispatchStarted && delivery.status !== 'SENT'
      ? await params.repo.getFlowDeliveryReceipt(row.deliveryKey)
      : null;
    if (confirmed) {
      delivered += 1;
      if (!confirmed.inboxRecorded) {
        await appendFlowDeliveryReceiptToWorkspace({ repo: params.repo, delivery: row, ...confirmed });
      }
    } else if (delivery.status === 'SENT') {
      const exactSentText = delivery.deliveredText ?? row.dmPayload;
      // Persist durable receipt + SENT status FIRST before updating workspace inbox history
      await params.repo.recordFlowDeliverySent({
        transition: contactTransition(row, attemptIso),
        deliveryKey: row.deliveryKey,
        providerMessageId: delivery.providerMessageId,
        deliveryDetail: delivery.detail,
        deliveredText: exactSentText,
        sentAt: attemptIso
      });
      delivered += 1;
      await appendFlowDeliveryReceiptToWorkspace({
        repo: params.repo,
        delivery: row,
        providerMessageId: delivery.providerMessageId,
        deliveryDetail: delivery.detail,
        deliveredText: exactSentText,
        sentAt: attemptIso
      });
    } else if (delivery.ambiguous) {
      ambiguous += 1;
      await params.repo.markFlowDeliveryAmbiguous(
        row.deliveryKey,
        `Uncertain provider response (${delivery.detail}); held in AMBIGUOUS state to avoid duplicate DM.`
      );
      await runAtomicUserMutation(params.repo, row.userId, (fresh) => {
        const fl = fresh.workspace.flows.find((item) => item.id === row.flowId);
        if (!fl) return { save: false, value: false };
        if (!Array.isArray(fl.executions)) fl.executions = [];
        fl.executions.unshift({
          id: randomToken('fex', 4),
          triggeredBy: `${row.contactHandle}: "${row.triggerText.slice(0, 60)}"`,
          actionTaken: `DM delivery outcome uncertain (held AMBIGUOUS for reconciliation): ${delivery.detail}`,
          status: 'FAILED',
          timestamp: attemptIso
        });
        fl.executions = fl.executions.slice(0, 50);
        return { save: true, value: true };
      });
    } else {
      failed += 1;
      const nextAttemptNumber = row.attempts + 1;
      const exhausted = nextAttemptNumber >= 5;
      const backoffSec = Math.min(900, 30 * Math.pow(2, row.attempts));
      const nextRetryAt = new Date(Date.now() + backoffSec * 1000).toISOString();
      await params.repo.failFlowDelivery(row.deliveryKey, delivery.detail, nextRetryAt, exhausted, exhausted);

      await runAtomicUserMutation(params.repo, row.userId, (fresh) => {
        const fl = fresh.workspace.flows.find((item) => item.id === row.flowId);
        if (!fl) return { save: false, value: false };
        if (!Array.isArray(fl.executions)) fl.executions = [];
        fl.executions.unshift({
          id: randomToken('fex', 4),
          triggeredBy: `${row.contactHandle}: "${row.triggerText.slice(0, 60)}"`,
          actionTaken: exhausted
            ? `DM delivery exhausted after ${nextAttemptNumber} attempts: ${delivery.detail}`
            : `DM delivery attempt ${nextAttemptNumber} failed (retry scheduled): ${delivery.detail}`,
          status: 'FAILED',
          timestamp: attemptIso
        });
        fl.executions = fl.executions.slice(0, 50);
        return { save: true, value: true };
      });
    }
  }

  return { attempted, delivered, failed, cancelled, ambiguous };
}

export async function verifyWebhookSignature(
  secret: string | undefined,
  rawBody: string,
  signatureHeader: string | undefined
): Promise<boolean> {
  if (!secret || !signatureHeader) return false;
  const cleanSig = signatureHeader.replace(/^sha256=/i, '').trim().toLowerCase();
  const expected = (await hmacSha256Hex(secret, rawBody)).toLowerCase();
  return timingSafeEqualStr(expected, cleanSig);
}
