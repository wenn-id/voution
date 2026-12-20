import { providerPostIdOf } from '../services/postInventory.js';
import { indexTaggedPublications, normalizeTag, presentCampaignTracker } from '../services/tagTrackers.js';
import { adGroupForRead } from '../services/adRatios.js';
import { isCalendarDate } from '../services/reportingInterval.js';
import { localDateOf, shiftIsoDate } from '../services/reportingDay.js';
import { runScheduledJobs } from '../jobs/scheduler.js';
import {
  assertTrustedBrowserOrigin,
  enforceRateLimit,
  escapeHtml,
  fetchJsonWithTimeout,
  fetchWithTimeout,
  getClientIp,
  getCookieValue,
  getRequestOrigin,
  isHttpsRequest,
  requireAdminSession,
  requireAuthContext,
  requireUser,
  resolveAuthContext,
  resolveAuthenticatedUser,
  sanitizeExternalUrl,
  sanitizePublicHttpsUrl,
  SESSION_COOKIE_NAME
} from '../security/authGuard.js';
import { MCP_SCOPE_CATALOG, validateMcpScopesInput } from '../services/mcpScopes.js';
import {
  buildTotpUri,
  formatMaskedApiTokenPrefix,
  generateTotpSecret,
  hashStoredToken,
  hmacSha256Hex,
  isNonAuthenticableApiToken,
  randomToken,
  sha256Hex,
  timingSafeEqualStr,
  verifyPassword,
  verifyTotpCode
} from '../security/crypto.js';
import {
  extractOpenAiMessageText,
  generateSocialPostDraft,
  matchesAiBase,
  resolveEffectiveAiEnv,
  resolveGeminiModel,
  resolveOpenAiChatCompletionsUrl,
  resolveOpenAiModel,
  resolveOpenAiModelsUrl,
  resolveOpenAiReasoningEffort,
  summarizeEffectiveAiConfig
} from '../services/aiAssistant.js';
import {
  createSubscriptionCheckout,
  handleMidtransWebhook,
  handleStripeWebhook
} from '../services/billing.js';
import { isFeatureEnabledForAccount } from '../services/featureFlags.js';
import { sendTransactionalEmail } from '../services/mailer.js';
import {
  abortMultipartMediaUpload,
  completeMultipartMediaUpload,
  getMediaCapabilities,
  getVpsMediaMetadata,
  initMultipartMediaUpload,
  readMediaObject,
  resolvePublicMediaUrl,
  triggerVpsMediaProcess,
  uploadMediaObject,
  uploadMultipartMediaPart,
  verifyMultipartUploadToken
} from '../services/media.js';
import {
  checkInstagramFollowerStatus,
  decodeFlowDmPayload,
  evaluateInboundFlows,
  recoverFlowPrompt,
  hideProviderComment,
  likeProviderComment,
  normalizeFlowDelayPreset,
  normalizeFlowKeywordMatchMode,
  normalizeFlowPostScope,
  normalizeFlowTriggerType,
  PHASE3_FLOW_TEMPLATES,
  type MatchedAutomationFlow,
  type MatchedSpamFlow
} from '../services/flowEngine.js';
import {
  defaultAiReplyConfig,
  draftKnowledgeBackedReply,
  extractReadablePdfText,
  sanitizeAiReplyConfig
} from '../services/knowledgeReplyAgent.js';
import {
  buildOAuthAuthorizeUrl,
  buildOAuthPopupBridgeHtml,
  exchangeOAuthCallback,
  OAUTH_POPUP_BRIDGE_SCRIPT
} from '../services/oauthFlow.js';
import {
  dispatchOutboundSocialReply,
  processPendingFlowDeliveries,
  receiptMatchesPostDestination,
  expandAccountHistoryReceipts,
  mergeDeliveryResults,
  validatePostDestinationCapabilities,
  verifyWebhookSignature
} from '../services/socialPublish.js';
import {
  getPendingNoWriteApprovalRelease,
  RELEASABLE_RESERVATION_DETAILS
} from '../services/sync/remoteAdCampaigns.js';
import { parsePlannerBulkCsv } from '../services/csvBulkImport.js';
import {
  ensureFreshOAuthCredential,
  listOAuthProviderStatuses,
  metaGraphUrl,
  resolveInstagramGraphContext,
  resolveMetaInstagramUnifiedConfigId,
  resolveProviderCredentials
} from '../services/socialTransport.js';
import {
  canAdminBrandRole,
  canMutateBrandRole,
  findWorkspaceOwnerForItem,
  listAccessibleBrands,
  resolveBrandAccess
} from '../security/brandAccess.js';
import { checkMonthlyPostQuota } from '../services/plannerQuota.js';
import {
  canonicalizeOverrides,
  computeLegacyPlannerContentRevision,
  computePlannerContentRevision,
  computePlannerPostRevision,
  hasOutboundCoverFields,
  postToRevisionInput,
  resolvePostDestinationAccountIds,
  sanitizeNetworkOverrides
} from '../services/plannerRevision.js';
import { TOKEN_SCHEDULE_HOLD_ERROR, TOKEN_SCHEDULE_HOLD_NOTE } from '../services/publishApproval.js';
import { resolveZonedLocalDateTime, zonedLocalToUtcIso, type DstGapPolicy } from '../services/timezone.js';
import { computeRealtimeAnalytics } from '../services/trackerScript.js';
import { runAtomicUserMutation } from '../storage/concurrency.js';
import { isNetworkKey, applyAdminEntitlements, createBrandRecord, PLAN_QUOTAS, UNLIMITED_BRAND_LIMIT } from '../workspaceTemplate.js';
import {
  SavePreconditionError,
  type AdGroup,
  type AdKeyword,
  type AutomationFlow,
  type Brand,
  type CampaignDashboardItem,
  type CompetitorProfile,
  type CouponItem,
  type EdgeEnv,
  type FlowTriggerType,
  type InboxChannelSubtype,
  type InboxHandoffStatus,
  type KnowledgeBaseEntry,
  type LibraryPostTemplate,
  type NetworkKey,
  type PlannerIdea,
  type PlannerIdeaStage,
  type PlannerPost,
  type PlatformGlobalMeta,
  type PlatformRepository,
  type PostDeliveryResult,
  type ReviewTask,
  type RouteRegistry,
  type StudioBlock,
  type StudioReport,
  type TeamMember,
  type UserAccountRow,
  type UserProfile
} from '../types.js';

function decodeBase64ToBytes(raw: string): Uint8Array | null {
  try {
    const clean = raw.includes(',') ? raw.slice(raw.indexOf(',') + 1) : raw;
    const bin = atob(clean.trim());
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

function getOwnerMailTransport(owner: UserAccountRow): {
  senderEmail?: string;
  customRelayUrl?: string;
  requireCustomRelay: boolean;
} {
  const relayUrl = (owner.workspace.agencySettings.smtpHost || '').trim() || undefined;
  const senderEmail = (owner.workspace.agencySettings.senderEmail || '').trim() || undefined;
  return {
    senderEmail,
    customRelayUrl: relayUrl,
    requireCustomRelay: Boolean(relayUrl)
  };
}

export interface RedirectHttpPayload {
  __redirectUrl: string;
}

/**
 * Keywords are created locally and no provider keyword report is imported, so a row without
 * metricsSource 'provider' carries no measurement. Rows stored before audit #120 hold a constant
 * qualityScore 8, zero counters and the entered bid in `cpc`: those are presented as a target bid
 * with every observed metric unavailable.
 */
export function presentAdKeyword(k: AdKeyword) {
  const measured = k.metricsSource === 'provider';
  const legacyBid = typeof k.cpc === 'number' && Number.isFinite(k.cpc) && k.cpc > 0 ? k.cpc : null;
  return {
    id: k.id,
    blogId: k.blogId,
    keyword: k.keyword,
    matchType: k.matchType,
    targetCpc: k.targetCpc ?? legacyBid,
    avgCpc: measured ? (k.avgCpc ?? null) : null,
    impressions: measured ? (k.impressions ?? null) : null,
    clicks: measured ? (k.clicks ?? null) : null,
    conversions: measured ? (k.conversions ?? null) : null,
    qualityScore: measured ? (k.qualityScore ?? null) : null,
    metricsSource: measured ? ('provider' as const) : ('local' as const),
    ...(measured && k.observedAt ? { observedAt: k.observedAt } : {})
  };
}

export function isRedirectHttpPayload(val: unknown): val is RedirectHttpPayload {
  return Boolean(val && typeof val === 'object' && typeof (val as RedirectHttpPayload).__redirectUrl === 'string');
}

/** Window behind a competitor's post count, average likes and engagement rate when none is given. */
const COMPETITOR_DEFAULT_WINDOW_DAYS = 30;

/** `null` = not supplied (unknown); a finite non-negative number, zero included, is a real value. */
function parseCompetitorMetric(raw: unknown): number | null | 'invalid' {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'number' && typeof raw !== 'string') return 'invalid';
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : 'invalid';
}

/**
 * The competitor row as the API reports it. Rows stored before observations carried a status were
 * written with 0 for every metric the caller did not supply, and nothing ever measured the profile,
 * so a legacy zero is "not measured". A legacy non-zero value was typed in by a user: it is kept as a
 * manual value whose observation date is unknown.
 */
export function presentCompetitor(c: CompetitorProfile): CompetitorProfile & {
  status: 'pending' | 'manual' | 'measured';
  source: 'manual' | 'provider' | null;
  asOf: string | null;
  windowDays: number | null;
} {
  if (c.status) {
    return { ...c, status: c.status, source: c.source ?? null, asOf: c.asOf ?? null, windowDays: c.windowDays ?? null };
  }
  const legacy = (v: number | null | undefined) => (typeof v === 'number' && v > 0 ? v : null);
  const followers = legacy(c.followers);
  const postsCount = legacy(c.postsCount);
  const likesPerPost = legacy(c.likesPerPost);
  const engagementRate = legacy(c.engagementRate);
  const any = [followers, postsCount, likesPerPost, engagementRate].some((v) => v !== null);
  return {
    ...c,
    followers,
    postsCount,
    likesPerPost,
    engagementRate,
    status: any ? 'manual' : 'pending',
    source: any ? 'manual' : null,
    asOf: null,
    windowDays: null
  };
}

export function registerProductionExtraRoutes(
  app: RouteRegistry,
  repo: PlatformRepository
): void {
  // ==========================================
  // 1. Legacy Compatibility (/api/admin/*, /api/profile/*, /api/user/*)
  // ==========================================
  app.get('/api/admin/simpleProfiles', async (req, reply) => {
    const user = await requireUser(req, reply, repo, { chunks: 'none' });
    if (!user) return { error: 'Authentication required.' };
    const accessible = await listAccessibleBrands(repo, user);
    return accessible.map((b) => ({
      blogId: b.blogId,
      name: b.name,
      timezone: b.timezone,
      connectionsCount: b.connectionsCount,
      isShared: b.isShared,
      accessRole: b.accessRole
    }));
  });

  app.post('/api/admin/add-profile', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const body = (req.body ?? {}) as { name?: string; label?: string; timezone?: string };
    const name = (body.name || body.label || '').trim();
    if (!name) {
      reply.code(400);
      return { error: 'Profile name is required.' };
    }
    const quota = PLAN_QUOTAS[user.plan];
    if (user.role !== 'ADMIN' && user.workspace.brands.filter((b) => !b.deleted).length >= quota.brandLimit) {
      reply.code(403);
      return { error: `Brand limit (${quota.brandLimit}) reached on ${quota.label} plan.` };
    }
    const blogId = await repo.allocateBlogId();
    const created: Brand = createBrandRecord({
      blogId,
      userId: user.userId,
      name,
      timezone: body.timezone || 'Asia/Jakarta',
      currency: 'IDR'
    });
    user.workspace.brands.push(created);
    await repo.saveUser(user);
    return created;
  });

  app.delete('/api/admin/delete-profile', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const q = (req.query ?? {}) as { blogId?: string };
    const blogId = Number(q.blogId);
    const updated = await runAtomicUserMutation(
      repo,
      user.userId,
      (fresh) => {
        const activeBrands = fresh.workspace.brands.filter((b) => !b.deleted);
        if (activeBrands.length <= 1) {
          return {
            save: false,
            value: { status: 400 as const, error: 'At least one active brand must remain in your workspace.' }
          };
        }
        const brand = activeBrands.find((b) => b.blogId === blogId);
        if (!brand) {
          return { save: false, value: { status: 404 as const, error: 'Profile not found.' } };
        }
        brand.deleted = true;
        let heldPosts = 0;
        for (const post of fresh.workspace.plannerPosts) {
          if (post.blogId === blogId && post.status === 'SCHEDULED') {
            post.status = 'DRAFT';
            post.heldByBrandDelete = true;
            post.notes = 'Held: brand was deleted. Restoring the brand keeps this post in DRAFT for review.';
            heldPosts += 1;
          }
        }
        let pausedAutoLists = 0;
        for (const al of fresh.workspace.autolists) {
          if (al.blogId === blogId && al.active) {
            al.active = false;
            al.pausedByBrandDelete = true;
            pausedAutoLists += 1;
          }
        }
        return { save: true, value: { status: 200 as const, heldPosts, pausedAutoLists } };
      },
      { initialUser: user }
    );
    if (!updated) {
      reply.code(404);
      return { error: 'Account not found.' };
    }
    if (updated.value.status !== 200) {
      reply.code(updated.value.status);
      return { error: updated.value.error };
    }
    const cancelledFlowDeliveries = await repo.cancelPendingFlowDeliveries({
      userId: user.userId,
      blogId,
      reason: 'Brand was deleted before queued automated DM delivery.'
    });
    return {
      ok: true,
      blogId,
      heldScheduledPosts: updated.value.heldPosts,
      pausedAutoLists: updated.value.pausedAutoLists,
      cancelledFlowDeliveries
    };
  });

  app.post('/api/admin/update-label-blog', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const body = (req.body ?? {}) as { blogId?: number; label?: string };
    if (!body.label?.trim()) {
      reply.code(400);
      return { error: 'Valid blogId and label required.' };
    }
    const updated = await runAtomicUserMutation(
      repo,
      user.userId,
      (fresh) => {
        const brand = fresh.workspace.brands.find((b) => b.blogId === Number(body.blogId) && !b.deleted);
        if (!brand) return { save: false, value: null };
        brand.name = body.label!.trim();
        return { save: true, value: { blogId: brand.blogId, name: brand.name } };
      },
      { initialUser: user }
    );
    if (!updated?.value) {
      reply.code(400);
      return { error: 'Valid blogId and label required.' };
    }
    return { ok: true, blogId: updated.value.blogId, name: updated.value.name };
  });

  app.get('/api/admin/max-profiles', async (req, reply) => {
    const user = await requireUser(req, reply, repo, { chunks: 'none' });
    if (!user) return { error: 'Authentication required.' };
    return {
      maxProfiles: user.role === 'ADMIN' ? UNLIMITED_BRAND_LIMIT : PLAN_QUOTAS[user.plan].brandLimit,
      usedProfiles: user.workspace.brands.filter((b) => !b.deleted).length
    };
  });

  app.get('/api/profile/subscription', async (req, reply) => {
    const user = await requireUser(req, reply, repo, { chunks: 'none' });
    if (!user) return { error: 'Authentication required.' };
    return {
      plan: user.plan,
      status: user.status,
      unlimited: user.role === 'ADMIN',
      trialActive: Boolean(user.workspace.user.trialActive),
      trialEndsAt: user.workspace.user.trialEndsAt ?? null,
      trialDaysRemaining: user.workspace.user.trialDaysRemaining ?? 0,
      validUntil: user.role === 'ADMIN' ? '2099-12-31T23:59:59.000Z' : user.workspace.user.validUntil,
      brandLimit: user.role === 'ADMIN' ? UNLIMITED_BRAND_LIMIT : PLAN_QUOTAS[user.plan].brandLimit
    };
  });

  app.get('/api/profile/lastsyncs', async (req, reply) => {
    const user = await requireUser(req, reply, repo, { chunks: 'none' });
    if (!user) return { error: 'Authentication required.' };
    const q = (req.query ?? {}) as { blogId?: string };
    const access = await resolveBrandAccess(repo, user, q.blogId, { ownerChunks: 'none' });
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    const map: Record<string, string | null> = {};
    for (const conn of Object.values(access.brand.connections)) {
      if (conn.connected) map[conn.network] = conn.lastSync;
    }
    return map;
  });

  app.get('/api/profile/timezone', async (req, reply) => {
    const user = await requireUser(req, reply, repo, { chunks: 'none' });
    if (!user) return { error: 'Authentication required.' };
    const q = (req.query ?? {}) as { blogId?: string };
    const access = await resolveBrandAccess(repo, user, q.blogId, { ownerChunks: 'none' });
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    return { timezone: access.brand.timezone || 'Asia/Jakarta' };
  });

  app.post('/api/profile/timezone', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const body = (req.body ?? {}) as { blogId?: number; timezone?: string };
    if (!body.timezone) {
      reply.code(400);
      return { error: 'Invalid brand or timezone.' };
    }
    const access = await resolveBrandAccess(repo, user, body.blogId, { requireWrite: true });
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    const updated = await runAtomicUserMutation(
      repo,
      access.owner.userId,
      (fresh) => {
        const brand = fresh.workspace.brands.find(
          (b) => b.blogId === access.brand.blogId && !b.deleted
        );
        if (!brand) return { save: false, value: null };
        brand.timezone = body.timezone!;
        return { save: true, value: brand.timezone };
      },
      { initialUser: access.owner }
    );
    if (!updated?.value) {
      reply.code(400);
      return { error: 'Invalid brand or timezone.' };
    }
    return { timezone: updated.value };
  });

  app.get('/api/user/settings', async (req, reply) => {
    const user = await requireUser(req, reply, repo, { chunks: 'none' });
    if (!user) return { error: 'Authentication required.' };
    return {
      userId: user.userId,
      name: user.name,
      email: user.email,
      plan: user.plan,
      totpEnabled: user.totpEnabled,
      emailVerified: user.emailVerified,
      role: user.role
    };
  });

  // ==========================================
  // 2. Real-Time Web Telemetry, SSE Stream & Competitors
  // ==========================================
  app.get('/api/v2/evolution/realtime', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const q = (req.query ?? {}) as { blogId?: string };
    const access = await resolveBrandAccess(repo, user, q.blogId);
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    const blogId = access.brand.blogId;
    const brand = access.brand;
    const webConnected =
      Boolean(brand.connections.web?.connected) || (blogId > 0 && (await repo.hasBrandWebEvents(blogId)));
    const overview = await computeRealtimeAnalytics(repo, blogId, webConnected);
    const canSeeTrackingKey = canMutateBrandRole(access.role);
    return {
      data: {
        ...overview,
        trackingKey: canSeeTrackingKey ? brand.trackingKey || '' : '',
        trackerUrl: `${getRequestOrigin(req)}/tracker.js`
      }
    };
  });

  app.get('/api/v2/evolution/realtime/stream', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const q = (req.query ?? {}) as { blogId?: string };
    const access = await resolveBrandAccess(repo, user, q.blogId);
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    const blogId = access.brand.blogId;
    const brand = access.brand;
    const webConnected =
      Boolean(brand.connections.web?.connected) || (blogId > 0 && (await repo.hasBrandWebEvents(blogId)));
    const snapshot = await computeRealtimeAnalytics(repo, blogId, webConnected);

    reply.header('Content-Type', 'text/event-stream; charset=utf-8');
    reply.header('Cache-Control', 'no-cache, no-transform');
    reply.header('Connection', 'keep-alive');
    return `retry: 5000\ndata: ${JSON.stringify(snapshot)}\n\n`;
  });

  app.get('/api/v2/evolution/competitors', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const q = (req.query ?? {}) as { blogId?: string; network?: string };
    const access = await resolveBrandAccess(repo, user, q.blogId);
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    let list = access.owner.workspace.competitors.filter((c) => c.blogId === access.brand.blogId);
    if (q.network && q.network !== 'ALL') {
      list = list.filter((c) => c.network === q.network);
    }
    return { data: list.map(presentCompetitor) };
  });

  app.post('/api/v2/evolution/competitors', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const body = (req.body ?? {}) as {
      blogId?: number;
      network?: NetworkKey;
      handle?: string;
      name?: string;
      followers?: unknown;
      postsCount?: unknown;
      likesPerPost?: unknown;
      engagementRate?: unknown;
      asOf?: unknown;
      windowDays?: unknown;
    };
    if (!body.handle?.trim()) {
      reply.code(400);
      return { error: 'Competitor handle is required.' };
    }
    // A metric that was not supplied is unknown, not zero. A supplied zero is kept as a real zero.
    const metrics = {
      followers: parseCompetitorMetric(body.followers),
      postsCount: parseCompetitorMetric(body.postsCount),
      likesPerPost: parseCompetitorMetric(body.likesPerPost),
      engagementRate: parseCompetitorMetric(body.engagementRate)
    };
    if (Object.values(metrics).some((m) => m === 'invalid')) {
      reply.code(400);
      return { error: 'Competitor metrics must be non-negative numbers, or omitted when not measured.' };
    }
    const access = await resolveBrandAccess(repo, user, body.blogId, { requireWrite: true });
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    const nowIso = new Date().toISOString();
    const supplied = Object.values(metrics).some((m) => typeof m === 'number');
    const asOfRaw = typeof body.asOf === 'string' ? body.asOf.trim() : '';
    if (supplied && asOfRaw && (!/^\d{4}-\d{2}-\d{2}$/.test(asOfRaw) || Number.isNaN(Date.parse(`${asOfRaw}T00:00:00.000Z`)) || asOfRaw > nowIso.slice(0, 10))) {
      reply.code(400);
      return { error: 'asOf must be a past or current date in YYYY-MM-DD format.' };
    }
    const windowRaw = Number(body.windowDays);
    const windowed = [metrics.postsCount, metrics.likesPerPost, metrics.engagementRate].some((m) => typeof m === 'number');
    const handle = body.handle.trim().startsWith('@') ? body.handle.trim() : `@${body.handle.trim()}`;
    const item: CompetitorProfile = {
      id: randomToken('comp', 4),
      blogId: access.brand.blogId,
      network: body.network || 'instagram',
      handle,
      name: body.name?.trim() || handle,
      followers: metrics.followers as number | null,
      postsCount: metrics.postsCount as number | null,
      likesPerPost: metrics.likesPerPost as number | null,
      engagementRate: metrics.engagementRate as number | null,
      // No connector measures competitor profiles: without supplied values the row stays pending.
      status: supplied ? 'manual' : 'pending',
      source: supplied ? 'manual' : null,
      asOf: supplied ? asOfRaw || nowIso.slice(0, 10) : null,
      windowDays: supplied && windowed
        ? Number.isInteger(windowRaw) && windowRaw >= 1 && windowRaw <= 365
          ? windowRaw
          : COMPETITOR_DEFAULT_WINDOW_DAYS
        : null,
      createdAt: nowIso
    };
    access.owner.workspace.competitors.unshift(item);
    await repo.saveUser(access.owner);
    return { data: presentCompetitor(item) };
  });

  app.delete('/api/v2/evolution/competitors/:id', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const { id } = req.params as { id: string };
    const found = await findWorkspaceOwnerForItem(
      repo,
      user,
      (owner) => {
        const hit = owner.workspace.competitors.find((c) => c.id === id);
        return hit ? { item: hit, blogId: hit.blogId } : null;
      },
      { requireWrite: true }
    );
    if (!found.ok) {
      reply.code(found.status);
      return { error: found.status === 404 ? 'Competitor not found.' : found.error };
    }
    found.owner.workspace.competitors = found.owner.workspace.competitors.filter((c) => c.id !== id);
    await repo.saveUser(found.owner);
    return { ok: true };
  });

  // ==========================================
  // 3. Media Upload, R2 Multipart (up to 1 GB) & Range Serving
  // ==========================================
  app.get('/api/v2/media/capabilities', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    return { data: getMediaCapabilities(req.env) };
  });

  app.post('/api/v2/media/multipart/init', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const body = (req.body ?? {}) as {
      blogId?: number;
      filename?: string;
      mimeType?: string;
      totalBytes?: number;
    };
    if (!body.mimeType || !body.totalBytes) {
      reply.code(400);
      return { error: 'mimeType and totalBytes are required.' };
    }
    const access = await resolveBrandAccess(repo, user, body.blogId, { requireWrite: true });
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    const initialized = await initMultipartMediaUpload({
      repo,
      env: req.env,
      userId: access.owner.userId,
      blogId: access.brand.blogId,
      filename: body.filename || 'media',
      mimeType: body.mimeType,
      totalBytes: body.totalBytes
    });
    if ('error' in initialized) {
      reply.code(initialized.status);
      return { error: initialized.error, code: initialized.code };
    }
    return { data: initialized };
  });

  app.put('/api/v2/media/multipart/:uploadId/part/:partNumber', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const { uploadId, partNumber: partStr } = req.params as { uploadId: string; partNumber: string };
    const token = typeof req.headers?.['x-upload-token'] === 'string' ? req.headers['x-upload-token'] : undefined;
    const claims = await verifyMultipartUploadToken(token, uploadId, req.env);
    if (!claims) {
      reply.code(401);
      return { error: 'Invalid or expired multipart upload token.' };
    }
    const access = await resolveBrandAccess(repo, user, claims.blogId, { requireWrite: true });
    if (!access.ok || access.owner.userId !== claims.userId) {
      reply.code(access.ok ? 403 : access.status);
      return { error: access.ok ? 'Multipart upload does not belong to this workspace.' : access.error };
    }
    const partNumber = Number(partStr);
    const bytes =
      req.rawBytes instanceof Uint8Array
        ? req.rawBytes
        : req.body instanceof Uint8Array
          ? req.body
          : ArrayBuffer.isView(req.body)
            ? new Uint8Array(req.body.buffer, req.body.byteOffset, req.body.byteLength)
            : typeof req.rawBody === 'string' && req.rawBody.length > 0
              ? new TextEncoder().encode(req.rawBody)
              : new Uint8Array(0);

    const partRes = await uploadMultipartMediaPart({
      env: req.env,
      claims,
      uploadToken: token,
      partNumber,
      bytes
    });
    if ('error' in partRes) {
      reply.code(partRes.status);
      return { error: partRes.error };
    }
    return { data: partRes };
  });

  app.post('/api/v2/media/multipart/:uploadId/complete', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const { uploadId } = req.params as { uploadId: string };
    const body = (req.body ?? {}) as {
      uploadToken?: string;
      parts?: Array<{ partNumber: number; etag: string }>;
    };
    const token = req.headers?.['x-upload-token'] || body.uploadToken;
    const claims = await verifyMultipartUploadToken(token, uploadId, req.env);
    if (!claims) {
      reply.code(401);
      return { error: 'Invalid or expired multipart upload token.' };
    }
    const access = await resolveBrandAccess(repo, user, claims.blogId, { requireWrite: true });
    if (!access.ok || access.owner.userId !== claims.userId) {
      reply.code(access.ok ? 403 : access.status);
      return { error: access.ok ? 'Multipart upload does not belong to this workspace.' : access.error };
    }
    const completed = await completeMultipartMediaUpload({
      repo,
      env: req.env,
      claims,
      parts: body.parts ?? [],
      origin: getRequestOrigin(req)
    });
    if ('error' in completed) {
      reply.code(completed.status);
      return { error: completed.error };
    }
    return { data: completed };
  });

  app.delete('/api/v2/media/multipart/:uploadId', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const { uploadId } = req.params as { uploadId: string };
    const body = (req.body ?? {}) as { uploadToken?: string };
    const token =
      (typeof req.headers?.['x-upload-token'] === 'string' ? req.headers['x-upload-token'] : undefined) ||
      body.uploadToken;
    const claims = await verifyMultipartUploadToken(token, uploadId, req.env);
    if (!claims) {
      reply.code(401);
      return { error: 'Invalid or expired multipart upload token.' };
    }
    const access = await resolveBrandAccess(repo, user, claims.blogId, { requireWrite: true });
    if (!access.ok || access.owner.userId !== claims.userId) {
      reply.code(access.ok ? 403 : access.status);
      return { error: access.ok ? 'Multipart upload does not belong to this workspace.' : access.error };
    }
    const aborted = await abortMultipartMediaUpload({ repo, env: req.env, claims });
    if ('error' in aborted) {
      reply.code(aborted.status);
      return { error: aborted.error };
    }
    return aborted;
  });

  app.post('/api/v2/media/upload', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const body = (req.body ?? {}) as {
      blogId?: number;
      filename?: string;
      mimeType?: string;
      dataBase64?: string;
    };
    if (!body.dataBase64 || !body.mimeType) {
      reply.code(400);
      return { error: 'mimeType and dataBase64 are required.' };
    }
    const access = await resolveBrandAccess(repo, user, body.blogId, { requireWrite: true });
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    const uploaded = await uploadMediaObject({
      repo,
      env: req.env,
      userId: access.owner.userId,
      blogId: access.brand.blogId,
      filename: body.filename || 'media',
      mimeType: body.mimeType,
      dataBase64: body.dataBase64,
      origin: getRequestOrigin(req)
    });
    if ('error' in uploaded) {
      reply.code(400);
      return { error: uploaded.error };
    }
    return { data: uploaded };
  });

  app.get('/api/v2/media', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const q = (req.query ?? {}) as { blogId?: string };
    const access = await resolveBrandAccess(repo, user, q.blogId);
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    const origin = getRequestOrigin(req);
    const items = await repo.listMediaAssets(access.brand.blogId);
    return {
      data: items.map((m) => ({
        ...m,
        url: resolvePublicMediaUrl(m, origin, req.env)
      }))
    };
  });

  app.get('/api/v2/media/:id/meta', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const { id } = req.params as { id: string };
    const row = await repo.getMediaAsset(id);
    if (!row) {
      reply.code(404);
      return { error: 'Media asset not found.' };
    }
    const access = await resolveBrandAccess(repo, user, row.blogId);
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    if (!row.r2Key.startsWith('vps:')) {
      return {
        data: {
          id: row.id,
          filename: row.filename,
          mimeType: row.mimeType,
          sizeBytes: row.sizeBytes,
          storage: req.env?.MEDIA_BUCKET ? 'r2' : 'database',
          hasThumbnail: false,
          thumbnailUrl: null,
          transcoded: false,
          processingStatus: 'unsupported'
        }
      };
    }
    const meta = await getVpsMediaMetadata(req.env, row.id);
    if (!meta.ok) {
      reply.code(meta.status);
      return { error: meta.error };
    }
    return { data: { ...meta.data, storage: 'vps' } };
  });

  app.post('/api/v2/media/:id/process', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const { id } = req.params as { id: string };
    const row = await repo.getMediaAsset(id);
    if (!row) {
      reply.code(404);
      return { error: 'Media asset not found.' };
    }
    const access = await resolveBrandAccess(repo, user, row.blogId, { requireWrite: true });
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    if (!row.r2Key.startsWith('vps:')) {
      reply.code(400);
      return {
        error:
          'Server-side ffmpeg auto-transcode and thumbnail extraction require a VPS-hosted media asset.'
      };
    }
    const body = (req.body ?? {}) as { forceTranscode?: boolean; wait?: boolean };
    const res = await triggerVpsMediaProcess(req.env, row.id, {
      forceTranscode: Boolean(body.forceTranscode),
      wait: Boolean(body.wait)
    });
    if (!res.ok) {
      reply.code(res.status);
      return { error: res.error };
    }
    reply.code(res.status);
    return { data: res.data };
  });

  app.get('/api/v2/media/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const payload = await readMediaObject({
      repo,
      env: req.env,
      id,
      rangeHeader: req.headers?.range
    });
    if (!payload) {
      reply.code(404);
      return { error: 'Media asset not found.' };
    }
    if ('rangeInvalid' in payload) {
      reply.code(416);
      reply.header('Content-Range', `bytes */${payload.totalSize}`);
      return { error: 'Requested byte range is not satisfiable.' };
    }
    if ('redirectUrl' in payload) {
      return { __redirectResponse: true as const, __redirectUrl: payload.redirectUrl };
    }
    reply.header('Content-Type', payload.contentType);
    reply.header('Cache-Control', payload.cacheControl);
    reply.header('Accept-Ranges', 'bytes');
    reply.header('Content-Length', String(payload.stream ? payload.contentLength : payload.bytes.byteLength));
    reply.header('Content-Security-Policy', "default-src 'none'; sandbox");
    reply.header('Cross-Origin-Resource-Policy', 'cross-origin');
    if (payload.isPartial && payload.totalSize !== undefined && payload.rangeStart !== undefined && payload.rangeEnd !== undefined) {
      reply.code(206);
      reply.header('Content-Range', `bytes ${payload.rangeStart}-${payload.rangeEnd}/${payload.totalSize}`);
    }
    return payload;
  });

  // ==========================================
  // 4. OAuth2 Social Integrations, Webhooks & Scheduler Cron Trigger
  // ==========================================
  const OAUTH_CONNECT_STATE_COOKIE = '_bm_oauth_connect_state';

  // SEC-18: External same-origin bridge script so popup callbacks work under strict `script-src 'self'` CSP.
  app.get('/api/v2/oauth/bridge.js', async (_req, reply) => {
    reply.header('Content-Type', 'application/javascript; charset=utf-8');
    reply.header('Cache-Control', 'public, max-age=3600');
    return OAUTH_POPUP_BRIDGE_SCRIPT;
  });

  app.get('/api/v2/oauth/providers', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const globalMeta = await repo.getGlobalMeta();
    return { data: listOAuthProviderStatuses(req.env, globalMeta, getRequestOrigin(req)) };
  });

  app.get('/api/v2/oauth/:network/authorize', async (req, reply) => {
    const auth = await requireAuthContext(req, reply, repo);
    if (!auth) return { error: 'Authentication required.' };
    if (auth.authMethod !== 'session') {
      reply.code(403);
      return {
        code: 'HUMAN_SESSION_REQUIRED',
        error: 'Connecting social channels requires a signed-in human browser session.'
      };
    }
    const user = auth.user;
    const { network } = req.params as { network: string };
    if (!isNetworkKey(network)) {
      reply.code(404);
      return { error: 'Unsupported network.' };
    }
    const q = (req.query ?? {}) as {
      blogId?: string;
      redirect?: string;
      mode?: string;
      method?: string;
    };
    const access = await resolveBrandAccess(repo, user, q.blogId, { requireAdmin: true });
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    const blogId = access.brand.blogId;
    const isPopup = q.mode === 'popup';
    const authMethod = q.method === 'instagram' ? 'instagram' : q.method === 'facebook' ? 'facebook' : undefined;
    const origin = getRequestOrigin(req);

    const res = await buildOAuthAuthorizeUrl({
      repo,
      env: req.env,
      userId: access.owner.userId,
      blogId,
      network,
      origin,
      mode: isPopup ? 'popup' : 'redirect',
      authMethod
    });
    if ('error' in res) {
      if (isPopup && q.redirect === '1') {
        reply.header('Content-Type', 'text/html; charset=utf-8');
        return buildOAuthPopupBridgeHtml({
          origin,
          ok: false,
          network,
          error: res.error,
          fallbackRedirectUrl: `${origin}/brands/connections?blogId=${blogId}&oauth=error&network=${encodeURIComponent(network)}&reason=${encodeURIComponent(res.error)}`
        });
      }
      reply.code(400);
      return { error: res.error };
    }
    // SEC-19: Bind each channel-connect attempt to its own attempt-specific HttpOnly cookie so
    // overlapping starts or callbacks across tabs never overwrite or clear another attempt's state.
    const stateHash = await sha256Hex(res.state);
    const attemptCookieName = `${OAUTH_CONNECT_STATE_COOKIE}_${stateHash.slice(0, 12)}`;
    reply.setCookie(attemptCookieName, stateHash, {
      path: '/api/v2/oauth',
      httpOnly: true,
      sameSite: 'lax',
      secure: isHttpsRequest(req),
      maxAge: 900
    });
    reply.header('Cache-Control', 'no-store');
    if (q.redirect === '1') {
      return { __redirectUrl: res.authorizeUrl } satisfies RedirectHttpPayload;
    }
    return { data: { authorizeUrl: res.authorizeUrl } };
  });

  app.get('/api/v2/oauth/:network/callback', async (req, reply) => {
    const { network } = req.params as { network: string };
    if (!isNetworkKey(network)) {
      reply.code(404);
      return { error: 'Unsupported network.' };
    }
    const q = (req.query ?? {}) as {
      code?: string;
      auth_code?: string;
      state?: string;
      error?: string;
      error_description?: string;
    };
    const origin = getRequestOrigin(req).replace(/\/+$/, '');
    const stateStr = q.state || '';
    const isPopup = stateStr.startsWith('oasp');
    const authCode = q.code || q.auth_code;
    const clearAttemptCookie = (hash: string) => {
      reply.clearCookie(`${OAUTH_CONNECT_STATE_COOKIE}_${hash.slice(0, 12)}`, {
        path: '/api/v2/oauth',
        httpOnly: true,
        sameSite: 'lax',
        secure: isHttpsRequest(req)
      });
    };
    reply.header('Cache-Control', 'no-store');

    const renderCallbackError = (reason: string) => {
      const fallbackUrl = `${origin}/brands/connections?oauth=error&network=${encodeURIComponent(network)}&reason=${encodeURIComponent(reason)}`;
      if (isPopup) {
        reply.header('Content-Type', 'text/html; charset=utf-8');
        return buildOAuthPopupBridgeHtml({
          origin,
          ok: false,
          network,
          error: reason,
          fallbackRedirectUrl: fallbackUrl
        });
      }
      return { __redirectUrl: fallbackUrl } satisfies RedirectHttpPayload;
    };

    if (q.error || !authCode || !q.state) {
      if (q.state) {
        const errStateHash = await sha256Hex(q.state);
        const errAttemptCookie = getCookieValue(req, `${OAUTH_CONNECT_STATE_COOKIE}_${errStateHash.slice(0, 12)}`) || '';
        if (errAttemptCookie && timingSafeEqualStr(errAttemptCookie, errStateHash)) {
          clearAttemptCookie(errStateHash);
        }
      }
      const reason = q.error_description || q.error || 'cancelled';
      return renderCallbackError(reason);
    }

    // SEC-19: Require an active human browser session AND a matching per-attempt HttpOnly state
    // cookie before consuming OAuth state or connecting any social account.
    const auth = await resolveAuthContext(req, repo);
    if (!auth || auth.authMethod !== 'session') {
      return renderCallbackError('Active browser sign-in session required to finish connecting this channel.');
    }
    const expectedStateHash = await sha256Hex(q.state);
    const attemptCookieVal =
      getCookieValue(req, `${OAUTH_CONNECT_STATE_COOKIE}_${expectedStateHash.slice(0, 12)}`) || '';
    if (!attemptCookieVal || !timingSafeEqualStr(attemptCookieVal, expectedStateHash)) {
      return renderCallbackError('Invalid or missing OAuth state cookie. Please restart the connection from Voution.');
    }
    clearAttemptCookie(expectedStateHash);

    const res = await exchangeOAuthCallback({
      repo,
      env: req.env,
      network,
      code: authCode,
      state: q.state,
      authenticatedUser: auth.user
    });

    if ('error' in res) {
      const fallbackUrl = `${origin}/brands/connections?oauth=error&network=${encodeURIComponent(network)}&reason=${encodeURIComponent(res.error)}`;
      if (res.popup || isPopup) {
        reply.header('Content-Type', 'text/html; charset=utf-8');
        return buildOAuthPopupBridgeHtml({
          origin,
          ok: false,
          network,
          error: res.error,
          fallbackRedirectUrl: fallbackUrl
        });
      }
      return { __redirectUrl: fallbackUrl } satisfies RedirectHttpPayload;
    }

    if (res.popup) {
      reply.header('Content-Type', 'text/html; charset=utf-8');
      return buildOAuthPopupBridgeHtml({
        origin,
        ok: true,
        network,
        accountHandle: res.accountHandle,
        fallbackRedirectUrl: res.redirectUrl
      });
    }
    return { __redirectUrl: res.redirectUrl } satisfies RedirectHttpPayload;
  });

  const verifyMetaSignedRequest = async (
    signedRequest: string,
    secrets: string[]
  ): Promise<{ user_id?: string; algorithm?: string; issued_at?: number } | null> => {
    const parts = signedRequest.trim().split('.');
    if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
    const [encodedSig, encodedPayload] = parts;
    const decodeBase64Url = (input: string): Uint8Array | null => {
      try {
        const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (input.length % 4)) % 4);
        const binary = atob(padded);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
        return bytes;
      } catch {
        return null;
      }
    };
    const sigBytes = decodeBase64Url(encodedSig);
    const payloadBytes = decodeBase64Url(encodedPayload);
    if (!sigBytes || sigBytes.length !== 32 || !payloadBytes) return null;
    let sigHex = '';
    for (let i = 0; i < sigBytes.length; i += 1) sigHex += sigBytes[i].toString(16).padStart(2, '0');
    let parsedUnknown: unknown;
    try {
      parsedUnknown = JSON.parse(new TextDecoder().decode(payloadBytes));
    } catch {
      return null;
    }
    if (!parsedUnknown || typeof parsedUnknown !== 'object' || Array.isArray(parsedUnknown)) {
      return null;
    }
    const rawObj = parsedUnknown as Record<string, unknown>;
    if (rawObj.algorithm !== undefined) {
      if (typeof rawObj.algorithm !== 'string' || rawObj.algorithm.toUpperCase() !== 'HMAC-SHA256') {
        return null;
      }
    }
    if (
      rawObj.user_id !== undefined &&
      typeof rawObj.user_id !== 'string' &&
      typeof rawObj.user_id !== 'number'
    ) {
      return null;
    }
    if (rawObj.issued_at !== undefined && typeof rawObj.issued_at !== 'number') {
      return null;
    }
    const parsed: { user_id?: string; algorithm?: string; issued_at?: number } = {
      user_id: rawObj.user_id !== undefined ? String(rawObj.user_id) : undefined,
      algorithm: typeof rawObj.algorithm === 'string' ? rawObj.algorithm : undefined,
      issued_at: typeof rawObj.issued_at === 'number' ? rawObj.issued_at : undefined
    };
    for (const secret of secrets) {
      if (!secret) continue;
      const expectedHex = (await hmacSha256Hex(secret, encodedPayload)).toLowerCase();
      if (timingSafeEqualStr(sigHex, expectedHex)) {
        return parsed;
      }
    }
    return null;
  };

  // Meta App Review compliance callbacks (INFO-05): Deauthorize & Data Deletion
  app.post('/api/v2/webhooks/meta/deauthorize', async (req, reply) => {
    const meta = await repo.getGlobalMeta();
    const secrets = [
      req.env?.META_APP_SECRET || '',
      resolveProviderCredentials('meta', req.env, meta).clientSecret || '',
      resolveProviderCredentials('facebook_login', req.env, meta).clientSecret || '',
      resolveProviderCredentials('instagram', req.env, meta).clientSecret || ''
    ].filter(Boolean);
    if (secrets.length === 0) {
      reply.code(503);
      return { error: 'Meta app secret is not configured.' };
    }
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as { signed_request?: unknown };
    const signedReq = typeof body.signed_request === 'string' ? body.signed_request : '';
    const parsed = signedReq ? await verifyMetaSignedRequest(signedReq, secrets) : null;
    if (!parsed) {
      reply.code(401);
      return { error: 'Invalid Meta signed_request.' };
    }
    return {
      ok: true,
      deauthorized: true,
      providerUserId: typeof parsed.user_id === 'string' ? parsed.user_id : null
    };
  });

  app.post('/api/v2/webhooks/meta/data-deletion', async (req, reply) => {
    const meta = await repo.getGlobalMeta();
    const secrets = [
      req.env?.META_APP_SECRET || '',
      resolveProviderCredentials('meta', req.env, meta).clientSecret || '',
      resolveProviderCredentials('facebook_login', req.env, meta).clientSecret || '',
      resolveProviderCredentials('instagram', req.env, meta).clientSecret || ''
    ].filter(Boolean);
    if (secrets.length === 0) {
      reply.code(503);
      return { error: 'Meta app secret is not configured.' };
    }
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as { signed_request?: unknown };
    const signedReq = typeof body.signed_request === 'string' ? body.signed_request : '';
    const parsed = signedReq ? await verifyMetaSignedRequest(signedReq, secrets) : null;
    if (!parsed) {
      reply.code(401);
      return { error: 'Invalid Meta signed_request.' };
    }
    const providerUserId = typeof parsed.user_id === 'string' ? parsed.user_id.trim() : '';
    if (!providerUserId) {
      reply.code(400);
      return { error: 'Missing Meta user_id in signed_request.' };
    }
    const nowIso = new Date().toISOString();
    const persisted = await repo.updateGlobalMeta<{
      confirmationCode: string;
      providerUserId: string;
      status: 'PENDING' | 'COMPLETED';
      requestedAt: string;
      updatedAt: string;
    }>((globalMeta) => {
      const pendingMap = { ...(globalMeta.metaDataDeletionPending ?? {}) };
      const archiveMap = { ...(globalMeta.metaDataDeletionRequests ?? {}) };
      const existingPending = Object.values(pendingMap).find(
        (entry) => entry.providerUserId === providerUserId
      );
      if (existingPending) {
        return { save: false, value: existingPending };
      }
      const existingLegacyPending = Object.values(archiveMap).find(
        (entry) => entry.providerUserId === providerUserId && entry.status === 'PENDING'
      );
      if (existingLegacyPending) {
        return { save: false, value: existingLegacyPending };
      }
      const confirmationCode = randomToken('mdd', 10);
      const record = {
        confirmationCode,
        providerUserId,
        status: 'PENDING' as const,
        requestedAt: nowIso,
        updatedAt: nowIso
      };
      // Store outstanding PENDING requests separately so they are NEVER evicted to make room for new callbacks.
      pendingMap[confirmationCode] = record;
      globalMeta.metaDataDeletionPending = pendingMap;
      return { save: true, value: record };
    });
    const confirmationCode = persisted.value.confirmationCode;
    const origin = getRequestOrigin(req);
    return {
      url: `${origin}/legal/data-deletion?code=${encodeURIComponent(confirmationCode)}`,
      confirmation_code: confirmationCode
    };
  });

  app.get('/api/v2/public/meta/data-deletion/:code', async (req, reply) => {
    const code = String((req.params as { code?: string }).code || '').trim();
    if (!/^mdd_[A-Za-z0-9_-]{6,64}$/.test(code)) {
      reply.code(404);
      return { error: 'Data deletion request not found.' };
    }
    const globalMeta = await repo.getGlobalMeta();
    const pendingMap = globalMeta.metaDataDeletionPending;
    const archiveMap = globalMeta.metaDataDeletionRequests;
    const record =
      (pendingMap && Object.hasOwn(pendingMap, code) ? pendingMap[code] : undefined) ||
      (archiveMap && Object.hasOwn(archiveMap, code) ? archiveMap[code] : undefined);
    if (!record) {
      reply.code(404);
      return { error: 'Data deletion request not found.' };
    }
    reply.header('Cache-Control', 'no-store');
    return {
      data: {
        confirmationCode: record.confirmationCode,
        status: record.status,
        requestedAt: record.requestedAt,
        updatedAt: record.updatedAt
      }
    };
  });

  app.get('/api/v2/backoffice/meta/data-deletion', async (req, reply) => {
    const guard = await requireAdminSession(req, reply, repo);
    if (!guard.ok) return guard.response;
    const globalMeta = await repo.getGlobalMeta();
    const pending = Object.values(globalMeta.metaDataDeletionPending ?? {});
    const archived = Object.values(globalMeta.metaDataDeletionRequests ?? {});
    return {
      data: {
        pending,
        archived
      }
    };
  });

  app.post('/api/v2/backoffice/meta/data-deletion/:code/complete', async (req, reply) => {
    const guard = await requireAdminSession(req, reply, repo);
    if (!guard.ok) return guard.response;
    const code = String((req.params as { code?: string }).code || '').trim();
    if (!/^mdd_[A-Za-z0-9_-]{6,64}$/.test(code)) {
      reply.code(404);
      return { error: 'Data deletion request not found.' };
    }
    const globalMeta = await repo.getGlobalMeta();
    const pendingMap = globalMeta.metaDataDeletionPending;
    const archiveMap = globalMeta.metaDataDeletionRequests;
    const targetRecord =
      (pendingMap && Object.hasOwn(pendingMap, code) ? pendingMap[code] : undefined) ||
      (archiveMap && Object.hasOwn(archiveMap, code) ? archiveMap[code] : undefined);
    if (!targetRecord) {
      reply.code(404);
      return { error: 'Data deletion request not found.' };
    }
    if (targetRecord.status === 'COMPLETED') {
      return { data: targetRecord };
    }

    // Resolve the Meta providerUserId across linked social identities, persisted app-scoped
    // grantor links, direct matching credentials, and any operator-confirmed additionalTargets.
    const body = (req.body ?? {}) as {
      additionalTargets?: Array<{ blogId?: number; network?: string }>;
      grantorResolved?: boolean;
    };
    const providerUserId = targetRecord.providerUserId;
    const metaNetworks: NetworkKey[] = ['facebook', 'instagram', 'threads', 'metaAds'];
    const extraTargetKeys = new Set<string>();
    if (body.additionalTargets !== undefined && !Array.isArray(body.additionalTargets)) {
      reply.code(400);
      return { error: 'Expected an array of Meta targets.' };
    }
    for (const item of body.additionalTargets ?? []) {
      const blogId = Number(item?.blogId);
      const network = item?.network as NetworkKey;
      if (!Number.isSafeInteger(blogId) || blogId <= 0 || !metaNetworks.includes(network)) {
        reply.code(400);
        return { error: 'Invalid Meta target.' };
      }
      extraTargetKeys.add(`${blogId}:${network}`);
    }

    const pendingEntry = pendingMap && Object.hasOwn(pendingMap, code) ? pendingMap[code] : undefined;
    type Target = NonNullable<NonNullable<typeof pendingEntry>['pendingDisconnects']>[number];
    const targets = new Map<string, Target>();
    for (const target of pendingEntry?.pendingDisconnects ?? []) {
      if (metaNetworks.includes(target.network) && target.connectAttemptId !== undefined) {
        targets.set(`${target.blogId}:${target.network}`, target);
      }
    }
    const grantorHash = await sha256Hex(providerUserId);
    const legacyLinks = globalMeta.metaGrantorLinks?.[providerUserId] ?? [];
    const allUsers = await repo.listUsers();
    const linkedAccountIds = new Set<number>();
    const unresolvedCandidates: Array<{
      userId: number;
      blogId: number;
      network: NetworkKey;
      accountId: string;
      accountHandle: string;
    }> = [];

    for (const summary of allUsers) {
      const account = await repo.getUserById(summary.userId, { chunks: 'none' });
      if (!account) continue;
      const hasLinkedMeta = (account.workspace.user.socialIdentities ?? []).some(
        (id) => id.provider === 'facebook' && id.providerUserId === providerUserId
      );
      if (hasLinkedMeta) {
        linkedAccountIds.add(account.userId);
      }

      for (const brand of account.workspace.brands) {
        const creds = await repo.listOAuthCredentialsByBlog(brand.blogId);
        for (const network of metaNetworks) {
          const key = `${brand.blogId}:${network}`;
          const cred = creds.find(c => c.network === network);
          const conn = brand.connections?.[network];
          if (!cred && !conn?.connected) {
            if (targets.has(key)) extraTargetKeys.delete(key);
            continue;
          }
          const accountId = cred?.accountId ?? conn?.accountId ?? null;
          const previous = targets.get(key);
          if (previous) {
            // Never rebind a persisted plan to a new occupant, even on operator retry.
            if (previous.connectAttemptId === (conn?.connectAttemptId ?? null) &&
                previous.accountId === accountId) {
              // Token refresh changes updatedAt without changing the durable grant identity.
              if (previous.connectAttemptId) targets.set(key, { ...previous, credentialUpdatedAt: cred?.updatedAt ?? null });
              extraTargetKeys.delete(key);
            }
            continue;
          }
          const known = conn?.metaGrantorHash;
          const legacyMatch = known === undefined && legacyLinks.some(link =>
            link.userId === account.userId && link.blogId === brand.blogId && link.network === network &&
            link.accountId === accountId && link.updatedAt === cred?.updatedAt);
          if (known && known !== grantorHash) continue;
          if (known === grantorHash || legacyMatch || accountId === providerUserId || extraTargetKeys.has(key)) {
            targets.set(key, {
              userId: account.userId, blogId: brand.blogId, network, accountId,
              connectAttemptId: conn?.connectAttemptId ?? null, credentialUpdatedAt: cred?.updatedAt ?? null
            });
            extraTargetKeys.delete(key);
          } else {
            unresolvedCandidates.push({
              userId: account.userId, blogId: brand.blogId, network,
              accountId: accountId ?? '', accountHandle: cred?.accountHandle ?? conn?.accountHandle ?? ''
            });
          }
        }
      }
    }

    if (extraTargetKeys.size) {
      reply.code(400);
      return { error: 'Unknown or superseded Meta targets.', targets: [...extraTargetKeys] };
    }
    if (unresolvedCandidates.length > 0 && body.grantorResolved !== true) {
      reply.code(409);
      return {
        code: 'META_GRANTOR_RESOLUTION_REQUIRED',
        error:
          'One or more Meta Page/asset credentials lack an app-scoped grantor mapping. Verify which credentials were granted by this user and re-submit with additionalTargets (and grantorResolved: true once confirmed).',
        unresolvedCandidates
      };
    }

    const targetList = Array.from(targets.values());
    const planId = randomToken('plan', 16);
    // Persist the disconnect targets BEFORE deleting credentials so a transient workspace
    // save failure remains fully retryable even after the OAuth credential row is gone.
    const planned = await repo.updateGlobalMeta((metaDoc) => {
      const nextPending = { ...(metaDoc.metaDataDeletionPending ?? {}) };
      const nextArchive = { ...(metaDoc.metaDataDeletionRequests ?? {}) };
      const existing =
        (Object.hasOwn(nextPending, code) ? nextPending[code] : undefined) ||
        (Object.hasOwn(nextArchive, code) ? nextArchive[code] : undefined);
      if (!existing || existing.status === 'COMPLETED' ||
          nextPending[code]?.planId !== pendingEntry?.planId) {
        return { save: false, value: false };
      }
      nextPending[code] = {
        confirmationCode: existing.confirmationCode,
        providerUserId: existing.providerUserId,
        status: 'PENDING',
        requestedAt: existing.requestedAt,
        updatedAt: new Date().toISOString(),
        planId,
        pendingDisconnects: targetList
      };
      if (Object.hasOwn(nextArchive, code) && nextArchive[code]?.status === 'PENDING') {
        delete nextArchive[code];
        metaDoc.metaDataDeletionRequests = nextArchive;
      }
      metaDoc.metaDataDeletionPending = nextPending;
      return { save: true, value: true };
    });
    if (!planned.value) {
      reply.code(409);
      return { error: 'Deletion plan changed. Refresh before retrying.' };
    }

    let unlinkedIdentities = 0;
    let deletedCredentials = 0;

    for (const userId of linkedAccountIds) {
      const res = await runAtomicUserMutation(
        repo,
        userId,
        (fresh) => {
          const before = fresh.workspace.user.socialIdentities ?? [];
          const filtered = before.filter(
            (id) => !(id.provider === 'facebook' && id.providerUserId === providerUserId)
          );
          if (filtered.length === before.length) return { save: false, value: 0 };
          fresh.workspace.user.socialIdentities = filtered;
          return { save: true, value: before.length - filtered.length };
        },
        { hydration: { chunks: 'none' } }
      );
      unlinkedIdentities += res?.value ?? 0;
    }

    for (const target of targetList) {
      const result = await runAtomicUserMutation(
        repo, target.userId,
        async (fresh) => {
          const brand = fresh.workspace.brands.find(b => b.blogId === target.blogId);
          const conn = brand?.connections?.[target.network];
          const cred = await repo.getOAuthCredential(target.blogId, target.network);
          if ((conn?.connectAttemptId ?? null) !== target.connectAttemptId ||
              (cred?.accountId ?? conn?.accountId ?? null) !== target.accountId) {
            return { save: false, value: false };
          }
          if (cred && cred.updatedAt !== target.credentialUpdatedAt) {
            return { save: false, value: 'changed' as const };
          }
          if (!cred && !conn?.connected) return { save: false, value: false };
          if (conn) {
            conn.connected = false;
            conn.verified = false;
            conn.accountId = null;
            conn.accountHandle = null;
            delete conn.metaGrantorHash;
            delete conn.connectAttemptId;
          }
          return { save: true, value: Boolean(cred) };
        },
        { hydration: { chunks: 'none' }, saveOptions: { disconnectCredential: {
          blogId: target.blogId, network: target.network, updatedAt: target.credentialUpdatedAt ?? null
        } } }
      );
      if (result?.value === 'changed') {
        reply.code(409);
        return { error: 'Credential changed during deletion. Review the pending grant.' };
      }
      if (result?.value) deletedCredentials += 1;
    }

    const completedAt = new Date().toISOString();
    const resolutionNote = `Unlinked ${unlinkedIdentities} social identity(ies) and deleted ${deletedCredentials} Meta credential(s).`;
    const finished = await repo.updateGlobalMeta((metaDoc) => {
      const nextPending = { ...(metaDoc.metaDataDeletionPending ?? {}) };
      const nextArchive = { ...(metaDoc.metaDataDeletionRequests ?? {}) };
      const source =
        (Object.hasOwn(nextPending, code) ? nextPending[code] : undefined) ||
        (Object.hasOwn(nextArchive, code) ? nextArchive[code] : undefined);
      if (!source || nextPending[code]?.planId !== planId) return { save: false, value: null };
      delete nextPending[code];

      // Migrate any legacy PENDING records out of metaDataDeletionRequests BEFORE pruning so
      // archive compaction can never evict an active pending request.
      for (const [legacyCode, rec] of Object.entries(nextArchive)) {
        if (rec?.status === 'PENDING') {
          if (legacyCode !== code && !Object.hasOwn(nextPending, legacyCode)) {
            nextPending[legacyCode] = {
              confirmationCode: rec.confirmationCode,
              providerUserId: rec.providerUserId,
              status: 'PENDING',
              requestedAt: rec.requestedAt,
              updatedAt: rec.updatedAt
            };
          }
          delete nextArchive[legacyCode];
        }
      }

      if (metaDoc.metaGrantorLinks && Object.hasOwn(metaDoc.metaGrantorLinks, providerUserId)) {
        const nextGrantors = { ...metaDoc.metaGrantorLinks };
        delete nextGrantors[providerUserId];
        metaDoc.metaGrantorLinks = nextGrantors;
      }

      const completedRecord = {
        confirmationCode: source.confirmationCode,
        providerUserId: source.providerUserId,
        status: 'COMPLETED' as const,
        requestedAt: source.requestedAt,
        updatedAt: completedAt,
        completedAt,
        resolutionNote
      };
      nextArchive[code] = completedRecord;
      const completedEntries = Object.entries(nextArchive).filter(([, rec]) => rec?.status === 'COMPLETED');
      metaDoc.metaDataDeletionPending = nextPending;
      // Only completed records are subject to bounded archive retention.
      metaDoc.metaDataDeletionRequests =
        completedEntries.length > 1000
          ? Object.fromEntries(completedEntries.slice(-1000))
          : Object.fromEntries(completedEntries);
      return { save: true, value: completedRecord };
    });

    if (!finished.value) {
      reply.code(409);
      return { error: 'Deletion plan changed. Refresh before retrying.' };
    }
    logBackofficeAudit(guard.user.userId, 'meta_data_deletion_complete', {
      confirmationCode: code,
      unlinkedIdentities,
      deletedCredentials
    });
    return { data: finished.value };
  });

  // Meta / Social Webhook Verification & Event Ingestion (Fail-Closed)
  app.get('/api/v2/webhooks/:network', async (req, reply) => {
    const q = (req.query ?? {}) as Record<string, string | undefined>;
    if (!isNetworkKey((req.params as { network: string }).network)) {
      reply.code(404);
      return { error: 'Unsupported network.' };
    }
    const mode = q['hub.mode'];
    const token = q['hub.verify_token'] || '';
    const challenge = q['hub.challenge'];
    const expected = req.env?.META_WEBHOOK_VERIFY_TOKEN;
    if (!expected) {
      reply.code(503);
      return { error: 'META_WEBHOOK_VERIFY_TOKEN is not configured in Cloudflare secrets.' };
    }
    if (mode === 'subscribe' && challenge && timingSafeEqualStr(token, expected)) {
      reply.header('Content-Type', 'text/plain; charset=utf-8');
      return challenge;
    }
    reply.code(403);
    return { error: 'Webhook verification failed.' };
  });

  const resolveWebhookSigningSecret = (
    network: NetworkKey,
    env: EdgeEnv | undefined,
    meta: PlatformGlobalMeta
  ): string =>
    (network === 'threads' ? resolveProviderCredentials('threads', env, meta).clientSecret : '') ||
    env?.META_APP_SECRET ||
    resolveProviderCredentials('meta', env, meta).clientSecret ||
    (network === 'instagram' ? resolveProviderCredentials('instagram', env, meta).clientSecret : '');

  app.post('/api/v2/webhooks/:network', async (req, reply) => {
    const { network } = req.params as { network: string };
    if (!isNetworkKey(network)) {
      reply.code(404);
      return { error: 'Unsupported network.' };
    }
    const webhookGlobalMeta = await repo.getGlobalMeta();
    const resolvedMetaSecret = resolveWebhookSigningSecret(network, req.env, webhookGlobalMeta);
    if (!resolvedMetaSecret) {
      reply.code(503);
      return {
        error:
          'META_APP_SECRET is not configured in Cloudflare secrets or Backoffice OAuth2 Providers. Webhook ingestion is disabled.'
      };
    }
    if (typeof req.rawBody !== 'string' || !req.rawBody) {
      reply.code(400);
      return { error: 'Raw webhook payload is required for signature verification.' };
    }
    const rawBody = req.rawBody;
    const sigHeader = req.headers?.['x-hub-signature-256'];
    const valid = await verifyWebhookSignature(resolvedMetaSecret, rawBody, sigHeader);
    if (!valid) {
      reply.code(401);
      return { error: 'Invalid webhook signature.' };
    }

    interface NormalizedWebhookEvent {
      externalEventId: string | null;
      accountId: string | null;
      blogId?: number;
      trackingKey?: string;
      channelType: 'DM' | 'COMMENT' | 'REVIEW';
      channelSubtype: InboxChannelSubtype;
      eventKind: 'comment' | 'dm_keyword' | 'story_reply' | 'story_mention';
      isFollower?: boolean | null;
      contactName: string;
      contactHandle: string;
      senderId: string | null;
      commentId: string | null;
      postId: string | null;
      postbackPayload: string | null;
      text: string;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const normalizedEvents: NormalizedWebhookEvent[] = [];

    if (Array.isArray(body.entry)) {
      for (const rawEntry of body.entry as Array<Record<string, unknown>>) {
        const entryAccountId = rawEntry.id ? String(rawEntry.id) : null;

        // 1. Meta Messaging events (Instagram Direct, Story reply/mention, Quick Replies, Postbacks & Facebook Messenger)
        if (Array.isArray(rawEntry.messaging)) {
          for (const item of rawEntry.messaging as Array<Record<string, unknown>>) {
            const msgObj = (item.message ?? {}) as Record<string, unknown>;
            if (msgObj.is_echo === true) continue;
            const postbackObj = (item.postback ?? {}) as Record<string, unknown>;
            const quickReplyObj = (msgObj.quick_reply ?? {}) as Record<string, unknown>;
            const postbackPayload =
              (typeof postbackObj.payload === 'string' && postbackObj.payload.trim()
                ? postbackObj.payload.trim()
                : null) ||
              (typeof quickReplyObj.payload === 'string' && quickReplyObj.payload.trim()
                ? quickReplyObj.payload.trim()
                : null);
            const replyTo = (msgObj.reply_to ?? {}) as Record<string, unknown>;
            const attachments = Array.isArray(msgObj.attachments)
              ? (msgObj.attachments as Array<Record<string, unknown>>)
              : [];
            const isStoryMention = attachments.some((a) => String(a?.type || '') === 'story_mention');
            const isStoryReply = Boolean(replyTo && replyTo.story && typeof replyTo.story === 'object');
            const rawText =
              (typeof msgObj.text === 'string' ? msgObj.text.trim() : '') ||
              (typeof postbackObj.title === 'string' ? postbackObj.title.trim() : '');
            const text = rawText || (isStoryMention ? '[Story mention]' : postbackPayload ? '[Button tap]' : '');
            if (!text && !postbackPayload) continue;
            const senderObj = (item.sender ?? {}) as Record<string, unknown>;
            const senderId = senderObj.id ? String(senderObj.id) : null;
            if (senderId && entryAccountId && senderId === entryAccountId) continue;
            const mid =
              (msgObj.mid ? String(msgObj.mid) : null) ||
              (postbackObj.mid ? String(postbackObj.mid) : null) ||
              (postbackPayload && senderId
                ? `pb:${senderId}:${postbackPayload}:${String(item.timestamp ?? '')}`
                : null);
            const handle = senderId ? `@${senderId}` : '@visitor';
            const eventKind: NormalizedWebhookEvent['eventKind'] = isStoryMention
              ? 'story_mention'
              : isStoryReply
                ? 'story_reply'
                : 'dm_keyword';
            const channelSubtype: InboxChannelSubtype = isStoryMention
              ? 'story_mention'
              : isStoryReply
                ? 'story_reply'
                : network === 'facebook'
                  ? 'messenger'
                  : 'dm';
            const isFollower =
              typeof senderObj.is_user_follow_business === 'boolean'
                ? senderObj.is_user_follow_business
                : typeof item.is_follower === 'boolean'
                  ? item.is_follower
                  : null;
            normalizedEvents.push({
              externalEventId: mid,
              accountId: entryAccountId,
              channelType: 'DM',
              channelSubtype,
              eventKind,
              isFollower,
              contactName: handle,
              contactHandle: handle,
              senderId,
              commentId: null,
              postId: null,
              postbackPayload,
              text
            });
          }
        }

        // 2. Meta Changes events (Instagram comments, mentions & Facebook feed comments)
        if (Array.isArray(rawEntry.changes)) {
          for (const change of rawEntry.changes as Array<Record<string, unknown>>) {
            const field = String(change.field || '');
            const val = (change.value ?? {}) as Record<string, unknown>;
            const isComment =
              field === 'comments' ||
              field === 'live_comments' ||
              (field === 'feed' && String(val.item || '') === 'comment');
            const isMentionField = field === 'mentions';
            if (!isComment && !isMentionField) continue;
            if (val.verb && String(val.verb) !== 'add') continue;
            const rawText =
              typeof val.text === 'string'
                ? val.text.trim()
                : typeof val.message === 'string'
                  ? val.message.trim()
                  : '';
            const text = rawText || (isMentionField ? '[Story mention]' : '');
            if (!text) continue;

            const fromObj = (val.from ?? {}) as Record<string, unknown>;
            const senderId = fromObj.id ? String(fromObj.id) : null;
            if (senderId && entryAccountId && senderId === entryAccountId) continue;
            const commentId = val.id
              ? String(val.id)
              : val.comment_id
                ? String(val.comment_id)
                : null;
            const mediaObj =
              val.media && typeof val.media === 'object' ? (val.media as Record<string, unknown>) : {};
            const postId =
              (mediaObj.id ? String(mediaObj.id) : null) ||
              (val.media_id ? String(val.media_id) : null) ||
              (val.post_id ? String(val.post_id) : null) ||
              (val.parent_id ? String(val.parent_id) : null);
            const rawUsername = typeof fromObj.username === 'string' ? fromObj.username.trim() : '';
            const rawName = typeof fromObj.name === 'string' ? fromObj.name.trim() : '';
            const contactHandle = rawUsername
              ? rawUsername.startsWith('@')
                ? rawUsername
                : `@${rawUsername}`
              : senderId
                ? `@${senderId}`
                : '@visitor';
            const contactName = rawName || rawUsername || contactHandle;
            const treatAsStoryMention = isMentionField && (!commentId || Boolean(val.story_id));
            const isFollower =
              typeof fromObj.is_follower === 'boolean'
                ? fromObj.is_follower
                : typeof val.is_follower === 'boolean'
                  ? val.is_follower
                  : null;

            normalizedEvents.push({
              externalEventId:
                commentId ||
                (val.story_id ? `story:${String(val.story_id)}` : val.media_id ? `mention:${String(val.media_id)}` : null),
              accountId: entryAccountId,
              channelType: treatAsStoryMention ? 'DM' : 'COMMENT',
              channelSubtype: treatAsStoryMention ? 'story_mention' : 'comment',
              eventKind: treatAsStoryMention ? 'story_mention' : 'comment',
              isFollower,
              contactName,
              contactHandle,
              senderId,
              commentId: treatAsStoryMention ? null : commentId,
              postId,
              postbackPayload: null,
              text
            });
          }
        }
      }
    } else if (
      (typeof body.text === 'string' && body.text.trim()) ||
      (typeof body.postbackPayload === 'string' && body.postbackPayload.trim())
    ) {
      const contactHandle =
        typeof body.contactHandle === 'string' && body.contactHandle.trim()
          ? body.contactHandle.trim()
          : '@visitor';
      const contactName =
        typeof body.contactName === 'string' && body.contactName.trim()
          ? body.contactName.trim()
          : contactHandle;
      const rawType = body.channelType;
      const postbackPayload =
        typeof body.postbackPayload === 'string' && body.postbackPayload.trim()
          ? body.postbackPayload.trim()
          : null;
      const channelType =
        postbackPayload
          ? 'DM'
          : rawType === 'DM' || rawType === 'COMMENT' || rawType === 'REVIEW'
            ? rawType
            : 'COMMENT';
      const rawKind = body.eventKind;
      const eventKind: NormalizedWebhookEvent['eventKind'] =
        postbackPayload
          ? 'dm_keyword'
          : rawKind === 'comment' ||
              rawKind === 'dm_keyword' ||
              rawKind === 'story_reply' ||
              rawKind === 'story_mention'
            ? rawKind
            : channelType === 'DM'
              ? 'dm_keyword'
              : 'comment';
      const rawSub = body.channelSubtype;
      const channelSubtype: InboxChannelSubtype =
        rawSub === 'dm' ||
        rawSub === 'messenger' ||
        rawSub === 'comment' ||
        rawSub === 'story_reply' ||
        rawSub === 'story_mention' ||
        rawSub === 'review'
          ? rawSub
          : eventKind === 'story_reply'
            ? 'story_reply'
            : eventKind === 'story_mention'
              ? 'story_mention'
              : channelType === 'REVIEW'
                ? 'review'
                : channelType === 'DM'
                  ? network === 'facebook'
                    ? 'messenger'
                    : 'dm'
                  : 'comment';
      const postId =
        (typeof body.postId === 'string' && body.postId.trim() ? body.postId.trim() : null) ||
        (typeof body.mediaId === 'string' && body.mediaId.trim() ? body.mediaId.trim() : null);
      normalizedEvents.push({
        externalEventId: typeof body.eventId === 'string' && body.eventId.trim() ? body.eventId.trim() : null,
        accountId: typeof body.accountId === 'string' && body.accountId.trim() ? body.accountId.trim() : null,
        blogId: body.blogId ? Number(body.blogId) : undefined,
        trackingKey: typeof body.trackingKey === 'string' ? body.trackingKey : undefined,
        channelType,
        channelSubtype,
        eventKind,
        isFollower: typeof body.isFollower === 'boolean' ? body.isFollower : null,
        contactName,
        contactHandle,
        senderId: typeof body.senderId === 'string' ? body.senderId.trim() : null,
        commentId: typeof body.commentId === 'string' ? body.commentId.trim() : null,
        postId,
        postbackPayload,
        text: typeof body.text === 'string' && body.text.trim() ? body.text.trim() : '[Button tap]'
      });
    }

    if (normalizedEvents.length === 0) {
      return {
        ok: true,
        processedEvents: 0,
        deduplicatedEvents: 0,
        triggeredFlows: 0,
        deliveredFlows: 0,
        delayedFlows: 0,
        hiddenSpamCount: 0,
        likedCommentsCount: 0
      };
    }

    let processedEvents = 0;
    let deduplicatedEvents = 0;
    let triggeredFlows = 0;
    let deliveredFlows = 0;
    let delayedFlows = 0;
    let hiddenSpamCount = 0;
    let likedCommentsCount = 0;
    let lastThreadId: string | undefined;

    for (const ev of normalizedEvents) {
      let targetUserId = 0;
      let targetBlogId = 0;

      if (ev.accountId) {
        let cred = await repo.findOAuthCredentialByAccountId(network, ev.accountId);
        if (!cred && network === 'instagram') {
          cred = await repo.findOAuthCredentialByAccountId('facebook', ev.accountId);
        }
        if (cred) {
          targetUserId = cred.userId;
          targetBlogId = cred.blogId;
        }
      }
      if (!targetBlogId && ev.blogId) {
        const ownerRow = await repo.getBrandOwner(ev.blogId);
        if (ownerRow) {
          targetUserId = ownerRow.userId;
          targetBlogId = ownerRow.blogId;
        }
      }
      if (!targetBlogId && ev.trackingKey) {
        const ownerRow = await repo.getBrandByTrackingKey(ev.trackingKey);
        if (ownerRow) {
          targetUserId = ownerRow.userId;
          targetBlogId = ownerRow.blogId;
        }
      }
      if (!targetUserId || !targetBlogId) continue;

      const eventKey = ev.externalEventId ? `${network}:${ev.externalEventId}` : null;
      if (eventKey) {
        const claimed = await repo.claimWebhookEvent(eventKey, network, targetBlogId, 60);
        if (!claimed) {
          deduplicatedEvents += 1;
          continue;
        }
      }

      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      let inboundResult: {
        threadId: string;
        alreadyRecorded: boolean;
        spamMatches: MatchedSpamFlow[];
        dmMatches: MatchedAutomationFlow[];
      } | null = null;

      try {
        // 0. Load durable contact continuation states & active dedup locks for this contact, and
        // resolve Instagram follow status live ONLY when an active follow gate would be evaluated.
        const dedupeKey = ev.senderId ? `${ev.senderId}:${ev.postId || 'global'}` : null;
        const previewOwner =
          ev.senderId || network === 'instagram'
            ? await repo.getUserById(targetUserId, { chunks: 'none' })
            : null;
        const previewFlows = previewOwner?.workspace.flows ?? [];
        await recoverFlowPrompt(repo, {
          flows: previewFlows, blogId: targetBlogId, network, senderId: ev.senderId, nowMs,
          eventKind: ev.eventKind, text: ev.text, postbackPayload: ev.postbackPayload
        });
        const contactStates = ev.senderId
          ? await repo.listFlowContactStates(targetBlogId, network, ev.senderId, nowIso)
          : [];
        const activeDedupeCandidateIds = previewFlows
          .filter((f) => f.blogId === targetBlogId && f.network === network && f.status === 'ACTIVE' && f.dedupePerUserPerPost)
          .map((f) => f.id);
        const activeDedupeFlowIds =
          dedupeKey && activeDedupeCandidateIds.length > 0
            ? await repo.listActiveFlowDedupeKeys(activeDedupeCandidateIds, dedupeKey, nowIso)
            : [];

        let resolvedIsFollower = ev.isFollower ?? null;
        if (network === 'instagram' && resolvedIsFollower === null && ev.senderId) {
          const hasAnyFollowGate = previewFlows.some(
            (f) => f.blogId === targetBlogId && f.network === 'instagram' && f.status === 'ACTIVE' && f.requireFollow
          );
          if (hasAnyFollowGate) {
            const dryCheck = evaluateInboundFlows({
              flows: previewFlows,
              blogId: targetBlogId,
              network,
              eventKind: ev.eventKind,
              text: ev.text,
              postId: ev.postId,
              senderId: ev.senderId,
              postbackPayload: ev.postbackPayload,
              isFollower: false,
              contactStates,
              activeDedupeFlowIds,
              nowMs
            });
            if (dryCheck.dmMatches.some((m) => m.gatedByFollow)) {
              resolvedIsFollower = await checkInstagramFollowerStatus({
                repo,
                env: req.env,
                blogId: targetBlogId,
                senderId: ev.senderId
              });
            }
          }
        }

        // 1. Persist incoming inbox message FIRST before any outbound automation
        const saved = await runAtomicUserMutation(repo, targetUserId, (fresh) => {
          let thread = fresh.workspace.inboxThreads.find(
            (t) =>
              t.blogId === targetBlogId &&
              t.network === network &&
              t.channelType === ev.channelType &&
              ((ev.senderId && t.externalSenderId === ev.senderId) ||
                t.contactHandle === ev.contactHandle)
          );
          if (!thread) {
            thread = {
              id: randomToken('thr', 4),
              blogId: targetBlogId,
              network,
              channelType: ev.channelType,
              channelSubtype: ev.channelSubtype,
              contactName: ev.contactName,
              contactHandle: ev.contactHandle,
              externalSenderId: ev.senderId,
              externalCommentId: ev.channelType === 'COMMENT' ? ev.commentId : null,
              externalTargetId: ev.channelType === 'COMMENT' ? ev.commentId : null,
              status: 'UNREAD',
              handoffStatus: 'BOT_READY',
              updatedAt: nowIso,
              messages: []
            };
            fresh.workspace.inboxThreads.unshift(thread);
          } else {
            if (ev.senderId) thread.externalSenderId = ev.senderId;
            if (
              !thread.channelSubtype ||
              ev.channelSubtype === 'messenger' ||
              ev.channelSubtype === 'story_reply' ||
              ev.channelSubtype === 'story_mention'
            ) {
              thread.channelSubtype = ev.channelSubtype;
            }
            if (ev.channelType === 'COMMENT' && ev.commentId) {
              thread.externalCommentId = ev.commentId;
              thread.externalTargetId = ev.commentId;
            } else if (ev.channelType === 'DM') {
              thread.externalCommentId = null;
              thread.externalTargetId = null;
            }
          }

          const alreadyRecorded = Boolean(
            ev.externalEventId &&
              thread.messages.some(
                (m) => m.sender === 'contact' && m.externalMessageId === ev.externalEventId
              )
          );
          if (!alreadyRecorded) {
            thread.messages.push({
              id: randomToken('msg', 4),
              sender: 'contact',
              authorName: ev.contactName,
              text: ev.text,
              sentAt: nowIso,
              externalMessageId: ev.externalEventId || undefined
            });
            thread.status = 'UNREAD';
            thread.updatedAt = nowIso;
          }

          const flowsAllowed = isFeatureEnabledForAccount(fresh, webhookGlobalMeta, 'ENABLE_FLOWS');
          const evaluated =
            flowsAllowed && ev.channelType !== 'REVIEW'
              ? evaluateInboundFlows({
                  flows: fresh.workspace.flows,
                  blogId: targetBlogId,
                  network,
                  eventKind: ev.eventKind,
                  text: ev.text,
                  postId: ev.postId,
                  senderId: ev.senderId,
                  postbackPayload: ev.postbackPayload,
                  isFollower: resolvedIsFollower,
                  contactStates,
                  activeDedupeFlowIds: alreadyRecorded ? [] : activeDedupeFlowIds,
                  nowMs,
                  seed: eventKey || ev.commentId || ev.senderId || nowIso
                })
              : { spamMatches: [], dmMatches: [], skipped: [] };

          return {
            save: !alreadyRecorded,
            value: {
              threadId: thread.id,
              alreadyRecorded,
              spamMatches: evaluated.spamMatches,
              dmMatches: evaluated.dmMatches
            }
          };
        });

        inboundResult = saved?.value ?? null;
        if (!inboundResult) {
          if (eventKey) await repo.releaseWebhookEvent(eventKey);
          continue;
        }

        // 2a. Spam keyword auto-hide guard (suppresses outbound DM queueing!)
        if (inboundResult.spamMatches.length > 0 && !inboundResult.alreadyRecorded) {
          const hideRes = ev.commentId
            ? await hideProviderComment({
                repo,
                env: req.env,
                blogId: targetBlogId,
                network,
                commentId: ev.commentId
              })
            : { ok: false, detail: 'No commentId supplied for spam auto-hide' };
          if (hideRes.ok) hiddenSpamCount += 1;
          await runAtomicUserMutation(repo, targetUserId, (fresh) => {
            const thr = fresh.workspace.inboxThreads.find((t) => t.id === inboundResult!.threadId);
            if (thr && hideRes.ok) {
              thr.hiddenSpam = true;
              thr.status = 'RESOLVED';
              thr.updatedAt = nowIso;
            }
            for (const sp of inboundResult!.spamMatches) {
              const fl = fresh.workspace.flows.find((item) => item.id === sp.id);
              if (!fl) continue;
              if (!Array.isArray(fl.executions)) fl.executions = [];
              fl.executionsCount = (fl.executionsCount || 0) + 1;
              fl.executions.unshift({
                id: randomToken('fex', 4),
                triggeredBy: `${ev.contactHandle}: "${ev.text.slice(0, 60)}"`,
                actionTaken: hideRes.ok
                  ? `Auto-hid spam comment matching "${sp.matchedKeyword}" (${hideRes.detail})`
                  : `Spam matched "${sp.matchedKeyword}" but hide failed: ${hideRes.detail}`,
                status: hideRes.ok ? 'SUCCESS' : 'FAILED',
                timestamp: nowIso
              });
              fl.executions = fl.executions.slice(0, 50);
            }
            return { save: true, value: true };
          });
        }

        // 2b. Durable outbound flow outbox + atomic dedup reservation FIRST, so a transient enqueue
        // failure never leaves a stale dedup reservation blocking redelivery and duplicate comments
        // under race never send duplicate public replies or auto-likes.
        const immediateKeys: string[] = [];
        if (inboundResult.dmMatches.length > 0) {
          const baseEventKey =
            eventKey ||
            `${network}:${targetBlogId}:${ev.externalEventId || ev.commentId || ev.senderId || nowIso}`;
          const candidatePairs = inboundResult.dmMatches.map((fl) => {
            const deliveryKey = `flow:${baseEventKey}:${fl.id}`;
            const scheduledIso =
              fl.delaySeconds > 0 ? new Date(nowMs + fl.delaySeconds * 1000).toISOString() : nowIso;
            return {
              match: fl,
              row: {
                deliveryKey,
                userId: targetUserId,
                blogId: targetBlogId,
                network,
                threadId: inboundResult!.threadId,
                flowId: fl.id,
                senderId: ev.senderId,
                commentId: ev.commentId,
                contactHandle: ev.contactHandle,
                triggerText: ev.text,
                dmPayload: fl.dmPayload,
                structuredPayload: fl.structuredPayload,
                dedupeKey: fl.dedupeKey,
                cooldownMinutes: fl.cooldownMinutes,
                flowRevision: fl.flowRevision,
                stepKind: fl.stepKind,
                postId: fl.postId,
                status: 'PENDING' as const,
                attempts: 0,
                lastError: null,
                nextRetryAt: scheduledIso,
                claimedAt: null,
                createdAt: nowIso,
                updatedAt: nowIso
              }
            };
          });

          const candidateRows = candidatePairs.map((p) => p.row);
          const enq = await repo.enqueueFlowDeliveriesAtomic(candidateRows, { requireLiveBrand: true });
          const enqueuedSet = new Set(enq.enqueuedKeys);
          const acceptedMatches: MatchedAutomationFlow[] = [];
          for (const pair of candidatePairs) {
            if (!enqueuedSet.has(pair.row.deliveryKey)) continue;
            acceptedMatches.push(pair.match);
            if (pair.match.delaySeconds > 0) {
              delayedFlows += 1;
            } else {
              immediateKeys.push(pair.row.deliveryKey);
            }
          }

          if (acceptedMatches.length > 0 && ev.commentId) {
            // Inbox recording can precede a failed enqueue. Give each side effect its own receipt.
            const actionKey = (action: string) => `flow-action:${baseEventKey}:${action}`;
            const claimAction = (action: string) =>
              repo.claimWebhookEvent(actionKey(action), network, targetBlogId, 60);
            const likeFlows = acceptedMatches.filter((m) => m.autoLikeComment);
            if (likeFlows.length > 0 && await claimAction('like')) {
              const likeRes = await likeProviderComment({
                repo,
                env: req.env,
                blogId: targetBlogId,
                network,
                commentId: ev.commentId
              });
              if (likeRes.ok || likeRes.unsupported) await repo.completeWebhookEvent(actionKey('like'));
              else await repo.releaseWebhookEvent(actionKey('like'));
              if (likeRes.ok) likedCommentsCount += 1;
              await runAtomicUserMutation(repo, targetUserId, (fresh) => {
                const thr = fresh.workspace.inboxThreads.find((t) => t.id === inboundResult!.threadId);
                if (thr && likeRes.ok) thr.commentLiked = true;
                if (!likeRes.ok) {
                  for (const lf of likeFlows) {
                    const fl = fresh.workspace.flows.find((item) => item.id === lf.id);
                    if (!fl) continue;
                    if (!Array.isArray(fl.executions)) fl.executions = [];
                    fl.executions.unshift({
                      id: randomToken('fex', 4),
                      triggeredBy: `${ev.contactHandle}: "${ev.text.slice(0, 60)}"`,
                      actionTaken: `Auto-like skipped (${likeRes.unsupported ? 'unsupported' : 'failed'}): ${likeRes.detail}`,
                      status: likeRes.unsupported ? 'SKIPPED' : 'FAILED',
                      timestamp: nowIso
                    });
                    fl.executions = fl.executions.slice(0, 50);
                  }
                }
                return { save: true, value: true };
              });
            }
            for (const fl of acceptedMatches) {
              const action = `reply:${fl.id}`;
              if (!fl.publicReplyText || !(await claimAction(action))) continue;
              const result = await dispatchOutboundSocialReply({
                repo,
                env: req.env,
                blogId: targetBlogId,
                network,
                channelType: 'COMMENT',
                mode: 'comment_reply',
                requireReplyReceipt: true,
                recipientId: ev.senderId,
                commentId: ev.commentId,
                text: fl.publicReplyText
              }).catch(() => null);
              if (result?.status === 'SENT' || result?.ambiguous) await repo.completeWebhookEvent(actionKey(action));
              else await repo.releaseWebhookEvent(actionKey(action));
            }
          }
        }

        if (eventKey) {
          await repo.completeWebhookEvent(eventKey);
        }

        if (inboundResult.alreadyRecorded) {
          deduplicatedEvents += 1;
        } else {
          processedEvents += 1;
        }
        lastThreadId = inboundResult.threadId;

        if (immediateKeys.length > 0) {
          const flowRun = await processPendingFlowDeliveries({
            repo,
            env: req.env,
            deliveryKeys: immediateKeys,
            onlyUserId: targetUserId
          });
          triggeredFlows += flowRun.attempted;
          deliveredFlows += flowRun.delivered;
        }
      } catch (err) {
        if (eventKey) {
          await repo.releaseWebhookEvent(eventKey);
        }
        throw err;
      }
    }

    return {
      ok: true,
      processedEvents,
      deduplicatedEvents,
      threadId: lastThreadId,
      triggeredFlows,
      deliveredFlows,
      delayedFlows,
      hiddenSpamCount,
      likedCommentsCount
    };
  });

  app.post('/api/v2/planner/run-scheduler', async (req, reply) => {
    const auth = await requireAuthContext(req, reply, repo);
    if (!auth) return { error: 'Authentication required.' };
    if (auth.authMethod === 'api_token') {
      reply.code(403);
      return {
        code: 'HUMAN_SESSION_REQUIRED',
        error: 'Running the scheduler manually requires a signed-in human browser session.'
      };
    }
    if (!assertTrustedBrowserOrigin(req, reply)) {
      return { error: 'Untrusted request origin.' };
    }
    const user = auth.user;
    const isAdmin = user.role === 'ADMIN';
    const summary = await runScheduledJobs(repo, req.env, {
      onlyUserId: isAdmin ? undefined : user.userId,
      pruneExpired: isAdmin
    });
    return { data: summary };
  });

  // ==========================================
  // 5. Planner Library, Deleted Posts, Flows, AI & Tasks
  // ==========================================
  app.get('/api/v2/planner/library', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const q = (req.query ?? {}) as { blogId?: string };
    const access = await resolveBrandAccess(repo, user, q.blogId);
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    return { data: access.owner.workspace.libraryPosts.filter((l) => l.blogId === access.brand.blogId) };
  });

  app.post('/api/v2/planner/library', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const body = (req.body ?? {}) as Partial<LibraryPostTemplate>;
    if (!body.title?.trim() || !body.text?.trim()) {
      reply.code(400);
      return { error: 'Library template title and caption text are required.' };
    }
    const access = await resolveBrandAccess(repo, user, body.blogId, { requireWrite: true });
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    const item: LibraryPostTemplate = {
      id: randomToken('lib', 4),
      blogId: access.brand.blogId,
      title: body.title.trim(),
      text: body.text.trim(),
      networks: body.networks?.length ? body.networks : ['instagram'],
      tags: body.tags?.length ? body.tags : ['Saved'],
      createdAt: new Date().toISOString()
    };
    access.owner.workspace.libraryPosts.unshift(item);
    await repo.saveUser(access.owner);
    return { data: item };
  });

  app.delete('/api/v2/planner/library/:id', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const { id } = req.params as { id: string };
    const found = await findWorkspaceOwnerForItem(
      repo,
      user,
      (owner) => {
        const hit = owner.workspace.libraryPosts.find((l) => l.id === id);
        return hit ? { item: hit, blogId: hit.blogId } : null;
      },
      { requireWrite: true }
    );
    if (!found.ok) {
      reply.code(found.status);
      return { error: found.status === 404 ? 'Library template not found.' : found.error };
    }
    found.owner.workspace.libraryPosts = found.owner.workspace.libraryPosts.filter((l) => l.id !== id);
    await repo.saveUser(found.owner);
    return { ok: true };
  });

  // ==========================================
  // 5b. CSV Bulk Import (RFC 4180, up to 100 rows, dryRun preview)
  // ==========================================
  app.post('/api/v2/planner/bulk-import', async (req, reply) => {
    const auth = await requireAuthContext(req, reply, repo);
    if (!auth) return { error: 'Authentication required.' };
    const user = auth.user;
    // API tokens / AI agents may import drafts only; a human must schedule or approve them.
    const heldForApproval = auth.authMethod === 'api_token';
    const body = (req.body ?? {}) as {
      blogId?: number;
      csv?: string;
      dryRun?: boolean;
      defaultStatus?: 'DRAFT' | 'SCHEDULED';
      dstGapPolicy?: DstGapPolicy;
    };
    if (typeof body.csv !== 'string' || !body.csv.trim()) {
      reply.code(400);
      return { error: 'Non-empty csv string is required.' };
    }
    if (body.csv.length > 512 * 1024) {
      reply.code(413);
      return { error: 'CSV payload exceeds 512 KB limit.' };
    }
    const access = await resolveBrandAccess(repo, user, body.blogId, { requireWrite: true });
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }

    const parsed = parsePlannerBulkCsv(body.csv, {
      defaultStatus: body.defaultStatus === 'SCHEDULED' ? 'SCHEDULED' : 'DRAFT'
    });
    const brandTz = access.brand.timezone || 'UTC';
    const dstPolicy: DstGapPolicy = body.dstGapPolicy === 'shift-forward' ? 'shift-forward' : 'reject';

    const validatedRows = parsed.rows.map((row) => {
      if (!row.ok || !row.post) {
        return {
          rowNumber: row.rowNumber,
          ok: false,
          errors: row.errors,
          warnings: [] as string[]
        };
      }
      const tzRes = resolveZonedLocalDateTime(row.post.scheduledAt, brandTz, {
        dstGapPolicy: dstPolicy
      });
      if (!tzRes.ok) {
        return {
          rowNumber: row.rowNumber,
          ok: false,
          errors: [tzRes.error],
          warnings: [] as string[]
        };
      }
      const warnings: string[] = [];
      for (const net of row.post.networks) {
        const cap = validatePostDestinationCapabilities(row.post, net);
        if (!cap.ok) {
          warnings.push(`${net}: ${cap.detail}`);
        }
      }
      return {
        rowNumber: row.rowNumber,
        ok: true,
        errors: [] as string[],
        warnings,
        post: {
          ...row.post,
          scheduledAt: tzRes.utcIso
        }
      };
    });

    const validRows = validatedRows.filter((r) => r.ok && r.post);
    const errorRows = validatedRows.filter((r) => !r.ok);

    if (body.dryRun) {
      return {
        data: {
          dryRun: true,
          delimiter: parsed.delimiter,
          headers: parsed.headers,
          totalRows: validatedRows.length,
          validCount: validRows.length,
          errorCount: errorRows.length,
          truncated: parsed.truncated,
          importedCount: 0,
          rows: validatedRows
        }
      };
    }

    if (validRows.length === 0) {
      reply.code(400);
      return {
        error: 'No valid rows found in CSV.',
        data: {
          dryRun: false,
          totalRows: validatedRows.length,
          validCount: 0,
          errorCount: errorRows.length,
          truncated: parsed.truncated,
          importedCount: 0,
          rows: validatedRows
        }
      };
    }

    const inserted = await runAtomicUserMutation(
      repo,
      access.owner.userId,
      (fresh) => {
        const created: PlannerPost[] = [];
        for (const r of validRows) {
          const item = r.post!;
          const itemStatus = heldForApproval ? 'DRAFT' : item.status;
          const quotaCheck = checkMonthlyPostQuota({
            owner: fresh,
            blogId: access.brand.blogId,
            scheduledAt: item.scheduledAt,
            targetStatus: itemStatus
          });
          if (!quotaCheck.allowed) {
            return {
              save: false,
              value: { status: 403 as const, error: `Row ${r.rowNumber}: ${quotaCheck.error}` }
            };
          }
          const post: PlannerPost = {
            id: randomToken('pln', 16),
            blogId: access.brand.blogId,
            scheduledAt: item.scheduledAt,
            text: item.text,
            firstComment: item.firstComment,
            media: item.media,
            networks: item.networks,
            status: itemStatus,
            notes:
              heldForApproval && item.status === 'SCHEDULED'
                ? TOKEN_SCHEDULE_HOLD_NOTE
                : item.notes || 'Imported via CSV bulk upload',
            ...(item.networkOverrides ? { networkOverrides: item.networkOverrides } : {}),
            createdVia: auth.authMethod,
            lastEditedVia: auth.authMethod
          };
          fresh.workspace.plannerPosts.push(post);
          created.push(post);
        }
        return { save: true, value: { status: 200 as const, created } };
      },
      { initialUser: access.owner }
    );

    if (!inserted) {
      reply.code(404);
      return { error: 'Account not found.' };
    }
    if (inserted.value.status === 403) {
      reply.code(403);
      return { error: inserted.value.error };
    }

    return {
      data: {
        dryRun: false,
        delimiter: parsed.delimiter,
        totalRows: validatedRows.length,
        validCount: validRows.length,
        errorCount: errorRows.length,
        truncated: parsed.truncated,
        importedCount: inserted.value.created.length,
        posts: inserted.value.created,
        rows: validatedRows,
        ...(heldForApproval ? { approvalRequired: true } : {})
      }
    };
  });

  // ==========================================
  // 5c. Planner Idea Board (BACKLOG / WRITING / READY / SCHEDULED)
  // ==========================================
  const VALID_IDEA_STAGES = new Set<PlannerIdeaStage>(['BACKLOG', 'WRITING', 'READY', 'SCHEDULED']);

  app.get('/api/v2/planner/ideas', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const q = (req.query ?? {}) as { blogId?: string };
    const access = await resolveBrandAccess(repo, user, q.blogId);
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    const list = (access.owner.workspace.plannerIdeas ?? []).filter(
      (idea) => idea.blogId === access.brand.blogId
    );
    return { data: list };
  });

  app.post('/api/v2/planner/ideas', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const body = (req.body ?? {}) as Partial<PlannerIdea>;
    if (!body.title?.trim()) {
      reply.code(400);
      return { error: 'Idea title is required.' };
    }
    const access = await resolveBrandAccess(repo, user, body.blogId, { requireWrite: true });
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    const stage: PlannerIdeaStage =
      body.stage && VALID_IDEA_STAGES.has(body.stage) ? body.stage : 'BACKLOG';
    const nowIso = new Date().toISOString();
    const idea: PlannerIdea = {
      id: randomToken('idea', 4),
      blogId: access.brand.blogId,
      title: body.title.trim().slice(0, 180),
      notes: typeof body.notes === 'string' ? body.notes.trim().slice(0, 4000) : '',
      pillar: typeof body.pillar === 'string' ? body.pillar.trim().slice(0, 60) : '',
      stage,
      targetNetworks: Array.isArray(body.targetNetworks) && body.targetNetworks.length
        ? body.targetNetworks.slice(0, 11)
        : ['instagram'],
      tags: Array.isArray(body.tags)
        ? body.tags.map((t) => String(t).trim().slice(0, 32)).filter(Boolean).slice(0, 10)
        : [],
      linkedPostId: null,
      createdAt: nowIso,
      updatedAt: nowIso
    };
    const res = await runAtomicUserMutation(
      repo,
      access.owner.userId,
      (fresh) => {
        if (!Array.isArray(fresh.workspace.plannerIdeas)) fresh.workspace.plannerIdeas = [];
        fresh.workspace.plannerIdeas.unshift(idea);
        fresh.workspace.plannerIdeas = fresh.workspace.plannerIdeas.slice(0, 300);
        return { save: true, value: idea };
      },
      { initialUser: access.owner }
    );
    return { data: res?.value ?? idea };
  });

  app.patch('/api/v2/planner/ideas/:id', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as Partial<PlannerIdea>;
    const found = await findWorkspaceOwnerForItem(
      repo,
      user,
      (owner) => {
        const hit = (owner.workspace.plannerIdeas ?? []).find((i) => i.id === id);
        return hit ? { item: hit, blogId: hit.blogId } : null;
      },
      { requireWrite: true }
    );
    if (!found.ok) {
      reply.code(found.status);
      return { error: found.status === 404 ? 'Idea not found.' : found.error };
    }
    const updated = await runAtomicUserMutation(
      repo,
      found.owner.userId,
      (fresh) => {
        const hit = (fresh.workspace.plannerIdeas ?? []).find((i) => i.id === id);
        if (!hit) return { save: false, value: null };
        if (typeof body.title === 'string' && body.title.trim()) {
          hit.title = body.title.trim().slice(0, 180);
        }
        if (typeof body.notes === 'string') hit.notes = body.notes.trim().slice(0, 4000);
        if (typeof body.pillar === 'string') hit.pillar = body.pillar.trim().slice(0, 60);
        if (body.stage && VALID_IDEA_STAGES.has(body.stage)) hit.stage = body.stage;
        if (Array.isArray(body.targetNetworks) && body.targetNetworks.length) {
          hit.targetNetworks = body.targetNetworks.slice(0, 11);
        }
        if (Array.isArray(body.tags)) {
          hit.tags = body.tags.map((t) => String(t).trim().slice(0, 32)).filter(Boolean).slice(0, 10);
        }
        hit.updatedAt = new Date().toISOString();
        return { save: true, value: hit };
      },
      { initialUser: found.owner }
    );
    if (!updated?.value) {
      reply.code(404);
      return { error: 'Idea not found.' };
    }
    return { data: updated.value };
  });

  app.delete('/api/v2/planner/ideas/:id', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const { id } = req.params as { id: string };
    const found = await findWorkspaceOwnerForItem(
      repo,
      user,
      (owner) => {
        const hit = (owner.workspace.plannerIdeas ?? []).find((i) => i.id === id);
        return hit ? { item: hit, blogId: hit.blogId } : null;
      },
      { requireWrite: true }
    );
    if (!found.ok) {
      reply.code(found.status);
      return { error: found.status === 404 ? 'Idea not found.' : found.error };
    }
    await runAtomicUserMutation(
      repo,
      found.owner.userId,
      (fresh) => {
        fresh.workspace.plannerIdeas = (fresh.workspace.plannerIdeas ?? []).filter((i) => i.id !== id);
        return { save: true, value: true };
      },
      { initialUser: found.owner }
    );
    return { ok: true };
  });

  app.post('/api/v2/planner/ideas/:id/promote', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { scheduledAt?: string; networks?: NetworkKey[] };
    const found = await findWorkspaceOwnerForItem(
      repo,
      user,
      (owner) => {
        const hit = (owner.workspace.plannerIdeas ?? []).find((i) => i.id === id);
        return hit ? { item: hit, blogId: hit.blogId } : null;
      },
      { requireWrite: true }
    );
    if (!found.ok) {
      reply.code(found.status);
      return { error: found.status === 404 ? 'Idea not found.' : found.error };
    }
    const brand = found.owner.workspace.brands.find((b) => b.blogId === found.item.blogId);
    const defaultIso = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    let scheduledAtIso = defaultIso;
    if (body.scheduledAt) {
      const parsed = resolveZonedLocalDateTime(body.scheduledAt, brand?.timezone || 'UTC');
      if (!parsed.ok) {
        reply.code(400);
        return { error: parsed.error };
      }
      scheduledAtIso = parsed.utcIso;
    }

    const promoted = await runAtomicUserMutation(
      repo,
      found.owner.userId,
      (fresh) => {
        const idea = (fresh.workspace.plannerIdeas ?? []).find((i) => i.id === id);
        if (!idea) return { save: false, value: null };
        const text = idea.notes ? `${idea.title}\n\n${idea.notes}` : idea.title;
        const post: PlannerPost = {
          id: randomToken('pln', 16),
          blogId: idea.blogId,
          scheduledAt: scheduledAtIso,
          text,
          firstComment: '',
          media: [],
          networks:
            Array.isArray(body.networks) && body.networks.length
              ? body.networks
              : idea.targetNetworks.length
                ? [...idea.targetNetworks]
                : ['instagram'],
          status: 'DRAFT',
          notes: idea.pillar ? `Promoted from Idea Board (${idea.pillar})` : 'Promoted from Idea Board'
        };
        fresh.workspace.plannerPosts.push(post);
        idea.stage = 'SCHEDULED';
        idea.linkedPostId = post.id;
        idea.updatedAt = new Date().toISOString();
        return { save: true, value: { idea, post } };
      },
      { initialUser: found.owner }
    );
    if (!promoted?.value) {
      reply.code(404);
      return { error: 'Idea not found.' };
    }
    return { data: promoted.value };
  });

  app.get('/api/v2/planner/deleted', async (req, reply) => {
    const user = await requireUser(req, reply, repo, { chunks: ['deletedPosts'] });
    if (!user) return { error: 'Authentication required.' };
    const q = (req.query ?? {}) as { blogId?: string; limit?: string; offset?: string };
    const access = await resolveBrandAccess(repo, user, q.blogId, {
      ownerChunks: ['deletedPosts']
    });
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    const allDeleted = access.owner.workspace.deletedPosts.filter(
      (p) => p.blogId === access.brand.blogId
    );
    const hasPagination = q.limit !== undefined || q.offset !== undefined;
    if (!hasPagination) {
      return { data: allDeleted, total: allDeleted.length };
    }
    const limit = Math.max(1, Math.min(200, Number(q.limit) || 50));
    const offset = Math.max(0, Number(q.offset) || 0);
    const pageItems = allDeleted.slice(offset, offset + limit);
    return {
      data: pageItems,
      total: allDeleted.length,
      limit,
      offset,
      hasMore: offset + pageItems.length < allDeleted.length
    };
  });

  app.post('/api/v2/planner/deleted/:id/restore', async (req, reply) => {
    const auth = await requireAuthContext(req, reply, repo);
    if (!auth) return { error: 'Authentication required.' };
    const user = auth.user;
    const { id } = req.params as { id: string };
    const found = await findWorkspaceOwnerForItem(
      repo,
      user,
      (owner) => {
        const hit = owner.workspace.deletedPosts.find((p) => p.id === id);
        return hit ? { item: hit, blogId: hit.blogId } : null;
      },
      { requireWrite: true }
    );
    if (!found.ok) {
      reply.code(found.status);
      return { error: found.status === 404 ? 'Deleted post not found.' : found.error };
    }

    const nowMs = Date.now();
    const updated = await runAtomicUserMutation(
      repo,
      found.owner.userId,
      async (fresh) => {
        const idx = fresh.workspace.deletedPosts.findIndex((p) => p.id === id);
        if (idx === -1) return { save: false, value: null };
        const [restored] = fresh.workspace.deletedPosts.splice(idx, 1);
        const { deletedAt: _ignored, ...activePost } = restored;
        let heldForApproval = false;

        const brand = fresh.workspace.brands.find((b) => b.blogId === activePost.blogId && !b.deleted);
        const currentContentRevision = await computePlannerContentRevision(activePost);
        const legacyContentRevision = hasOutboundCoverFields(activePost.media)
          ? await computeLegacyPlannerContentRevision(activePost)
          : null;
        // Consult both embedded deliveryResults AND any immutable revision receipts recorded
        // while this post was in trash (e.g., if trashed mid-flight during manual/cron publish).
        // When custom cover fields exist, do NOT trust a legacy embedded receipt as proof that the
        // current cover was sent (a pre-upgrade cover edit could have changed cover A -> B while
        // keeping A's legacy receipt). Only upgrade a legacy receipt from an immutable dispatch
        // receiptCheckpoint whose own media snapshot matches the cover-aware currentContentRevision.
        const knownPublishedForRevision = new Map<NetworkKey, PostDeliveryResult>();
        let hasUnverifiedLegacyCoverReceipt = false;
        // A receipt only speaks for the destination the post would be sent to now. One recorded
        // for a different, known provider account (the brand was reconnected since) stays on its
        // record as history: it neither marks the restored post published nor holds it. Same rule
        // as the publisher, so restore and dispatch agree on what is already delivered.
        const destinationAccountIds = resolvePostDestinationAccountIds(brand, activePost.networks);
        const forCurrentDestination = (r: PostDeliveryResult): boolean =>
          receiptMatchesPostDestination(activePost, r, destinationAccountIds?.[r.network]);
        // Deliveries to an earlier account kept as history on a later account's result are read
        // as receipts of their own, each against its own content revision and account. Without
        // this, a record whose current result is for account B hides account A's confirmed
        // delivery and the restored post would be sent to A again.
        for (const { receipt: r, isHistory } of expandAccountHistoryReceipts(activePost.deliveryResults)) {
          if (!activePost.networks.includes(r.network)) continue;
          const exactCoverAwareMatch =
            r.contentRevision === currentContentRevision ||
            (!r.contentRevision && legacyContentRevision === null);
          if (r.status === 'PUBLISHED' && exactCoverAwareMatch) {
            if (forCurrentDestination(r)) {
              knownPublishedForRevision.set(r.network, { ...r, contentRevision: currentContentRevision });
            }
          } else if (
            r.status === 'PUBLISHED' &&
            legacyContentRevision !== null &&
            (!r.contentRevision || r.contentRevision === legacyContentRevision) &&
            // History only speaks for the account it was recorded for.
            (!isHistory || forCurrentDestination(r))
          ) {
            hasUnverifiedLegacyCoverReceipt = true;
          }
        }
        for (const revRec of [...fresh.workspace.plannerPosts, ...fresh.workspace.deletedPosts]) {
          if (revRec.blogId !== activePost.blogId || !revRec.id.startsWith(`${activePost.id}-rev-`)) continue;
          const revRecReceipts = expandAccountHistoryReceipts(revRec.deliveryResults);
          const revRecMatchesCheckpointCover =
            Boolean(revRec.receiptCheckpoint) &&
            legacyContentRevision !== null &&
            (await computePlannerContentRevision(revRec)) === currentContentRevision;
          // An unstamped receipt carries no digest of its own, so it is tied to this content by the
          // revision record's snapshot (text, comment, media and overrides, cover fields aside).
          const revRecHasSameUnstampedContent =
            revRecReceipts.some(({ receipt: r }) => r.status === 'PUBLISHED' && !r.contentRevision) &&
            (legacyContentRevision !== null
              ? (await computeLegacyPlannerContentRevision(revRec)) === legacyContentRevision
              : (await computePlannerContentRevision(revRec)) === currentContentRevision);
          for (const { receipt: r, isHistory } of revRecReceipts) {
            if (!activePost.networks.includes(r.network) || !forCurrentDestination(r)) continue;
            const ambiguousCover = legacyContentRevision === null && hasOutboundCoverFields(revRec.media) &&
              r.contentRevision === currentContentRevision;
            if (ambiguousCover && r.status === 'PUBLISHED') {
              hasUnverifiedLegacyCoverReceipt = true;
              continue;
            }
            const matchesReceipt =
              r.contentRevision === currentContentRevision ||
              (!r.contentRevision && legacyContentRevision === null && revRecHasSameUnstampedContent) ||
              // Checkpoint cover evidence covers the delivery the checkpoint recorded, not an
              // earlier account's history carried along on it (same as the publisher).
              (!isHistory && revRecMatchesCheckpointCover && r.contentRevision === legacyContentRevision);
            if (r.status === 'PUBLISHED' && matchesReceipt) {
              knownPublishedForRevision.set(r.network, { ...r, contentRevision: currentContentRevision });
            } else if (
              r.status === 'PUBLISHED' &&
              legacyContentRevision !== null &&
              (r.contentRevision === legacyContentRevision ||
                (!r.contentRevision && revRecHasSameUnstampedContent))
            ) {
              // Pre-upgrade receipt on a revision record that is not an immutable checkpoint with
              // matching cover content: it cannot prove which cover was sent, but the destination
              // may already be published. Hold for review instead of re-queueing. An unstamped
              // receipt is treated the same way as on the embedded receipts above.
              hasUnverifiedLegacyCoverReceipt = true;
            }
          }
        }
        const allDestinationsAlreadyPublished =
          activePost.networks.length > 0 &&
          activePost.networks.every((net) => knownPublishedForRevision.has(net));
        const someDestinationsAlreadyPublished = knownPublishedForRevision.size > 0;

        if (allDestinationsAlreadyPublished || (activePost.status === 'PUBLISHED' && !hasUnverifiedLegacyCoverReceipt)) {
          activePost.status = 'PUBLISHED';
          if (knownPublishedForRevision.size > 0) {
            // Merging (instead of replacing) keeps a result recorded for another account as
            // history on the receipt that now speaks for the destination.
            activePost.deliveryResults = mergeDeliveryResults(
              activePost.deliveryResults,
              Array.from(knownPublishedForRevision.values())
            );
          }
          activePost.notes =
            activePost.notes || 'Restored as PUBLISHED because accepted delivery receipts already exist for this revision.';
        } else if (someDestinationsAlreadyPublished) {
          activePost.status = 'DRAFT';
          activePost.deliveryResults = mergeDeliveryResults(
            activePost.deliveryResults,
            Array.from(knownPublishedForRevision.values())
          );
          activePost.notes =
            'Restored as DRAFT because some destinations already have accepted delivery receipts.';
        } else if (hasUnverifiedLegacyCoverReceipt) {
          activePost.status = 'DRAFT';
          activePost.notes =
            'Restored as DRAFT for review because prior delivery receipt predates cover-image tracking.';
        } else if (!brand) {
          activePost.status = 'DRAFT';
          activePost.heldByBrandDelete = true;
          activePost.notes = 'Restored as DRAFT while brand is deleted.';
        } else if (activePost.status === 'DRAFT' || activePost.heldByBrandDelete || activePost.status === 'FAILED') {
          activePost.status = 'DRAFT';
        } else if (activePost.status === 'SCHEDULED') {
          // Revalidate review task verdicts against this post before allowing restore into SCHEDULED queue
          const relatedTasks = fresh.workspace.reviewTasks.filter(
            (t) => !t.standalone && t.postId === activePost.id && t.blogId === activePost.blogId
          );
          const currentRevision = await computePlannerPostRevision(postToRevisionInput(activePost, brand));
          const latestTask = relatedTasks[0]; // reviewTasks are prepended (newest first)
          const hasInvalidatedOrRejectedReview =
            relatedTasks.length > 0 &&
            (!latestTask ||
              latestTask.status !== 'APPROVED' ||
              Boolean(latestTask.stale) ||
              (latestTask.contentRevision && latestTask.contentRevision !== currentRevision) ||
              (activePost.approvedRevision && activePost.approvedRevision !== currentRevision));

          if (hasInvalidatedOrRejectedReview) {
            activePost.status = 'DRAFT';
            delete activePost.approvedRevision;
            activePost.notes =
              'Restored from trash as DRAFT because its review approval was rejected or invalidated.';
          } else if (auth.authMethod === 'api_token') {
            // An API token cannot un-trash a previously scheduled post directly back into the live queue.
            activePost.status = 'DRAFT';
            delete activePost.approvedRevision;
            activePost.notes = TOKEN_SCHEDULE_HOLD_NOTE;
            activePost.lastEditedVia = 'api_token';
            heldForApproval = true;
          } else {
            const normalizedUtc =
              zonedLocalToUtcIso(activePost.scheduledAt, brand.timezone || 'UTC') || activePost.scheduledAt;
            const scheduledMs = Date.parse(normalizedUtc);
            if (!Number.isFinite(scheduledMs) || scheduledMs <= nowMs) {
              // Never allow an overdue trashed post to enter the scheduler without explicit re-scheduling
              activePost.status = 'DRAFT';
              activePost.notes =
                'Restored from trash as DRAFT because scheduled time has passed; review and reschedule before publishing.';
            } else {
              const quotaCheck = checkMonthlyPostQuota({
                owner: fresh,
                blogId: activePost.blogId,
                scheduledAt: activePost.scheduledAt,
                targetStatus: 'SCHEDULED',
                excludePostId: activePost.id
              });
              if (!quotaCheck.allowed) {
                // Put item back into deletedPosts since mutation is aborted
                fresh.workspace.deletedPosts.splice(idx, 0, restored);
                return { save: false, value: { status: 403 as const, error: quotaCheck.error } };
              }
            }
          }
        } else if (activePost.status !== 'PUBLISHED') {
          activePost.status = 'DRAFT';
        }

        fresh.workspace.plannerPosts.push(activePost);
        return { save: true, value: { status: 200 as const, post: activePost, heldForApproval } };
      },
      { initialUser: found.owner }
    );

    if (!updated?.value) {
      reply.code(404);
      return { error: 'Deleted post not found.' };
    }
    if (updated.value.status === 403) {
      reply.code(403);
      return { error: updated.value.error };
    }
    return {
      data: updated.value.post,
      ...('heldForApproval' in updated.value && updated.value.heldForApproval
        ? { approvalRequired: true, approvalDetail: TOKEN_SCHEDULE_HOLD_ERROR }
        : {})
    };
  });

  app.get('/api/v2/flows', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const q = (req.query ?? {}) as { blogId?: string };
    const access = await resolveBrandAccess(repo, user, q.blogId);
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    return {
      data: access.owner.workspace.flows
        .filter((f) => f.blogId === access.brand.blogId)
        .map(({ sentTracker: _st, ...publicFlow }) => publicFlow)
    };
  });

  app.get('/api/v2/flows/templates', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const existing = Array.isArray(user.workspace.flowTemplates) ? user.workspace.flowTemplates : [];
    const seen = new Set(existing.map((t) => t.id));
    const merged = [
      ...PHASE3_FLOW_TEMPLATES.filter((t) => !seen.has(t.id)),
      ...existing
    ];
    return { data: merged };
  });

  const VALID_FLOW_NETWORKS = new Set<AutomationFlow['network']>(['instagram', 'tiktok', 'facebook']);

  const sanitizeHttpUrl = (raw: string): string | null => {
    const safe = sanitizeExternalUrl(raw);
    if (!safe) return null;
    try {
      const parsed = new URL(safe);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
      return parsed.toString();
    } catch {
      return null;
    }
  };

  const sanitizeFlowDmButtons = (
    raw: unknown
  ): { ok: true; buttons: Array<{ title: string; url: string }> } | { ok: false; error: string } => {
    if (raw === undefined || raw === null) return { ok: true, buttons: [] };
    if (!Array.isArray(raw)) {
      return { ok: false, error: 'dmButtons must be an array of up to 3 button objects.' };
    }
    const out: Array<{ title: string; url: string }> = [];
    for (const item of raw.slice(0, 3)) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as { title?: unknown; url?: unknown };
      const title = typeof rec.title === 'string' ? rec.title.trim().slice(0, 20) : '';
      const rawUrl = typeof rec.url === 'string' ? rec.url.trim() : '';
      if (!title && !rawUrl) continue;
      const safeUrl = sanitizeHttpUrl(rawUrl);
      if (!safeUrl) {
        return { ok: false, error: `Button "${title || 'CTA'}" requires a valid http:// or https:// URL.` };
      }
      out.push({ title: title || 'Open link', url: safeUrl });
    }
    return { ok: true, buttons: out };
  };

  const normalizeFlowDraftForWriteOrSim = (
    body: Partial<AutomationFlow>,
    options: { isEdit: boolean; defaultUrl: string }
  ):
    | {
        ok: true;
        triggerType: FlowTriggerType;
        isSpamOnly: boolean;
        network: AutomationFlow['network'];
        commentTrigger: 'all' | 'withKeywords';
        keywordMatchMode: AutomationFlow['keywordMatchMode'];
        keywords: string[];
        excludeKeywords: string[];
        postScope: AutomationFlow['postScope'];
        targetPostIds: string[];
        publicReplies: string[];
        dmText: string;
        dmButtonsExplicit: boolean;
        dmButtons: Array<{ title: string; url: string }>;
        buttonText: string;
        buttonUrl: string;
        spamKeywords: string[];
        cooldownMinutes: number;
      }
    | { ok: false; error: string } => {
    const triggerType = normalizeFlowTriggerType(body.triggerType);
    const isSpamOnly = triggerType === 'spam_guard';
    const rawNetwork = body.network ?? 'instagram';
    if (typeof rawNetwork !== 'string' || !VALID_FLOW_NETWORKS.has(rawNetwork as AutomationFlow['network'])) {
      return { ok: false, error: 'Flow network must be instagram, tiktok, or facebook.' };
    }
    if (rawNetwork !== 'instagram' && body.requireFollow) {
      return { ok: false, error: 'Follow verification requires Instagram.' };
    }
    const rawTrigger = body.commentTrigger ?? 'withKeywords';
    if (rawTrigger !== 'all' && rawTrigger !== 'withKeywords') {
      return { ok: false, error: 'commentTrigger must be "all" or "withKeywords".' };
    }
    const dmText =
      typeof body.dmText === 'string' && body.dmText.trim()
        ? body.dmText.trim()
        : isSpamOnly
          ? 'Spam guard (auto-hide only)'
          : '';
    if (dmText.length > 2000) {
      return { ok: false, error: 'DM message must be 2000 characters or fewer.' };
    }
    const dmButtonsExplicit = Array.isArray(body.dmButtons);
    const checkedButtons = sanitizeFlowDmButtons(body.dmButtons);
    if (!checkedButtons.ok) {
      return { ok: false, error: checkedButtons.error };
    }
    let resolvedButtonUrl = '';
    if (typeof body.buttonUrl === 'string' && body.buttonUrl.trim()) {
      const safe = sanitizeHttpUrl(body.buttonUrl.trim());
      if (!safe) {
        return { ok: false, error: 'Flow button URL must use a valid http:// or https:// address.' };
      }
      resolvedButtonUrl = safe;
    } else if (checkedButtons.buttons[0]?.url) {
      resolvedButtonUrl = checkedButtons.buttons[0].url;
    } else if (!dmButtonsExplicit && !options.isEdit) {
      const safeDefault = sanitizeHttpUrl(options.defaultUrl);
      resolvedButtonUrl = safeDefault || '';
    }
    const cleanKeywords = Array.isArray(body.keywords)
      ? body.keywords.map((k) => String(k || '').trim().slice(0, 80)).filter(Boolean).slice(0, 40)
      : [];
    const cleanExcludeKeywords = Array.isArray(body.excludeKeywords)
      ? body.excludeKeywords.map((k) => String(k || '').trim().slice(0, 80)).filter(Boolean).slice(0, 40)
      : [];
    const cleanTargetPostIds = Array.isArray(body.targetPostIds)
      ? Array.from(new Set(body.targetPostIds.map((p) => String(p || '').trim().slice(0, 120)).filter(Boolean))).slice(0, 50)
      : [];
    const postScope = normalizeFlowPostScope(body.postScope);
    if (postScope === 'specific' && triggerType === 'comment' && cleanTargetPostIds.length === 0) {
      return { ok: false, error: 'Select at least one post/Reel or switch target scope to "Any post or Reel".' };
    }
    const cleanSpamKeywords = Array.isArray(body.spamKeywords)
      ? body.spamKeywords.map((k) => String(k || '').trim().slice(0, 80)).filter(Boolean).slice(0, 50)
      : [];
    const cleanPublicReplies = Array.isArray(body.publicReplies)
      ? body.publicReplies.map((r) => String(r || '').trim().slice(0, 500)).filter(Boolean).slice(0, 10)
      : [];
    const cooldownMinutes =
      typeof body.cooldownMinutes === 'number' && Number.isFinite(body.cooldownMinutes)
        ? Math.max(0, Math.min(43200, Math.round(body.cooldownMinutes)))
        : 0;
    const configuredKeywords = isSpamOnly && !Array.isArray(body.keywords) ? cleanSpamKeywords : cleanKeywords;
    const keywords = configuredKeywords.length > 0 ? configuredKeywords : options.isEdit ? [] : ['INFO'];
    return {
      ok: true,
      triggerType,
      isSpamOnly,
      network: rawNetwork as AutomationFlow['network'],
      commentTrigger: rawTrigger,
      keywordMatchMode:
        body.keywordMatchMode !== undefined ? normalizeFlowKeywordMatchMode(body.keywordMatchMode) : 'contains',
      keywords,
      excludeKeywords: cleanExcludeKeywords,
      postScope,
      targetPostIds: postScope === 'specific' ? cleanTargetPostIds : [],
      publicReplies: cleanPublicReplies.length ? cleanPublicReplies : ['Check your DM.'],
      dmText,
      dmButtonsExplicit,
      dmButtons: checkedButtons.buttons,
      buttonText:
        checkedButtons.buttons[0]?.title ||
        (typeof body.buttonText === 'string' ? body.buttonText.trim().slice(0, 80) : '') ||
        'Open link',
      buttonUrl: resolvedButtonUrl,
      spamKeywords: isSpamOnly ? keywords : cleanSpamKeywords,
      cooldownMinutes
    };
  };

  app.get('/api/v2/flows/posts', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const user = await requireUser(req, reply, repo, { chunks: ['plannerPosts'] });
    if (!user) return { error: 'Authentication required.' };
    const q = (req.query ?? {}) as { blogId?: string; network?: string };
    const access = await resolveBrandAccess(repo, user, q.blogId, { ownerChunks: ['plannerPosts'] });
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    const blogId = access.brand.blogId;
    const netFilter =
      q.network && VALID_FLOW_NETWORKS.has(q.network as AutomationFlow['network'])
        ? (q.network as AutomationFlow['network'])
        : null;

    interface SelectableFlowPost {
      postId: string;
      network: NetworkKey;
      title: string;
      format: string;
      contentKind: 'post' | 'reel' | 'story' | 'collab';
      publishedAt: string;
      thumbnailUrl: string | null;
      permalink: string | null;
      comments: number | null;
      likes: number | null;
    }

    const byId = new Map<string, SelectableFlowPost>();
    for (const row of access.owner.workspace.topPosts ?? []) {
      if (row.blogId !== blogId) continue;
      if (netFilter && row.network !== netFilter) continue;
      if (!VALID_FLOW_NETWORKS.has(row.network as AutomationFlow['network'])) continue;
      const postId = String(providerPostIdOf(row) || row.id || '').trim();
      if (!postId) continue;
      if (!byId.has(postId)) {
        byId.set(postId, {
          postId,
          network: row.network,
          title: (row.title || 'Untitled post').slice(0, 160),
          format: row.format || 'Post',
          contentKind: row.contentKind || (String(row.format || '').toLowerCase().includes('reel') ? 'reel' : 'post'),
          publishedAt: row.publishedTime || row.publishedAt || '',
          thumbnailUrl: row.thumbnailUrl ?? null,
          permalink: row.permalink ?? null,
          comments: typeof row.comments === 'number' ? row.comments : null,
          likes: typeof row.likes === 'number' ? row.likes : null
        });
      }
    }
    for (const pp of access.owner.workspace.plannerPosts ?? []) {
      if (pp.blogId !== blogId || pp.status !== 'PUBLISHED') continue;
      for (const dr of pp.deliveryResults ?? []) {
        if (dr.status !== 'PUBLISHED' || !dr.providerPostId) continue;
        if (netFilter && dr.network !== netFilter) continue;
        if (!VALID_FLOW_NETWORKS.has(dr.network as AutomationFlow['network'])) continue;
        const postId = String(dr.providerPostId).trim();
        if (!postId || byId.has(postId)) continue;
        const firstThumb = pp.media?.[0]?.thumbnailUrl || (pp.media?.[0]?.type === 'IMAGE' ? pp.media[0].url : null) || null;
        byId.set(postId, {
          postId,
          network: dr.network,
          title: (pp.text || 'Published post').slice(0, 160),
          format: pp.media?.[0]?.type === 'VIDEO' ? 'Reel / Video' : 'Post',
          contentKind: pp.media?.[0]?.type === 'VIDEO' ? 'reel' : 'post',
          publishedAt: dr.attemptedAt || pp.scheduledAt || '',
          thumbnailUrl: firstThumb,
          permalink: null,
          comments: null,
          likes: null
        });
      }
    }

    const items = Array.from(byId.values())
      .sort((a, b) => (b.publishedAt || '').localeCompare(a.publishedAt || ''))
      .slice(0, 60);
    return { data: items };
  });

  app.get('/api/v2/flows/webhook-status', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const q = (req.query ?? {}) as { blogId?: string };
    const access = await resolveBrandAccess(repo, user, q.blogId);
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    const origin = getRequestOrigin(req);
    const meta = await repo.getGlobalMeta();
    const instagramSigningConfigured = Boolean(resolveWebhookSigningSecret('instagram', req.env, meta));
    const facebookSigningConfigured = Boolean(resolveWebhookSigningSecret('facebook', req.env, meta));
    const creds = await repo.listOAuthCredentialsByBlog(access.brand.blogId);
    const credByNet = new Map(creds.map((c) => [c.network, c]));
    const buildChannelState = (net: 'instagram' | 'facebook') => {
      const conn = access.brand.connections?.[net];
      const cred = credByNet.get(net);
      const hasWriteToken = Boolean(
        cred?.accessToken && !cred.accessToken.startsWith('public:') && !cred.accessToken.startsWith('apikey:')
      );
      const subscribedAt = conn?.connected && hasWriteToken && cred?.accountId &&
        conn.accountId === cred.accountId && conn.webhookAccountId === cred.accountId &&
        conn.webhookConnectAttemptId === (conn.connectAttemptId ?? null)
          ? conn.webhookSubscribedAt : null;
      return {
        connected: Boolean(conn?.connected && hasWriteToken),
        handle: conn?.accountHandle || cred?.accountHandle || null,
        accountId: conn?.accountId || cred?.accountId || null,
        signingConfigured: net === 'instagram' ? instagramSigningConfigured : facebookSigningConfigured,
        accountWebhookSubscribed: Boolean(subscribedAt),
        webhookSubscribedAt: subscribedAt ?? null
      };
    };
    return {
      data: {
        flowsEnabled: isFeatureEnabledForAccount(user, meta, 'ENABLE_FLOWS'),
        webhookReview: canAdminBrandRole(access.role) ? access.brand.webhookReview ?? [] : [],
        instagramCallbackUrl: `${origin}/api/v2/webhooks/instagram`,
        facebookCallbackUrl: `${origin}/api/v2/webhooks/facebook`,
        verifyTokenConfigured: Boolean(req.env?.META_WEBHOOK_VERIFY_TOKEN?.trim()),
        instagramSigningConfigured,
        facebookSigningConfigured,
        appSecretConfigured: instagramSigningConfigured && facebookSigningConfigured,
        connectedChannels: {
          instagram: buildChannelState('instagram'),
          facebook: buildChannelState('facebook')
        },
        requiredSubscriptions: {
          instagram: ['comments', 'messages', 'messaging_postbacks'],
          facebook: ['feed', 'messages', 'messaging_postbacks']
        }
      }
    };
  });

  app.post('/api/v2/flows/webhook-subscribe', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const auth = await requireAuthContext(req, reply, repo);
    if (!auth) return { error: 'Authentication required.' };
    if (auth.authMethod === 'api_token') {
      reply.code(403);
      return {
        code: 'HUMAN_SESSION_REQUIRED',
        error: 'Enabling account-level Meta webhook subscriptions requires a signed-in human browser session.'
      };
    }
    const body = (req.body ?? {}) as { blogId?: number; network?: string };
    const net = body.network === 'instagram' || body.network === 'facebook' ? body.network : null;
    if (!net) {
      reply.code(400);
      return { error: 'network must be "instagram" or "facebook".' };
    }
    const access = await resolveBrandAccess(repo, auth.user, body.blogId, { requireAdmin: true });
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    const stored = await repo.getOAuthCredential(access.brand.blogId, net);
    if (!stored?.accessToken || stored.accessToken.startsWith('public:') || stored.accessToken.startsWith('apikey:')) {
      reply.code(400);
      return { error: `Connect a write-capable ${net} account first before enabling account webhooks.` };
    }
    const cred = await ensureFreshOAuthCredential({ repo, env: req.env, cred: stored });
    const connection = access.brand.connections?.[net];
    const accountId = cred.accountId;
    const attemptId = connection?.connectAttemptId ?? null;
    if (!connection?.connected || !accountId || connection.accountId !== accountId) {
      reply.code(409);
      return { error: 'Reconnect the account before subscribing.' };
    }
    // Store uncertainty on the brand so a reconnect cannot hide the affected account.
    const attemptedAt = new Date().toISOString();
    const needsReview = async () => {
      await runAtomicUserMutation(repo, access.owner.userId, (fresh) => {
        const brand = fresh.workspace.brands.find((b) => b.blogId === access.brand.blogId && !b.deleted);
        if (!brand) return { save: false, value: false };
        const previous = (brand.webhookReview ?? []).filter((entry) =>
          entry.network !== net || entry.accountId !== accountId);
        brand.webhookReview = [{ network: net, accountId, attemptedAt } as const, ...previous].slice(0, 20);
        return { save: true, value: true };
      });
      reply.code(409);
      return {
        code: 'WEBHOOK_RECONCILIATION_REQUIRED',
        error: `Check the webhook subscription for ${net} account ${accountId} in Meta before retrying. Its status could not be confirmed locally.`
      };
    };
    const fields =
      net === 'instagram'
        ? ['comments', 'messages', 'messaging_postbacks']
        : ['feed', 'messages', 'messaging_postbacks'];

    try {
      let url: URL;
      if (net === 'instagram') {
        const { rawToken, graphBase, targetNode } = resolveInstagramGraphContext(cred, req.env);
        url = new URL(`${graphBase}/${encodeURIComponent(targetNode)}/subscribed_apps`);
        url.searchParams.set('subscribed_fields', fields.join(','));
        url.searchParams.set('access_token', rawToken);
      } else {
        url = new URL(metaGraphUrl(`${encodeURIComponent(accountId)}/subscribed_apps`, req.env));
        url.searchParams.set('subscribed_fields', fields.join(','));
        url.searchParams.set('access_token', cred.accessToken);
      }
      const res = await fetchJsonWithTimeout<{ success?: boolean; error?: { message?: string } }>(
        url.toString(), { method: 'POST' }, 8000
      );
      const resJson = res.data;
      if (res.status >= 500 || (res.ok && typeof resJson?.success !== 'boolean')) return needsReview();
      if (!res.ok || resJson?.success !== true) {
        reply.code(502);
        return {
          error:
            resJson?.error?.message ||
            `Meta Graph API rejected account-level webhook subscription (HTTP ${res.status}). Confirm app-level webhook fields and permissions are configured first.`
        };
      }
    } catch {
      return needsReview();
    }

    const subscribedAt = new Date().toISOString();
    const saved = await runAtomicUserMutation(
      repo,
      access.owner.userId,
      (fresh) => {
        const liveBrand = fresh.workspace.brands.find((b) => b.blogId === access.brand.blogId);
        const conn = liveBrand?.connections?.[net];
        if (!liveBrand || !conn?.connected || conn.accountId !== accountId || (conn.connectAttemptId ?? null) !== attemptId) {
          return { save: false, value: false };
        }
        liveBrand.webhookReview = liveBrand.webhookReview?.filter((entry) =>
          entry.network !== net || entry.accountId !== accountId);
        conn.webhookAccountId = accountId;
        conn.webhookConnectAttemptId = attemptId;
        conn.webhookSubscribedAt = subscribedAt;
        return { save: true, value: true };
      },
      { initialUser: access.owner, hydration: { chunks: 'none' } }
    );
    if (!saved?.value) return needsReview();
    return { data: { ok: true, network: net, subscribedFields: fields, webhookSubscribedAt: subscribedAt } };
  });

  app.post('/api/v2/flows/simulate', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const body = (req.body ?? {}) as {
      blogId?: number;
      network?: string;
      eventKind?: 'comment' | 'dm_keyword' | 'story_reply' | 'story_mention';
      text?: string;
      postId?: string | null;
      senderId?: string | null;
      postbackPayload?: string | null;
      isFollower?: boolean | null;
      isEdit?: boolean;
      flowDraft?: Partial<AutomationFlow>;
    };
    const access = await resolveBrandAccess(repo, user, body.blogId);
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    const network: AutomationFlow['network'] =
      body.network && VALID_FLOW_NETWORKS.has(body.network as AutomationFlow['network'])
        ? (body.network as AutomationFlow['network'])
        : 'instagram';
    const eventKind =
      body.eventKind === 'dm_keyword' ||
      body.eventKind === 'story_reply' ||
      body.eventKind === 'story_mention'
        ? body.eventKind
        : 'comment';
    const text = typeof body.text === 'string' ? body.text.trim() : '';
    const postbackPayload = typeof body.postbackPayload === 'string' ? body.postbackPayload.trim() : null;
    if (!text && !postbackPayload) {
      reply.code(400);
      return { error: 'Enter a sample comment or message to simulate.' };
    }

    let candidateFlows: AutomationFlow[];
    if (body.flowDraft && typeof body.flowDraft === 'object') {
      const d = body.flowDraft;
      const origin = getRequestOrigin(req);
      const firstLink = access.owner.workspace.smartLinks.find((s) => s.blogId === access.brand.blogId);
      const defaultUrl = firstLink ? `${origin}/bio/${firstLink.slug}` : origin;
      const normalized = normalizeFlowDraftForWriteOrSim(
        { ...d, network },
        { isEdit: Boolean(body.isEdit || (typeof d.id === 'string' && d.id.trim())), defaultUrl }
      );
      if (!normalized.ok) {
        reply.code(400);
        return { error: normalized.error };
      }
      candidateFlows = [
        {
          id: typeof d.id === 'string' && d.id.trim() ? d.id.trim() : 'flw_preview',
          blogId: access.brand.blogId,
          name: (typeof d.name === 'string' && d.name.trim()) || 'Draft Automation',
          network: normalized.network,
          triggerType: normalized.triggerType,
          commentTrigger: normalized.commentTrigger,
          keywordMatchMode: normalized.keywordMatchMode,
          keywords: normalized.keywords,
          excludeKeywords: normalized.excludeKeywords,
          postScope: normalized.postScope,
          targetPostIds: normalized.targetPostIds,
          publicReplies: normalized.publicReplies,
          dmText: normalized.dmText,
          ...(normalized.dmButtonsExplicit ? { dmButtons: normalized.dmButtons } : {}),
          openingDmEnabled: Boolean(d.openingDmEnabled),
          openingDmText: typeof d.openingDmText === 'string' ? d.openingDmText.trim().slice(0, 1000) : '',
          openingButtonText: typeof d.openingButtonText === 'string' ? d.openingButtonText.trim().slice(0, 20) : '',
          followUpText: typeof d.followUpText === 'string' ? d.followUpText.trim().slice(0, 1000) : '',
          buttonText: normalized.buttonText,
          buttonUrl: normalized.buttonUrl,
          requireFollow: Boolean(d.requireFollow),
          followPromptText: typeof d.followPromptText === 'string' ? d.followPromptText.trim().slice(0, 1000) : '',
          delayPreset: normalizeFlowDelayPreset(d.delayPreset),
          dedupePerUserPerPost: Boolean(d.dedupePerUserPerPost),
          cooldownMinutes: normalized.cooldownMinutes,
          autoHideSpam: Boolean(d.autoHideSpam) || normalized.isSpamOnly,
          spamKeywords: normalized.spamKeywords,
          autoLikeComment: Boolean(d.autoLikeComment),
          sendPublicReply: Boolean(d.sendPublicReply),
          status: 'ACTIVE',
          executionsCount: 0,
          executions: []
        }
      ];
    } else {
      candidateFlows = access.owner.workspace.flows.filter((f) => f.blogId === access.brand.blogId);
    }

    const result = evaluateInboundFlows({
      flows: candidateFlows,
      blogId: access.brand.blogId,
      network,
      eventKind,
      text,
      postId: typeof body.postId === 'string' ? body.postId.trim() : null,
      senderId: typeof body.senderId === 'string' ? body.senderId.trim() : 'sim_user_1',
      postbackPayload,
      isFollower: typeof body.isFollower === 'boolean' ? body.isFollower : null,
      seed: `sim:${text}`
    });

    return {
      data: {
        matched: result.dmMatches.length > 0,
        spamBlocked: result.spamMatches.length > 0,
        spamMatches: result.spamMatches,
        matches: result.dmMatches.map((m) => ({
          id: m.id,
          name: m.name,
          matchedKeyword: m.matchedKeyword,
          delaySeconds: m.delaySeconds,
          openingStep: m.openingStep,
          gatedByFollow: m.gatedByFollow,
          stepKind: m.stepKind,
          publicReplyText: m.publicReplyText,
          autoLikeComment: m.autoLikeComment,
          dm: decodeFlowDmPayload(m.dmPayload, m.structuredPayload, m.stepKind)
        })),
        skipped: result.skipped
      }
    };
  });

  app.post('/api/v2/flows', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const auth = await requireAuthContext(req, reply, repo);
    if (!auth) return { error: 'Authentication required.' };
    const user = auth.user;
    const meta = await repo.getGlobalMeta();
    if (!isFeatureEnabledForAccount(user, meta, 'ENABLE_FLOWS')) {
      reply.code(403);
      return { error: 'Automation Flows are currently disabled by workspace administrator.', code: 'FEATURE_DISABLED' };
    }
    const body = (req.body ?? {}) as Partial<AutomationFlow>;
    const cleanName = typeof body.name === 'string' ? body.name.trim() : '';
    const access = await resolveBrandAccess(repo, user, body.blogId, { requireWrite: true });
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    const origin = getRequestOrigin(req);
    const blogId = access.brand.blogId;
    const firstLink = access.owner.workspace.smartLinks.find((s) => s.blogId === blogId);
    const defaultUrl = firstLink ? `${origin}/bio/${firstLink.slug}` : origin;
    const normalized = normalizeFlowDraftForWriteOrSim(body, { isEdit: false, defaultUrl });
    if (!normalized.ok) {
      reply.code(400);
      return { error: normalized.error };
    }
    if (!cleanName || !normalized.dmText) {
      reply.code(400);
      return { error: 'Flow name and DM message are required.' };
    }
    if (cleanName.length > 120) {
      reply.code(400);
      return { error: 'Flow name (max 120 chars) exceeds length limits.' };
    }

    // SEC-04: API tokens / AI agents cannot create ACTIVE automation flows that send live public
    // replies or DMs on inbound webhooks. Token-created flows are always created PAUSED.
    const heldAsPaused = auth.authMethod === 'api_token';
    const initialStatus: AutomationFlow['status'] = heldAsPaused
      ? 'PAUSED'
      : body.status === 'PAUSED'
        ? 'PAUSED'
        : 'ACTIVE';

    const flow: AutomationFlow = {
      id: randomToken('flw', 4),
      blogId,
      name: cleanName,
      network: normalized.network,
      triggerType: normalized.triggerType,
      commentTrigger: normalized.commentTrigger,
      keywordMatchMode: normalized.keywordMatchMode,
      keywords: normalized.keywords,
      excludeKeywords: normalized.excludeKeywords,
      postScope: normalized.postScope,
      targetPostIds: normalized.targetPostIds,
      publicReplies: normalized.publicReplies,
      dmText: normalized.dmText,
      ...(normalized.dmButtonsExplicit ? { dmButtons: normalized.dmButtons } : {}),
      openingDmEnabled: Boolean(body.openingDmEnabled),
      openingDmText: typeof body.openingDmText === 'string' ? body.openingDmText.trim().slice(0, 1000) : '',
      openingButtonText: typeof body.openingButtonText === 'string' ? body.openingButtonText.trim().slice(0, 20) : '',
      followUpText: typeof body.followUpText === 'string' ? body.followUpText.trim().slice(0, 1000) : '',
      buttonText: normalized.buttonText,
      buttonUrl: normalized.buttonUrl,
      requireFollow: Boolean(body.requireFollow),
      followPromptText: typeof body.followPromptText === 'string' ? body.followPromptText.trim().slice(0, 1000) : '',
      delayPreset: normalizeFlowDelayPreset(body.delayPreset),
      dedupePerUserPerPost: Boolean(body.dedupePerUserPerPost),
      cooldownMinutes: normalized.cooldownMinutes,
      autoHideSpam: Boolean(body.autoHideSpam) || normalized.isSpamOnly,
      spamKeywords: normalized.spamKeywords,
      autoLikeComment: Boolean(body.autoLikeComment),
      sendPublicReply: Boolean(body.sendPublicReply),
      status: initialStatus,
      executionsCount: 0,
      executions: []
    };
    const created = await runAtomicUserMutation(
      repo,
      access.owner.userId,
      (fresh) => {
        fresh.workspace.flows.unshift(flow);
        return { save: true, value: flow };
      },
      { initialUser: access.owner }
    );
    if (!created?.value) {
      reply.code(404);
      return { error: 'Workspace owner account not found.' };
    }
    return {
      data: created.value,
      ...(heldAsPaused
        ? {
            approvalRequired: true,
            approvalDetail:
              'Automation flows created via API token are saved as PAUSED. Activate them from a signed-in human browser session.'
          }
        : {})
    };
  });

  app.patch('/api/v2/flows/:id', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const auth = await requireAuthContext(req, reply, repo);
    if (!auth) return { error: 'Authentication required.' };
    const user = auth.user;
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as Partial<AutomationFlow>;
    const found = await findWorkspaceOwnerForItem(
      repo,
      user,
      (owner) => {
        const hit = owner.workspace.flows.find((f) => f.id === id);
        return hit ? { item: hit, blogId: hit.blogId } : null;
      },
      { requireWrite: true }
    );
    if (!found.ok) {
      reply.code(found.status);
      return { error: found.status === 404 ? 'Flow not found.' : found.error };
    }
    // SEC-04: API tokens cannot edit an ACTIVE automation flow or activate a flow without a browser session.
    if (auth.authMethod === 'api_token' && (found.item.status === 'ACTIVE' || body.status === 'ACTIVE')) {
      reply.code(403);
      return {
        code: 'HUMAN_SESSION_REQUIRED',
        error: 'Editing an active automation flow or activating it requires a signed-in human browser session.'
      };
    }
    if (body.network !== undefined) {
      if (typeof body.network !== 'string' || !VALID_FLOW_NETWORKS.has(body.network as AutomationFlow['network'])) {
        reply.code(400);
        return { error: 'Flow network must be instagram, tiktok, or facebook.' };
      }
    }
    if (body.commentTrigger !== undefined && body.commentTrigger !== 'all' && body.commentTrigger !== 'withKeywords') {
      reply.code(400);
      return { error: 'commentTrigger must be "all" or "withKeywords".' };
    }
    if (typeof body.name === 'string' && body.name.trim().length > 120) {
      reply.code(400);
      return { error: 'Flow name must be 120 characters or fewer.' };
    }
    if (typeof body.dmText === 'string' && body.dmText.trim().length > 2000) {
      reply.code(400);
      return { error: 'DM message must be 2000 characters or fewer.' };
    }
    if (body.buttonUrl !== undefined) {
      const rawUrl = String(body.buttonUrl || '').trim();
      if (rawUrl) {
        const safeUrl = sanitizeHttpUrl(rawUrl);
        if (!safeUrl) {
          reply.code(400);
          return { error: 'Flow button URL must use a valid http:// or https:// address.' };
        }
        body.buttonUrl = safeUrl;
      } else {
        body.buttonUrl = '';
      }
    }
    let validatedDmButtons: Array<{ title: string; url: string }> | undefined;
    if (body.dmButtons !== undefined) {
      const checkedButtons = sanitizeFlowDmButtons(body.dmButtons);
      if (!checkedButtons.ok) {
        reply.code(400);
        return { error: checkedButtons.error };
      }
      validatedDmButtons = checkedButtons.buttons;
    }
    const nextPostScope = body.postScope !== undefined ? normalizeFlowPostScope(body.postScope) : undefined;
    const nextTargetPostIds = Array.isArray(body.targetPostIds)
      ? Array.from(new Set(body.targetPostIds.map((p) => String(p || '').trim().slice(0, 120)).filter(Boolean))).slice(0, 50)
      : undefined;

    const updated = await runAtomicUserMutation(
      repo,
      found.owner.userId,
      (fresh) => {
        const fl = fresh.workspace.flows.find((f) => f.id === id);
        if (!fl) return { save: false, value: { status: 404 as const, flow: null as AutomationFlow | null, error: 'Flow not found.' } };
        if (auth.authMethod === 'api_token' && fl.status === 'ACTIVE') {
          return {
            save: false,
            value: {
              status: 403 as const,
              flow: null as AutomationFlow | null,
              error: 'Editing an active automation flow requires a signed-in human browser session.'
            }
          };
        }
        // Revalidate resulting trigger + postScope + targetPostIds against the live flow inside
        // every optimistic retry so two concurrent PATCHes cannot leave an unmatchable empty target list.
        const resultingTrigger =
          body.triggerType !== undefined
            ? normalizeFlowTriggerType(body.triggerType)
            : normalizeFlowTriggerType(fl.triggerType);
        const resultingScope = nextPostScope ?? normalizeFlowPostScope(fl.postScope);
        const resultingTargets =
          resultingScope === 'any'
            ? []
            : nextTargetPostIds !== undefined
              ? nextTargetPostIds
              : fl.targetPostIds ?? [];
        if (resultingScope === 'specific' && resultingTrigger === 'comment' && resultingTargets.length === 0) {
          return {
            save: false,
            value: {
              status: 400 as const,
              flow: null as AutomationFlow | null,
              error: 'Select at least one post/Reel or switch target scope to "Any post or Reel".'
            }
          };
        }

        if (typeof body.name === 'string' && body.name.trim()) fl.name = body.name.trim().slice(0, 120);
        if (body.network && VALID_FLOW_NETWORKS.has(body.network as AutomationFlow['network'])) {
          fl.network = body.network as AutomationFlow['network'];
        }
        if (fl.network !== 'instagram' && (typeof body.requireFollow === 'boolean' ? body.requireFollow : fl.requireFollow)) {
          return { save: false, value: { status: 400 as const, flow: null, error: 'Follow verification requires Instagram.' } };
        }
        if (body.triggerType !== undefined) fl.triggerType = resultingTrigger;
        if (body.commentTrigger === 'all' || body.commentTrigger === 'withKeywords') {
          fl.commentTrigger = body.commentTrigger;
        }
        if (body.keywordMatchMode !== undefined) {
          fl.keywordMatchMode = normalizeFlowKeywordMatchMode(body.keywordMatchMode);
        }
        if (Array.isArray(body.keywords)) {
          fl.keywords = body.keywords.map((k) => String(k || '').trim().slice(0, 80)).filter(Boolean).slice(0, 40);
        }
        if (Array.isArray(body.excludeKeywords)) {
          fl.excludeKeywords = body.excludeKeywords
            .map((k) => String(k || '').trim().slice(0, 80))
            .filter(Boolean)
            .slice(0, 40);
        }
        if (nextPostScope !== undefined) {
          fl.postScope = nextPostScope;
          if (nextPostScope === 'any') fl.targetPostIds = [];
        }
        if (nextTargetPostIds !== undefined && fl.postScope === 'specific') {
          fl.targetPostIds = nextTargetPostIds;
        }
        if (Array.isArray(body.publicReplies)) {
          fl.publicReplies = body.publicReplies.map((r) => String(r || '').trim().slice(0, 500)).filter(Boolean).slice(0, 10);
        }
        if (typeof body.dmText === 'string' && body.dmText.trim()) fl.dmText = body.dmText.trim().slice(0, 2000);
        if (validatedDmButtons !== undefined) {
          fl.dmButtons = validatedDmButtons;
          if (validatedDmButtons[0]) {
            fl.buttonText = validatedDmButtons[0].title;
            fl.buttonUrl = validatedDmButtons[0].url;
          } else if (body.buttonUrl === undefined) {
            fl.buttonUrl = '';
          }
        }
        if (typeof body.openingDmEnabled === 'boolean') fl.openingDmEnabled = body.openingDmEnabled;
        if (typeof body.openingDmText === 'string') fl.openingDmText = body.openingDmText.trim().slice(0, 1000);
        if (typeof body.openingButtonText === 'string') fl.openingButtonText = body.openingButtonText.trim().slice(0, 20);
        if (typeof body.followUpText === 'string') fl.followUpText = body.followUpText.trim().slice(0, 1000);
        if (typeof body.buttonText === 'string') fl.buttonText = body.buttonText.trim().slice(0, 80) || 'Open link';
        if (typeof body.buttonUrl === 'string') fl.buttonUrl = body.buttonUrl;
        if (typeof body.requireFollow === 'boolean') fl.requireFollow = body.requireFollow;
        if (typeof body.followPromptText === 'string') fl.followPromptText = body.followPromptText.trim().slice(0, 1000);
        if (body.delayPreset !== undefined) fl.delayPreset = normalizeFlowDelayPreset(body.delayPreset);
        if (typeof body.dedupePerUserPerPost === 'boolean') fl.dedupePerUserPerPost = body.dedupePerUserPerPost;
        if (typeof body.cooldownMinutes === 'number' && Number.isFinite(body.cooldownMinutes)) {
          fl.cooldownMinutes = Math.max(0, Math.min(43200, Math.round(body.cooldownMinutes)));
        }
        if (typeof body.autoHideSpam === 'boolean') fl.autoHideSpam = body.autoHideSpam;
        if (resultingTrigger === 'spam_guard') {
          if (!Array.isArray(body.keywords) && Array.isArray(body.spamKeywords)) {
            fl.keywords = body.spamKeywords.map((k) => String(k || '').trim().slice(0, 80)).filter(Boolean).slice(0, 50);
          }
          fl.spamKeywords = fl.keywords;
        } else if (Array.isArray(body.spamKeywords)) {
          fl.spamKeywords = body.spamKeywords.map((k) => String(k || '').trim().slice(0, 80)).filter(Boolean).slice(0, 50);
        }
        if (typeof body.autoLikeComment === 'boolean') fl.autoLikeComment = body.autoLikeComment;
        if (typeof body.sendPublicReply === 'boolean') fl.sendPublicReply = body.sendPublicReply;
        return { save: true, value: { status: 200 as const, flow: fl, error: '' } };
      },
      { initialUser: found.owner }
    );
    if (updated?.value.status === 400) {
      reply.code(400);
      return { error: updated.value.error };
    }
    if (updated?.value.status === 403) {
      reply.code(403);
      return {
        code: 'HUMAN_SESSION_REQUIRED',
        error: updated.value.error
      };
    }
    if (!updated?.value.flow) {
      reply.code(404);
      return { error: 'Flow not found.' };
    }
    return { data: updated.value.flow };
  });

  app.delete('/api/v2/flows/:id', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const { id } = req.params as { id: string };
    const found = await findWorkspaceOwnerForItem(
      repo,
      user,
      (owner) => {
        const hit = owner.workspace.flows.find((f) => f.id === id);
        return hit ? { item: hit, blogId: hit.blogId } : null;
      },
      { requireWrite: true }
    );
    if (!found.ok) {
      reply.code(found.status);
      return { error: found.status === 404 ? 'Flow not found.' : found.error };
    }
    const deleted = await runAtomicUserMutation(
      repo,
      found.owner.userId,
      (fresh) => {
        const idx = fresh.workspace.flows.findIndex((f) => f.id === id);
        if (idx < 0) return { save: false, value: null };
        const [removed] = fresh.workspace.flows.splice(idx, 1);
        return { save: true, value: removed };
      },
      { initialUser: found.owner }
    );
    if (!deleted?.value) {
      reply.code(404);
      return { error: 'Flow not found.' };
    }
    await repo.cancelPendingFlowDeliveries({
      userId: found.owner.userId,
      blogId: deleted.value.blogId,
      flowId: deleted.value.id,
      reason: 'Automation flow was deleted before queued DM delivery.'
    });
    await repo.deleteFlowStateForFlow(deleted.value.id);
    return { ok: true, id: deleted.value.id };
  });

  app.patch('/api/v2/flows/:id/status', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const auth = await requireAuthContext(req, reply, repo);
    if (!auth) return { error: 'Authentication required.' };
    const user = auth.user;
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { status?: 'ACTIVE' | 'PAUSED' };
    const found = await findWorkspaceOwnerForItem(
      repo,
      user,
      (owner) => {
        const hit = owner.workspace.flows.find((f) => f.id === id);
        return hit ? { item: hit, blogId: hit.blogId } : null;
      },
      { requireWrite: true }
    );
    if (!found.ok) {
      reply.code(found.status);
      return { error: found.status === 404 ? 'Flow not found.' : found.error };
    }
    const nextStatus = body.status ?? (found.item.status === 'ACTIVE' ? 'PAUSED' : 'ACTIVE');
    if (nextStatus === 'ACTIVE' && auth.authMethod === 'api_token') {
      reply.code(403);
      return {
        code: 'HUMAN_SESSION_REQUIRED',
        error: 'Activating an automation flow requires a signed-in human browser session.'
      };
    }
    if (nextStatus === 'ACTIVE') {
      const meta = await repo.getGlobalMeta();
      if (!isFeatureEnabledForAccount(user, meta, 'ENABLE_FLOWS')) {
        reply.code(403);
        return { error: 'Automation Flows are currently disabled by workspace administrator.', code: 'FEATURE_DISABLED' };
      }
    }
    const updated = await runAtomicUserMutation(
      repo,
      found.owner.userId,
      (fresh) => {
        const fl = fresh.workspace.flows.find((f) => f.id === id);
        if (!fl) return { save: false, value: null };
        fl.status = nextStatus;
        return { save: true, value: fl };
      },
      { initialUser: found.owner }
    );
    if (!updated?.value) {
      reply.code(404);
      return { error: 'Flow not found.' };
    }
    if (updated.value.status === 'PAUSED') {
      await repo.cancelPendingFlowDeliveries({
        userId: found.owner.userId,
        blogId: updated.value.blogId,
        flowId: updated.value.id,
        reason: 'Automation flow was paused before queued DM delivery.'
      });
    }
    return { data: updated.value };
  });

  app.get('/api/v2/flows/:id/executions/timeline', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const { id } = req.params as { id: string };
    const found = await findWorkspaceOwnerForItem(repo, user, (owner) => {
      const hit = owner.workspace.flows.find((f) => f.id === id);
      return hit ? { item: hit, blogId: hit.blogId } : null;
    });
    if (!found.ok) {
      reply.code(found.status);
      return { error: found.status === 404 ? 'Flow not found.' : found.error };
    }
    return { data: found.item.executions };
  });

  // ==========================================
  // Phase 3: Knowledge Base, AI Reply Agent & Inbox Moderation
  // ==========================================
  app.get('/api/v2/inbox/knowledge', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const q = (req.query ?? {}) as { blogId?: string };
    const access = await resolveBrandAccess(repo, user, q.blogId);
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    const blogId = access.brand.blogId;
    const entries = (access.owner.workspace.knowledgeBase ?? []).filter((e) => e.blogId === blogId);
    const config =
      access.owner.workspace.aiReplyConfigs?.[String(blogId)] ?? defaultAiReplyConfig();
    return { data: entries, config };
  });

  app.post('/api/v2/inbox/knowledge', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const body = (req.body ?? {}) as {
      blogId?: number;
      title?: string;
      category?: KnowledgeBaseEntry['category'];
      content?: string;
      tags?: string[];
      filename?: string;
      dataBase64?: string;
      sourceMediaUrl?: string;
      enabled?: boolean;
    };
    const access = await resolveBrandAccess(repo, user, body.blogId, { requireWrite: true });
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }

    let extractedText = typeof body.content === 'string' ? body.content.trim() : '';
    let extractionNote: string | undefined;
    const safeFilename = body.filename
      ? String(body.filename).replace(/[^a-zA-Z0-9._ -]/g, '_').slice(0, 100)
      : null;

    if (body.dataBase64 && typeof body.dataBase64 === 'string') {
      const limited = await enforceRateLimit({
        repo, reply, bucketKey: `rl:knowledge-upload:u:${user.userId}`,
        maxHits: 20, windowSeconds: 60, message: 'Too many document uploads. Try again in a minute.'
      });
      if (limited) return limited;
      if (body.dataBase64.length > 4 * Math.ceil(2 * 1024 * 1024 / 3) + 256) {
        reply.code(413);
        return { error: 'Knowledge document upload exceeds 2 MB limit.' };
      }
      const bytes = decodeBase64ToBytes(body.dataBase64);
      if (!bytes || bytes.byteLength === 0) {
        reply.code(400);
        return { error: 'Invalid base64 document payload.' };
      }
      if (bytes.byteLength > 2 * 1024 * 1024) {
        reply.code(413);
        return { error: 'Knowledge document upload exceeds 2 MB limit.' };
      }
      const parsed = extractReadablePdfText(bytes);
      extractionNote = parsed.note;
      if (parsed.text) {
        extractedText = extractedText ? `${extractedText}\n\n${parsed.text}` : parsed.text;
      }
    }

    const title = (body.title || safeFilename || '').trim().slice(0, 140);
    if (!title) {
      reply.code(400);
      return { error: 'Document title is required.' };
    }
    if (!extractedText) {
      reply.code(400);
      return {
        error:
          extractionNote ||
          'Knowledge content is required (paste text or upload a plain-text / uncompressed PDF file).',
        extractionNote
      };
    }

    const category: KnowledgeBaseEntry['category'] =
      body.category === 'FAQ' ||
      body.category === 'CATALOG' ||
      body.category === 'POLICY' ||
      body.category === 'PDF' ||
      body.category === 'GENERAL'
        ? body.category
        : safeFilename?.toLowerCase().endsWith('.pdf')
          ? 'PDF'
          : 'FAQ';
    const tags = Array.isArray(body.tags)
      ? body.tags.map((t) => String(t || '').trim().slice(0, 40)).filter(Boolean).slice(0, 20)
      : [];
    const safeSourceUrl = body.sourceMediaUrl?.trim()
      ? sanitizeExternalUrl(body.sourceMediaUrl.trim()) || null
      : null;
    const nowIso = new Date().toISOString();

    const entry: KnowledgeBaseEntry = {
      id: randomToken('kbe', 5),
      blogId: access.brand.blogId,
      title,
      category,
      content: extractedText.slice(0, 16_000),
      tags,
      sourceFilename: safeFilename,
      sourceMediaUrl: safeSourceUrl,
      enabled: body.enabled !== false,
      createdAt: nowIso,
      updatedAt: nowIso
    };

    const saved = await runAtomicUserMutation(
      repo,
      access.owner.userId,
      (fresh) => {
        if (!Array.isArray(fresh.workspace.knowledgeBase)) fresh.workspace.knowledgeBase = [];
        const brandCount = fresh.workspace.knowledgeBase.filter(
          (e) => e.blogId === access.brand.blogId
        ).length;
        if (brandCount >= 100) {
          return { save: false, value: null };
        }
        fresh.workspace.knowledgeBase.unshift(entry);
        return { save: true, value: entry };
      },
      { initialUser: access.owner }
    );
    if (!saved?.value) {
      reply.code(400);
      return { error: 'Knowledge Base limit reached (max 100 documents per brand).' };
    }
    return { data: saved.value, extractionNote };
  });

  app.patch('/api/v2/inbox/knowledge/:id', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as Partial<KnowledgeBaseEntry>;
    const found = await findWorkspaceOwnerForItem(
      repo,
      user,
      (owner) => {
        const hit = (owner.workspace.knowledgeBase ?? []).find((e) => e.id === id);
        return hit ? { item: hit, blogId: hit.blogId } : null;
      },
      { requireWrite: true }
    );
    if (!found.ok) {
      reply.code(found.status);
      return { error: found.status === 404 ? 'Knowledge document not found.' : found.error };
    }
    const updated = await runAtomicUserMutation(
      repo,
      found.owner.userId,
      (fresh) => {
        const entry = (fresh.workspace.knowledgeBase ?? []).find((e) => e.id === id);
        if (!entry) return { save: false, value: null };
        if (typeof body.title === 'string' && body.title.trim()) {
          entry.title = body.title.trim().slice(0, 140);
        }
        if (
          body.category === 'FAQ' ||
          body.category === 'CATALOG' ||
          body.category === 'POLICY' ||
          body.category === 'PDF' ||
          body.category === 'GENERAL'
        ) {
          entry.category = body.category;
        }
        if (typeof body.content === 'string' && body.content.trim()) {
          entry.content = body.content.trim().slice(0, 16_000);
        }
        if (Array.isArray(body.tags)) {
          entry.tags = body.tags.map((t) => String(t || '').trim().slice(0, 40)).filter(Boolean).slice(0, 20);
        }
        if (typeof body.enabled === 'boolean') entry.enabled = body.enabled;
        entry.updatedAt = new Date().toISOString();
        return { save: true, value: entry };
      },
      { initialUser: found.owner }
    );
    if (!updated?.value) {
      reply.code(404);
      return { error: 'Knowledge document not found.' };
    }
    return { data: updated.value };
  });

  app.delete('/api/v2/inbox/knowledge/:id', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const { id } = req.params as { id: string };
    const found = await findWorkspaceOwnerForItem(
      repo,
      user,
      (owner) => {
        const hit = (owner.workspace.knowledgeBase ?? []).find((e) => e.id === id);
        return hit ? { item: hit, blogId: hit.blogId } : null;
      },
      { requireWrite: true }
    );
    if (!found.ok) {
      reply.code(found.status);
      return { error: found.status === 404 ? 'Knowledge document not found.' : found.error };
    }
    await runAtomicUserMutation(
      repo,
      found.owner.userId,
      (fresh) => {
        const list = fresh.workspace.knowledgeBase ?? [];
        const idx = list.findIndex((e) => e.id === id);
        if (idx < 0) return { save: false, value: false };
        list.splice(idx, 1);
        return { save: true, value: true };
      },
      { initialUser: found.owner }
    );
    return { ok: true, id };
  });

  app.put('/api/v2/inbox/ai-config', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const body = (req.body ?? {}) as { blogId?: number; config?: unknown } & Record<string, unknown>;
    const access = await resolveBrandAccess(repo, user, body.blogId, { requireWrite: true });
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    const rawCfg = body.config && typeof body.config === 'object' ? body.config : body;
    const saved = await runAtomicUserMutation(
      repo,
      access.owner.userId,
      (fresh) => {
        if (!fresh.workspace.aiReplyConfigs) fresh.workspace.aiReplyConfigs = {};
        const key = String(access.brand.blogId);
        const nextCfg = sanitizeAiReplyConfig(rawCfg, fresh.workspace.aiReplyConfigs[key]);
        fresh.workspace.aiReplyConfigs[key] = nextCfg;
        return { save: true, value: nextCfg };
      },
      { initialUser: access.owner }
    );
    return { data: saved?.value ?? defaultAiReplyConfig() };
  });

  app.post('/api/v2/inbox/threads/:id/draft-ai', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const rl = await enforceRateLimit({
      repo,
      reply,
      bucketKey: `rl:ai:draft:${user.userId}`,
      maxHits: 20,
      windowSeconds: 60,
      message: 'Too many AI draft requests. Please wait a minute before trying again.'
    });
    if (rl) return rl;
    const meta = await repo.getGlobalMeta();
    if (!isFeatureEnabledForAccount(user, meta, 'ENABLE_AI_TEXT')) {
      reply.code(403);
      return { error: 'AI reply drafting is disabled by workspace administrator.', code: 'FEATURE_DISABLED' };
    }
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { instruction?: string; autoFlagHandoff?: boolean };
    const customInstruction =
      typeof body.instruction === 'string' ? body.instruction.trim().slice(0, 500) : undefined;
    const found = await findWorkspaceOwnerForItem(repo, user, (owner) => {
      const hit = owner.workspace.inboxThreads.find((t) => t.id === id);
      return hit ? { item: hit, blogId: hit.blogId } : null;
    });
    if (!found.ok) {
      reply.code(found.status);
      return { error: found.status === 404 ? 'Conversation thread not found.' : found.error };
    }
    const brand = found.owner.workspace.brands.find((b) => b.blogId === found.blogId);
    const knowledge = (found.owner.workspace.knowledgeBase ?? []).filter(
      (k) => k.blogId === found.blogId
    );
    const config =
      found.owner.workspace.aiReplyConfigs?.[String(found.blogId)] ?? defaultAiReplyConfig();

    const globalMeta = await repo.getGlobalMeta();
    const effectiveAiEnv = resolveEffectiveAiEnv(req.env, globalMeta);
    const draft = await draftKnowledgeBackedReply(effectiveAiEnv, {
      brandName: brand?.name || 'Brand',
      thread: found.item,
      knowledge,
      config,
      customInstruction
    });

    if (draft.suggestHandoff && body.autoFlagHandoff === true) {
      const canWrite = canMutateBrandRole(found.role);
      if (canWrite) {
        const nowIso = new Date().toISOString();
        await runAtomicUserMutation(
          repo,
          found.owner.userId,
          (fresh) => {
            const thr = fresh.workspace.inboxThreads.find((t) => t.id === id);
            if (!thr || thr.handoffStatus === 'HUMAN_ACTIVE') return { save: false, value: false };
            thr.handoffStatus = 'NEEDS_HUMAN';
            thr.handoffReason = draft.handoffReason;
            thr.handoffAt = nowIso;
            return { save: true, value: true };
          },
          { initialUser: found.owner }
        );
      }
    }

    return { data: draft };
  });

  app.patch('/api/v2/inbox/threads/:id/handoff', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { handoffStatus?: InboxHandoffStatus; reason?: string };
    const status = body.handoffStatus;
    if (status !== 'BOT_READY' && status !== 'NEEDS_HUMAN' && status !== 'HUMAN_ACTIVE') {
      reply.code(400);
      return { error: 'handoffStatus must be BOT_READY, NEEDS_HUMAN, or HUMAN_ACTIVE.' };
    }
    const found = await findWorkspaceOwnerForItem(
      repo,
      user,
      (owner) => {
        const hit = owner.workspace.inboxThreads.find((t) => t.id === id);
        return hit ? { item: hit, blogId: hit.blogId } : null;
      },
      { requireWrite: true }
    );
    if (!found.ok) {
      reply.code(found.status);
      return { error: found.status === 404 ? 'Conversation thread not found.' : found.error };
    }
    const nowIso = new Date().toISOString();
    const updated = await runAtomicUserMutation(
      repo,
      found.owner.userId,
      (fresh) => {
        const thr = fresh.workspace.inboxThreads.find((t) => t.id === id);
        if (!thr) return { save: false, value: null };
        thr.handoffStatus = status;
        thr.handoffReason =
          status === 'BOT_READY'
            ? null
            : typeof body.reason === 'string' && body.reason.trim()
              ? body.reason.trim().slice(0, 240)
              : thr.handoffReason || (status === 'HUMAN_ACTIVE' ? `Taken over by ${user.name}` : 'Flagged for human follow-up');
        thr.handoffAt = nowIso;
        return { save: true, value: thr };
      },
      { initialUser: found.owner }
    );
    if (!updated?.value) {
      reply.code(404);
      return { error: 'Conversation thread not found.' };
    }
    return { data: updated.value };
  });

  app.post('/api/v2/inbox/threads/:id/hide-comment', async (req, reply) => {
    const auth = await requireAuthContext(req, reply, repo);
    if (!auth) return { error: 'Authentication required.' };
    if (auth.authMethod !== 'session') {
      reply.code(403);
      return {
        code: 'HUMAN_SESSION_REQUIRED',
        error: 'Hiding external comments requires a signed-in human browser session.'
      };
    }
    const user = auth.user;
    const { id } = req.params as { id: string };
    const found = await findWorkspaceOwnerForItem(
      repo,
      user,
      (owner) => {
        const hit = owner.workspace.inboxThreads.find((t) => t.id === id);
        return hit ? { item: hit, blogId: hit.blogId } : null;
      },
      { requireWrite: true }
    );
    if (!found.ok) {
      reply.code(found.status);
      return { error: found.status === 404 ? 'Conversation thread not found.' : found.error };
    }
    const commentId = found.item.externalCommentId || found.item.externalTargetId;
    if (found.item.channelType !== 'COMMENT' || !commentId) {
      reply.code(400);
      return { error: 'Thread does not reference a hideable external comment ID.' };
    }
    const res = await hideProviderComment({
      repo,
      env: req.env,
      blogId: found.blogId,
      network: found.item.network,
      commentId
    });
    if (res.ok) {
      await runAtomicUserMutation(
        repo,
        found.owner.userId,
        (fresh) => {
          const thr = fresh.workspace.inboxThreads.find((t) => t.id === id);
          if (!thr) return { save: false, value: null };
          thr.hiddenSpam = true;
          thr.status = 'RESOLVED';
          return { save: true, value: thr };
        },
        { initialUser: found.owner }
      );
    }
    return { ok: res.ok, detail: res.detail };
  });

  app.post('/api/v2/inbox/threads/:id/like-comment', async (req, reply) => {
    const auth = await requireAuthContext(req, reply, repo);
    if (!auth) return { error: 'Authentication required.' };
    if (auth.authMethod !== 'session') {
      reply.code(403);
      return {
        code: 'HUMAN_SESSION_REQUIRED',
        error: 'Liking external comments requires a signed-in human browser session.'
      };
    }
    const user = auth.user;
    const { id } = req.params as { id: string };
    const found = await findWorkspaceOwnerForItem(
      repo,
      user,
      (owner) => {
        const hit = owner.workspace.inboxThreads.find((t) => t.id === id);
        return hit ? { item: hit, blogId: hit.blogId } : null;
      },
      { requireWrite: true }
    );
    if (!found.ok) {
      reply.code(found.status);
      return { error: found.status === 404 ? 'Conversation thread not found.' : found.error };
    }
    const commentId = found.item.externalCommentId || found.item.externalTargetId;
    if (found.item.channelType !== 'COMMENT' || !commentId) {
      reply.code(400);
      return { error: 'Thread does not reference a likeable external comment ID.' };
    }
    const res = await likeProviderComment({
      repo,
      env: req.env,
      blogId: found.blogId,
      network: found.item.network,
      commentId
    });
    if (res.ok) {
      await runAtomicUserMutation(
        repo,
        found.owner.userId,
        (fresh) => {
          const thr = fresh.workspace.inboxThreads.find((t) => t.id === id);
          if (!thr) return { save: false, value: null };
          thr.commentLiked = true;
          return { save: true, value: thr };
        },
        { initialUser: found.owner }
      );
    }
    return { ok: res.ok, unsupported: Boolean(res.unsupported), detail: res.detail };
  });

  app.get('/api/v2/integrations/ai/languages', async () => ({
    data: ['id', 'en', 'es', 'fr', 'de']
  }));

  app.post('/api/v2/integrations/ai/natural-language-scheduling', async (req, reply) => {
    const body = (req.body ?? {}) as {
      blogId?: number;
      prompt?: string;
      tone?: string;
      language?: string;
      network?: NetworkKey;
    };
    if (!body.prompt?.trim()) {
      reply.code(400);
      return { error: 'Prompt is required to generate post copy.' };
    }

    const authUser = await resolveAuthenticatedUser(req, repo);
    const meta = await repo.getGlobalMeta();
    if (!isFeatureEnabledForAccount(authUser, meta, 'ENABLE_AI_TEXT')) {
      reply.code(403);
      return { error: 'AI copy generation is currently disabled by workspace administrator.', code: 'FEATURE_DISABLED' };
    }
    const rl = await enforceRateLimit({
      repo,
      reply,
      bucketKey: authUser ? `rl:ai:u:${authUser.userId}` : `rl:ai:ip:${getClientIp(req)}`,
      maxHits: authUser ? 60 : 5,
      windowSeconds: 900,
      message: authUser
        ? 'AI drafting rate limit reached. Please wait a few minutes.'
        : 'Public preview AI limit reached (5 prompts per 15 minutes). Sign in or start a 7-day free trial for higher limits.'
    });
    if (rl) return rl;

    let brand: Brand | undefined;
    if (authUser) {
      const hasExplicitBlogId =
        body.blogId !== undefined && body.blogId !== null && String(body.blogId).trim() !== '';
      const access = await resolveBrandAccess(repo, authUser, body.blogId);
      if (!access.ok) {
        if (hasExplicitBlogId) {
          reply.code(access.status);
          return { error: access.error };
        }
      } else {
        brand = access.brand;
      }
    }

    const globalMeta = await repo.getGlobalMeta();
    const effectiveAiEnv = resolveEffectiveAiEnv(req.env, globalMeta);
    const draft = await generateSocialPostDraft(effectiveAiEnv, {
      prompt: body.prompt.trim(),
      network: body.network || 'instagram',
      language: body.language || 'id',
      tone: body.tone || brand?.aiConfig.tone || 'Clear and direct',
      targetAudience: brand?.aiConfig.targetAudience || '',
      brandVoice: brand?.aiConfig.brandVoice || '',
      bannedWords: brand?.aiConfig.bannedWords || ''
    });

    return { data: draft };
  });

  app.get('/api/v2/tasks', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const q = (req.query ?? {}) as { blogId?: string; filter?: string };
    const access = await resolveBrandAccess(repo, user, q.blogId);
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    const viewerEmail = user.email.trim().toLowerCase();
    const rawList = access.owner.workspace.reviewTasks.filter((t) => t.blogId === access.brand.blogId);

    const mapped = rawList
      .filter((t) => {
        const isAssignee = t.assigneeEmail.trim().toLowerCase() === viewerEmail;
        const isRequester = t.requesterEmail.trim().toLowerCase() === viewerEmail;
        if (q.filter === 'received') return isAssignee;
        if (q.filter === 'sent') return isRequester;
        return true;
      })
      .map((t) => {
        const isAssignee = t.assigneeEmail.trim().toLowerCase() === viewerEmail;
        const isRequester = t.requesterEmail.trim().toLowerCase() === viewerEmail;
        const direction: 'received' | 'sent' =
          q.filter === 'received'
            ? 'received'
            : q.filter === 'sent'
              ? 'sent'
              : isAssignee && !isRequester
                ? 'received'
                : 'sent';
        return { ...t, direction };
      });
    return { data: mapped };
  });

  function listEligibleBrandReviewers(
    owner: UserAccountRow,
    blogId: number,
    requesterEmail: string
  ): Array<{ email: string; name: string; role: TeamMember['role']; isDefault: boolean }> {
    const reqLower = requesterEmail.trim().toLowerCase();
    const seen = new Set<string>();
    const candidates: Array<{ email: string; name: string; role: TeamMember['role']; priority: number }> = [];

    for (const member of owner.workspace.teamMembers ?? []) {
      if (member.status !== 'ACTIVE' || !member.email) continue;
      const emailLower = member.email.trim().toLowerCase();
      if (seen.has(emailLower)) continue;
      const assigned = Array.isArray(member.assignedBrands) ? member.assignedBrands : [];
      const hasBrand = member.role === 'OWNER' || assigned.includes(blogId);
      if (!hasBrand) continue;
      seen.add(emailLower);

      const isSelf = emailLower === reqLower;
      let priority = 50;
      if (!isSelf && member.role === 'CLIENT_REVIEWER') priority = 10;
      else if (!isSelf && (member.role === 'OWNER' || member.role === 'ADMIN')) priority = 20;
      else if (!isSelf && member.role === 'EDITOR') priority = 30;
      else if (isSelf) priority = 90;

      candidates.push({
        email: member.email.trim(),
        name: member.name || member.email.trim(),
        role: member.role,
        priority
      });
    }

    const ownerLower = owner.email.trim().toLowerCase();
    if (!seen.has(ownerLower)) {
      candidates.push({
        email: owner.email.trim(),
        name: owner.name || owner.email.trim(),
        role: 'OWNER',
        priority: ownerLower === reqLower ? 90 : 20
      });
    }

    candidates.sort((a, b) => a.priority - b.priority || a.email.localeCompare(b.email));
    return candidates.map((c, idx) => ({
      email: c.email,
      name: c.name,
      role: c.role,
      isDefault: idx === 0
    }));
  }

  app.get('/api/v2/tasks/reviewers', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const q = (req.query ?? {}) as { blogId?: string };
    const access = await resolveBrandAccess(repo, user, q.blogId, { requireWrite: true });
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    const reviewers = listEligibleBrandReviewers(access.owner, access.brand.blogId, user.email);
    return { data: reviewers };
  });

  app.post('/api/v2/tasks', async (req, reply) => {
    const auth = await requireAuthContext(req, reply, repo);
    if (!auth) return { error: 'Authentication required.' };
    const user = auth.user;
    const body = (req.body ?? {}) as Partial<ReviewTask> & {
      assigneeSource?: 'roster' | 'external';
      allowExternalAssignee?: boolean;
      submissionId?: string;
    };
    if (!body.postText?.trim()) {
      reply.code(400);
      return { error: 'Post copy is required to create an approval task.' };
    }
    const access = await resolveBrandAccess(repo, user, body.blogId, { requireWrite: true });
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }

    const submissionId =
      typeof body.submissionId === 'string' && body.submissionId.trim()
        ? body.submissionId.trim().slice(0, 80)
        : undefined;

    // Fast-path idempotent check: if the browser retried after a lost 503 ack on a committed task,
    // return the existing task immediately without duplicating tasks or email notifications!
    if (submissionId) {
      const existingPre = access.owner.workspace.reviewTasks.find(
        (t) => t.submissionId === submissionId && t.blogId === access.brand.blogId
      );
      if (existingPre) {
        return { data: existingPre, deduplicated: true, emailDelivered: false };
      }
    }

    const eligibleReviewers = listEligibleBrandReviewers(access.owner, access.brand.blogId, user.email);
    const eligibleSet = new Set(eligibleReviewers.map((r) => r.email.trim().toLowerCase()));
    const preferredNonSelf = eligibleReviewers.find(
      (r) => r.email.trim().toLowerCase() !== user.email.trim().toLowerCase()
    );
    const suppliedEmail = body.assigneeEmail?.trim() || '';
    if (suppliedEmail) {
      const suppliedLower = suppliedEmail.toLowerCase();
      const inActiveBrandRoster = eligibleSet.has(suppliedLower);
      if (!inActiveBrandRoster) {
        reply.code(400);
        return {
          error:
            'Reviewer must be an active member of this brand so they can open and approve the task. Invite them as a CLIENT_REVIEWER in Team & Organization first.',
          code: 'INVALID_BRAND_REVIEWER'
        };
      }
    }

    const assigneeEmail = suppliedEmail || preferredNonSelf?.email || user.email;
    const sendsExternalMail = Boolean(assigneeEmail && assigneeEmail.toLowerCase() !== user.email.toLowerCase());
    if (sendsExternalMail) {
      const rl = await enforceRateLimit({
        repo,
        reply,
        bucketKey: `rl:email:task:${user.userId}`,
        maxHits: 5,
        windowSeconds: 900,
        message: 'Too many approval notification emails sent. Please wait 15 minutes.'
      });
      if (rl) return rl;
    }

    const defaultScheduled = new Date(Date.now() + 24 * 3600 * 1000).toISOString().slice(0, 16);
    const requestedPostId = typeof body.postId === 'string' ? body.postId.trim() : '';
    const isStandalone = !requestedPostId;

    const created = await runAtomicUserMutation(
      repo,
      access.owner.userId,
      async (fresh) => {
        if (submissionId) {
          const existingTask = fresh.workspace.reviewTasks.find(
            (t) => t.submissionId === submissionId && t.blogId === access.brand.blogId
          );
          if (existingTask) {
            return { save: false, value: { status: 200 as const, task: existingTask, deduplicated: true } };
          }
        }

        const linkedPost = requestedPostId
          ? fresh.workspace.plannerPosts.find(
              (p) => p.id === requestedPostId && p.blogId === access.brand.blogId
            )
          : undefined;
        if (requestedPostId && !linkedPost) {
          return {
            save: false,
            value: {
              status: 404 as const,
              code: 'POST_NOT_FOUND_IN_BRAND',
              error: 'Referenced planner post was not found in this brand.'
            }
          };
        }

        const snapshotText = linkedPost ? linkedPost.text : body.postText!.trim();
        const snapshotNetworks: NetworkKey[] = linkedPost?.networks?.length
          ? [...linkedPost.networks]
          : Array.isArray(body.networks) && body.networks.length
            ? [...body.networks]
            : [body.network || 'instagram'];
        const snapshotNetwork = snapshotNetworks[0] || body.network || 'instagram';
        const snapshotFirstComment = linkedPost
          ? linkedPost.firstComment || ''
          : typeof body.firstComment === 'string'
            ? body.firstComment
            : '';
        const snapshotMedia = linkedPost
          ? linkedPost.media.map((m) => ({ ...m }))
          : Array.isArray(body.media)
            ? body.media.map((m) => ({ ...m }))
            : [];
        const snapshotScheduledAt = linkedPost?.scheduledAt || body.scheduledAt || defaultScheduled;
        const snapshotOverrides = sanitizeNetworkOverrides(
          linkedPost ? linkedPost.networkOverrides : body.networkOverrides
        );
        const taskBrand = fresh.workspace.brands.find((b) => b.blogId === access.brand.blogId);
        const contentRevision = linkedPost
          ? await computePlannerPostRevision(postToRevisionInput(linkedPost, taskBrand))
          : await computePlannerPostRevision({
              text: snapshotText,
              firstComment: snapshotFirstComment,
              scheduledAt: snapshotScheduledAt,
              networks: snapshotNetworks,
              media: snapshotMedia,
              ...(snapshotOverrides ? { networkOverrides: snapshotOverrides } : {})
            });

        const task: ReviewTask = {
          id: randomToken('tsk', 4),
          blogId: access.brand.blogId,
          postId: linkedPost ? linkedPost.id : '',
          standalone: isStandalone,
          postText: snapshotText,
          network: snapshotNetwork,
          networks: snapshotNetworks,
          firstComment: snapshotFirstComment,
          media: snapshotMedia,
          ...(snapshotOverrides ? { networkOverrides: snapshotOverrides } : {}),
          scheduledAt: snapshotScheduledAt,
          requesterEmail: user.email,
          assigneeEmail,
          direction: 'sent',
          status: 'PENDING',
          reviewerNote: '',
          createdAt: new Date().toISOString(),
          ...(submissionId ? { submissionId } : {}),
          contentRevision,
          stale: false,
          ...(auth.authMethod === 'api_token' ? { requestedVia: 'api_token' as const } : {})
        };
        fresh.workspace.reviewTasks.unshift(task);
        return { save: true, value: { status: 200 as const, task, deduplicated: false } };
      },
      { initialUser: access.owner }
    );
    if (!created) {
      reply.code(404);
      return { error: 'Workspace not found.' };
    }
    if (created.value.status !== 200) {
      reply.code(created.value.status);
      return { error: created.value.error, code: created.value.code };
    }
    const task = created.value.task;
    if (created.value.deduplicated) {
      return { data: task, deduplicated: true, emailDelivered: false };
    }

    let emailDelivered = false;
    let emailDetail: string | undefined;
    if (sendsExternalMail) {
      const reviewUrl = `${getRequestOrigin(req)}/my-tasks/received`;
      const mailTransport = getOwnerMailTransport(created.user);
      const delivery = await sendTransactionalEmail(req.env, {
        to: task.assigneeEmail,
        ...mailTransport,
        subject: `Post approval requested by ${user.name}`,
        text: `${user.name} requested review for a ${task.network} post scheduled at ${task.scheduledAt}:\n\n"${task.postText}"\n\nReview at: ${reviewUrl}`,
        html: `<p><strong>${escapeHtml(user.name)}</strong> requested approval for a ${escapeHtml(task.network)} post:</p><blockquote>${escapeHtml(task.postText)}</blockquote><p><a href="${escapeHtml(reviewUrl)}">Open Tasks &amp; Approvals</a></p>`
      });
      emailDelivered = delivery.delivered;
      emailDetail = delivery.detail;
    }

    return { data: task, emailDelivered, emailDetail };
  });

  app.patch('/api/v2/tasks/:id', async (req, reply) => {
    const auth = await requireAuthContext(req, reply, repo);
    if (!auth) return { error: 'Authentication required.' };
    const user = auth.user;
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as {
      status?: 'PENDING' | 'APPROVED' | 'REJECTED';
      reviewerNote?: string;
      releaseUnfinishedReservation?: boolean;
    };
    if (!body.status || !['PENDING', 'APPROVED', 'REJECTED'].includes(body.status)) {
      reply.code(400);
      return { error: 'Valid task status is required.' };
    }
    if (auth.authMethod === 'api_token') {
      reply.code(403);
      return {
        code: 'HUMAN_SESSION_REQUIRED',
        error:
          'Review task decisions and reservation reconciliation require a signed-in human browser session. API tokens and AI agents cannot mutate review tasks.'
      };
    }
    const found = await findWorkspaceOwnerForItem(
      repo,
      user,
      (owner) => {
        const hit = owner.workspace.reviewTasks.find((t) => t.id === id);
        return hit ? { item: hit, blogId: hit.blogId } : null;
      },
      { requireWrite: false }
    );
    if (!found.ok) {
      reply.code(found.status);
      return { error: found.status === 404 ? 'Review task not found or status invalid.' : found.error };
    }

    const viewerEmail = user.email.trim().toLowerCase();
    if (found.item.actionKind === 'ad_campaign_update' && !['ADMIN', 'OWNER'].includes(found.role)) {
      reply.code(403);
      return { error: 'Only a brand administrator can review ad campaign updates.' };
    }
    const isWriter = canMutateBrandRole(found.role);
    const isAssignedReviewer =
      found.role === 'CLIENT_REVIEWER' &&
      found.item.assigneeEmail.trim().toLowerCase() === viewerEmail;
    if (!isWriter && !isAssignedReviewer) {
      reply.code(403);
      return { error: 'Only workspace editors or the assigned reviewer can approve or reject this task.' };
    }
    // A request raised by an API token / AI agent can only be approved by a collaborator whose access
    // to this brand predates the request, so a principal cannot add its own approver after the fact.
    if (
      body.status === 'APPROVED' &&
      found.isShared &&
      (found.item.requestedByAgent || found.item.requestedVia === 'api_token')
    ) {
      const membership = await repo.getBrandMembership(user.userId, found.blogId);
      const grantedAt = membership ? Date.parse(membership.createdAt) : NaN;
      const requestedAt = Date.parse(found.item.createdAt);
      if (!Number.isFinite(grantedAt) || !Number.isFinite(requestedAt) || grantedAt >= requestedAt) {
        reply.code(403);
        return {
          code: 'REVIEWER_NOT_ELIGIBLE',
          error:
            'This request was raised by an API token or AI agent before you joined this brand. The workspace owner or an existing collaborator must approve it.'
        };
      }
    }

    const nowIso = new Date().toISOString();
    const updated = await runAtomicUserMutation(
      repo,
      found.owner.userId,
      async (fresh) => {
        const task = fresh.workspace.reviewTasks.find((t) => t.id === id);
        if (!task) return { save: false, value: null };

        // A reconciliation request is never an approval: when there is no reservation to release
        // (task not consumed), refuse without touching the task so it cannot fall through to the
        // ordinary approve path below.
        if (body.releaseUnfinishedReservation === true && !task.consumedAt) {
          return {
            save: false,
            value: {
              status: 409 as const,
              code: 'NO_RESERVATION_TO_RELEASE',
              error:
                'This review task has no unfinished reservation to release. Send a normal approval request to approve it.'
            }
          };
        }

        if (task.consumedAt) {
          // Explicit operator reconciliation path: a signed-in human browser session may release
          // an unfinished reservation ONLY when this exact attempt finished with a confirmed
          // no-write outcome whose release save failed (recorded on the task with the
          // attempt's claim time and operation token). The pre-dispatch marker alone is written
          // BEFORE the provider call, so it is also present while a call is in flight or after an
          // interrupted/ambiguous attempt; those stay held and need a fresh approval.
          const hasNoWriteEvidence = Boolean(getPendingNoWriteApprovalRelease(task));
          if (
            hasNoWriteEvidence &&
            body.releaseUnfinishedReservation === true &&
            auth.authMethod === 'session' &&
            body.status === 'APPROVED' &&
            task.status === 'APPROVED' &&
            task.approvedVia === 'human_session' &&
            !task.stale &&
            Boolean(task.executionDetail && RELEASABLE_RESERVATION_DETAILS.has(task.executionDetail))
          ) {
            if (
              task.pendingOpToken &&
              task.actionKind === 'ad_campaign_update' &&
              task.actionPayload?.campaignId
            ) {
              const targetCmp = fresh.workspace.adCampaigns.find(
                (c) => c.id === task.actionPayload!.campaignId && c.blogId === task.blogId
              );
              if (targetCmp) {
                // Only touch a field the released attempt was registered on, and clear its overlap
                // flag only when no other operation is left on that field (same rule as completion).
                if (
                  Array.isArray(targetCmp.activeStatusOps) &&
                  targetCmp.activeStatusOps.includes(task.pendingOpToken)
                ) {
                  targetCmp.activeStatusOps = targetCmp.activeStatusOps.filter((tok) => tok !== task.pendingOpToken);
                  if (targetCmp.activeStatusOps.length === 0) targetCmp.statusOverlapDetected = false;
                }
                if (
                  Array.isArray(targetCmp.activeBudgetOps) &&
                  targetCmp.activeBudgetOps.includes(task.pendingOpToken)
                ) {
                  targetCmp.activeBudgetOps = targetCmp.activeBudgetOps.filter((tok) => tok !== task.pendingOpToken);
                  if (targetCmp.activeBudgetOps.length === 0) targetCmp.budgetOverlapDetected = false;
                }
              }
            }
            delete task.consumedAt;
            delete task.pendingOpToken;
            delete task.noWriteEvidence;
            task.executionDetail =
              'Reservation released by human operator after confirming no upstream write occurred.';
            if (typeof body.reviewerNote === 'string' && body.reviewerNote.trim()) {
              task.reviewerNote = body.reviewerNote.trim();
            }
            return {
              save: true,
              value: { status: 200 as const, task, reservationReleased: true as const }
            };
          }
          return {
            save: false,
            value: {
              status: 409 as const,
              code: 'TASK_ALREADY_EXECUTED',
              error: 'This approved review task has already been executed and cannot be modified.'
            }
          };
        }

        if (task.status === 'REJECTED') {
          return {
            save: false,
            value: {
              status: 409 as const,
              code: 'TASK_FINALIZED',
              error: 'Rejected review tasks are final. Submit a fresh review request after revising the draft.'
            }
          };
        }

        // Always scope linked post lookup to the task's own brand (never moderate a post from another brand)
        const hasLinkedPostId = !task.standalone && Boolean(task.postId);
        const post = hasLinkedPostId
          ? fresh.workspace.plannerPosts.find((p) => p.id === task.postId && p.blogId === task.blogId)
          : undefined;
        const trashedPost = hasLinkedPostId
          ? fresh.workspace.deletedPosts.find((p) => p.id === task.postId && p.blogId === task.blogId)
          : undefined;

        if (body.status === 'APPROVED') {
          if (trashedPost && !post) {
            return {
              save: false,
              value: {
                status: 409 as const,
                code: 'POST_IN_TRASH',
                error: 'Cannot approve a review task while the linked post is in Trash.'
              }
            };
          }
          if (post) {
            const postBrand = fresh.workspace.brands.find((b) => b.blogId === post.blogId);
            const currentRevision = await computePlannerPostRevision(postToRevisionInput(post, postBrand));
            const postOverridesCanonical = canonicalizeOverrides(post.networkOverrides);
            const taskOverridesCanonical = canonicalizeOverrides(task.networkOverrides);
            // SEC-05: Refuse approval when the post carries per-network overrides missing from or
            // differing from the ReviewTask snapshot rendered to the human reviewer.
            const overridesMissingFromSnapshot =
              JSON.stringify(postOverridesCanonical ?? null) !== JSON.stringify(taskOverridesCanonical ?? null);
            // Fail closed on legacy tasks lacking contentRevision: without a destination-pinned
            // revision digest, the task cannot prove which connected destination account was active
            // when review was requested, so we must never mint a pinned approval from it.
            const missingRevisionEvidence = !task.contentRevision;
            if (
              task.stale ||
              missingRevisionEvidence ||
              overridesMissingFromSnapshot ||
              (task.contentRevision && task.contentRevision !== currentRevision)
            ) {
              task.stale = true;
              task.staleReason = overridesMissingFromSnapshot
                ? 'Review snapshot is missing per-network overrides present on the post; submit a fresh review request.'
                : missingRevisionEvidence
                  ? 'Legacy review task lacks a destination-pinned revision digest; submit a fresh review request.'
                  : 'Post content, media, destinations, connected account, or schedule changed after review was requested.';
              return {
                save: true,
                value: {
                  status: 409 as const,
                  code: 'STALE_REVIEW_REVISION',
                  error:
                    'Cannot approve outdated review task because the post does not match the reviewed revision. Submit a fresh review request.'
                }
              };
            }
            if (post.status === 'DRAFT' && !(task.requestedByAgent && task.actionKind === 'publish_post')) {
              const quotaCheck = checkMonthlyPostQuota({
                owner: fresh,
                blogId: post.blogId,
                scheduledAt: post.scheduledAt,
                targetStatus: 'SCHEDULED',
                excludePostId: post.id
              });
              if (!quotaCheck.allowed) {
                return { save: false, value: { status: 403 as const, code: 'QUOTA_EXCEEDED', error: quotaCheck.error } };
              }
              post.status = 'SCHEDULED';
            }
            post.approvedRevision = currentRevision;
          } else if (task.stale) {
            return {
              save: false,
              value: {
                status: 409 as const,
                code: 'STALE_REVIEW_REVISION',
                error: 'Cannot approve an outdated review task.'
              }
            };
          }
          task.status = 'APPROVED';
          task.approvedVia = 'human_session';
          task.decidedAt = nowIso;
          task.decidedBy = user.email;
        } else if (body.status === 'REJECTED') {
          if (post && post.status === 'PUBLISHED') {
            return {
              save: false,
              value: {
                status: 409 as const,
                code: 'POST_ALREADY_PUBLISHED',
                error: 'Cannot reject a review task after the post has already been published.'
              }
            };
          }
          if (post && post.status === 'SCHEDULED') {
            // Reversing an approval or rejecting an unpublished scheduled post returns it to DRAFT
            // and removes it from the scheduler queue atomically on save.
            post.status = 'DRAFT';
            delete post.approvedRevision;
            post.notes = 'Returned to DRAFT because the approval task was rejected.';
          }
          if (trashedPost && trashedPost.status === 'SCHEDULED') {
            // Also persist the rejection onto an archived post so restoring it can never schedule it!
            trashedPost.status = 'DRAFT';
            delete trashedPost.approvedRevision;
            trashedPost.notes = 'Returned to DRAFT because the approval task was rejected while in trash.';
          }
          task.status = 'REJECTED';
          task.decidedAt = nowIso;
          task.decidedBy = user.email;
        } else {
          // Reopening an APPROVED task to PENDING MUST atomically revert an unpublished SCHEDULED post
          // back to DRAFT and clear its approval so it cannot remain in scheduled_posts!
          if (task.status === 'APPROVED') {
            if (post && post.status === 'PUBLISHED') {
              return {
                save: false,
                value: {
                  status: 409 as const,
                  code: 'POST_ALREADY_PUBLISHED',
                  error: 'Cannot reopen a review task after the post has already been published.'
                }
              };
            }
            if (post && post.status === 'SCHEDULED') {
              post.status = 'DRAFT';
              delete post.approvedRevision;
              post.notes = 'Returned to DRAFT because the approval task was reopened to PENDING.';
            }
            if (trashedPost && trashedPost.status === 'SCHEDULED') {
              trashedPost.status = 'DRAFT';
              delete trashedPost.approvedRevision;
              trashedPost.notes = 'Returned to DRAFT because the approval task was reopened while in trash.';
            }
            delete task.decidedAt;
            delete task.decidedBy;
            delete task.approvedVia;
          }
          task.status = 'PENDING';
        }

        if (typeof body.reviewerNote === 'string') task.reviewerNote = body.reviewerNote.trim();
        return { save: true, value: { status: 200 as const, task } };
      },
      { initialUser: found.owner }
    );
    if (!updated?.value) {
      reply.code(404);
      return { error: 'Review task not found or status invalid.' };
    }
    if (updated.value.status !== 200) {
      reply.code(updated.value.status);
      return { error: updated.value.error, code: updated.value.code };
    }
    if ('reservationReleased' in updated.value && updated.value.reservationReleased) {
      return { data: updated.value.task, reservationReleased: true };
    }
    return { data: updated.value.task };
  });

  // ==========================================
  // 6. Advertising Extra Tabs
  // ==========================================
  app.get('/api/v2/advertising/adgroups', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const q = (req.query ?? {}) as { blogId?: string };
    const access = await resolveBrandAccess(repo, user, q.blogId);
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    const blogId = access.brand.blogId;
    // Parent campaigns come from the workspace already loaded: no extra read.
    const brandCampaigns = access.owner.workspace.adCampaigns.filter((c) => c.blogId === blogId);
    return {
      data: access.owner.workspace.adGroups
        .filter((g) => g.blogId === blogId)
        .map((g) => adGroupForRead(g, brandCampaigns))
    };
  });

  app.post('/api/v2/advertising/adgroups', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const body = (req.body ?? {}) as Partial<AdGroup>;
    if (!body.name?.trim()) {
      reply.code(400);
      return { error: 'Ad group name is required.' };
    }
    const access = await resolveBrandAccess(repo, user, body.blogId, { requireWrite: true });
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    const blogId = access.brand.blogId;
    const firstCamp = access.owner.workspace.adCampaigns.find((c) => c.blogId === blogId);
    const item: AdGroup = {
      id: randomToken('ag', 4),
      blogId,
      campaignId: body.campaignId || firstCamp?.id || 'cmp-1',
      campaignName: body.campaignName || firstCamp?.name || 'Primary Campaign',
      platform: body.platform || 'metaAds',
      name: body.name.trim(),
      bidStrategy: body.bidStrategy || 'Lowest Cost Cap',
      dailyBudget: Number(body.dailyBudget) || 20,
      spend: 0,
      clicks: 0,
      // Nothing was acquired yet: cost per acquisition is unavailable, not 0.
      conversions: null,
      cpa: null,
      status: 'ACTIVE'
    };
    access.owner.workspace.adGroups.unshift(item);
    await repo.saveUser(access.owner);
    return { data: adGroupForRead(item, access.owner.workspace.adCampaigns) };
  });

  app.patch('/api/v2/advertising/adgroups/:id', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { status?: 'ACTIVE' | 'PAUSED' };
    const found = await findWorkspaceOwnerForItem(
      repo,
      user,
      (owner) => {
        const hit = owner.workspace.adGroups.find((g) => g.id === id);
        return hit ? { item: hit, blogId: hit.blogId } : null;
      },
      { requireWrite: true }
    );
    if (!found.ok) {
      reply.code(found.status);
      return { error: found.status === 404 ? 'Ad group not found.' : found.error };
    }
    const item = found.item;
    item.status = body.status ?? (item.status === 'ACTIVE' ? 'PAUSED' : 'ACTIVE');
    await repo.saveUser(found.owner);
    return { data: adGroupForRead(item, found.owner.workspace.adCampaigns) };
  });

  app.get('/api/v2/advertising/ads', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const q = (req.query ?? {}) as { blogId?: string };
    const access = await resolveBrandAccess(repo, user, q.blogId);
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    return { data: access.owner.workspace.adCreatives.filter((a) => a.blogId === access.brand.blogId) };
  });

  app.patch('/api/v2/advertising/ads/:id', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const { id } = req.params as { id: string };
    const found = await findWorkspaceOwnerForItem(
      repo,
      user,
      (owner) => {
        const hit = owner.workspace.adCreatives.find((a) => a.id === id);
        return hit ? { item: hit, blogId: hit.blogId } : null;
      },
      { requireWrite: true }
    );
    if (!found.ok) {
      reply.code(found.status);
      return { error: found.status === 404 ? 'Ad creative not found.' : found.error };
    }
    const ad = found.item;
    ad.status = ad.status === 'ACTIVE' ? 'PAUSED' : 'ACTIVE';
    await repo.saveUser(found.owner);
    return { data: ad };
  });

  app.get('/api/v2/advertising/keywords', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const q = (req.query ?? {}) as { blogId?: string };
    const access = await resolveBrandAccess(repo, user, q.blogId);
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    return {
      data: access.owner.workspace.adKeywords.filter((k) => k.blogId === access.brand.blogId).map(presentAdKeyword)
    };
  });

  app.post('/api/v2/advertising/keywords', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const body = (req.body ?? {}) as Partial<AdKeyword>;
    if (!body.keyword?.trim()) {
      reply.code(400);
      return { error: 'Keyword text is required.' };
    }
    const access = await resolveBrandAccess(repo, user, body.blogId, { requireWrite: true });
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    // `cpc` is still accepted as the bid for older clients; it is stored as the target only.
    const bid = Number(body.targetCpc ?? body.cpc);
    const kw: AdKeyword = {
      id: randomToken('kw', 4),
      blogId: access.brand.blogId,
      keyword: body.keyword.trim(),
      matchType: body.matchType || 'PHRASE',
      targetCpc: Number.isFinite(bid) && bid > 0 ? bid : null,
      avgCpc: null,
      impressions: null,
      clicks: null,
      conversions: null,
      qualityScore: null,
      metricsSource: 'local'
    };
    access.owner.workspace.adKeywords.unshift(kw);
    await repo.saveUser(access.owner);
    return { data: presentAdKeyword(kw) };
  });

  app.get('/api/v2/advertising/recommendations', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const q = (req.query ?? {}) as { blogId?: string };
    const access = await resolveBrandAccess(repo, user, q.blogId);
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    return {
      data: access.owner.workspace.adRecommendations.filter((r) => r.blogId === access.brand.blogId)
    };
  });

  app.post('/api/v2/advertising/recommendations/:id/apply', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const { id } = req.params as { id: string };
    const found = await findWorkspaceOwnerForItem(
      repo,
      user,
      (owner) => {
        const hit = owner.workspace.adRecommendations.find((r) => r.id === id);
        return hit ? { item: hit, blogId: hit.blogId } : null;
      },
      { requireWrite: true }
    );
    if (!found.ok) {
      reply.code(found.status);
      return { error: found.status === 404 ? 'Recommendation not found.' : found.error };
    }
    found.item.applied = true;
    await repo.saveUser(found.owner);
    return { data: found.item };
  });

  // ==========================================
  // 7. Reporting Studio & Campaigns Dashboard (Global Public Share Support)
  // ==========================================
  app.get('/api/v2/reporting/studio/plan-limits', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const meta = await repo.getGlobalMeta();
    if (!isFeatureEnabledForAccount(user, meta, 'ENABLE_STUDIO')) {
      reply.code(403);
      return { error: 'Reporting Studio is currently disabled by workspace administrator.', code: 'FEATURE_DISABLED' };
    }
    return {
      data: {
        maxStudioReports: user.role === 'ADMIN' ? UNLIMITED_BRAND_LIMIT : 50,
        usedStudioReports: user.workspace.studioReports.length
      }
    };
  });

  app.get('/api/v2/reporting/studio/reports', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const meta = await repo.getGlobalMeta();
    if (!isFeatureEnabledForAccount(user, meta, 'ENABLE_STUDIO')) {
      reply.code(403);
      return { error: 'Reporting Studio is currently disabled by workspace administrator.', code: 'FEATURE_DISABLED' };
    }
    const q = (req.query ?? {}) as { blogId?: string };
    const access = await resolveBrandAccess(repo, user, q.blogId);
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    return { data: access.owner.workspace.studioReports.filter((r) => r.blogId === access.brand.blogId) };
  });

  app.get('/api/v2/reporting/studio/reports/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    // First check authenticated user (own brands + shared collaborator brands)
    const authUser = await resolveAuthenticatedUser(req, repo);
    const meta = await repo.getGlobalMeta();
    if (!isFeatureEnabledForAccount(authUser, meta, 'ENABLE_STUDIO')) {
      reply.code(403);
      return { error: 'Reporting Studio is currently disabled by workspace administrator.', code: 'FEATURE_DISABLED' };
    }
    if (authUser) {
      const found = await findWorkspaceOwnerForItem(repo, authUser, (owner) => {
        const hit = owner.workspace.studioReports.find((r) => r.id === id);
        return hit ? { item: hit, blogId: hit.blogId } : null;
      });
      if (found.ok) return { data: found.item };
    }
    const limited = await enforceRateLimit({
      repo, reply, bucketKey: 'rl:studio:' + getClientIp(req), maxHits: 60, windowSeconds: 60,
      message: 'Too many report requests.'
    });
    if (limited) return limited;
    if (!/^share_[a-f0-9]{48}$/.test(id)) {
      reply.code(404);
      return { error: 'Studio report not found or not publicly shared.' };
    }
    reply.header('Cache-Control', 'no-store');
    const pubRef = await repo.getPublicStudioReportOwner(id);
    if (pubRef) {
      const owner = await repo.getUserById(pubRef.userId);
      const report = owner?.workspace.studioReports.find((r) => r.shareToken === id && r.publicEnabled);
      if (report) return { data: report };
    }
    reply.code(404);
    return { error: 'Studio report not found or not publicly shared.' };
  });

  app.post('/api/v2/reporting/studio/reports', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const meta = await repo.getGlobalMeta();
    if (!isFeatureEnabledForAccount(user, meta, 'ENABLE_STUDIO')) {
      reply.code(403);
      return { error: 'Reporting Studio is currently disabled by workspace administrator.', code: 'FEATURE_DISABLED' };
    }
    const body = (req.body ?? {}) as { blogId?: number; title?: string };
    if (typeof body.title !== 'string' || !body.title.trim() || body.title.length > 200) {
      reply.code(400);
      return { error: 'Studio report title is required.' };
    }
    const access = await resolveBrandAccess(repo, user, body.blogId, { requireWrite: true });
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    const report: StudioReport = {
      id: randomToken('stu', 16),
      blogId: access.brand.blogId,
      title: body.title.trim(),
      updatedAt: new Date().toISOString(),
      publicEnabled: false,
      blocks: [{ id: `blk-${Date.now()}`, type: 'KPI_GRID', title: 'Core Metrics Overview' }]
    };
    access.owner.workspace.studioReports.unshift(report);
    await repo.saveUser(access.owner);
    return { data: report };
  });

  app.put('/api/v2/reporting/studio/versions/:id/blocks', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const meta = await repo.getGlobalMeta();
    if (!isFeatureEnabledForAccount(user, meta, 'ENABLE_STUDIO')) {
      reply.code(403);
      return { error: 'Reporting Studio is currently disabled by workspace administrator.', code: 'FEATURE_DISABLED' };
    }
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { blocks?: StudioBlock[]; title?: string; publicEnabled?: boolean };
    const found = await findWorkspaceOwnerForItem(
      repo,
      user,
      (owner) => {
        const hit = owner.workspace.studioReports.find((r) => r.id === id);
        return hit ? { item: hit, blogId: hit.blogId } : null;
      },
      { requireWrite: true }
    );
    if (!found.ok) {
      reply.code(found.status);
      return { error: found.status === 404 ? 'Studio report not found.' : found.error };
    }
    const report = found.item;
    if (body.title !== undefined && (typeof body.title !== 'string' || body.title.length > 200)) {
      reply.code(400);
      return { error: 'Invalid report title.' };
    }
    if (body.blocks !== undefined) {
      if (!Array.isArray(body.blocks) || body.blocks.length > 50 ||
          body.blocks.some(block => !block || typeof block.id !== 'string' || !block.id || block.id.length > 100 ||
            !['KPI_GRID', 'LINE_CHART', 'TOP_POSTS', 'TEXT_BLOCK'].includes(block.type) ||
            typeof block.title !== 'string' || block.title.length > 200 ||
            (block.content !== undefined && (typeof block.content !== 'string' || block.content.length > 4000))) ||
          new Set(body.blocks.map(block => block.id)).size !== body.blocks.length) {
        reply.code(400);
        return { error: 'Use up to 50 valid report blocks with distinct IDs.' };
      }
      report.blocks = body.blocks.map(({ id, type, title, content }) => ({ id, type, title, content }));
    }
    if (typeof body.title === 'string' && body.title.trim()) report.title = body.title.trim();
    if (body.publicEnabled === false) {
      report.publicEnabled = false;
      delete report.shareToken;
    }
    report.updatedAt = new Date().toISOString();
    await repo.saveUser(found.owner);
    return { data: report };
  });

  app.post('/api/v2/reporting/studio/reports/:id/anonymous-link', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const meta = await repo.getGlobalMeta();
    if (!isFeatureEnabledForAccount(user, meta, 'ENABLE_STUDIO')) {
      reply.code(403);
      return { error: 'Reporting Studio is currently disabled by workspace administrator.', code: 'FEATURE_DISABLED' };
    }
    const { id } = req.params as { id: string };
    const found = await findWorkspaceOwnerForItem(
      repo,
      user,
      (owner) => {
        const hit = owner.workspace.studioReports.find((r) => r.id === id);
        return hit ? { item: hit, blogId: hit.blogId } : null;
      },
      { requireWrite: true }
    );
    if (!found.ok) {
      reply.code(found.status);
      return { error: found.status === 404 ? 'Studio report not found.' : found.error };
    }
    const report = found.item;
    report.publicEnabled = true;
    report.shareToken = randomToken('share', 24);
    await repo.saveUser(found.owner);
    return { data: { publicUrl: `${getRequestOrigin(req)}/reporting/studio/public/${report.shareToken}` } };
  });

  app.get('/api/v2/reporting/campaigns-dashboard', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const q = (req.query ?? {}) as { blogId?: string };
    const access = await resolveBrandAccess(repo, user, q.blogId);
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    // Figures are recomputed on every read against the tracker's dates (#148): exact tag tokens,
    // successful publications only, measured post values joined by stable id.
    const postInventory = await repo.listPostInventory(access.brand.blogId, { allPages: true });
    const tagIndex = indexTaggedPublications(access.owner.workspace, access.brand, postInventory);
    return {
      data: access.owner.workspace.campaignsDashboard
        .filter((c) => c.blogId === access.brand.blogId)
        .map((c) => presentCampaignTracker(c, tagIndex))
    };
  });

  app.post('/api/v2/reporting/campaigns-dashboard', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const body = (req.body ?? {}) as Partial<CampaignDashboardItem>;
    if (!body.name?.trim() || !body.tag?.trim()) {
      reply.code(400);
      return { error: 'Campaign name and tag are required.' };
    }
    const access = await resolveBrandAccess(repo, user, body.blogId, { requireWrite: true });
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    const tag = normalizeTag(body.tag);
    if (!tag) {
      reply.code(400);
      return { error: 'Campaign name and tag are required.' };
    }
    const hasStart = body.startDate !== undefined && body.startDate !== null && String(body.startDate).trim() !== '';
    const hasEnd = body.endDate !== undefined && body.endDate !== null && String(body.endDate).trim() !== '';
    if ((hasStart && !isCalendarDate(String(body.startDate).trim())) || (hasEnd && !isCalendarDate(String(body.endDate).trim()))) {
      reply.code(400);
      return { error: 'startDate and endDate must be valid calendar dates in YYYY-MM-DD format.' };
    }
    // Default: 30 days from today, in the brand's calendar (the days publications are bucketed in).
    const today = localDateOf(Date.now(), access.brand.timezone);
    const startDate = hasStart ? String(body.startDate).trim() : today;
    const endDate = hasEnd ? String(body.endDate).trim() : shiftIsoDate(startDate > today ? startDate : today, 30);
    if (startDate > endDate) {
      reply.code(400);
      return { error: 'startDate must not be after endDate.' };
    }
    const blogId = access.brand.blogId;

    // Only the definition is stored. Posts, impressions and clicks are computed when the tracker
    // is read; the stored zeros are placeholders that no response returns.
    const item: CampaignDashboardItem = {
      id: randomToken('cd', 4),
      blogId,
      name: body.name.trim(),
      // Stored as typed (without the leading #); matching is case-insensitive on the exact token.
      tag: body.tag.trim().replace(/^#+/, ''),
      startDate,
      endDate,
      postsCount: 0,
      impressions: 0,
      clicks: 0,
      archived: false
    };
    access.owner.workspace.campaignsDashboard.unshift(item);
    await repo.saveUser(access.owner);
    const postInventory = await repo.listPostInventory(access.brand.blogId, { allPages: true });
    return { data: presentCampaignTracker(item, indexTaggedPublications(access.owner.workspace, access.brand, postInventory)) };
  });

  app.patch('/api/v2/reporting/campaigns-dashboard/:id/archive', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const { id } = req.params as { id: string };
    const found = await findWorkspaceOwnerForItem(
      repo,
      user,
      (owner) => {
        const hit = owner.workspace.campaignsDashboard.find((c) => c.id === id);
        return hit ? { item: hit, blogId: hit.blogId } : null;
      },
      { requireWrite: true }
    );
    if (!found.ok) {
      reply.code(found.status);
      return { error: found.status === 404 ? 'Campaign tracker not found.' : found.error };
    }
    found.item.archived = !found.item.archived;
    await repo.saveUser(found.owner);
    const trackerBrand = found.owner.workspace.brands.find((b) => b.blogId === found.item.blogId);
    const postInventory = trackerBrand
      ? await repo.listPostInventory(trackerBrand.blogId, { allPages: true })
      : [];
    return {
      data: trackerBrand
        ? presentCampaignTracker(found.item, indexTaggedPublications(found.owner.workspace, trackerBrand, postInventory))
        : found.item
    };
  });

  // ==========================================
  // 8. Brand Details 6-Tab Configuration
  // ==========================================
  app.get('/api/v2/settings/catalogs/timezones', async () => ({
    data: [
      'Asia/Jakarta',
      'Asia/Makassar',
      'Asia/Jayapura',
      'Asia/Singapore',
      'UTC',
      'Europe/London',
      'Europe/Madrid',
      'America/New_York',
      'America/Los_Angeles'
    ]
  }));

  app.get('/api/v2/settings/brands/:blogId/details', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const { blogId } = req.params as { blogId: string };
    const access = await resolveBrandAccess(repo, user, blogId);
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    if (!canMutateBrandRole(access.role)) {
      const {
        trackingKey: _tk,
        alertConfig: _ac,
        alertLedger: _al,
        metaAdsSyncCursor: _cursor,
        ...safeBrand
      } = access.brand;
      const redactedConnections = safeBrand.connections
        ? {
            ...safeBrand.connections,
            ...(safeBrand.connections.web
              ? {
                  web: {
                    ...safeBrand.connections.web,
                    accountId: safeBrand.connections.web.connected ? `web-${safeBrand.blogId}` : null
                  }
                }
              : {})
          }
        : safeBrand.connections;
      return { data: { ...safeBrand, connections: redactedConnections } };
    }
    return { data: access.brand };
  });

  app.put('/api/v2/settings/brands/:blogId/details', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const { blogId } = req.params as { blogId: string };
    const body = (req.body ?? {}) as Partial<Brand>;
    const access = await resolveBrandAccess(repo, user, blogId, { requireAdmin: true });
    if (!access.ok) {
      reply.code(access.status);
      return { error: access.error };
    }
    const updated = await runAtomicUserMutation(
      repo,
      access.owner.userId,
      (fresh) => {
        const brand = fresh.workspace.brands.find(
          (b) => b.blogId === access.brand.blogId && !b.deleted
        );
        if (!brand) return { save: false, value: { status: 404 as const, error: 'Brand not found.' } };
        if (fresh.role !== 'ADMIN' && body.whiteLabel?.enabled && !PLAN_QUOTAS[fresh.plan].allowWhiteLabel) {
          return {
            save: false,
            value: { status: 403 as const, error: 'White Label report branding requires Enterprise Custom plan.' }
          };
        }
        if (typeof body.name === 'string' && body.name.trim()) brand.name = body.name.trim().slice(0, 120);
        if (typeof body.timezone === 'string') brand.timezone = body.timezone.trim().slice(0, 80);
        if (typeof body.currency === 'string') brand.currency = body.currency.trim().toUpperCase().slice(0, 8);
        if (typeof body.websiteDomain === 'string') brand.websiteDomain = body.websiteDomain.trim().slice(0, 255);
        if (body.engagementRatioMode === 'REACH' || body.engagementRatioMode === 'FOLLOWERS') {
          brand.engagementRatioMode = body.engagementRatioMode;
        }
        if (Array.isArray(body.tags)) {
          brand.tags = body.tags
            .filter((t): t is string => typeof t === 'string')
            .map((t) => t.trim().slice(0, 40))
            .filter(Boolean)
            .slice(0, 30);
        }
        if (body.whiteLabel && typeof body.whiteLabel === 'object' && !Array.isArray(body.whiteLabel)) {
          const wl = body.whiteLabel as Partial<Brand['whiteLabel']>;
          const rawPrimary = typeof wl.primaryColor === 'string' ? wl.primaryColor.trim() : '';
          let normalizedPrimary = brand.whiteLabel.primaryColor;
          if (/^#[0-9a-fA-F]{3}$/.test(rawPrimary)) {
            normalizedPrimary = `#${rawPrimary[1]}${rawPrimary[1]}${rawPrimary[2]}${rawPrimary[2]}${rawPrimary[3]}${rawPrimary[3]}`;
          } else if (/^#([0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(rawPrimary)) {
            normalizedPrimary = rawPrimary;
          }
          brand.whiteLabel = {
            enabled: typeof wl.enabled === 'boolean' ? wl.enabled : brand.whiteLabel.enabled,
            logoText: typeof wl.logoText === 'string' ? wl.logoText.trim().slice(0, 80) : brand.whiteLabel.logoText,
            primaryColor: normalizedPrimary,
            footerNote:
              typeof wl.footerNote === 'string' ? wl.footerNote.trim().slice(0, 240) : brand.whiteLabel.footerNote
          };
        }
        if (body.aiConfig && typeof body.aiConfig === 'object' && !Array.isArray(body.aiConfig)) {
          const ai = body.aiConfig as Partial<Brand['aiConfig']>;
          brand.aiConfig = {
            tone: typeof ai.tone === 'string' ? ai.tone.trim().slice(0, 120) : brand.aiConfig.tone,
            targetAudience:
              typeof ai.targetAudience === 'string'
                ? ai.targetAudience.trim().slice(0, 300)
                : brand.aiConfig.targetAudience,
            brandVoice:
              typeof ai.brandVoice === 'string' ? ai.brandVoice.trim().slice(0, 600) : brand.aiConfig.brandVoice,
            bannedWords:
              typeof ai.bannedWords === 'string' ? ai.bannedWords.trim().slice(0, 400) : brand.aiConfig.bannedWords
          };
        }
        if (body.integrations && typeof body.integrations === 'object' && !Array.isArray(body.integrations)) {
          const intg = body.integrations as Partial<Brand['integrations']>;
          brand.integrations = {
            canva: typeof intg.canva === 'boolean' ? intg.canva : brand.integrations.canva,
            googleDrive: typeof intg.googleDrive === 'boolean' ? intg.googleDrive : brand.integrations.googleDrive,
            slack: typeof intg.slack === 'boolean' ? intg.slack : brand.integrations.slack,
            zapier: typeof intg.zapier === 'boolean' ? intg.zapier : brand.integrations.zapier,
            adobeExpress: typeof intg.adobeExpress === 'boolean' ? intg.adobeExpress : brand.integrations.adobeExpress,
            lookerStudio: typeof intg.lookerStudio === 'boolean' ? intg.lookerStudio : brand.integrations.lookerStudio
          };
        }
        return { save: true, value: { status: 200 as const, brand } };
      },
      { initialUser: access.owner }
    );
    if (!updated || updated.value.status === 404) {
      reply.code(404);
      return { error: 'Brand not found.' };
    }
    if (updated.value.status === 403) {
      reply.code(403);
      return { error: updated.value.error };
    }
    return { data: updated.value.brand };
  });

  // ==========================================
  // 9. API Tokens, RFC 6238 TOTP 2FA, Team, Billing & Admin Backoffice
  // ==========================================
  app.get('/api/v2/settings/users/tokens/current', async (req, reply) => {
    const auth = await requireAuthContext(req, reply, repo);
    if (!auth) return { error: 'Authentication required.' };
    if (auth.authMethod === 'api_token') {
      reply.code(403);
      return {
        code: 'HUMAN_SESSION_REQUIRED',
        error: 'Viewing API token settings requires a signed-in human browser session.'
      };
    }
    const user = auth.user;
    const hasToken = !isNonAuthenticableApiToken(user.apiToken);
    // SEC-16: Never return the plaintext API token on settings load; only return metadata/prefix.
    // The raw token is revealed strictly once on creation/rotation via POST .../tokens/regenerate.
    return {
      data: {
        token: null,
        hasToken,
        tokenPrefix: hasToken ? user.workspace.user.apiTokenPrefix ?? 'bm_live_••••••••' : null,
        createdAt: user.workspace.user.apiTokenCreatedAt ?? null,
        lastUsedAt: user.workspace.user.apiTokenLastUsedAt ?? null,
        expiresAt: user.workspace.user.apiTokenExpiresAt ?? null,
        emailVerified: user.emailVerified,
        totpEnabled: user.totpEnabled,
        approvedMcpScopes: user.workspace.user.approvedMcpScopes,
        scopeCatalog: MCP_SCOPE_CATALOG
      }
    };
  });

  app.post('/api/v2/settings/users/tokens/regenerate', async (req, reply) => {
    const auth = await requireAuthContext(req, reply, repo);
    if (!auth) return { error: 'Authentication required.' };
    if (auth.authMethod === 'api_token') {
      reply.code(403);
      return {
        code: 'HUMAN_SESSION_REQUIRED',
        error: 'Rotating the API token requires a signed-in human browser session.'
      };
    }
    if (!assertTrustedBrowserOrigin(req, reply)) {
      return { error: 'Untrusted request origin.' };
    }
    const user = auth.user;
    // SEC-11: Do not issue API tokens until the account's email address is verified.
    if (!user.emailVerified) {
      reply.code(403);
      return {
        code: 'EMAIL_VERIFICATION_REQUIRED',
        error: 'Verify your email address before generating or rotating an API token.'
      };
    }
    const limited = await enforceRateLimit({
      repo,
      reply,
      bucketKey: `token_regen:u:${user.userId}`,
      maxHits: 5,
      windowSeconds: 600,
      message: 'Too many API token rotations. Please wait a few minutes and try again.'
    });
    if (limited) return limited;

    const body = (req.body ?? {}) as {
      confirmWord?: string;
      currentPassword?: string;
      totpCode?: string;
      expiresInDays?: number;
    };
    if (body.confirmWord !== 'REGENERATE') {
      reply.code(400);
      return { error: 'Type REGENERATE in uppercase to confirm token rotation.' };
    }

    // SEC-16: Step-up authentication (TOTP code if 2FA enabled, or current password) required to rotate.
    if (user.totpEnabled && user.totpSecret) {
      const totpRl = await enforceRateLimit({
        repo,
        reply,
        bucketKey: `rl:totp:u:${user.userId}`,
        maxHits: 5,
        windowSeconds: 900,
        message: 'Too many two-factor verification attempts. Please wait 15 minutes.'
      });
      if (totpRl) return totpRl;
      const totpOk =
        typeof body.totpCode === 'string' &&
        body.totpCode.trim().length > 0 &&
        (await verifyTotpCode(user.totpSecret, body.totpCode.trim()));
      if (!totpOk) {
        reply.code(401);
        return {
          code: 'STEP_UP_AUTH_REQUIRED',
          error: 'Enter your current 6-digit authenticator code to generate or rotate your API token.'
        };
      }
    } else {
      const pwdOk =
        typeof body.currentPassword === 'string' &&
        body.currentPassword.length > 0 &&
        (await verifyPassword(body.currentPassword, user.passwordHash, user.passwordSalt));
      if (!pwdOk) {
        reply.code(401);
        return {
          code: 'STEP_UP_AUTH_REQUIRED',
          error: 'Enter your current account password to generate or rotate your API token.'
        };
      }
    }

    const expiryDays =
      typeof body.expiresInDays === 'number' && Number.isFinite(body.expiresInDays)
        ? Math.max(1, Math.min(365, Math.round(body.expiresInDays)))
        : 90;
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const expiresAtIso = new Date(nowMs + expiryDays * 86_400_000).toISOString();
    const nextToken = `bm_live_${user.userId}_${randomToken('', 20)}`;
    const nextTokenHash = await hashStoredToken(nextToken);
    const tokenPrefix = formatMaskedApiTokenPrefix(nextToken);

    // Capture the verified session & credential snapshot so a CAS retry after concurrent
    // password recovery or 2FA change cannot commit a fresh API token using stale step-up proof.
    const rawSessionCookie = getCookieValue(req, SESSION_COOKIE_NAME) || '';
    const verifiedSessionHash = rawSessionCookie ? await sha256Hex(rawSessionCookie) : '';
    const verifiedUsedTotp = Boolean(user.totpEnabled && user.totpSecret);
    const verifiedTotpSecret = user.totpSecret;
    const verifiedPasswordHash = user.passwordHash;
    const verifiedPasswordSalt = user.passwordSalt;

    let updated: { user: UserAccountRow; value: 'PREREQ_CHANGED' | 'ROTATED' } | null = null;
    try {
      updated = await runAtomicUserMutation(
        repo,
        user.userId,
        async (fresh) => {
          if (fresh.status !== 'ACTIVE' || !fresh.emailVerified) {
            return { save: false, value: 'PREREQ_CHANGED' as const };
          }
          const credentialStillMatches = verifiedUsedTotp
            ? Boolean(fresh.totpEnabled && fresh.totpSecret && fresh.totpSecret === verifiedTotpSecret)
            : !fresh.totpEnabled &&
              fresh.passwordHash === verifiedPasswordHash &&
              fresh.passwordSalt === verifiedPasswordSalt;
          if (!credentialStillMatches) {
            return { save: false, value: 'PREREQ_CHANGED' as const };
          }
          fresh.apiToken = nextTokenHash;
          fresh.workspace.user.apiToken = '';
          fresh.workspace.user.apiTokenPrefix = tokenPrefix;
          fresh.workspace.user.apiTokenCreatedAt = nowIso;
          fresh.workspace.user.apiTokenLastUsedAt = null;
          fresh.workspace.user.apiTokenExpiresAt = expiresAtIso;
          return { save: true, value: 'ROTATED' as const };
        },
        {
          initialUser: user,
          saveOptions: verifiedSessionHash
            ? { requireActiveSessionHash: verifiedSessionHash }
            : undefined
        }
      );
    } catch (err) {
      if (err instanceof SavePreconditionError && err.code === 'SESSION_REVOKED') {
        reply.code(401);
        return {
          code: 'STEP_UP_PREREQUISITES_CHANGED',
          error: 'Your session or account credentials changed during token rotation. Sign in and verify again.'
        };
      }
      throw err;
    }
    if (!updated) {
      reply.code(404);
      return { error: 'User account not found.' };
    }
    if (updated.value === 'PREREQ_CHANGED') {
      reply.code(401);
      return {
        code: 'STEP_UP_PREREQUISITES_CHANGED',
        error: 'Your session or account credentials changed during token rotation. Sign in and verify again.'
      };
    }
    reply.header('Cache-Control', 'no-store');
    return {
      data: {
        token: nextToken,
        tokenPrefix,
        createdAt: nowIso,
        expiresAt: expiresAtIso
      }
    };
  });

  app.put('/api/v2/settings/users/mcp-scopes', async (req, reply) => {
    const auth = await requireAuthContext(req, reply, repo);
    if (!auth) return { error: 'Authentication required.' };
    if (auth.authMethod === 'api_token') {
      reply.code(403);
      return {
        code: 'HUMAN_SESSION_REQUIRED',
        error: 'Changing AI Agent MCP scopes requires a signed-in human browser session. Agents cannot self-escalate scopes.'
      };
    }
    if (!assertTrustedBrowserOrigin(req, reply)) {
      return { error: 'Untrusted request origin.' };
    }
    const user = auth.user;
    const body = (req.body ?? {}) as { scopes?: unknown };
    const validated = validateMcpScopesInput(body.scopes);
    if (!validated.ok) {
      reply.code(400);
      return { error: validated.error };
    }
    const updated = await runAtomicUserMutation(
      repo,
      user.userId,
      (fresh) => {
        fresh.workspace.user.approvedMcpScopes = [...validated.scopes];
        return { save: true, value: fresh.workspace.user.approvedMcpScopes };
      },
      { initialUser: user }
    );
    if (!updated) {
      reply.code(404);
      return { error: 'User account not found.' };
    }
    return { data: { approvedMcpScopes: updated.value, scopeCatalog: MCP_SCOPE_CATALOG } };
  });

  app.get('/api/v2/settings/users/mcp-audit', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    return { data: user.workspace.mcpAuditLog ?? [] };
  });

  app.post('/api/v2/settings/users/totp/setup', async (req, reply) => {
    const auth = await requireAuthContext(req, reply, repo);
    if (!auth) return { error: 'Authentication required.' };
    // SEC-13: TOTP management is strictly browser-session only with Origin verification.
    if (auth.authMethod !== 'session') {
      reply.code(403);
      return {
        code: 'HUMAN_SESSION_REQUIRED',
        error: 'Managing two-factor authentication requires a signed-in human browser session.'
      };
    }
    if (!assertTrustedBrowserOrigin(req, reply)) {
      return { error: 'Untrusted request origin.' };
    }
    const user = auth.user;
    const setupRl = await enforceRateLimit({
      repo,
      reply,
      bucketKey: `rl:totp:setup:u:${user.userId}`,
      maxHits: 10,
      windowSeconds: 900,
      message: 'Too many two-factor setup requests. Please wait 15 minutes.'
    });
    if (setupRl) return setupRl;

    const updated = await runAtomicUserMutation(
      repo,
      user.userId,
      (fresh) => {
        if (fresh.totpEnabled) {
          return {
            save: false,
            value: {
              conflict: true as const
            }
          };
        }
        const secret = fresh.totpSecret || generateTotpSecret();
        fresh.totpSecret = secret;
        return {
          save: true,
          value: {
            conflict: false as const,
            secret,
            otpauthUri: buildTotpUri(fresh.email, secret)
          }
        };
      },
      { initialUser: user }
    );
    if (!updated || updated.value.conflict) {
      reply.code(409);
      return {
        error:
          'Two-factor authentication is already enabled. Disable 2FA first before generating a new authenticator secret.'
      };
    }
    return {
      data: {
        secret: updated.value.secret,
        otpauthUri: updated.value.otpauthUri
      }
    };
  });

  app.post('/api/v2/settings/users/totp/tokens', async (req, reply) => {
    const auth = await requireAuthContext(req, reply, repo);
    if (!auth) return { error: 'Authentication required.' };
    // SEC-13: TOTP enable/disable is strictly browser-session only with Origin verification and rate limiting.
    if (auth.authMethod !== 'session') {
      reply.code(403);
      return {
        code: 'HUMAN_SESSION_REQUIRED',
        error: 'Managing two-factor authentication requires a signed-in human browser session.'
      };
    }
    if (!assertTrustedBrowserOrigin(req, reply)) {
      return { error: 'Untrusted request origin.' };
    }
    const user = auth.user;
    const totpRl = await enforceRateLimit({
      repo,
      reply,
      bucketKey: `rl:totp:u:${user.userId}`,
      maxHits: 5,
      windowSeconds: 900,
      message: 'Too many two-factor authentication attempts. Please wait 15 minutes.'
    });
    if (totpRl) return totpRl;

    const body = (req.body ?? {}) as { code?: string; currentPassword?: string; disable?: boolean };

    if (user.totpEnabled || body.disable) {
      if (!user.totpEnabled) {
        return { data: { totpEnabled: false } };
      }
      // SEC-13: Require a valid 6-digit TOTP code to disable 2FA (password alone cannot strip 2FA).
      const codeOk =
        typeof body.code === 'string' &&
        body.code.trim().length > 0 &&
        Boolean(user.totpSecret) &&
        (await verifyTotpCode(user.totpSecret!, body.code.trim()));
      if (!codeOk) {
        reply.code(401);
        return {
          code: 'STEP_UP_AUTH_REQUIRED',
          error: 'Enter a valid 6-digit authenticator code to disable two-factor authentication.'
        };
      }
      const verifiedSecret = user.totpSecret;
      const disabled = await runAtomicUserMutation(
        repo,
        user.userId,
        (fresh) => {
          if (fresh.totpSecret !== verifiedSecret) {
            return { save: false, value: false };
          }
          fresh.totpEnabled = false;
          fresh.totpSecret = null;
          fresh.workspace.user.totpEnabled = false;
          return { save: true, value: true };
        },
        { initialUser: user }
      );
      if (disabled?.value === false) {
        reply.code(409);
        return { error: 'Two-factor settings changed. Enter a code from the current authenticator and try again.' };
      }
      return { data: { totpEnabled: false } };
    }

    // SEC-13: Fix setup flow so a missing secret fails cleanly without returning an unsaved secret in a 400 body.
    if (!user.totpSecret) {
      reply.code(400);
      return {
        code: 'TOTP_SETUP_REQUIRED',
        error: 'Initialize 2FA setup via POST /api/v2/settings/users/totp/setup before verifying a code.'
      };
    }
    const cleanCode = typeof body.code === 'string' ? body.code.trim() : '';
    if (!cleanCode) {
      reply.code(400);
      return {
        error: 'Enter the 6-digit verification code from your authenticator app to enable 2FA.'
      };
    }

    const ok = await verifyTotpCode(user.totpSecret, cleanCode);
    if (!ok) {
      reply.code(400);
      return { error: 'Invalid 6-digit TOTP verification code. Check your device clock and try again.' };
    }

    const verifiedEnableSecret = user.totpSecret;
    const enabled = await runAtomicUserMutation(
      repo,
      user.userId,
      (fresh) => {
        if (!fresh.totpSecret || fresh.totpSecret !== verifiedEnableSecret) {
          return { save: false, value: false };
        }
        fresh.totpEnabled = true;
        fresh.workspace.user.totpEnabled = true;
        return { save: true, value: true };
      },
      { initialUser: user }
    );
    if (!enabled || !enabled.value) {
      reply.code(409);
      return { error: 'Two-factor setup changed while verifying the code. Start setup again.' };
    }
    return { data: { totpEnabled: true } };
  });

  // Billing & Subscriptions
  app.get('/api/v2/billing/plans', async () => ({
    data: Object.values(PLAN_QUOTAS),
    providers: {
      midtrans: true,
      stripe: true
    }
  }));

  app.get('/api/v2/billing/orders', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    return { data: await repo.listUserPaymentOrders(user.userId) };
  });

  app.post('/api/v2/billing/checkout', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const limited = await enforceRateLimit({
      repo, reply, bucketKey: 'rl:checkout:' + user.userId, maxHits: 10, windowSeconds: 60,
      message: 'Too many checkout attempts. Try again in a minute.'
    });
    if (limited) return limited;
    const body = (req.body ?? {}) as {
      plan?: UserProfile['plan'];
      provider?: 'midtrans' | 'stripe';
      couponCode?: string;
    };
    if (!body.plan || body.plan === 'FREE' || !Object.hasOwn(PLAN_QUOTAS, body.plan)) {
      reply.code(400);
      return { error: 'Valid target subscription plan is required.' };
    }

    const result = await createSubscriptionCheckout({
      repo,
      env: req.env,
      user,
      targetPlan: body.plan,
      provider: body.provider || 'midtrans',
      couponCode: body.couponCode,
      origin: getRequestOrigin(req)
    });

    if ('error' in result) {
      reply.code(400);
      return { error: result.error };
    }
    return { data: result };
  });

  app.post('/api/v2/webhooks/billing/:provider', async (req, reply) => {
    const { provider } = req.params as { provider: string };
    if (provider === 'midtrans') {
      const res = await handleMidtransWebhook({
        repo,
        env: req.env,
        payload: (req.body ?? {}) as Record<string, unknown>
      });
      if (!res.ok) {
        reply.code(400);
        return { error: res.error };
      }
      return { ok: true };
    }
    if (provider === 'stripe') {
      if (typeof req.rawBody !== 'string' || !req.rawBody) {
        reply.code(400);
        return { error: 'Raw webhook payload is required for Stripe signature verification.' };
      }
      const rawBody = req.rawBody;
      const res = await handleStripeWebhook({
        repo,
        env: req.env,
        rawBody,
        signatureHeader: req.headers?.['stripe-signature']
      });
      if (!res.ok) {
        reply.code(400);
        return { error: res.error };
      }
      return { ok: true };
    }
    reply.code(404);
    return { error: 'Unknown billing provider.' };
  });

  // Team & Organization
  app.get('/api/v2/user-management', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    return { data: user.workspace.teamMembers };
  });

  // Roles/kinds an invitation may carry. OWNER is never grantable through an invite.
  const INVITABLE_ROLES: Array<TeamMember['role']> = ['ADMIN', 'EDITOR', 'CLIENT_REVIEWER'];
  const INVITABLE_KINDS: Array<TeamMember['kind']> = ['user', 'team', 'client'];

  app.post('/api/v2/user-management/invite', async (req, reply) => {
    const auth = await requireAuthContext(req, reply, repo);
    if (!auth) return { error: 'Authentication required.' };
    if (auth.authMethod === 'api_token') {
      reply.code(403);
      return {
        code: 'HUMAN_SESSION_REQUIRED',
        error: 'Inviting team members requires a signed-in human browser session. API tokens and AI agents cannot manage workspace membership.'
      };
    }
    if (!assertTrustedBrowserOrigin(req, reply)) {
      return { error: 'Untrusted request origin.' };
    }
    const user = auth.user;

    const rl = await enforceRateLimit({
      repo,
      reply,
      bucketKey: `rl:email:invite:${user.userId}`,
      maxHits: 5,
      windowSeconds: 900,
      message: 'Too many team invitation emails sent. Please wait 15 minutes.'
    });
    if (rl) return rl;

    const body = (req.body ?? {}) as Partial<TeamMember>;
    if (!body.email?.includes('@') || !body.name?.trim()) {
      reply.code(400);
      return { error: 'Name and valid email are required.' };
    }
    const inviteRole = body.role ?? 'EDITOR';
    if (!INVITABLE_ROLES.includes(inviteRole)) {
      reply.code(400);
      return { error: 'role must be one of ADMIN, EDITOR, CLIENT_REVIEWER.' };
    }
    const inviteKind = body.kind ?? 'team';
    if (!INVITABLE_KINDS.includes(inviteKind)) {
      reply.code(400);
      return { error: 'kind must be one of user, team, client.' };
    }
    const activeBrandIds = new Set(
      user.workspace.brands.filter((b) => !b.deleted).map((b) => b.blogId)
    );
    const defaultBlogId = user.workspace.brands.find((b) => !b.deleted)?.blogId ?? 0;
    let assignedBrands: number[];
    if (Array.isArray(body.assignedBrands) && body.assignedBrands.length > 0) {
      const normalized = body.assignedBrands.map((id) => Number(id));
      if (normalized.some((id) => !Number.isFinite(id) || !activeBrandIds.has(id))) {
        reply.code(404);
        return { error: 'One or more assigned brands were not found.' };
      }
      assignedBrands = Array.from(new Set(normalized));
    } else {
      assignedBrands = defaultBlogId ? [defaultBlogId] : [];
    }
    const member: TeamMember = {
      id: randomToken('tm', 4),
      name: body.name.trim(),
      email: body.email.trim().toLowerCase(),
      role: inviteRole,
      kind: inviteKind,
      assignedBrands,
      status: 'INVITED'
    };
    user.workspace.teamMembers.push(member);
    await repo.saveUser(user);

    const inviteToken = randomToken('inv', 20);
    await repo.createInvitation(
      {
        token: inviteToken,
        ownerUserId: user.userId,
        email: member.email,
        name: member.name,
        role: member.role,
        kind: member.kind,
        assignedBrands,
        status: 'PENDING',
        createdAt: new Date().toISOString(),
        memberId: member.id
      },
      member.id
    );

    const acceptUrl = `${getRequestOrigin(req)}/activate-collaborator?token=${encodeURIComponent(inviteToken)}`;
    const mailTransport = getOwnerMailTransport(user);
    const delivery = await sendTransactionalEmail(req.env, {
      to: member.email,
      ...mailTransport,
      subject: `${user.name} invited you to Voution`,
      text: `You have been invited as ${member.role} to ${user.workspace.agencySettings.organizationName}.\nAccept your invitation:\n${acceptUrl}`,
      html: `<p><strong>${escapeHtml(user.name)}</strong> invited you as <strong>${escapeHtml(member.role)}</strong> on Voution.</p><p><a href="${escapeHtml(acceptUrl)}">Accept invitation</a></p>`
    });

    return {
      data: member,
      emailDelivered: delivery.delivered,
      emailDetail: delivery.detail
    };
  });

  app.delete('/api/v2/user-management/:id', async (req, reply) => {
    const auth = await requireAuthContext(req, reply, repo);
    if (!auth) return { error: 'Authentication required.' };
    if (auth.authMethod === 'api_token') {
      reply.code(403);
      return {
        code: 'HUMAN_SESSION_REQUIRED',
        error: 'Removing team members requires a signed-in human browser session. API tokens and AI agents cannot manage workspace membership.'
      };
    }
    if (!assertTrustedBrowserOrigin(req, reply)) {
      return { error: 'Untrusted request origin.' };
    }
    const user = auth.user;
    const { id } = req.params as { id: string };
    const q = (req.query ?? {}) as { collaboratorUserId?: string; email?: string };

    // Step 1: Mark member as REVOKING (instead of deleting roster first) so any cleanup failure is 100% retryable
    const marked = await runAtomicUserMutation(
      repo,
      user.userId,
      (fresh) => {
        const target = fresh.workspace.teamMembers.find((m) => m.id === id);
        if (!target) return { save: false, value: null };
        if (target.role === 'OWNER') {
          return { save: false, value: { isOwner: true as const } };
        }
        const changed = target.status !== 'REVOKING';
        target.status = 'REVOKING';
        return {
          save: changed,
          value: {
            isOwner: false as const,
            id: target.id,
            email: target.email,
            collaboratorUserId: target.collaboratorUserId ?? null
          }
        };
      },
      { initialUser: user }
    );

    if (marked?.value && 'isOwner' in marked.value && marked.value.isOwner) {
      reply.code(400);
      return { error: 'Cannot remove owner or missing member.' };
    }

    const fallbackCollabId =
      q.collaboratorUserId && Number.isFinite(Number(q.collaboratorUserId))
        ? Number(q.collaboratorUserId)
        : null;
    const fallbackEmail = q.email?.trim().toLowerCase() || '';

    if (!marked?.value && !fallbackCollabId && !fallbackEmail) {
      reply.code(400);
      return { error: 'Cannot remove owner or missing member.' };
    }

    const targetEmail = (marked?.value ? marked.value.email : fallbackEmail) || '';
    let resolvedCollabUserId: number | null =
      (marked?.value ? marked.value.collaboratorUserId : null) ?? fallbackCollabId;

    if (resolvedCollabUserId === null && targetEmail) {
      const targetUser = await repo.getUserByEmail(targetEmail);
      if (targetUser) resolvedCollabUserId = targetUser.userId;
    }

    // Step 2: Revoke pending invitations AND brand_memberships grants BEFORE deleting roster row
    await repo.revokeInvitationsForMember(user.userId, id, targetEmail);
    if (typeof resolvedCollabUserId === 'number') {
      await repo.revokeBrandMembershipsByOwnerAndUser(user.userId, resolvedCollabUserId);
    }

    // Reconcile any remaining orphan grants for this owner that no longer match an active roster member
    const latestOwner = await repo.getUserById(user.userId);
    if (latestOwner) {
      const activeIds = new Set(
        latestOwner.workspace.teamMembers
          .filter((m) => m.status === 'ACTIVE' && m.role !== 'OWNER' && typeof m.collaboratorUserId === 'number')
          .map((m) => m.collaboratorUserId!)
      );
      const activeEmails = new Set(
        latestOwner.workspace.teamMembers
          .filter((m) => m.status === 'ACTIVE' && m.role !== 'OWNER' && typeof m.collaboratorUserId !== 'number')
          .map((m) => m.email.trim().toLowerCase())
      );
      const ownerGrants = await repo.listBrandMembershipsByOwner(user.userId);
      const checkedUsers = new Set<number>();
      for (const g of ownerGrants) {
        if (activeIds.has(g.userId) || checkedUsers.has(g.userId)) continue;
        checkedUsers.add(g.userId);
        const grantee = await repo.getUserById(g.userId);
        if (!grantee || !activeEmails.has(grantee.email.trim().toLowerCase())) {
          await repo.revokeBrandMembershipsByOwnerAndUser(user.userId, g.userId);
        }
      }
    }

    // Step 3: Remove roster row only after grants and pending invitations are fully revoked
    if (marked?.value) {
      await runAtomicUserMutation(repo, user.userId, (fresh) => {
        const before = fresh.workspace.teamMembers.length;
        fresh.workspace.teamMembers = fresh.workspace.teamMembers.filter((m) => m.id !== id);
        return { save: fresh.workspace.teamMembers.length !== before, value: true };
      });
    }
    return { ok: true, revokedUserId: resolvedCollabUserId };
  });

  app.delete('/api/v2/user-management/by-user/:collaboratorUserId', async (req, reply) => {
    const auth = await requireAuthContext(req, reply, repo);
    if (!auth) return { error: 'Authentication required.' };
    if (auth.authMethod === 'api_token') {
      reply.code(403);
      return {
        code: 'HUMAN_SESSION_REQUIRED',
        error: 'Removing team members requires a signed-in human browser session. API tokens and AI agents cannot manage workspace membership.'
      };
    }
    if (!assertTrustedBrowserOrigin(req, reply)) {
      return { error: 'Untrusted request origin.' };
    }
    const user = auth.user;
    const { collaboratorUserId } = req.params as { collaboratorUserId: string };
    const targetUserId = Number(collaboratorUserId);
    if (!Number.isFinite(targetUserId) || targetUserId <= 0 || targetUserId === user.userId) {
      reply.code(400);
      return { error: 'Valid collaborator user ID is required.' };
    }
    const targetUser = await repo.getUserById(targetUserId);
    const matchingMembers = user.workspace.teamMembers.filter(
      (m) =>
        m.role !== 'OWNER' &&
        (m.collaboratorUserId === targetUserId ||
          (targetUser && m.email.trim().toLowerCase() === targetUser.email.trim().toLowerCase()))
    );
    for (const m of matchingMembers) {
      await repo.revokeInvitationsForMember(user.userId, m.id, m.email);
    }
    if (targetUser) {
      await repo.revokeInvitationsForMember(user.userId, '', targetUser.email);
    }
    await repo.revokeBrandMembershipsByOwnerAndUser(user.userId, targetUserId);
    if (matchingMembers.length > 0) {
      const removeIds = new Set(matchingMembers.map((m) => m.id));
      await runAtomicUserMutation(repo, user.userId, (fresh) => {
        fresh.workspace.teamMembers = fresh.workspace.teamMembers.filter((m) => !removeIds.has(m.id));
        return { save: true, value: true };
      });
    }
    return { ok: true, revokedUserId: targetUserId };
  });

  app.get('/api/v2/agency-CK/details', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    return { data: user.workspace.agencySettings };
  });

  app.put('/api/v2/agency-CK/:id/smtp-configuration', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const body = (req.body ?? {}) as Partial<BeeloftDatabaseAgencyPatch>;
    // SEC-15: Explicit allow-list of agency settings fields (no raw ...body spread).
    const patch: Partial<BeeloftDatabaseAgencyPatch> = {};
    if (typeof body.organizationName === 'string') {
      const cleanOrg = body.organizationName.trim().slice(0, 100);
      if (cleanOrg) patch.organizationName = cleanOrg;
    }
    if (typeof body.customDomain === 'string') {
      patch.customDomain = body.customDomain.trim().slice(0, 120);
    }
    if (typeof body.defaultLocale === 'string') {
      const cleanLoc = body.defaultLocale.trim().slice(0, 20);
      if (cleanLoc) patch.defaultLocale = cleanLoc;
    }
    if (typeof body.smtpHost === 'string') {
      const trimmedHost = body.smtpHost.trim();
      if (trimmedHost) {
        const safeRelay = sanitizePublicHttpsUrl(trimmedHost);
        if (!safeRelay) {
          reply.code(400);
          return {
            error:
              'Custom mail relay URL must be a public https:// endpoint (raw TCP SMTP hosts and private/localhost addresses are not supported on Edge Workers). Leave blank to use the built-in Resend transport.'
          };
        }
        patch.smtpHost = safeRelay;
      } else {
        patch.smtpHost = '';
      }
    }
    if (typeof body.smtpPort === 'number' && Number.isFinite(body.smtpPort)) {
      patch.smtpPort = Math.max(1, Math.min(65535, Math.round(body.smtpPort)));
    }
    if (typeof body.smtpUser === 'string') {
      patch.smtpUser = body.smtpUser.trim().slice(0, 160);
    }
    if (typeof body.senderEmail === 'string') {
      const trimmedSender = body.senderEmail.trim().slice(0, 160);
      if (!trimmedSender) {
        patch.senderEmail = '';
      } else if (/^[^\s@<>",;\r\n]+@[^\s@<>",;\r\n]+\.[^\s@<>",;\r\n]{2,}$/.test(trimmedSender)) {
        patch.senderEmail = trimmedSender;
      } else {
        reply.code(400);
        return { error: 'Sender email must be a plain valid email address (Reply-To on platform transport).' };
      }
    }

    const updated = await runAtomicUserMutation(
      repo,
      user.userId,
      (fresh) => {
        const prevHost = (fresh.workspace.agencySettings.smtpHost || '').trim();
        const prevSender = (fresh.workspace.agencySettings.senderEmail || '').trim();
        const nextSettings = { ...fresh.workspace.agencySettings, ...patch };
        const nextHost = (nextSettings.smtpHost || '').trim();
        const nextSender = (nextSettings.senderEmail || '').trim();
        if (nextHost !== prevHost || nextSender !== prevSender) {
          nextSettings.lastTestStatus = '';
        }
        fresh.workspace.agencySettings = nextSettings;
        return { save: true, value: fresh.workspace.agencySettings };
      },
      { initialUser: user }
    );
    return { data: updated?.value ?? user.workspace.agencySettings };
  });

  app.post('/api/v2/agency-CK/:id/test-mail', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    // SEC-15: Require verified email and only permit test emails to the account's own verified address.
    if (!user.emailVerified) {
      reply.code(403);
      return {
        code: 'EMAIL_VERIFICATION_REQUIRED',
        error: 'Verify your email address before sending test emails.'
      };
    }

    const body = (req.body ?? {}) as { recipient?: string; to?: string };
    const requestedRecipient =
      typeof body.recipient === 'string' && body.recipient.trim()
        ? body.recipient.trim()
        : typeof body.to === 'string' && body.to.trim()
          ? body.to.trim()
          : '';
    if (requestedRecipient && requestedRecipient.toLowerCase() !== user.email.trim().toLowerCase()) {
      reply.code(400);
      return {
        code: 'INVALID_TEST_RECIPIENT',
        error: 'Test emails can only be sent to your own verified account email address.'
      };
    }

    const rl = await enforceRateLimit({
      repo,
      reply,
      bucketKey: `rl:email:test:${user.userId}`,
      maxHits: 5,
      windowSeconds: 900,
      message: 'Too many test email triggers. Please wait 15 minutes.'
    });
    if (rl) return rl;

    const to = user.email;
    const orgName = user.workspace.agencySettings.organizationName;
    const testedSmtpHost = (user.workspace.agencySettings.smtpHost || '').trim();
    const testedSenderEmail = (user.workspace.agencySettings.senderEmail || '').trim();
    const mailTransport = getOwnerMailTransport(user);

    const result = await sendTransactionalEmail(req.env, {
      to,
      ...mailTransport,
      subject: `Voution Test Email (${orgName})`,
      text: `This is a live test email sent from Voution for ${orgName}.`,
      html: `<p>This is a live test email sent from <strong>Voution</strong> for ${escapeHtml(orgName)}.</p>`
    });

    const statusLine = `${result.delivered ? 'Delivered' : 'Not delivered'} (${result.provider}): ${result.detail}`;
    const persisted = await runAtomicUserMutation(
      repo,
      user.userId,
      (fresh) => {
        const liveHost = (fresh.workspace.agencySettings.smtpHost || '').trim();
        const liveSender = (fresh.workspace.agencySettings.senderEmail || '').trim();
        if (liveHost !== testedSmtpHost || liveSender !== testedSenderEmail) {
          // Do not record a test result from relay A onto newly saved relay B.
          return { save: false, value: { saved: false as const } };
        }
        fresh.workspace.agencySettings.lastTestStatus = statusLine;
        return { save: true, value: { saved: true as const } };
      }
    );
    const settingsChangedDuringTest = persisted?.value?.saved === false;
    return {
      data: {
        status: statusLine,
        delivered: result.delivered,
        provider: result.provider,
        detail: result.detail,
        settingsChangedDuringTest
      }
    };
  });

  app.get('/api/v2/affiliation', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const origin = getRequestOrigin(req);
    user.workspace.affiliation.referralUrl = `${origin}/register?ref=${user.workspace.affiliation.referralCode}`;
    return { data: user.workspace.affiliation };
  });

  app.patch('/api/v2/affiliation/settings', async (req, reply) => {
    const user = await requireUser(req, reply, repo);
    if (!user) return { error: 'Authentication required.' };
    const body = (req.body ?? {}) as { payoutEmail?: string };
    if (!body.payoutEmail?.includes('@')) {
      reply.code(400);
      return { error: 'Valid payout email is required.' };
    }
    user.workspace.affiliation.payoutEmail = body.payoutEmail.trim();
    await repo.saveUser(user);
    return { data: user.workspace.affiliation };
  });

  // ==========================================
  // 10. Admin Backoffice (ROLE_ADMIN + Human Session Only - SEC-03)
  // ==========================================
  app.get('/api/v2/backoffice/overview', async (req, reply) => {
    const guard = await requireAdminSession(req, reply, repo);
    if (!guard.ok) return guard.response;

    const [meta, usersList, invoicePage, deletedBrands] = await Promise.all([
      repo.getGlobalMeta(),
      repo.listUsers(),
      repo.listInvoicesPage({ limit: 50, offset: 0 }),
      repo.listAllDeletedBrands()
    ]);
    const nodeVer = (globalThis as { process?: { version?: string } }).process?.version;

    return {
      data: {
        usersList,
        deletedBrands,
        coupons: meta.coupons,
        invoices: invoicePage.items,
        invoicesPagination: {
          total: invoicePage.total,
          limit: 50,
          offset: 0,
          hasMore: invoicePage.items.length < invoicePage.total
        },
        featureFlags: meta.featureFlags,
        apiConsumption: {
          callsToday: meta.apiCallsToday,
          quotaPerDay: 100000
        },
        buildInfo: {
          version: 'voution-2.1.0-production',
          referenceBuild: 'voution-2026',
          runtime: req.env?.DB
            ? 'Cloudflare Workers + D1 Edge SQLite'
            : nodeVer
              ? `Node ${nodeVer} (${repo.driver})`
              : `Edge (${repo.driver})`
        },
        readiness: {
          d1Bound: Boolean(req.env?.DB),
          r2Bound: Boolean(req.env?.MEDIA_BUCKET),
          aiBound: Boolean(
            req.env?.AI || summarizeEffectiveAiConfig(req.env, meta).hasApiKey
          ),
          emailConfigured: Boolean(
            req.env?.RESEND_API_KEY || req.env?.MAILCHANNELS_API_KEY || req.env?.SMTP_RELAY_URL
          ),
          webhookConfigured: Boolean(
            (req.env?.META_APP_SECRET || resolveProviderCredentials('meta', req.env, meta).clientSecret) &&
              req.env?.META_WEBHOOK_VERIFY_TOKEN
          ),
          billingProviders: {
            midtrans: Boolean(req.env?.MIDTRANS_SERVER_KEY),
            stripe: Boolean(req.env?.STRIPE_SECRET_KEY)
          },
          oauthConfiguredCount: listOAuthProviderStatuses(req.env, meta, getRequestOrigin(req)).filter(
            (p) => p.oauthSupported && p.configured
          ).length
        }
      }
    };
  });

  app.get('/api/v2/backoffice/invoices', async (req, reply) => {
    const guard = await requireAdminSession(req, reply, repo);
    if (!guard.ok) return guard.response;
    const q = (req.query ?? {}) as { limit?: string; offset?: string };
    const limit = Math.max(1, Math.min(200, Number(q.limit) || 50));
    const offset = Math.max(0, Number(q.offset) || 0);
    const page = await repo.listInvoicesPage({ limit, offset });
    return {
      data: {
        items: page.items,
        total: page.total,
        limit,
        offset,
        hasMore: offset + page.items.length < page.total
      }
    };
  });

  app.get('/api/v2/backoffice/oauth-apps', async (req, reply) => {
    const guard = await requireAdminSession(req, reply, repo);
    if (!guard.ok) return guard.response;
    const meta = await repo.getGlobalMeta();
    const origin = getRequestOrigin(req).replace(/\/+$/, '');
    const specs: Array<{
      provider: 'meta' | 'facebook_login' | 'instagram' | 'threads' | 'google' | 'github' | 'tiktok' | 'twitter' | 'linkedin' | 'pinterest' | 'twitch';
      label: string;
      networks: NetworkKey[];
      extraCallbacks?: string[];
      consoleUrl: string;
      envHint: string;
    }> = [
      {
        provider: 'meta',
        label: 'Meta / Facebook & Instagram Unified Login (Facebook Page, Instagram, Meta Ads - Business App)',
        networks: ['instagram', 'facebook', 'metaAds'],
        consoleUrl: 'https://developers.facebook.com/apps/',
        envHint: 'META_APP_ID / META_APP_SECRET / META_IG_CONFIG_ID'
      },
      {
        provider: 'facebook_login',
        label: 'Facebook Social Sign-In (Dedicated Consumer App with "Authentication and account creation" + email)',
        networks: [],
        extraCallbacks: [`${origin}/api/v2/auth/oauth/facebook/callback`],
        consoleUrl: 'https://developers.facebook.com/apps/create/',
        envHint: 'FACEBOOK_LOGIN_APP_ID / FACEBOOK_LOGIN_APP_SECRET'
      },
      {
        provider: 'instagram',
        label: 'Instagram Business Login (Legacy standalone app - optional if Meta Unified Config ID is set)',
        networks: ['instagram'],
        consoleUrl: 'https://developers.facebook.com/apps/',
        envHint: 'INSTAGRAM_APP_ID / INSTAGRAM_APP_SECRET'
      },
      {
        provider: 'threads',
        label: 'Threads (Meta Threads OAuth)',
        networks: ['threads'],
        consoleUrl: 'https://developers.facebook.com/apps/',
        envHint: 'THREADS_APP_ID / THREADS_APP_SECRET'
      },
      {
        provider: 'google',
        label: 'Google (Social Sign-In, YouTube, Google Business Profile, Google Ads)',
        networks: ['youtube', 'gmb', 'googleAds'],
        extraCallbacks: [`${origin}/api/v2/auth/oauth/google/callback`],
        consoleUrl: 'https://console.cloud.google.com/apis/credentials',
        envHint: 'GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET'
      },
      {
        provider: 'github',
        label: 'GitHub (Social Sign-In)',
        networks: [],
        extraCallbacks: [`${origin}/api/v2/auth/oauth/github/callback`],
        consoleUrl: 'https://github.com/settings/developers',
        envHint: 'GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET'
      },
      {
        provider: 'tiktok',
        label: 'TikTok & TikTok Ads',
        networks: ['tiktok', 'tiktokAds'],
        consoleUrl: 'https://developers.tiktok.com/',
        envHint: 'TIKTOK_CLIENT_KEY / TIKTOK_CLIENT_SECRET'
      },
      {
        provider: 'twitter',
        label: 'X (Twitter OAuth2 PKCE)',
        networks: ['twitter'],
        consoleUrl: 'https://developer.x.com/en/portal/dashboard',
        envHint: 'X_CLIENT_ID / X_CLIENT_SECRET'
      },
      {
        provider: 'linkedin',
        label: 'LinkedIn',
        networks: ['linkedin'],
        consoleUrl: 'https://www.linkedin.com/developers/apps',
        envHint: 'LINKEDIN_CLIENT_ID / LINKEDIN_CLIENT_SECRET'
      },
      {
        provider: 'pinterest',
        label: 'Pinterest',
        networks: ['pinterest'],
        consoleUrl: 'https://developers.pinterest.com/apps/',
        envHint: 'PINTEREST_APP_ID / PINTEREST_APP_SECRET'
      },
      {
        provider: 'twitch',
        label: 'Twitch',
        networks: ['twitch'],
        consoleUrl: 'https://dev.twitch.tv/console/apps',
        envHint: 'TWITCH_CLIENT_ID / TWITCH_CLIENT_SECRET'
      }
    ];

    const igUnified = resolveMetaInstagramUnifiedConfigId(req.env, meta);
    return {
      data: specs.map((spec) => {
        const resolved = resolveProviderCredentials(spec.provider, req.env, meta);
        return {
          ...spec,
          clientId: resolved.clientId,
          hasSecret: Boolean(resolved.clientSecret),
          source: resolved.source,
          ...(spec.provider === 'meta'
            ? {
                configId: igUnified.configId,
                configIdSource: igUnified.source
              }
            : {}),
          callbackUrls: [
            ...(spec.extraCallbacks ?? []),
            ...spec.networks.map((n) => `${origin}/api/v2/oauth/${n}/callback`)
          ]
        };
      })
    };
  });

  const ALLOWED_FEATURE_FLAGS = new Set<string>([
    'HIDE_HASHTAG_TRACKER',
    'ENABLE_AI_TEXT',
    'ENABLE_STUDIO',
    'ENABLE_FLOWS',
    'ENABLE_BACKOFFICE'
  ]);

  const logBackofficeAudit = (adminUserId: number, action: string, detail: Record<string, unknown>) => {
    console.info(
      JSON.stringify({
        level: 'info',
        event: 'backoffice_mutation',
        adminUserId,
        action,
        at: new Date().toISOString(),
        ...detail
      })
    );
  };

  app.put('/api/v2/backoffice/oauth-apps', async (req, reply) => {
    const guard = await requireAdminSession(req, reply, repo);
    if (!guard.ok) return guard.response;
    const body = (req.body ?? {}) as {
      provider?: 'meta' | 'facebook_login' | 'instagram' | 'threads' | 'google' | 'github' | 'tiktok' | 'twitter' | 'linkedin' | 'pinterest' | 'twitch';
      clientId?: string;
      clientSecret?: string;
      configId?: string;
      clear?: boolean;
    };
    const allowed = ['meta', 'facebook_login', 'instagram', 'threads', 'google', 'github', 'tiktok', 'twitter', 'linkedin', 'pinterest', 'twitch'];
    if (!body.provider || !allowed.includes(body.provider)) {
      reply.code(400);
      return { error: 'Invalid OAuth provider.' };
    }
    const providerKey = body.provider;
    const outcome = await repo.updateGlobalMeta<
      { ok: true } | { ok: false; status: number; error: string }
    >((meta) => {
      if (!meta.oauthAppConfig) meta.oauthAppConfig = {};
      if (body.clear) {
        delete meta.oauthAppConfig[providerKey];
        return { save: true, value: { ok: true as const } };
      }
      const prevPair = meta.oauthAppConfig[providerKey];
      const hasConfigIdInput = providerKey === 'meta' && typeof body.configId === 'string';
      const trimmedConfigId = hasConfigIdInput ? body.configId!.trim() : undefined;
      if (trimmedConfigId && !/^[A-Za-z0-9_-]{4,64}$/.test(trimmedConfigId)) {
        return {
          save: false,
          value: { ok: false as const, status: 400, error: 'Invalid Meta Unified Login Config ID format.' }
        };
      }
      const nextConfigId =
        providerKey === 'meta'
          ? hasConfigIdInput
            ? trimmedConfigId || undefined
            : prevPair?.configId
          : undefined;

      const envConfigured =
        providerKey === 'meta' && resolveProviderCredentials('meta', req.env, null).source === 'env';
      const nextId = (body.clientId || '').trim() || (prevPair?.clientId || '').trim();
      const nextSecret = (body.clientSecret || '').trim() || (prevPair?.clientSecret || '').trim();

      if (providerKey === 'meta' && envConfigured && (!nextId || !nextSecret)) {
        if (nextConfigId) {
          meta.oauthAppConfig.meta = {
            clientId: '',
            clientSecret: '',
            configId: nextConfigId
          };
        } else {
          delete meta.oauthAppConfig.meta;
        }
      } else {
        if (!nextId || !nextSecret) {
          return {
            save: false,
            value: { ok: false as const, status: 400, error: 'Both Client ID and Client Secret are required.' }
          };
        }
        meta.oauthAppConfig[providerKey] = {
          clientId: nextId,
          clientSecret: nextSecret,
          ...(nextConfigId ? { configId: nextConfigId } : {})
        };
      }
      return { save: true, value: { ok: true as const } };
    });
    if (!outcome.value.ok) {
      reply.code(outcome.value.status);
      return { error: outcome.value.error };
    }
    logBackofficeAudit(guard.user.userId, 'oauth_apps_update', { provider: providerKey, cleared: Boolean(body.clear) });
    return { ok: true, provider: providerKey };
  });

  app.get('/api/v2/backoffice/ai-provider', async (req, reply) => {
    const guard = await requireAdminSession(req, reply, repo);
    if (!guard.ok) return guard.response;
    const meta = await repo.getGlobalMeta();
    return { data: summarizeEffectiveAiConfig(req.env, meta) };
  });

  app.put('/api/v2/backoffice/ai-provider', async (req, reply) => {
    const guard = await requireAdminSession(req, reply, repo);
    if (!guard.ok) return guard.response;
    const body = (req.body ?? {}) as {
      provider?: 'openai_compatible' | 'gemini';
      baseUrl?: string;
      model?: string;
      reasoningEffort?: string;
      apiKey?: string;
      clear?: boolean;
    };

    if (body.clear) {
      const cleared = await repo.updateGlobalMeta((meta) => {
        delete meta.aiProviderConfig;
        return { save: true, value: true };
      });
      logBackofficeAudit(guard.user.userId, 'ai_provider_clear', {});
      return { ok: true, data: summarizeEffectiveAiConfig(req.env, cleared.meta) };
    }

    const provider = body.provider;
    if (provider !== 'openai_compatible' && provider !== 'gemini') {
      reply.code(400);
      return { error: 'Provider must be openai_compatible or gemini.' };
    }

    const cleanModel = (body.model || '').trim();
    if (!cleanModel || !/^[A-Za-z0-9._:/-]{1,120}$/.test(cleanModel)) {
      reply.code(400);
      return { error: 'Invalid or empty model ID.' };
    }

    let cleanBaseUrl = '';
    let cleanReasoning = '';
    if (provider === 'openai_compatible') {
      const rawUrl = (body.baseUrl || '').trim() || 'https://api.openai.com/v1';
      const safeUrl = sanitizePublicHttpsUrl(rawUrl);
      if (!safeUrl) {
        reply.code(400);
        return { error: 'Base URL must be a valid public HTTPS URL (e.g. https://ai.sumopod.com/v1).' };
      }
      cleanBaseUrl = safeUrl.replace(/\/+$/, '');

      const rawEffort = typeof body.reasoningEffort === 'string' ? body.reasoningEffort.trim() : '';
      if (rawEffort) {
        const validated = resolveOpenAiReasoningEffort(rawEffort);
        if (!validated) {
          reply.code(400);
          return { error: 'Reasoning effort must be empty, none, minimal, low, medium, or high.' };
        }
        cleanReasoning = validated;
      }
    }

    const outcome = await repo.updateGlobalMeta<
      { ok: true } | { ok: false; status: number; error: string }
    >((meta) => {
      const prev = meta.aiProviderConfig;
      const incomingKey = (body.apiKey || '').trim();
      const preservedAdminKey = prev?.provider === provider ? (prev.apiKey || '').trim() : '';
      if (
        provider === 'openai_compatible' &&
        !incomingKey &&
        !matchesAiBase(cleanBaseUrl, preservedAdminKey ? prev?.baseUrl : req.env?.OPENAI_BASE_URL)
      ) {
        return {
          save: false,
          value: { ok: false as const, status: 400, error: 'Enter a new API key when changing the provider URL.' }
        };
      }
      const nextAdminKey = incomingKey || preservedAdminKey;
      const hasEnvKey =
        provider === 'gemini'
          ? Boolean(req.env?.GEMINI_API_KEY?.trim())
          : Boolean(req.env?.OPENAI_API_KEY?.trim());

      if (!nextAdminKey && !hasEnvKey) {
        return {
          save: false,
          value: {
            ok: false as const,
            status: 400,
            error: 'API key is required because no server environment key is configured for this provider.'
          }
        };
      }

      meta.aiProviderConfig = {
        provider,
        ...(provider === 'openai_compatible'
          ? { baseUrl: cleanBaseUrl, reasoningEffort: cleanReasoning }
          : {}),
        model: cleanModel,
        ...(nextAdminKey ? { apiKey: nextAdminKey } : {}),
        updatedAt: new Date().toISOString()
      };
      return { save: true, value: { ok: true as const } };
    });
    if (!outcome.value.ok) {
      reply.code(outcome.value.status);
      return { error: outcome.value.error };
    }
    logBackofficeAudit(guard.user.userId, 'ai_provider_update', { provider, model: cleanModel });
    return { ok: true, data: summarizeEffectiveAiConfig(req.env, outcome.meta) };
  });

  app.post('/api/v2/backoffice/ai-provider/models', async (req, reply) => {
    const guard = await requireAdminSession(req, reply, repo);
    if (!guard.ok) return guard.response;
    const body = (req.body ?? {}) as {
      provider?: 'openai_compatible' | 'gemini';
      baseUrl?: string;
      apiKey?: string;
    };
    const meta = await repo.getGlobalMeta();
    const summary = summarizeEffectiveAiConfig(req.env, meta);
    const provider = body.provider === 'gemini' || body.provider === 'openai_compatible'
      ? body.provider
      : summary.provider;
    const prevKey = meta.aiProviderConfig?.provider === provider ? (meta.aiProviderConfig.apiKey || '').trim() : '';
    const envKey = provider === 'gemini' ? (req.env?.GEMINI_API_KEY || '').trim() : (req.env?.OPENAI_API_KEY || '').trim();
    const apiKey = (body.apiKey || '').trim() || prevKey || envKey;
    if (!apiKey) {
      reply.code(400);
      return { error: 'Enter or save an API key first before loading models.' };
    }

    try {
      if (provider === 'gemini') {
        const res = await fetchWithTimeout(
          'https://generativelanguage.googleapis.com/v1beta/models',
          {
            method: 'GET',
            headers: { 'x-goog-api-key': apiKey }
          },
          12000
        );
        if (!res.ok) {
          reply.code(502);
          return { error: `Gemini models endpoint returned HTTP ${res.status}.` };
        }
        const json = (await res.json()) as {
          models?: Array<{ name?: string; supportedGenerationMethods?: string[] }>;
        };
        const models = (json.models ?? [])
          .filter((m) => (m.supportedGenerationMethods ?? []).includes('generateContent'))
          .map((m) => String(m.name || '').replace(/^models\//, '').trim())
          .filter(Boolean)
          .slice(0, 200);
        return { data: { provider, models } };
      }

      const rawBase = (body.baseUrl || '').trim() || summary.baseUrl || 'https://api.openai.com/v1';
      if (!body.apiKey?.trim() && !matchesAiBase(rawBase,
        prevKey ? meta.aiProviderConfig?.baseUrl : req.env?.OPENAI_BASE_URL)) {
        reply.code(400);
        return { error: 'Enter a new API key for this provider URL.' };
      }
      const safeBase = sanitizePublicHttpsUrl(rawBase);
      if (!safeBase) {
        reply.code(400);
        return { error: 'Base URL must be a valid public HTTPS URL.' };
      }
      const modelsUrl = resolveOpenAiModelsUrl(safeBase);
      const res = await fetchWithTimeout(
        modelsUrl,
        {
          method: 'GET',
          redirect: 'manual',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            Accept: 'application/json'
          }
        },
        12000
      );
      if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) {
        await res.body?.cancel?.().catch(() => {});
        reply.code(502);
        return { error: 'Gateway /models redirected unexpectedly. Use the direct public HTTPS Base URL.' };
      }
      if (!res.ok) {
        reply.code(502);
        return { error: `Gateway /models returned HTTP ${res.status}. Verify API key and Base URL.` };
      }
      const json = (await res.json()) as { data?: Array<{ id?: string }> };
      const unique = Array.from(
        new Set(
          (json.data ?? [])
            .map((m) => String(m?.id || '').trim())
            .filter(Boolean)
        )
      )
        .sort((a, b) => a.localeCompare(b))
        .slice(0, 200);
      return { data: { provider, models: unique } };
    } catch {
      reply.code(502);
      return { error: 'Unable to reach AI provider models endpoint.' };
    }
  });

  app.post('/api/v2/backoffice/ai-provider/test', async (req, reply) => {
    const guard = await requireAdminSession(req, reply, repo);
    if (!guard.ok) return guard.response;
    const body = (req.body ?? {}) as {
      provider?: 'openai_compatible' | 'gemini';
      baseUrl?: string;
      model?: string;
      reasoningEffort?: string;
      apiKey?: string;
    };
    const meta = await repo.getGlobalMeta();
    const summary = summarizeEffectiveAiConfig(req.env, meta);
    const provider = body.provider === 'gemini' || body.provider === 'openai_compatible'
      ? body.provider
      : summary.provider;
    const prevKey = meta.aiProviderConfig?.provider === provider ? (meta.aiProviderConfig.apiKey || '').trim() : '';
    const envKey = provider === 'gemini' ? (req.env?.GEMINI_API_KEY || '').trim() : (req.env?.OPENAI_API_KEY || '').trim();
    const apiKey = (body.apiKey || '').trim() || prevKey || envKey;
    if (!apiKey) {
      reply.code(400);
      return { error: 'Enter or save an API key before testing connection.' };
    }

    const started = Date.now();
    try {
      if (provider === 'gemini') {
        const model = resolveGeminiModel((body.model || '').trim() || summary.model);
        const res = await fetchWithTimeout(
          `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-goog-api-key': apiKey
            },
            body: JSON.stringify({
              contents: [{ role: 'user', parts: [{ text: 'Reply with exactly: OK' }] }]
            })
          },
          20000
        );
        const latencyMs = Date.now() - started;
        if (!res.ok) {
          reply.code(502);
          return { error: `Gemini returned HTTP ${res.status} for model "${model}".` };
        }
        const json = (await res.json()) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        };
        const text = json.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || '';
        if (!text) {
          reply.code(502);
          return { error: 'Gemini returned an empty response.' };
        }
        return {
          data: {
            ok: true,
            provider,
            model,
            latencyMs,
            replyPreview: text.slice(0, 120),
            completionTokens: null,
            reasoningTokens: null
          }
        };
      }

      const rawBase = (body.baseUrl || '').trim() || summary.baseUrl || 'https://api.openai.com/v1';
      if (!body.apiKey?.trim() && !matchesAiBase(rawBase,
        prevKey ? meta.aiProviderConfig?.baseUrl : req.env?.OPENAI_BASE_URL)) {
        reply.code(400);
        return { error: 'Enter a new API key for this provider URL.' };
      }
      const safeBase = sanitizePublicHttpsUrl(rawBase);
      if (!safeBase) {
        reply.code(400);
        return { error: 'Base URL must be a valid public HTTPS URL.' };
      }
      const model = resolveOpenAiModel((body.model || '').trim() || summary.model);
      const rawEffort =
        typeof body.reasoningEffort === 'string'
          ? body.reasoningEffort.trim()
          : summary.reasoningEffort;
      const reasoningEffort = resolveOpenAiReasoningEffort(rawEffort);
      const payload: Record<string, unknown> = {
        model,
        messages: [{ role: 'user', content: 'Reply with exactly: OK' }],
        max_tokens: 256
      };
      if (reasoningEffort) {
        payload.reasoning_effort = reasoningEffort;
      }

      const res = await fetchWithTimeout(
        resolveOpenAiChatCompletionsUrl(safeBase),
        {
          method: 'POST',
          redirect: 'manual',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify(payload)
        },
        20000
      );
      if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) {
        await res.body?.cancel?.().catch(() => {});
        reply.code(502);
        return { error: 'Provider endpoint redirected unexpectedly. Use the direct public HTTPS Base URL.' };
      }
      const latencyMs = Date.now() - started;
      const json = (await res.json().catch(() => ({}))) as {
        error?: { message?: string };
        usage?: {
          completion_tokens?: number;
          completion_tokens_details?: { reasoning_tokens?: number };
        };
      };
      if (!res.ok) {
        const msg = typeof json?.error?.message === 'string' ? json.error.message.slice(0, 160) : '';
        reply.code(502);
        return {
          error: `Gateway returned HTTP ${res.status} for model "${model}"${msg ? `: ${msg}` : ''}.`
        };
      }
      const text = extractOpenAiMessageText(json);
      const completionTokens = json.usage?.completion_tokens ?? null;
      const reasoningTokens = json.usage?.completion_tokens_details?.reasoning_tokens ?? null;
      if (!text) {
        reply.code(502);
        return {
          error:
            'Model returned empty content (reasoning tokens may have filled the budget). Try setting Reasoning Effort to "none" or "low".'
        };
      }
      return {
        data: {
          ok: true,
          provider,
          model,
          latencyMs,
          replyPreview: text.slice(0, 120),
          completionTokens,
          reasoningTokens
        }
      };
    } catch {
      reply.code(502);
      return { error: 'Timed out or failed to connect to AI provider.' };
    }
  });

  app.post('/api/v2/backoffice/coupons', async (req, reply) => {
    const guard = await requireAdminSession(req, reply, repo);
    if (!guard.ok) return guard.response;

    const body = (req.body ?? {}) as { code?: string; discountPct?: number; planTarget?: string };
    if (!body.code?.trim()) {
      reply.code(400);
      return { error: 'Coupon code is required.' };
    }
    const rawTarget = String(body.planTarget || 'STARTER').trim().toUpperCase();
    const normalizedPlanTarget =
      rawTarget === 'ALL' || rawTarget === 'STARTER' || rawTarget === 'ADVANCED' || rawTarget === 'CUSTOM'
        ? rawTarget
        : null;
    if (!normalizedPlanTarget) {
      reply.code(400);
      return { error: 'Invalid coupon planTarget. Use ALL, STARTER, ADVANCED, or CUSTOM.' };
    }
    const normalizedCode = body.code.trim().toUpperCase();
    if (normalizedCode.length > 40) {
      reply.code(400);
      return { error: 'Coupon code must be at most 40 characters.' };
    }
    const created = await repo.updateGlobalMeta<
      { ok: true; coupon: CouponItem } | { ok: false; error: string }
    >((meta) => {
      if (meta.coupons.some((c) => c.code.trim().toUpperCase() === normalizedCode)) {
        return { save: false, value: { ok: false as const, error: `Coupon code "${normalizedCode}" already exists.` } };
      }
      const coupon = {
        id: randomToken('cpn', 4),
        code: normalizedCode,
        discountPct: Math.min(100, Math.max(5, Number(body.discountPct) || 20)),
        planTarget: normalizedPlanTarget,
        redemptions: 0,
        maxRedemptions: 100,
        active: true
      };
      meta.coupons.unshift(coupon);
      return { save: true, value: { ok: true as const, coupon } };
    });
    if (!created.value.ok) {
      reply.code(409);
      return { error: created.value.error };
    }
    logBackofficeAudit(guard.user.userId, 'coupon_create', { code: normalizedCode, planTarget: normalizedPlanTarget });
    return { data: created.value.coupon };
  });

  app.patch('/api/v2/backoffice/coupons/:id', async (req, reply) => {
    const guard = await requireAdminSession(req, reply, repo);
    if (!guard.ok) return guard.response;
    const { id } = req.params as { id: string };
    const toggled = await repo.updateGlobalMeta((meta) => {
      const coupon = meta.coupons.find((c) => c.id === id);
      if (!coupon) return { save: false, value: null };
      coupon.active = !coupon.active;
      return { save: true, value: { ...coupon } };
    });
    if (!toggled.value) {
      reply.code(404);
      return { error: 'Coupon not found.' };
    }
    logBackofficeAudit(guard.user.userId, 'coupon_toggle', { couponId: id, active: toggled.value.active });
    return { data: toggled.value };
  });

  app.patch('/api/v2/backoffice/users/:userId', async (req, reply) => {
    const guard = await requireAdminSession(req, reply, repo);
    if (!guard.ok) return guard.response;
    const admin = guard.user;
    const { userId } = req.params as { userId: string };
    const target = await repo.getUserById(Number(userId));
    if (!target) {
      reply.code(404);
      return { error: 'Target account not found.' };
    }

    const body = (req.body ?? {}) as {
      plan?: 'FREE' | 'STARTER' | 'ADVANCED' | 'ENTERPRISE_CUSTOM';
      status?: 'ACTIVE' | 'SUSPENDED';
      role?: 'ADMIN' | 'USER';
    };

    if (target.userId === admin.userId && body.status === 'SUSPENDED') {
      reply.code(400);
      return { error: 'You cannot suspend your own active admin account.' };
    }
    if (target.userId === admin.userId && body.role === 'USER') {
      reply.code(400);
      return { error: 'You cannot remove your own ADMIN role.' };
    }

    let demotedFromAdmin = false;
    if (body.role === 'ADMIN') {
      if (!target.emailVerified) {
        reply.code(400);
        return {
          error: 'Target account must verify its email address before being promoted to ADMIN.'
        };
      }
      applyAdminEntitlements(target);
    } else if (body.role === 'USER') {
      demotedFromAdmin = target.role === 'ADMIN';
      target.role = 'USER';
      target.workspace.user.role = 'USER';
      target.workspace.user.features.ENABLE_BACKOFFICE = false;
      const auths = new Set(target.workspace.user.authorities);
      auths.delete('ROLE_ADMIN');
      target.workspace.user.authorities = Array.from(auths);
      target.workspace.user.brandLimit = PLAN_QUOTAS[target.plan].brandLimit;
      if (demotedFromAdmin) {
        target.workspace.user.adminDemotionRevocationPending = true;
      }
    }

    if (body.plan && PLAN_QUOTAS[body.plan]) {
      target.plan = body.plan;
      target.workspace.user.plan = body.plan;
      target.workspace.user.trialActive = false;
      target.workspace.user.trialEndsAt = null;
      target.workspace.user.trialDaysRemaining = 0;
      target.workspace.user.brandLimit =
        target.role === 'ADMIN' ? UNLIMITED_BRAND_LIMIT : PLAN_QUOTAS[body.plan].brandLimit;
      const grantUntil =
        target.role === 'ADMIN'
          ? '2099-12-31T23:59:59.000Z'
          : new Date(Date.now() + 365 * 86400000).toISOString();
      target.workspace.user.validUntil = grantUntil;
      target.workspace.user.activeFundingOrderIds = [];
      target.workspace.user.activeFundingTerms = [];
      target.workspace.user.planGrantFloorUntil = body.plan === 'FREE' ? null : grantUntil;
    }

    if (body.status === 'ACTIVE' || body.status === 'SUSPENDED') {
      target.status = body.status;
      target.workspace.user.status = body.status;
      if (body.status === 'SUSPENDED') {
        await repo.deleteUserSessions(target.userId);
      }
    }

    await repo.saveUser(target);
    const shouldRevokeSessions =
      demotedFromAdmin || Boolean(target.workspace.user.adminDemotionRevocationPending);
    if (shouldRevokeSessions) {
      await repo.deleteUserSessions(target.userId);
      if (target.workspace.user.adminDemotionRevocationPending) {
        await runAtomicUserMutation(
          repo,
          target.userId,
          (fresh) => {
            if (!fresh.workspace.user.adminDemotionRevocationPending) {
              return { save: false, value: false };
            }
            fresh.workspace.user.adminDemotionRevocationPending = false;
            return { save: true, value: true };
          },
          { hydration: { chunks: 'none' } }
        );
      }
    }
    logBackofficeAudit(admin.userId, 'user_update', {
      targetUserId: target.userId,
      role: target.role,
      plan: target.plan,
      status: target.status,
      sessionsRevoked: shouldRevokeSessions || body.status === 'SUSPENDED'
    });
    return {
      data: {
        userId: target.userId,
        email: target.email,
        name: target.name,
        plan: target.plan,
        status: target.status,
        role: target.role,
        brandLimit: target.workspace.user.brandLimit
      }
    };
  });

  app.patch('/api/v2/backoffice/feature-flags/:key', async (req, reply) => {
    const guard = await requireAdminSession(req, reply, repo);
    if (!guard.ok) return guard.response;
    const { key } = req.params as { key: string };
    if (!ALLOWED_FEATURE_FLAGS.has(key)) {
      reply.code(400);
      return { error: `Unknown feature flag "${key}".` };
    }
    const updated = await repo.updateGlobalMeta((meta) => {
      meta.featureFlags[key] = !meta.featureFlags[key];
      return { save: true, value: { ...meta.featureFlags } };
    });
    logBackofficeAudit(guard.user.userId, 'feature_flag_toggle', { key, enabled: Boolean(updated.value[key]) });
    return { data: updated.value };
  });

  app.post('/api/v2/backoffice/restore-brand/:blogId', async (req, reply) => {
    const guard = await requireAdminSession(req, reply, repo);
    if (!guard.ok) return guard.response;
    const { blogId } = req.params as { blogId: string };
    const targetBlogId = Number(blogId);
    if (!Number.isFinite(targetBlogId) || targetBlogId <= 0) {
      reply.code(400);
      return { error: 'Valid blogId is required.' };
    }

    // Administrator-authorized lookup across ALL customer workspaces (not just the operator's own account)
    let ownerUserId = (await repo.getBrandOwner(targetBlogId))?.userId;
    if (!ownerUserId) {
      const allDeleted = await repo.listAllDeletedBrands();
      ownerUserId = allDeleted.find((b) => b.blogId === targetBlogId)?.ownerUserId;
    }
    if (!ownerUserId) {
      reply.code(404);
      return { error: 'Deleted brand not found.' };
    }

    const restored = await runAtomicUserMutation(repo, ownerUserId, (fresh) => {
      const brand = fresh.workspace.brands.find((b) => b.blogId === targetBlogId && b.deleted);
      if (!brand) return { save: false, value: null };
      brand.deleted = false;
      let heldPostsRemainingInDraft = 0;
      for (const post of fresh.workspace.plannerPosts) {
        if (post.blogId === targetBlogId && post.heldByBrandDelete) {
          post.heldByBrandDelete = false;
          post.status = 'DRAFT';
          post.notes = 'Brand restored; review and re-schedule before publishing.';
          heldPostsRemainingInDraft += 1;
        }
      }
      for (const al of fresh.workspace.autolists) {
        if (al.blogId === targetBlogId && al.pausedByBrandDelete) {
          al.pausedByBrandDelete = false;
          al.active = false;
        }
      }
      return { save: true, value: { brand, heldPostsRemainingInDraft, ownerUserId: fresh.userId, ownerEmail: fresh.email } };
    });
    if (!restored?.value) {
      reply.code(404);
      return { error: 'Deleted brand not found.' };
    }
    return {
      data: restored.value.brand,
      ownerUserId: restored.value.ownerUserId,
      ownerEmail: restored.value.ownerEmail,
      heldPostsRemainingInDraft: restored.value.heldPostsRemainingInDraft
    };
  });
}

type BeeloftDatabaseAgencyPatch = {
  organizationName: string;
  customDomain: string;
  defaultLocale: string;
  smtpHost: string;
  smtpPort: number;
  smtpUser: string;
  senderEmail: string;
};
